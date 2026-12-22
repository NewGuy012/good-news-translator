/// <reference lib="webworker" />

import * as ort from "onnxruntime-web/webgpu";
import type { Lang } from "../../shared/protocol.ts";
import {
  type WorkerProgressMessage,
  detectWebGpuCapabilities,
} from "./worker-utils.ts";

export type SupertonicVoiceId =
  "M1" | "M2" | "M3" | "M4" | "M5" | "F1" | "F2" | "F3" | "F4" | "F5";

export type TtsRequest =
  | { id: number; type: "load"; voice?: SupertonicVoiceId }
  | {
      id: number;
      type: "speak";
      text: string;
      lang: Lang;
      voice: SupertonicVoiceId;
      speed?: number;
    };

export type TtsResponse =
  | WorkerProgressMessage
  | { id: number; ok: true; data: unknown }
  | { id: number; ok: false; error: string };

interface SupertonicConfig {
  ae: {
    sample_rate: number;
    base_chunk_size: number;
  };
  ttl: {
    latent_dim: number;
    chunk_compress_factor: number;
  };
}

interface VoiceStyleJson {
  style_ttl: { dims: [number, number, number]; data: unknown };
  style_dp: { dims: [number, number, number]; data: unknown };
}

interface StyleTensors {
  ttl: ort.Tensor;
  dp: ort.Tensor;
}

interface SupertonicEngine {
  cfg: SupertonicConfig;
  indexer: number[];
  dp: ort.InferenceSession;
  textEnc: ort.InferenceSession;
  vectorEst: ort.InferenceSession;
  vocoder: ort.InferenceSession;
}

const MODEL_BASE_URL =
  "https://huggingface.co/Supertone/supertonic-3/resolve/main";
const CACHE_NAME = "gnt-supertonic-3";
const DEFAULT_STEPS = 8;
const SILENCE_GAP_SEC = 0.25;
const TOTAL_MODEL_BYTES = 398_400_000;

const ONNX_FILES = [
  "onnx/duration_predictor.onnx",
  "onnx/text_encoder.onnx",
  "onnx/vector_estimator.onnx",
  "onnx/vocoder.onnx",
] as const;

const workerScope = self as unknown as DedicatedWorkerGlobalScope;

if (ort.env.wasm) {
  ort.env.wasm.proxy = false;
  if (ort.env.versions?.web && !ort.env.wasm.wasmPaths) {
    ort.env.wasm.wasmPaths = `https://cdn.jsdelivr.net/npm/onnxruntime-web@${ort.env.versions.web}/dist/`;
  }
}

let engine: SupertonicEngine | null = null;
let loadPromise: Promise<SupertonicEngine> | null = null;
let cacheWarned = false;
const styleCache = new Map<SupertonicVoiceId, Promise<StyleTensors>>();

function reportProgress(progress: number, status = "progress"): void {
  workerScope.postMessage({
    type: "progress",
    task: "tts",
    label: "Supertonic 3",
    progress: Math.min(100, Math.max(0, progress)),
    status,
  } satisfies WorkerProgressMessage);
}

function warnCacheFailure(): void {
  if (cacheWarned) return;
  cacheWarned = true;
  reportProgress(0, "cache-warning");
}

async function openModelCache(): Promise<Cache | null> {
  try {
    return "caches" in self ? await caches.open(CACHE_NAME) : null;
  } catch {
    return null;
  }
}

async function fetchCachedBytes(
  relPath: string,
  onDelta?: (bytes: number) => void,
): Promise<Uint8Array> {
  const url = `${MODEL_BASE_URL}/${relPath}`;
  const cache = await openModelCache();
  if (cache) {
    const cached = await cache.match(url).catch(() => undefined);
    if (cached) {
      const data = new Uint8Array(await cached.arrayBuffer());
      onDelta?.(data.byteLength);
      return data;
    }
  } else {
    warnCacheFailure();
  }

  const res = await fetch(url);
  if (!res.ok) {
    throw new Error(`Failed to download ${relPath} (HTTP ${res.status}).`);
  }
  const body = res.body;
  let bytes: Uint8Array<ArrayBuffer>;
  if (!body) {
    bytes = new Uint8Array(await res.arrayBuffer());
    onDelta?.(bytes.byteLength);
  } else {
    const reader = body.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        chunks.push(value);
        total += value.byteLength;
        onDelta?.(value.byteLength);
      }
    } finally {
      reader.releaseLock();
    }
    bytes = new Uint8Array(new ArrayBuffer(total));
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
  }

  if (cache) {
    const contentType =
      res.headers.get("content-type") ?? "application/octet-stream";
    await cache
      .put(
        url,
        new Response(bytes, {
          headers: { "content-type": contentType },
        }),
      )
      .catch(() => {
        warnCacheFailure();
      });
  }
  return bytes;
}

