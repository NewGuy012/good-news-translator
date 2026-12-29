/// <reference lib="webworker" />

import * as ort from "onnxruntime-web/webgpu";
import { encodeAudioClipBrowser } from "../../shared/audio-codec.ts";
import {
  type AudioCodec,
  DEFAULT_SUPERTONIC_VOICE,
  MAX_AUDIO_FRAME_BYTES,
  type Lang,
  type SupertonicVoiceId,
} from "../../shared/protocol.ts";
import {
  DEFAULT_GPU_TTS_STEPS,
  DEFAULT_TTS_SPEED,
  DEFAULT_TTS_STEPS,
  SUPERTONIC_CORE_FILES,
  SUPERTONIC_HF_BASE,
  type SupertonicConfig,
  type SupertonicEngine,
  type SupertonicVoiceStyleJson,
  createSupertonicEngine,
} from "../../shared/supertonic.ts";
import {
  BROWSER_MODELS,
  type WorkerProgressMessage,
  type WorkerRpcResponse,
  detectWebGpuCapabilities,
  isHfModelCached,
  makeProgressReporter,
} from "./worker-utils.ts";

export type TtsRequest =
  | { id: number; type: "load" }
  | {
      id: number;
      type: "synthesize";
      text: string;
      lang: Lang;
      voice: SupertonicVoiceId;
      speed?: number;
    };

type TtsBackend = "webgpu" | "wasm";

interface LoadedTtsState {
  engine: SupertonicEngine;
  backend: TtsBackend;
}

const CACHE_NAME = "transformers-cache";
const ESTIMATED_CORE_BYTES = 398_361_202;

const workerScope = self as unknown as DedicatedWorkerGlobalScope;

let activeState: LoadedTtsState | null = null;
let loadPromise: Promise<LoadedTtsState> | null = null;
let ortConfigured = false;

function configureOrt(): void {
  if (ortConfigured) return;
  ortConfigured = true;
  if (ort.env.wasm) {
    const version = ort.env.versions?.web;
    if (version && !ort.env.wasm.wasmPaths) {
      const prefix = `https://cdn.jsdelivr.net/npm/onnxruntime-web@${version}/dist/`;
      ort.env.wasm.wasmPaths = {
        mjs: `${prefix}ort-wasm-simd-threaded.asyncify.mjs`,
        wasm: `${prefix}ort-wasm-simd-threaded.asyncify.wasm`,
      };
    }
    ort.env.wasm.proxy = false;
    const cores =
      typeof navigator !== "undefined" ? navigator.hardwareConcurrency || 4 : 4;
    ort.env.wasm.numThreads = Math.min(4, Math.max(1, cores));
  }
  if (ort.env.webgpu) {
    ort.env.webgpu.powerPreference = "high-performance";
  }
}

async function openModelCache(): Promise<Cache | null> {
  try {
    return "caches" in self ? await caches.open(CACHE_NAME) : null;
  } catch {
    return null;
  }
}

async function fetchModelBytes(
  relPath: string,
  cache: Cache | null,
  onBytes?: (delta: number) => void,
): Promise<Uint8Array> {
  const url = `${SUPERTONIC_HF_BASE}/${relPath}`;
  if (cache) {
    const cached = await cache.match(url).catch(() => undefined);
    if (cached?.ok) {
      const buf = new Uint8Array(await cached.arrayBuffer());
      onBytes?.(buf.byteLength);
      return buf;
    }
  }
  const res = await fetch(url);
  if (!res.ok) {
    throw new Error(
      `Failed to download ${relPath} from Hugging Face (HTTP ${res.status}).`,
    );
  }
  if (!res.body) {
    const buf = new Uint8Array(await res.arrayBuffer());
    onBytes?.(buf.byteLength);
    if (cache) {
      await cache
        .put(
          url,
          new Response(buf, {
            headers: {
              "content-type":
                res.headers.get("content-type") ?? "application/octet-stream",
            },
          }),
        )
        .catch(() => {});
    }
    return buf;
  }

  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      total += value.byteLength;
      onBytes?.(value.byteLength);
    }
  } finally {
    reader.releaseLock();
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  if (cache) {
    await cache
      .put(
        url,
        new Response(merged, {
          headers: {
            "content-type":
              res.headers.get("content-type") ?? "application/octet-stream",
          },
        }),
      )
      .catch(() => {});
  }
  return merged;
}

const textDecoder = new TextDecoder();

async function fetchJsonModel<T>(
  relPath: string,
  cache: Cache | null,
  onBytes?: (delta: number) => void,
): Promise<T> {
  const bytes = await fetchModelBytes(relPath, cache, onBytes);
  return JSON.parse(textDecoder.decode(bytes)) as T;
}

