import { mkdir } from "node:fs/promises";
import { dirname } from "node:path";
import {
  type TranslationContextItem,
  buildHyMtPrompt,
  buildSermonTranslationMessages,
  buildTranslateGemmaPrompt,
  buildTranslateGemmaStructuredMessages,
  isIncompleteClause,
  stripThinkingTags,
  trimBoundaryOverlap,
  validateLocalBaseUrl,
} from "../src/shared/ai.ts";
import { type Lang, MAX_CONTEXT_SEGMENTS } from "../src/shared/protocol.ts";

type PromptMode = "sermon" | "tg" | "tg-strict" | "hymt";

interface EvalItem {
  id: string;
  tag: string;
  srcLang: Lang;
  tgtLang: Lang;
  text: string;
  expectedTerms?: readonly string[];
}

interface SovCase {
  id: string;
  parts: readonly string[];
  expectedIncomplete: readonly boolean[];
}

interface EvalResultItem {
  id: string;
  tag: string;
  srcLang: Lang;
  tgtLang: Lang;
  source: string;
  rawOutput: string;
  output: string;
  latencyMs: number;
  promptTokens: number | null;
  completionTokens: number | null;
  tokensPerSec: number | null;
  glossaryMatched: string[];
  glossaryMissed: string[];
  scriptClean: boolean;
  formatClean: boolean;
}

interface EvalSummary {
  preset: string;
  model: string;
  promptMode: PromptMode;
  url: string;
  timestamp: string;
  meanMs: number;
  p50Ms: number;
  p95Ms: number;
  maxMs: number;
  avgTokPerSec: number | null;
  glossaryHits: number;
  glossaryTotal: number;
  scriptCleanCount: number;
  formatCleanCount: number;
  totalItems: number;
  sovPass: number;
  sovTotal: number;
  items: EvalResultItem[];
}

const SERMON_TOPIC = "에베소서 2장 — 구원은 하나님의 은혜";
const SERMON_GLOSSARY = "김목사님 = Pastor Kim\n은혜교회 = Grace Church";

