export interface WebGpuCapabilities {
  webgpu: boolean;
  shaderF16: boolean;
  highMemoryGpu: boolean;
}

export type WorkerProgressMessage = {
  type: "progress";
  task: "stt" | "translator" | "tts";
  progress: number;
  status: string;
  label?: string;
};

interface GpuAdapterLike {
  features?: { has(name: string): boolean };
  limits?: { maxBufferSize?: number };
}

const HIGH_MEM_BUFFER_BYTES = 1_500_000_000;

let cachedCapabilities: WebGpuCapabilities | null = null;

export async function detectWebGpuCapabilities(): Promise<WebGpuCapabilities> {
  if (cachedCapabilities !== null) return cachedCapabilities;
  try {
    const nav = navigator as {
      deviceMemory?: number;
      gpu?: { requestAdapter(): Promise<GpuAdapterLike | null> };
    };
    const adapter = nav.gpu ? await nav.gpu.requestAdapter() : null;
    if (!adapter) {
      cachedCapabilities = {
        webgpu: false,
        shaderF16: false,
        highMemoryGpu: false,
      };
      return cachedCapabilities;
    }
    const shaderF16 = adapter.features?.has("shader-f16") ?? false;
    const maxBufferSize = adapter.limits?.maxBufferSize ?? 0;
    const deviceMemory = nav.deviceMemory ?? 8;
    cachedCapabilities = {
      webgpu: true,
      shaderF16,
      highMemoryGpu:
        shaderF16 &&
        maxBufferSize >= HIGH_MEM_BUFFER_BYTES &&
        deviceMemory >= 8,
    };
  } catch {
    cachedCapabilities = {
      webgpu: false,
      shaderF16: false,
      highMemoryGpu: false,
    };
  }
  return cachedCapabilities;
}

export function makeProgressReporter(
  scope: DedicatedWorkerGlobalScope,
  task: WorkerProgressMessage["task"],
  label?: string,
) {
  return (info: { status?: string; progress?: number }) => {
    if (!info.status) return;
    const isProgress =
      (info.status === "progress_total" || info.status === "progress") &&
      typeof info.progress === "number";
    if (!isProgress && info.status !== "ready") return;
    scope.postMessage({
      type: "progress",
      task,
      progress: isProgress ? (info.progress ?? 0) : 100,
      status: info.status,
      ...(label ? { label } : {}),
    } satisfies WorkerProgressMessage);
  };
}
