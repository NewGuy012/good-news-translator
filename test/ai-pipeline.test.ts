import { afterEach, describe, expect, spyOn, test } from "bun:test";
import {
  WorkerRpcClient,
  sttClient,
  translateClient,
} from "../src/client/lib/ai-client.ts";
import { createProgressCallback } from "../src/client/workers/worker-utils.ts";
import {
  type HostAiSettings,
  HostSpeechPipeline,
  type LocalFailureEvent,
  loadHostAiSettings,
  saveHostAiSettings,
  testLocalEndpoint,
} from "../src/client/lib/host-ai.ts";
import {
  BIBLE_BOOKS_GLOSSARY,
  MAX_STT_PROMPT_LENGTH,
  VadChunker,
  applyConservativeSttCorrections,
  buildHyMtPrompt,
  buildSermonSttPrompt,
  buildSermonTranslationMessages,
  buildTranslateGemmaPrompt,
  cleanTranscriptText,
  computeMaxTranslationTokens,
  formatGlossaryFile,
  isIncompleteClause,
  listGlossaryDisplayEntries,
  parseCustomGlossary,
  parseGlossaryEntries,
  parseImportedGlossaryText,
  rankNativeVoices,
  stripThinkingTags,
  trimBoundaryOverlap,
  validateLocalBaseUrl,
} from "../src/shared/ai.ts";
import { encodeWavMono } from "../src/shared/audio-codec.ts";

const FRAME_SAMPLES = 512;

function makeFrame(value: number): Float32Array {
  const frame = new Float32Array(FRAME_SAMPLES);
  frame.fill(value);
  return frame;
}

describe("Local URL validation", () => {
  test("allows loopback, .local HTTP, and HTTPS for Local Server URLs", () => {
    expect(validateLocalBaseUrl("http://localhost:8080/v1/")).toBe(
      "http://localhost:8080/v1",
    );
    expect(validateLocalBaseUrl("http://127.0.0.1:8081/v1")).toBe(
      "http://127.0.0.1:8081/v1",
    );
    expect(validateLocalBaseUrl("http://booth-mac.local:8080/v1")).toBe(
      "http://booth-mac.local:8080/v1",
    );
    expect(validateLocalBaseUrl("https://ai.internal/v1")).toBe(
      "https://ai.internal/v1",
    );
    expect(validateLocalBaseUrl("http://example.com/v1")).toBeNull();
    expect(validateLocalBaseUrl("file:///tmp/model")).toBeNull();
    expect(validateLocalBaseUrl("http://user:pw@localhost:8080/v1")).toBeNull();
  });
});

describe("audio codec", () => {
  test("writes valid mono 16-bit PCM WAV header and clamps samples", () => {
    const buf = new DataView(
      encodeWavMono(new Float32Array([-2, -0.5, 0, 0.5, 2]), 22_050),
    );
    expect(
      String.fromCharCode(
        buf.getUint8(0),
        buf.getUint8(1),
        buf.getUint8(2),
        buf.getUint8(3),
      ),
    ).toBe("RIFF");
    expect(buf.getUint32(24, true)).toBe(22_050);
    expect(buf.getUint16(22, true)).toBe(1);
    expect(buf.getUint16(34, true)).toBe(16);
    expect(buf.byteLength).toBe(44 + 10);
    expect(buf.getInt16(44, true)).toBe(-32768);
    expect(buf.getInt16(52, true)).toBe(32767);
  });
});

