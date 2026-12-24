import { join } from "node:path";
import {
  type TranslationContextItem,
  buildHyMtPrompt,
  buildSermonTranslationMessages,
  buildTranslateGemmaPrompt,
  buildTranslateGemmaStructuredMessages,
  computeMaxTranslationTokens,
  isIncompleteClause,
  stripThinkingTags,
  trimBoundaryOverlap,
  validateLocalBaseUrl,
} from "../src/shared/ai.ts";
import { type Lang, MAX_CONTEXT_SEGMENTS } from "../src/shared/protocol.ts";
import {
  type JudgeSummary,
  type LatencyStats,
  evaluateItemOutput,
  extractServerTimings,
  runJudgePass,
  summarizeStats,
  writeJsonFile,
} from "./eval-metrics.ts";
import {
  type EvalArc,
  type EvalCategory,
  type EvalItem,
  type EvalSplit,
  SOV_CASES,
  type SuiteSelection,
  selectEvalArcs,
} from "./eval-suite.ts";
import {
  LLM_PRESETS,
  buildLlamaServerArgs,
  findBinary,
  pickFreeLoopbackPorts,
} from "./local-ai.ts";

type PromptMode = "sermon" | "tg" | "tg-strict" | "hymt";
type KvType = "f16" | "q8_0" | "q4_0";

interface BenchPresetSpec {
  repo: string;
  ctxSize: string;
  chatTemplate: string | null;
  disableThinking: boolean;
  swaFull?: boolean;
  defaultPromptMode?: PromptMode;
}

// Built-in llama-server `--chat-template gemma` drops user content in v1.2.0 for TranslateGemma GGUFs.
const GEMMA_PASSTHROUGH_TEMPLATE =
  '{% for message in messages %}{% if message["role"] == "user" %}<start_of_turn>user\n{{ message["content"] }}<end_of_turn>\n{% elif message["role"] == "assistant" %}<start_of_turn>model\n{{ message["content"] }}<end_of_turn>\n{% endif %}{% endfor %}{% if add_generation_prompt %}<start_of_turn>model\n{% endif %}';

const BENCH_ONLY_PRESETS: Record<string, BenchPresetSpec> = {
  "qwen35-9b": {
    repo: "unsloth/Qwen3.5-9B-GGUF:Q4_K_M",
    ctxSize: "4096",
    chatTemplate: null,
    disableThinking: true,
    swaFull: false,
  },
  "translategemma-4b": {
    repo: "mradermacher/translategemma-4b-it-GGUF:Q4_K_M",
    ctxSize: "2048",
    chatTemplate: GEMMA_PASSTHROUGH_TEMPLATE,
    disableThinking: false,
    swaFull: true,
    defaultPromptMode: "tg",
  },
  "translategemma-12b": {
    repo: "mradermacher/translategemma-12b-it-i1-GGUF:i1-Q4_K_M",
    ctxSize: "2048",
    chatTemplate: GEMMA_PASSTHROUGH_TEMPLATE,
    disableThinking: false,
    swaFull: true,
    defaultPromptMode: "tg",
  },
  "hymt-1.8b": {
    repo: "tencent/HY-MT1.5-1.8B-GGUF:Q4_K_M",
    ctxSize: "4096",
    chatTemplate: null,
    disableThinking: false,
    defaultPromptMode: "hymt",
  },
  "lfm25-24b-a2b": {
    repo: "ggml-org/LFM2.5-24B-A2B-GGUF:Q4_K_M",
    ctxSize: "8192",
    chatTemplate: null,
    disableThinking: false,
  },
  "gemma4-e4b": {
    repo: "unsloth/gemma-4-E4B-it-GGUF:Q4_K_M",
    ctxSize: "8192",
    chatTemplate: null,
    disableThinking: true,
  },
};

function getPresetSpec(preset: string): BenchPresetSpec | null {
  if (Object.hasOwn(LLM_PRESETS, preset)) {
    const p = LLM_PRESETS[preset as keyof typeof LLM_PRESETS];
    return {
      repo: p.repo,
      ctxSize: p.ctxSize,
      chatTemplate: null,
      disableThinking: p.disableThinking,
      swaFull: p.swaFull,
      defaultPromptMode: "sermon",
    };
  }
  return Object.hasOwn(BENCH_ONLY_PRESETS, preset)
    ? BENCH_ONLY_PRESETS[preset]
    : null;
}

interface EvalResultItem {
  id: string;
  arcId: string;
  split: EvalSplit;
  category: EvalCategory;
  srcLang: Lang;
  tgtLang: Lang;
  source: string;
  references: readonly string[];
  rawOutput: string;
  output: string;
  latencyMs: number;
  promptTokens: number | null;
  completionTokens: number | null;
  promptN: number | null;
  cacheN: number | null;
  promptMs: number | null;
  predictedMs: number | null;
  tokensPerSec: number | null;
  chrfpp: number;
  glossaryMatched: string[];
  glossaryMissed: string[];
  forbiddenHits: string[];
  hasRequiredNumbers: boolean;
  missingNumbers: string[];
  lengthRatio: number;
  lengthOk: boolean;
  scriptClean: boolean;
  formatClean: boolean;
  registerClean: boolean;
  itemPass: boolean;
}

interface SplitAggregate {
  itemCount: number;
  latency: LatencyStats;
  promptMs: LatencyStats;
  decodeMs: LatencyStats;
  avgTokPerSec: number | null;
  cacheHitRatio: number | null;
  avgPromptTokens: number | null;
  avgChrfpp: number;
  passCount: number;
  glossaryHits: number;
  glossaryTotal: number;
  forbiddenCleanCount: number;
  numbersCleanCount: number;
  numbersTotal: number;
  lengthOkCount: number;
  scriptCleanCount: number;
  formatCleanCount: number;
  registerCleanCount: number;
  registerTotal: number;
}