async function fetchCachedJson<T>(relPath: string): Promise<T> {
  const bytes = await fetchCachedBytes(relPath);
  return JSON.parse(new TextDecoder().decode(bytes)) as T;
}

async function createSessions(
  buffers: readonly Uint8Array[],
  provider: "webgpu" | "wasm",
): Promise<ort.InferenceSession[]> {
  const created: ort.InferenceSession[] = [];
  try {
    for (const buf of buffers) {
      created.push(
        await ort.InferenceSession.create(buf, {
          executionProviders: [provider],
          graphOptimizationLevel: "all",
        }),
      );
    }
    return created;
  } catch (error) {
    for (const session of created) {
      await session.release().catch(() => {});
    }
    throw error;
  }
}

async function loadEngine(): Promise<SupertonicEngine> {
  const cache = await openModelCache();
  const allCached = cache
    ? (
        await Promise.all(
          ONNX_FILES.map((file) =>
            cache.match(`${MODEL_BASE_URL}/${file}`).catch(() => undefined),
          ),
        )
      ).every(Boolean)
    : false;
  const fetchPhase = allCached ? "loading" : "progress";

  let loadedBytes = 0;
  let lastPercent = -1;
  const onDelta = (delta: number) => {
    loadedBytes += delta;
    const pct = Math.min(
      99,
      Math.floor((loadedBytes / TOTAL_MODEL_BYTES) * 100),
    );
    if (pct > lastPercent) {
      lastPercent = pct;
      reportProgress(pct, fetchPhase);
    }
  };

  reportProgress(0, fetchPhase);
  const [cfg, indexer, ...buffers] = await Promise.all([
    fetchCachedJson<SupertonicConfig>("onnx/tts.json"),
    fetchCachedJson<number[]>("onnx/unicode_indexer.json"),
    ...ONNX_FILES.map((file) => fetchCachedBytes(file, onDelta)),
  ]);

  reportProgress(100, "initializing");
  const caps = await detectWebGpuCapabilities();
  let sessions: ort.InferenceSession[];
  if (caps.webgpu) {
    try {
      sessions = await createSessions(buffers, "webgpu");
    } catch {
      sessions = await createSessions(buffers, "wasm");
    }
  } else {
    sessions = await createSessions(buffers, "wasm");
  }

  const [dp, textEnc, vectorEst, vocoder] = sessions;
  engine = { cfg, indexer, dp, textEnc, vectorEst, vocoder };
  reportProgress(100, "ready");
  return engine;
}

function ensureEngine(): Promise<SupertonicEngine> {
  if (engine) return Promise.resolve(engine);
  if (loadPromise) return loadPromise;
  const next = loadEngine().finally(() => {
    loadPromise = null;
  });
  loadPromise = next;
  return next;
}

function loadVoiceStyle(voice: SupertonicVoiceId): Promise<StyleTensors> {
  const existing = styleCache.get(voice);
  if (existing) return existing;
  const pending = fetchCachedJson<VoiceStyleJson>(`voice_styles/${voice}.json`)
    .then((json) => {
      const ttlData = Float32Array.from(
        (json.style_ttl.data as unknown[]).flat(Infinity) as number[],
      );
      const dpData = Float32Array.from(
        (json.style_dp.data as unknown[]).flat(Infinity) as number[],
      );
      return {
        ttl: new ort.Tensor("float32", ttlData, json.style_ttl.dims),
        dp: new ort.Tensor("float32", dpData, json.style_dp.dims),
      };
    })
    .catch((err: unknown) => {
      styleCache.delete(voice);
      throw err;
    });
  styleCache.set(voice, pending);
  return pending;
}

const EMOJI_PATTERN =
  /[\u{1F600}-\u{1F64F}\u{1F300}-\u{1F5FF}\u{1F680}-\u{1F6FF}\u{1F700}-\u{1F77F}\u{1F780}-\u{1F7FF}\u{1F800}-\u{1F8FF}\u{1F900}-\u{1F9FF}\u{1FA00}-\u{1FA6F}\u{1FA70}-\u{1FAFF}\u{2600}-\u{26FF}\u{2700}-\u{27BF}\u{1F1E6}-\u{1F1FF}]+/gu;