describe("sermon transcript cleanup and prompting", () => {
  test("filters hallucinations and loops while preserving genuine sermon words", () => {
    expect(cleanTranscriptText("구독과 좋아요 부탁드립니다.", "ko")).toBe("");
    expect(
      cleanTranscriptText(
        "자막 제공 및 자막 제공 및 광고를 포함하고 있습니다.",
        "ko",
      ),
    ).toBe("");
    expect(cleanTranscriptText("嗯。", "ko")).toBe("");
    expect(cleanTranscriptText("Thanks for watching!", "en")).toBe("");
    expect(cleanTranscriptText("The End", "en")).toBe("");
    expect(cleanTranscriptText("Faithful to the end.", "en")).toBe(
      "Faithful to the end.",
    );
    expect(cleanTranscriptText("[음악] (박수)", "ko")).toBe("");
    expect(cleanTranscriptText("은혜 은혜 은혜 은혜 은혜", "ko")).toBe("");
    expect(cleanTranscriptText("아멘!", "ko")).toBe("아멘!");
    expect(cleanTranscriptText("Amen, thank you Lord.", "en")).toBe(
      "Amen, thank you Lord.",
    );
    expect(cleanTranscriptText("하나님께 감사합니다.", "ko")).toBe(
      "하나님께 감사합니다.",
    );
  });

  test("trims duplicate boundary tokens caused by overlap splits", () => {
    expect(
      trimBoundaryOverlap("grace and peace to you", "peace to you all today"),
    ).toBe("all today");
    expect(
      trimBoundaryOverlap("오늘 에베소서 2장을 함께", "2장을 함께 읽겠습니다"),
    ).toBe("읽겠습니다");
    expect(trimBoundaryOverlap("하나님 나라", "하나님나라의 은혜")).toBe(
      "의 은혜",
    );
    expect(trimBoundaryOverlap("하나님 나라,", "하나님나라의 은혜")).toBe(
      "의 은혜",
    );
    expect(trimBoundaryOverlap("grace", "grace")).toBe("grace");
  });

  test("classifies incomplete Korean SOV clauses and complete sentence endings", () => {
    expect(
      isIncompleteClause("오늘 우리가 하나님 앞에 나아갈 때에", "ko"),
    ).toBe(true);
    expect(isIncompleteClause("비록 고난 가운데 있을지라도", "ko")).toBe(true);
    expect(isIncompleteClause("우리의 죄를 대신하여", "ko")).toBe(true);
    expect(isIncompleteClause("하나님이 세상을 이처럼 사랑하사", "ko")).toBe(
      true,
    );
    expect(isIncompleteClause("사랑하는 성도 여러분,", "ko")).toBe(true);
    expect(isIncompleteClause("주님께서 우리에게.", "ko")).toBe(true);
    expect(isIncompleteClause("예수님께서 주신", "ko")).toBe(true);
    expect(isIncompleteClause("그래서요", "ko")).toBe(true);

    expect(isIncompleteClause("겸손한 마음으로 기도해야 합니다.", "ko")).toBe(
      false,
    );
    expect(isIncompleteClause("영생을 얻게 하려 하심이라.", "ko")).toBe(false);
    expect(isIncompleteClause("오늘 본문은 에베소서 2장 8절.", "ko")).toBe(
      false,
    );
    expect(isIncompleteClause("주님의 십자가", "ko")).toBe(false);
    expect(isIncompleteClause("아멘!", "ko")).toBe(false);
    expect(isIncompleteClause("무엇인지 아시나요?", "ko")).toBe(false);
    expect(isIncompleteClause("And we pray that", "en")).toBe(true);
    expect(isIncompleteClause("We pray in Jesus' name.", "en")).toBe(false);
  });

  test("includes all 66 Bible books, expanded glossary, topic priming, and 1-segment low-latency context", () => {
    expect(BIBLE_BOOKS_GLOSSARY).toHaveLength(66);

    const custom = parseCustomGlossary(
      "은혜 = favor\nPastor Kim\n은혜 = grace\nPastor Kim\n빈값 =\n= 무효",
    );
    expect(custom).toEqual([
      { source: "은혜", target: "grace" },
      { source: "Pastor Kim", target: "" },
    ]);

    const entries = parseGlossaryEntries("은혜 = favor\n김목사님 = Pastor Kim");
    expect(entries.find((e) => e.source === "하나님")?.target).toBe("God");
    expect(entries.find((e) => e.source === "은혜")?.target).toBe("favor");
    expect(entries.find((e) => e.source === "보혈")?.target).toBe(
      "precious blood",
    );
    expect(
      parseGlossaryEntries("", "en", "ko").find((e) => e.source === "God")
        ?.target,
    ).toBe("하나님");
    // Primary pastoral rendering wins on EN->KO reverse-swap collisions.
    expect(
      parseGlossaryEntries("", "en", "ko").find(
        (e) => e.source === "God the Father",
      )?.target,
    ).toBe("하나님 아버지");
    expect(
      parseGlossaryEntries("", "en", "ko").find(
        (e) => e.source === "Holy Spirit",
      )?.target,
    ).toBe("성령");
    expect(computeMaxTranslationTokens("아멘.", "en")).toBe(64);
    expect(computeMaxTranslationTokens("a".repeat(300), "en")).toBe(384);
    expect(computeMaxTranslationTokens("Let us pray.", "ko")).toBe(64);

    const display = listGlossaryDisplayEntries(
      "김목사님 = Pastor Kim\n에베소서\n창세기 = Book of Genesis",
      "ko",
      "en",
    );
    expect(display[0]).toEqual({
      source: "김목사님",
      target: "Pastor Kim",
      isCustom: true,
      category: "church",
    });
    expect(display[1]).toEqual({
      source: "창세기",
      target: "Book of Genesis",
      isCustom: true,
      category: "church",
    });
    // Target-less custom Bible book defers to built-in book translation without duplicating keys.
    expect(display.filter((e) => e.source === "에베소서")).toEqual([
      {
        source: "에베소서",
        target: "Ephesians",
        isCustom: false,
        category: "books",
      },
    ]);
    expect(display.filter((e) => e.source === "창세기")).toHaveLength(1);

    const context = Array.from({ length: 10 }, (_, idx) => ({
      sourceText: `문장${idx + 1}`,
      translatedText: `Line${idx + 1}`,
    }));
    const msgA = buildSermonTranslationMessages({
      text: "요한복음 3장 16절을 보겠습니다.",
      srcLang: "ko",
      tgtLang: "en",
      glossary: "은혜 = grace",
      topic: "에베소서 2장 — 구원은 은혜",
      context,
    });
    const msgB = buildSermonTranslationMessages({
      text: "로마서 8장 1절 말씀입니다.",
      srcLang: "ko",
      tgtLang: "en",
      glossary: "은혜 = grace",
      topic: "에베소서 2장 — 구원은 은혜",
      context,
    });
    // System prompt stays static across turns for KV-cache reuse without dumping unused core terms.
    expect(msgA[0].content).toBe(msgB[0].content);
    expect(msgA[0].content).toContain("에베소서 2장 — 구원은 은혜");
    expect(msgA[0].content).not.toContain("독생자 = one and only Son");
    // Only turn-referenced terms and books go in the user prompt, with custom overrides winning.
    expect(msgA[1].content).toContain("요한복음 = John");
    expect(msgA[1].content).not.toContain("로마서 = Romans");
    expect(msgA[1].content).toContain(
      "Translate to English:\n요한복음 3장 16절을 보겠습니다.",
    );
    const overrideMsg = buildSermonTranslationMessages({
      text: "에베소서 2장 8절을 보겠습니다.",
      srcLang: "ko",
      tgtLang: "en",
      glossary: "에베소서 = Letter to the Ephesians",
      topic: "에베소서 2장",
    });
    expect(overrideMsg[1].content).toContain(
      "에베소서 = Letter to the Ephesians",
    );
    expect(overrideMsg[1].content).not.toContain("에베소서 = Ephesians");
    // 1-segment sliding window cuts prefill latency while keeping immediate pronoun continuity.
    expect(msgA[1].content).not.toContain("문장9 =>");
    expect(msgA[1].content).toContain("문장10 => Line10");
    expect(
      msgA[1].content.indexOf("Context (do not re-translate):"),
    ).toBeLessThan(msgA[1].content.indexOf("Glossary (use exact terms):"));

    // Whole-word English boundary check rejects substring false positives while matching plurals/possessives.
    const enMsg = buildSermonTranslationMessages({
      text: "These are important facts to remark on during trials, testimonies, and the pastor's prayers.",
      srcLang: "en",
      tgtLang: "ko",
    });
    expect(enMsg[1].content).not.toContain("Acts = 사도행전");
    expect(enMsg[1].content).not.toContain("Mark = 마가복음");
    expect(enMsg[1].content).toContain("trial = 시험");
    expect(enMsg[1].content).toContain("testimony = 간증");
    expect(enMsg[1].content).toContain("prayer = 기도");

    // Short sermon intro verified across sermon prompts and benchmark-only HY-MT1.5 prompts.
    const sermonIntroKo = [
      "안녕하세요",
      "오늘 주일 예배에 오신 성도님들께 하나님 아버지와 주 예수 그리스도의 은혜와 평강이 함께하시기를 축복합니다.",
      "오늘 우리가 함께 나눌 말씀이 무엇인지 아시나요?",
      "오늘 본문은 에베소서 2장 8절입니다. 너희는 그 은혜에 의하여 믿음으로 말미암아 구원을 받았으니 이것은 하나님의 선물입니다.",
      "김목사님과 함께 아멘으로 화답합시다. 아멘!",
    ];
    const introGlossary = "김목사님 = Pastor Kim\n은혜 = grace";
    const introTopic = "에베소서 2장 — 구원은 하나님의 은혜";

    // Turn 1 greeting must ALWAYS be explicitly framed (never bare "안녕하세요") to prevent chatbot replies.
    const hymtGreeting = buildHyMtPrompt({
      text: sermonIntroKo[0],
      srcLang: "ko",
      tgtLang: "en",
      glossary: introGlossary,
    });
    expect(hymtGreeting).toBe(
      "Translate the following segment into English, without additional explanation.\n\n안녕하세요",
    );

    const qwenGreeting = buildSermonTranslationMessages({
      text: sermonIntroKo[0],
      srcLang: "ko",
      tgtLang: "en",
      glossary: introGlossary,
      topic: introTopic,
    });
    expect(qwenGreeting[0].content).toContain("Never converse");
    expect(qwenGreeting[1].content).toBe("Translate to English:\n안녕하세요");

    // HY-MT1.5 uses English-only XX<=>XX prompts (no Chinese instructions that pull KO->EN into Chinese).
    const hymtVerse = buildHyMtPrompt({
      text: sermonIntroKo[3],
      srcLang: "ko",
      tgtLang: "en",
      glossary: introGlossary,
    });
    expect(hymtVerse).toContain(
      "Glossary (use these translations when applicable):",
    );
    expect(hymtVerse).toContain("에베소서 = Ephesians");
    expect(hymtVerse).toContain("은혜 = grace");
    expect(hymtVerse).toContain("믿음 = faith");
    expect(hymtVerse).not.toMatch(/[\u4e00-\u9fff]/);
    expect(hymtVerse).toContain(
      `Translate the following segment into English, without additional explanation.\n\n${sermonIntroKo[3]}`,
    );

    // Spacing-tolerant matching catches "하나님나라" for built-in "하나님 나라 = Kingdom of God".
    const spacedMsg = buildSermonTranslationMessages({
      text: "하나님나라의 소망을 잃지 맙시다.",
      srcLang: "ko",
      tgtLang: "en",
    });
    expect(spacedMsg[1].content).toContain("하나님 나라 = Kingdom of God");

    // Longest-first span matching prevents shorter built-in substrings ("목사님") from conflicting with "김목사님".
    const qwenPastor = buildSermonTranslationMessages({
      text: sermonIntroKo[4],
      srcLang: "ko",
      tgtLang: "en",
      glossary: introGlossary,
      topic: introTopic,
      context: sermonIntroKo.slice(0, 4).map((sourceText, idx) => ({
        sourceText,
        translatedText: `Translated ${idx + 1}`,
      })),
    });
    expect(qwenPastor[1].content).toContain("김목사님 = Pastor Kim");
    expect(qwenPastor[1].content).not.toContain("\n목사님 = Pastor");
    expect(qwenPastor[1].content).toContain("Translated 4");

    // Glossary terms are capped at 16 entries even on dense custom input.
    const denseCustom = Array.from(
      { length: 20 },
      (_, i) => `용어${i} = term${i}`,
    ).join("\n");
    const hymtCapped = buildHyMtPrompt({
      text: Array.from({ length: 20 }, (_, i) => `용어${i}`).join(" "),
      srcLang: "ko",
      tgtLang: "en",
      glossary: denseCustom,
    });
    const termLines = hymtCapped.split("\n\n")[0].split("\n").slice(1);
    expect(termLines).toHaveLength(16);

    expect(
      stripThinkingTags('<think>internal reasoning</think>\n"Eternal life"'),
    ).toBe("Eternal life");
    expect(
      stripThinkingTags(
        "<|channel>thought\nconsider tone<channel|>Grace and peace.",
      ),
    ).toBe("Grace and peace.");
    expect(stripThinkingTags("Translation: Grace and peace.")).toBe(
      "Grace and peace.",
    );
    expect(stripThinkingTags("Grace and peace.<|eot_id|>")).toBe(
      "Grace and peace.",
    );
    expect(stripThinkingTags("Grace<think>unclosed")).toBe("Grace");
    expect(stripThinkingTags('He said "Amen" today.')).toBe(
      'He said "Amen" today.',
    );

    const sttPrompt = buildSermonSttPrompt(
      "ko",
      "김목사님 = Pastor Kim\n은혜교회 = Grace Church",
      "하나님의 은혜 안에서",
      "에베소서 2장",
    );
    expect(sttPrompt.length).toBeLessThanOrEqual(MAX_STT_PROMPT_LENGTH);
    expect(sttPrompt.startsWith("하나님의 은혜 안에서.")).toBe(true);
    expect(sttPrompt).toContain("에베소서 2장.");
    expect(sttPrompt).toContain("김목사님, 은혜교회");
    expect(sttPrompt).toContain("보혈, 회개");
    expect(sttPrompt).not.toContain("Pastor Kim");
    expect(sttPrompt.endsWith(".")).toBe(true);

    const enSttPrompt = buildSermonSttPrompt(
      "en",
      "김목사님 = Pastor Kim\n은혜교회 = Grace Church",
      "Let us open our Bibles to Romans 8:28.",
      "Ephesians 2",
    );
    expect(enSttPrompt).toContain("Pastor Kim, Grace Church");
    expect(enSttPrompt).not.toContain("김목사님");
    expect(enSttPrompt.endsWith(".")).toBe(true);

    const longGlossaryPrompt = buildSermonSttPrompt(
      "ko",
      Array.from({ length: 120 }, (_, i) => `성경용어${i}`).join("\n"),
      "오늘 우리가 함께 나눌 본문은 에베소서 2장 8절에서 9절 말씀입니다. 너희는 그 은혜에 의하여 믿음으로 말미암아 구원을 받았으니 이것은 하나님의 선물이라.",
      "로마서 강해",
    );
    expect(longGlossaryPrompt.length).toBeLessThanOrEqual(
      MAX_STT_PROMPT_LENGTH,
    );
    expect(longGlossaryPrompt).toContain("로마서 강해.");
    expect(longGlossaryPrompt).toContain("성경용어0");
    expect(longGlossaryPrompt.endsWith(".")).toBe(true);

    // Long topic + recent tail drops older tail before term budgeting so custom names stay in prompt.
    const longTopicPrompt = buildSermonSttPrompt(
      "ko",
      "김목사님 = Pastor Kim\n은혜교회 = Grace Church",
      "오늘 우리가 함께 나눌 본문은 에베소서 2장 8절에서 9절 말씀입니다.",
      "에베소서 2장 8절에서 10절 — 허물과 죄로 죽었던 우리를 크신 사랑과 긍휼로 그리스도와 함께 살리신 하나님의 은혜와 믿음으로 받는 구원의 선물에 대한 주일 예배 강해 설교입니다",
    );
    expect(longTopicPrompt.length).toBeLessThanOrEqual(MAX_STT_PROMPT_LENGTH);
    expect(longTopicPrompt).toContain("김목사님, 은혜교회");
    expect(longTopicPrompt.endsWith(".")).toBe(true);
  });

  test("builds TranslateGemma sermon prompt with topic, glossary, 1-segment context cap, and double blank line", () => {
    const context = Array.from({ length: 6 }, (_, idx) => ({
      sourceText: `문장${idx + 1}`,
      translatedText: `Line${idx + 1}`,
    }));
    const sourceText = "김목사님과 에베소서 2장 8절의 은혜를 나눕니다.";
    const prompt = buildTranslateGemmaPrompt({
      text: sourceText,
      srcLang: "ko",
      tgtLang: "en",
      topic: "에베소서 2장 — 구원은 은혜",
      glossary: "김목사님 = Pastor Kim\n집사님 = Deacon",
      context,
    });
    expect(prompt).toContain("Korean (ko) to English (en)");
    expect(prompt).toContain("church sermon tone");
    expect(prompt).toContain(
      "Topic (background only): 에베소서 2장 — 구원은 은혜.",
    );
    expect(prompt).toContain("김목사님=Pastor Kim");
    expect(prompt).toContain("에베소서=Ephesians");
    expect(prompt).not.toContain("목사님=Pastor;");
    expect(prompt).not.toContain("집사님");
    // 1-segment sliding window drops oldest 5 of 6 for lower prefill latency.
    expect(prompt).not.toContain("문장5 =>");
    expect(prompt).toContain("문장6 => Line6");
    expect(
      prompt.endsWith(
        `Please translate the following Korean text into English:\n\n\n${sourceText}`,
      ),
    ).toBe(true);
  });

  test("supports KRV/NKRV <-> NIV/ESV categories, KO->EN-only terms, Korean spacing tolerance, book aliases, ambiguous EN book guards, and weekly precedence", () => {
    expect(
      listGlossaryDisplayEntries(undefined, "ko", "en").filter(
        (e) => e.category !== "books",
      ).length,
    ).toBeGreaterThanOrEqual(350);

    // KO->EN-only KRV archaic/idiom/ambiguous-EN terms appear in KO->EN, never reverse into EN->KO.
    const koMsg = buildSermonTranslationMessages({
      text: "가라사대 보혜사와 성령의 역사하심으로 푸른 초장과 애굽과 다메섹과 당회를 기억합시다.",
      srcLang: "ko",
      tgtLang: "en",
    });
    expect(koMsg[1].content).toContain("가라사대 = said");
    expect(koMsg[1].content).toContain("보혜사 = Advocate");
    expect(koMsg[1].content).toContain("푸른 초장 = green pastures");
    expect(koMsg[1].content).toContain("애굽 = Egypt");
    expect(koMsg[1].content).toContain("다메섹 = Damascus");
    expect(koMsg[1].content).toContain("당회 = session");

    const enNoLeak = buildSermonTranslationMessages({
      text: "We advocate for the poor during the afternoon session with our brother and sister.",
      srcLang: "en",
      tgtLang: "ko",
    });
    expect(enNoLeak[1].content).not.toContain("보혜사");
    expect(enNoLeak[1].content).not.toContain("당회");
    expect(enNoLeak[1].content).not.toContain("형제님");
    expect(enNoLeak[1].content).not.toContain("자매님");

    // Primary Korean Protestant defaults preserved on EN->KO reverse swap.
    const enEntries = parseGlossaryEntries("", "en", "ko");
    expect(enEntries.find((e) => e.source === "baptism")?.target).toBe("세례");
    expect(enEntries.find((e) => e.source === "small group")?.target).toBe(
      "구역",
    );
    expect(enEntries.find((e) => e.source === "offering")?.target).toBe("헌금");
    expect(enEntries.find((e) => e.source === "green pastures")?.target).toBe(
      "푸른 풀밭",
    );
    expect(enEntries.find((e) => e.source === "Advent")?.target).toBe("대림절");
    expect(enEntries.find((e) => e.source === "Pentecost")?.target).toBe(
      "오순절",
    );

    // Bidirectional Korean spacing tolerance: "김 목사님" matches and consumes "김목사님" without emitting "목사님".
    const spacedCompoundMsg = buildSermonTranslationMessages({
      text: "김 목사님과 안수 집사님께서 죄 사함과 중보 기도를 나누셨습니다.",
      srcLang: "ko",
      tgtLang: "en",
      glossary: "김목사님 = Pastor Kim",
    });
    expect(spacedCompoundMsg[1].content).toContain("김목사님 = Pastor Kim");
    expect(spacedCompoundMsg[1].content).not.toContain("\n목사님 = Pastor");
    expect(spacedCompoundMsg[1].content).toContain(
      "안수집사님 = Ordained Deacon",
    );
    expect(spacedCompoundMsg[1].content).not.toContain("\n집사님 = Deacon");
    expect(spacedCompoundMsg[1].content).toContain(
      "죄사함 = forgiveness of sins",
    );
    expect(spacedCompoundMsg[1].content).toContain(
      "중보기도 = intercessory prayer",
    );

    // Multi-word Korean terms split with extra STT spaces still consume shorter subterms.
    const multiWordSplitMsg = buildSermonTranslationMessages({
      text: "성령 충 만으로 살아갑시다.",
      srcLang: "ko",
      tgtLang: "en",
    });
    expect(multiWordSplitMsg[1].content).toContain(
      "성령 충만 = filled with the Holy Spirit",
    );
    expect(multiWordSplitMsg[1].content).not.toContain("\n성령 = Holy Spirit");

    // Spoken Bible book aliases stay outside the strict 66-book display table.
    const koAliasMsg = buildSermonTranslationMessages({
      text: "계시록 21장과 아가서 2장, 요한 1서 4장을 보겠습니다.",
      srcLang: "ko",
      tgtLang: "en",
    });
    expect(koAliasMsg[1].content).toContain("계시록 = Revelation");
    expect(koAliasMsg[1].content).toContain("아가서 = Song of Songs");
    expect(koAliasMsg[1].content).toContain("요한 1서 = 1 John");

    const enAliasMsg = buildSermonTranslationMessages({
      text: "Let us read Psalm 23, Song of Solomon 2, First Corinthians 13, and 2nd Peter 1.",
      srcLang: "en",
      tgtLang: "ko",
    });
    expect(enAliasMsg[1].content).toContain("Psalm = 시편");
    expect(enAliasMsg[1].content).toContain("Song of Solomon = 아가");
    expect(enAliasMsg[1].content).toContain("First Corinthians = 고린도전서");
    expect(enAliasMsg[1].content).toContain("2nd Peter = 베드로후서");

    // Ambiguous English book guard skips everyday prose and keeps references/capitalized mid-sentence mentions.
    const enProse = buildSermonTranslationMessages({
      text: "Mark my words, he did a good job, and God acts to leave a mark.",
      srcLang: "en",
      tgtLang: "ko",
    });
    expect(enProse[1].content).not.toContain("Mark = 마가복음");
    expect(enProse[1].content).not.toContain("Job = 욥기");
    expect(enProse[1].content).not.toContain("Acts = 사도행전");

    const enRefs = buildSermonTranslationMessages({
      text: "Acts 1:8, the Gospel of Mark, and We read Proverbs today.",
      srcLang: "en",
      tgtLang: "ko",
    });
    expect(enRefs[1].content).toContain("Acts = 사도행전");
    expect(enRefs[1].content).toContain("Mark = 마가복음");
    expect(enRefs[1].content).toContain("Proverbs = 잠언");

    // Consuming a custom "Job 1:1" override prevents leftover lowercase "good job" from re-matching Job.
    const enJobOverride = buildSermonTranslationMessages({
      text: "He did a good job reading Job 1:1.",
      srcLang: "en",
      tgtLang: "ko",
      glossary: "Job 1:1 = 욥기 1장 1절",
    });
    expect(enJobOverride[1].content).toContain("Job 1:1 = 욥기 1장 1절");
    expect(enJobOverride[1].content).not.toContain("Job = 욥기");

    // Weekly > Church > Built-in precedence, # comments ignored, and .txt export round-trip.
    const exported = formatGlossaryFile("은혜 = favor\n김목사님 = Pastor Kim");
    expect(exported.startsWith("# ")).toBe(true);
    expect(parseCustomGlossary(exported)).toEqual([
      { source: "은혜", target: "favor" },
      { source: "김목사님", target: "Pastor Kim" },
    ]);
    const display = listGlossaryDisplayEntries(
      "은혜 = favor\n김목사님 = Pastor Kim",
      "ko",
      "en",
      "은혜 = unmerited favor\n정목사님 = Pastor Jung",
    );
    expect(display[0]).toEqual({
      source: "은혜",
      target: "unmerited favor",
      isCustom: true,
      category: "weekly",
    });
    expect(display[1]).toEqual({
      source: "정목사님",
      target: "Pastor Jung",
      isCustom: true,
      category: "weekly",
    });
    expect(display[2]).toEqual({
      source: "김목사님",
      target: "Pastor Kim",
      isCustom: true,
      category: "church",
    });

    // sermonNotes omitted when blank, included with guard when filled, and books extracted into STT prompt.
    const withoutNotes = buildSermonTranslationMessages({
      text: "은혜를 나눕니다.",
      srcLang: "ko",
      tgtLang: "en",
      notes: "   ",
    });
    expect(withoutNotes[0].content).not.toContain("Background sermon notes");

    const withNotes = buildSermonTranslationMessages({
      text: "은혜를 나눕니다.",
      srcLang: "ko",
      tgtLang: "en",
      notes: "1. 애굽 탈출  2. 스바냐 3장 소망",
      weeklyGlossary: "은혜 = unmerited favor",
      glossary: "은혜 = favor",
    });
    expect(withNotes[0].content).toContain(
      "Background sermon notes (context only — never copy or add unstated points or verses): 1. 애굽 탈출 2. 스바냐 3장 소망",
    );
    expect(withNotes[1].content).toContain("은혜 = unmerited favor");
    expect(withNotes[1].content).not.toContain("은혜 = favor\n");

    const notesSttPrompt = buildSermonSttPrompt(
      "en",
      "김목사님 = Pastor Kim",
      "",
      "Sunday message",
      "Key reading: 스바냐 3장",
      "정목사님 = Pastor Jung",
    );
    expect(notesSttPrompt).not.toMatch(/[가-힣]/);
    expect(notesSttPrompt).toContain("Pastor Jung, Pastor Kim");
    expect(notesSttPrompt).toContain("Zephaniah");
  });

  test("validates and caps imported glossary files at whole-line boundaries", () => {
    expect(parseImportedGlossaryText("# comment only\n   \n")).toEqual({
      ok: false,
    });
    expect(parseImportedGlossaryText("= invalid\nempty =")).toEqual({
      ok: false,
    });
    const shortRes = parseImportedGlossaryText(
      "# Header\r\n은혜 = grace\r\n김목사님 = Pastor Kim\r\n",
    );
    expect(shortRes).toEqual({
      ok: true,
      text: "# Header\n은혜 = grace\n김목사님 = Pastor Kim",
      truncated: false,
    });
    const manyLines = [
      "# comment stripped when overflowing",
      ...Array.from(
        { length: 150 },
        (_, i) => `교회용어${String(i).padStart(3, "0")} = Church Term ${i}`,
      ),
    ].join("\n");
    const capped = parseImportedGlossaryText(manyLines);
    expect(capped.ok).toBe(true);
    if (!capped.ok) return;
    expect(capped.truncated).toBe(true);
    expect(capped.text.length).toBeLessThanOrEqual(2_000);
    expect(capped.text).not.toContain("# comment");
    const lastLine = capped.text.split("\n").at(-1) ?? "";
    expect(lastLine).toMatch(/^교회용어\d{3} = Church Term \d+$/);
  });

  test("applies conservative biblical/topic/notes-gated STT corrections without rewriting retail, financial, textbook, or name speech", () => {
    expect(
      applyConservativeSttCorrections(
        "성령임과 예수임, 여호아께 할레루야 하늘로야 외칩시다.",
        "ko",
      ),
    ).toBe("성령님과 예수님, 여호와께 할렐루야 할렐루야 외칩시다.");
    expect(
      applyConservativeSttCorrections(
        "빌리보서와 골로세서, 에베소스, 출에굽기를 묵상합니다.",
        "ko",
      ),
    ).toBe("빌립보서와 골로새서, 에베소서, 출애굽기를 묵상합니다.");
    expect(
      applyConservativeSttCorrections(
        "대살로니가전서 5장과 예레미야에가 3장을 읽겠습니다.",
        "ko",
      ),
    ).toBe("데살로니가전서 5장과 예레미야애가 3장을 읽겠습니다.");
    expect(
      applyConservativeSttCorrections(
        "예수님의 보열로 죄사함을 받았습니다.",
        "ko",
      ),
    ).toBe("예수님의 보혈로 죄사함을 받았습니다.");
    expect(
      applyConservativeSttCorrections(
        "이제 진심으로 회계하고 주님께 돌아가야 합니다.",
        "ko",
      ),
    ).toBe("이제 진심으로 회개하고 주님께 돌아가야 합니다.");
    expect(
      applyConservativeSttCorrections(
        "구역별로 모여 교재를 나누겠습니다.",
        "ko",
      ),
    ).toBe("구역별로 모여 교제를 나누겠습니다.");
    expect(
      applyConservativeSttCorrections(
        "주일 예배에서 십일조와 현금을 드렸습니다.",
        "ko",
      ),
    ).toBe("주일 예배에서 십일조와 헌금을 드렸습니다.");
    expect(
      applyConservativeSttCorrections(
        "여호아는 우리의 목자이시며 진정한 구언과 은애를 베푸십니다.",
        "ko",
      ),
    ).toBe("여호와는 우리의 목자이시며 진정한 구원과 은혜를 베푸십니다.");
    expect(
      applyConservativeSttCorrections(
        "스바니아 3장 17절 말씀입니다.",
        "ko",
        "",
        "스바냐 3장",
      ),
    ).toBe("스바냐 3장 17절 말씀입니다.");
    expect(
      applyConservativeSttCorrections(
        "갯세마네 동산에서 기도하셨습니다.",
        "ko",
        "",
        "",
        "이번 주 핵심 본문: 겟세마네 기도",
      ),
    ).toBe("겟세마네 동산에서 기도하셨습니다.");
    expect(
      applyConservativeSttCorrections(
        "Zacheus climbed a tree and we read Deutronomy.",
        "en",
        "",
        "",
        "Notes: Zacchaeus and Deuteronomy",
      ),
    ).toBe("Zacchaeus climbed a tree and we read Deuteronomy.");

    // Negative guards: retail cash, financial accounting, textbooks, given name 은애, and ungated variants stay untouched.
    expect(
      applyConservativeSttCorrections(
        "예배 후 현금으로 점심을 결제했습니다.",
        "ko",
      ),
    ).toBe("예배 후 현금으로 점심을 결제했습니다.");
    expect(
      applyConservativeSttCorrections(
        "회계 감사 보고서와 기업 재무 장부를 검토했습니다.",
        "ko",
      ),
    ).toBe("회계 감사 보고서와 기업 재무 장부를 검토했습니다.");
    expect(
      applyConservativeSttCorrections("학교 수업 교재를 준비했습니다.", "ko"),
    ).toBe("학교 수업 교재를 준비했습니다.");
    expect(
      applyConservativeSttCorrections(
        "김은애 집사님께 감사드립니다.",
        "ko",
        "",
        "",
        "하나님의 은혜",
      ),
    ).toBe("김은애 집사님께 감사드립니다.");
    expect(
      applyConservativeSttCorrections("스바니아 여행을 다녀왔습니다.", "ko"),
    ).toBe("스바니아 여행을 다녀왔습니다.");
    expect(
      applyConservativeSttCorrections("갯세마네라는 단어입니다.", "ko"),
    ).toBe("갯세마네라는 단어입니다.");
  });

  test("excludes Hangul topic prose from English STT prompts while keeping matched Bible books", () => {
    const prompt = buildSermonSttPrompt(
      "en",
      "김목사님 = Pastor Kim\n새생명침례교회 = New Life Baptist Church",
      "Let us open our Bibles to Romans 8:28.",
      "에베소서 2장 — 구원은 은혜 (스바냐 3장)",
    );
    expect(prompt).not.toMatch(/[가-힣]/);
    expect(prompt).toContain("Pastor Kim, New Life Baptist Church");
    expect(prompt).toContain("Ephesians");
    expect(prompt).toContain("Zephaniah");
  });
});