interface EvalSummary {
  preset: string;
  label: string;
  model: string;
  promptMode: PromptMode;
  suite: SuiteSelection;
  runs: number;
  url: string;
  timestamp: string;
  config: {
    temperature: number;
    topP: number | null;
    topK: number | null;
    repeatPenalty: number | null;
    maxTokensMode: string;
    contextLimit: number;
    kvType: KvType;
    ctxSize: string;
    cacheReuse: number;
    cachePrompt: boolean | null;
    hfRepo: string | null;
    modelPath: string | null;
  };
  overall: SplitAggregate;
  bySplit: Partial<Record<EvalSplit, SplitAggregate>>;
  byDirection: Partial<Record<"ko-en" | "en-ko", SplitAggregate>>;
  byCategory: Record<string, SplitAggregate>;
  sovPass: number;
  sovTotal: number;
  items: EvalResultItem[];
  judges: JudgeSummary[];
}

interface CliArgs {
  url: string;
  preset: string;
  label: string;
  promptModeArg: string;
  suite: SuiteSelection;
  category: string;
  outPath: string;
  outDir: string;
  showAll: boolean;
  warmup: number;
  runs: number;
  spawn: boolean;
  sweepPresets: string[];
  hfRepo: string;
  modelPath: string;
  temperature: number | null;
  topP: number | null;
  topK: number | null;
  repeatPenalty: number | null;
  maxTokensArg: string;
  contextLimit: number;
  kvType: KvType;
  ctxSize: string;
  cacheReuse: number;
  cachePrompt: boolean | null;
  judgeUrl: string;
  judgeModel: string;
  judgeApiKey: string;
  judgePreset: string;
  judgeSplit: "dev" | "holdout" | "all";
  judgeConcurrency: number;
  comparePaths: string[];
  judgeOnlyPaths: string[];
}

function parseOptionalNumber(raw: string | undefined): number | null {
  if (raw === undefined) return null;
  const n = Number(raw);
  return Number.isFinite(n) ? n : null;
}

function parseArgs(argv: string[]): CliArgs {
  const args: CliArgs = {
    url: "http://localhost:8080/v1",
    preset: "gemma4-26b-a4b",
    label: "",
    promptModeArg: "auto",
    suite: "all",
    category: "",
    outPath: "",
    outDir: "",
    showAll: false,
    warmup: 1,
    runs: 1,
    spawn: false,
    sweepPresets: [],
    hfRepo: "",
    modelPath: "",
    temperature: null,
    topP: null,
    topK: null,
    repeatPenalty: null,
    maxTokensArg: "dynamic",
    contextLimit: MAX_CONTEXT_SEGMENTS,
    kvType: "q8_0",
    ctxSize: "",
    cacheReuse: 256,
    cachePrompt: null,
    judgeUrl: "",
    judgeModel: "",
    judgeApiKey: process.env.EVAL_JUDGE_API_KEY?.trim() || "",
    judgePreset: "",
    judgeSplit: "holdout",
    judgeConcurrency: 1,
    comparePaths: [],
    judgeOnlyPaths: [],
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const next = () => argv[++i];
    if (arg === "--url" && argv[i + 1]) args.url = next();
    else if (arg === "--preset" && argv[i + 1]) args.preset = next();
    else if (arg === "--label" && argv[i + 1]) args.label = next();
    else if (arg === "--prompt-mode" && argv[i + 1])
      args.promptModeArg = next();
    else if (arg === "--suite" && argv[i + 1]) {
      const val = next();
      if (
        val === "legacy" ||
        val === "dev" ||
        val === "holdout" ||
        val === "all"
      ) {
        args.suite = val;
      } else {
        throw new Error(
          `Invalid --suite "${val}". Use legacy|dev|holdout|all.`,
        );
      }
    } else if (arg === "--category" && argv[i + 1]) args.category = next();
    else if (arg === "--out" && argv[i + 1]) args.outPath = next();
    else if (arg === "--out-dir" && argv[i + 1]) args.outDir = next();
    else if (arg === "--warmup" && argv[i + 1])
      args.warmup = Math.max(0, Number(next()) || 0);
    else if (arg === "--runs" && argv[i + 1])
      args.runs = Math.max(1, Math.floor(Number(next()) || 1));
    else if (arg === "--show-all") args.showAll = true;
    else if (arg === "--spawn") args.spawn = true;
    else if (arg === "--hf" && argv[i + 1]) args.hfRepo = next();
    else if (arg === "--model-path" && argv[i + 1]) args.modelPath = next();
    else if (arg === "--temperature" && argv[i + 1])
      args.temperature = parseOptionalNumber(next());
    else if (arg === "--top-p" && argv[i + 1])
      args.topP = parseOptionalNumber(next());
    else if (arg === "--top-k" && argv[i + 1])
      args.topK = parseOptionalNumber(next());
    else if (arg === "--repeat-penalty" && argv[i + 1])
      args.repeatPenalty = parseOptionalNumber(next());
    else if (arg === "--max-tokens" && argv[i + 1]) args.maxTokensArg = next();
    else if (arg === "--context-limit" && argv[i + 1])
      args.contextLimit = Math.max(0, Math.floor(Number(next()) || 0));
    else if (arg === "--kv-type" && argv[i + 1]) {
      const val = next();
      if (val === "f16" || val === "q8_0" || val === "q4_0") args.kvType = val;
      else throw new Error(`Invalid --kv-type "${val}". Use f16|q8_0|q4_0.`);
    } else if (arg === "--ctx-size" && argv[i + 1]) args.ctxSize = next();
    else if (arg === "--cache-reuse" && argv[i + 1])
      args.cacheReuse = Math.max(0, Math.floor(Number(next()) || 0));
    else if (arg === "--cache-prompt" && argv[i + 1]) {
      const val = next().toLowerCase();
      args.cachePrompt = val === "true" || val === "1";
    } else if (arg === "--judge-url" && argv[i + 1]) args.judgeUrl = next();
    else if (arg === "--judge-model" && argv[i + 1]) args.judgeModel = next();
    else if (arg === "--judge-api-key" && argv[i + 1])
      args.judgeApiKey = next();
    else if (arg === "--judge-preset" && argv[i + 1]) args.judgePreset = next();
    else if (arg === "--judge-split" && argv[i + 1]) {
      const val = next();
      if (val === "dev" || val === "holdout" || val === "all")
        args.judgeSplit = val;
    } else if (arg === "--judge-concurrency" && argv[i + 1])
      args.judgeConcurrency = Math.max(1, Math.floor(Number(next()) || 1));
    else if (arg === "--sweep") {
      while (argv[i + 1] && !argv[i + 1].startsWith("--")) {
        args.sweepPresets.push(argv[++i]);
      }
    } else if (arg === "--compare") {
      while (argv[i + 1] && !argv[i + 1].startsWith("--")) {
        args.comparePaths.push(argv[++i]);
      }
    } else if (arg === "--judge-files") {
      while (argv[i + 1] && !argv[i + 1].startsWith("--")) {
        args.judgeOnlyPaths.push(argv[++i]);
      }
    }
  }
  return args;
}

