/// <reference lib="webworker" />

import {
  type AutomaticSpeechRecognitionPipeline,
  env,
  pipeline,
} from "@huggingface/transformers";
import {
  type Direction,
  type Lang,
  SUPPORTED_LANGUAGES,
  resolveDirection,
} from "../../shared/protocol.ts";
import {
  type WebGpuCapabilities,
  type WorkerProgressMessage,
  detectWebGpuCapabilities,
  disposeTensor,
  isHfModelCached,
  makeProgressReporter,
} from "./worker-utils.ts";

env.allowLocalModels = false;
env.useBrowserCache = true;

export type WhisperModelId = "onnx-community/whisper-large-v3-turbo";

export type SttRequest =
  | { id: number; type: "capabilities" }
  | { id: number; type: "load"; modelId: WhisperModelId }
  | {
      id: number;
      type: "transcribe";
      modelId: WhisperModelId;
      audio: Float32Array;
      direction: Direction;
      prompt?: string;
    };

export type SttResponse =
  | WorkerProgressMessage
  | { id: number; ok: true; data: unknown }
  | { id: number; ok: false; error: string };

const WHISPER_MAX_AUDIO_SAMPLES = 16_000 * 30;
const WHISPER_MAX_PROMPT_TOKENS = 160;
const WHISPER_DEFAULT_MAX_TARGET = 448;
const WHISPER_MAX_NEW_TOKENS = 224;

const workerScope = self as unknown as DedicatedWorkerGlobalScope;

let sttPipe: AutomaticSpeechRecognitionPipeline | null = null;
let loadedModelId: WhisperModelId | null = null;
let loadPromise: Promise<AutomaticSpeechRecognitionPipeline> | null = null;
let loadingModelId: WhisperModelId | null = null;

function resolveWhisperDtype(caps: WebGpuCapabilities) {
  if (!caps.shaderF16) {
    return { encoder_model: "q4", decoder_model_merged: "q4" } as const;
  }
  return { encoder_model: "fp16", decoder_model_merged: "q4f16" } as const;
}

async function loadModel(
  modelId: WhisperModelId,
): Promise<AutomaticSpeechRecognitionPipeline> {
  if (sttPipe && loadedModelId !== modelId) {
    const previous = sttPipe;
    sttPipe = null;
    loadedModelId = null;
    await previous.dispose().catch(() => {});
  }
  const caps = await detectWebGpuCapabilities();
  if (!caps.webgpu) {
    throw new Error(
      "Browser STT requires WebGPU. Use a WebGPU-capable browser or switch to Local Server.",
    );
  }
  const label = "Whisper Turbo";
  const cached = await isHfModelCached(modelId);
  const pipe = await pipeline("automatic-speech-recognition", modelId, {
    device: "webgpu",
    dtype: resolveWhisperDtype(caps),
    progress_callback: makeProgressReporter(workerScope, "stt", label, cached),
  });
  workerScope.postMessage({
    type: "progress",
    task: "stt",
    label,
    progress: 100,
    status: "initializing",
  } satisfies WorkerProgressMessage);
  // Warm up shaders during preload so the first live utterance doesn't stall.
  await pipe(new Float32Array(8_000), {
    task: "transcribe",
    language: "korean",
    max_new_tokens: 1,
  }).catch(() => {});
  sttPipe = pipe;
  loadedModelId = modelId;
  workerScope.postMessage({
    type: "progress",
    task: "stt",
    label,
    progress: 100,
    status: "ready",
  } satisfies WorkerProgressMessage);
  return pipe;
}

function ensureModel(
  modelId: WhisperModelId,
): Promise<AutomaticSpeechRecognitionPipeline> {
  if (sttPipe && loadedModelId === modelId) return Promise.resolve(sttPipe);
  if (loadPromise && loadingModelId === modelId) return loadPromise;
  const prior = loadPromise;
  loadingModelId = modelId;
  const next = (prior ? prior.catch(() => undefined) : Promise.resolve())
    .then(() => loadModel(modelId))
    .finally(() => {
      if (loadPromise === next) {
        loadPromise = null;
        loadingModelId = null;
      }
    });
  loadPromise = next;
  return next;
}

function extractAsrText(output: unknown): string {
  if (Array.isArray(output)) {
    return output
      .map((item: unknown) =>
        typeof item === "object" &&
        item !== null &&
        "text" in item &&
        typeof item.text === "string"
          ? item.text
          : "",
      )
      .join(" ")
      .trim();
  }
  if (
    typeof output === "object" &&
    output !== null &&
    "text" in output &&
    typeof output.text === "string"
  ) {
    return output.text.trim();
  }
  return "";
}

interface WhisperGenConfigLike {
  decoder_start_token_id?: number;
  no_timestamps_token_id?: number;
  max_length?: number;
  lang_to_id?: Record<string, number>;
  task_to_id?: Record<string, number>;
}

async function transcribeWithPrompt(
  asr: AutomaticSpeechRecognitionPipeline,
  audio: Float32Array,
  srcLang: Lang,
  prompt: string,
): Promise<string | null> {
  const trimmedPrompt = prompt.trim();
  if (!trimmedPrompt || audio.length > WHISPER_MAX_AUDIO_SAMPLES) return null;

  const genConfig = (
    asr.model as unknown as { generation_config?: WhisperGenConfigLike }
  ).generation_config;
  const tokenizer = asr.tokenizer as unknown as {
    convert_tokens_to_ids(token: string): number | null | undefined;
    encode(text: string, options?: { add_special_tokens?: boolean }): number[];
    decode(
      tokenIds: Array<number | bigint>,
      options?: { skip_special_tokens?: boolean },
    ): string;
  };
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

  const features = (await asr.processor(audio)) as {
    input_features: { dispose?: () => void };
  };
  let outputTensor: { tolist(): unknown; dispose?: () => void } | null = null;
  try {
    outputTensor = (await asr.model.generate({
      inputs: features.input_features as never,
      decoder_input_ids: initTokens,
      max_new_tokens: maxNewTokens,
      return_timestamps: false,
    })) as { tolist(): unknown; dispose?: () => void };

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

workerScope.addEventListener("message", (event: MessageEvent<SttRequest>) => {
  void handleMessage(event.data);
});

async function handleMessage(req: SttRequest): Promise<void> {
  try {
    switch (req.type) {
      case "capabilities":
        workerScope.postMessage({
          id: req.id,
          ok: true,
          data: await detectWebGpuCapabilities(),
        });
        return;

      case "load":
        await ensureModel(req.modelId);
        workerScope.postMessage({
          id: req.id,
          ok: true,
          data: { ready: true },
        });
        return;

      case "transcribe": {
        const asr = await ensureModel(req.modelId);
        const { srcLang } = resolveDirection(req.direction);
        // No BPE repetition penalties: they distort repeated Korean UTF-8 byte prefixes.
        const promptedText = req.prompt
          ? await transcribeWithPrompt(
              asr,
              req.audio,
              srcLang,
              req.prompt,
            ).catch(() => null)
          : null;
        if (promptedText !== null) {
          workerScope.postMessage({
            id: req.id,
            ok: true,
            data: { text: promptedText },
          });
          return;
        }
        const output = await asr(req.audio, {
          task: "transcribe",
          language: SUPPORTED_LANGUAGES[srcLang].whisperName,
        });
        workerScope.postMessage({
          id: req.id,
          ok: true,
          data: { text: extractAsrText(output) },
        });
        return;
      }
    }
  } catch (error) {
    workerScope.postMessage({
      id: req.id,
      ok: false,
      error: error instanceof Error ? error.message : String(error),
    } satisfies SttResponse);
  }
}