describe("VadChunker sermon timing", () => {
  test("rejects short mic thumps via speech-ratio gate", () => {
    const chunker = new VadChunker({ enableInterim: false });
    const events = [];
    for (let i = 0; i < 2; i++)
      events.push(...chunker.push(makeFrame(0.2), 0.2, 0.9));
    for (let i = 0; i < 35; i++)
      events.push(...chunker.push(makeFrame(0.001), 0.001, 0.05));
    expect(events.filter((e) => e.type === "utterance")).toHaveLength(0);
  });

  test("tolerates 550 ms rhetorical pause and splits on 700 ms silence", () => {
    const chunker = new VadChunker({ enableInterim: false });
    const utterances = [];
    for (let i = 0; i < 10; i++) {
      utterances.push(...chunker.push(makeFrame(0.2), 0.2, 0.9));
    }
    for (let i = 0; i < 17; i++) {
      utterances.push(...chunker.push(makeFrame(0.001), 0.001, 0.05));
    }
    expect(utterances).toHaveLength(0);
    for (let i = 0; i < 10; i++) {
      utterances.push(...chunker.push(makeFrame(0.2), 0.2, 0.9));
    }
    for (let i = 0; i < 22; i++) {
      utterances.push(...chunker.push(makeFrame(0.001), 0.001, 0.05));
    }
    expect(utterances.filter((e) => e.type === "utterance")).toHaveLength(1);
  });

  test("splits on breath pause after 8 s, hard-splits at 16 s with overlap, trims tail, and flushes", () => {
    const chunker = new VadChunker({ enableInterim: false });
    const softEvents = [];
    for (let i = 0; i < 252; i++) {
      softEvents.push(...chunker.push(makeFrame(0.2), 0.2, 0.9));
    }
    for (let i = 0; i < 10; i++) {
      softEvents.push(...chunker.push(makeFrame(0.001), 0.001, 0.05));
    }
    expect(softEvents).toHaveLength(0);
    softEvents.push(...chunker.push(makeFrame(0.001), 0.001, 0.05));
    const softUtterances = softEvents.filter((e) => e.type === "utterance");
    expect(softUtterances).toHaveLength(1);
    expect(softUtterances[0].audio.length).toBe((252 + 5) * FRAME_SAMPLES);

    const hardChunker = new VadChunker({ enableInterim: false });
    const hardEvents = [];
    for (let i = 0; i < 500; i++) {
      const rms = i === 470 ? 0.02 : 0.2;
      hardEvents.push(...hardChunker.push(makeFrame(rms), rms, 0.9));
    }
    const emitted = hardEvents.filter((e) => e.type === "utterance");
    expect(emitted).toHaveLength(1);
    expect(emitted[0].audio.length).toBe(471 * FRAME_SAMPLES);

    const flushed = hardChunker.flush().filter((e) => e.type === "utterance");
    expect(flushed).toHaveLength(1);
    expect(hardChunker.flush()).toHaveLength(0);
  });

  test("emits interim previews only when enabled", () => {
    const disabled = new VadChunker({ enableInterim: false });
    const enabled = new VadChunker({ enableInterim: true });
    let offCount = 0;
    let onCount = 0;
    for (let i = 0; i < 70; i++) {
      offCount += disabled
        .push(makeFrame(0.2), 0.2, 0.9)
        .filter((e) => e.type === "interim").length;
      onCount += enabled
        .push(makeFrame(0.2), 0.2, 0.9)
        .filter((e) => e.type === "interim").length;
    }
    expect(offCount).toBe(0);
    expect(onCount).toBe(1);
  });
});

