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
  type ChatMessage,
  createStreamCleaner,
  stripThinkingTags,
} from "../../shared/ai.ts";
import {
  BROWSER_MODELS,
  type WorkerRpcResponse,
  detectWebGpuCapabilities,
  disposeTensor,
  isHfModelCached,
  makeProgressReporter,
  postRpcError,
  postTaskStatus,
} from "./worker-utils.ts";

env.allowLocalModels = false;
env.useBrowserCache = true;

const MAX_PREFIX_CACHE_SLOTS = 2;

export type TranslateRequest =
  | { id: number; type: "load"; warmupMessages?: ChatMessage[] }
  | {
      id: number;
      type: "translate";
      messages: ChatMessage[];
      maxNewTokens: number;
    };

interface PrefixCacheEntry {
  key: string;
  entries: Record<string, Tensor>;
  len: number;
}

interface TranslatorState {
  model: PreTrainedModel;
  tokenizer: PreTrainedTokenizer;
  // Keep 2 LRU slots so bilingual KO<->EN switches avoid ~350 ms re-prefills.
  prefixCache: PrefixCacheEntry[];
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

function getCachedPrefix(
  state: TranslatorState,
  key: string,
): PrefixCacheEntry | null {
  const idx = state.prefixCache.findIndex((item) => item.key === key);
  if (idx === -1) return null;
  const [entry] = state.prefixCache.splice(idx, 1);
  state.prefixCache.push(entry);
  return entry;
}

async function storeCachedPrefix(
  state: TranslatorState,
  entry: PrefixCacheEntry,
): Promise<void> {
  const existingIdx = state.prefixCache.findIndex(
    (item) => item.key === entry.key,
  );
  if (existingIdx !== -1) {
    const [old] = state.prefixCache.splice(existingIdx, 1);
    await disposeGpuTensors(Object.values(old.entries));
  }
  while (state.prefixCache.length >= MAX_PREFIX_CACHE_SLOTS) {
    const evicted = state.prefixCache.shift();
    if (evicted) {
      await disposeGpuTensors(Object.values(evicted.entries));
    }
  }
  state.prefixCache.push(entry);
}

// Keep static system KV tensors immutable across turns; hide update() so Object.assign skips it in ONNX feeds.
function makeNonDestructiveCache(baseEntries: Record<string, Tensor>) {
  const baseSet = new Set(Object.values(baseEntries));
  const cache = new DynamicCache();
  Object.assign(cache, baseEntries);
  Object.defineProperty(cache, "update", {
    enumerable: false,
    configurable: true,
    writable: true,
    value: (newEntries: Record<string, Tensor>) => {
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
    },
  });
  return {
    cache,
    disposeNonBase: () =>
      disposeGpuTensors(Object.values(cache).filter((t) => !baseSet.has(t))),
  };
}

async function prefillPrefix(
  state: TranslatorState,
  prefixText: string,
): Promise<PrefixCacheEntry | null> {
  const enc = state.tokenizer(prefixText, {
    add_special_tokens: false,
    return_tensor: true,
  });
  const seqLen = enc.input_ids.dims[1] ?? 0;
  let logits: Tensor | undefined;
  const extracted: Record<string, Tensor> = {};
  try {
    let out: Record<string, unknown>;
    try {
      out = (await state.model({
        input_ids: enc.input_ids,
        attention_mask: enc.attention_mask,
        use_cache: true,
        num_logits_to_keep: 1,
      })) as Record<string, unknown>;
    } catch {
      out = (await state.model({
        input_ids: enc.input_ids,
        attention_mask: enc.attention_mask,
        use_cache: true,
      })) as Record<string, unknown>;
    }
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
    if (Object.keys(extracted).length === 0) return null;
    const entry: PrefixCacheEntry = {
      key: prefixText,
      entries: extracted,
      len: seqLen,
    };
    await storeCachedPrefix(state, entry);
    return entry;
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
  messages: ChatMessage[],
  maxNewTokens: number,
  onDelta?: (partialText: string) => void,
): Promise<string> {
  const templateOpts = {
    tokenize: false,
    enable_thinking: false,
  } as Parameters<PreTrainedTokenizer["apply_chat_template"]>[1];
  const full = state.tokenizer.apply_chat_template(messages, {
    ...templateOpts,
    add_generation_prompt: true,
  });
  const prefix = state.tokenizer.apply_chat_template([messages[0]], {
    ...templateOpts,
    add_generation_prompt: false,
  });

  let streamer: TextStreamer | undefined;
  if (onDelta) {
    const cleaner = createStreamCleaner();
    streamer = new TextStreamer(state.tokenizer, {
      skip_prompt: true,
      skip_special_tokens: true,
      callback_function: (piece: string) => {
        const visible = cleaner.push(piece);
        if (visible) onDelta(visible);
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
    const cachedPrefix =
      getCachedPrefix(state, prefix) ?? (await prefillPrefix(state, prefix));
    if (cachedPrefix) {
      const enc = state.tokenizer(suffix, {
        add_special_tokens: false,
        return_tensor: true,
      });
      const suffixLen = enc.input_ids.dims[1] ?? 0;
      const attnMask = new Tensor(
        "int64",
        new BigInt64Array(cachedPrefix.len + suffixLen).fill(1n),
        [1, cachedPrefix.len + suffixLen],
      );
      const { cache, disposeNonBase } = makeNonDestructiveCache(
        cachedPrefix.entries,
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
    ...templateOpts,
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

async function loadModel(
  warmupMessages?: ChatMessage[],
): Promise<TranslatorState> {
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
  postTaskStatus(workerScope, "translator", "initializing", translatorLabel);
  const state: TranslatorState = {
    model,
    tokenizer,
    prefixCache: [],
  };
  const warmup: ChatMessage[] = warmupMessages?.length
    ? warmupMessages
    : [
        {
          role: "system",
          content: "You are a live church sermon interpreter.",
        },
        { role: "user", content: "Translate to English:\nHi" },
      ];
  // Warm up shaders and pre-populate the first KV prefix; surface errors instead of masking failures.
  await generateTranslation(state, warmup, 1);
  activeState = state;
  postTaskStatus(workerScope, "translator", "ready", translatorLabel);
  return state;
}

function ensureModel(warmupMessages?: ChatMessage[]): Promise<TranslatorState> {
  if (activeState) return Promise.resolve(activeState);
  if (loadPromise) return loadPromise;
  const next = loadModel(warmupMessages).finally(() => {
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
        await ensureModel(req.warmupMessages);
        workerScope.postMessage({
          id: req.id,
          ok: true,
          data: { ready: true },
        } satisfies WorkerRpcResponse);
        return;

      case "translate": {
        const state = await ensureModel();
        const text = await generateTranslation(
          state,
          req.messages,
          req.maxNewTokens,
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
        } satisfies WorkerRpcResponse);
        return;
      }
    }
  } catch (error) {
    postRpcError(workerScope, req.id, error);
  }
}