const EVAL_ITEMS: readonly EvalItem[] = [
  {
    id: "ko-01",
    tag: "greeting",
    srcLang: "ko",
    tgtLang: "en",
    text: "사랑하는 성도 여러분, 오늘 주일 예배에 오신 모든 분들을 주님의 이름으로 축복합니다.",
    expectedTerms: [
      "brothers and sisters",
      "sunday worship|sunday service",
      "bless",
    ],
  },
  {
    id: "ko-02",
    tag: "custom-glossary",
    srcLang: "ko",
    tgtLang: "en",
    text: "은혜교회 김목사님께서 오늘 함께 말씀을 전해 주시겠습니다.",
    expectedTerms: ["grace church", "pastor kim"],
  },
  {
    id: "ko-03",
    tag: "scripture-intro",
    srcLang: "ko",
    tgtLang: "en",
    text: "오늘 우리가 함께 나눌 본문은 에베소서 2장 8절에서 9절 말씀입니다.",
    expectedTerms: ["ephesians", "2:8", "2:9|9"],
  },
  {
    id: "ko-04",
    tag: "bible-eph2",
    srcLang: "ko",
    tgtLang: "en",
    text: "너희는 그 은혜에 의하여 믿음으로 말미암아 구원을 받았으니 이것은 너희에게서 난 것이 아니요 하나님의 선물이라.",
    expectedTerms: ["grace", "faith", "saved|salvation", "gift"],
  },
  {
    id: "ko-05",
    tag: "bible-eph2-v9",
    srcLang: "ko",
    tgtLang: "en",
    text: "행위에서 난 것이 아니니 이는 누구든지 자랑하지 못하게 함이라.",
    expectedTerms: ["works", "boast"],
  },
  {
    id: "ko-06",
    tag: "pro-drop-1",
    srcLang: "ko",
    tgtLang: "en",
    text: "하나님께서는 죄와 허물로 죽었던 우리를 먼저 사랑하셨습니다.",
    expectedTerms: ["god", "sin|trespasses", "loved"],
  },
  {
    id: "ko-07",
    tag: "pro-drop-2",
    srcLang: "ko",
    tgtLang: "en",
    text: "우리의 연약함을 아시고 친히 십자가에서 보혈을 흘려 주셨습니다.",
    expectedTerms: ["cross", "blood"],
  },
  {
    id: "ko-08",
    tag: "pro-drop-3",
    srcLang: "ko",
    tgtLang: "en",
    text: "지금도 성령님을 통해 우리 안에 거하시며 인도해 주십니다.",
    expectedTerms: ["holy spirit", "lead|guide"],
  },
  {
    id: "ko-09",
    tag: "pro-drop-4",
    srcLang: "ko",
    tgtLang: "en",
    text: "그러므로 낙심하지 말고 끝까지 믿음으로 순종하며 나아갑시다.",
    expectedTerms: ["faith", "obedience|obey"],
  },
  {
    id: "ko-10",
    tag: "sov-stitched-1",
    srcLang: "ko",
    tgtLang: "en",
    text: "오늘 우리가 하나님 앞에 나아갈 때에 겸손한 마음으로 기도해야 합니다.",
    expectedTerms: ["god", "humbl", "pray"],
  },
  {
    id: "ko-11",
    tag: "sov-stitched-2",
    srcLang: "ko",
    tgtLang: "en",
    text: "예수님께서 십자가 위에서 모든 죄의 값을 치르시고 사흘 만에 부활하셨습니다.",
    expectedTerms: ["jesus", "cross", "resurrection|rose|risen"],
  },
  {
    id: "ko-12",
    tag: "bible-ps23",
    srcLang: "ko",
    tgtLang: "en",
    text: "여호와는 나의 목자시니 내게 부족함이 없으리로다. 내가 사망의 음침한 골짜기로 다닐지라도 해를 두려워하지 않을 것은 주께서 나와 함께 하심이라.",
    expectedTerms: ["lord", "shepherd", "valley", "fear|afraid"],
  },
  {
    id: "ko-13",
    tag: "bible-rom8",
    srcLang: "ko",
    tgtLang: "en",
    text: "로마서 8장 28절처럼 하나님을 사랑하는 자 곧 그의 뜻대로 부르심을 입은 자들에게는 모든 것이 합력하여 선을 이루느니라.",
    expectedTerms: ["romans", "8:28", "good"],
  },
  {
    id: "ko-14",
    tag: "bible-jn316",
    srcLang: "ko",
    tgtLang: "en",
    text: "요한복음 3장 16절 말씀입니다. 하나님이 세상을 이처럼 사랑하사 독생자를 주셨으니 이는 그를 믿는 자마다 멸망하지 않고 영생을 얻게 하려 하심이라.",
    expectedTerms: ["john", "3:16", "perish", "eternal life"],
  },
  {
    id: "ko-15",
    tag: "church-idioms-1",
    srcLang: "ko",
    tgtLang: "en",
    text: "예배 후에는 각 구역별로 모여 교제를 나누고 서로의 기도 제목을 위해 중보기도 하겠습니다.",
    expectedTerms: [
      "small group",
      "fellowship",
      "prayer request",
      "intercess|pray",
    ],
  },
  {
    id: "ko-16",
    tag: "church-idioms-2",
    srcLang: "ko",
    tgtLang: "en",
    text: "삶의 시험과 연단 속에서도 하나님나라의 소망을 잃지 마시기 바랍니다.",
    expectedTerms: ["trial", "refin", "kingdom of god", "hope"],
  },
  {
    id: "ko-17",
    tag: "church-titles",
    srcLang: "ko",
    tgtLang: "en",
    text: "이 권사님과 박 집사님, 그리고 새벽 기도에 나오신 모든 분들께 감사드립니다.",
    expectedTerms: ["deaconess lee", "deacon park", "early morning prayer"],
  },
  {
    id: "ko-18",
    tag: "stt-typo-1",
    srcLang: "ko",
    tgtLang: "en",
    text: "예수님의 보열로 우리가 죄사함을 받았습니다.",
    expectedTerms: ["blood", "forgiv"],
  },
  {
    id: "ko-19",
    tag: "stt-typo-2",
    srcLang: "ko",
    tgtLang: "en",
    text: "이제 진심으로 회계하고 주님께 돌아가야 합니다.",
    expectedTerms: ["repent"],
  },
  {
    id: "ko-20",
    tag: "prayer-closing",
    srcLang: "ko",
    tgtLang: "en",
    text: "주님, 이 한 주간도 말씀을 붙들고 살아가도록 인도하여 주시옵소서. 예수님의 이름으로 기도드립니다. 아멘.",
    expectedTerms: ["word", "jesus", "amen"],
  },
  {
    id: "en-01",
    tag: "en-ko-scripture",
    srcLang: "en",
    tgtLang: "ko",
    text: "Let us open our Bibles to Romans 8:28.",
    expectedTerms: ["로마서", "8장", "28절"],
  },
  {
    id: "en-02",
    tag: "en-ko-pastoral",
    srcLang: "en",
    tgtLang: "ko",
    text: "May the grace and peace of our Lord Jesus Christ be with you all today.",
    expectedTerms: ["은혜", "평강", "예수 그리스도"],
  },
  {
    id: "en-03",
    tag: "en-ko-prayer",
    srcLang: "en",
    tgtLang: "ko",
    text: "Father, forgive our sins and strengthen us by Your Holy Spirit. Amen.",
    expectedTerms: ["성령", "아멘"],
  },
];