describe("native voice ranking", () => {
  test("filters novelty/Eloquence voices, matches exact language prefixes, and prefers local male voices above female voices", () => {
    const fakeVoices = [
      { name: "Zarvox", lang: "en-US", localService: true },
      { name: "Eddy (English (US))", lang: "en-US", localService: true },
      { name: "Aman", lang: "en-IN", localService: true },
      { name: "Daniel", lang: "en-GB", localService: true },
      {
        name: "Samantha (Enhanced)",
        lang: "en-US",
        localService: true,
        default: true,
      },
      { name: "Aaron", lang: "en-US", localService: true },
      { name: "Evan (Enhanced)", lang: "en-US", localService: true },
      {
        name: "English United States",
        voiceURI: "en-us-x-iom-local",
        lang: "en-US",
        localService: true,
      },
      { name: "Google UK English Female", lang: "en-GB", localService: false },
      { name: "Google UK English Male", lang: "en-GB", localService: false },
      { name: "Google US English", lang: "en-US", localService: false },
      {
        name: "Eddy (Korean (South Korea))",
        lang: "ko-KR",
        localService: true,
      },
      { name: "Konkani", lang: "kok-IN", localService: true },
      { name: "Yuna", lang: "ko-KR", localService: true, default: true },
      { name: "Minsu", lang: "ko-KR", localService: true },
    ];
    const rankedEn = rankNativeVoices(fakeVoices, "en");
    expect(rankedEn.map((v) => v.name)).toEqual([
      "Evan (Enhanced)",
      "Aaron",
      "English United States",
      "Daniel",
      "Aman",
      "Samantha (Enhanced)",
      "Google UK English Male",
      "Google US English",
      "Google UK English Female",
    ]);
    const rankedKo = rankNativeVoices(fakeVoices, "ko");
    expect(rankedKo.map((v) => v.name)).toEqual(["Minsu", "Yuna"]);
  });
});

