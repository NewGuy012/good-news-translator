import { afterEach, describe, expect, spyOn, test } from "bun:test";
import {
  type HostAiSettings,
  HostSpeechPipeline,
  shouldEnableInterim,
} from "../src/client/lib/host-ai.ts";
import { translator } from "../src/client/lib/translator.ts";
import {
  MAX_STT_PROMPT_LENGTH,
  VadChunker,
  buildSermonSttPrompt,
  buildSermonTranslationMessages,
  cleanTranscriptText,
  encodeWav16kMono,
  trimBoundaryOverlap,
  validateCloudBaseUrl,
  validateLocalBaseUrl,
} from "../src/shared/ai.ts";

const FRAME_SAMPLES = 512;

function makeFrame(value: number): Float32Array {
  const frame = new Float32Array(FRAME_SAMPLES);
  frame.fill(value);
  return frame;
}

describe("AI URL validation", () => {
  test("enforces strict HTTPS allowlist for Cloud Backup URLs", () => {
    expect(validateCloudBaseUrl("https://api.openai.com/v1/")).toBe(
      "https://api.openai.com/v1",
    );
    expect(
      validateCloudBaseUrl(
        "https://church-ai.example/v1",
        "https://church-ai.example/openai",
      ),
    ).toBe("https://church-ai.example/v1");
    expect(validateCloudBaseUrl("http://api.openai.com/v1")).toBeNull();
    expect(validateCloudBaseUrl("https://evil.example/v1")).toBeNull();
    expect(
      validateCloudBaseUrl("https://user:pw@api.openai.com/v1"),
    ).toBeNull();
    expect(validateCloudBaseUrl("https://api.openai.com/v1?x=1")).toBeNull();
  });

  test("allows loopback, .local HTTP, and HTTPS for Local Server URLs", () => {
    expect(validateLocalBaseUrl("http://localhost:8080/v1/")).toBe(
      "http://localhost:8080/v1",
    );
    expect(validateLocalBaseUrl("http://127.0.0.1:11434/v1")).toBe(
      "http://127.0.0.1:11434/v1",
    );
    expect(validateLocalBaseUrl("http://booth-mac.local:8080/v1")).toBe(
      "http://booth-mac.local:8080/v1",
    );
    expect(validateLocalBaseUrl("https://ai.internal/v1")).toBe(
      "https://ai.internal/v1",
    );
    expect(validateLocalBaseUrl("http://example.com/v1")).toBeNull();
    expect(validateLocalBaseUrl("file:///tmp/model")).toBeNull();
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

  test("builds sermon prompts with 3-segment context cap and glossary", () => {
    const messages = buildSermonTranslationMessages({
      text: "에베소서 2장 8절입니다.",
      srcLang: "ko",
      tgtLang: "en",
      glossary: "은혜 = grace\n에베소서 = Ephesians",
      context: [
        { sourceText: "첫째", translatedText: "First" },
        { sourceText: "둘째", translatedText: "Second" },
        { sourceText: "셋째", translatedText: "Third" },
        { sourceText: "넷째", translatedText: "Fourth" },
      ],
    });
    expect(messages[0].content).toContain("Korean to English");
    expect(messages[0].content).toContain("에베소서 = Ephesians");
    expect(messages[1].content).not.toContain("첫째");
    expect(messages[1].content).toContain("둘째 => Second");
    expect(messages[1].content).toContain("넷째 => Fourth");

    const sttPrompt = buildSermonSttPrompt(
      "에베소서\nPastor Kim",
      "하나님의 은혜 안에서",
    );
    expect(sttPrompt).toContain("에베소서, Pastor Kim");
    expect(sttPrompt).toContain("하나님의 은혜 안에서");

    const longGlossaryPrompt = buildSermonSttPrompt(
      "은혜 ".repeat(200),
      "최근 설교 문장입니다",
    );
    expect(longGlossaryPrompt.length).toBeLessThanOrEqual(
      MAX_STT_PROMPT_LENGTH,
    );
    expect(longGlossaryPrompt.endsWith("최근 설교 문장입니다")).toBe(true);
  });
});

describe("encodeWav16kMono", () => {
  test("writes valid 16 kHz mono 16-bit PCM WAV header and clamps samples", () => {
    const buf = new DataView(
      encodeWav16kMono(new Float32Array([-2, -0.5, 0, 0.5, 2])),
    );
    expect(
      String.fromCharCode(
        buf.getUint8(0),
        buf.getUint8(1),
        buf.getUint8(2),
        buf.getUint8(3),
      ),
    ).toBe("RIFF");
    expect(buf.getUint32(24, true)).toBe(16_000);
    expect(buf.getUint16(22, true)).toBe(1);
    expect(buf.getUint16(34, true)).toBe(16);
    expect(buf.byteLength).toBe(44 + 10);
    expect(buf.getInt16(44, true)).toBe(-32768);
    expect(buf.getInt16(52, true)).toBe(32767);
  });
});

describe("VadChunker sermon timing", () => {
  test("rejects short mic thumps via speech-ratio gate", () => {
    const chunker = new VadChunker({ enableInterim: false });
    const events = [];
    // 2 voiced frames followed by long silence.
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
    // 22 frames * 32 ms = 704 ms pause: should NOT split.
    for (let i = 0; i < 22; i++) {
      utterances.push(...chunker.push(makeFrame(0.001), 0.001, 0.05));
    }
    expect(utterances).toHaveLength(0);
    // Resume speech, then 29 frames (~928 ms) silence: should emit 1 utterance.
    for (let i = 0; i < 10; i++) {
      utterances.push(...chunker.push(makeFrame(0.2), 0.2, 0.9));
    }
    for (let i = 0; i < 29; i++) {
      utterances.push(...chunker.push(makeFrame(0.001), 0.001, 0.05));
    }
    expect(utterances.filter((e) => e.type === "utterance")).toHaveLength(1);
  });

  test("splits on breath pause after 6.5 s and hard-splits at 14 s with overlap", () => {
    const chunker = new VadChunker({ enableInterim: false });
    const softEvents = [];
    // 205 frames (~6.56 s) speech + 8 frames (~256 ms) pause.
    for (let i = 0; i < 205; i++) {
      softEvents.push(...chunker.push(makeFrame(0.2), 0.2, 0.9));
    }
    expect(softEvents).toHaveLength(0);
    for (let i = 0; i < 8; i++) {
      softEvents.push(...chunker.push(makeFrame(0.001), 0.001, 0.05));
    }
    expect(softEvents.filter((e) => e.type === "utterance")).toHaveLength(1);

    // Continuous 14.1 s speech with quiet dip in final 1.5 s: hard split + overlap.
    const hardEvents = [];
    for (let i = 0; i < 440; i++) {
      const rms = i === 410 ? 0.02 : 0.2;
      hardEvents.push(...chunker.push(makeFrame(rms), rms, 0.9));
    }
    const emitted = hardEvents.filter((e) => e.type === "utterance");
    expect(emitted).toHaveLength(1);
    expect(emitted[0].audio.length).toBeGreaterThan(16_000 * 12);
    expect(emitted[0].audio.length).toBeLessThanOrEqual(411 * FRAME_SAMPLES);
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

const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
});

function makeSettings(overrides: Partial<HostAiSettings> = {}): HostAiSettings {
  return {
    mode: "browser",
    sttOverride: "inherit",
    translateOverride: "inherit",
    rawAudio: false,
    browserSttEngine: "whisper",
    whisperModel: "onnx-community/whisper-base",
    localSttUrl: "http://localhost:8080/v1",
    localSttModel: "whisper-large-v3-turbo",
    localTranslateUrl: "http://localhost:11434/v1",
    localTranslateModel: "qwen2.5:7b",
    cloudProvider: "openai",
    cloudSttModel: "gpt-4o-mini-transcribe",
    cloudTranslateModel: "gpt-4o-mini",
    glossary: "",
    ...overrides,
  };
}

describe("host AI interim gating and fallback latch", () => {
  test("enables Whisper interim previews only for browser non-turbo Whisper", () => {
    expect(shouldEnableInterim(makeSettings())).toBe(true);
    expect(
      shouldEnableInterim(makeSettings({ browserSttEngine: "webspeech" })),
    ).toBe(false);
    expect(
      shouldEnableInterim(
        makeSettings({ whisperModel: "onnx-community/whisper-large-v3-turbo" }),
      ),
    ).toBe(false);
    expect(shouldEnableInterim(makeSettings({ mode: "local" }))).toBe(false);
    expect(shouldEnableInterim(makeSettings({ mode: "cloud" }))).toBe(false);
  });

  test("latches remote fallback until clearFallback() is called", async () => {
    const translateSpy = spyOn(translator, "translate").mockResolvedValue({
      text: "Browser fallback",
      backend: "nllb-wasm",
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
        getSettings: () => makeSettings({ mode: "local" }),
        getAuth: () => null,
        getByokKey: () => "",
        hasWebGpu: () => false,
        onPublish: (seg) => published.push(seg.translatedText),
        onFallback: (ev) => fallbacks.push(`${ev.stage}:${ev.from}`),
        onError: (msg) => {
          throw new Error(msg);
        },
      });

      await pipeline.sendManualText("첫째", "ko-en");
      await pipeline.sendManualText("둘째", "ko-en");
      expect(fetchCalls).toBe(1);
      expect(fallbacks).toEqual(["translate:local"]);
      expect(published).toEqual(["Browser fallback", "Browser fallback"]);

      pipeline.clearFallback("translate");
      await pipeline.sendManualText("셋째", "ko-en");
      expect(fetchCalls).toBe(2);
      expect(fallbacks).toEqual(["translate:local", "translate:local"]);
    } finally {
      translateSpy.mockRestore();
    }
  });
});
