/// <reference lib="webworker" />

import {
  AutoModelForCausalLM,
  AutoTokenizer,
  DynamicCache,
  type PreTrainedModel,
  type PreTrainedTokenizer,
  Tensor,
  TextStreamer,
  env,
} from "@huggingface/transformers";
import {
  type TranslationContextItem,
  buildSermonTranslationMessages,
  computeMaxTranslationTokens,
  stripThinkingTags,
} from "../../shared/ai.ts";
import type { Lang } from "../../shared/protocol.ts";
import {
  BROWSER_MODELS,
  type WorkerProgressMessage,
  type WorkerRpcResponse,
  detectWebGpuCapabilities,
  disposeTensor,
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

interface TranslatorState {
  model: PreTrainedModel;
  tokenizer: PreTrainedTokenizer;
  prefixKey: string;
  prefixEntries: Record<string, Tensor> | null;
  prefixLen: number;
}

const workerScope = self as unknown as DedicatedWorkerGlobalScope;

let activeState: TranslatorState | null = null;
let loadPromise: Promise<TranslatorState> | null = null;

async function disposeGpuTensors(tensors: Iterable<unknown>): Promise<void> {
  const pending: Promise<unknown>[] = [];
  for (const t of tensors) {
    if (t instanceof Tensor && t.location === "gpu-buffer") {
      pending.push(Promise.resolve(t.dispose()));
    }
  }
  await Promise.all(pending);
}

async function disposePrefix(state: TranslatorState): Promise<void> {
  if (state.prefixEntries) {
    await disposeGpuTensors(Object.values(state.prefixEntries));
  }
  state.prefixEntries = null;
  state.prefixKey = "";
  state.prefixLen = 0;
}

// Keep static system KV tensors immutable across turns; only per-turn growth is disposed.
function makeNonDestructiveCache(baseEntries: Record<string, Tensor>) {
  const baseSet = new Set(Object.values(baseEntries));
  const cache = new DynamicCache();
  Object.assign(cache, baseEntries);
  cache.update = (newEntries: Record<string, Tensor>) => {
    for (const key in newEntries) {
      const prev = cache[key];
      const next = newEntries[key];
      if (
        prev &&
        prev !== next &&
        !baseSet.has(prev) &&
        prev.location === "gpu-buffer"
      ) {
        disposeTensor(prev);
      }
      cache[key] = next;
    }
  };
  return {
    cache,
    disposeNonBase: () =>
      disposeGpuTensors(Object.values(cache).filter((t) => !baseSet.has(t))),
  };
}

async function prefillPrefix(
  state: TranslatorState,
  prefixText: string,
): Promise<boolean> {
  await disposePrefix(state);
  const enc = state.tokenizer(prefixText, {
    add_special_tokens: false,
    return_tensor: true,
  });
  const seqLen = enc.input_ids.dims[1] ?? 0;
  let logits: Tensor | undefined;
  const extracted: Record<string, Tensor> = {};
  try {
    const out = (await state.model({
      input_ids: enc.input_ids,
      attention_mask: enc.attention_mask,
      use_cache: true,
    })) as Record<string, unknown>;
    logits = out.logits instanceof Tensor ? out.logits : undefined;
    const pkv = out.past_key_values;
    if (pkv && typeof pkv === "object") {
      for (const [k, v] of Object.entries(pkv)) {
        if (v instanceof Tensor) extracted[k] = v;
      }
    }
    if (Object.keys(extracted).length === 0) {
      for (const [k, v] of Object.entries(out)) {
        if (k.startsWith("present.") && v instanceof Tensor) {
          extracted[`past_key_values.${k.slice("present.".length)}`] = v;
        }
      }
    }
    if (Object.keys(extracted).length === 0) return false;
    state.prefixKey = prefixText;
    state.prefixEntries = extracted;
    state.prefixLen = seqLen;
    return true;
  } catch (err) {
    await disposeGpuTensors(Object.values(extracted));
    throw err;
  } finally {
    disposeTensor(logits);
    disposeTensor(enc.input_ids);
    disposeTensor(enc.attention_mask);
  }
}

function decodeNewTokens(
  tokenizer: PreTrainedTokenizer,
  output: Tensor,
  promptLen: number,
): string {
  const rows = output.tolist();
  const seq = Array.isArray(rows)
    ? Array.isArray(rows[0])
      ? rows[0]
      : rows
    : [];
  const generatedIds = seq
    .slice(promptLen)
    .filter(
      (id): id is number | bigint =>
        typeof id === "number" || typeof id === "bigint",
    )
    .map(Number);
  return stripThinkingTags(
    tokenizer.decode(generatedIds, { skip_special_tokens: true }),
  );
}

async function generateTranslation(
  state: TranslatorState,
  messages: ReturnType<typeof buildSermonTranslationMessages>,
  maxNewTokens: number,
  onDelta?: (partialText: string) => void,
): Promise<string> {
  const full = state.tokenizer.apply_chat_template(messages, {
    tokenize: false,
    add_generation_prompt: true,
  });
  const prefix = state.tokenizer.apply_chat_template([messages[0]], {
    tokenize: false,
    add_generation_prompt: false,
  });

  let streamer: TextStreamer | undefined;
  if (onDelta) {
    let streamed = "";
    let lastVisible = "";
    streamer = new TextStreamer(state.tokenizer, {
      skip_prompt: true,
      skip_special_tokens: true,
      callback_function: (piece: string) => {
        streamed += piece;
        const visible = stripThinkingTags(streamed);
        if (visible && visible !== lastVisible) {
          lastVisible = visible;
          onDelta(visible);
        }
      },
    });
  }

  if (
    typeof full === "string" &&
    typeof prefix === "string" &&
    full.startsWith(prefix) &&
    prefix.length > 0 &&
    full.length > prefix.length
  ) {
    const suffix = full.slice(prefix.length);
    const hasPrefix =
      (state.prefixKey === prefix && state.prefixEntries !== null) ||
      (await prefillPrefix(state, prefix));
    if (hasPrefix && state.prefixEntries) {
      const enc = state.tokenizer(suffix, {
        add_special_tokens: false,
        return_tensor: true,
      });
      const suffixLen = enc.input_ids.dims[1] ?? 0;
      const attnMask = new Tensor(
        "int64",
        new BigInt64Array(state.prefixLen + suffixLen).fill(1n),
        [1, state.prefixLen + suffixLen],
      );
      const { cache, disposeNonBase } = makeNonDestructiveCache(
        state.prefixEntries,
      );
      let output: Tensor | null = null;
      try {
        output = (await state.model.generate({
          input_ids: enc.input_ids,
          attention_mask: attnMask,
          past_key_values: cache,
          max_new_tokens: maxNewTokens,
          do_sample: false,
          ...(streamer ? { streamer } : {}),
        })) as Tensor;
        return decodeNewTokens(state.tokenizer, output, suffixLen);
      } finally {
        disposeTensor(output);
        disposeTensor(enc.input_ids);
        disposeTensor(enc.attention_mask);
        disposeTensor(attnMask);
        await disposeNonBase();
      }
    }
  }

  // Fallback for templates where system cannot be split cleanly as a prefix.
  const enc = state.tokenizer.apply_chat_template(messages, {
    tokenize: true,
    add_generation_prompt: true,
    return_dict: true,
    return_tensor: true,
  }) as { input_ids: Tensor; attention_mask: Tensor };
  const promptLen = enc.input_ids.dims[1] ?? 0;
  let output: Tensor | null = null;
  try {
    output = (await state.model.generate({
      ...enc,
      max_new_tokens: maxNewTokens,
      do_sample: false,
      ...(streamer ? { streamer } : {}),
    })) as Tensor;
    return decodeNewTokens(state.tokenizer, output, promptLen);
  } finally {
    disposeTensor(output);
    disposeTensor(enc.input_ids);
    disposeTensor(enc.attention_mask);
  }
}

async function loadModel(): Promise<TranslatorState> {
  const caps = await detectWebGpuCapabilities();
  if (!caps.webgpu) {
    throw new Error(
      "Browser translation requires WebGPU. Use a WebGPU-capable browser or switch to Local Server.",
    );
  }
  const { translatorModel, translatorLabel } = BROWSER_MODELS;
  const cached = await isHfModelCached(translatorModel);
  const progress_callback = makeProgressReporter(
    workerScope,
    "translator",
    translatorLabel,
    cached,
  );
  const [tokenizer, model] = await Promise.all([
    AutoTokenizer.from_pretrained(translatorModel),
    AutoModelForCausalLM.from_pretrained(translatorModel, {
      device: "webgpu",
      dtype: caps.shaderF16 ? "q4f16" : "q4",
      progress_callback,
    }),
  ]);
  workerScope.postMessage({
    type: "progress",
    task: "translator",
    label: translatorLabel,
    progress: 100,
    status: "initializing",
  } satisfies WorkerProgressMessage);
  const state: TranslatorState = {
    model,
    tokenizer,
    prefixKey: "",
    prefixEntries: null,
    prefixLen: 0,
  };
  // Warm up shaders and pre-populate the default KO->EN system KV prefix.
  await generateTranslation(
    state,
    buildSermonTranslationMessages({
      text: "Hi",
      srcLang: "ko",
      tgtLang: "en",
    }),
    1,
  ).catch(() => {});
  activeState = state;
  workerScope.postMessage({
    type: "progress",
    task: "translator",
    label: translatorLabel,
    progress: 100,
    status: "ready",
  } satisfies WorkerProgressMessage);
  return state;
}

function ensureModel(): Promise<TranslatorState> {
  if (activeState) return Promise.resolve(activeState);
  if (loadPromise) return loadPromise;
  const next = loadModel().finally(() => {
    if (loadPromise === next) loadPromise = null;
  });
  loadPromise = next;
  return next;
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
        const state = await ensureModel();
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
        const text = await generateTranslation(
          state,
          messages,
          computeMaxTranslationTokens(req.text, req.tgtLang),
          (partial) => {
            workerScope.postMessage({
              type: "delta",
              id: req.id,
              text: partial,
            } satisfies WorkerRpcResponse);
          },
        );
        workerScope.postMessage({
          id: req.id,
          ok: true,
          data: { text },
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