const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
});

function makeSettings(overrides: Partial<HostAiSettings> = {}): HostAiSettings {
  return {
    mode: "browser",
    rawAudio: false,
    sermonTopic: "",
    sermonNotes: "",
    weeklyGlossary: "",
    glossary: "",
    localSttUrl: "http://localhost:8081/v1",
    localSttModel: "whisper-large-v3",
    localLlmPreset: "qwen3-4b",
    localTranslateUrl: "http://localhost:8080/v1",
    localTranslateModel: "",
    ...overrides,
  };
}

describe("HostSpeechPipeline concurrent 3-stage flow", () => {
  test("buffers incomplete Korean SOV clauses, updates interim, stitches completion, and flushes on timeout", async () => {
    let callIdx = 0;
    const transcripts = [
      "오늘 우리가 하나님 앞에 나아갈 때에",
      "겸손한 마음으로 기도해야 합니다.",
      "사랑하는 성도 여러분,",
    ];
    const sttSpy = spyOn(sttClient, "transcribe").mockImplementation(() =>
      Promise.resolve({ text: transcripts[callIdx++] ?? "" }),
    );
    const interimSpy = spyOn(sttClient, "transcribeInterim").mockResolvedValue({
      text: "겸손한",
    });
    const translatedInputs: string[] = [];
    const translateSpy = spyOn(translateClient, "translate").mockImplementation(
      (text) => {
        translatedInputs.push(text);
        return Promise.resolve({ text: `EN:${text}` });
      },
    );
    const buffered: string[] = [];
    const published: string[] = [];
    const interimTexts: string[] = [];

    try {
      const pipeline = new HostSpeechPipeline(
        {
          getSettings: () => makeSettings(),
          onClauseBuffered: ({ sourceText }) => buffered.push(sourceText),
          onPublish: (seg) => published.push(seg.sourceText),
          onLocalFailure: (ev) => {
            throw new Error(ev.detail);
          },
          onError: (msg) => {
            throw new Error(msg);
          },
        },
        { clauseFlushTimeoutMs: 40, maxBufferedChunks: 2 },
      );

      pipeline.enqueueAudio(makeFrame(0.1), "ko-en", () => true);
      await new Promise((r) => setTimeout(r, 15));
      expect(buffered).toEqual(["오늘 우리가 하나님 앞에 나아갈 때에"]);
      expect(published).toHaveLength(0);

      await new Promise<void>((resolve) => {
        pipeline.enqueueInterim(
          makeFrame(0.1),
          "ko-en",
          () => true,
          (text) => {
            interimTexts.push(text);
            resolve();
          },
        );
      });
      expect(interimTexts).toEqual([
        "오늘 우리가 하나님 앞에 나아갈 때에 겸손한",
      ]);

      pipeline.enqueueAudio(makeFrame(0.1), "ko-en", () => true);
      await new Promise((r) => setTimeout(r, 20));
      expect(published).toEqual([
        "오늘 우리가 하나님 앞에 나아갈 때에 겸손한 마음으로 기도해야 합니다.",
      ]);

      // Incomplete final clause flushes automatically after safety timeout.
      pipeline.enqueueAudio(makeFrame(0.1), "ko-en", () => true);
      await new Promise((r) => setTimeout(r, 80));
      expect(published).toEqual([
        "오늘 우리가 하나님 앞에 나아갈 때에 겸손한 마음으로 기도해야 합니다.",
        "사랑하는 성도 여러분,",
      ]);
      expect(translatedInputs).toHaveLength(2);
    } finally {
      sttSpy.mockRestore();
      interimSpy.mockRestore();
      translateSpy.mockRestore();
    }
  });

  test("enqueueFlush stitches trailing flushed audio onto a buffered Korean clause before translating and fires onIdle only when empty", async () => {
    let callIdx = 0;
    const transcripts = [
      "오늘 우리가 하나님 앞에 나아갈 때에",
      "겸손한 마음으로 기도해야 합니다.",
      "사랑하는 성도 여러분,",
    ];
    const sttSpy = spyOn(sttClient, "transcribe").mockImplementation(() =>
      Promise.resolve({ text: transcripts[callIdx++] ?? "" }),
    );
    const translateSpy = spyOn(translateClient, "translate").mockImplementation(
      (text) => Promise.resolve({ text: `EN:${text}` }),
    );
    const published: string[] = [];
    let idleCount = 0;

    try {
      const pipeline = new HostSpeechPipeline(
        {
          getSettings: () => makeSettings(),
          onPublish: (seg) => published.push(seg.sourceText),
          onLocalFailure: (ev) => {
            throw new Error(ev.detail);
          },
          onError: (msg) => {
            throw new Error(msg);
          },
        },
        { clauseFlushTimeoutMs: 5_000, maxBufferedChunks: 2 },
      );

      // Buffered clause followed by Stop Mic with trailing flushed audio stitches into one publish.
      pipeline.enqueueAudio(makeFrame(0.1), "ko-en", () => true);
      await new Promise((r) => setTimeout(r, 15));
      pipeline.enqueueAudio(makeFrame(0.1), "ko-en", () => true, true);
      pipeline.enqueueFlush(() => {
        idleCount += 1;
      });
      await new Promise((r) => setTimeout(r, 25));
      expect(published).toEqual([
        "오늘 우리가 하나님 앞에 나아갈 때에 겸손한 마음으로 기도해야 합니다.",
      ]);
      expect(idleCount).toBe(0);

      // Standalone enqueueFlush publishes a buffered clause without calling onIdle.
      pipeline.enqueueAudio(makeFrame(0.1), "ko-en", () => true);
      pipeline.enqueueFlush(() => {
        idleCount += 1;
      });
      await new Promise((r) => setTimeout(r, 25));
      expect(published).toEqual([
        "오늘 우리가 하나님 앞에 나아갈 때에 겸손한 마음으로 기도해야 합니다.",
        "사랑하는 성도 여러분,",
      ]);
      expect(idleCount).toBe(0);

      // When nothing is pending or flushed, enqueueFlush signals onIdle to clear stale interim.
      pipeline.enqueueFlush(() => {
        idleCount += 1;
      });
      await new Promise((r) => setTimeout(r, 15));
      expect(idleCount).toBe(1);
    } finally {
      sttSpy.mockRestore();
      translateSpy.mockRestore();
    }
  });

  test("resets local LLM preset to default on load and omits it on save", () => {
    const prevStorage = (globalThis as { localStorage?: Storage }).localStorage;
    const store = new Map<string, string>();
    (globalThis as { localStorage?: Storage }).localStorage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => {
        store.set(k, v);
      },
      removeItem: (k: string) => {
        store.delete(k);
      },
      clear: () => store.clear(),
      key: () => null,
      length: 0,
    };
    try {
      expect(loadHostAiSettings().localLlmPreset).toBe("gemma4-26b-a4b");
      store.set(
        "gnt-host-ai-settings-v3",
        JSON.stringify({
          mode: "local",
          localLlmPreset: "translategemma-4b",
          sermonTopic: "Romans 10",
          glossary: "은혜교회 = Grace Church",
        }),
      );
      const loaded = loadHostAiSettings();
      expect(loaded.mode).toBe("local");
      expect(loaded.sermonTopic).toBe("Romans 10");
      expect(loaded.sermonNotes).toBe("");
      expect(loaded.weeklyGlossary).toBe("");
      expect(loaded.glossary).toBe("은혜교회 = Grace Church");
      expect(loaded.localLlmPreset).toBe("gemma4-26b-a4b");

      saveHostAiSettings({
        ...loaded,
        localLlmPreset: "qwen3-4b",
      });
      const saved = JSON.parse(store.get("gnt-host-ai-settings-v3")!) as Record<
        string,
        unknown
      >;
      expect(saved.mode).toBe("local");
      expect("localLlmPreset" in saved).toBe(false);
      const reloaded = loadHostAiSettings();
      expect(reloaded.localLlmPreset).toBe("gemma4-26b-a4b");
    } finally {
      (globalThis as { localStorage?: Storage }).localStorage = prevStorage;
    }
  });

  test("detects llama-server model via /models, disables thinking, and strips <think> tags", async () => {
    let seenBody: Record<string, unknown> | null = null;
    globalThis.fetch = ((input: string | Request, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.url;
      if (url.endsWith("/models")) {
        return Promise.resolve(
          Response.json({ data: [{ id: "qwen3-8b-q4_k_m.gguf" }] }),
        );
      }
      seenBody = JSON.parse(
        typeof init?.body === "string" ? init.body : "{}",
      ) as Record<string, unknown>;
      return Promise.resolve(
        Response.json({
          choices: [
            {
              message: {
                content:
                  "<think>translate carefully</think>\nFor God so loved the world.",
              },
            },
          ],
        }),
      );
    }) as unknown as typeof fetch;

    const probe = await testLocalEndpoint("http://localhost:8080/v1");
    expect(probe).toEqual({
      ok: true,
      status: "ready",
      message: "Connected (qwen3-8b-q4_k_m.gguf)",
      detectedModel: "qwen3-8b-q4_k_m.gguf",
    });

    const published: string[] = [];
    const pipeline = new HostSpeechPipeline({
      getSettings: () => makeSettings({ mode: "local" }),
      onPublish: (seg) => published.push(seg.translatedText),
      onLocalFailure: (ev) => {
        throw new Error(`Unexpected local failure: ${ev.detail}`);
      },
      onError: (msg) => {
        throw new Error(msg);
      },
    });
    await pipeline.sendManualText("하나님이 세상을 사랑하사", "ko-en");
    expect(published).toEqual(["For God so loved the world."]);
    expect(seenBody).not.toBeNull();
    expect("model" in seenBody!).toBe(false);
    expect(seenBody!.chat_template_kwargs).toEqual({ enable_thinking: false });
  });

  test("falls back to /health for whisper-server (including 503 loading) and uses standard sermon chat messages", async () => {
    let healthStatus = 200;
    let seenBody: Record<string, unknown> | null = null;
    globalThis.fetch = ((input: string | Request, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.url;
      if (url.endsWith("/v1/models")) {
        return Promise.resolve(new Response("Not Found", { status: 404 }));
      }
      if (url.endsWith("/health")) {
        return Promise.resolve(
          healthStatus === 503
            ? Response.json({ status: "loading model" }, { status: 503 })
            : Response.json({ status: "ok" }),
        );
      }
      seenBody = JSON.parse(
        typeof init?.body === "string" ? init.body : "{}",
      ) as Record<string, unknown>;
      return Promise.resolve(
        Response.json({
          choices: [{ message: { content: "Grace and peace." } }],
        }),
      );
    }) as unknown as typeof fetch;

    expect(
      await testLocalEndpoint("http://localhost:8081/v1", {
        allowHealthFallback: true,
      }),
    ).toEqual({
      ok: true,
      status: "ready",
      message: "Connected (whisper-server)",
    });

    healthStatus = 503;
    expect(
      await testLocalEndpoint("http://localhost:8081/v1", {
        allowHealthFallback: true,
      }),
    ).toEqual({
      ok: false,
      status: "loading",
      loadingPhase: "loading",
      message: "Loading model…",
    });

    const pipeline = new HostSpeechPipeline({
      getSettings: () => makeSettings({ mode: "local" }),
      onPublish: () => undefined,
      onLocalFailure: (ev) => {
        throw new Error(`Unexpected local failure: ${ev.detail}`);
      },
      onError: (msg) => {
        throw new Error(msg);
      },
    });
    await pipeline.sendManualText("은혜와 평강", "ko-en");
    const msgs = seenBody!.messages as Array<{ role: string; content: string }>;
    expect(msgs[0].role).toBe("system");
    expect(msgs[1].content).toContain("은혜 = grace");
    expect(msgs[1].content).toContain("Translate to English:\n은혜와 평강");
  });

  test("uses TranslateGemma single-user prompt and retries with structured content on strict Jinja servers for custom model overrides", async () => {
    const seenBodies: Array<Record<string, unknown>> = [];
    let strictAttempt = 0;
    globalThis.fetch = ((input: string | Request, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.url;
      const body = JSON.parse(
        typeof init?.body === "string" ? init.body : "{}",
      ) as Record<string, unknown>;
      seenBodies.push(body);
      if (url.startsWith("http://localhost:8092/v1")) {
        strictAttempt += 1;
        if (strictAttempt === 1) {
          return Promise.resolve(
            Response.json(
              {
                error: {
                  message:
                    "User role must provide content as an iterable of dicts with source_lang_code",
                },
              },
              { status: 400 },
            ),
          );
        }
        return Promise.resolve(
          Response.json({
            choices: [{ message: { content: "Grace." } }],
          }),
        );
      }
      return Promise.resolve(
        Response.json({
          choices: [{ message: { content: "Grace and peace." } }],
        }),
      );
    }) as unknown as typeof fetch;

    const published: Array<{ text: string; label: string }> = [];
    const pipeline = new HostSpeechPipeline({
      getSettings: () =>
        makeSettings({
          mode: "local",
          localLlmPreset: "qwen3-4b",
          localTranslateModel: "translategemma-4b",
          localTranslateUrl: "http://localhost:8091/v1",
          sermonTopic: "에베소서 2장",
          glossary: "은혜 = grace",
        }),
      onPublish: (seg) =>
        published.push({ text: seg.translatedText, label: seg.backendLabel }),
      onLocalFailure: (ev) => {
        throw new Error(`Unexpected local failure: ${ev.detail}`);
      },
      onError: (msg) => {
        throw new Error(msg);
      },
    });
    await pipeline.sendManualText("은혜와 평강", "ko-en");
    expect(published).toEqual([
      { text: "Grace and peace.", label: "translategemma-4b" },
    ]);
    expect("chat_template_kwargs" in seenBodies[0]).toBe(false);
    const msgs = seenBodies[0].messages as Array<{
      role: string;
      content: string;
    }>;
    expect(msgs).toHaveLength(1);
    expect(msgs[0].role).toBe("user");
    expect(msgs[0].content).toContain("Korean (ko) to English (en)");
    expect(msgs[0].content).toContain("\n\n\n은혜와 평강");

    // Distinct port exercises automatic strict-Jinja fallback and URL caching.
    const strictPipeline = new HostSpeechPipeline({
      getSettings: () =>
        makeSettings({
          mode: "local",
          localLlmPreset: "qwen3-4b",
          localTranslateModel: "translategemma-4b",
          localTranslateUrl: "http://localhost:8092/v1",
        }),
      onPublish: (seg) =>
        published.push({ text: seg.translatedText, label: seg.backendLabel }),
      onLocalFailure: (ev) => {
        throw new Error(`Unexpected local failure: ${ev.detail}`);
      },
      onError: (msg) => {
        throw new Error(msg);
      },
    });
    await strictPipeline.sendManualText("은혜", "ko-en");
    await strictPipeline.sendManualText("평강", "ko-en");
    // 1 initial plain attempt + 1 retried strict + 1 direct cached strict = 3 requests on :8092.
    expect(seenBodies).toHaveLength(4);
    expect(seenBodies[2].messages).toEqual([
      {
        role: "user",
        content: [
          {
            type: "text",
            source_lang_code: "ko",
            target_lang_code: "en",
            text: "은혜",
          },
        ],
      },
    ]);
    expect(seenBodies[3].messages).toEqual([
      {
        role: "user",
        content: [
          {
            type: "text",
            source_lang_code: "ko",
            target_lang_code: "en",
            text: "평강",
          },
        ],
      },
    ]);

    // resetLocalState() resets strict-Jinja caching so switching back to a pass-through server works.
    strictPipeline.resetLocalState();
    await strictPipeline.sendManualText("사랑", "ko-en");
    const retriedMsgs = seenBodies[4].messages as Array<{
      role: string;
      content: unknown;
    }>;
    expect(typeof retriedMsgs[0].content).toBe("string");
  });

  test("runs enqueueAudio end-to-end, resets seeded context on direction change, trims overlap, and emits cancel on error", async () => {
    let sttCall = 0;
    const sttSpy = spyOn(sttClient, "transcribe").mockImplementation(() => {
      sttCall += 1;
      return Promise.resolve({
        text: sttCall === 1 ? "은혜와 평강" : "평강 주님의 사랑",
      });
    });
    let translateCall = 0;
    const seenTranslateInputs: Array<{ text: string; ctxLen: number }> = [];
    const translateSpy = spyOn(translateClient, "translate").mockImplementation(
      (text, _src, _tgt, opts) => {
        translateCall += 1;
        seenTranslateInputs.push({ text, ctxLen: opts?.context?.length ?? 0 });
        if (translateCall === 1) return Promise.resolve({ text: "" });
        return Promise.reject(new Error("model busy"));
      },
    );

    let resolvePublished!: () => void;
    const publishedDone = new Promise<void>((r) => {
      resolvePublished = r;
    });
    let resolveErr!: () => void;
    const errDone = new Promise<void>((r) => {
      resolveErr = r;
    });
    let cancelled = 0;
    const errors: string[] = [];

    try {
      const pipeline = new HostSpeechPipeline({
        getSettings: () => makeSettings(),
        onTranslatingCancel: () => {
          cancelled += 1;
        },
        onPublish: () => resolvePublished(),
        onLocalFailure: (ev) => {
          throw new Error(ev.detail);
        },
        onError: (msg) => {
          errors.push(msg);
          resolveErr();
        },
      });
      // Seed opposite direction so the next ko-en turn clears stale en-ko context.
      pipeline.seedContext([
        {
          sourceText: "Grace",
          translatedText: "은혜",
          srcLang: "en",
          tgtLang: "ko",
        },
      ]);

      pipeline.enqueueAudio(makeFrame(0.1), "ko-en", () => true);
      await publishedDone;
      expect(seenTranslateInputs[0]).toEqual({
        text: "은혜와 평강",
        ctxLen: 0,
      });

      // Second audio chunk trims overlapping boundary token ("평강") and fires onTranslatingCancel on error.
      pipeline.enqueueAudio(makeFrame(0.1), "ko-en", () => true);
      await errDone;
      expect(seenTranslateInputs[1].text).toBe("주님의 사랑");
      expect(cancelled).toBe(1);
      expect(errors).toEqual(["model busy"]);
    } finally {
      sttSpy.mockRestore();
      translateSpy.mockRestore();
    }
  });

  test("classifies local server failures without auto-falling back to Browser WebGPU", async () => {
    const sttSpy = spyOn(sttClient, "transcribe").mockResolvedValue({
      text: "Browser STT should not run",
    });
    const translateSpy = spyOn(translateClient, "translate").mockResolvedValue({
      text: "Browser translation should not run",
    });
    const failures: LocalFailureEvent[] = [];
    const published: string[] = [];
    let cancelled = 0;

    let scenario:
      "downloading" | "unreachable" | "timeout" | "http404" | "empty" =
      "downloading";
    globalThis.fetch = (() => {
      switch (scenario) {
        case "downloading":
          return Promise.resolve(
            Response.json(
              { error: { message: "Downloading models…" } },
              { status: 503 },
            ),
          );
        case "unreachable":
          return Promise.reject(new TypeError("Failed to fetch"));
        case "timeout": {
          const err = new Error("Timed out");
          err.name = "TimeoutError";
          return Promise.reject(err);
        }
        case "http404":
          return Promise.resolve(
            Response.json(
              { error: { message: "Model not found" } },
              { status: 404 },
            ),
          );
        case "empty":
          return Promise.resolve(
            Response.json({ choices: [{ message: { content: "" } }] }),
          );
      }
    }) as unknown as typeof fetch;

    try {
      expect(await testLocalEndpoint("http://localhost:8080/v1")).toEqual({
        ok: false,
        status: "loading",
        loadingPhase: "downloading",
        message: "Downloading models…",
      });

      const pipeline = new HostSpeechPipeline({
        getSettings: () => makeSettings({ mode: "local" }),
        onTranslatingCancel: () => {
          cancelled += 1;
        },
        onPublish: (seg) => published.push(seg.translatedText),
        onLocalFailure: (ev) => failures.push(ev),
        onError: (msg) => {
          throw new Error(`Unexpected generic error: ${msg}`);
        },
      });

      for (const next of [
        "downloading",
        "unreachable",
        "timeout",
        "http404",
        "empty",
      ] as const) {
        scenario = next;
        const sent = await pipeline.sendManualText("은혜", "ko-en");
        expect(sent).toBe(false);
      }

      expect(sttSpy).not.toHaveBeenCalled();
      expect(translateSpy).not.toHaveBeenCalled();
      expect(published).toHaveLength(0);
      expect(cancelled).toBe(5);
      expect(failures).toEqual([
        {
          stage: "translate",
          kind: "loading",
          loadingPhase: "downloading",
          httpStatus: 503,
          detail: "Downloading models…",
        },
        {
          stage: "translate",
          kind: "unreachable",
          detail: "Failed to fetch",
        },
        {
          stage: "translate",
          kind: "timeout",
          detail: "Request timed out.",
        },
        {
          stage: "translate",
          kind: "http",
          httpStatus: 404,
          detail: "Model not found",
        },
        {
          stage: "translate",
          kind: "empty",
          detail: "Empty translation response.",
        },
      ]);
    } finally {
      sttSpy.mockRestore();
      translateSpy.mockRestore();
    }
  });

  test("clearPendingWork cancels queued jobs and resolves dropped sendManualText cleanly", async () => {
    let releaseFirst!: () => void;
    const firstGate = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    const seen: string[] = [];
    const translateSpy = spyOn(translateClient, "translate").mockImplementation(
      async (text) => {
        seen.push(text);
        if (seen.length === 1) await firstGate;
        return { text: `EN:${text}` };
      },
    );
    const published: string[] = [];

    try {
      const pipeline = new HostSpeechPipeline({
        getSettings: () => makeSettings(),
        onPublish: (seg) => published.push(seg.translatedText),
        onLocalFailure: (ev) => {
          throw new Error(ev.detail);
        },
        onError: (msg) => {
          throw new Error(msg);
        },
      });

      const first = pipeline.sendManualText("첫째", "ko-en");
      const second = pipeline.sendManualText("둘째", "ko-en");
      pipeline.clearPendingWork();
      releaseFirst();

      expect(await second).toBe(false);
      expect(await first).toBe(true);
      expect(seen).toEqual(["첫째"]);
      expect(published).toEqual(["EN:첫째"]);
    } finally {
      translateSpy.mockRestore();
    }
  });

  test("drops in-flight manual text if session becomes inactive before publish", async () => {
    let active = true;
    const published: string[] = [];
    const translateSpy = spyOn(translateClient, "translate").mockImplementation(
      () => {
        active = false;
        return Promise.resolve({ text: "Stale manual line" });
      },
    );
    try {
      const pipeline = new HostSpeechPipeline({
        getSettings: () => makeSettings(),
        onPublish: (seg) => published.push(seg.translatedText),
        onLocalFailure: (ev) => {
          throw new Error(ev.detail);
        },
        onError: (msg) => {
          throw new Error(msg);
        },
      });
      const sent = await pipeline.sendManualText("은혜", "ko-en", () => active);
      expect(sent).toBe(false);
      expect(published).toHaveLength(0);
    } finally {
      translateSpy.mockRestore();
    }
  });

  test("discards stale local interim transcripts after final audio or clearPendingWork", async () => {
    const interimResolvers: Array<(res: Response) => void> = [];
    let sttCalls = 0;
    globalThis.fetch = ((input: string | Request) => {
      const url = typeof input === "string" ? input : input.url;
      if (url.endsWith("/audio/transcriptions")) {
        sttCalls += 1;
        if (sttCalls === 1 || sttCalls === 3) {
          return new Promise<Response>((resolve) => {
            interimResolvers.push(resolve);
          });
        }
        return Promise.resolve(Response.json({ text: "은혜로 살아갑니다." }));
      }
      if (url.endsWith("/chat/completions")) {
        return Promise.resolve(
          Response.json({
            choices: [{ message: { content: "We live by grace." } }],
          }),
        );
      }
      return Promise.resolve(Response.json({ data: [{ id: "gemma4" }] }));
    }) as unknown as typeof fetch;

    const interimTexts: string[] = [];
    let publishedDone!: () => void;
    const publishedPromise = new Promise<void>((resolve) => {
      publishedDone = resolve;
    });

    const pipeline = new HostSpeechPipeline({
      getSettings: () => makeSettings({ mode: "local" }),
      onPublish: () => publishedDone(),
      onLocalFailure: (ev) => {
        throw new Error(ev.detail);
      },
      onError: (msg) => {
        throw new Error(msg);
      },
    });

    // Interim starts, then final utterance arrives and publishes before interim resolves.
    pipeline.enqueueInterim(
      makeFrame(0.1),
      "ko-en",
      () => true,
      (text) => interimTexts.push(text),
    );
    pipeline.enqueueAudio(makeFrame(0.1), "ko-en", () => true);
    await publishedPromise;
    interimResolvers[0](Response.json({ text: "오래된 중간 자막" }));
    await new Promise((r) => setTimeout(r, 10));
    expect(interimTexts).toEqual([]);

    // clearPendingWork also invalidates any in-flight local interim.
    pipeline.enqueueInterim(
      makeFrame(0.1),
      "ko-en",
      () => true,
      (text) => interimTexts.push(text),
    );
    pipeline.clearPendingWork();
    interimResolvers[1](Response.json({ text: "취소된 중간 자막" }));
    await new Promise((r) => setTimeout(r, 10));
    expect(interimTexts).toEqual([]);
  });
});

