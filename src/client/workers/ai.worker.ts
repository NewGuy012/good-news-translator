/// <reference lib="webworker" />

import {
  type AutomaticSpeechRecognitionPipeline,
  type TextGenerationPipeline,
  type TextToAudioPipeline,
  type TranslationPipeline,
  env,
  pipeline,
} from "@huggingface/transformers";
import {
  type TranslationContextItem,
  buildHyMtPrompt,
  stripThinkingTags,
} from "../../shared/ai.ts";
import {
  type Direction,
  type Lang,
  SUPPORTED_LANGUAGES,
  resolveDirection,
} from "../../shared/protocol.ts";

env.allowLocalModels = false;
env.useBrowserCache = true;

export type WhisperModelId =
  | "onnx-community/whisper-large-v3-turbo"
  | "onnx-community/whisper-small"
  | "onnx-community/whisper-base"
  | "onnx-community/whisper-tiny";
export type TranslatorModelEngine = "hymt" | "nllb";
export type NeuralVoiceId = "F1" | "M1";

export interface AiCapabilities {
  webgpu: boolean;
  shaderF16: boolean;
  highMemoryGpu: boolean;
}

const WHISPER_LARGE_TURBO_ID: WhisperModelId =
  "onnx-community/whisper-large-v3-turbo";
const HY_MT_MODEL_ID = "onnx-community/HY-MT1.5-1.8B-ONNX";
const NLLB_MODEL_ID = "Xenova/nllb-200-distilled-600M";
const SUPERTONIC_MODEL_ID = "onnx-community/Supertonic-TTS-2-ONNX";
const HIGH_MEM_BUFFER_BYTES = 1_500_000_000;
const WHISPER_MAX_AUDIO_SAMPLES = 16_000 * 30;
const WHISPER_MAX_PROMPT_TOKENS = 160;
const WHISPER_DEFAULT_MAX_TARGET = 448;
const WHISPER_MAX_NEW_TOKENS = 224;

export type AiRequest =
  | { id: number; type: "capabilities" }
  | { id: number; type: "load-stt"; modelId: WhisperModelId }
  | {
      id: number;
      type: "transcribe";
      modelId: WhisperModelId;
      audio: Float32Array;
      direction: Direction;
      prompt?: string;
    }
  | { id: number; type: "load-translator"; engine: TranslatorModelEngine }
  | {
      id: number;
      type: "translate";
      engine: TranslatorModelEngine;
      text: string;
      srcLang: Lang;
      tgtLang: Lang;
      context?: TranslationContextItem[];
      glossary?: string;
    }
  | { id: number; type: "load-tts" }
  | {
      id: number;
      type: "speak";
      text: string;
      lang: Lang;
      voice: NeuralVoiceId;
      speed: number;
    };

export type AiResponse =
  | {
      type: "progress";
      task: "stt" | "translator" | "tts";
      progress: number;
      status: string;
      label?: string;
    }
  | { id: number; ok: true; data: unknown }
  | { id: number; ok: false; error: string };

const workerScope = self as unknown as DedicatedWorkerGlobalScope;

interface GpuAdapterLike {
  features?: { has(name: string): boolean };
  limits?: { maxBufferSize?: number };
}

type ActiveTranslatorPipe =
  | { engine: "hymt"; pipe: TextGenerationPipeline }
  | { engine: "nllb"; pipe: TranslationPipeline };

let sttPipe: AutomaticSpeechRecognitionPipeline | null = null;
let loadedSttModelId: WhisperModelId | null = null;
let sttLoadPromise: Promise<AutomaticSpeechRecognitionPipeline> | null = null;
let sttLoadModelId: WhisperModelId | null = null;
let translatorEntry: ActiveTranslatorPipe | null = null;
let translatorLoadPromise: Promise<ActiveTranslatorPipe> | null = null;
let translatorLoadEngine: TranslatorModelEngine | null = null;
let ttsPipe: TextToAudioPipeline | null = null;
let ttsLoadPromise: Promise<TextToAudioPipeline> | null = null;
let cachedCapabilities: AiCapabilities | null = null;

