/// <reference lib="webworker" />

import {
  type AutomaticSpeechRecognitionPipeline,
  type TextToAudioPipeline,
  type TranslationPipeline,
  env,
  pipeline,
} from "@huggingface/transformers";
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
  | "onnx-community/whisper-base"
  | "onnx-community/whisper-tiny";
export type NeuralVoiceId = "F1" | "M1";

const WHISPER_LARGE_TURBO_ID: WhisperModelId =
  "onnx-community/whisper-large-v3-turbo";
const NLLB_MODEL_ID = "Xenova/nllb-200-distilled-600M";
const SUPERTONIC_MODEL_ID = "onnx-community/Supertonic-TTS-2-ONNX";

export type AiRequest =
  | { id: number; type: "capabilities" }
  | { id: number; type: "load-stt"; modelId: WhisperModelId }
  | {
      id: number;
      type: "transcribe";
      modelId: WhisperModelId;
      audio: Float32Array;
      direction: Direction;
    }
  | { id: number; type: "load-translator" }
  | {
      id: number;
      type: "translate";
      text: string;
      srcLang: Lang;
      tgtLang: Lang;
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
    }
  | { id: number; ok: true; data: unknown }
  | { id: number; ok: false; error: string };

const workerScope = self as unknown as DedicatedWorkerGlobalScope;

let sttPipe: AutomaticSpeechRecognitionPipeline | null = null;
let loadedSttModelId: WhisperModelId | null = null;
let sttLoadPromise: Promise<AutomaticSpeechRecognitionPipeline> | null = null;
let sttLoadModelId: WhisperModelId | null = null;
let translatorPipe: TranslationPipeline | null = null;
let translatorLoadPromise: Promise<TranslationPipeline> | null = null;
let ttsPipe: TextToAudioPipeline | null = null;
let ttsLoadPromise: Promise<TextToAudioPipeline> | null = null;
let webGpuSupported: boolean | null = null;

async function hasWebGpu(): Promise<boolean> {
  if (webGpuSupported !== null) return webGpuSupported;
  try {
    const gpu = (
      navigator as Navigator & { gpu?: { requestAdapter(): Promise<unknown> } }
    ).gpu;
    webGpuSupported = Boolean(gpu && (await gpu.requestAdapter()));
  } catch {
    webGpuSupported = false;
  }
  return webGpuSupported;
}

function makeProgressReporter(task: "stt" | "translator" | "tts") {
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
  const progress_callback = makeProgressReporter("stt");
  if (modelId === WHISPER_LARGE_TURBO_ID) {
    if (!(await hasWebGpu())) {
      throw new Error(
        "Whisper Large-v3 Turbo requires WebGPU. Switch to Whisper Base or Tiny on this device.",
      );
    }
    const pipe = await pipeline("automatic-speech-recognition", modelId, {
      device: "webgpu",
      dtype: {
        encoder_model: "fp16",
        decoder_model_merged: "q4",
      },
      progress_callback,
    });
    sttPipe = pipe;
    loadedSttModelId = modelId;
    return pipe;
  }
  if (await hasWebGpu()) {
    try {
      const pipe = await pipeline("automatic-speech-recognition", modelId, {
        device: "webgpu",
        dtype: {
          encoder_model: "fp32",
          decoder_model_merged: "q4",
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

function ensureTranslator(): Promise<TranslationPipeline> {
  if (translatorPipe) return Promise.resolve(translatorPipe);
  if (translatorLoadPromise) return translatorLoadPromise;
  const progress_callback = makeProgressReporter("translator");
  const next = pipeline("translation", NLLB_MODEL_ID, {
    device: "wasm",
    dtype: "q8",
    progress_callback,
  })
    .then((pipe) => {
      translatorPipe = pipe;
      return pipe;
    })
    .finally(() => {
      translatorLoadPromise = null;
    });
  translatorLoadPromise = next;
  return next;
}

async function loadTtsModel(): Promise<TextToAudioPipeline> {
  const progress_callback = makeProgressReporter("tts");
  if (await hasWebGpu()) {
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

async function handleMessage(req: AiRequest): Promise<void> {
  try {
    switch (req.type) {
      case "capabilities":
        workerScope.postMessage({
          id: req.id,
          ok: true,
          data: { webgpu: await hasWebGpu() },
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
        const options = {
          task: "transcribe",
          language: SUPPORTED_LANGUAGES[srcLang].whisperName,
          no_repeat_ngram_size: 4,
          repetition_penalty: 1.05,
        };
        const output = await asr(req.audio, options);
        workerScope.postMessage({
          id: req.id,
          ok: true,
          data: { text: extractAsrText(output) },
        });
        return;
      }

      case "load-translator":
        await ensureTranslator();
        workerScope.postMessage({
          id: req.id,
          ok: true,
          data: { ready: true },
        });
        return;

      case "translate": {
        const translator = await ensureTranslator();
        const output = await translator(req.text, {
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
