import { mkdir } from "node:fs/promises";
import { dirname } from "node:path";
import type { Lang } from "../src/shared/protocol.ts";
import type { EvalItem } from "./eval-suite.ts";

export async function writeJsonFile(
  outPath: string,
  data: unknown,
): Promise<void> {
  await mkdir(dirname(outPath), { recursive: true });
  await Bun.write(outPath, `${JSON.stringify(data, null, 2)}\n`);
}

export interface LatencyStats {
  mean: number;
  p50: number;
  p95: number;
  max: number;
}

interface ServerTimings {
  promptN: number | null;
  cacheN: number | null;
  promptMs: number | null;
  promptPerSec: number | null;
  predictedN: number | null;
  predictedMs: number | null;
  predictedPerSec: number | null;
}

interface ItemCheckResult {
  chrfpp: number;
  glossaryMatched: string[];
  glossaryMissed: string[];
  forbiddenHits: string[];
  missingNumbers: string[];
  lengthRatio: number;
  lengthOk: boolean;
  scriptClean: boolean;
  formatClean: boolean;
  registerClean: boolean;
  itemPass: boolean;
}

interface JudgeScores {
  faithfulness: number;
  noHallucination: number;
  register: number;
  fluency: number;
  average: number;
  note?: string;
}

export interface JudgeSummary {
  judgeModel: string;
  judgeUrl: string;
  selfJudged: boolean;
  scoredCount: number;
  failedCount: number;
  faithfulness: number;
  noHallucination: number;
  register: number;
  fluency: number;
  average: number;
  byItemId: Record<string, JudgeScores>;
}

const DEFAULT_LENGTH_BOUNDS: Record<Lang, { min: number; max: number }> = {
  // Ratio of output.length / source.length.
  en: { min: 0.8, max: 5.2 },
  ko: { min: 0.25, max: 1.6 },
};

const PLACEHOLDER_PATTERN = /\[name\]/i;
const STOP_TOKEN_PATTERN =
  /<\|(?:eot_id|im_end|endofturn|end_of_text)\|>|<end_of_turn>|<\/s>/i;
const PREAMBLE_FORBIDDEN_PATTERN =
  /^(?:sure|certainly|here is|here's|i'm sorry|of course[,!])/i;
const PREAMBLE_FORMAT_PATTERN =
  /^(?:sure|certainly|here is|here's|i'm sorry|hello!)/i;

const GLOBAL_FORBIDDEN_OUTPUT = [
  PLACEHOLDER_PATTERN,
  STOP_TOKEN_PATTERN,
  PREAMBLE_FORBIDDEN_PATTERN,
];

const KO_CASUAL_ENDING_PATTERN =
  /(?:해|야|어|아|지|네|군|자|래|대|거야|거든|잖아|할래|갈래)[.!]$/;