function resolvePromptMode(preset: string, modeArg: string): PromptMode {
  if (
    modeArg === "sermon" ||
    modeArg === "tg" ||
    modeArg === "tg-strict" ||
    modeArg === "hymt"
  ) {
    return modeArg;
  }
  const spec = getPresetSpec(preset);
  if (spec?.defaultPromptMode) return spec.defaultPromptMode;
  if (preset.includes("translategemma")) return "tg";
  if (preset.includes("hymt")) return "hymt";
  return "sermon";
}

function resolveDefaultTemperature(promptMode: PromptMode): number {
  return promptMode === "tg" || promptMode === "tg-strict" ? 0.1 : 0.15;
}

function resolveMaxTokens(arg: string, text: string, tgtLang: Lang): number {
  if (arg === "dynamic") return computeMaxTranslationTokens(text, tgtLang);
  const parsed = Math.floor(Number(arg));
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 384;
}

function checkSovCases(): { pass: number; total: number; failures: string[] } {
  let pass = 0;
  let total = 0;
  const failures: string[] = [];
  for (const sc of SOV_CASES) {
    let combined = "";
    for (let i = 0; i < sc.parts.length; i++) {
      total += 1;
      combined = combined
        ? `${combined} ${trimBoundaryOverlap(combined, sc.parts[i])}`
        : sc.parts[i];
      const actual = isIncompleteClause(combined, sc.lang);
      if (actual === sc.expectedIncomplete[i]) {
        pass += 1;
      } else {
        failures.push(
          `${sc.id}[${i}]: expected=${sc.expectedIncomplete[i]} actual=${actual} ("${combined}")`,
        );
      }
    }
  }
  return { pass, total, failures };
}

function aggregateItems(items: readonly EvalResultItem[]): SplitAggregate {
  const latencies = items.map((x) => x.latencyMs);
  const promptTimes = items
    .map((x) => x.promptMs)
    .filter((v): v is number => v !== null);
  const decodeTimes = items
    .map((x) => x.predictedMs)
    .filter((v): v is number => v !== null);
  const tokRates = items
    .map((x) => x.tokensPerSec)
    .filter((v): v is number => typeof v === "number" && v > 0);
  const promptTokTotals = items
    .map((x) => x.promptTokens)
    .filter((v): v is number => v !== null);

  let cacheSum = 0;
  let promptEvalSum = 0;
  let hasCacheStats = false;
  for (const item of items) {
    if (item.promptN !== null && item.cacheN !== null) {
      hasCacheStats = true;
      cacheSum += item.cacheN;
      promptEvalSum += item.promptN;
    }
  }

  let glossaryHits = 0;
  let glossaryTotal = 0;
  let numbersCleanCount = 0;
  let numbersTotal = 0;
  let registerCleanCount = 0;
  let registerTotal = 0;
  let chrfSum = 0;

  for (const item of items) {
    glossaryHits += item.glossaryMatched.length;
    glossaryTotal += item.glossaryMatched.length + item.glossaryMissed.length;
    if (item.hasRequiredNumbers) {
      numbersTotal += 1;
      if (item.missingNumbers.length === 0) numbersCleanCount += 1;
    }
    if (item.tgtLang === "ko") {
      registerTotal += 1;
      if (item.registerClean) registerCleanCount += 1;
    }
    chrfSum += item.chrfpp;
  }

  return {
    itemCount: items.length,
    latency: summarizeStats(latencies),
    promptMs: summarizeStats(promptTimes),
    decodeMs: summarizeStats(decodeTimes),
    avgTokPerSec:
      tokRates.length > 0
        ? tokRates.reduce((a, b) => a + b, 0) / tokRates.length
        : null,
    cacheHitRatio:
      hasCacheStats && cacheSum + promptEvalSum > 0
        ? cacheSum / (cacheSum + promptEvalSum)
        : null,
    avgPromptTokens:
      promptTokTotals.length > 0
        ? promptTokTotals.reduce((a, b) => a + b, 0) / promptTokTotals.length
        : null,
    avgChrfpp: items.length > 0 ? chrfSum / items.length : 0,
    passCount: items.filter((x) => x.itemPass).length,
    glossaryHits,
    glossaryTotal,
    forbiddenCleanCount: items.filter((x) => x.forbiddenHits.length === 0)
      .length,
    numbersCleanCount,
    numbersTotal,
    lengthOkCount: items.filter((x) => x.lengthOk).length,
    scriptCleanCount: items.filter((x) => x.scriptClean).length,
    formatCleanCount: items.filter((x) => x.formatClean).length,
    registerCleanCount,
    registerTotal,
  };
}

