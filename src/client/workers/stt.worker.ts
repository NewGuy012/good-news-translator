/// <reference lib="webworker" />

import {
  type AutomaticSpeechRecognitionPipeline,
  env,
  pipeline,
} from "@huggingface/transformers";
import {
  type Direction,
  SUPPORTED_LANGUAGES,
  resolveDirection,
} from "../../shared/protocol.ts";
import {
  BROWSER_MODELS,
  type WebGpuCapabilities,
  type WhisperPipelineLike,
  type WorkerProgressMessage,
  type WorkerRpcResponse,
  detectWebGpuCapabilities,
  isHfModelCached,
  makeProgressReporter,
  transcribeWhisperWithPrompt,
} from "./worker-utils.ts";

env.allowLocalModels = false;
env.useBrowserCache = true;

export type SttRequest =
  | { id: number; type: "load" }
  | {
      id: number;
      type: "transcribe";
      audio: Float32Array;
      direction: Direction;
      prompt?: string;
    };

const workerScope = self as unknown as DedicatedWorkerGlobalScope;

let sttPipe: AutomaticSpeechRecognitionPipeline | null = null;
let loadPromise: Promise<AutomaticSpeechRecognitionPipeline> | null = null;

function resolveWhisperDtype(caps: WebGpuCapabilities) {
  if (!caps.shaderF16) {
    return { encoder_model: "q4", decoder_model_merged: "q4" } as const;
  }
  return { encoder_model: "fp16", decoder_model_merged: "q4f16" } as const;
}

async function loadModel(): Promise<AutomaticSpeechRecognitionPipeline> {
  const caps = await detectWebGpuCapabilities();
  if (!caps.webgpu) {
    throw new Error(
      "Browser STT requires WebGPU. Use a WebGPU-capable browser or switch to Local Server.",
    );
  }
  const label = BROWSER_MODELS.whisperLabel;
  const cached = await isHfModelCached(BROWSER_MODELS.whisperModel);
  const pipe = await pipeline(
    "automatic-speech-recognition",
    BROWSER_MODELS.whisperModel,
    {
      device: "webgpu",
      dtype: resolveWhisperDtype(caps),
      progress_callback: makeProgressReporter(
        workerScope,
        "stt",
        label,
        cached,
      ),
    },
  );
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
  workerScope.postMessage({
    type: "progress",
    task: "stt",
    label,
    progress: 100,
    status: "ready",
  } satisfies WorkerProgressMessage);
  return pipe;
}

function ensureModel(): Promise<AutomaticSpeechRecognitionPipeline> {
  if (sttPipe) return Promise.resolve(sttPipe);
  if (loadPromise) return loadPromise;
  const next = loadModel().finally(() => {
    if (loadPromise === next) loadPromise = null;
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

workerScope.addEventListener("message", (event: MessageEvent<SttRequest>) => {
  void handleMessage(event.data);
});

async function handleMessage(req: SttRequest): Promise<void> {
  try {
    switch (req.type) {
      case "load":
        await ensureModel();
        workerScope.postMessage({
          id: req.id,
          ok: true,
          data: { ready: true },
        });
        return;

      case "transcribe": {
        const asr = await ensureModel();
        const { srcLang } = resolveDirection(req.direction);
        // No BPE repetition penalties: they distort repeated Korean UTF-8 byte prefixes.
        const promptedText = req.prompt
          ? await transcribeWhisperWithPrompt(
              asr as unknown as WhisperPipelineLike,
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
    } satisfies WorkerRpcResponse);
  }
}