describe("createProgressCallback", () => {
  test("tracks monotonic aggregate progress, transitions to initializing at 100%, and ignores per-file progress once totals arrive", () => {
    const events: Array<[number, string]> = [];
    const report = createProgressCallback((progress, status) => {
      events.push([progress, status]);
    });

    report({ status: "initiate", progress: 0 });
    report({ status: "progress_total", progress: 12.4 });
    report({ status: "progress", progress: 100 });
    report({ status: "progress_total", progress: 12.9 });
    report({ status: "progress_total", progress: 9.2 });
    report({ status: "progress", progress: 3 });
    report({ status: "progress_total", progress: Number.NaN });
    report({ status: "progress_total", progress: 29.8 });
    report({ status: "progress_total", progress: 100 });
    report({ status: "progress_total", progress: 100 });
    report({ status: "ready" });

    expect(events).toEqual([
      [12, "progress_total"],
      [29, "progress_total"],
      [100, "initializing"],
      [100, "ready"],
    ]);
  });

  test("emits loading status for cached models and falls back to monotonic per-file progress", () => {
    const events: Array<[number, string]> = [];
    const report = createProgressCallback(
      (progress, status) => {
        events.push([progress, status]);
      },
      { cached: true },
    );

    report({ status: "progress", progress: 15.6 });
    report({ status: "progress", progress: 10 });
    report({ status: "progress", progress: 42.1 });
    report({ status: "progress", progress: 100 });
    report({ status: "ready" });

    expect(events).toEqual([
      [15, "loading"],
      [42, "loading"],
      [100, "initializing"],
      [100, "ready"],
    ]);
  });
});

