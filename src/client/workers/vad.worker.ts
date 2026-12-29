/// <reference lib="webworker" />

import {
  PreTrainedModel,
  PretrainedConfig,
  Tensor,
  env,
} from "@huggingface/transformers";
import {
  type ChunkEvent,
  VadChunker,
  type VadChunkerOptions,
  VadFrameQueue,
} from "../../shared/vad.ts";
import {
  BROWSER_MODELS,
  type WorkerChunkMessage,
  type WorkerRpcResponse,
  disposeTensor,
  isHfModelCached,
  makeProgressReporter,
  postRpcError,
  postTaskStatus,
} from "./worker-utils.ts";

env.allowLocalModels = false;
env.useBrowserCache = true;
// Tiny [1, 576] LSTM is faster on 1 WASM thread than 4-thread pthread barriers under COOP/COEP.
if (env.backends?.onnx?.wasm) {
  env.backends.onnx.wasm.numThreads = 1;
}

const SAMPLE_RATE = 16_000;
const CONTEXT_SAMPLES = 64;
const FRAME_SAMPLES = 512;
const STATE_SIZE = 2 * 1 * 128;

export type VadRequest =
  | { id: number; type: "load" }
  | { type: "reset" }
  | { type: "detach-pcm" }
  | {
      type: "attach-pcm";
      port: MessagePort;
      options?: VadChunkerOptions;
    }
  | { type: "configure"; options?: VadChunkerOptions }
  | { id: number; type: "flush" };

type SileroModel = Awaited<ReturnType<typeof PreTrainedModel.from_pretrained>>;

const workerScope = self as unknown as DedicatedWorkerGlobalScope;
const srTensor = new Tensor(
  "int64",
  BigInt64Array.from([BigInt(SAMPLE_RATE)]),
  [1],
);

let model: SileroModel | null = null;
let loadPromise: Promise<SileroModel> | null = null;
let state = new Tensor("float32", new Float32Array(STATE_SIZE), [2, 1, 128]);
let context = new Float32Array(CONTEXT_SAMPLES);
const reusableWindow = new Float32Array(CONTEXT_SAMPLES + FRAME_SAMPLES);
const chunker = new VadChunker();
let pcmPort: MessagePort | null = null;
let streamEpoch = 0;
const frameQueue = new VadFrameQueue({
  onBusySkip: () => {
    resetModelState();
  },
  onFrame: async ({ samples, rms }, busy, isCurrent) => {
    const prob = busy ? null : await scoreFrame(samples, isCurrent);
    if (!isCurrent()) return;
    emitChunkEvents(chunker.push(samples, rms, prob));
  },
});

function resetModelState(): void {
  disposeTensor(state);
  state = new Tensor("float32", new Float32Array(STATE_SIZE), [2, 1, 128]);
  context = new Float32Array(CONTEXT_SAMPLES);
}

function detachPcm(): void {
  streamEpoch += 1;
  frameQueue.reset();
  if (pcmPort) {
    pcmPort.onmessage = null;
    pcmPort.close();
    pcmPort = null;
  }
}

function emitChunkEvents(events: ChunkEvent[], flushed = false): void {
  for (const ev of events) {
    const audio = ev.audio;
    const transfer =
      audio.byteOffset === 0 && audio.byteLength === audio.buffer.byteLength
        ? [audio.buffer]
        : [];
    workerScope.postMessage(
      {
        type: "chunk",
        eventType: ev.type,
        audio,
        ...(flushed ? { flushed: true } : {}),
      } satisfies WorkerChunkMessage,
      transfer,
    );
  }
}

