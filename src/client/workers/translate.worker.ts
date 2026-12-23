/// <reference lib="webworker" />

import {
  type TextGenerationPipeline,
  env,
  pipeline,
} from "@huggingface/transformers";
import {
  type TranslationContextItem,
  buildSermonTranslationMessages,
  computeMaxTranslationTokens,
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

export type WorkerTranslatorEngine = "qwen3";

export type TranslateRequest =
  | { id: number; type: "load"; engine: WorkerTranslatorEngine }
  | {
      id: number;
      type: "translate";
      engine: WorkerTranslatorEngine;
      text: string;
      srcLang: Lang;
      tgtLang: Lang;
      context?: TranslationContextItem[];
      glossary?: string;
      weeklyGlossary?: string;
      topic?: string;
      notes?: string;
    };

export type TranslateResponse =
  | WorkerProgressMessage
  | { id: number; ok: true; data: unknown }
  | { id: number; ok: false; error: string };

const ENGINE_CONFIG: Record<
  WorkerTranslatorEngine,
  { modelId: string; label: string }
> = {
  qwen3: {
    modelId: "onnx-community/Qwen3-4B-Instruct-2507-ONNX",
    label: "Qwen3-4B",
  },
};

const workerScope = self as unknown as DedicatedWorkerGlobalScope;

let activePipe: TextGenerationPipeline | null = null;
let loadedEngine: WorkerTranslatorEngine | null = null;
let loadPromise: Promise<TextGenerationPipeline> | null = null;
let loadingEngine: WorkerTranslatorEngine | null = null;

async function loadModel(
  engine: WorkerTranslatorEngine,
): Promise<TextGenerationPipeline> {
  const caps = await detectWebGpuCapabilities();
  if (!caps.webgpu) {
    throw new Error(
      "Browser translation requires WebGPU. Use a WebGPU-capable browser or switch to Local Server.",
    );
  }
  const { modelId, label } = ENGINE_CONFIG[engine];
  const cached = await isHfModelCached(modelId);
  const pipe = await pipeline("text-generation", modelId, {
    device: "webgpu",
    dtype: caps.shaderF16 ? "q4f16" : "q4",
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
  await pipe([{ role: "user" as const, content: "Hi" }], {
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

      case "translate": {
        const pipe = await ensureModel(req.engine);
        const messages = buildSermonTranslationMessages({
          text: req.text,
          srcLang: req.srcLang,
          tgtLang: req.tgtLang,
          context: req.context,
          glossary: req.glossary,
          weeklyGlossary: req.weeklyGlossary,
          topic: req.topic,
          notes: req.notes,
        });
        const output = await pipe(messages, {
          max_new_tokens: computeMaxTranslationTokens(req.text, req.tgtLang),
          do_sample: false,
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