describe("WorkerRpcClient termination", () => {
  type TestReq = { id: number; type: "work" | "interim" };
  type TestRes =
    | { id: number; ok: true; data: { text: string } }
    | { id: number; ok: false; error: string };

  function makeFakeWorker() {
    let listener: ((event: MessageEvent<TestRes>) => void) | null = null;
    let messageErrorListener: (() => void) | null = null;
    const posted: TestReq[] = [];
    let terminated = 0;
    const worker = {
      addEventListener(
        type: string,
        fn: (event: MessageEvent<TestRes>) => void,
      ) {
        if (type === "message") listener = fn;
        if (type === "messageerror") {
          messageErrorListener = fn as unknown as () => void;
        }
      },
      postMessage(msg: TestReq) {
        posted.push(msg);
      },
      terminate() {
        terminated += 1;
      },
    } as unknown as Worker;
    return {
      worker,
      posted,
      get terminated() {
        return terminated;
      },
      reply(msg: TestRes) {
        listener?.({ data: msg } as MessageEvent<TestRes>);
      },
      triggerMessageError() {
        messageErrorListener?.();
      },
    };
  }

  test("terminateWhenIdle waits for in-flight high job, drops queued interim, and honors new calls", async () => {
    const workers: Array<ReturnType<typeof makeFakeWorker>> = [];
    const client = new WorkerRpcClient<TestReq, TestRes>(() => {
      const next = makeFakeWorker();
      workers.push(next);
      return next.worker;
    }, "Test");

    const first = client.call<{ text: string }>({ type: "work" }, "high");
    const interim = client.call<{ text: string }>({ type: "interim" }, "low");
    expect(workers).toHaveLength(1);
    const w1 = workers[0];

    client.terminateWhenIdle();
    // Interim preview is dropped immediately while active high job still runs.
    expect(await interim).toEqual({ text: "" });
    expect(w1.terminated).toBe(0);

    // A new call cancels pending termination; worker stays alive until re-requested.
    const second = client.call<{ text: string }>({ type: "work" }, "high");
    w1.reply({ id: w1.posted[0].id, ok: true, data: { text: "one" } });
    expect(await first).toEqual({ text: "one" });
    expect(w1.terminated).toBe(0);

    client.terminateWhenIdle();
    w1.reply({ id: w1.posted[1].id, ok: true, data: { text: "two" } });
    expect(await second).toEqual({ text: "two" });
    expect(w1.terminated).toBe(1);

    // Subsequent call spawns a fresh worker cleanly.
    const third = client.call<{ text: string }>({ type: "work" }, "high");
    expect(workers).toHaveLength(2);
    const w2 = workers[1];
    w2.reply({ id: w2.posted[0].id, ok: true, data: { text: "three" } });
    expect(await third).toEqual({ text: "three" });
    client.terminateWhenIdle();
    expect(w2.terminated).toBe(1);
  });

  test("terminateNow immediately terminates worker and rejects in-flight calls", async () => {
    const fake = makeFakeWorker();
    const client = new WorkerRpcClient<TestReq, TestRes>(
      () => fake.worker,
      "Test",
    );

    const inflight = client.call<{ text: string }>({ type: "work" }, "high");
    client.terminateNow("Cancelled preload");
    expect(fake.terminated).toBe(1);
    await expect(inflight).rejects.toThrow("Cancelled preload");
  });

  test("terminates worker, invokes onCrash, and respawns cleanly on messageerror", async () => {
    const workers: Array<ReturnType<typeof makeFakeWorker>> = [];
    let crashes = 0;
    const client = new WorkerRpcClient<TestReq, TestRes>(
      () => {
        const next = makeFakeWorker();
        workers.push(next);
        return next.worker;
      },
      "Test",
      () => {
        crashes += 1;
      },
    );

    const inflight = client.call<{ text: string }>({ type: "work" }, "high");
    workers[0].triggerMessageError();
    expect(workers[0].terminated).toBe(1);
    expect(crashes).toBe(1);
    await expect(inflight).rejects.toThrow("unreadable message");

    const retry = client.call<{ text: string }>({ type: "work" }, "high");
    expect(workers).toHaveLength(2);
    workers[1].reply({
      id: workers[1].posted[0].id,
      ok: true,
      data: { text: "recovered" },
    });
    expect(await retry).toEqual({ text: "recovered" });
    client.terminateNow();
  });
});
