/// <reference lib="webworker" />

import {
  type AutomaticSpeechRecognitionPipeline,
  type TextToAudioPipeline,
  type TranslationPipeline,
  env,
  pipeline,
} from "@huggingface/transformers";
import type { Direction, Lang } from "../../shared/protocol.ts";

env.allowLocalModels = false;
env.useBrowserCache = true;

export type WhisperModelId =
  "onnx-community/whisper-base" | "onnx-community/whisper-tiny";
export type NeuralVoiceId = "F1" | "M1";

const NLLB_MODEL_ID = "Xenova/nllb-200-distilled-600M";
const SUPERTONIC_MODEL_ID = "onnx-community/Supertonic-TTS-2-ONNX";

const NLLB_LANG_CODE: Record<Lang, string> = {
  en: "eng_Latn",
  ko: "kor_Hang",
};

const WHISPER_LANG_NAME: Record<Lang, string> = {
  en: "english",
  ko: "korean",
};

export type AiRequest =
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
      file: string;
      progress: number;
      status: string;
    }
  | { id: number; ok: true; data: unknown }
  | { id: number; ok: false; error: string };

const workerScope = self as unknown as DedicatedWorkerGlobalScope;

let sttPipe: AutomaticSpeechRecognitionPipeline | null = null;
let loadedSttModelId: WhisperModelId | null = null;
let translatorPipe: TranslationPipeline | null = null;
let ttsPipe: TextToAudioPipeline | null = null;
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
  return (info: { status?: string; file?: string; progress?: number }) => {
    if (!info.status) return;
    workerScope.postMessage({
      type: "progress",
      task,
      file: info.file ?? "",
      progress: typeof info.progress === "number" ? info.progress : 0,
      status: info.status,
    } satisfies AiResponse);
  };
}

async function ensureStt(
  modelId: WhisperModelId,
): Promise<AutomaticSpeechRecognitionPipeline> {
  if (sttPipe && loadedSttModelId === modelId) return sttPipe;
  const progress_callback = makeProgressReporter("stt");
  if (await hasWebGpu()) {
    try {
      sttPipe = await pipeline("automatic-speech-recognition", modelId, {
        device: "webgpu",
        dtype: {
          encoder_model: "fp32",
          decoder_model_merged: "q4",
        },
        progress_callback,
      });
      loadedSttModelId = modelId;
      return sttPipe;
    } catch {
      // Fall back to quantized WASM if WebGPU shaders fail on this GPU/driver.
    }
  }
  sttPipe = await pipeline("automatic-speech-recognition", modelId, {
    device: "wasm",
    dtype: "q8",
    progress_callback,
  });
  loadedSttModelId = modelId;
  return sttPipe;
}

async function ensureTranslator(): Promise<TranslationPipeline> {
  if (translatorPipe) return translatorPipe;
  const progress_callback = makeProgressReporter("translator");
  translatorPipe = await pipeline("translation", NLLB_MODEL_ID, {
    device: "wasm",
    dtype: "q8",
    progress_callback,
  });
  return translatorPipe;
}

async function ensureTts(): Promise<TextToAudioPipeline> {
  if (ttsPipe) return ttsPipe;
  const progress_callback = makeProgressReporter("tts");
  if (await hasWebGpu()) {
    try {
      ttsPipe = await pipeline("text-to-speech", SUPERTONIC_MODEL_ID, {
        device: "webgpu",
        progress_callback,
      });
      return ttsPipe;
    } catch {
      // Fall back to WASM when WebGPU is unavailable or incompatible.
    }
  }
  ttsPipe = await pipeline("text-to-speech", SUPERTONIC_MODEL_ID, {
    device: "wasm",
    progress_callback,
  });
  return ttsPipe;
}

function normalizeSpeakerUrl(voice: NeuralVoiceId): string {
  return `https://huggingface.co/${SUPERTONIC_MODEL_ID}/resolve/main/voices/${voice}.bin`;
}

workerScope.addEventListener("message", (event: MessageEvent<AiRequest>) => {
  void handleMessage(event.data);
});

async function handleMessage(req: AiRequest): Promise<void> {
  try {
    switch (req.type) {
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
        const options =
          req.direction === "auto"
            ? { task: "transcribe" }
            : {
                task: "transcribe",
                language:
                  WHISPER_LANG_NAME[req.direction === "ko-en" ? "ko" : "en"],
              };
        const output = await asr(req.audio, options);
        const text = Array.isArray(output)
          ? output.map((item) => item.text).join(" ")
          : output.text;
        workerScope.postMessage({
          id: req.id,
          ok: true,
          data: { text: text.trim() },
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
          src_lang: NLLB_LANG_CODE[req.srcLang],
          tgt_lang: NLLB_LANG_CODE[req.tgtLang],
        } as Record<string, unknown>);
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
        const tagged = `<${req.lang}>${req.text}</${req.lang}>`;
        const result = await tts(tagged, {
          speaker_embeddings: normalizeSpeakerUrl(req.voice),
          num_inference_steps: 5,
          speed: req.speed,
        });
        const rawAudio = Array.isArray(result) ? result[0] : result;
        if (!rawAudio) {
          throw new Error("TTS returned no audio.");
        }
        const samples =
          rawAudio.audio instanceof Float32Array
            ? rawAudio.audio.slice()
            : Float32Array.from(rawAudio.audio.flat());
        workerScope.postMessage(
          {
            id: req.id,
            ok: true,
            data: {
              audio: samples,
              sampleRate: rawAudio.sampling_rate,
            },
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
