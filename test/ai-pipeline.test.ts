import { afterEach, describe, expect, spyOn, test } from "bun:test";
import {
  sttClient,
  translateClient,
  ttsClient,
} from "../src/client/lib/ai-client.ts";
import { createProgressCallback } from "../src/client/workers/worker-utils.ts";
import {
  type HostAiSettings,
  HostSpeechPipeline,
  loadHostAiSettings,
  shouldEnableInterim,
  testLocalEndpoint,
} from "../src/client/lib/host-ai.ts";
import {
  BIBLE_BOOKS_GLOSSARY,
  CORE_BIBLICAL_GLOSSARY,
  MAX_STT_PROMPT_LENGTH,
  VadChunker,
  buildCompactSermonMessages,
  buildHyMtPrompt,
  buildSermonSttPrompt,
  buildSermonTranslationMessages,
  buildTranslateGemmaPrompt,
  cleanTranscriptText,
  parseCustomGlossary,
  parseGlossaryEntries,
  rankNativeVoices,
  stripThinkingTags,
  trimBoundaryOverlap,
  validateLocalBaseUrl,
} from "../src/shared/ai.ts";
import {
  decodeImaAdpcm,
  downsampleHalf,
  encodeImaAdpcm,
  encodeWavMono,
  parseAudioFrame,
} from "../src/shared/audio-codec.ts";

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

  test("downsamples 2:1 and round-trips a voice-band sine wave through IMA-ADPCM", () => {
    const srcRate = 44_100;
    const freq = 440;
    const src = new Float32Array(2_000);
    for (let i = 0; i < src.length; i++) {
      src[i] = 0.5 * Math.sin((2 * Math.PI * freq * i) / srcRate);
    }
    const half = downsampleHalf(src);
    expect(half.length).toBe(1_000);

    const encoded = encodeImaAdpcm(half);
    expect(encoded.byteLength).toBe(500); // 4:1 compression vs 16-bit PCM

    const decoded = decodeImaAdpcm(encoded, half.length);
    expect(decoded.length).toBe(half.length);

    let signalPow = 0;
    let noisePow = 0;
    for (let i = 0; i < half.length; i++) {
      const err = half[i] - decoded[i];
      signalPow += half[i] * half[i];
      noisePow += err * err;
    }
    const snrDb = 10 * Math.log10(signalPow / Math.max(noisePow, 1e-12));
    expect(snrDb).toBeGreaterThan(25);
  });
});

