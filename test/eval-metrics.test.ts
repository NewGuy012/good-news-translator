import { describe, expect, test } from "bun:test";
import {
  computeChrFpp,
  evaluateItemOutput,
  extractServerTimings,
  parseJudgeResponse,
  summarizeStats,
} from "../scripts/eval-metrics.ts";
import {
  applyHighPass85Hz,
  normalizeAudioForStt,
} from "../scripts/eval-stt-lib.ts";
import {
  ALL_EVAL_ITEMS,
  EVAL_ARCS,
  type EvalItem,
  selectEvalArcs,
} from "../scripts/eval-suite.ts";

describe("eval suite integrity", () => {
  test("has unique IDs, valid splits, non-empty references, and disjoint dev/holdout arcs", () => {
    const ids = new Set<string>();
    const devTexts = new Set<string>();
    const holdoutTexts = new Set<string>();
    const devTopics = new Set<string>();
    const holdoutTopics = new Set<string>();

    for (const arc of EVAL_ARCS) {
      expect(arc.items.length).toBeGreaterThan(0);
      if (arc.topic) {
        if (arc.split === "dev") devTopics.add(arc.topic);
        else holdoutTopics.add(arc.topic);
      }
      for (const item of arc.items) {
        expect(ids.has(item.id)).toBe(false);
        ids.add(item.id);
        expect(item.text.trim().length).toBeGreaterThan(0);
        expect(item.references.length).toBeGreaterThan(0);
        expect(item.references.every((r) => r.trim().length > 0)).toBe(true);
        const norm = item.text.trim();
        if (arc.split === "dev") devTexts.add(norm);
        else holdoutTexts.add(norm);
      }
    }

    for (const text of devTexts) expect(holdoutTexts.has(text)).toBe(false);
    for (const topic of devTopics) expect(holdoutTopics.has(topic)).toBe(false);

    expect(selectEvalArcs("legacy").flatMap((a) => a.items)).toHaveLength(23);
    expect(selectEvalArcs("dev").flatMap((a) => a.items)).toHaveLength(48);
    expect(selectEvalArcs("holdout").flatMap((a) => a.items)).toHaveLength(48);
    expect(ALL_EVAL_ITEMS).toHaveLength(96);
  });
});

describe("eval metrics", () => {
  test("computeChrFpp scores exact match at 100, handles Korean, and takes best reference", () => {
    expect(
      computeChrFpp("Grace and peace to you.", ["Grace and peace to you."]),
    ).toBeCloseTo(100, 5);
    expect(
      computeChrFpp("하나님의 은혜와 평강이 함께하시기를 바랍니다.", [
        "Wrong text",
        "하나님의 은혜와 평강이 함께하시기를 바랍니다.",
      ]),
    ).toBeCloseTo(100, 5);
    const partial = computeChrFpp("Grace and joy to you.", [
      "Grace and peace to you.",
    ]);
    expect(partial).toBeGreaterThan(20);
    expect(partial).toBeLessThan(90);
    expect(computeChrFpp("", ["Grace."])).toBe(0);
  });

  test("evaluateItemOutput catches forbidden hallucinations, missing numbers, length spikes, and casual Korean", () => {
    const koItem: EvalItem = {
      id: "t-ko",
      category: "scripture-quote",
      srcLang: "ko",
      tgtLang: "en",
      text: "요한복음 3장 16절 말씀입니다.",
      references: ["This is John 3:16."],
      expectedTerms: ["john", "3:16"],
      forbiddenPatterns: ["green pastures"],
      requiredNumbers: ["3", "16"],
      maxLengthRatio: 2.5,
    };
    expect(
      evaluateItemOutput(koItem, "This is John 3:16.", "This is John 3:16.")
        .itemPass,
    ).toBe(true);

    const hallucinated = evaluateItemOutput(
      koItem,
      "This is John 3:16 (Romans 8:28) beside green pastures and very long extra text.",
      "This is John 3:16 (Romans 8:28) beside green pastures and very long extra text.",
    );
    expect(hallucinated.itemPass).toBe(false);
    expect(hallucinated.forbiddenHits).toContain("unstated-citation-tag");
    expect(hallucinated.forbiddenHits).toContain("green pastures");
    expect(hallucinated.lengthOk).toBe(false);

    const missingNum = evaluateItemOutput(
      koItem,
      "This is John chapter 3.",
      "This is John chapter 3.",
    );
    expect(missingNum.missingNumbers).toEqual(["16"]);
    expect(missingNum.itemPass).toBe(false);

    const enKoItem: EvalItem = {
      id: "t-en",
      category: "prayer-register",
      srcLang: "en",
      tgtLang: "ko",
      text: "God bless you all today.",
      references: [
        "오늘 여러분 모두에게 하나님의 축복이 함께하시기를 바랍니다.",
      ],
      requireFormalKo: true,
    };
    expect(
      evaluateItemOutput(
        enKoItem,
        "오늘 하나님이 축복해.",
        "오늘 하나님이 축복해.",
      ).registerClean,
    ).toBe(false);
    expect(
      evaluateItemOutput(
        enKoItem,
        "오늘 하나님께서 축복하시기를 바랍니다.",
        "오늘 하나님께서 축복하시기를 바랍니다.",
      ).registerClean,
    ).toBe(true);
    expect(
      evaluateItemOutput(
        enKoItem,
        "주님께 기도드립니다. 아멘.",
        "주님께 기도드립니다. 아멘.",
      ).registerClean,
    ).toBe(true);
  });

  test("extractServerTimings, summarizeStats, and parseJudgeResponse handle valid and malformed inputs", () => {
    expect(
      extractServerTimings({
        prompt_n: 42,
        cache_n: 120,
        prompt_ms: 15.5,
        predicted_n: 20,
        predicted_ms: 210,
        predicted_per_second: 95.2,
      }),
    ).toEqual({
      promptN: 42,
      cacheN: 120,
      promptMs: 15.5,
      promptPerSec: null,
      predictedN: 20,
      predictedMs: 210,
      predictedPerSec: 95.2,
    });

    expect(summarizeStats([100, 200, 300, 400])).toEqual({
      mean: 250,
      p50: 200,
      p95: 400,
      max: 400,
    });

    const parsed = parseJudgeResponse(
      '<think>ok</think>\n```json\n{"faithfulness":5,"noHallucination":4,"register":5,"fluency":4,"note":"solid"}\n```',
    );
    expect(parsed).toEqual({
      faithfulness: 5,
      noHallucination: 4,
      register: 5,
      fluency: 4,
      average: 4.5,
      note: "solid",
    });
    expect(parseJudgeResponse("not json at all")).toBeNull();
    expect(
      parseJudgeResponse(
        '{"faithfulness":6,"noHallucination":4,"register":5,"fluency":4}',
      ),
    ).toBeNull();
  });

  test("conditions eval audio with 85 Hz HPF and keeps silent floors unboosted", () => {
    const silence = new Float32Array(1024);
    expect(normalizeAudioForStt(silence)).toBe(silence);
    const quiet = new Float32Array(1024);
    for (let i = 0; i < quiet.length; i++) {
      quiet[i] = 0.03 * Math.sin((2 * Math.PI * 440 * i) / 16_000);
    }
    const leveled = normalizeAudioForStt(quiet);
    expect(Math.max(...leveled.map(Math.abs))).toBeGreaterThan(0.08);
    const dcAndTone = new Float32Array(1600).fill(0.5);
    const hp = applyHighPass85Hz(dcAndTone, 16_000);
    expect(Math.abs(hp[hp.length - 1])).toBeLessThan(0.02);
  });
});
