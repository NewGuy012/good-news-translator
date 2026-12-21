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
  stripThinkingTags,
} from "../../shared/ai.ts";
import type { Lang } from "../../shared/protocol.ts";
import {
  type WorkerProgressMessage,
  detectWebGpuCapabilities,
  makeProgressReporter,
} from "./worker-utils.ts";

env.allowLocalModels = false;
env.useBrowserCache = true;

export type BrowserTranslatorEngine = "hymt" | "qwen3";

export type TranslateRequest =
  | { id: number; type: "load"; engine: BrowserTranslatorEngine }
  | {
      id: number;
      type: "translate";
      engine: BrowserTranslatorEngine;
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

const HY_MT_MODEL_ID = "onnx-community/HY-MT1.5-1.8B-ONNX";
const QWEN3_4B_MODEL_ID = "onnx-community/Qwen3-4B-Instruct-2507-ONNX";

const workerScope = self as unknown as DedicatedWorkerGlobalScope;

let activePipe: TextGenerationPipeline | null = null;
let loadedEngine: BrowserTranslatorEngine | null = null;
let loadPromise: Promise<TextGenerationPipeline> | null = null;
let loadingEngine: BrowserTranslatorEngine | null = null;

async function loadModel(
  engine: BrowserTranslatorEngine,
): Promise<TextGenerationPipeline> {
  if (activePipe && loadedEngine !== engine) {
    const previous = activePipe;
    activePipe = null;
    loadedEngine = null;
    await previous.dispose().catch(() => {});
  }
  const caps = await detectWebGpuCapabilities();
  if (!caps.webgpu) {
    throw new Error(
      "Browser translation requires WebGPU. Use a WebGPU-capable browser or switch to Local Server.",
    );
  }
  const modelId = engine === "qwen3" ? QWEN3_4B_MODEL_ID : HY_MT_MODEL_ID;
  const label = engine === "qwen3" ? "Qwen3-4B" : "HY-MT1.5";
  const pipe = await pipeline("text-generation", modelId, {
    device: "webgpu",
    dtype: caps.shaderF16 ? "q4f16" : "q4",
    progress_callback: makeProgressReporter(workerScope, "translator", label),
  });
  activePipe = pipe;
  loadedEngine = engine;
  return pipe;
}

function ensureModel(
  engine: BrowserTranslatorEngine,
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
        const messages =
          req.engine === "qwen3"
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
                    context: req.context,
                    glossary: req.glossary,
                    topic: req.topic,
                  }),
                },
              ];
        const output = await pipe(messages, {
          max_new_tokens: req.engine === "qwen3" ? 384 : 256,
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