function ensureModel(): Promise<SileroModel> {
  if (model) return Promise.resolve(model);
  if (loadPromise) return loadPromise;
  const next = isHfModelCached(BROWSER_MODELS.vadModel)
    .then((cached) =>
      // onnx-community/silero-vad lacks config.json; supply PretrainedConfig to avoid 404 fallback.
      PreTrainedModel.from_pretrained(BROWSER_MODELS.vadModel, {
        config: new PretrainedConfig({ model_type: "custom" }),
        dtype: "fp32",
        device: "wasm",
        progress_callback: makeProgressReporter(
          workerScope,
          "vad",
          "Silero VAD",
          cached,
        ),
      }),
    )
    .then((loaded) => {
      model = loaded;
      postTaskStatus(workerScope, "vad", "ready", "Silero VAD");
      return loaded;
    })
    .finally(() => {
      loadPromise = null;
    });
  loadPromise = next;
  return next;
}

async function scoreFrame(
  frame: Float32Array,
  isCurrent: () => boolean,
): Promise<number | null> {
  const vad = model;
  if (!vad) return null;
  const windowSamples =
    frame.length === FRAME_SAMPLES
      ? reusableWindow
      : new Float32Array(CONTEXT_SAMPLES + frame.length);
  windowSamples.set(context, 0);
  windowSamples.set(frame, CONTEXT_SAMPLES);

  const input = new Tensor("float32", windowSamples, [1, windowSamples.length]);
  try {
    const outputs = (await vad({ input, state, sr: srTensor })) as {
      output: Tensor;
      stateN?: Tensor;
      state?: Tensor;
    };
    const nextState = outputs.stateN ?? outputs.state;
    if (!isCurrent()) {
      if (nextState && nextState !== state) disposeTensor(nextState);
      disposeTensor(outputs.output);
      return null;
    }
    if (nextState && nextState !== state) {
      disposeTensor(state);
      state = nextState;
    }
    const probability = Number(outputs.output.data[0] ?? 0);
    disposeTensor(outputs.output);
    // Advance rolling context only after inference succeeds so state stays aligned on errors.
    if (frame.length >= CONTEXT_SAMPLES) {
      context.set(frame.subarray(frame.length - CONTEXT_SAMPLES));
    } else {
      context.copyWithin(0, frame.length);
      context.set(frame, CONTEXT_SAMPLES - frame.length);
    }
    return Number.isFinite(probability) ? probability : null;
  } catch {
    resetModelState();
    return null;
  } finally {
    disposeTensor(input);
  }
}

workerScope.addEventListener("message", (event: MessageEvent<VadRequest>) => {
  void handleMessage(event.data);
});

async function handleMessage(req: VadRequest): Promise<void> {
  if (req.type === "reset") {
    frameQueue.reset();
    resetModelState();
    chunker.reset();
    return;
  }
  if (req.type === "detach-pcm") {
    detachPcm();
    resetModelState();
    chunker.reset();
    return;
  }
  if (req.type === "configure") {
    chunker.updateOptions(req.options);
    return;
  }
  if (req.type === "attach-pcm") {
    detachPcm();
    resetModelState();
    chunker.reset();
    chunker.updateOptions(req.options);
    const epoch = streamEpoch;
    const port = req.port;
    pcmPort = port;
    port.onmessage = (
      ev: MessageEvent<{ type: string; samples: Float32Array; rms: number }>,
    ) => {
      if (ev.data?.type !== "pcm" || epoch !== streamEpoch) return;
      frameQueue.push({ samples: ev.data.samples, rms: ev.data.rms });
    };
    return;
  }
  if (req.type === "flush") {
    const epoch = streamEpoch;
    try {
      await frameQueue.drain();
      if (epoch === streamEpoch) {
        emitChunkEvents(chunker.flush(), true);
        resetModelState();
      }
      workerScope.postMessage({
        id: req.id,
        ok: true,
        data: { flushed: true },
      } satisfies WorkerRpcResponse);
    } catch (error) {
      postRpcError(workerScope, req.id, error);
    }
    return;
  }
  try {
    await ensureModel();
    workerScope.postMessage({
      id: req.id,
      ok: true,
      data: { ready: true },
    } satisfies WorkerRpcResponse);
  } catch (error) {
    postRpcError(workerScope, req.id, error);
  }
}