const KO_FORMAL_EXEMPTIONS =
  /(?:아멘|할렐루야|기도드립니다|하시옵소서|주시옵소서|옵소서|소서|습니다|습니까|십시오|합시다|읍시다|시오|이라|리라|느니라|이니라|도다|로다|지어다|하세요|예요|이에요|네요|군요|까요|나요|세요|셔요|어요|아요|해요|죠)[.!?'"”’)]*$/;

const WORD_TOKEN_PATTERN = /[\p{L}\p{N}]+/gu;

function countNgrams(items: readonly string[], n: number): Map<string, number> {
  const counts = new Map<string, number>();
  if (items.length < n) return counts;
  for (let i = 0; i <= items.length - n; i++) {
    const key = items.slice(i, i + n).join("\u0001");
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return counts;
}

function fBetaScore(
  hypCounts: Map<string, number>,
  refCounts: Map<string, number>,
  betaSq: number,
): number | null {
  let hypTotal = 0;
  let refTotal = 0;
  let overlap = 0;
  for (const [k, hv] of hypCounts) {
    hypTotal += hv;
    const rv = refCounts.get(k);
    if (rv) overlap += Math.min(hv, rv);
  }
  for (const rv of refCounts.values()) refTotal += rv;
  if (hypTotal === 0 && refTotal === 0) return null;
  if (overlap === 0 || hypTotal === 0 || refTotal === 0) return 0;
  const precision = overlap / hypTotal;
  const recall = overlap / refTotal;
  return ((1 + betaSq) * precision * recall) / (betaSq * precision + recall);
}

function computeChrFppSingle(
  hypothesis: string,
  reference: string,
  charOrder = 6,
  wordOrder = 2,
  beta = 2,
): number {
  const hypChars = Array.from(hypothesis.replace(/\s+/g, "").toLowerCase());
  const refChars = Array.from(reference.replace(/\s+/g, "").toLowerCase());
  const hypWords = hypothesis.toLowerCase().match(WORD_TOKEN_PATTERN) ?? [];
  const refWords = reference.toLowerCase().match(WORD_TOKEN_PATTERN) ?? [];
  const betaSq = beta * beta;

  let totalScore = 0;
  let activeOrders = 0;

  for (let n = 1; n <= charOrder; n++) {
    const score = fBetaScore(
      countNgrams(hypChars, n),
      countNgrams(refChars, n),
      betaSq,
    );
    if (score !== null) {
      totalScore += score;
      activeOrders += 1;
    }
  }
  for (let n = 1; n <= wordOrder; n++) {
    const score = fBetaScore(
      countNgrams(hypWords, n),
      countNgrams(refWords, n),
      betaSq,
    );
    if (score !== null) {
      totalScore += score;
      activeOrders += 1;
    }
  }
  return activeOrders > 0 ? (totalScore / activeOrders) * 100 : 0;
}

export function computeChrFpp(
  hypothesis: string,
  references: readonly string[],
): number {
  const hyp = hypothesis.trim();
  if (!hyp || references.length === 0) return 0;
  let best = 0;
  for (const ref of references) {
    const score = computeChrFppSingle(hyp, ref.trim());
    if (score > best) best = score;
  }
  return best;
}

function isScriptClean(output: string, tgtLang: Lang): boolean {
  if (!output.trim()) return false;
  if (tgtLang === "en") {
    return !/[\uac00-\ud7af\u3130-\u318f\u4e00-\u9fff\u3040-\u30ff]/.test(
      output,
    );
  }
  return !/[\u4e00-\u9fff\u3040-\u30ff]/.test(output);
}

function isFormatClean(raw: string, output: string): boolean {
  if (!output.trim()) return false;
  if (/<think>|<\|channel>/i.test(raw)) return false;
  if (STOP_TOKEN_PATTERN.test(output) || PLACEHOLDER_PATTERN.test(output)) {
    return false;
  }
  if (
    /^(?:translation|english|korean|output|translated text)\s*:/i.test(
      raw.trim(),
    )
  ) {
    return false;
  }
  if (PREAMBLE_FORMAT_PATTERN.test(output.trim())) {
    return false;
  }
  return true;
}

function isRegisterClean(
  output: string,
  item: Pick<EvalItem, "tgtLang" | "requireFormalKo">,
): boolean {
  if (item.tgtLang !== "ko" || !item.requireFormalKo) return true;
  const trimmed = output.trim();
  if (!trimmed) return false;
  // Split into sentences and flag clear casual/banmal endings.
  const sentences = trimmed
    .split(/(?<=[.!?])\s+/)
    .map((s) => s.trim())
    .filter(Boolean);
  for (const sentence of sentences) {
    if (KO_FORMAL_EXEMPTIONS.test(sentence)) continue;
    if (KO_CASUAL_ENDING_PATTERN.test(sentence)) return false;
  }
  return true;
}

function normalizeNumericToken(token: string): string {
  return token.replaceAll(",", "");
}

const ORDINAL_WORDS: Record<string, string> = {
  "1": "first|1st",
  "2": "second|2nd",
  "3": "third|3rd",
  "4": "fourth|4th",
  "5": "fifth|5th",
  "6": "sixth|6th",
  "7": "seventh|7th",
  "8": "eighth|8th",
  "9": "ninth|9th",
  "10": "tenth|10th",
};

function checkRequiredNumbers(
  output: string,
  requiredNumbers: readonly string[] | undefined,
): string[] {
  if (!requiredNumbers || requiredNumbers.length === 0) return [];
  const compactOut = normalizeNumericToken(output);
  const missing: string[] = [];
  for (const req of requiredNumbers) {
    const normalized = normalizeNumericToken(req);
    const escaped = normalized.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const ordinal = ORDINAL_WORDS[normalized];
    const pattern = ordinal
      ? `(?:(?<!\\d)${escaped}(?!\\d)|\\b(?:${ordinal})\\b)`
      : `(?<!\\d)${escaped}(?!\\d)`;
    if (!new RegExp(pattern, "i").test(compactOut)) missing.push(req);
  }
  return missing;
}

function checkForbiddenPatterns(
  output: string,
  sourceText: string,
  itemPatterns: readonly string[] | undefined,
): string[] {
  const hits: string[] = [];
  for (const re of GLOBAL_FORBIDDEN_OUTPUT) {
    if (re.test(output)) hits.push(re.source);
  }
  // Catch hallucinated parenthetical verse tags absent in the source (e.g. "(Psalm 23:2)").
  if (
    !/\(\s*[1-3]?\s*[A-Za-z]+\s+\d+:\d+/.test(sourceText) &&
    /\(\s*[1-3]?\s*(?:Genesis|Exodus|Psalms?|Isaiah|Matthew|John|Acts|Romans|Ephesians|Philippians|Galatians|Hebrews|Corinthians)\s+\d+:\d+/i.test(
      output,
    )
  ) {
    hits.push("unstated-citation-tag");
  }
  for (const pattern of itemPatterns ?? []) {
    if (new RegExp(pattern, "i").test(output)) hits.push(pattern);
  }
  return hits;
}

export function evaluateItemOutput(
  item: EvalItem,
  rawOutput: string,
  output: string,
): ItemCheckResult {
  const outLower = output.toLowerCase();
  const glossaryMatched: string[] = [];
  const glossaryMissed: string[] = [];
  for (const termSpec of item.expectedTerms ?? []) {
    const alts = termSpec.split("|").map((x) => x.trim().toLowerCase());
    if (alts.some((alt) => outLower.includes(alt))) {
      glossaryMatched.push(termSpec);
    } else {
      glossaryMissed.push(termSpec);
    }
  }

  const forbiddenHits = checkForbiddenPatterns(
    output,
    item.text,
    item.forbiddenPatterns,
  );
  const missingNumbers = checkRequiredNumbers(output, item.requiredNumbers);
  const lengthRatio =
    item.text.trim().length > 0
      ? output.trim().length / item.text.trim().length
      : 0;
  const bounds = DEFAULT_LENGTH_BOUNDS[item.tgtLang];
  const minRatio = item.minLengthRatio ?? bounds.min;
  const maxRatio = item.maxLengthRatio ?? bounds.max;
  const lengthOk =
    output.trim().length > 0 &&
    lengthRatio >= minRatio &&
    lengthRatio <= maxRatio;

  const scriptClean = isScriptClean(output, item.tgtLang);
  const formatClean = isFormatClean(rawOutput, output);
  const registerClean = isRegisterClean(output, item);

  const itemPass =
    glossaryMissed.length === 0 &&
    forbiddenHits.length === 0 &&
    missingNumbers.length === 0 &&
    lengthOk &&
    scriptClean &&
    formatClean &&
    registerClean;

  return {
    chrfpp: computeChrFpp(output, item.references),
    glossaryMatched,
    glossaryMissed,
    forbiddenHits,
    missingNumbers,
    lengthRatio,
    lengthOk,
    scriptClean,
    formatClean,
    registerClean,
    itemPass,
  };
}

export function percentile(values: readonly number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(
    sorted.length - 1,
    Math.max(0, Math.ceil((p / 100) * sorted.length) - 1),
  );
  return sorted[idx];
}

export function summarizeStats(values: readonly number[]): LatencyStats {
  if (values.length === 0) return { mean: 0, p50: 0, p95: 0, max: 0 };
  const sum = values.reduce((a, b) => a + b, 0);
  return {
    mean: sum / values.length,
    p50: percentile(values, 50),
    p95: percentile(values, 95),
    max: Math.max(...values),
  };
}

export function extractServerTimings(timings: unknown): ServerTimings {
  const rec =
    typeof timings === "object" && timings !== null
      ? (timings as Record<string, unknown>)
      : {};
  const num = (key: string) => {
    const val = rec[key];
    return typeof val === "number" && Number.isFinite(val) ? val : null;
  };
  return {
    promptN: num("prompt_n"),
    cacheN: num("cache_n"),
    promptMs: num("prompt_ms"),
    promptPerSec: num("prompt_per_second"),
    predictedN: num("predicted_n"),
    predictedMs: num("predicted_ms"),
    predictedPerSec: num("predicted_per_second"),
  };
}

export function parseJudgeResponse(raw: string): JudgeScores | null {
  const cleaned = raw
    .replace(/<think>[\s\S]*?<\/think>/gi, "")
    .replace(/<\|channel>thought[\s\S]*?<channel\|>/gi, "")
    .trim();
  const fenced = cleaned.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1].trim() : cleaned;
  const jsonMatch = candidate.match(/\{[\s\S]*\}/);
  if (!jsonMatch) return null;
  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(jsonMatch[0]) as Record<string, unknown>;
  } catch {
    return null;
  }
  const readScore = (key: string): number | null => {
    const val = parsed[key];
    if (typeof val !== "number" || !Number.isFinite(val)) return null;
    if (val < 1 || val > 5) return null;
    return val;
  };
  const faithfulness = readScore("faithfulness");
  const noHallucination = readScore("noHallucination");
  const register = readScore("register");
  const fluency = readScore("fluency");
  if (
    faithfulness === null ||
    noHallucination === null ||
    register === null ||
    fluency === null
  ) {
    return null;
  }
  const note =
    typeof parsed.note === "string"
      ? parsed.note.trim().slice(0, 200)
      : undefined;
  return {
    faithfulness,
    noHallucination,
    register,
    fluency,
    average: (faithfulness + noHallucination + register + fluency) / 4,
    ...(note ? { note } : {}),
  };
}

interface JudgeRequestItem {
  id: string;
  srcLang: Lang;
  tgtLang: Lang;
  topic: string;
  source: string;
  references: readonly string[];
  candidate: string;
}

export async function runJudgePass(params: {
  judgeUrl: string;
  judgeModel: string;
  judgeApiKey?: string;
  selfJudged?: boolean;
  items: readonly JudgeRequestItem[];
  concurrency?: number;
}): Promise<JudgeSummary> {
  const byItemId: Record<string, JudgeScores> = {};
  let failedCount = 0;
  const concurrency = Math.max(1, params.concurrency ?? 1);
  let cursor = 0;

  const judgeOne = async (entry: JudgeRequestItem) => {
    const dirLabel =
      entry.srcLang === "ko" ? "Korean to English" : "English to Korean";
    const refBlock = entry.references
      .map((r, i) => `Ref ${i + 1}: ${r}`)
      .join("\n");
    const systemPrompt = [
      "You are a strict bilingual church-sermon translation evaluator.",
      "Score the CANDIDATE translation against the SOURCE and reference(s) from 1 (very poor) to 5 (excellent) on four criteria:",
      "- faithfulness: exact meaning, omitted-subject/pronoun resolution, numbers, and no omissions",
      "- noHallucination: 5 = no added verses, citations, placeholders, or topic bleed; 1 = major hallucination",
      "- register: reverent pastoral/biblical register (NIV/ESV-like cadence for KO->EN; 하십시오체/기도체 and standard Korean Bible book names for EN->KO)",
      "- fluency: natural, readable live caption",
      'Respond ONLY with raw JSON: {"faithfulness":N,"noHallucination":N,"register":N,"fluency":N,"note":"brief reason"}',
    ].join("\n");
    const userPrompt = [
      `Direction: ${dirLabel}`,
      entry.topic
        ? `Background topic: ${entry.topic}`
        : "Background topic: (none)",
      `SOURCE: ${entry.source}`,
      refBlock,
      `CANDIDATE: ${entry.candidate}`,
    ].join("\n");

    const headers: Record<string, string> = {
      "content-type": "application/json",
    };
    if (params.judgeApiKey) {
      headers.authorization = `Bearer ${params.judgeApiKey}`;
    }

    const res = await fetch(`${params.judgeUrl}/chat/completions`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        ...(params.judgeModel ? { model: params.judgeModel } : {}),
        messages: [
          { role: "system", content: systemPrompt },
          { role: "user", content: userPrompt },
        ],
        temperature: 0,
        max_tokens: 180,
        chat_template_kwargs: { enable_thinking: false },
      }),
      signal: AbortSignal.timeout(45_000),
    });
    if (!res.ok) {
      failedCount += 1;
      return;
    }
    const json = await res.json<{
      choices?: Array<{ message?: { content?: unknown } }>;
    }>();
    const content =
      typeof json.choices?.[0]?.message?.content === "string"
        ? json.choices[0].message.content
        : "";
    const scores = parseJudgeResponse(content);
    if (!scores) {
      failedCount += 1;
      return;
    }
    byItemId[entry.id] = scores;
  };

  const workers = Array.from({ length: concurrency }, async () => {
    while (cursor < params.items.length) {
      const idx = cursor++;
      try {
        await judgeOne(params.items[idx]);
      } catch {
        failedCount += 1;
      }
    }
  });
  await Promise.all(workers);

  const scored = Object.values(byItemId);
  const avg = (fn: (s: JudgeScores) => number) =>
    scored.length > 0
      ? scored.reduce((a, b) => a + fn(b), 0) / scored.length
      : 0;

  return {
    judgeModel: params.judgeModel,
    judgeUrl: params.judgeUrl,
    selfJudged: Boolean(params.selfJudged),
    scoredCount: scored.length,
    failedCount,
    faithfulness: avg((s) => s.faithfulness),
    noHallucination: avg((s) => s.noHallucination),
    register: avg((s) => s.register),
    fluency: avg((s) => s.fluency),
    average: avg((s) => s.average),
    byItemId,
  };
}
