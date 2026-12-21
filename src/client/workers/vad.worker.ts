/// <reference lib="webworker" />

import { AutoModel, Tensor, env } from "@huggingface/transformers";

env.allowLocalModels = false;
env.useBrowserCache = true;

const SILERO_VAD_MODEL_ID = "onnx-community/silero-vad";
const SAMPLE_RATE = 16_000;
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

function resetState(): void {
  state = new Tensor("float32", new Float32Array(STATE_SIZE), [2, 1, 128]);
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

    const input = new Tensor("float32", req.samples, [1, req.samples.length]);
    const outputs = (await vad({ input, state, sr: srTensor })) as {
      output: Tensor;
      stateN?: Tensor;
      state?: Tensor;
    };
    const nextState = outputs.stateN ?? outputs.state;
    if (nextState) {
      state = nextState;
    }
    const probability = Number(outputs.output.data[0] ?? 0);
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
