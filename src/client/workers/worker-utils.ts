import type { Lang } from "../../shared/protocol.ts";

export interface WebGpuCapabilities {
  webgpu: boolean;
  shaderF16: boolean;
}

export type WorkerProgressMessage = {
  type: "progress";
  task: "stt" | "translator" | "vad";
  progress: number;
  status: string;
  label?: string;
};

export type WorkerRpcResponse =
  | WorkerProgressMessage
  | { id: number; ok: true; data: unknown }
  | { id: number; ok: false; error: string };

export const BROWSER_MODELS = {
  whisperModel: "onnx-community/whisper-large-v3-turbo",
  whisperLabel: "Whisper Turbo",
  translatorModel: "onnx-community/Qwen3-4B-Instruct-2507-ONNX",
  translatorLabel: "Qwen3-4B",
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

const WHISPER_MAX_AUDIO_SAMPLES = 16_000 * 30;
const WHISPER_MAX_PROMPT_TOKENS = 160;
const WHISPER_DEFAULT_MAX_TARGET = 448;
const WHISPER_MAX_NEW_TOKENS = 224;

interface WhisperGenConfigLike {
  decoder_start_token_id?: number;
  no_timestamps_token_id?: number;
  max_length?: number;
  lang_to_id?: Record<string, number>;
  task_to_id?: Record<string, number>;
}

export interface WhisperPipelineLike {
  model: {
    generation_config?: WhisperGenConfigLike;
    generate(options: {
      inputs: unknown;
      decoder_input_ids: number[];
      max_new_tokens: number;
      return_timestamps: boolean;
    }): Promise<{ tolist(): unknown; dispose?: () => void }>;
  };
  tokenizer: {
    convert_tokens_to_ids?: (token: string) => number | null | undefined;
    encode?: (
      text: string,
      options?: { add_special_tokens?: boolean },
    ) => number[];
    decode: (
      tokenIds: Array<number | bigint>,
      options?: { skip_special_tokens?: boolean },
    ) => string;
  };
  processor: (
    audio: Float32Array,
  ) => Promise<{ input_features: { dispose?: () => void } }>;
}

export async function transcribeWhisperWithPrompt(
  asr: WhisperPipelineLike,
  audio: Float32Array,
  srcLang: Lang,
  prompt: string,
): Promise<string | null> {
  const trimmedPrompt = prompt.trim();
  if (!trimmedPrompt || audio.length > WHISPER_MAX_AUDIO_SAMPLES) return null;

  const genConfig = asr.model.generation_config;
  const tokenizer = asr.tokenizer;
  if (
    !genConfig ||
    typeof tokenizer.convert_tokens_to_ids !== "function" ||
    typeof tokenizer.encode !== "function"
  ) {
    return null;
  }

  const startOfPrev = tokenizer.convert_tokens_to_ids("<|startofprev|>");
  const startOfTranscript = genConfig.decoder_start_token_id;
  const langId = genConfig.lang_to_id?.[`<|${srcLang}|>`];
  const taskId = genConfig.task_to_id?.transcribe;
  const noTimestampsId = genConfig.no_timestamps_token_id;
  if (
    typeof startOfPrev !== "number" ||
    typeof startOfTranscript !== "number" ||
    typeof langId !== "number" ||
    typeof taskId !== "number" ||
    typeof noTimestampsId !== "number"
  ) {
    return null;
  }

  // Trim at character/word boundaries before encoding so multi-byte UTF-8 Hangul tokens
  // are never sliced mid-character when capping prompt length.
  let promptSlice = trimmedPrompt;
  let promptIds = tokenizer.encode(promptSlice, { add_special_tokens: false });
  while (
    promptIds.length > WHISPER_MAX_PROMPT_TOKENS &&
    promptSlice.length > 1
  ) {
    const excessRatio = WHISPER_MAX_PROMPT_TOKENS / promptIds.length;
    const targetLen = Math.max(
      1,
      Math.min(
        promptSlice.length - 1,
        Math.floor(promptSlice.length * excessRatio * 0.95),
      ),
    );
    const cut = promptSlice.slice(-targetLen);
    const spaceIdx = cut.indexOf(" ");
    promptSlice =
      spaceIdx > 0 && spaceIdx < cut.length - 4
        ? cut.slice(spaceIdx + 1).trim()
        : cut.trim();
    if (!promptSlice) break;
    promptIds = tokenizer.encode(promptSlice, { add_special_tokens: false });
  }
  if (promptIds.length === 0 || promptIds.length > WHISPER_MAX_PROMPT_TOKENS) {
    return null;
  }

  const initTokens = [
    startOfPrev,
    ...promptIds,
    startOfTranscript,
    langId,
    taskId,
    noTimestampsId,
  ];
  const maxTarget = genConfig.max_length ?? WHISPER_DEFAULT_MAX_TARGET;
  const maxNewTokens = Math.min(
    WHISPER_MAX_NEW_TOKENS,
    Math.max(32, maxTarget - initTokens.length),
  );

  const features = await asr.processor(audio);
  let outputTensor: { tolist(): unknown; dispose?: () => void } | null = null;
  try {
    outputTensor = await asr.model.generate({
      inputs: features.input_features,
      decoder_input_ids: initTokens,
      max_new_tokens: maxNewTokens,
      return_timestamps: false,
    });

    const rows = outputTensor.tolist();
    const sequence = Array.isArray(rows)
      ? Array.isArray(rows[0])
        ? rows[0]
        : rows
      : [];
    const generatedIds = sequence
      .slice(initTokens.length)
      .filter(
        (id): id is number | bigint =>
          typeof id === "number" || typeof id === "bigint",
      );
    return tokenizer.decode(generatedIds, { skip_special_tokens: true }).trim();
  } finally {
    disposeTensor(outputTensor);
    disposeTensor(features.input_features);
  }
}