async function detectCapabilities(): Promise<AiCapabilities> {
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

function makeProgressReporter(
  task: "stt" | "translator" | "tts",
  label?: string,
) {
  return (info: { status?: string; progress?: number }) => {
    if (!info.status) return;
    const isProgress =
      (info.status === "progress_total" || info.status === "progress") &&
      typeof info.progress === "number";
    if (!isProgress && info.status !== "ready") return;
    workerScope.postMessage({
      type: "progress",
      task,
      progress: isProgress ? (info.progress ?? 0) : 100,
      status: info.status,
      ...(label ? { label } : {}),
    } satisfies AiResponse);
  };
}

async function loadSttModel(
  modelId: WhisperModelId,
): Promise<AutomaticSpeechRecognitionPipeline> {
  if (sttPipe && loadedSttModelId !== modelId) {
    const previous = sttPipe;
    sttPipe = null;
    loadedSttModelId = null;
    await previous.dispose().catch(() => {});
  }
  const caps = await detectCapabilities();
  const progress_callback = makeProgressReporter("stt", "Whisper");
  if (modelId === WHISPER_LARGE_TURBO_ID) {
    if (!caps.webgpu) {
      throw new Error(
        "Whisper Large-v3 Turbo requires WebGPU. Switch to Whisper Small, Base, or Tiny on this device.",
      );
    }
    const dtype = caps.shaderF16
      ? ({ encoder_model: "q4f16", decoder_model_merged: "fp16" } as const)
      : ({ encoder_model: "q4", decoder_model_merged: "q4" } as const);
    const pipe = await pipeline("automatic-speech-recognition", modelId, {
      device: "webgpu",
      dtype,
      progress_callback,
    });
    sttPipe = pipe;
    loadedSttModelId = modelId;
    return pipe;
  }
  if (caps.webgpu && caps.shaderF16) {
    try {
      const pipe = await pipeline("automatic-speech-recognition", modelId, {
        device: "webgpu",
        dtype: {
          encoder_model: "fp16",
          decoder_model_merged: "fp16",
        },
        progress_callback,
      });
      sttPipe = pipe;
      loadedSttModelId = modelId;
      return pipe;
    } catch {
      // Fall back to quantized WASM if WebGPU shaders fail on this GPU/driver.
    }
  }
  const pipe = await pipeline("automatic-speech-recognition", modelId, {
    device: "wasm",
    dtype: "q8",
    progress_callback,
  });
  sttPipe = pipe;
  loadedSttModelId = modelId;
  return pipe;
}

function ensureStt(
  modelId: WhisperModelId,
): Promise<AutomaticSpeechRecognitionPipeline> {
  if (sttPipe && loadedSttModelId === modelId) return Promise.resolve(sttPipe);
  if (sttLoadPromise && sttLoadModelId === modelId) return sttLoadPromise;
  const prior = sttLoadPromise;
  sttLoadModelId = modelId;
  const next = (prior ? prior.catch(() => undefined) : Promise.resolve())
    .then(() => loadSttModel(modelId))
    .finally(() => {
      if (sttLoadPromise === next) {
        sttLoadPromise = null;
        sttLoadModelId = null;
      }
    });
  sttLoadPromise = next;
  return next;
}

async function loadTranslatorModel(
  engine: TranslatorModelEngine,
): Promise<ActiveTranslatorPipe> {
  if (translatorEntry && translatorEntry.engine !== engine) {
    const previous = translatorEntry.pipe;
    translatorEntry = null;
    await previous.dispose().catch(() => {});
  }
  if (engine === "hymt") {
    const caps = await detectCapabilities();
    if (!caps.webgpu) {
      throw new Error("HY-MT1.5 requires WebGPU on this device.");
    }
    const progress_callback = makeProgressReporter("translator", "HY-MT1.5");
    const pipe = await pipeline("text-generation", HY_MT_MODEL_ID, {
      device: "webgpu",
      dtype: caps.shaderF16 ? "q4f16" : "q4",
      progress_callback,
    });
    const entry: ActiveTranslatorPipe = { engine: "hymt", pipe };
    translatorEntry = entry;
    return entry;
  }
  const progress_callback = makeProgressReporter("translator", "NLLB-200");
  const pipe = await pipeline("translation", NLLB_MODEL_ID, {
    device: "wasm",
    dtype: "q8",
    progress_callback,
  });
  const entry: ActiveTranslatorPipe = { engine: "nllb", pipe };
  translatorEntry = entry;
  return entry;
}

function ensureTranslator(
  engine: TranslatorModelEngine,
): Promise<ActiveTranslatorPipe> {
  if (translatorEntry && translatorEntry.engine === engine) {
    return Promise.resolve(translatorEntry);
  }
  if (translatorLoadPromise && translatorLoadEngine === engine) {
    return translatorLoadPromise;
  }
  const prior = translatorLoadPromise;
  translatorLoadEngine = engine;
  const next = (prior ? prior.catch(() => undefined) : Promise.resolve())
    .then(() => loadTranslatorModel(engine))
    .finally(() => {
      if (translatorLoadPromise === next) {
        translatorLoadPromise = null;
        translatorLoadEngine = null;
      }
    });
  translatorLoadPromise = next;
  return next;
}

async function loadTtsModel(): Promise<TextToAudioPipeline> {
  const progress_callback = makeProgressReporter("tts");
  const caps = await detectCapabilities();
  if (caps.webgpu) {
    try {
      const pipe = await pipeline("text-to-speech", SUPERTONIC_MODEL_ID, {
        device: "webgpu",
        progress_callback,
      });
      ttsPipe = pipe;
      return pipe;
    } catch {
      // Fall back to WASM when WebGPU is unavailable or incompatible.
    }
  }
  const pipe = await pipeline("text-to-speech", SUPERTONIC_MODEL_ID, {
    device: "wasm",
    progress_callback,
  });
  ttsPipe = pipe;
  return pipe;
}

function ensureTts(): Promise<TextToAudioPipeline> {
  if (ttsPipe) return Promise.resolve(ttsPipe);
  if (ttsLoadPromise) return ttsLoadPromise;
  const next = loadTtsModel().finally(() => {
    ttsLoadPromise = null;
  });
  ttsLoadPromise = next;
  return next;
}

function normalizeSpeakerUrl(voice: NeuralVoiceId): string {
  return `https://huggingface.co/${SUPERTONIC_MODEL_ID}/resolve/main/voices/${voice}.bin`;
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

function extractTtsAudio(result: unknown): {
  samples: Float32Array;
  sampleRate: number;
} {
  const rawAudio: unknown = Array.isArray(result) ? result[0] : result;
  if (
    typeof rawAudio !== "object" ||
    rawAudio === null ||
    !("audio" in rawAudio) ||
    !("sampling_rate" in rawAudio) ||
    typeof rawAudio.sampling_rate !== "number"
  ) {
    throw new Error("TTS returned no audio.");
  }
  const { audio, sampling_rate: sampleRate } = rawAudio;
  let samples: Float32Array;
  if (audio instanceof Float32Array) {
    samples = audio.slice();
  } else if (Array.isArray(audio)) {
    const flat = (audio as unknown[]).flat();
    samples = Float32Array.from(
      flat.filter((v): v is number => typeof v === "number"),
    );
  } else {
    throw new Error("TTS returned invalid audio format.");
  }
  return { samples, sampleRate };
}

workerScope.addEventListener("message", (event: MessageEvent<AiRequest>) => {
  void handleMessage(event.data);
});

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

  const encoded = tokenizer.encode(trimmedPrompt, {
    add_special_tokens: false,
  });
  const promptIds = encoded.slice(-WHISPER_MAX_PROMPT_TOKENS);
  if (promptIds.length === 0) return null;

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
    input_features: unknown;
  };
  const outputTensor = (await asr.model.generate({
    inputs: features.input_features as never,
    decoder_input_ids: initTokens,
    max_new_tokens: maxNewTokens,
    return_timestamps: false,
  })) as { tolist(): unknown };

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
}