async function waitForServerHealth(
  origin: string,
  exited: Promise<number>,
  timeoutMs = 180_000,
): Promise<void> {
  const state: { exitCode: number | null } = { exitCode: null };
  void exited.then((code) => {
    state.exitCode = code;
  });
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (state.exitCode !== null) {
      throw new Error(
        `llama-server exited before becoming healthy (code ${state.exitCode}).`,
      );
    }
    try {
      const res = await fetch(`${origin}/health`, {
        signal: AbortSignal.timeout(2_000),
      });
      await res.body?.cancel();
      if (res.ok) return;
    } catch {
      // Server still booting or loading weights.
    }
    await Promise.race([Bun.sleep(500), exited]);
  }
  throw new Error(`Timed out waiting for llama-server at ${origin}/health`);
}

async function withSpawnedLlama<T>(
  preset: string,
  opts: {
    hfRepo?: string;
    modelPath?: string;
    ctxSize?: string;
    kvType?: KvType;
    cacheReuse?: number;
  },
  fn: (baseUrl: string, detectedModel: string) => Promise<T>,
): Promise<T> {
  const llamaBin = findBinary("llama-server");
  if (!llamaBin) {
    throw new Error(
      "Missing llama-server binary. Install via: brew install llama.cpp",
    );
  }
  const spec = getPresetSpec(preset);
  if (!spec && !opts.hfRepo && !opts.modelPath) {
    throw new Error(`Unknown preset "${preset}" (pass --hf or --model-path).`);
  }
  const [port] = await pickFreeLoopbackPorts(1);
  const args = buildLlamaServerArgs({
    modelPath: opts.modelPath || undefined,
    hfRepo: opts.hfRepo || spec?.repo,
    port,
    ctxSize: opts.ctxSize || spec?.ctxSize || "8192",
    chatTemplate: spec?.chatTemplate ?? null,
    disableThinking: spec?.disableThinking ?? false,
    swaFull: spec?.swaFull ?? false,
    cacheReuse: opts.cacheReuse ?? 256,
    kvType: opts.kvType ?? "q8_0",
  });

  console.error(
    `[spawn] Starting llama-server for ${preset} (${opts.modelPath || opts.hfRepo || spec?.repo}) on :${port}...`,
  );
  const proc = Bun.spawn([llamaBin, ...args], {
    stdin: "ignore",
    stdout: "ignore",
    stderr: "pipe",
  });
  const stderrChunks: string[] = [];
  const stderrTask = (async () => {
    if (!proc.stderr) return;
    const reader = proc.stderr.getReader();
    const decoder = new TextDecoder();
    try {
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        const text = decoder.decode(value, { stream: true });
        stderrChunks.push(text);
        if (stderrChunks.length > 40) stderrChunks.shift();
      }
    } catch {
      // Stream closed on process termination.
    } finally {
      reader.releaseLock();
    }
  })();

  let stopped = false;
  const stopProc = async () => {
    if (stopped) return;
    stopped = true;
    try {
      proc.kill();
    } catch {
      // Already exited.
    }
    let exited = false;
    await Promise.race([
      proc.exited.then(() => {
        exited = true;
      }),
      Bun.sleep(5_000),
    ]);
    if (!exited) {
      try {
        proc.kill("SIGKILL");
      } catch {
        // Already exited.
      }
      await Promise.race([proc.exited, Bun.sleep(500)]);
    }
    await Promise.race([stderrTask, Bun.sleep(500)]);
  };
  const onSignal = (code: number) => {
    void stopProc().finally(() => process.exit(code));
  };
  const onSigint = () => onSignal(130);
  const onSigterm = () => onSignal(143);
  process.once("SIGINT", onSigint);
  process.once("SIGTERM", onSigterm);

  const origin = `http://127.0.0.1:${port}`;
  const baseUrl = `${origin}/v1`;
  try {
    await waitForServerHealth(origin, proc.exited);
    const detectedModel = await fetchDetectedModel(baseUrl, preset);
    return await fn(baseUrl, detectedModel);
  } catch (err) {
    const tail = stderrChunks.join("").slice(-1200);
    throw new Error(
      `${err instanceof Error ? err.message : String(err)}${tail ? `\n--- llama-server stderr ---\n${tail}` : ""}`,
      { cause: err },
    );
  } finally {
    process.off("SIGINT", onSigint);
    process.off("SIGTERM", onSigterm);
    await stopProc();
  }
}

async function fetchDetectedModel(
  baseUrl: string,
  fallback: string,
): Promise<string> {
  const modelsRes = await fetch(`${baseUrl}/models`, {
    signal: AbortSignal.timeout(5_000),
  });
  if (modelsRes.ok) {
    const data = await modelsRes.json<{ data?: Array<{ id?: unknown }> }>();
    const id = data.data?.[0]?.id;
    if (typeof id === "string" && id.trim()) return id.trim();
  }
  return fallback;
}