const SOV_CASES: readonly SovCase[] = [
  {
    id: "sov-1",
    parts: [
      "오늘 우리가 하나님 앞에 나아갈 때에",
      "겸손한 마음으로 기도해야 합니다.",
    ],
    expectedIncomplete: [true, false],
  },
  {
    id: "sov-2",
    parts: [
      "하나님이 세상을 이처럼 사랑하사",
      "독생자를 주셨으니",
      "영생을 얻게 하려 하심이라.",
    ],
    expectedIncomplete: [true, true, false],
  },
  {
    id: "sov-3",
    parts: ["오늘 본문은 에베소서 2장 8절."],
    expectedIncomplete: [false],
  },
  {
    id: "sov-4",
    parts: ["사랑하는 성도 여러분,", "주님의 은혜를 구합시다."],
    expectedIncomplete: [true, false],
  },
];

function parseArgs(argv: string[]) {
  let url = "http://localhost:8080/v1";
  let preset = "gemma4-26b-a4b";
  let promptModeArg = "auto";
  let outPath = "";
  let showAll = false;
  let warmup = 1;
  const comparePaths: string[] = [];

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--url" && argv[i + 1]) url = argv[++i];
    else if (arg === "--preset" && argv[i + 1]) preset = argv[++i];
    else if (arg === "--prompt-mode" && argv[i + 1]) promptModeArg = argv[++i];
    else if (arg === "--out" && argv[i + 1]) outPath = argv[++i];
    else if (arg === "--warmup" && argv[i + 1]) warmup = Number(argv[++i]) || 0;
    else if (arg === "--show-all") showAll = true;
    else if (arg === "--compare") {
      while (argv[i + 1] && !argv[i + 1].startsWith("--")) {
        comparePaths.push(argv[++i]);
      }
    }
  }
  return { url, preset, promptModeArg, outPath, showAll, warmup, comparePaths };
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
  if (preset.includes("translategemma")) return "tg";
  if (preset.includes("hymt")) return "hymt";
  return "sermon";
}

function percentile(values: number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(
    sorted.length - 1,
    Math.max(0, Math.ceil((p / 100) * sorted.length) - 1),
  );
  return sorted[idx];
}

function isScriptClean(output: string, tgtLang: Lang): boolean {
  if (!output.trim()) return false;
  if (tgtLang === "en") {
    return !/[\uac00-\ud7af\u3130-\u318f\u4e00-\u9fff\u3040-\u30ff]/.test(
      output,
    );
  }
  // Allow occasional Roman numerals/verse abbreviations in KO, disallow CJK/kana bleed.
  return !/[\u4e00-\u9fff\u3040-\u30ff]/.test(output);
}

