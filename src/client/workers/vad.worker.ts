/// <reference lib="webworker" />

import { AutoModel, Tensor, env } from "@huggingface/transformers";

env.allowLocalModels = false;
env.useBrowserCache = true;

const SILERO_VAD_MODEL_ID = "onnx-community/silero-vad";
const SAMPLE_RATE = 16_000;
const CONTEXT_SAMPLES = 64;
const STATE_SIZE = 2 * 1 * 128;

export type VadRequest =
  | { id: number; type: "load" }
  | { type: "reset" }
  | { id: number; type: "score"; samples: Float32Array };

export type VadResponse =
  | { type: "progress"; progress: number; status: string }
  | { id: number; ok: true; data: unknown }
  | { id: number; ok: false; error: string };

type SileroModel = Awaited<ReturnType<typeof AutoModel.from_pretrained>>;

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

function disposeTensor(tensor: Tensor | undefined): void {
  if (tensor && typeof tensor.dispose === "function") tensor.dispose();
}

function resetState(): void {
  disposeTensor(state);
  state = new Tensor("float32", new Float32Array(STATE_SIZE), [2, 1, 128]);
  context = new Float32Array(CONTEXT_SAMPLES);
}

function ensureModel(): Promise<SileroModel> {
  if (model) return Promise.resolve(model);
  if (loadPromise) return loadPromise;
  const next = AutoModel.from_pretrained(SILERO_VAD_MODEL_ID, {
    dtype: "fp32",
    device: "wasm",
    progress_callback: (info: { status?: string; progress?: number }) => {
      if (!info.status) return;
      const isProgress =
        (info.status === "progress_total" || info.status === "progress") &&
        typeof info.progress === "number";
      if (!isProgress && info.status !== "ready") return;
      workerScope.postMessage({
        type: "progress",
        progress: isProgress ? (info.progress ?? 0) : 100,
        status: info.status,
      } satisfies VadResponse);
    },
  })
    .then((loaded) => {
      model = loaded;
      return loaded;
    })
    .finally(() => {
      loadPromise = null;
    });
  loadPromise = next;
  return next;
}

let messageQueue: Promise<void> = Promise.resolve();

workerScope.addEventListener("message", (event: MessageEvent<VadRequest>) => {
  messageQueue = messageQueue
    .then(() => handleMessage(event.data))
    .catch(() => {});
});

async function handleMessage(req: VadRequest): Promise<void> {
  if (req.type === "reset") {
    resetState();
    return;
  }
  try {
    const vad = await ensureModel();
    if (req.type === "load") {
      workerScope.postMessage({
        id: req.id,
        ok: true,
        data: { ready: true },
      } satisfies VadResponse);
      return;
    }

    // Silero VAD v5 expects 64 rolling left-context samples prepended to each 512-sample frame.
    const frame = req.samples;
    const windowSamples = new Float32Array(CONTEXT_SAMPLES + frame.length);
    windowSamples.set(context, 0);
    windowSamples.set(frame, CONTEXT_SAMPLES);
    if (frame.length >= CONTEXT_SAMPLES) {
      context.set(frame.subarray(frame.length - CONTEXT_SAMPLES));
    } else {
      context.copyWithin(0, frame.length);
      context.set(frame, CONTEXT_SAMPLES - frame.length);
    }

    const input = new Tensor("float32", windowSamples, [
      1,
      windowSamples.length,
    ]);
    let probability = 0;
    try {
      const outputs = (await vad({ input, state, sr: srTensor })) as {
        output: Tensor;
        stateN?: Tensor;
        state?: Tensor;
      };
      const nextState = outputs.stateN ?? outputs.state;
      if (nextState && nextState !== state) {
        disposeTensor(state);
        state = nextState;
      }
      probability = Number(outputs.output.data[0] ?? 0);
      disposeTensor(outputs.output);
    } finally {
      disposeTensor(input);
    }
    workerScope.postMessage({
      id: req.id,
      ok: true,
      data: { probability },
    } satisfies VadResponse);
  } catch (error) {
    workerScope.postMessage({
      id: req.id,
      ok: false,
      error: error instanceof Error ? error.message : String(error),
    } satisfies VadResponse);
  }
}