function extractHyMtText(output: unknown): string {
  const first: unknown = Array.isArray(output) ? output[0] : output;
  if (
    typeof first !== "object" ||
    first === null ||
    !("generated_text" in first)
  ) {
    return "";
  }
  const { generated_text } = first;
  if (typeof generated_text === "string") {
    return stripThinkingTags(generated_text);
  }
  if (Array.isArray(generated_text)) {
    const last: unknown = generated_text.at(-1);
    if (
      typeof last === "object" &&
      last !== null &&
      "content" in last &&
      typeof last.content === "string"
    ) {
      return stripThinkingTags(last.content);
    }
  }
  return "";
}

async function handleMessage(req: AiRequest): Promise<void> {
  try {
    switch (req.type) {
      case "capabilities":
        workerScope.postMessage({
          id: req.id,
          ok: true,
          data: await detectCapabilities(),
        });
        return;

      case "load-stt":
        await ensureStt(req.modelId);
        workerScope.postMessage({
          id: req.id,
          ok: true,
          data: { ready: true },
        });
        return;

      case "transcribe": {
        const asr = await ensureStt(req.modelId);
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

      case "load-translator":
        await ensureTranslator(req.engine);
        workerScope.postMessage({
          id: req.id,
          ok: true,
          data: { ready: true },
        });
        return;

      case "translate": {
        const entry = await ensureTranslator(req.engine);
        if (entry.engine === "hymt") {
          const prompt = buildHyMtPrompt({
            text: req.text,
            srcLang: req.srcLang,
            tgtLang: req.tgtLang,
            context: req.context,
            glossary: req.glossary,
          });
          const output = await entry.pipe([{ role: "user", content: prompt }], {
            max_new_tokens: 256,
            do_sample: false,
            return_full_text: false,
          });
          workerScope.postMessage({
            id: req.id,
            ok: true,
            data: { text: extractHyMtText(output) },
          });
          return;
        }
        const output = await entry.pipe(req.text, {
          src_lang: SUPPORTED_LANGUAGES[req.srcLang].nllbCode,
          tgt_lang: SUPPORTED_LANGUAGES[req.tgtLang].nllbCode,
        });
        const first = Array.isArray(output) ? output[0] : output;
        const text =
          typeof first === "object" &&
          first !== null &&
          "translation_text" in first &&
          typeof first.translation_text === "string"
            ? first.translation_text
            : "";
        workerScope.postMessage({
          id: req.id,
          ok: true,
          data: { text: text.trim() },
        });
        return;
      }

      case "load-tts":
        await ensureTts();
        workerScope.postMessage({
          id: req.id,
          ok: true,
          data: { ready: true },
        });
        return;

      case "speak": {
        const tts = await ensureTts();
        const safeText = req.text.replace(/[<>]/g, "");
        const tagged = `<${req.lang}>${safeText}</${req.lang}>`;
        const result = await tts(tagged, {
          speaker_embeddings: normalizeSpeakerUrl(req.voice),
          num_inference_steps: 5,
          speed: req.speed,
        });
        const { samples, sampleRate } = extractTtsAudio(result);
        workerScope.postMessage(
          {
            id: req.id,
            ok: true,
            data: { audio: samples, sampleRate },
          },
          [samples.buffer],
        );
        return;
      }
    }
  } catch (error) {
    workerScope.postMessage({
      id: req.id,
      ok: false,
      error: error instanceof Error ? error.message : String(error),
    } satisfies AiResponse);
  }
}