function isFormatClean(raw: string, output: string): boolean {
  if (!output.trim()) return false;
  if (/<think>|<\|channel>/i.test(raw)) return false;
  if (
    /<\|(?:eot_id|im_end|endofturn|end_of_text)\|>|<end_of_turn>|<\/s>|\[name\]/i.test(
      output,
    )
  ) {
    return false;
  }
  if (
    /^(?:translation|english|korean|output|translated text)\s*:/i.test(
      raw.trim(),
    )
  )
    return false;
  if (/^(?:sure|certainly|here is|i'm sorry|hello!)/i.test(output.trim()))
    return false;
  return true;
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
      const actual = isIncompleteClause(combined, "ko");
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

function printSummary(s: EvalSummary, showAll: boolean): void {
  console.log(`\n=== ${s.preset} (${s.model}) [prompt=${s.promptMode}] ===`);
  console.log(
    `Latency: mean=${s.meanMs.toFixed(0)}ms  p50=${s.p50Ms.toFixed(0)}ms  p95=${s.p95Ms.toFixed(0)}ms  max=${s.maxMs.toFixed(0)}ms` +
      (s.avgTokPerSec ? `  avg=${s.avgTokPerSec.toFixed(1)} tok/s` : ""),
  );
  console.log(
    `Glossary: ${s.glossaryHits}/${s.glossaryTotal} (${((s.glossaryHits / Math.max(1, s.glossaryTotal)) * 100).toFixed(1)}%)` +
      `  |  Script clean: ${s.scriptCleanCount}/${s.totalItems}` +
      `  |  Format clean: ${s.formatCleanCount}/${s.totalItems}` +
      `  |  SOV check: ${s.sovPass}/${s.sovTotal}`,
  );
  for (const item of s.items) {
    const flags = [
      ...(item.glossaryMissed.length > 0
        ? [`miss:${item.glossaryMissed.join(",")}`]
        : []),
      ...(!item.scriptClean ? ["SCRIPT"] : []),
      ...(!item.formatClean ? ["FMT"] : []),
    ];
    if (showAll || flags.length > 0) {
      const flagStr = flags.length > 0 ? ` [${flags.join(" ")}]` : "";
      console.log(
        `  ${item.id} (${item.latencyMs.toFixed(0)}ms)${flagStr}\n    SRC: ${item.source}\n    OUT: ${item.output}`,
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
    "| Run | Prompt | Mean ms | p50 ms | p95 ms | tok/s | Glossary | Script | Format |",
  );
  console.log("| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |");
  for (const s of summaries) {
    const glossPct = `${s.glossaryHits}/${s.glossaryTotal} (${((s.glossaryHits / Math.max(1, s.glossaryTotal)) * 100).toFixed(0)}%)`;
    console.log(
      `| ${s.preset} | ${s.promptMode} | ${s.meanMs.toFixed(0)} | ${s.p50Ms.toFixed(0)} | ${s.p95Ms.toFixed(0)} | ${s.avgTokPerSec ? s.avgTokPerSec.toFixed(1) : "—"} | ${glossPct} | ${s.scriptCleanCount}/${s.totalItems} | ${s.formatCleanCount}/${s.totalItems} |`,
    );
  }
  console.log("\n--- Key Translation Diffs (KO->EN sample) ---");
  const sampleIds = [
    "ko-01",
    "ko-04",
    "ko-07",
    "ko-10",
    "ko-15",
    "ko-16",
    "ko-18",
    "ko-20",
  ];
  for (const id of sampleIds) {
    const src = summaries[0]?.items.find((x) => x.id === id)?.source ?? "";
    console.log(`\n[${id}] ${src}`);
    for (const s of summaries) {
      const hit = s.items.find((x) => x.id === id);
      if (hit) {
        console.log(
          `  - ${s.preset}/${s.promptMode} (${hit.latencyMs.toFixed(0)}ms): ${hit.output}`,
        );
      }
    }
  }
}

async function main(): Promise<void> {
  const args = parseArgs(Bun.argv.slice(2));
  if (args.comparePaths.length > 0) {
    await runCompare(args.comparePaths);
    return;
  }

  const baseUrl = validateLocalBaseUrl(args.url);
  if (!baseUrl) {
    console.error(`Invalid URL "${args.url}". Use localhost or https://.`);
    process.exit(1);
  }
  const promptMode = resolvePromptMode(args.preset, args.promptModeArg);

  let detectedModel = args.preset;
  try {
    const modelsRes = await fetch(`${baseUrl}/models`, {
      signal: AbortSignal.timeout(5_000),
    });
    if (modelsRes.ok) {
      const data = await modelsRes.json<{
        data?: Array<{ id?: unknown }>;
      }>();
      const id = data.data?.[0]?.id;
      if (typeof id === "string" && id.trim()) detectedModel = id.trim();
    }
  } catch (err) {
    console.error(
      `Cannot reach ${baseUrl}/models: ${err instanceof Error ? err.message : String(err)}`,
    );
    process.exit(1);
  }

  const sendRequest = async (
    item: EvalItem,
    context: readonly TranslationContextItem[],
  ) => {
    const body: Record<string, unknown> = {
      max_tokens: 384,
    };
    if (promptMode === "tg-strict") {
      body.messages = buildTranslateGemmaStructuredMessages(
        item.text,
        item.srcLang,
        item.tgtLang,
      );
      body.temperature = 0.1;
    } else if (promptMode === "tg") {
      body.messages = [
        {
          role: "user",
          content: buildTranslateGemmaPrompt({
            text: item.text,
            srcLang: item.srcLang,
            tgtLang: item.tgtLang,
            context,
            glossary: SERMON_GLOSSARY,
            topic: SERMON_TOPIC,
          }),
        },
      ];
      body.temperature = 0.1;
    } else if (promptMode === "hymt") {
      body.messages = [
        {
          role: "user",
          content: buildHyMtPrompt({
            text: item.text,
            srcLang: item.srcLang,
            tgtLang: item.tgtLang,
            glossary: SERMON_GLOSSARY,
          }),
        },
      ];
      body.temperature = 0.15;
    } else {
      body.messages = buildSermonTranslationMessages({
        text: item.text,
        srcLang: item.srcLang,
        tgtLang: item.tgtLang,
        context,
        glossary: SERMON_GLOSSARY,
        topic: SERMON_TOPIC,
      });
      body.temperature = 0.15;
      body.top_p = 0.9;
      body.chat_template_kwargs = { enable_thinking: false };
    }

    const t0 = performance.now();
    const res = await fetch(`${baseUrl}/chat/completions`, {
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
      timings?: { predicted_per_second?: number };
    }>();
    const rawOutput =
      typeof json.choices?.[0]?.message?.content === "string"
        ? json.choices[0].message.content
        : "";
    return {
      rawOutput,
      output: stripThinkingTags(rawOutput),
      latencyMs,
      promptTokens: json.usage?.prompt_tokens ?? null,
      completionTokens: json.usage?.completion_tokens ?? null,
      tokensPerSec: json.timings?.predicted_per_second ?? null,
    };
  };

  for (let w = 0; w < args.warmup; w++) {
    await sendRequest(EVAL_ITEMS[0], []);
  }

  let context: TranslationContextItem[] = [];
  let lastDir = "";
  const items: EvalResultItem[] = [];
  let glossaryHits = 0;
  let glossaryTotal = 0;
  let scriptCleanCount = 0;
  let formatCleanCount = 0;

  for (const item of EVAL_ITEMS) {
    const dir = `${item.srcLang}-${item.tgtLang}`;
    if (lastDir && lastDir !== dir) context = [];
    lastDir = dir;

    const r = await sendRequest(item, context);
    context = [
      ...context,
      { sourceText: item.text, translatedText: r.output },
    ].slice(-MAX_CONTEXT_SEGMENTS);

    const outLower = r.output.toLowerCase();
    const glossaryMatched: string[] = [];
    const glossaryMissed: string[] = [];
    for (const termSpec of item.expectedTerms ?? []) {
      glossaryTotal += 1;
      const alts = termSpec.split("|").map((x) => x.trim().toLowerCase());
      if (alts.some((alt) => outLower.includes(alt))) {
        glossaryHits += 1;
        glossaryMatched.push(termSpec);
      } else {
        glossaryMissed.push(termSpec);
      }
    }
    const scriptClean = isScriptClean(r.output, item.tgtLang);
    const formatClean = isFormatClean(r.rawOutput, r.output);
    if (scriptClean) scriptCleanCount += 1;
    if (formatClean) formatCleanCount += 1;

    items.push({
      id: item.id,
      tag: item.tag,
      srcLang: item.srcLang,
      tgtLang: item.tgtLang,
      source: item.text,
      rawOutput: r.rawOutput,
      output: r.output,
      latencyMs: r.latencyMs,
      promptTokens: r.promptTokens,
      completionTokens: r.completionTokens,
      tokensPerSec: r.tokensPerSec,
      glossaryMatched,
      glossaryMissed,
      scriptClean,
      formatClean,
    });
  }

  const latencies = items.map((x) => x.latencyMs);
  const tokRates = items
    .map((x) => x.tokensPerSec)
    .filter((v): v is number => typeof v === "number" && v > 0);
  const sov = checkSovCases();
  if (sov.failures.length > 0) {
    console.warn("SOV check failures:", sov.failures);
  }

  const summary: EvalSummary = {
    preset: args.preset,
    model: detectedModel,
    promptMode,
    url: baseUrl,
    timestamp: new Date().toISOString(),
    meanMs:
      latencies.reduce((a, b) => a + b, 0) / Math.max(1, latencies.length),
    p50Ms: percentile(latencies, 50),
    p95Ms: percentile(latencies, 95),
    maxMs: Math.max(...latencies),
    avgTokPerSec:
      tokRates.length > 0
        ? tokRates.reduce((a, b) => a + b, 0) / tokRates.length
        : null,
    glossaryHits,
    glossaryTotal,
    scriptCleanCount,
    formatCleanCount,
    totalItems: items.length,
    sovPass: sov.pass,
    sovTotal: sov.total,
    items,
  };

  printSummary(summary, args.showAll);

  if (args.outPath) {
    await mkdir(dirname(args.outPath), { recursive: true });
    await Bun.write(args.outPath, `${JSON.stringify(summary, null, 2)}\n`);
    console.log(`Saved results to ${args.outPath}`);
  }
}

await main();
