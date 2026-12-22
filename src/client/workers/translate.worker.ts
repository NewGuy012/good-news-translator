/// <reference lib="webworker" />

import {
  type TextGenerationPipeline,
  env,
  pipeline,
} from "@huggingface/transformers";
import {
  type TranslationContextItem,
  buildHyMtPrompt,
  buildSermonTranslationMessages,
  buildTranslateGemmaStructuredMessages,
  stripThinkingTags,
} from "../../shared/ai.ts";
import type { Lang } from "../../shared/protocol.ts";
import {
  type WorkerProgressMessage,
  detectWebGpuCapabilities,
  isHfModelCached,
  makeProgressReporter,
} from "./worker-utils.ts";

env.allowLocalModels = false;
env.useBrowserCache = true;

export type WorkerTranslatorEngine = "hymt" | "qwen3" | "translategemma";
export type BrowserTranslatorEngine = "chrome" | WorkerTranslatorEngine;

export type TranslateRequest =
  | { id: number; type: "load"; engine: WorkerTranslatorEngine }
  | { id: number; type: "dispose" }
  | {
      id: number;
      type: "translate";
      engine: WorkerTranslatorEngine;
      text: string;
      srcLang: Lang;
      tgtLang: Lang;
      context?: TranslationContextItem[];
      glossary?: string;
      topic?: string;
    };

export type TranslateResponse =
  | WorkerProgressMessage
  | { id: number; ok: true; data: unknown }
  | { id: number; ok: false; error: string };

const ENGINE_CONFIG: Record<
  WorkerTranslatorEngine,
  { modelId: string; label: string; forceQ4?: boolean }
> = {
  hymt: {
    modelId: "onnx-community/HY-MT1.5-1.8B-ONNX",
    label: "HY-MT1.5",
  },
  qwen3: {
    modelId: "onnx-community/Qwen3-4B-Instruct-2507-ONNX",
    label: "Qwen3-4B",
  },
  translategemma: {
    modelId: "onnx-community/translategemma-text-4b-it-ONNX",
    label: "TranslateGemma 3 4B",
    // Avoids Gemma 3 WebGPU fp16 activation overflow (matches official WebML Space).
    forceQ4: true,
  },
};

const workerScope = self as unknown as DedicatedWorkerGlobalScope;

let activePipe: TextGenerationPipeline | null = null;
let loadedEngine: WorkerTranslatorEngine | null = null;
let loadPromise: Promise<TextGenerationPipeline> | null = null;
let loadingEngine: WorkerTranslatorEngine | null = null;

async function disposeActiveModel(): Promise<void> {
  if (!activePipe) return;
  const previous = activePipe;
  activePipe = null;
  loadedEngine = null;
  await previous.dispose().catch(() => {});
}

async function loadModel(
  engine: WorkerTranslatorEngine,
): Promise<TextGenerationPipeline> {
  if (activePipe && loadedEngine !== engine) {
    await disposeActiveModel();
  }
  const caps = await detectWebGpuCapabilities();
  if (!caps.webgpu) {
    throw new Error(
      "Browser translation requires WebGPU. Use a WebGPU-capable browser or switch to Local Server.",
    );
  }
  const { modelId, label, forceQ4 } = ENGINE_CONFIG[engine];
  const cached = await isHfModelCached(modelId);
  const pipe = await pipeline("text-generation", modelId, {
    device: "webgpu",
    dtype: forceQ4 ? "q4" : caps.shaderF16 ? "q4f16" : "q4",
    progress_callback: makeProgressReporter(
      workerScope,
      "translator",
      label,
      cached,
    ),
  });
  workerScope.postMessage({
    type: "progress",
    task: "translator",
    label,
    progress: 100,
    status: "initializing",
  } satisfies WorkerProgressMessage);
  // Warm up shaders during preload so the first live utterance doesn't stall.
  const warmupMessages =
    engine === "translategemma"
      ? buildTranslateGemmaStructuredMessages("안녕", "ko", "en")
      : [{ role: "user" as const, content: "Hi" }];
  await pipe(warmupMessages, {
    max_new_tokens: 1,
    do_sample: false,
    return_full_text: false,
  }).catch(() => {});
  activePipe = pipe;
  loadedEngine = engine;
  workerScope.postMessage({
    type: "progress",
    task: "translator",
    label,
    progress: 100,
    status: "ready",
  } satisfies WorkerProgressMessage);
  return pipe;
}

function ensureModel(
  engine: WorkerTranslatorEngine,
): Promise<TextGenerationPipeline> {
  if (activePipe && loadedEngine === engine) return Promise.resolve(activePipe);
  if (loadPromise && loadingEngine === engine) return loadPromise;
  const prior = loadPromise;
  loadingEngine = engine;
  const next = (prior ? prior.catch(() => undefined) : Promise.resolve())
    .then(() => loadModel(engine))
    .finally(() => {
      if (loadPromise === next) {
        loadPromise = null;
        loadingEngine = null;
      }
    });
  loadPromise = next;
  return next;
}

function extractGeneratedText(output: unknown): string {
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

workerScope.addEventListener(
  "message",
  (event: MessageEvent<TranslateRequest>) => {
    void handleMessage(event.data);
  },
);

async function handleMessage(req: TranslateRequest): Promise<void> {
  try {
    switch (req.type) {
      case "load":
        await ensureModel(req.engine);
        workerScope.postMessage({
          id: req.id,
          ok: true,
          data: { ready: true },
        });
        return;

      case "dispose":
        if (loadPromise) await loadPromise.catch(() => {});
        await disposeActiveModel();
        workerScope.postMessage({
          id: req.id,
          ok: true,
          data: { disposed: true },
        });
        return;

      case "translate": {
        const pipe = await ensureModel(req.engine);
        const messages =
          req.engine === "translategemma"
            ? buildTranslateGemmaStructuredMessages(
                req.text,
                req.srcLang,
                req.tgtLang,
              )
            : req.engine === "qwen3"
              ? buildSermonTranslationMessages({
                  text: req.text,
                  srcLang: req.srcLang,
                  tgtLang: req.tgtLang,
                  context: req.context,
                  glossary: req.glossary,
                  topic: req.topic,
                })
              : [
                  {
                    role: "user" as const,
                    content: buildHyMtPrompt({
                      text: req.text,
                      srcLang: req.srcLang,
                      tgtLang: req.tgtLang,
                      glossary: req.glossary,
                    }),
                  },
                ];
        const output = await pipe(messages, {
          max_new_tokens: 384,
          do_sample: false,
          ...(req.engine === "hymt" ? { repetition_penalty: 1.05 } : {}),
          return_full_text: false,
        });
        workerScope.postMessage({
          id: req.id,
          ok: true,
          data: { text: extractGeneratedText(output) },
        });
        return;
      }
    }
  } catch (error) {
    workerScope.postMessage({
      id: req.id,
      ok: false,
      error: error instanceof Error ? error.message : String(error),
    } satisfies TranslateResponse);
  }
}
