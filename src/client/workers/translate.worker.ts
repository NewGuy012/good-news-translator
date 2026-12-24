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

export type TranslateRequest =
  | { id: number; type: "load" }
  | {
      id: number;
      type: "translate";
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

const QWEN3_MODEL_ID = "onnx-community/Qwen3-4B-Instruct-2507-ONNX";
const QWEN3_LABEL = "Qwen3-4B";

const workerScope = self as unknown as DedicatedWorkerGlobalScope;

let activePipe: TextGenerationPipeline | null = null;
let loadPromise: Promise<TextGenerationPipeline> | null = null;

async function loadModel(): Promise<TextGenerationPipeline> {
  const caps = await detectWebGpuCapabilities();
  if (!caps.webgpu) {
    throw new Error(
      "Browser translation requires WebGPU. Use a WebGPU-capable browser or switch to Local Server.",
    );
  }
  const cached = await isHfModelCached(QWEN3_MODEL_ID);
  const pipe = await pipeline("text-generation", QWEN3_MODEL_ID, {
    device: "webgpu",
    dtype: caps.shaderF16 ? "q4f16" : "q4",
    progress_callback: makeProgressReporter(
      workerScope,
      "translator",
      QWEN3_LABEL,
      cached,
    ),
  });
  workerScope.postMessage({
    type: "progress",
    task: "translator",
    label: QWEN3_LABEL,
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
  workerScope.postMessage({
    type: "progress",
    task: "translator",
    label: QWEN3_LABEL,
    progress: 100,
    status: "ready",
  } satisfies WorkerProgressMessage);
  return pipe;
}

function ensureModel(): Promise<TextGenerationPipeline> {
  if (activePipe) return Promise.resolve(activePipe);
  if (loadPromise) return loadPromise;
  const next = loadModel().finally(() => {
    if (loadPromise === next) loadPromise = null;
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
        await ensureModel();
        workerScope.postMessage({
          id: req.id,
          ok: true,
          data: { ready: true },
        });
        return;

      case "translate": {
        const pipe = await ensureModel();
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