async function loadModel(): Promise<LoadedTtsState> {
  configureOrt();
  const caps = await detectWebGpuCapabilities();
  const { ttsModel, ttsLabel } = BROWSER_MODELS;
  const cached = await isHfModelCached(ttsModel);
  const report = makeProgressReporter(workerScope, "tts", ttsLabel, cached);
  const cache = await openModelCache();

  let loadedBytes = 0;
  const onBytes = (delta: number): void => {
    loadedBytes += delta;
    const pct = Math.min(99, (loadedBytes / ESTIMATED_CORE_BYTES) * 100);
    report({ status: "progress", progress: pct });
  };

  const [dpBytes, teBytes, veBytes, vocBytes, config, indexer] =
    await Promise.all([
      fetchModelBytes(SUPERTONIC_CORE_FILES[0], cache, onBytes),
      fetchModelBytes(SUPERTONIC_CORE_FILES[1], cache, onBytes),
      fetchModelBytes(SUPERTONIC_CORE_FILES[2], cache, onBytes),
      fetchModelBytes(SUPERTONIC_CORE_FILES[3], cache, onBytes),
      fetchJsonModel<SupertonicConfig>(
        SUPERTONIC_CORE_FILES[4],
        cache,
        onBytes,
      ),
      fetchJsonModel<number[]>(SUPERTONIC_CORE_FILES[5], cache, onBytes),
    ]);

  workerScope.postMessage({
    type: "progress",
    task: "tts",
    label: ttsLabel,
    progress: 100,
    status: "initializing",
  } satisfies WorkerProgressMessage);

  // Keep the 3 tiny models on WASM to reduce WebGPU memory/shader overhead; accelerate vector_estimator when available.
  const wasmOpts: ort.InferenceSession.SessionOptions = {
    executionProviders: ["wasm"],
  };
  const createVectorEst = async (): Promise<{
    session: ort.InferenceSession;
    backend: TtsBackend;
  }> => {
    if (caps.webgpu) {
      try {
        const session = await ort.InferenceSession.create(veBytes, {
          executionProviders: ["webgpu"],
        });
        return { session, backend: "webgpu" };
      } catch {
        // Fall back to WASM if WebGPU session init fails.
      }
    }
    return {
      session: await ort.InferenceSession.create(veBytes, wasmOpts),
      backend: "wasm",
    };
  };

  const [dp, textEnc, vectorEstResult, vocoder] = await Promise.all([
    ort.InferenceSession.create(dpBytes, wasmOpts),
    ort.InferenceSession.create(teBytes, wasmOpts),
    createVectorEst(),
    ort.InferenceSession.create(vocBytes, wasmOpts),
  ]);
  const { session: vectorEst, backend } = vectorEstResult;

  const engine = createSupertonicEngine<ort.Tensor>({
    Tensor: ort.Tensor,
    sessions: { dp, textEnc, vectorEst, vocoder },
    config,
    indexer,
    loadVoiceStyle: (voice) =>
      fetchJsonModel<SupertonicVoiceStyleJson>(
        `voice_styles/${voice}.json`,
        cache,
      ),
    steps: backend === "webgpu" ? DEFAULT_GPU_TTS_STEPS : DEFAULT_TTS_STEPS,
  });
  await engine.warmup();

  const state: LoadedTtsState = { engine, backend };
  activeState = state;
  workerScope.postMessage({
    type: "progress",
    task: "tts",
    label: ttsLabel,
    progress: 100,
    status: "ready",
  } satisfies WorkerProgressMessage);
  return state;
}

function ensureModel(): Promise<LoadedTtsState> {
  if (activeState) return Promise.resolve(activeState);
  if (loadPromise) return loadPromise;
  const next = loadModel().finally(() => {
    if (loadPromise === next) loadPromise = null;
  });
  loadPromise = next;
  return next;
}

workerScope.addEventListener("message", (event: MessageEvent<TtsRequest>) => {
  void handleMessage(event.data);
});

async function handleMessage(req: TtsRequest): Promise<void> {
  try {
    switch (req.type) {
      case "load": {
        const state = await ensureModel();
        workerScope.postMessage({
          id: req.id,
          ok: true,
          data: { ready: true, backend: state.backend },
        });
        return;
      }
      case "synthesize": {
        const state = await ensureModel();
        const samples = await state.engine.synthesize({
          input: req.text,
          lang: req.lang,
          voice: req.voice || DEFAULT_SUPERTONIC_VOICE,
          speed: req.speed ?? DEFAULT_TTS_SPEED,
        });
        if (samples.length === 0) {
          throw new Error("Empty audio output.");
        }
        const clip = await encodeAudioClipBrowser(
          samples,
          state.engine.sampleRate,
          MAX_AUDIO_FRAME_BYTES,
        );
        if (
          clip.bytes.byteLength < 1 ||
          clip.bytes.byteLength > MAX_AUDIO_FRAME_BYTES
        ) {
          throw new Error("Audio clip size out of bounds.");
        }
        const data: { bytes: Uint8Array; codec: AudioCodec } = {
          bytes: clip.bytes,
          codec: clip.codec,
        };
        workerScope.postMessage({ id: req.id, ok: true, data }, [
          clip.bytes.buffer,
        ]);
        return;
      }
    }
  } catch (error) {
    workerScope.postMessage({
      id: req.id,
      ok: false,
      error: error instanceof Error ? error.message : String(error),
    } satisfies WorkerRpcResponse);
  }
}
