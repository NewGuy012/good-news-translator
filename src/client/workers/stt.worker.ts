/// <reference lib="webworker" />

import {
  type AutomaticSpeechRecognitionPipeline,
  env,
  pipeline,
} from "@huggingface/transformers";
import { type Direction, resolveDirection } from "../../shared/protocol.ts";
import {
  BROWSER_MODELS,
  type WorkerRpcResponse,
  detectWebGpuCapabilities,
  isHfModelCached,
  makeProgressReporter,
  postRpcError,
  postTaskStatus,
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
  const loadWithDtype = (dtype: "q4f16" | "q4") =>
    pipeline("automatic-speech-recognition", sttModel, {
      device: "webgpu",
      dtype,
      progress_callback: makeProgressReporter(
        workerScope,
        "stt",
        sttLabel,
        cached,
      ),
    });
  let pipe: AutomaticSpeechRecognitionPipeline;
  try {
    pipe = await loadWithDtype(caps.shaderF16 ? "q4f16" : "q4");
  } catch (err) {
    if (!caps.shaderF16) throw err;
    pipe = await loadWithDtype("q4");
  }
  postTaskStatus(workerScope, "stt", "initializing", sttLabel);
  // Warm up shaders during preload; surface errors instead of masking broken WebGPU kernels.
  await pipe(new Float32Array(8_000), {
    language: "ko",
    transcript_mode: "clean",
    max_new_tokens: 4,
  });
  sttPipe = pipe;
  postTaskStatus(workerScope, "stt", "ready", sttLabel);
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
        const durationSec = req.audio.length / 16_000;
        const maxNewTokens = Math.min(
          256,
          Math.max(48, Math.ceil(durationSec * 18)),
        );
        const output = await asr(req.audio, {
          language: srcLang,
          transcript_mode: "clean",
          max_new_tokens: maxNewTokens,
        });
        workerScope.postMessage({
          id: req.id,
          ok: true,
          data: { text: extractAsrText(output) },
        } satisfies WorkerRpcResponse);
        return;
      }
    }
  } catch (error) {
    postRpcError(workerScope, req.id, error);
  }
}