const CHAR_REPLACEMENTS: ReadonlyArray<readonly [string, string]> = [
  ["–", "-"],
  ["‑", "-"],
  ["—", "-"],
  ["_", " "],
  ["\u201C", '"'],
  ["\u201D", '"'],
  ["\u2018", "'"],
  ["\u2019", "'"],
  ["´", "'"],
  ["`", "'"],
  ["[", " "],
  ["]", " "],
  ["|", " "],
  ["/", " "],
  ["#", " "],
  ["→", " "],
  ["←", " "],
  ["@", " at "],
  ["e.g.,", "for example, "],
  ["i.e.,", "that is, "],
];

// Matches Supertonic 3's UnicodeProcessor (NFKD keeps Hangul decomposed into Jamo).
function preprocessText(raw: string, lang: Lang): string {
  let text = raw.normalize("NFKD").replace(EMOJI_PATTERN, "");
  for (const [from, to] of CHAR_REPLACEMENTS) {
    text = text.replaceAll(from, to);
  }
  text = text
    .replace(/[♥☆♡©\\]/g, "")
    .replace(/[<>]/g, "")
    .replace(/ ([,.!?;:'])/g, "$1")
    .replace(/"{2,}/g, '"')
    .replace(/'{2,}/g, "'")
    .replace(/\s+/g, " ")
    .trim();
  if (!text) return "";
  if (!/(?:[.!?;:,'")\]]|[…。」』】〉》›»])$/.test(text)) {
    text += ".";
  }
  return `<${lang}>${text}</${lang}>`;
}

function chunkText(raw: string, maxLen: number): string[] {
  const paragraphs = raw
    .trim()
    .split(/\n\s*\n+/)
    .map((p) => p.trim())
    .filter(Boolean);
  const chunks: string[] = [];
  for (const para of paragraphs) {
    const sentences = para.split(
      /(?<!Mr\.|Mrs\.|Ms\.|Dr\.|Prof\.|Sr\.|Jr\.|Ph\.D\.|etc\.|e\.g\.|i\.e\.|vs\.|Inc\.|Ltd\.|Co\.|Corp\.|St\.|Ave\.|Blvd\.)(?<!\b[A-Z]\.)(?<=[.!?])\s+/,
    );
    let current = "";
    for (const sentence of sentences) {
      if (!current) {
        current = sentence;
      } else if (current.length + sentence.length + 1 <= maxLen) {
        current = `${current} ${sentence}`;
      } else {
        chunks.push(current);
        current = sentence;
      }
    }
    if (current) chunks.push(current);
  }
  return chunks;
}

function disposeTensor(tensor: ort.Tensor | null | undefined): void {
  if (tensor && typeof tensor.dispose === "function") tensor.dispose();
}

function disposeOutputTensors(outputs: Record<string, ort.Tensor>): void {
  for (const tensor of Object.values(outputs)) {
    disposeTensor(tensor);
  }
}

async function synthesizeChunk(
  eng: SupertonicEngine,
  text: string,
  lang: Lang,
  style: StyleTensors,
  speed: number,
): Promise<Float32Array> {
  const processed = preprocessText(text, lang);
  if (!processed) return new Float32Array(0);

  const chars = Array.from(processed);
  const textLen = chars.length;
  const ids = new BigInt64Array(textLen);
  for (let i = 0; i < textLen; i++) {
    const cp = chars[i].codePointAt(0) ?? 0;
    const mapped = cp < eng.indexer.length ? eng.indexer[cp] : -1;
    ids[i] = BigInt(typeof mapped === "number" ? mapped : -1);
  }
  const textMaskData = new Float32Array(textLen).fill(1);
  const textIdsTensor = new ort.Tensor("int64", ids, [1, textLen]);
  const textMaskTensor = new ort.Tensor("float32", textMaskData, [
    1,
    1,
    textLen,
  ]);
  let encOut: Record<string, ort.Tensor> | null = null;
  let latentMaskTensor: ort.Tensor | null = null;
  let totalStepTensor: ort.Tensor | null = null;

  try {
    const dpOut = await eng.dp.run({
      text_ids: textIdsTensor,
      style_dp: style.dp,
      text_mask: textMaskTensor,
    });
    const rawDur = Number(dpOut.duration.data[0] ?? 0.5);
    disposeOutputTensors(dpOut);
    const duration = Math.max(0.1, rawDur / speed);

    encOut = await eng.textEnc.run({
      text_ids: textIdsTensor,
      style_ttl: style.ttl,
      text_mask: textMaskTensor,
    });
    const textEmb = encOut.text_emb;

    const { sample_rate: sampleRate, base_chunk_size: baseChunk } = eng.cfg.ae;
    const { latent_dim: latentDim, chunk_compress_factor: compress } =
      eng.cfg.ttl;
    const chunkSize = baseChunk * compress;
    const wavLen = Math.max(1, Math.floor(duration * sampleRate));
    const latentLen = Math.max(
      1,
      Math.floor((wavLen + chunkSize - 1) / chunkSize),
    );
    const latentDimVal = latentDim * compress;
    const xtShape: [number, number, number] = [1, latentDimVal, latentLen];
    let xtData = new Float32Array(latentDimVal * latentLen);
    for (let i = 0; i < xtData.length; i++) {
      const u1 = Math.max(0.0001, Math.random());
      const u2 = Math.random();
      xtData[i] = Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
    }

    const latentMaskData = new Float32Array(latentLen).fill(1);
    latentMaskTensor = new ort.Tensor("float32", latentMaskData, [
      1,
      1,
      latentLen,
    ]);
    totalStepTensor = new ort.Tensor(
      "float32",
      new Float32Array([DEFAULT_STEPS]),
      [1],
    );

    for (let step = 0; step < DEFAULT_STEPS; step++) {
      const xtTensor = new ort.Tensor("float32", xtData, xtShape);
      const stepTensor = new ort.Tensor(
        "float32",
        new Float32Array([step]),
        [1],
      );
      try {
        const vecOut = await eng.vectorEst.run({
          noisy_latent: xtTensor,
          text_emb: textEmb,
          style_ttl: style.ttl,
          latent_mask: latentMaskTensor,
          text_mask: textMaskTensor,
          current_step: stepTensor,
          total_step: totalStepTensor,
        });
        try {
          xtData = (vecOut.denoised_latent.data as Float32Array).slice();
        } finally {
          disposeOutputTensors(vecOut);
        }
      } finally {
        disposeTensor(xtTensor);
        disposeTensor(stepTensor);
      }
    }

    const vocInTensor = new ort.Tensor("float32", xtData, xtShape);
    try {
      const vocOut = await eng.vocoder.run({ latent: vocInTensor });
      try {
        return (vocOut.wav_tts.data as Float32Array).slice();
      } finally {
        disposeOutputTensors(vocOut);
      }
    } finally {
      disposeTensor(vocInTensor);
    }
  } finally {
    if (encOut) disposeOutputTensors(encOut);
    disposeTensor(latentMaskTensor);
    disposeTensor(totalStepTensor);
    disposeTensor(textIdsTensor);
    disposeTensor(textMaskTensor);
  }
}

async function synthesize(
  text: string,
  lang: Lang,
  voice: SupertonicVoiceId,
  speed = 1,
): Promise<{ audio: Float32Array; sampleRate: number }> {
  const [eng, style] = await Promise.all([
    ensureEngine(),
    loadVoiceStyle(voice),
  ]);
  const maxLen = lang === "ko" ? 120 : 300;
  const chunks = chunkText(text, maxLen);
  if (chunks.length === 0) {
    return { audio: new Float32Array(0), sampleRate: eng.cfg.ae.sample_rate };
  }

  const gapSamples = Math.floor(SILENCE_GAP_SEC * eng.cfg.ae.sample_rate);
  const parts: Float32Array[] = [];
  let totalLen = 0;
  for (let i = 0; i < chunks.length; i++) {
    const wav = await synthesizeChunk(eng, chunks[i], lang, style, speed);
    if (wav.length === 0) continue;
    if (parts.length > 0) totalLen += gapSamples;
    parts.push(wav);
    totalLen += wav.length;
  }

  const merged = new Float32Array(totalLen);
  let offset = 0;
  for (let i = 0; i < parts.length; i++) {
    if (i > 0) offset += gapSamples;
    merged.set(parts[i], offset);
    offset += parts[i].length;
  }
  return { audio: merged, sampleRate: eng.cfg.ae.sample_rate };
}

workerScope.addEventListener("message", (event: MessageEvent<TtsRequest>) => {
  void handleMessage(event.data);
});

async function handleMessage(req: TtsRequest): Promise<void> {
  try {
    switch (req.type) {
      case "load":
        await ensureEngine();
        await loadVoiceStyle(req.voice ?? "M3");
        workerScope.postMessage({
          id: req.id,
          ok: true,
          data: { ready: true },
        });
        return;

      case "speak": {
        const result = await synthesize(
          req.text,
          req.lang,
          req.voice,
          Math.min(1.5, Math.max(0.75, req.speed ?? 1)),
        );
        workerScope.postMessage({ id: req.id, ok: true, data: result }, [
          result.audio.buffer,
        ]);
        return;
      }
    }
  } catch (error) {
    workerScope.postMessage({
      id: req.id,
      ok: false,
      error: error instanceof Error ? error.message : String(error),
    } satisfies TtsResponse);
  }
}
