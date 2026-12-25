/// <reference lib="webworker" />

import {
  type AutomaticSpeechRecognitionPipeline,
  env,
  pipeline,
} from "@huggingface/transformers";
import { type Direction, resolveDirection } from "../../shared/protocol.ts";
import {
  BROWSER_MODELS,
  type WorkerProgressMessage,
  type WorkerRpcResponse,
  detectWebGpuCapabilities,
  isHfModelCached,
  makeProgressReporter,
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
    };

const workerScope = self as unknown as DedicatedWorkerGlobalScope;

let sttPipe: AutomaticSpeechRecognitionPipeline | null = null;
let loadPromise: Promise<AutomaticSpeechRecognitionPipeline> | null = null;

async function loadModel(): Promise<AutomaticSpeechRecognitionPipeline> {
  const caps = await detectWebGpuCapabilities();
  if (!caps.webgpu) {
    throw new Error(
      "Browser STT requires WebGPU. Use a WebGPU-capable browser or switch to Local Server.",
    );
  }
  const { sttModel, sttLabel } = BROWSER_MODELS;
  const cached = await isHfModelCached(sttModel);
  const pipe = await pipeline("automatic-speech-recognition", sttModel, {
    device: "webgpu",
    dtype: caps.shaderF16 ? "q4f16" : "q4",
    progress_callback: makeProgressReporter(
      workerScope,
      "stt",
      sttLabel,
      cached,
    ),
  });
  workerScope.postMessage({
    type: "progress",
    task: "stt",
    label: sttLabel,
    progress: 100,
    status: "initializing",
  } satisfies WorkerProgressMessage);
  // Warm up shaders during preload so the first live utterance doesn't stall.
  await pipe(new Float32Array(8_000), {
    language: "ko",
    transcript_mode: "clean",
    max_new_tokens: 4,
  }).catch(() => {});
  sttPipe = pipe;
  workerScope.postMessage({
    type: "progress",
    task: "stt",
    label: sttLabel,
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
        const output = await asr(req.audio, {
          language: srcLang,
          transcript_mode: "clean",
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