async function sendTranslationRequest(params: {
  baseUrl: string;
  item: EvalItem;
  arc: EvalArc;
  context: readonly TranslationContextItem[];
  promptMode: PromptMode;
  args: CliArgs;
}) {
  const temperature =
    params.args.temperature ?? resolveDefaultTemperature(params.promptMode);
  const body: Record<string, unknown> = {
    max_tokens: resolveMaxTokens(
      params.args.maxTokensArg,
      params.item.text,
      params.item.tgtLang,
    ),
    temperature,
  };
  if (params.args.topP !== null) body.top_p = params.args.topP;
  if (params.args.topK !== null) body.top_k = params.args.topK;
  if (params.args.repeatPenalty !== null) {
    body.repeat_penalty = params.args.repeatPenalty;
  }
  if (params.args.cachePrompt !== null) {
    body.cache_prompt = params.args.cachePrompt;
  }

  if (params.promptMode === "tg-strict") {
    body.messages = buildTranslateGemmaStructuredMessages(
      params.item.text,
      params.item.srcLang,
      params.item.tgtLang,
    );
  } else if (params.promptMode === "tg") {
    body.messages = [
      {
        role: "user",
        content: buildTranslateGemmaPrompt({
          text: params.item.text,
          srcLang: params.item.srcLang,
          tgtLang: params.item.tgtLang,
          context: params.context,
          glossary: params.arc.glossary,
          topic: params.arc.topic,
        }),
      },
    ];
  } else if (params.promptMode === "hymt") {
    body.messages = [
      {
        role: "user",
        content: buildHyMtPrompt({
          text: params.item.text,
          srcLang: params.item.srcLang,
          tgtLang: params.item.tgtLang,
          glossary: params.arc.glossary,
        }),
      },
    ];
  } else {
    body.messages = buildSermonTranslationMessages({
      text: params.item.text,
      srcLang: params.item.srcLang,
      tgtLang: params.item.tgtLang,
      context: params.context,
      glossary: params.arc.glossary,
      topic: params.arc.topic,
    });
    if (params.args.topP === null) body.top_p = 0.9;
    body.chat_template_kwargs = { enable_thinking: false };
  }

  const t0 = performance.now();
  const res = await fetch(`${params.baseUrl}/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(60_000),
  });
  const latencyMs = performance.now() - t0;
  if (!res.ok) {
    throw new Error(`HTTP ${res.status}: ${await res.text()}`);
  }
  const json = await res.json<{
    choices?: Array<{ message?: { content?: unknown } }>;
    usage?: { prompt_tokens?: number; completion_tokens?: number };
    timings?: Record<string, unknown>;
  }>();
  const rawOutput =
    typeof json.choices?.[0]?.message?.content === "string"
      ? json.choices[0].message.content
      : "";
  const timings = extractServerTimings(json.timings);
  return {
    rawOutput,
    output: stripThinkingTags(rawOutput),
    latencyMs,
    promptTokens: json.usage?.prompt_tokens ?? null,
    completionTokens: json.usage?.completion_tokens ?? null,
    timings,
  };
}

async function runEvaluation(params: {
  baseUrl: string;
  preset: string;
  detectedModel: string;
  args: CliArgs;
}): Promise<EvalSummary> {
  const { args } = params;
  const promptMode = resolvePromptMode(params.preset, args.promptModeArg);
  const arcs = selectEvalArcs(args.suite);
  const filteredArcs = args.category
    ? arcs
        .map((arc) => ({
          ...arc,
          items: arc.items.filter((it) => it.category === args.category),
        }))
        .filter((arc) => arc.items.length > 0)
    : arcs;
  if (filteredArcs.length === 0) {
    throw new Error(
      `No eval items match suite="${args.suite}" category="${args.category}".`,
    );
  }

  const firstArc = filteredArcs[0];
  for (let w = 0; w < args.warmup; w++) {
    await sendTranslationRequest({
      baseUrl: params.baseUrl,
      item: firstArc.items[0],
      arc: firstArc,
      context: [],
      promptMode,
      args,
    });
  }

  const pooledItems: EvalResultItem[] = [];
  for (let runIdx = 0; runIdx < args.runs; runIdx++) {
    for (const arc of filteredArcs) {
      let context: TranslationContextItem[] = [];
      for (const item of arc.items) {
        const r = await sendTranslationRequest({
          baseUrl: params.baseUrl,
          item,
          arc,
          context: context.slice(-args.contextLimit),
          promptMode,
          args,
        });
        if (args.contextLimit > 0) {
          context = [
            ...context,
            { sourceText: item.text, translatedText: r.output },
          ].slice(-args.contextLimit);
        }
        const check = evaluateItemOutput(item, r.rawOutput, r.output);
        pooledItems.push({
          id: item.id,
          arcId: arc.id,
          split: arc.split,
          category: item.category,
          srcLang: item.srcLang,
          tgtLang: item.tgtLang,
          source: item.text,
          references: item.references,
          rawOutput: r.rawOutput,
          output: r.output,
          latencyMs: r.latencyMs,
          promptTokens: r.promptTokens,
          completionTokens: r.completionTokens,
          promptN: r.timings.promptN,
          cacheN: r.timings.cacheN,
          promptMs: r.timings.promptMs,
          predictedMs: r.timings.predictedMs,
          tokensPerSec: r.timings.predictedPerSec,
          hasRequiredNumbers: Boolean(item.requiredNumbers?.length),
          ...check,
        });
      }
    }
  }

  // Keep run-1 outputs for item inspection while aggregating latency across all runs.
  const firstRunItems = pooledItems.slice(0, pooledItems.length / args.runs);
  const bySplit: Partial<Record<EvalSplit, SplitAggregate>> = {};
  for (const split of ["dev", "holdout"] as const) {
    const subset = pooledItems.filter((x) => x.split === split);
    if (subset.length > 0) bySplit[split] = aggregateItems(subset);
  }
  const byDirection: Partial<Record<"ko-en" | "en-ko", SplitAggregate>> = {};
  for (const dir of ["ko-en", "en-ko"] as const) {
    const [src, tgt] = dir.split("-") as [Lang, Lang];
    const subset = pooledItems.filter(
      (x) => x.srcLang === src && x.tgtLang === tgt,
    );
    if (subset.length > 0) byDirection[dir] = aggregateItems(subset);
  }
  const byCategory: Record<string, SplitAggregate> = {};
  const cats = new Set(pooledItems.map((x) => x.category));
  for (const cat of [...cats].sort()) {
    byCategory[cat] = aggregateItems(
      pooledItems.filter((x) => x.category === cat),
    );
  }

  const sov = checkSovCases();
  if (sov.failures.length > 0) {
    console.warn("SOV check failures:", sov.failures);
  }

  const spec = getPresetSpec(params.preset);
  const temperature = args.temperature ?? resolveDefaultTemperature(promptMode);
  const effectiveTopP = args.topP ?? (promptMode === "sermon" ? 0.9 : null);

  return {
    preset: params.preset,
    label: args.label || params.preset,
    model: params.detectedModel,
    promptMode,
    suite: args.suite,
    runs: args.runs,
    url: params.baseUrl,
    timestamp: new Date().toISOString(),
    config: {
      temperature,
      topP: effectiveTopP,
      topK: args.topK,
      repeatPenalty: args.repeatPenalty,
      maxTokensMode: args.maxTokensArg,
      contextLimit: args.contextLimit,
      kvType: args.kvType,
      ctxSize: args.ctxSize || spec?.ctxSize || "8192",
      cacheReuse: args.cacheReuse,
      cachePrompt: args.cachePrompt,
      hfRepo: args.hfRepo || spec?.repo || null,
      modelPath: args.modelPath || null,
    },
    overall: aggregateItems(pooledItems),
    bySplit,
    byDirection,
    byCategory,
    sovPass: sov.pass,
    sovTotal: sov.total,
    items: firstRunItems,
    judges: [],
  };
}

function pct(num: number, den: number): string {
  return den > 0 ? `${((num / den) * 100).toFixed(1)}%` : "—";
}

function fmtAggLine(name: string, a: SplitAggregate): string {
  const cache =
    a.cacheHitRatio !== null ? `${(a.cacheHitRatio * 100).toFixed(0)}%` : "—";
  const tok = a.avgTokPerSec !== null ? `${a.avgTokPerSec.toFixed(1)}` : "—";
  const reg =
    a.registerTotal > 0 ? pct(a.registerCleanCount, a.registerTotal) : "—";
  return (
    `  ${name.padEnd(8)} n=${String(a.itemCount).padStart(3)} ` +
    `mean=${a.latency.mean.toFixed(0).padStart(4)}ms p50=${a.latency.p50.toFixed(0).padStart(4)}ms p95=${a.latency.p95.toFixed(0).padStart(4)}ms max=${a.latency.max.toFixed(0).padStart(4)}ms | ` +
    `prefill=${a.promptMs.mean.toFixed(0)}ms decode=${a.decodeMs.mean.toFixed(0)}ms cache=${cache} tok/s=${tok} | ` +
    `chrF++=${a.avgChrfpp.toFixed(1)} pass=${a.passCount}/${a.itemCount} (${pct(a.passCount, a.itemCount)}) gloss=${pct(a.glossaryHits, a.glossaryTotal)} hall=${pct(a.forbiddenCleanCount, a.itemCount)} num=${pct(a.numbersCleanCount, a.numbersTotal)} reg=${reg}`
  );
}

function printSummary(s: EvalSummary, showAll: boolean): void {
  console.log(
    `\n=== ${s.label} (${s.model}) [prompt=${s.promptMode}, suite=${s.suite}, runs=${s.runs}, temp=${s.config.temperature}, ctx=${s.config.contextLimit}, kv=${s.config.kvType}, max=${s.config.maxTokensMode}] ===`,
  );
  console.log(fmtAggLine("ALL", s.overall));
  if (s.bySplit.dev) console.log(fmtAggLine("DEV", s.bySplit.dev));
  if (s.bySplit.holdout) console.log(fmtAggLine("HOLDOUT", s.bySplit.holdout));
  if (s.byDirection["ko-en"])
    console.log(fmtAggLine("KO->EN", s.byDirection["ko-en"]));
  if (s.byDirection["en-ko"])
    console.log(fmtAggLine("EN->KO", s.byDirection["en-ko"]));
  console.log(`  SOV check: ${s.sovPass}/${s.sovTotal}`);

  for (const j of s.judges) {
    console.log(
      `  JUDGE (${j.judgeModel}${j.selfJudged ? " [self]" : ""}): avg=${j.average.toFixed(2)}/5 (faith=${j.faithfulness.toFixed(2)} noHall=${j.noHallucination.toFixed(2)} reg=${j.register.toFixed(2)} flu=${j.fluency.toFixed(2)}, n=${j.scoredCount}, fail=${j.failedCount})`,
    );
  }

  for (const item of s.items) {
    const flags = [
      ...(item.glossaryMissed.length > 0
        ? [`miss:${item.glossaryMissed.join(",")}`]
        : []),
      ...(item.forbiddenHits.length > 0
        ? [`forbid:${item.forbiddenHits.join(",")}`]
        : []),
      ...(item.missingNumbers.length > 0
        ? [`num:${item.missingNumbers.join(",")}`]
        : []),
      ...(!item.lengthOk ? [`len:${item.lengthRatio.toFixed(2)}`] : []),
      ...(!item.scriptClean ? ["SCRIPT"] : []),
      ...(!item.formatClean ? ["FMT"] : []),
      ...(!item.registerClean ? ["REG"] : []),
    ];
    if (showAll || flags.length > 0) {
      const flagStr = flags.length > 0 ? ` [${flags.join(" ")}]` : "";
      console.log(
        `  ${item.id} [${item.split}/${item.category}] (${item.latencyMs.toFixed(0)}ms, chrF++=${item.chrfpp.toFixed(1)})${flagStr}\n    SRC: ${item.source}\n    OUT: ${item.output}`,
      );
    }
  }
}

async function runCompare(paths: string[]): Promise<void> {
  const summaries: EvalSummary[] = [];
  for (const path of paths) {
    summaries.push((await Bun.file(path).json()) as EvalSummary);
  }
  console.log(
    "| Run | Prompt | Mean ms | p50 | p95 | max | Prefill | Decode | Cache | tok/s | Dev chrF++ | Dev Pass | HO chrF++ | HO Pass | Gloss | Hall-Free | Num | Reg |",
  );
  console.log(
    "| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |",
  );
  for (const s of summaries) {
    const o = s.overall;
    const d = s.bySplit.dev;
    const h = s.bySplit.holdout;
    console.log(
      `| ${s.label || s.preset} | ${s.promptMode} | ${o.latency.mean.toFixed(0)} | ${o.latency.p50.toFixed(0)} | ${o.latency.p95.toFixed(0)} | ${o.latency.max.toFixed(0)} | ` +
        `${o.promptMs.mean.toFixed(0)} | ${o.decodeMs.mean.toFixed(0)} | ${o.cacheHitRatio !== null ? `${(o.cacheHitRatio * 100).toFixed(0)}%` : "—"} | ${o.avgTokPerSec !== null ? o.avgTokPerSec.toFixed(1) : "—"} | ` +
        `${d ? d.avgChrfpp.toFixed(1) : "—"} | ${d ? pct(d.passCount, d.itemCount) : "—"} | ` +
        `${h ? h.avgChrfpp.toFixed(1) : "—"} | ${h ? pct(h.passCount, h.itemCount) : "—"} | ` +
        `${pct(o.glossaryHits, o.glossaryTotal)} | ${pct(o.forbiddenCleanCount, o.itemCount)} | ${pct(o.numbersCleanCount, o.numbersTotal)} | ${o.registerTotal > 0 ? pct(o.registerCleanCount, o.registerTotal) : "—"} |`,
    );
  }

  const withJudges = summaries.filter((s) => s.judges.length > 0);
  if (withJudges.length > 0) {
    console.log("\n### Judge Rubric Summary (1-5)");
    console.log(
      "| Run | Judge | Self? | n | Faith | No-Hall | Reg | Flu | Avg |",
    );
    console.log(
      "| --- | --- | :---: | ---: | ---: | ---: | ---: | ---: | ---: |",
    );
    for (const s of withJudges) {
      for (const j of s.judges) {
        console.log(
          `| ${s.label || s.preset} | ${j.judgeModel} | ${j.selfJudged ? "yes" : "no"} | ${j.scoredCount} | ${j.faithfulness.toFixed(2)} | ${j.noHallucination.toFixed(2)} | ${j.register.toFixed(2)} | ${j.fluency.toFixed(2)} | **${j.average.toFixed(2)}** |`,
        );
      }
    }
  }

  const cats = new Set<string>();
  for (const s of summaries) {
    for (const cat of Object.keys(s.byCategory)) cats.add(cat);
  }
  console.log("\n### Per-Category Det-Pass %");
  console.log(
    `| Category | ${summaries.map((s) => s.label || s.preset).join(" | ")} |`,
  );
  console.log(`| --- | ${summaries.map(() => "---:").join(" | ")} |`);
  for (const cat of [...cats].sort()) {
    const cells = summaries.map((s) => {
      const a = s.byCategory[cat];
      return a
        ? `${a.passCount}/${a.itemCount} (${((a.passCount / a.itemCount) * 100).toFixed(0)}%)`
        : "—";
    });
    console.log(`| ${cat} | ${cells.join(" | ")} |`);
  }

  const diffIds = [
    "ko-04",
    "ko-07",
    "ko-12",
    "ko-18",
    "ko-19",
    "dev-ko-05",
    "dev-ko-11",
    "dev-en-04",
    "ho-acts-05",
    "ho-acts-08",
    "ho-acts-10",
    "ho-str-03",
    "ho-en-04",
    "ho-en-16",
  ];
  console.log("\n### Key Translation Diffs");
  for (const id of diffIds) {
    const baseItem = summaries.flatMap((s) => s.items).find((x) => x.id === id);
    if (!baseItem) continue;
    console.log(`\n[${id} / ${baseItem.split}] ${baseItem.source}`);
    for (const s of summaries) {
      const hit = s.items.find((x) => x.id === id);
      if (hit) {
        console.log(
          `  - ${s.label || s.preset} (${hit.latencyMs.toFixed(0)}ms, chrF++=${hit.chrfpp.toFixed(1)}, ${hit.itemPass ? "PASS" : "FAIL"}): ${hit.output}`,
        );
      }
    }
  }
}

function buildJudgeItems(
  summary: EvalSummary,
  split: "dev" | "holdout" | "all",
) {
  const arcsById = new Map(selectEvalArcs("all").map((a) => [a.id, a]));
  return summary.items
    .filter((it) => split === "all" || it.split === split)
    .map((it) => ({
      id: it.id,
      srcLang: it.srcLang,
      tgtLang: it.tgtLang,
      topic: arcsById.get(it.arcId)?.topic ?? "",
      source: it.source,
      references: it.references,
      candidate: it.output,
    }));
}

async function applyJudgeToSummaries(
  targets: Array<{ summary: EvalSummary; outPath?: string }>,
  args: CliArgs,
): Promise<void> {
  if (!args.judgePreset && !args.judgeUrl) return;
  const runWithEndpoint = async (judgeUrl: string, judgeModel: string) => {
    for (const t of targets) {
      const items = buildJudgeItems(t.summary, args.judgeSplit);
      const selfJudged =
        (Boolean(judgeModel) &&
          t.summary.model.toLowerCase().includes(judgeModel.toLowerCase())) ||
        (Boolean(args.judgePreset) && t.summary.preset === args.judgePreset);
      console.error(
        `[judge] Scoring ${t.summary.label} (${items.length} items) using ${judgeModel}...`,
      );
      const result = await runJudgePass({
        judgeUrl,
        judgeModel,
        judgeApiKey: args.judgeApiKey || undefined,
        selfJudged,
        items,
        concurrency: args.judgeConcurrency,
      });
      t.summary.judges = [
        ...t.summary.judges.filter((j) => j.judgeModel !== result.judgeModel),
        result,
      ];
      if (t.outPath) {
        await writeJsonFile(t.outPath, t.summary);
      }
      console.log(
        `  [judge] ${t.summary.label} by ${result.judgeModel}: avg=${result.average.toFixed(2)}/5 (faith=${result.faithfulness.toFixed(2)} noHall=${result.noHallucination.toFixed(2)} reg=${result.register.toFixed(2)} flu=${result.fluency.toFixed(2)}, scored=${result.scoredCount}, fail=${result.failedCount})`,
      );
    }
  };

  if (args.judgePreset) {
    await withSpawnedLlama(
      args.judgePreset,
      { ctxSize: "4096", kvType: "q8_0" },
      async (baseUrl, detected) => {
        await runWithEndpoint(baseUrl, args.judgeModel || detected);
      },
    );
  } else {
    const validated = validateLocalBaseUrl(args.judgeUrl);
    if (!validated) {
      throw new Error(`Invalid --judge-url "${args.judgeUrl}".`);
    }
    const model =
      args.judgeModel || (await fetchDetectedModel(validated, "judge"));
    await runWithEndpoint(validated, model);
  }
}

async function saveSummary(
  summary: EvalSummary,
  outPath: string,
): Promise<void> {
  await writeJsonFile(outPath, summary);
  console.log(`Saved results to ${outPath}`);
}

async function finishSingleEval(
  summary: EvalSummary,
  args: ReturnType<typeof parseArgs>,
): Promise<void> {
  printSummary(summary, args.showAll);
  if (args.outPath) await saveSummary(summary, args.outPath);
  if (args.judgePreset || args.judgeUrl) {
    await applyJudgeToSummaries(
      [{ summary, outPath: args.outPath || undefined }],
      args,
    );
  }
}

async function main(): Promise<void> {
  const args = parseArgs(Bun.argv.slice(2));
  if (args.comparePaths.length > 0) {
    await runCompare(args.comparePaths);
    return;
  }

  if (args.judgeOnlyPaths.length > 0) {
    const targets: Array<{ summary: EvalSummary; outPath: string }> = [];
    for (const p of args.judgeOnlyPaths) {
      targets.push({
        summary: (await Bun.file(p).json()) as EvalSummary,
        outPath: p,
      });
    }
    await applyJudgeToSummaries(targets, args);
    return;
  }

  if (args.sweepPresets.length > 0) {
    const outDir = args.outDir || "/tmp/eval-sweep";
    const targets: Array<{ summary: EvalSummary; outPath: string }> = [];
    for (const preset of args.sweepPresets) {
      const summary = await withSpawnedLlama(
        preset,
        {
          ctxSize: args.ctxSize || undefined,
          kvType: args.kvType,
          cacheReuse: args.cacheReuse,
        },
        (baseUrl, detectedModel) =>
          runEvaluation({ baseUrl, preset, detectedModel, args }),
      );
      printSummary(summary, args.showAll);
      const outPath = join(outDir, `eval-${preset}.json`);
      await saveSummary(summary, outPath);
      targets.push({ summary, outPath });
    }
    if (args.judgePreset || args.judgeUrl) {
      await applyJudgeToSummaries(targets, args);
    }
    return;
  }

  if (args.spawn) {
    const summary = await withSpawnedLlama(
      args.preset,
      {
        hfRepo: args.hfRepo || undefined,
        modelPath: args.modelPath || undefined,
        ctxSize: args.ctxSize || undefined,
        kvType: args.kvType,
        cacheReuse: args.cacheReuse,
      },
      (baseUrl, detectedModel) =>
        runEvaluation({ baseUrl, preset: args.preset, detectedModel, args }),
    );
    await finishSingleEval(summary, args);
    return;
  }

  const baseUrl = validateLocalBaseUrl(args.url);
  if (!baseUrl) {
    console.error(`Invalid URL "${args.url}". Use localhost or https://.`);
    process.exit(1);
  }
  let detectedModel = args.preset;
  try {
    detectedModel = await fetchDetectedModel(baseUrl, args.preset);
  } catch (err) {
    console.error(
      `Cannot reach ${baseUrl}/models: ${err instanceof Error ? err.message : String(err)}`,
    );
    process.exit(1);
  }
  const summary = await runEvaluation({
    baseUrl,
    preset: args.preset,
    detectedModel,
    args,
  });
  await finishSingleEval(summary, args);
}

await main();
