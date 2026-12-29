interface WebGpuCapabilities {
  webgpu: boolean;
  shaderF16: boolean;
}

export type WorkerProgressMessage = {
  type: "progress";
  task: "stt" | "translator" | "vad" | "tts";
  progress: number;
  status: string;
  label?: string;
};

export type WorkerDeltaMessage = {
  type: "delta";
  id: number;
  text: string;
};

export type WorkerChunkMessage = {
  type: "chunk";
  eventType: "interim" | "utterance";
  audio: Float32Array;
  flushed?: boolean;
};

export type WorkerRpcResponse =
  | WorkerProgressMessage
  | WorkerDeltaMessage
  | WorkerChunkMessage
  | { id: number; ok: true; data: unknown }
  | { id: number; ok: false; error: string };

export const BROWSER_MODELS = {
  sttModel: "onnx-community/cohere-transcribe-2.0-nano-ONNX",
  sttLabel: "Cohere 2.0 Nano",
  translatorModel: "onnx-community/Qwen3-4B-Instruct-2507-ONNX",
  translatorLabel: "Qwen3-4B",
  ttsModel: "Supertone/supertonic-3",
  ttsLabel: "Supertonic 3",
  vadModel: "onnx-community/silero-vad",
} as const;

export function disposeTensor(
  tensor: { dispose?: () => void } | null | undefined,
): void {
  if (tensor && typeof tensor.dispose === "function") tensor.dispose();
}

interface GpuAdapterLike {
  features?: { has(name: string): boolean };
}

let cachedCapabilities: WebGpuCapabilities | null = null;

export async function detectWebGpuCapabilities(): Promise<WebGpuCapabilities> {
  if (cachedCapabilities !== null) return cachedCapabilities;
  try {
    const nav = navigator as {
      gpu?: { requestAdapter(): Promise<GpuAdapterLike | null> };
    };
    const adapter = nav.gpu ? await nav.gpu.requestAdapter() : null;
    if (!adapter) {
      cachedCapabilities = {
        webgpu: false,
        shaderF16: false,
      };
      return cachedCapabilities;
    }
    const shaderF16 = adapter.features?.has("shader-f16") ?? false;
    cachedCapabilities = {
      webgpu: true,
      shaderF16,
    };
  } catch {
    cachedCapabilities = {
      webgpu: false,
      shaderF16: false,
    };
  }
  return cachedCapabilities;
}

export async function isHfModelCached(modelId: string): Promise<boolean> {
  try {
    if (!("caches" in self)) return false;
    const cache = await caches.open("transformers-cache");
    const keys = await cache.keys();
    const prefix = `https://huggingface.co/${modelId}/resolve/`;
    return keys.some(
      (req) =>
        req.url.startsWith(prefix) &&
        (req.url.endsWith(".onnx") || req.url.includes(".onnx_data")),
    );
  } catch {
    return false;
  }
}

interface ProgressCallbackInfo {
  status?: string;
  progress?: number;
}

export function createProgressCallback(
  emit: (progress: number, status: string) => void,
  options?: { cached?: boolean },
): (info: ProgressCallbackInfo) => void {
  let sawTotal = false;
  let lastPercent = -1;
  let emittedInit = false;
  return (info) => {
    if (!info.status) return;
    if (info.status === "ready") {
      lastPercent = 100;
      emit(100, "ready");
      return;
    }
    // Transformers.js emits progress_total followed by per-file progress on every chunk.
    if (info.status === "progress_total") {
      sawTotal = true;
    } else if (info.status !== "progress" || sawTotal) {
      return;
    }
    if (typeof info.progress !== "number" || !Number.isFinite(info.progress)) {
      return;
    }
    if (info.progress >= 100) {
      if (!emittedInit) {
        emittedInit = true;
        lastPercent = 100;
        emit(100, "initializing");
      }
      return;
    }
    const pct = Math.min(99, Math.max(0, Math.floor(info.progress)));
    if (pct <= lastPercent) return;
    lastPercent = pct;
    emit(pct, options?.cached ? "loading" : info.status);
  };
}

export function makeProgressReporter(
  scope: DedicatedWorkerGlobalScope,
  task: WorkerProgressMessage["task"],
  label?: string,
  cached?: boolean,
) {
  return createProgressCallback(
    (progress, status) => {
      scope.postMessage({
        type: "progress",
        task,
        progress,
        status,
        ...(label ? { label } : {}),
      } satisfies WorkerProgressMessage);
    },
    cached ? { cached: true } : undefined,
  );
}

export function postTaskStatus(
  scope: DedicatedWorkerGlobalScope,
  task: WorkerProgressMessage["task"],
  status: string,
  label?: string,
  progress = 100,
): void {
  scope.postMessage({
    type: "progress",
    task,
    progress,
    status,
    ...(label ? { label } : {}),
  } satisfies WorkerProgressMessage);
}

export function postRpcError(
  scope: DedicatedWorkerGlobalScope,
  id: number,
  error: unknown,
): void {
  scope.postMessage({
    id,
    ok: false,
    error: error instanceof Error ? error.message : String(error),
  } satisfies WorkerRpcResponse);
}