describe("sermon transcript cleanup and prompting", () => {
  test("filters hallucinations and loops while preserving genuine sermon words", () => {
    expect(cleanTranscriptText("구독과 좋아요 부탁드립니다.", "ko")).toBe("");
    expect(cleanTranscriptText("Thanks for watching!", "en")).toBe("");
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
    expect(trimBoundaryOverlap("grace", "grace")).toBe("grace");
  });

  test("includes all 66 Bible books, expanded glossary, topic priming, and 8-segment KV-cacheable context", () => {
    expect(BIBLE_BOOKS_GLOSSARY).toHaveLength(66);
    expect(CORE_BIBLICAL_GLOSSARY.length).toBeGreaterThanOrEqual(50);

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
      "Translate this Korean line into English:\n요한복음 3장 16절을 보겠습니다.",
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
    // 8-segment sliding window drops oldest 2 of 10.
    expect(msgA[1].content).not.toContain("문장1 =>");
    expect(msgA[1].content).not.toContain("문장2 =>");
    expect(msgA[1].content).toContain("문장3 => Line3");
    expect(msgA[1].content).toContain("문장10 => Line10");

    // Whole-word English boundary check: "facts" must not match "Acts".
    const enMsg = buildSermonTranslationMessages({
      text: "These are important facts to remark on.",
      srcLang: "en",
      tgtLang: "ko",
    });
    expect(enMsg[1].content).not.toContain("Acts = 사도행전");
    expect(enMsg[1].content).not.toContain("Mark = 마가복음");

    // Short sermon intro verified across Moderate (LFM2.5), Heavy (HY-MT1.5), and Intensive/Local (Qwen3).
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
    const lfmGreeting = buildCompactSermonMessages({
      text: sermonIntroKo[0],
      srcLang: "ko",
      tgtLang: "en",
      glossary: introGlossary,
    });
    expect(lfmGreeting[0].content).toContain("Never converse");
    expect(lfmGreeting[0].content).not.toContain("Glossary:");
    expect(lfmGreeting[1].content).toBe("Translate to English:\n안녕하세요");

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
    expect(qwenGreeting[1].content).toBe(
      "Translate this Korean line into English:\n안녕하세요",
    );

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

    // Longest-first span matching prevents shorter built-in substrings ("목사님") from conflicting with "김목사님".
    const lfmPastor = buildCompactSermonMessages({
      text: sermonIntroKo[4],
      srcLang: "ko",
      tgtLang: "en",
      glossary: introGlossary,
    });
    expect(lfmPastor[0].content).toContain("김목사님 = Pastor Kim");
    expect(lfmPastor[0].content).toContain("아멘 = Amen");
    expect(lfmPastor[0].content).not.toContain("목사님 = Pastor;");
    expect(lfmPastor[0].content).not.toContain("목사님 = Pastor\n");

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

    // Custom override wins over built-in terms in Moderate mode, without leaking unmatched terms.
    const compact = buildCompactSermonMessages({
      text: "은혜와 평강이 함께하시길",
      srcLang: "ko",
      tgtLang: "en",
      glossary: "은혜 = unmerited favor\n집사님 = Deacon",
    });
    expect(compact[0].content).toContain("은혜 = unmerited favor");
    expect(compact[0].content).not.toContain("집사님");
    expect(compact[1].content).toBe(
      "Translate to English:\n은혜와 평강이 함께하시길",
    );

    expect(
      stripThinkingTags('<think>internal reasoning</think>\n"Eternal life"'),
    ).toBe("Eternal life");
    expect(stripThinkingTags("Grace<think>unclosed")).toBe("Grace");
    expect(stripThinkingTags('He said "Amen" today.')).toBe(
      'He said "Amen" today.',
    );

    const sttPrompt = buildSermonSttPrompt(
      "ko",
      "김목사님 = Pastor Kim",
      "하나님의 은혜 안에서",
      "에베소서 2장",
    );
    expect(sttPrompt.startsWith("에베소서 2장")).toBe(true);
    expect(sttPrompt).toContain("에베소서, 김목사님");
    expect(sttPrompt).not.toContain("Pastor Kim");
    expect(sttPrompt.endsWith("하나님의 은혜 안에서")).toBe(true);

    const longGlossaryPrompt = buildSermonSttPrompt(
      "ko",
      Array.from({ length: 120 }, (_, i) => `성경용어${i}`).join("\n"),
      "최근 설교 문장입니다",
      "로마서 강해",
    );
    expect(longGlossaryPrompt.length).toBeLessThanOrEqual(
      MAX_STT_PROMPT_LENGTH,
    );
    expect(longGlossaryPrompt.endsWith("최근 설교 문장입니다")).toBe(true);
  });

  test("builds TranslateGemma sermon prompt with topic, glossary, 4-segment context cap, and double blank line", () => {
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
    expect(prompt).toContain("church sermon translator");
    expect(prompt).toContain(
      "Sermon topic / Scripture: 에베소서 2장 — 구원은 은혜",
    );
    expect(prompt).toContain("김목사님 = Pastor Kim");
    expect(prompt).toContain("에베소서 = Ephesians");
    expect(prompt).not.toContain("목사님 = Pastor\n");
    expect(prompt).not.toContain("집사님");
    // 4-segment sliding window drops oldest 2 of 6.
    expect(prompt).not.toContain("문장1 =>");
    expect(prompt).not.toContain("문장2 =>");
    expect(prompt).toContain("문장3 => Line3");
    expect(prompt).toContain("문장6 => Line6");
    expect(
      prompt.endsWith(
        `Please translate the following Korean text into English:\n\n\n${sourceText}`,
      ),
    ).toBe(true);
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

  test("tolerates 700 ms rhetorical pause and splits on 900 ms silence", () => {
    const chunker = new VadChunker({ enableInterim: false });
    const utterances = [];
    for (let i = 0; i < 10; i++) {
      utterances.push(...chunker.push(makeFrame(0.2), 0.2, 0.9));
    }
    for (let i = 0; i < 22; i++) {
      utterances.push(...chunker.push(makeFrame(0.001), 0.001, 0.05));
    }
    expect(utterances).toHaveLength(0);
    for (let i = 0; i < 10; i++) {
      utterances.push(...chunker.push(makeFrame(0.2), 0.2, 0.9));
    }
    for (let i = 0; i < 29; i++) {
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
  test("filters novelty voices and prioritizes Enhanced/Premium/Natural voices", () => {
    const fakeVoices = [
      { name: "Zarvox", lang: "en-US", localService: true },
      { name: "Samantha", lang: "en-US", localService: true },
      { name: "Evan (Enhanced)", lang: "en-US", localService: true },
      { name: "Google US English", lang: "en-US", localService: false },
      { name: "Yuna", lang: "ko-KR", localService: true },
    ];
    const rankedEn = rankNativeVoices(fakeVoices, "en");
    expect(rankedEn.map((v) => v.name)).toEqual([
      "Evan (Enhanced)",
      "Google US English",
      "Samantha",
    ]);
  });
});

const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
});

function makeSettings(overrides: Partial<HostAiSettings> = {}): HostAiSettings {
  return {
    mode: "browser",
    browserPreset: "moderate",
    rawAudio: false,
    voiceEnabled: true,
    voiceId: "M2",
    sermonTopic: "",
    glossary: "",
    localSttUrl: "http://localhost:8081/v1",
    localSttModel: "whisper-large-v3",
    localLlmPreset: "qwen3-4b",
    localTranslateUrl: "http://localhost:8080/v1",
    localTranslateModel: "",
    localTtsUrl: "",
    localTtsModel: "",
    localTtsVoice: "",
    ...overrides,
  };
}

describe("HostSpeechPipeline concurrent 3-stage flow", () => {
  test("gates interim previews to Whisper Turbo tiers and Local Server mode", () => {
    expect(
      shouldEnableInterim(
        makeSettings({ mode: "browser", browserPreset: "light" }),
      ),
    ).toBe(true);
    expect(
      shouldEnableInterim(
        makeSettings({ mode: "browser", browserPreset: "moderate" }),
      ),
    ).toBe(true);
    expect(
      shouldEnableInterim(
        makeSettings({ mode: "browser", browserPreset: "heavy" }),
      ),
    ).toBe(true);
    expect(
      shouldEnableInterim(
        makeSettings({ mode: "browser", browserPreset: "intensive" }),
      ),
    ).toBe(false);
    expect(
      shouldEnableInterim(
        makeSettings({ mode: "local", browserPreset: "intensive" }),
      ),
    ).toBe(true);
  });

  test("migrates legacy balanced/accurate browser presets from localStorage", () => {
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
      expect(loadHostAiSettings().browserPreset).toBe("moderate");
      expect(loadHostAiSettings().localLlmPreset).toBe("qwen3-4b");
      expect(loadHostAiSettings().voiceId).toBe("M2");
      store.set(
        "gnt-host-ai-settings-v3",
        JSON.stringify({
          browserPreset: "balanced",
          localLlmPreset: "translategemma-4b",
        }),
      );
      expect(loadHostAiSettings().browserPreset).toBe("moderate");
      expect(loadHostAiSettings().localLlmPreset).toBe("translategemma-4b");
      store.set(
        "gnt-host-ai-settings-v3",
        JSON.stringify({ browserPreset: "accurate" }),
      );
      expect(loadHostAiSettings().browserPreset).toBe("heavy");
      store.set(
        "gnt-host-ai-settings-v3",
        JSON.stringify({ browserPreset: "light" }),
      );
      expect(loadHostAiSettings().browserPreset).toBe("light");
      store.set(
        "gnt-host-ai-settings-v3",
        JSON.stringify({ browserPreset: "intensive" }),
      );
      expect(loadHostAiSettings().browserPreset).toBe("intensive");
    } finally {
      (globalThis as { localStorage?: Storage }).localStorage = prevStorage;
    }
  });

  test("uses Chrome Translator for Light tier, emits onTranslating, and falls back to Moderate (lfm2) on error", async () => {
    const g = globalThis as { Translator?: unknown };
    const prevTranslator = g.Translator;
    let shouldFail = false;
    g.Translator = {
      availability: () => Promise.resolve("available"),
      create: () =>
        Promise.resolve({
          translate: (input: string) =>
            shouldFail
              ? Promise.reject(new Error("Pack missing"))
              : Promise.resolve(`Chrome: ${input}`),
        }),
    };
    const translateSpy = spyOn(translateClient, "translate").mockResolvedValue({
      text: "LFM fallback",
    });
    const events: string[] = [];
    const fallbacks: string[] = [];

    try {
      const pipeline = new HostSpeechPipeline({
        getSettings: () =>
          makeSettings({ browserPreset: "light", voiceEnabled: false }),
        onTranslating: ({ sourceText }) =>
          events.push(`translating:${sourceText}`),
        onPublish: (seg) =>
          events.push(`publish:${seg.backendLabel}:${seg.translatedText}`),
        onFallback: (ev) =>
          fallbacks.push(`${ev.source ?? "local"}:${ev.stage}`),
        onError: (msg) => {
          throw new Error(msg);
        },
      });

      await pipeline.sendManualText("은혜", "ko-en");
      expect(events).toEqual([
        "translating:은혜",
        "publish:Chrome Translator:Chrome: 은혜",
      ]);
      expect(translateSpy).not.toHaveBeenCalled();

      shouldFail = true;
      await pipeline.sendManualText("평강", "ko-en");
      expect(fallbacks).toEqual(["chrome:translate"]);
      expect(events.slice(-2)).toEqual([
        "translating:평강",
        "publish:LFM2.5-1.2B:LFM fallback",
      ]);
      expect(translateSpy).toHaveBeenCalledTimes(1);
    } finally {
      translateSpy.mockRestore();
      if (prevTranslator === undefined) delete g.Translator;
      else g.Translator = prevTranslator;
    }
  });

  test("publishes translated captions immediately before async Supertonic 3 TTS audio frame", async () => {
    const events: string[] = [];
    let publishedId = "";
    let resolveTts: (() => void) | null = null;

    const translateSpy = spyOn(translateClient, "translate").mockResolvedValue({
      text: "Grace and peace to you.",
    });
    const ttsSpy = spyOn(ttsClient, "speak").mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveTts = () =>
            resolve({
              audio: new Float32Array(2_000).fill(0.1),
              sampleRate: 44_100,
            });
        }),
    );

    try {
      const pipeline = new HostSpeechPipeline({
        getSettings: () => makeSettings({ voiceEnabled: true, voiceId: "M2" }),
        onPublish: (seg) => {
          publishedId = seg.id;
          events.push(`text:${seg.translatedText}`);
        },
        onPublishAudio: (frame) => {
          const parsed = parseAudioFrame(frame);
          events.push(
            `audio:${parsed?.header.segmentId}:${parsed?.header.codec}`,
          );
        },
        onFallback: (ev) => {
          throw new Error(`Unexpected fallback: ${ev.message}`);
        },
        onError: (msg) => {
          throw new Error(msg);
        },
      });

      await pipeline.sendManualText("은혜와 평강이 있기를", "ko-en");
      // Text must already be published while TTS is still pending!
      expect(events).toEqual(["text:Grace and peace to you."]);
      expect(resolveTts).not.toBeNull();

      resolveTts!();
      await new Promise((r) => setTimeout(r, 20));
      expect(events).toEqual([
        "text:Grace and peace to you.",
        `audio:${publishedId}:adpcm`,
      ]);
    } finally {
      translateSpy.mockRestore();
      ttsSpy.mockRestore();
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
      message: "Connected (qwen3-8b-q4_k_m.gguf)",
      detectedModel: "qwen3-8b-q4_k_m.gguf",
    });

    const published: string[] = [];
    const pipeline = new HostSpeechPipeline({
      getSettings: () => makeSettings({ mode: "local", voiceEnabled: false }),
      onPublish: (seg) => published.push(seg.translatedText),
      onFallback: (ev) => {
        throw new Error(`Unexpected fallback: ${ev.message}`);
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
    ).toEqual({ ok: true, message: "Connected (whisper-server)" });

    healthStatus = 503;
    expect(
      await testLocalEndpoint("http://localhost:8081/v1", {
        allowHealthFallback: true,
      }),
    ).toEqual({ ok: false, message: "Loading model…" });

    const pipeline = new HostSpeechPipeline({
      getSettings: () => makeSettings({ mode: "local", voiceEnabled: false }),
      onPublish: () => undefined,
      onFallback: (ev) => {
        throw new Error(`Unexpected fallback: ${ev.message}`);
      },
      onError: (msg) => {
        throw new Error(msg);
      },
    });
    await pipeline.sendManualText("은혜와 평강", "ko-en");
    const msgs = seenBody!.messages as Array<{ role: string; content: string }>;
    expect(msgs[0].role).toBe("system");
    expect(msgs[1].content).toContain("은혜 = grace");
    expect(msgs[1].content).toContain(
      "Translate this Korean line into English:\n은혜와 평강",
    );
  });

  test("uses TranslateGemma 3 4B single-user prompt and retries with structured content on strict Jinja servers", async () => {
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
          localLlmPreset: "translategemma-4b",
          localTranslateUrl: "http://localhost:8091/v1",
          sermonTopic: "에베소서 2장",
          glossary: "은혜 = grace",
          voiceEnabled: false,
        }),
      onPublish: (seg) =>
        published.push({ text: seg.translatedText, label: seg.backendLabel }),
      onFallback: (ev) => {
        throw new Error(`Unexpected fallback: ${ev.message}`);
      },
      onError: (msg) => {
        throw new Error(msg);
      },
    });
    await pipeline.sendManualText("은혜와 평강", "ko-en");
    expect(published).toEqual([
      { text: "Grace and peace.", label: "TranslateGemma 3 4B" },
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
          localLlmPreset: "translategemma-4b",
          localTranslateUrl: "http://localhost:8092/v1",
          voiceEnabled: false,
        }),
      onPublish: (seg) =>
        published.push({ text: seg.translatedText, label: seg.backendLabel }),
      onFallback: (ev) => {
        throw new Error(`Unexpected fallback: ${ev.message}`);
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
  });

  test("runs enqueueAudio end-to-end, resets seeded context on direction change, and speaks fallback source in srcLang", async () => {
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
      (_engine, text, _src, _tgt, opts) => {
        translateCall += 1;
        seenTranslateInputs.push({ text, ctxLen: opts?.context?.length ?? 0 });
        if (translateCall === 1) return Promise.resolve({ text: "" });
        return Promise.reject(new Error("model busy"));
      },
    );
    const spokenCalls: Array<{ text: string; lang: string }> = [];
    const ttsSpy = spyOn(ttsClient, "speak").mockImplementation(
      (text, lang) => {
        spokenCalls.push({ text, lang });
        return Promise.resolve({
          audio: new Float32Array(1_000).fill(0.1),
          sampleRate: 22_050,
        });
      },
    );

    let resolveAudio!: () => void;
    const audioDone = new Promise<void>((r) => {
      resolveAudio = r;
    });
    let resolveErr!: () => void;
    const errDone = new Promise<void>((r) => {
      resolveErr = r;
    });
    let cancelled = 0;
    const errors: string[] = [];

    try {
      const pipeline = new HostSpeechPipeline({
        getSettings: () => makeSettings({ voiceEnabled: true }),
        onTranslatingCancel: () => {
          cancelled += 1;
        },
        onPublish: () => undefined,
        onPublishAudio: () => resolveAudio(),
        onFallback: (ev) => {
          throw new Error(ev.message);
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
      await audioDone;
      expect(seenTranslateInputs[0]).toEqual({
        text: "은혜와 평강",
        ctxLen: 0,
      });
      // Empty translation falls back to speaking sourceText in srcLang ("ko"), not tgtLang ("en").
      expect(spokenCalls).toEqual([{ text: "은혜와 평강", lang: "ko" }]);

      // Second audio chunk trims overlapping boundary token ("평강") and fires onTranslatingCancel on error.
      pipeline.enqueueAudio(makeFrame(0.1), "ko-en", () => true);
      await errDone;
      expect(seenTranslateInputs[1].text).toBe("주님의 사랑");
      expect(cancelled).toBe(1);
      expect(errors).toEqual(["model busy"]);
    } finally {
      sttSpy.mockRestore();
      translateSpy.mockRestore();
      ttsSpy.mockRestore();
    }
  });

  test("latches local fallback to Browser WebGPU until clearFallback() is called", async () => {
    const translateSpy = spyOn(translateClient, "translate").mockResolvedValue({
      text: "Browser fallback",
    });
    let fetchCalls = 0;
    const fallbacks: string[] = [];
    const published: string[] = [];
    globalThis.fetch = (() => {
      fetchCalls += 1;
      return Promise.reject(new Error("Connection refused"));
    }) as unknown as typeof fetch;

    try {
      const pipeline = new HostSpeechPipeline({
        getSettings: () => makeSettings({ mode: "local", voiceEnabled: false }),
        onPublish: (seg) => published.push(seg.translatedText),
        onFallback: (ev) => fallbacks.push(ev.stage),
        onError: (msg) => {
          throw new Error(msg);
        },
      });

      await pipeline.sendManualText("첫째", "ko-en");
      await pipeline.sendManualText("둘째", "ko-en");
      expect(fetchCalls).toBe(1);
      expect(fallbacks).toEqual(["translate"]);
      expect(published).toEqual(["Browser fallback", "Browser fallback"]);

      pipeline.clearFallback("translate");
      await pipeline.sendManualText("셋째", "ko-en");
      expect(fetchCalls).toBe(2);
      expect(fallbacks).toEqual(["translate", "translate"]);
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
        getSettings: () => makeSettings({ voiceEnabled: false }),
        onPublish: (seg) => published.push(seg.translatedText),
        onFallback: (ev) => {
          throw new Error(ev.message);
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
