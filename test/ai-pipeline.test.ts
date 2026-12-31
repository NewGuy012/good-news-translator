import { afterEach, describe, expect, spyOn, test } from "bun:test";
import {
  WorkerRpcClient,
  sttClient,
  translateClient,
} from "../src/client/lib/ai-client.ts";
import {
  VadAudioCapture,
  preloadVad,
  terminateVad,
} from "../src/client/lib/audio-capture.ts";
import {
  BoothVoiceDispatcher,
  InterimCaptionController,
  type InterimState,
} from "../src/client/lib/booth-controllers.ts";
import {
  type HostAiSettings,
  HostSpeechPipeline,
  type LocalFailureEvent,
  loadHostAiSettings,
  parseAiModeQueryParam,
  saveHostAiSettings,
  synthesizeLocalSpeech,
  testLocalEndpoint,
} from "../src/client/lib/host-ai.ts";
import {
  createSupertonicHandler,
  validateSpeechRequest,
} from "../scripts/supertonic-tts.ts";
import {
  type SupertonicEngine,
  chunkSupertonicText,
  preprocessSupertonicText,
} from "../src/shared/supertonic.ts";
import { createProgressCallback } from "../src/client/workers/worker-utils.ts";
import {
  BIBLE_BOOKS_GLOSSARY,
  LOCAL_VAD_OPTIONS,
  VadChunker,
  applyConservativeSttCorrections,
  buildSermonTranslationMessages,
  cleanTranscriptText,
  computeMaxTranslationTokens,
  formatGlossaryFile,
  isIncompleteClause,
  listGlossaryDisplayEntries,
  parseCustomGlossary,
  parseGlossaryEntries,
  parseImportedGlossaryText,
  pickInterimCommit,
  rankNativeVoices,
  splitCompletedSentences,
  stripCommittedPrefix,
  stripThinkingTags,
  trimBoundaryOverlap,
  validateLocalBaseUrl,
} from "../src/shared/ai.ts";
import {
  conditionSpeechAudio,
  decodeWavMono,
  decodeWavMonoWithRate,
  encodeAudioClipBrowser,
  encodeWavMono,
  muxAacToMp4,
  resampleAudio,
} from "../src/shared/audio-codec.ts";
import { createSupertonicEngine } from "../src/shared/supertonic.ts";
import { VadFrameQueue } from "../src/shared/vad.ts";
import { decodeAudioFrame } from "../src/shared/protocol.ts";

const FRAME_SAMPLES = 512;

function makeFrame(value: number): Float32Array {
  const frame = new Float32Array(FRAME_SAMPLES);
  frame.fill(value);
  return frame;
}

async function flushMicrotasks(turns = 8): Promise<void> {
  for (let i = 0; i < turns; i++) await Promise.resolve();
}

describe("Local URL validation", () => {
  test("allows loopback, .local HTTP, and HTTPS for Local Server URLs", () => {
    expect(validateLocalBaseUrl("http://localhost:8080/v1/")).toBe(
      "http://localhost:8080/v1",
    );
    expect(validateLocalBaseUrl("http://127.0.0.1:8081/v1")).toBe(
      "http://127.0.0.1:8081/v1",
    );
    expect(validateLocalBaseUrl("http://[::1]:8080/v1")).toBe(
      "http://[::1]:8080/v1",
    );
    expect(validateLocalBaseUrl("http://booth-mac.local:8080/v1")).toBe(
      "http://booth-mac.local:8080/v1",
    );
    expect(validateLocalBaseUrl("https://ai.internal/v1")).toBe(
      "https://ai.internal/v1",
    );
    expect(validateLocalBaseUrl("http://.local:8080/v1")).toBeNull();
    expect(validateLocalBaseUrl("http://localhost:8080/v1?a=1")).toBeNull();
    expect(validateLocalBaseUrl("http://localhost:8080/v1#frag")).toBeNull();
    expect(validateLocalBaseUrl("http://example.com/v1")).toBeNull();
    expect(validateLocalBaseUrl("file:///tmp/model")).toBeNull();
    expect(validateLocalBaseUrl("http://user:pw@localhost:8080/v1")).toBeNull();
  });

  test("parses ai mode query param and strips only ai", () => {
    expect(parseAiModeQueryParam("")).toEqual({
      mode: null,
      cleanedSearch: "",
    });
    expect(parseAiModeQueryParam("?ai=local")).toEqual({
      mode: "local",
      cleanedSearch: "",
    });
    expect(parseAiModeQueryParam("?room=sunday&ai=BROWSER&foo=1")).toEqual({
      mode: "browser",
      cleanedSearch: "?room=sunday&foo=1",
    });
    expect(parseAiModeQueryParam("?ai=invalid&foo=1")).toEqual({
      mode: null,
      cleanedSearch: "?foo=1",
    });
    expect(parseAiModeQueryParam("?foo=1")).toEqual({
      mode: null,
      cleanedSearch: "?foo=1",
    });
  });
});

describe("audio codec", () => {
  test("writes valid mono 16-bit PCM WAV header, clamps samples, and decodes round-trip", () => {
    const encoded = encodeWavMono(
      new Float32Array([-2, -0.5, 0, 0.5, 2]),
      22_050,
    );
    const buf = new DataView(encoded);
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
    const decoded = decodeWavMono(encoded);
    expect(decoded).toHaveLength(5);
    expect(decoded[0]).toBeCloseTo(-1, 4);
    expect(decoded[1]).toBeCloseTo(-0.5, 4);
    expect(decoded[2]).toBe(0);
    expect(decoded[4]).toBeCloseTo(32767 / 32768, 4);

    const parsed = decodeWavMonoWithRate(encoded);
    expect(parsed?.sampleRate).toBe(22_050);
    expect(parsed?.samples).toHaveLength(5);
    expect(decodeWavMonoWithRate(new ArrayBuffer(12))).toBeNull();
    const stereo = new Uint8Array(encoded.slice(0));
    new DataView(stereo.buffer).setUint16(22, 2, true);
    expect(decodeWavMonoWithRate(stereo.buffer)).toBeNull();
  });

  test("conditions speech (trim, active-RMS level, soft limit, silence safety) and anti-aliases decimation", () => {
    const sr = 16_000;
    const pureSilence = new Float32Array(sr / 2);
    expect(conditionSpeechAudio(pureSilence, sr)).toBe(pureSilence);

    const noisy = new Float32Array(sr);
    // 0.25 s lead silence, 0.25 s quiet speech, 0.5 s tail silence
    for (let i = sr / 4; i < sr / 2; i++) {
      noisy[i] = 0.08 * Math.sin((2 * Math.PI * 440 * i) / sr);
    }
    const leveled = conditionSpeechAudio(noisy, sr);
    const pad = Math.round(sr * 0.025);
    expect(leveled.length).toBeLessThan(sr / 2);
    expect(leveled.length).toBeGreaterThanOrEqual(sr / 4 + pad);
    expect(leveled[0]).toBe(0);
    expect(leveled[leveled.length - 1]).toBe(0);
    let sumSq = 0;
    let active = 0;
    for (const v of leveled) {
      if (Math.abs(v) >= 0.01) {
        sumSq += v * v;
        active += 1;
      }
    }
    expect(Math.sqrt(sumSq / active)).toBeCloseTo(0.16, 2);

    const hot = new Float32Array(sr / 4);
    for (let i = 0; i < hot.length; i++) {
      hot[i] = i % 2 === 0 ? 2.5 : -2.5;
    }
    const limited = conditionSpeechAudio(hot, sr);
    for (const v of limited) {
      expect(Math.abs(v)).toBeLessThan(0.98);
    }

    // DC gain preservation & high-frequency aliasing attenuation on 44.1 kHz -> 16 kHz.
    const dc = resampleAudio(
      new Float32Array(44_100).fill(0.5),
      44_100,
      16_000,
    );
    expect(dc.length).toBe(16_000);
    expect(dc[8_000]).toBeCloseTo(0.5, 5);

    const hi = new Float32Array(44_100);
    for (let i = 0; i < hi.length; i++) {
      hi[i] = Math.sin((2 * Math.PI * 19_000 * i) / 44_100);
    }
    const decimated = resampleAudio(hi, 44_100, 16_000);
    let peak = 0;
    for (let i = 100; i < decimated.length - 100; i++) {
      peak = Math.max(peak, Math.abs(decimated[i]));
    }
    expect(peak).toBeLessThan(0.1);
  });

  test("tries 64 kbps then 32 kbps AAC in WebCodecs and falls back to WAV when unavailable", async () => {
    const prevGlobals = {
      AudioEncoder: (globalThis as Record<string, unknown>).AudioEncoder,
      AudioData: (globalThis as Record<string, unknown>).AudioData,
    };
    const seenBitrates: number[] = [];
    try {
      class MockAudioData {
        close() {}
      }
      class MockAudioEncoder {
        state = "unconfigured";
        private activeBitrate = 0;
        private readonly out: (chunk: {
          byteLength: number;
          copyTo: (dst: Uint8Array) => void;
        }) => void;
        constructor(init: {
          output: (chunk: {
            byteLength: number;
            copyTo: (dst: Uint8Array) => void;
          }) => void;
        }) {
          this.out = init.output;
        }
        static isConfigSupported() {
          return Promise.resolve({ supported: true });
        }
        configure(cfg: { bitrate: number }) {
          this.state = "configured";
          this.activeBitrate = cfg.bitrate;
          seenBitrates.push(cfg.bitrate);
        }
        encode() {
          const size = this.activeBitrate === 64_000 ? 10_000 : 100;
          this.out({
            byteLength: size,
            copyTo: (dst) => dst.fill(0x21),
          });
        }
        flush() {
          return Promise.resolve();
        }
        close() {
          this.state = "closed";
        }
      }
      Object.assign(globalThis, {
        AudioEncoder: MockAudioEncoder,
        AudioData: MockAudioData,
      });

      const samples = new Float32Array(4_410).fill(0.1);
      const stepped = await encodeAudioClipBrowser(samples, 44_100, 2_000);
      expect(stepped.codec).toBe("mp4");
      expect(seenBitrates).toEqual([64_000, 32_000]);

      delete (globalThis as Record<string, unknown>).AudioEncoder;
      delete (globalThis as Record<string, unknown>).AudioData;
      const wavFallback = await encodeAudioClipBrowser(
        samples,
        44_100,
        100_000,
      );
      expect(wavFallback.codec).toBe("wav");
      expect(decodeWavMonoWithRate(wavFallback.bytes.buffer)?.sampleRate).toBe(
        16_000,
      );
    } finally {
      Object.assign(globalThis, prevGlobals);
    }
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
    expect(isIncompleteClause("And we pray that", "en")).toBe(true);
    expect(isIncompleteClause("We pray in Jesus' name.", "en")).toBe(false);
  });

  test("splits completed sentences, batches short lines, and strips committed prefixes across revisions", () => {
    expect(
      splitCompletedSentences(
        "하나님께 감사드립니다. 주님께서 우리에게. 은혜를 주셨습니다.",
        "ko",
      ),
    ).toEqual({
      completed: [
        "하나님께 감사드립니다.",
        "주님께서 우리에게. 은혜를 주셨습니다.",
      ],
      remainder: "",
    });
    expect(splitCompletedSentences("1. 믿음입니다. 2. 소망", "ko")).toEqual({
      completed: ["1. 믿음입니다."],
      remainder: "2. 소망",
    });
    expect(
      splitCompletedSentences("Rev. Kim waited... Then we prayed. Amen", "en"),
    ).toEqual({
      completed: ["Rev. Kim waited... Then we prayed."],
      remainder: "Amen",
    });

    // Short exclamations pair (no premature commit on 1 short line + no trailing).
    expect(pickInterimCommit("아멘.", "ko")).toBeNull();
    expect(pickInterimCommit("아멘. 은혜입니다.", "ko")).toBeNull();
    // 3 short sentences commit the first 2 immediately instead of piling up.
    expect(pickInterimCommit("아멘. 은혜입니다. 평강입니다.", "ko")).toEqual({
      commitText: "아멘. 은혜입니다.",
      commitCount: 2,
      remainder: "평강입니다.",
    });
    // Single substantial sentence commits once trailing speech confirms the boundary.
    expect(
      pickInterimCommit(
        "오늘 하나님께서 우리에게 크신 은혜를 부어 주셨습니다. 그리고",
        "ko",
      ),
    ).toEqual({
      commitText: "오늘 하나님께서 우리에게 크신 은혜를 부어 주셨습니다.",
      commitCount: 1,
      remainder: "그리고",
    });
    expect(
      pickInterimCommit(
        "We give thanks to our faithful God today for every blessing. Now let us",
        "en",
      ),
    ).toEqual({
      commitText:
        "We give thanks to our faithful God today for every blessing.",
      commitCount: 1,
      remainder: "Now let us",
    });

    // Exact match, subset -> "", Korean spacing/punctuation revision, and sentence-count fallback.
    expect(
      stripCommittedPrefix("아멘. 은혜입니다. 오늘", "아멘. 은혜입니다.", 2),
    ).toBe("오늘");
    expect(
      stripCommittedPrefix("아멘. 은혜입니다.", "아멘. 은혜입니다.", 2),
    ).toBe("");
    expect(
      stripCommittedPrefix(
        "오늘 하나님께서 우리에게 크신 은혜를 주셨습니다. 그리고 기도합시다.",
        "오늘 하나님께서 우리 에게 크신 은혜를 주셨습니다!",
        1,
      ),
    ).toBe("그리고 기도합시다.");
    expect(
      stripCommittedPrefix(
        "God is good all the time and faithful. We worship him now.",
        "God is really good all the time and faithful.",
        1,
      ),
    ).toBe("We worship him now.");
  });

  test("builds sermon prompts with 66 Bible books, 1-segment context, 16-term cap, sentinel-safe span matching, and thinking-tag stripping", () => {
    expect(BIBLE_BOOKS_GLOSSARY).toHaveLength(66);
    expect(
      listGlossaryDisplayEntries(undefined, "ko", "en").filter(
        (e) => e.category !== "books",
      ).length,
    ).toBeGreaterThanOrEqual(350);

    expect(
      parseCustomGlossary(
        "은혜 = favor\nPastor Kim\n은혜 = grace\nPastor Kim\n빈값 =\n= 무효",
      ),
    ).toEqual([
      { source: "은혜", target: "grace" },
      { source: "Pastor Kim", target: "" },
    ]);

    const entries = parseGlossaryEntries("은혜 = favor\n김목사님 = Pastor Kim");
    expect(entries.find((e) => e.source === "하나님")?.target).toBe("God");
    expect(entries.find((e) => e.source === "은혜")?.target).toBe("favor");
    expect(entries.find((e) => e.source === "보혈")?.target).toBe(
      "precious blood",
    );
    const enEntries = parseGlossaryEntries("", "en", "ko");
    expect(enEntries.find((e) => e.source === "God the Father")?.target).toBe(
      "하나님 아버지",
    );
    expect(enEntries.find((e) => e.source === "baptism")?.target).toBe("세례");
    expect(enEntries.find((e) => e.source === "small group")?.target).toBe(
      "구역",
    );
    expect(computeMaxTranslationTokens("아멘.", "en")).toBe(64);
    expect(computeMaxTranslationTokens("a".repeat(300), "en")).toBe(384);
    expect(computeMaxTranslationTokens("Let us pray.", "ko")).toBe(64);

    // Weekly > Church > Built-in precedence, target-less book deferral, and .txt round-trip.
    const exported = formatGlossaryFile("은혜 = favor\n김목사님 = Pastor Kim");
    expect(exported.startsWith("# ")).toBe(true);
    expect(parseCustomGlossary(exported)).toEqual([
      { source: "은혜", target: "favor" },
      { source: "김목사님", target: "Pastor Kim" },
    ]);
    const display = listGlossaryDisplayEntries(
      "은혜 = favor\n김목사님 = Pastor Kim\n에베소서\n창세기 = Book of Genesis",
      "ko",
      "en",
      "은혜 = unmerited favor\n정목사님 = Pastor Jung",
    );
    expect(display.slice(0, 4)).toEqual([
      {
        source: "은혜",
        target: "unmerited favor",
        isCustom: true,
        category: "weekly",
      },
      {
        source: "정목사님",
        target: "Pastor Jung",
        isCustom: true,
        category: "weekly",
      },
      {
        source: "김목사님",
        target: "Pastor Kim",
        isCustom: true,
        category: "church",
      },
      {
        source: "창세기",
        target: "Book of Genesis",
        isCustom: true,
        category: "church",
      },
    ]);
    expect(display.filter((e) => e.source === "에베소서")).toEqual([
      {
        source: "에베소서",
        target: "Ephesians",
        isCustom: false,
        category: "books",
      },
    ]);
    expect(display.filter((e) => e.source === "창세기")).toHaveLength(1);

    const context = Array.from({ length: 6 }, (_, idx) => ({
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
    expect(msgA[0].content).toBe(msgB[0].content);
    expect(msgA[0].content).toContain("에베소서 2장 — 구원은 은혜");
    expect(msgA[0].content).toContain("Never converse");
    expect(msgA[0].content).not.toContain("독생자 = one and only Son");
    expect(msgA[1].content).toContain("요한복음 = John");
    expect(msgA[1].content).not.toContain("로마서 = Romans");
    expect(msgA[1].content).not.toContain("문장5 =>");
    expect(msgA[1].content).toContain("문장6 => Line6");
    expect(
      msgA[1].content.indexOf("Context (do not re-translate):"),
    ).toBeLessThan(msgA[1].content.indexOf("Glossary (use exact terms):"));

    // Greeting framing, weekly/notes injection, and 16-term glossary cap on production builder.
    const greeting = buildSermonTranslationMessages({
      text: "안녕하세요",
      srcLang: "ko",
      tgtLang: "en",
      notes: "   ",
    });
    expect(greeting[0].content).not.toContain("Background sermon notes");
    expect(greeting[1].content).toBe("Translate to English:\n안녕하세요");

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

    const denseCustom = Array.from(
      { length: 20 },
      (_, i) => `용어${i} = term${i}`,
    ).join("\n");
    const cappedMsg = buildSermonTranslationMessages({
      text: Array.from({ length: 20 }, (_, i) => `용어${i}`).join(" "),
      srcLang: "ko",
      tgtLang: "en",
      glossary: denseCustom,
    });
    expect(cappedMsg[1].content.match(/^용어\d+ = term\d+$/gm)).toHaveLength(
      16,
    );

    // Consumed Korean span must NOT glue surrounding words ("하나님 ... 나라" != "하나님 나라").
    const sentinelMsg = buildSermonTranslationMessages({
      text: "하나님 예수 그리스도 나라를 생각합니다.",
      srcLang: "ko",
      tgtLang: "en",
    });
    expect(sentinelMsg[1].content).toContain("예수 그리스도 = Jesus Christ");
    expect(sentinelMsg[1].content).toContain("하나님 = God");
    expect(sentinelMsg[1].content).not.toContain(
      "하나님 나라 = Kingdom of God",
    );

    // Bidirectional Korean spacing tolerance + longest-first span consumption.
    const spacedCompoundMsg = buildSermonTranslationMessages({
      text: "김 목사님과 안수 집사님께서 죄 사함과 성령 충 만을 나누셨습니다.",
      srcLang: "ko",
      tgtLang: "en",
      glossary: "김목사님 = Pastor Kim",
    });
    expect(spacedCompoundMsg[1].content).toContain("김목사님 = Pastor Kim");
    expect(spacedCompoundMsg[1].content).not.toContain("\n- 목사님 = Pastor");
    expect(spacedCompoundMsg[1].content).toContain(
      "안수집사님 = Ordained Deacon",
    );
    expect(spacedCompoundMsg[1].content).toContain(
      "죄사함 = forgiveness of sins",
    );
    expect(spacedCompoundMsg[1].content).toContain(
      "성령 충만 = filled with the Holy Spirit",
    );
    expect(spacedCompoundMsg[1].content).not.toContain(
      "\n- 성령 = Holy Spirit",
    );

    // KO->EN-only terms never leak into EN->KO, and EN whole-word / ambiguous book guards hold.
    const koOnlyMsg = buildSermonTranslationMessages({
      text: "가라사대 보혜사와 푸른 초장과 당회를 기억합시다.",
      srcLang: "ko",
      tgtLang: "en",
    });
    expect(koOnlyMsg[1].content).toContain("보혜사 = Advocate");
    expect(koOnlyMsg[1].content).toContain("당회 = session");

    const enProse = buildSermonTranslationMessages({
      text: "Mark my words, he did a good job advocating during the afternoon session with trials, testimonies, and the pastor's prayers.",
      srcLang: "en",
      tgtLang: "ko",
    });
    expect(enProse[1].content).not.toContain("Mark = 마가복음");
    expect(enProse[1].content).not.toContain("Job = 욥기");
    expect(enProse[1].content).not.toContain("보혜사");
    expect(enProse[1].content).not.toContain("당회");
    expect(enProse[1].content).toContain("trial = 시험");
    expect(enProse[1].content).toContain("testimony = 간증");
    expect(enProse[1].content).toContain("prayer = 기도");

    const enRefsAndAliases = buildSermonTranslationMessages({
      text: "Acts 1:8, the Gospel of Mark, We read Proverbs, Psalm 23, First Corinthians 13, and he did a good job reading Job 1:1.",
      srcLang: "en",
      tgtLang: "ko",
      glossary: "Job 1:1 = 욥기 1장 1절",
    });
    expect(enRefsAndAliases[1].content).toContain("Acts = 사도행전");
    expect(enRefsAndAliases[1].content).toContain("Mark = 마가복음");
    expect(enRefsAndAliases[1].content).toContain("Proverbs = 잠언");
    expect(enRefsAndAliases[1].content).toContain("Psalm = 시편");
    expect(enRefsAndAliases[1].content).toContain(
      "First Corinthians = 고린도전서",
    );
    expect(enRefsAndAliases[1].content).toContain("Job 1:1 = 욥기 1장 1절");
    expect(enRefsAndAliases[1].content).not.toContain("Job = 욥기");

    const koAliasMsg = buildSermonTranslationMessages({
      text: "계시록 21장과 아가서 2장, 요한 1서 4장을 보겠습니다.",
      srcLang: "ko",
      tgtLang: "en",
    });
    expect(koAliasMsg[1].content).toContain("계시록 = Revelation");
    expect(koAliasMsg[1].content).toContain("아가서 = Song of Songs");
    expect(koAliasMsg[1].content).toContain("요한 1서 = 1 John");

    expect(
      stripThinkingTags('<think>internal reasoning</think>\n"Eternal life"'),
    ).toBe("Eternal life");
    expect(
      stripThinkingTags(
        "<|channel>thought\nconsider tone<channel|>Grace and peace.",
      ),
    ).toBe("Grace and peace.");
    expect(stripThinkingTags("Translation: Grace and peace.<|eot_id|>")).toBe(
      "Grace and peace.",
    );
    expect(stripThinkingTags("Grace<think>unclosed")).toBe("Grace");
    expect(stripThinkingTags('He said "Amen" today.')).toBe(
      'He said "Amen" today.',
    );
  });

  test("matches Korean surname+title pairs dynamically after custom overrides and enforces boundaries", () => {
    const msg = buildSermonTranslationMessages({
      text: "정목사님, 이 권사님, 이권사님, 조장로님, 박 사모님, 최 성도님과 선하심을 나눕니다.",
      srcLang: "ko",
      tgtLang: "en",
      weeklyGlossary: "정목사님 = Pastor Jeong",
    });
    expect(msg[0].content).not.toContain("김=Kim");
    expect(msg[1].content).toContain("정목사님 = Pastor Jeong");
    expect(msg[1].content).not.toContain("정목사님 = Pastor Jung");
    // Ambiguous 1-syllable determiner surname "이" requires unspaced form so "이 권사님" ("this deaconess") does not collide.
    expect(msg[1].content).not.toContain("이 권사님 = Deaconess Lee");
    expect(msg[1].content).toContain("이권사님 = Deaconess Lee");
    expect(msg[1].content).toContain("\n권사님 = Deaconess");
    expect(msg[1].content).toContain("조장로님 = Elder Cho");
    expect(msg[1].content).toContain("박 사모님 = Mrs. Park (Pastor's wife)");
    expect(msg[1].content).toContain("최 성도님 = Choi (church member)");
    expect(msg[1].content).toContain("선하심 = goodness");

    // Verify KO short Bible-book false positives, EN person-vs-book precision, KO verse refs, and nominalization guard.
    const koFalsePositives = buildSermonTranslationMessages({
      text: "살아가는 의미가 무엇인지 필요나 부족함이 없는 이 목사님과 함께 아가 2장을 봅니다.",
      srcLang: "ko",
      tgtLang: "en",
    });
    expect(koFalsePositives[1].content).not.toContain("미가 = Micah");
    expect(koFalsePositives[1].content).not.toContain("요나 = Jonah");
    expect(koFalsePositives[1].content).not.toContain("이 목사님 = Pastor Lee");
    expect(koFalsePositives[1].content).toContain("아가 = Song of Songs");

    const enPersonVsBook = buildSermonTranslationMessages({
      text: "John the Baptist preached, and John stood near Matthew while reading the Gospel of John.",
      srcLang: "en",
      tgtLang: "ko",
    });
    expect(enPersonVsBook[1].content).toContain("John the Baptist = 세례 요한");
    expect(enPersonVsBook[1].content).toContain("John = 요한복음");
    expect(enPersonVsBook[1].content).not.toContain("Matthew = 마태복음");
    expect(
      applyConservativeSttCorrections(
        "다섯 장 십육 절에서 십팔 절 말씀과 그분이 예수임을 믿습니다.",
        "ko",
      ),
    ).toBe("5장 16절에서 18절 말씀과 그분이 예수임을 믿습니다.");
    expect(isIncompleteClause("여호와", "ko")).toBe(false);
    expect(isIncompleteClause("베드로", "ko")).toBe(false);
    expect(isIncompleteClause('He asked, "who?"', "en")).toBe(false);

    // 1-syllable surname must not match mid-word; bare titles still fall through.
    const boundary = buildSermonTranslationMessages({
      text: "우리이목사님과 전도사님께 인사합니다.",
      srcLang: "ko",
      tgtLang: "en",
    });
    expect(boundary[1].content).not.toContain("이목사님 = Pastor Lee");
    expect(boundary[1].content).toContain("목사님 = Pastor");
    expect(boundary[1].content).toContain("전도사님 = Evangelist");
    expect(boundary[1].content).not.toContain("선하심 = goodness");

    // Surname+title still matches directly after a consumed glossary term sentinel (\u0000).
    const afterGlossary = buildSermonTranslationMessages({
      text: "은혜교회김목사님께서 기도하셨습니다.",
      srcLang: "ko",
      tgtLang: "en",
      glossary: "은혜교회 = Grace Church",
    });
    expect(afterGlossary[1].content).toContain("은혜교회 = Grace Church");
    expect(afterGlossary[1].content).toContain("김목사님 = Pastor Kim");
    expect(afterGlossary[1].content).not.toContain("\n목사님 = Pastor");

    // Built-in church pastor entries match spaced/unspaced KO and reverse EN->KO.
    const builtInPastorsKo = buildSermonTranslationMessages({
      text: "나 목사님과 토니목사님께서 기도하셨습니다.",
      srcLang: "ko",
      tgtLang: "en",
    });
    expect(builtInPastorsKo[1].content).toContain("나목사님 = Pastor Na");
    expect(builtInPastorsKo[1].content).toContain("토니목사님 = Pastor Tony");
    expect(builtInPastorsKo[1].content).not.toContain("\n- 목사님 = Pastor");
    const builtInPastorsEn = buildSermonTranslationMessages({
      text: "Pastor Na and Pastor Tony prayed together.",
      srcLang: "en",
      tgtLang: "ko",
    });
    expect(builtInPastorsEn[1].content).toContain("Pastor Na = 나목사님");
    expect(builtInPastorsEn[1].content).toContain("Pastor Tony = 토니목사님");
  });

  test("validates and caps imported glossary files at whole-line boundaries", () => {
    expect(parseImportedGlossaryText("# comment only\n   \n")).toEqual({
      ok: false,
    });
    expect(parseImportedGlossaryText("= invalid\nempty =")).toEqual({
      ok: false,
    });
    expect(
      parseImportedGlossaryText(
        "# Header\r\n은혜 = grace\r\n김목사님 = Pastor Kim\r\n",
      ),
    ).toEqual({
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
    expect(capped.text.split("\n").at(-1)).toMatch(
      /^교회용어\d{3} = Church Term \d+$/,
    );
  });

  test("applies conservative biblical/topic/notes-gated STT corrections without false positives", () => {
    const cases: Array<
      [
        input: string,
        lang: "ko" | "en",
        expected: string,
        topic?: string,
        notes?: string,
      ]
    > = [
      [
        "성령임과 여호아께 할레루야, 빌리보서와 대살로니가전서를 묵상합니다.",
        "ko",
        "성령님과 여호와께 할렐루야, 빌립보서와 데살로니가전서를 묵상합니다.",
      ],
      [
        "예수님의 보열로 죄사함을 받고 회계하며 구역 교재를 나누고 십일조와 현금을 드렸습니다.",
        "ko",
        "예수님의 보혈로 죄사함을 받고 회개하며 구역 교제를 나누고 십일조와 헌금을 드렸습니다.",
      ],
      [
        "여호아는 진정한 구언과 은애를 베푸십니다.",
        "ko",
        "여호와는 진정한 구원과 은혜를 베푸십니다.",
      ],
      [
        "스바니아 3장 17절 말씀입니다.",
        "ko",
        "스바냐 3장 17절 말씀입니다.",
        "스바냐 3장",
      ],
      [
        "갯세마네 동산에서 기도하셨습니다.",
        "ko",
        "겟세마네 동산에서 기도하셨습니다.",
        "",
        "이번 주 핵심 본문: 겟세마네 기도",
      ],
      [
        "Zacheus climbed a tree and we read Deutronomy.",
        "en",
        "Zacchaeus climbed a tree and we read Deuteronomy.",
        "",
        "Notes: Zacchaeus and Deuteronomy",
      ],
      // Negative guards: retail cash, accounting, textbooks, given name 은애, ungated rare names.
      [
        "예배 후 현금으로 점심을 결제했습니다.",
        "ko",
        "예배 후 현금으로 점심을 결제했습니다.",
      ],
      [
        "회계 감사 보고서와 기업 재무 장부를 검토했습니다.",
        "ko",
        "회계 감사 보고서와 기업 재무 장부를 검토했습니다.",
      ],
      [
        "학교 수업 교재를 준비했습니다.",
        "ko",
        "학교 수업 교재를 준비했습니다.",
      ],
      [
        "김은애 집사님께 감사드립니다.",
        "ko",
        "김은애 집사님께 감사드립니다.",
        "",
        "하나님의 은혜",
      ],
      ["스바니아 여행을 다녀왔습니다.", "ko", "스바니아 여행을 다녀왔습니다."],
    ];
    for (const [input, lang, expected, topic = "", notes = ""] of cases) {
      expect(
        applyConservativeSttCorrections(input, lang, "", topic, notes),
      ).toBe(expected);
    }
  });
});

describe("VadChunker sermon timing", () => {
  test("rejects short mic thumps and post-trim <0.45 s clips, and clamps overlap below hardMax", () => {
    const chunker = new VadChunker({ enableInterim: false });
    const events = [];
    for (let i = 0; i < 2; i++)
      events.push(...chunker.push(makeFrame(0.2), 0.2, 0.9));
    for (let i = 0; i < 35; i++)
      events.push(...chunker.push(makeFrame(0.001), 0.001, 0.05));
    expect(events.filter((e) => e.type === "utterance")).toHaveLength(0);

    // 6 voiced frames (192 ms) + 5 trail (160 ms) = 352 ms < 450 ms minimum after silence trim.
    const freshChunker = new VadChunker({ enableInterim: false });
    const shortEvents = [];
    for (let i = 0; i < 6; i++)
      shortEvents.push(...freshChunker.push(makeFrame(0.2), 0.2, 0.9));
    for (let i = 0; i < 22; i++)
      shortEvents.push(...freshChunker.push(makeFrame(0.001), 0.001, 0.05));
    expect(shortEvents.filter((e) => e.type === "utterance")).toHaveLength(0);

    // overlapMs >= hardMaxMs must clamp so utterance strictly shrinks on hard split.
    const clamped = new VadChunker({
      enableInterim: false,
      hardMaxMs: 2_000,
      overlapMs: 5_000,
    });
    const emitted: Float32Array[] = [];
    for (let i = 0; i < 63; i++) {
      const rms = i === 62 ? 0.1 : 0.2;
      for (const ev of clamped.push(makeFrame(rms), rms, 0.9)) {
        if (ev.type === "utterance") emitted.push(ev.audio);
      }
    }
    expect(emitted).toHaveLength(1);
    const tail = clamped.flush().find((e) => e.type === "utterance");
    expect(tail?.audio.length).toBeLessThan(emitted[0].length);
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

    // Custom interimIntervalMs and live updateOptions preserve active utterance buffer.
    const live = new VadChunker({ enableInterim: true });
    let interims = 0;
    for (let i = 0; i < 40; i++) {
      interims += live
        .push(makeFrame(0.2), 0.2, 0.9)
        .filter((e) => e.type === "interim").length;
    }
    expect(interims).toBe(0);
    live.updateOptions(LOCAL_VAD_OPTIONS);
    for (let i = 0; i < 6; i++) {
      interims += live
        .push(makeFrame(0.2), 0.2, 0.9)
        .filter((e) => e.type === "interim").length;
    }
    expect(interims).toBe(1);
    const tail = live.flush().find((e) => e.type === "utterance");
    expect(tail?.audio.length).toBe(46 * FRAME_SAMPLES);

    // Suppresses ghost duplicate utterance when speaker stops right after a hard split.
    const ghostGuard = new VadChunker({
      enableInterim: false,
      hardMaxMs: 2_000,
      overlapMs: 500,
    });
    const splitEvents = [];
    for (let i = 0; i < 63; i++) {
      const rms = i === 62 ? 0.1 : 0.2;
      splitEvents.push(...ghostGuard.push(makeFrame(rms), rms, 0.9));
    }
    expect(splitEvents.filter((e) => e.type === "utterance")).toHaveLength(1);
    const trailing = [];
    for (let i = 0; i < 25; i++) {
      trailing.push(...ghostGuard.push(makeFrame(0.001), 0.001, 0.05));
    }
    expect(trailing.filter((e) => e.type === "utterance")).toHaveLength(0);
  });
});

describe("native voice ranking", () => {
  test("filters novelty/Eloquence voices, prioritizes US male voices (local then cloud), and handles URI/multilingual male detection", () => {
    const fakeVoices = [
      { name: "Zarvox", lang: "en-US", localService: true },
      { name: "Eddy (English (US))", lang: "en-US", localService: true },
      { name: "Aman", lang: "en-IN", localService: true },
      {
        name: "Daniel (Enhanced)",
        lang: "en-GB",
        localService: true,
        default: true,
      },
      { name: "Daniel", lang: "en-GB", localService: true },
      {
        name: "Samantha (Enhanced)",
        lang: "en-US",
        localService: true,
        default: true,
      },
      {
        name: "Siri",
        voiceURI: "com.apple.ttsbundle.siri_female_en-US_compact",
        lang: "en-US",
        localService: true,
      },
      {
        name: "Siri Male",
        voiceURI: "com.apple.ttsbundle.siri_male_en-US_compact",
        lang: "en-US",
        localService: true,
      },
      { name: "Siri Voice 2", lang: "en-US", localService: true },
      { name: "Aaron", lang: "en-US", localService: true },
      { name: "Evan (Enhanced)", lang: "en-US", localService: true },
      {
        name: "English United States",
        voiceURI: "en-us-x-iom-local",
        lang: "en-US",
        localService: true,
      },
      {
        name: "Microsoft AndrewMultilingual Online (Natural) - English (United States)",
        lang: "en-US",
        localService: false,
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
      {
        name: "Microsoft InJoon Online (Natural) - Korean (Korea)",
        lang: "ko-KR",
        localService: false,
      },
      { name: "Minsu", lang: "ko-KR", localService: true },
    ];
    const rankedEn = rankNativeVoices(fakeVoices, "en");
    expect(rankedEn.map((v) => v.name)).toEqual([
      "Evan (Enhanced)",
      "Siri Male",
      "Siri Voice 2",
      "Aaron",
      "English United States",
      "Microsoft AndrewMultilingual Online (Natural) - English (United States)",
      "Daniel (Enhanced)",
      "Daniel",
      "Aman",
      "Samantha (Enhanced)",
      "Siri",
      "Google UK English Male",
      "Google US English",
      "Google UK English Female",
    ]);
    const rankedKo = rankNativeVoices(fakeVoices, "ko");
    expect(rankedKo.map((v) => v.name)).toEqual([
      "Minsu",
      "Microsoft InJoon Online (Natural) - Korean (Korea)",
      "Yuna",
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
    rawAudio: false,
    sermonTopic: "",
    sermonNotes: "",
    weeklyGlossary: "",
    glossary: "",
    localPreset: "auto",
    localSttUrl: "http://localhost:8081/v1",
    localSttModel: "cohere-transcribe-2.0",
    localTranslateUrl: "http://localhost:8080/v1",
    localTranslateModel: "",
    localTtsEnabled: true,
    localTtsUrl: "http://localhost:8082/v1",
    localTtsVoice: "M2",
    ...overrides,
  };
}

function makePipeline(
  callbacks: Partial<ConstructorParameters<typeof HostSpeechPipeline>[0]> = {},
  settingsOverrides: Partial<HostAiSettings> = {},
  clauseOpts?: ConstructorParameters<typeof HostSpeechPipeline>[1],
): HostSpeechPipeline {
  return new HostSpeechPipeline(
    {
      getSettings: () => makeSettings(settingsOverrides),
      onPublish: () => undefined,
      onLocalFailure: (ev) => {
        throw new Error(`Unexpected local failure: ${ev.detail}`);
      },
      onError: (msg) => {
        throw new Error(msg);
      },
      ...callbacks,
    },
    clauseOpts,
  );
}

describe("HostSpeechPipeline concurrent 3-stage flow", () => {
  test("buffers incomplete Korean SOV clauses, updates interim, stitches completion, flushes on direction switch & timeout", async () => {
    let callIdx = 0;
    const transcripts = [
      "오늘 우리가 하나님 앞에 나아갈 때에",
      "겸손한 마음으로 기도해야 합니다.",
      "사랑하는 성도 여러분,",
      "We give thanks to God.",
      "주님께서 우리에게.",
    ];
    const sttSpy = spyOn(sttClient, "transcribe").mockImplementation(() =>
      Promise.resolve({ text: transcripts[callIdx++] ?? "" }),
    );
    const interimSpy = spyOn(sttClient, "transcribeInterim").mockResolvedValue({
      text: "겸손한",
    });
    const parsePrompt = (
      messages: ReadonlyArray<{ role: string; content: string }>,
    ) => {
      const user = messages[1]?.content ?? "";
      const m = /Translate to (English|Korean):\n([\s\S]*)$/.exec(user);
      const tgt = m?.[1] === "Korean" ? "ko" : "en";
      const src = tgt === "ko" ? "en" : "ko";
      return {
        text: m?.[2] ?? "",
        src,
        tgt,
        hasContext: user.includes("Context (do not re-translate):"),
      };
    };
    const translatedInputs: Array<{ text: string; src: string; tgt: string }> =
      [];
    const translateSpy = spyOn(translateClient, "translate").mockImplementation(
      (messages) => {
        const { text, src, tgt } = parsePrompt(messages);
        translatedInputs.push({ text, src, tgt });
        return Promise.resolve({ text: `${tgt.toUpperCase()}:${text}` });
      },
    );
    const buffered: string[] = [];
    const published: string[] = [];
    const interimTexts: string[] = [];
    let waitBuffer!: () => void;
    let waitPub!: () => void;
    const nextBuffer = () => new Promise<void>((r) => (waitBuffer = r));
    const nextPub = () => new Promise<void>((r) => (waitPub = r));

    try {
      const pipeline = makePipeline(
        {
          onClauseBuffered: ({ sourceText }) => {
            buffered.push(sourceText);
            waitBuffer?.();
          },
          onPublish: (seg) => {
            published.push(seg.sourceText);
            waitPub?.();
          },
        },
        {},
        { clauseFlushTimeoutMs: 10, maxBufferedChunks: 2 },
      );

      let p = nextBuffer();
      pipeline.enqueueAudio(makeFrame(0.1), "ko-en", () => true);
      await p;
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

      p = nextPub();
      pipeline.enqueueAudio(makeFrame(0.1), "ko-en", () => true);
      await p;
      expect(published).toEqual([
        "오늘 우리가 하나님 앞에 나아갈 때에 겸손한 마음으로 기도해야 합니다.",
      ]);

      // Switching direction while a Korean clause is buffered flushes it under its original direction.
      p = nextBuffer();
      pipeline.enqueueAudio(makeFrame(0.1), "ko-en", () => true);
      await p;
      const pubSwitch = new Promise<void>((resolve) => {
        waitPub = () => {
          if (published.length >= 3) resolve();
        };
      });
      pipeline.enqueueAudio(makeFrame(0.1), "en-ko", () => true);
      await pubSwitch;
      expect(translatedInputs.slice(1, 3)).toEqual([
        { text: "사랑하는 성도 여러분,", src: "ko", tgt: "en" },
        { text: "We give thanks to God.", src: "en", tgt: "ko" },
      ]);

      // Incomplete final clause flushes automatically after safety timeout.
      p = nextPub();
      pipeline.enqueueAudio(makeFrame(0.1), "ko-en", () => true);
      await p;
      expect(published.at(-1)).toBe("주님께서 우리에게.");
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
      (messages) => {
        const text =
          /Translate to (?:English|Korean):\n([\s\S]*)$/.exec(
            messages[1]?.content ?? "",
          )?.[1] ?? "";
        return Promise.resolve({ text: `EN:${text}` });
      },
    );
    const published: string[] = [];
    let idleCount = 0;
    let waitBuffer!: () => void;
    let waitPub!: () => void;
    const nextBuffer = () => new Promise<void>((r) => (waitBuffer = r));
    const nextPub = () => new Promise<void>((r) => (waitPub = r));

    try {
      const pipeline = makePipeline(
        {
          onClauseBuffered: () => waitBuffer?.(),
          onPublish: (seg) => {
            published.push(seg.sourceText);
            waitPub?.();
          },
        },
        {},
        { clauseFlushTimeoutMs: 5_000, maxBufferedChunks: 2 },
      );

      let p = nextBuffer();
      pipeline.enqueueAudio(makeFrame(0.1), "ko-en", () => true);
      await p;
      p = nextPub();
      pipeline.enqueueAudio(makeFrame(0.1), "ko-en", () => true, true);
      pipeline.enqueueFlush(() => {
        idleCount += 1;
      });
      await p;
      expect(published).toEqual([
        "오늘 우리가 하나님 앞에 나아갈 때에 겸손한 마음으로 기도해야 합니다.",
      ]);
      expect(idleCount).toBe(0);

      p = nextPub();
      pipeline.enqueueAudio(makeFrame(0.1), "ko-en", () => true);
      pipeline.enqueueFlush(() => {
        idleCount += 1;
      });
      await p;
      expect(published.at(-1)).toBe("사랑하는 성도 여러분,");
      expect(idleCount).toBe(0);

      await new Promise<void>((resolve) => {
        pipeline.enqueueFlush(() => {
          idleCount += 1;
          resolve();
        });
      });
      expect(idleCount).toBe(1);
    } finally {
      sttSpy.mockRestore();
      translateSpy.mockRestore();
    }
  });

  test("ignores removed local LLM preset, resets booth voice to default on load, and omits it on save", () => {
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
      expect(loadHostAiSettings().localPreset).toBe("auto");
      expect(loadHostAiSettings().localTtsVoice).toBe("M2");
      store.set(
        "gnt-host-ai-settings-v3",
        JSON.stringify({
          mode: "local",
          localPreset: "invalid-preset",
          localSttModel: "whisper-large-v3",
          localLlmPreset: "translategemma-4b",
          localTtsVoice: "M3",
          sermonTopic: "Romans 10",
          glossary: "은혜교회 = Grace Church",
        }),
      );
      const loaded = loadHostAiSettings();
      expect(loaded.mode).toBe("local");
      expect(loaded.localPreset).toBe("auto");
      expect(loaded.localSttModel).toBe("cohere-transcribe-2.0");
      expect(loaded.sermonTopic).toBe("Romans 10");
      expect(loaded.sermonNotes).toBe("");
      expect(loaded.weeklyGlossary).toBe("");
      expect(loaded.glossary).toBe("은혜교회 = Grace Church");
      expect("localLlmPreset" in loaded).toBe(false);
      expect(loaded.localTtsEnabled).toBe(true);
      expect(loaded.localTtsUrl).toBe("http://localhost:8082/v1");
      expect(loaded.localTtsVoice).toBe("M2");

      saveHostAiSettings({
        ...loaded,
        localPreset: "best",
        localTtsEnabled: false,
        localTtsVoice: "M3",
      });
      const saved = JSON.parse(store.get("gnt-host-ai-settings-v3")!) as Record<
        string,
        unknown
      >;
      expect(saved.mode).toBe("local");
      expect(saved.localPreset).toBe("best");
      expect("localLlmPreset" in saved).toBe(false);
      expect("localTtsVoice" in saved).toBe(false);
      expect(saved.localTtsEnabled).toBe(false);
      const reloaded = loadHostAiSettings();
      expect(reloaded.localPreset).toBe("best");
      expect(reloaded.localTtsEnabled).toBe(false);
      expect(reloaded.localTtsVoice).toBe("M2");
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
    const pipeline = makePipeline(
      { onPublish: (seg) => published.push(seg.translatedText) },
      { mode: "local" },
    );
    await pipeline.sendManualText("하나님이 세상을 사랑하사", "ko-en");
    expect(published).toEqual(["For God so loved the world."]);
    expect(seenBody).not.toBeNull();
    expect("model" in seenBody!).toBe(false);
    expect(seenBody!.chat_template_kwargs).toEqual({ enable_thinking: false });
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
      (messages) => {
        translateCall += 1;
        const user = messages[1]?.content ?? "";
        const m = /Translate to (?:English|Korean):\n([\s\S]*)$/.exec(user);
        const ctxLen = user.includes("Context (do not re-translate):") ? 1 : 0;
        seenTranslateInputs.push({ text: m?.[1] ?? "", ctxLen });
        if (translateCall === 1) {
          return Promise.resolve({ text: "Grace and peace" });
        }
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

      const pipeline = makePipeline(
        {
          onTranslatingCancel: () => {
            cancelled += 1;
          },
          onPublish: (seg) => published.push(seg.translatedText),
          onLocalFailure: (ev) => failures.push(ev),
          onError: (msg) => {
            throw new Error(`Unexpected generic error: ${msg}`);
          },
        },
        { mode: "local" },
      );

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

      // Local STT invalid-URL and unreachable failures emit stage:"stt" without calling Browser STT.
      const sttFailDone = new Promise<void>((resolve) => {
        let count = 0;
        const sttPipe = makePipeline(
          {
            onLocalFailure: (ev) => {
              failures.push(ev);
              count += 1;
              if (count === 2) resolve();
            },
          },
          { mode: "local", localSttUrl: "http://example.com/v1" },
        );
        sttPipe.enqueueAudio(makeFrame(0.1), "ko-en", () => true);

        scenario = "unreachable";
        const sttNetPipe = makePipeline(
          {
            onLocalFailure: (ev) => {
              failures.push(ev);
              count += 1;
              if (count === 2) resolve();
            },
          },
          { mode: "local" },
        );
        sttNetPipe.enqueueAudio(makeFrame(0.1), "ko-en", () => true);
      });
      await sttFailDone;

      expect(sttSpy).not.toHaveBeenCalled();
      expect(translateSpy).not.toHaveBeenCalled();
      expect(published).toHaveLength(0);
      expect(cancelled).toBe(5);
      expect(failures.slice(0, 5)).toEqual([
        {
          stage: "translate",
          kind: "loading",
          loadingPhase: "downloading",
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
          detail: "Model not found",
        },
        {
          stage: "translate",
          kind: "empty",
          detail: "Empty translation response.",
        },
      ]);
      expect(
        failures.slice(5).map((f) => ({ stage: f.stage, kind: f.kind })),
      ).toEqual([
        { stage: "stt", kind: "invalid-url" },
        { stage: "stt", kind: "unreachable" },
      ]);
    } finally {
      sttSpy.mockRestore();
      translateSpy.mockRestore();
    }
  });

  test("clearPendingWork and queue overflow resolve dropped sendManualText cleanly", async () => {
    let releaseFirst!: () => void;
    const firstGate = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    const seen: string[] = [];
    const extractText = (messages: ReadonlyArray<{ content: string }>) =>
      /Translate to (?:English|Korean):\n([\s\S]*)$/.exec(
        messages[1]?.content ?? "",
      )?.[1] ?? "";
    const translateSpy = spyOn(translateClient, "translate").mockImplementation(
      async (messages) => {
        const text = extractText(messages);
        seen.push(text);
        if (seen.length === 1) await firstGate;
        return { text: `EN:${text}` };
      },
    );
    const published: string[] = [];

    try {
      const pipeline = makePipeline({
        onPublish: (seg) => published.push(seg.translatedText),
      });

      const first = pipeline.sendManualText("첫째", "ko-en");
      const second = pipeline.sendManualText("둘째", "ko-en");
      pipeline.clearPendingWork();
      releaseFirst();

      expect(await second).toBe(false);
      expect(await first).toBe(true);
      expect(seen).toEqual(["첫째"]);
      expect(published).toEqual(["EN:첫째"]);

      // Queue overflow past MAX_PENDING_TRANSLATE (4) drops oldest queued job and resolves its promise false.
      let releaseBlock!: () => void;
      const blockGate = new Promise<void>((r) => (releaseBlock = r));
      seen.length = 0;
      translateSpy.mockImplementation(async (messages) => {
        const text = extractText(messages);
        seen.push(text);
        if (text === "active") await blockGate;
        return { text: `EN:${text}` };
      });
      const active = pipeline.sendManualText("active", "ko-en");
      const queued = [
        pipeline.sendManualText("q1", "ko-en"),
        pipeline.sendManualText("q2", "ko-en"),
        pipeline.sendManualText("q3", "ko-en"),
        pipeline.sendManualText("q4", "ko-en"),
        pipeline.sendManualText("q5", "ko-en"),
      ];
      expect(await queued[0]).toBe(false);
      releaseBlock();
      expect(await active).toBe(true);
      expect(await Promise.all(queued.slice(1))).toEqual([
        true,
        true,
        true,
        true,
      ]);
      expect(seen).toEqual(["active", "q2", "q3", "q4", "q5"]);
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
      const pipeline = makePipeline({
        onPublish: (seg) => published.push(seg.translatedText),
      });
      const sent = await pipeline.sendManualText("은혜", "ko-en", () => active);
      expect(sent).toBe(false);
      expect(published).toHaveLength(0);
    } finally {
      translateSpy.mockRestore();
    }
  });

  test("discards stale local interim transcripts, enforces single in-flight interim, and recovers on error", async () => {
    const interimResolvers: Array<(res: Response) => void> = [];
    let sttCalls = 0;
    let failNextInterim = false;
    globalThis.fetch = ((input: string | Request) => {
      const url = typeof input === "string" ? input : input.url;
      if (url.endsWith("/audio/transcriptions")) {
        sttCalls += 1;
        if (failNextInterim) {
          failNextInterim = false;
          return Promise.reject(new TypeError("transient"));
        }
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

    const pipeline = makePipeline(
      { onPublish: () => publishedDone() },
      { mode: "local" },
    );

    // Second interim while first is in-flight is dropped (single in-flight); final audio invalidates stale interim.
    pipeline.enqueueInterim(
      makeFrame(0.1),
      "ko-en",
      () => true,
      (text) => interimTexts.push(text),
    );
    pipeline.enqueueInterim(
      makeFrame(0.1),
      "ko-en",
      () => true,
      (text) => interimTexts.push(text),
    );
    expect(sttCalls).toBe(1);

    pipeline.enqueueAudio(makeFrame(0.1), "ko-en", () => true);
    await publishedPromise;
    interimResolvers[0](Response.json({ text: "오래된 중간 자막" }));
    await flushMicrotasks();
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
    await flushMicrotasks();
    expect(interimTexts).toEqual([]);

    // Error on local interim resets interimInFlight so subsequent interims still run.
    failNextInterim = true;
    pipeline.enqueueInterim(
      makeFrame(0.1),
      "ko-en",
      () => true,
      (text) => interimTexts.push(text),
    );
    await flushMicrotasks();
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
    expect(interimTexts).toEqual(["은혜로 살아갑니다."]);
  });

  test("local mode streams SSE deltas without thinking tags, commits mid-speech sentences once, and splits completed clauses from trailing fragments", async () => {
    const encoder = new TextEncoder();
    let sseCancelled = 0;
    const makeSseResponse = (chunks: string[]) =>
      new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            for (const c of chunks) {
              controller.enqueue(
                encoder.encode(
                  `data: ${JSON.stringify({ choices: [{ delta: { content: c } }] })}\n\n`,
                ),
              );
            }
            controller.enqueue(encoder.encode("data: [DONE]\n\n"));
          },
          cancel() {
            sseCancelled += 1;
          },
        }),
        { headers: { "content-type": "text/event-stream; charset=utf-8" } },
      );

    let sttCall = 0;
    const sttTexts = [
      "오늘 하나님께서 우리에게 크신 은혜를 부어 주셨습니다. 그리고",
      "오늘 하나님께서 우리에게 크신 은혜를 부어 주셨습니다. 그리고 기도합시다.",
      "주님께 감사드립니다. 그러나",
      "우리는 믿습니다.",
    ];
    const translatedBodies: string[] = [];
    globalThis.fetch = ((input: string | Request, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.url;
      if (url.endsWith("/audio/transcriptions")) {
        return Promise.resolve(
          Response.json({ text: sttTexts[sttCall++] ?? "" }),
        );
      }
      if (url.endsWith("/chat/completions")) {
        const body = JSON.parse(
          typeof init?.body === "string" ? init.body : "{}",
        ) as {
          stream?: boolean;
          messages?: Array<{ content?: string }>;
        };
        expect(body.stream).toBe(true);
        translatedBodies.push(body.messages?.at(-1)?.content ?? "");
        const idx = translatedBodies.length;
        if (idx === 1) {
          return Promise.resolve(
            makeSseResponse([
              "<think>plan</think>",
              "Today God ",
              "poured out grace.",
            ]),
          );
        }
        return Promise.resolve(makeSseResponse([`Line ${idx}`]));
      }
      return Promise.resolve(Response.json({ data: [{ id: "gemma4" }] }));
    }) as unknown as typeof fetch;

    const deltas: string[] = [];
    const interimPreviews: string[] = [];
    const buffered: string[] = [];
    const published: Array<{ sourceText: string; translatedText: string }> = [];
    let waitPub!: () => void;
    const waitForPublishedCount = (n: number) =>
      new Promise<void>((resolve) => {
        if (published.length >= n) {
          resolve();
          return;
        }
        waitPub = () => {
          if (published.length >= n) resolve();
        };
      });

    const pipeline = makePipeline(
      {
        onClauseBuffered: ({ sourceText }) => buffered.push(sourceText),
        onTranslationDelta: ({ translatedText }) => deltas.push(translatedText),
        onPublish: (seg) => {
          published.push({
            sourceText: seg.sourceText,
            translatedText: seg.translatedText,
          });
          waitPub?.();
        },
      },
      { mode: "local" },
      { clauseFlushTimeoutMs: 5_000 },
    );

    // 1. Interim commits the finished first sentence and trims preview to "그리고".
    let p = waitForPublishedCount(1);
    pipeline.enqueueInterim(
      makeFrame(0.1),
      "ko-en",
      () => true,
      (text) => interimPreviews.push(text),
    );
    await p;
    expect(interimPreviews).toEqual(["그리고"]);
    expect(deltas).toEqual(["Today God"]);
    expect(published[0]).toEqual({
      sourceText: "오늘 하나님께서 우리에게 크신 은혜를 부어 주셨습니다.",
      translatedText: "Today God poured out grace.",
    });

    // 2. Final audio strips the already-committed first sentence (no duplication).
    p = waitForPublishedCount(2);
    pipeline.enqueueAudio(makeFrame(0.1), "ko-en", () => true);
    await p;
    expect(published[1].sourceText).toBe("그리고 기도합시다.");

    // 3. Final chunk ending mid-clause splits and publishes the completed sentence immediately while holding only the fragment.
    p = waitForPublishedCount(3);
    pipeline.enqueueAudio(makeFrame(0.1), "ko-en", () => true);
    await p;
    expect(published[2].sourceText).toBe("주님께 감사드립니다.");
    expect(buffered).toEqual(["그러나"]);

    p = waitForPublishedCount(4);
    pipeline.enqueueAudio(makeFrame(0.1), "ko-en", () => true);
    await p;
    expect(published[3].sourceText).toBe("그러나 우리는 믿습니다.");
    expect(sseCancelled).toBe(4);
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
    let errorListener: ((event: { message?: string }) => void) | null = null;
    let messageErrorListener: (() => void) | null = null;
    const posted: TestReq[] = [];
    let terminated = 0;
    let throwOnPost = false;
    const worker = {
      addEventListener(
        type: string,
        fn: (event: MessageEvent<TestRes>) => void,
      ) {
        if (type === "message") listener = fn;
        if (type === "error") {
          errorListener = fn as unknown as (event: {
            message?: string;
          }) => void;
        }
        if (type === "messageerror") {
          messageErrorListener = fn as unknown as () => void;
        }
      },
      postMessage(msg: TestReq) {
        if (throwOnPost) throw new Error("post failed");
        posted.push(msg);
      },
      terminate() {
        terminated += 1;
      },
    } as unknown as Worker;
    return {
      worker,
      posted,
      setThrowOnPost: (v: boolean) => {
        throwOnPost = v;
      },
      get terminated() {
        return terminated;
      },
      reply(msg: TestRes) {
        listener?.({ data: msg } as MessageEvent<TestRes>);
      },
      triggerError(message = "worker oom") {
        errorListener?.({ message });
      },
      triggerMessageError() {
        messageErrorListener?.();
      },
    };
  }

  test("preempts low jobs with high, supersedes older low, handles postMessage throw on terminateWhenIdle, and ignores stale worker replies", async () => {
    const workers: Array<ReturnType<typeof makeFakeWorker>> = [];
    const client = new WorkerRpcClient<TestReq, TestRes>(() => {
      const next = makeFakeWorker();
      workers.push(next);
      return next.worker;
    }, "Test");

    const first = client.call<{ text: string }>({ type: "work" }, "high");
    const low1 = client.call<{ text: string }>(
      { type: "interim" },
      "low",
      [],
      undefined,
      { dropValue: { text: "" } },
    );
    const low2 = client.call<{ text: string }>(
      { type: "interim" },
      "low",
      [],
      undefined,
      { dropValue: { text: "" } },
    );
    expect(await low1).toEqual({ text: "" }); // superseded by low2
    const high2 = client.call<{ text: string }>({ type: "work" }, "high");
    expect(await low2).toEqual({ text: "" }); // preempted by high2

    // Completing first pumps high2; postMessage throwing during terminateWhenIdle still terminates worker.
    client.terminateWhenIdle();
    workers[0].setThrowOnPost(true);
    workers[0].reply({
      id: workers[0].posted[0].id,
      ok: true,
      data: { text: "one" },
    });
    expect(await first).toEqual({ text: "one" });
    await expect(high2).rejects.toThrow("post failed");
    expect(workers[0].terminated).toBe(1);

    // Respawns cleanly; stale replies from old worker are ignored.
    const third = client.call<{ text: string }>({ type: "work" }, "high");
    expect(workers).toHaveLength(2);
    workers[0].reply({
      id: workers[1].posted[0].id,
      ok: true,
      data: { text: "stale" },
    });
    workers[1].reply({
      id: workers[1].posted[0].id,
      ok: true,
      data: { text: "fresh" },
    });
    expect(await third).toEqual({ text: "fresh" });
    client.terminateWhenIdle();
    expect(workers[1].terminated).toBe(1);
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

  test("terminates worker, invokes onCrash listeners, fails high jobs, resolves low jobs, and respawns on error/messageerror", async () => {
    const workers: Array<ReturnType<typeof makeFakeWorker>> = [];
    let crashes = 0;
    const client = new WorkerRpcClient<TestReq, TestRes>(() => {
      const next = makeFakeWorker();
      workers.push(next);
      return next.worker;
    }, "Test");
    const unsub = client.onCrash(() => {
      crashes += 1;
    });

    const inflight = client.call<{ text: string }>({ type: "work" }, "high");
    const queuedHigh = client.call<{ text: string }>({ type: "work" }, "high");
    const queuedLow = client.call<{ text: string }>(
      { type: "interim" },
      "low",
      [],
      undefined,
      { dropValue: { text: "" } },
    );
    workers[0].triggerError("WebGPU device lost");
    expect(workers[0].terminated).toBe(1);
    expect(crashes).toBe(1);
    await expect(inflight).rejects.toThrow("WebGPU device lost");
    await expect(queuedHigh).rejects.toThrow("WebGPU device lost");
    expect(await queuedLow).toEqual({ text: "" });

    const retry = client.call<{ text: string }>({ type: "work" }, "high");
    workers[1].triggerMessageError();
    expect(crashes).toBe(2);
    await expect(retry).rejects.toThrow("unreadable message");

    unsub();
    client.terminateNow();
  });
});

describe("VadAudioCapture & PcmDownsampleProcessor", () => {
  test("resamples 48 kHz -> 16 kHz across 128-sample quanta and fast-paths 16 kHz in PcmDownsampleProcessor", async () => {
    const prev = {
      AudioWorkletProcessor: (globalThis as Record<string, unknown>)
        .AudioWorkletProcessor,
      registerProcessor: (globalThis as Record<string, unknown>)
        .registerProcessor,
      sampleRate: (globalThis as Record<string, unknown>).sampleRate,
    };
    let Ctor:
      | (new () => {
          port: { postMessage: (msg: unknown) => void };
          process(inputs: Float32Array[][]): boolean;
        })
      | null = null;
    const posted: Array<{ type: string; samples: Float32Array; rms: number }> =
      [];

    Object.assign(globalThis, {
      AudioWorkletProcessor: class {
        port = {
          postMessage: (msg: {
            type: string;
            samples: Float32Array;
            rms: number;
          }) => posted.push(msg),
        };
      },
      registerProcessor: (_name: string, ctor: NonNullable<typeof Ctor>) => {
        Ctor = ctor;
      },
      sampleRate: 16_000,
    });

    try {
      await import("../src/client/workers/pcm-worklet.ts");
      expect(Ctor).not.toBeNull();

      // 16 kHz fast path: 4 × 128 = 512 samples -> 1 frame with exact RMS 0.5.
      const fast = new Ctor!();
      const q128 = new Float32Array(128).fill(0.5);
      for (let i = 0; i < 4; i++) fast.process([[q128]]);
      expect(posted).toHaveLength(1);
      expect(posted[0].samples).toHaveLength(512);
      expect(posted[0].rms).toBeCloseTo(0.5, 5);

      // 48 kHz decimation path: 12 × 128 = 1,536 input samples -> 512 output samples (3:1).
      posted.length = 0;
      (globalThis as Record<string, unknown>).sampleRate = 48_000;
      const dec = new Ctor!();
      const dc48 = new Float32Array(128).fill(0.25);
      for (let i = 0; i < 12; i++) dec.process([[dc48]]);
      expect(posted).toHaveLength(1);
      expect(posted[0].samples).toHaveLength(512);
      expect(posted[0].rms).toBeCloseTo(0.25, 2);

      // Stereo USB soundboard path: pulpit mic on Channel 2 (Channel 1 silent) still captures.
      posted.length = 0;
      (globalThis as Record<string, unknown>).sampleRate = 16_000;
      const stereo = new Ctor!();
      const silent = new Float32Array(128);
      const ch2 = new Float32Array(128).fill(0.6);
      for (let i = 0; i < 4; i++) stereo.process([[silent, ch2]]);
      expect(posted).toHaveLength(1);
      expect(posted[0].rms).toBeCloseTo(0.3, 5);
    } finally {
      Object.assign(globalThis, prev);
    }
  });

  test("releases tracks/AudioContext on mid-start stop or addModule failure and wires MessageChannel to VAD worker", async () => {
    const prev = {
      navigator: globalThis.navigator,
      AudioContext: globalThis.AudioContext,
      AudioWorkletNode: globalThis.AudioWorkletNode,
      Worker: globalThis.Worker,
      __PCM_WORKLET_URL__: (globalThis as Record<string, unknown>)
        .__PCM_WORKLET_URL__,
      __VAD_WORKER_URL__: (globalThis as Record<string, unknown>)
        .__VAD_WORKER_URL__,
    };
    let resolveGum!: (stream: MediaStream) => void;
    let failAddModule = false;
    let tracksStopped = 0;
    let contextsClosed = 0;
    let lastWorkletPosted: Array<{ type: string; port?: MessagePort }> = [];
    const vadPosted: Array<{ id?: number; type: string; port?: MessagePort }> =
      [];
    const vadMock: { onMessage: ((e: MessageEvent) => void) | null } = {
      onMessage: null,
    };

    const makeStream = () =>
      ({
        getTracks: () => [
          {
            onended: null,
            stop: () => {
              tracksStopped += 1;
            },
          },
        ],
      }) as unknown as MediaStream;

    Object.assign(globalThis, {
      __PCM_WORKLET_URL__: "/pcm-worklet.js",
      __VAD_WORKER_URL__: "/vad.worker.js",
      Worker: class {
        addEventListener(type: string, fn: (e: MessageEvent) => void) {
          if (type === "message") vadMock.onMessage = fn;
        }
        postMessage(msg: { id?: number; type: string; port?: MessagePort }) {
          vadPosted.push(msg);
          if (msg.type === "load" && msg.id !== undefined) {
            queueMicrotask(() =>
              vadMock.onMessage?.({
                data: { id: msg.id, ok: true, data: { ready: true } },
              } as MessageEvent),
            );
          } else if (msg.type === "flush" && msg.id !== undefined) {
            queueMicrotask(() =>
              vadMock.onMessage?.({
                data: { id: msg.id, ok: true, data: { flushed: true } },
              } as MessageEvent),
            );
          }
        }
        terminate() {}
      },
      navigator: {
        mediaDevices: {
          getUserMedia: () =>
            new Promise<MediaStream>((r) => {
              resolveGum = r;
            }),
        },
      },
      AudioContext: class {
        state = "running";
        sampleRate = 16_000;
        destination = {};
        onstatechange = null;
        audioWorklet = {
          addModule: () =>
            failAddModule
              ? Promise.reject(new Error("worklet failed"))
              : Promise.resolve(),
        };
        createMediaStreamSource = () => ({ connect: () => {} });
        createBiquadFilter = () => ({
          type: "",
          frequency: { value: 0 },
          Q: { value: 0 },
          channelCount: 0,
          channelCountMode: "",
          channelInterpretation: "",
          connect: () => {},
        });
        createGain = () => ({
          gain: { value: 1 },
          connect: () => {},
          disconnect: () => {},
        });
        resume = () => Promise.resolve();
        close = () => {
          contextsClosed += 1;
          return Promise.resolve();
        };
      },
      AudioWorkletNode: class {
        port = {
          onmessage: null as ((ev: MessageEvent) => void) | null,
          postMessage: (msg: { type: string; port?: MessagePort }) => {
            lastWorkletPosted.push(msg);
          },
        };
        connect() {}
        disconnect() {}
      },
    });

    try {
      const cap = new VadAudioCapture();
      // 1. stop() while getUserMedia is pending stops returned tracks cleanly without downloading VAD.
      const p1 = cap.start({
        onLevel: () => {},
        onInterim: () => {},
        onUtterance: () => {},
      });
      cap.stop();
      resolveGum(makeStream());
      await p1;
      expect(tracksStopped).toBe(1);
      expect(contextsClosed).toBe(0);
      expect(vadPosted).toHaveLength(0);

      // 2. addModule failure closes AudioContext and stops tracks without attaching VAD.
      failAddModule = true;
      const p2 = cap.start({
        onLevel: () => {},
        onInterim: () => {},
        onUtterance: () => {},
      });
      resolveGum(makeStream());
      await expect(p2).rejects.toThrow("worklet failed");
      expect(tracksStopped).toBe(2);
      expect(contextsClosed).toBe(1);

      // 3. Direct MessageChannel attached between worklet and VAD worker; chunks route cleanly.
      failAddModule = false;
      lastWorkletPosted = [];
      vadPosted.length = 0;
      const received: Float32Array[] = [];
      const p3 = cap.start({
        onLevel: () => {},
        onInterim: () => {},
        onUtterance: (audio) => received.push(audio),
      });
      resolveGum(makeStream());
      await p3;
      await flushMicrotasks();
      expect(lastWorkletPosted[0]?.type).toBe("attach-vad");
      expect(vadPosted.some((m) => m.type === "attach-pcm")).toBe(true);
      expect(vadPosted.some((m) => m.type === "load")).toBe(true);
      const chunk = makeFrame(0.2);
      vadMock.onMessage?.({
        data: { type: "chunk", eventType: "utterance", audio: chunk },
      } as MessageEvent);
      expect(received).toHaveLength(1);
      cap.stop();
      expect(vadPosted.some((m) => m.type === "detach-pcm")).toBe(true);
    } finally {
      terminateVad();
      Object.assign(globalThis, prev);
    }
  });

  test("preloadVad ignores aborted rejection after terminateVad and reload", async () => {
    const prev = {
      Worker: (globalThis as Record<string, unknown>).Worker,
      __VAD_WORKER_URL__: (globalThis as Record<string, unknown>)
        .__VAD_WORKER_URL__,
    };
    const workers: Array<{
      loadId?: number;
      onMessage?: (e: MessageEvent) => void;
    }> = [];
    Object.assign(globalThis, {
      __VAD_WORKER_URL__: "/vad.worker.js",
      Worker: class {
        private readonly slot: {
          loadId?: number;
          onMessage?: (e: MessageEvent) => void;
        } = {};
        constructor() {
          workers.push(this.slot);
        }
        addEventListener(type: string, fn: (e: MessageEvent) => void) {
          if (type === "message") this.slot.onMessage = fn;
        }
        postMessage(msg: { id?: number; type: string }) {
          if (msg.type === "load") this.slot.loadId = msg.id;
        }
        terminate() {}
      },
    });
    try {
      const p1 = preloadVad();
      terminateVad();
      const p2 = preloadVad();
      // Let worker 1's rejection settle before worker 2 responds.
      expect(await p1).toBe(false);
      await flushMicrotasks();
      const p3 = preloadVad();
      expect(workers).toHaveLength(2);
      workers[1].onMessage?.({
        data: { id: workers[1].loadId, ok: true, data: { ready: true } },
      } as MessageEvent);
      expect(await p2).toBe(true);
      expect(await p3).toBe(true);
      expect(await preloadVad()).toBe(true);
      expect(workers).toHaveLength(2);
    } finally {
      terminateVad();
      Object.assign(globalThis, prev);
    }
  });
});

describe("supertonic-tts helpers", () => {
  test("normalizes text with NFKD and language tags, chunks long inputs, and validates requests", () => {
    const ko = preprocessSupertonicText("은혜와 평강", "ko");
    expect(ko.startsWith("<ko>")).toBe(true);
    expect(ko.endsWith(".</ko>")).toBe(true);
    expect(ko).toBe(`<ko>${"은혜와 평강".normalize("NFKD")}.</ko>`);
    expect(preprocessSupertonicText("Grace — peace! e.g., amen 🙏", "en")).toBe(
      "<en>Grace - peace! for example, amen.</en>",
    );
    expect(preprocessSupertonicText("   ", "en")).toBe("");

    const chunks = chunkSupertonicText(
      "First sentence. " + "word ".repeat(80) + "End.",
      "en",
    );
    expect(chunks.length).toBeGreaterThan(1);
    for (const chunk of chunks) {
      expect(chunk.length).toBeLessThanOrEqual(300);
    }

    expect(validateSpeechRequest({ input: "Grace" })).toEqual({
      input: "Grace",
      voice: "M2",
      lang: "en",
      speed: 1.05,
    });
    expect(
      validateSpeechRequest({
        input: "은혜",
        voice: "M5",
        lang: "ko",
        speed: 3,
      }),
    ).toEqual({
      input: "은혜",
      voice: "M5",
      lang: "ko",
      speed: 1.5,
    });
    expect(validateSpeechRequest({ input: "" })).toBeNull();
    expect(validateSpeechRequest({ input: "hi", voice: "invalid" })).toBeNull();
    expect(validateSpeechRequest({ input: "hi", lang: "fr" })).toBeNull();
    expect(
      validateSpeechRequest({ input: "hi", speed: Number.NaN }),
    ).toBeNull();
  });

  test("handles loading 503, chunked UTF-8 413 body cap, queue 429 cap, and aborted request skip", async () => {
    let engine: Pick<SupertonicEngine, "sampleRate" | "synthesize"> | null =
      null;
    let releaseFirst!: () => void;
    let synthCalls = 0;
    const handler = createSupertonicHandler(() => engine, {
      maxPending: 2,
    });

    const speechReq = (body: string, signal?: AbortSignal) =>
      new Request("http://127.0.0.1:8082/v1/audio/speech", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body,
        signal,
      });

    expect(
      (await handler(new Request("http://127.0.0.1:8082/health"))).status,
    ).toBe(503);
    expect(
      (await handler(speechReq(JSON.stringify({ input: "Grace" })))).status,
    ).toBe(503);

    engine = {
      sampleRate: 24_000,
      synthesize: async () => {
        synthCalls += 1;
        if (synthCalls === 1) {
          await new Promise<void>((resolve) => {
            releaseFirst = resolve;
          });
        }
        return new Float32Array([0.1, -0.1]);
      },
    };

    // 6,000 Korean chars is 6,000 UTF-16 units (<16 KB) but ~18,000 UTF-8 bytes (>16 KB).
    const chunkedOversized = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(
          new TextEncoder().encode(
            JSON.stringify({ input: "가".repeat(6_000) }),
          ),
        );
        controller.close();
      },
    });
    const oversizedRes = await handler(
      new Request("http://127.0.0.1:8082/v1/audio/speech", {
        method: "POST",
        body: chunkedOversized,
      }),
    );
    expect(oversizedRes.status).toBe(413);

    const p1 = handler(speechReq(JSON.stringify({ input: "First" })));
    const abort2 = new AbortController();
    const p2 = handler(
      speechReq(JSON.stringify({ input: "Second" }), abort2.signal),
    );
    const fullRes = await handler(
      speechReq(JSON.stringify({ input: "Third" })),
    );
    expect(fullRes.status).toBe(429);
    expect(fullRes.headers.get("retry-after")).toBe("1");

    abort2.abort();
    releaseFirst();
    const [r1, r2] = await Promise.all([p1, p2]);
    expect(r1.status).toBe(200);
    expect(r1.headers.get("content-type")).toBe("audio/wav");
    expect(r1.headers.get("x-audio-codec")).toBeNull();
    expect(r2.status).toBe(499);
    expect(synthCalls).toBe(1);
  });

  test("returns valid loopback WAV, encodes via synthesizeLocalSpeech, passes through MP4, and builds valid MP4 boxes", async () => {
    const handler = createSupertonicHandler(() => ({
      sampleRate: 44_100,
      synthesize: () => Promise.resolve(new Float32Array(4_410).fill(0.1)),
    }));
    const wavRes = await handler(
      new Request("http://127.0.0.1:8082/v1/audio/speech", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ input: "First sentence" }),
      }),
    );
    expect(wavRes.status).toBe(200);
    expect(wavRes.headers.get("content-type")).toBe("audio/wav");
    const wavBuf = await wavRes.arrayBuffer();
    const parsed = decodeWavMonoWithRate(wavBuf);
    expect(parsed?.sampleRate).toBe(44_100);
    expect(parsed?.samples).toHaveLength(4_410);

    const prevFetch = globalThis.fetch;
    try {
      globalThis.fetch = (() =>
        Promise.resolve(
          new Response(wavBuf, {
            status: 200,
            headers: { "content-type": "audio/wav" },
          }),
        )) as unknown as typeof fetch;
      const encoded = await synthesizeLocalSpeech({
        text: "Grace",
        lang: "en",
        voice: "M2",
        baseUrl: "http://127.0.0.1:8082/v1",
      });
      expect(encoded.codec).toBe("wav");
      expect(decodeWavMonoWithRate(encoded.bytes.buffer)?.sampleRate).toBe(
        16_000,
      );

      const rawMp4 = new Uint8Array([0, 0, 0, 24, 0x66, 0x74, 0x79, 0x70]);
      globalThis.fetch = (() =>
        Promise.resolve(
          new Response(rawMp4, {
            status: 200,
            headers: { "content-type": "audio/mp4" },
          }),
        )) as unknown as typeof fetch;
      const passthrough = await synthesizeLocalSpeech({
        text: "Grace",
        lang: "en",
        voice: "M2",
        baseUrl: "http://127.0.0.1:8082/v1",
      });
      expect(passthrough.codec).toBe("mp4");
      expect(passthrough.bytes).toEqual(rawMp4);

      globalThis.fetch = (() =>
        Promise.resolve(
          new Response(new Uint8Array([1, 2, 3, 4]), {
            status: 200,
            headers: { "content-type": "audio/wav" },
          }),
        )) as unknown as typeof fetch;
      await expect(
        synthesizeLocalSpeech({
          text: "Grace",
          lang: "en",
          voice: "M2",
          baseUrl: "http://127.0.0.1:8082/v1",
        }),
      ).rejects.toThrow("Invalid local WAV audio.");
    } finally {
      globalThis.fetch = prevFetch;
    }

    const frame = new Uint8Array([0x21, 0x10, 0x05, 0x00, 0xa0]);
    const mp4 = muxAacToMp4({ frames: [frame], sampleRate: 24_000 });
    const view = new DataView(mp4.buffer);
    const readFourCc = (offset: number) =>
      String.fromCharCode(
        mp4[offset],
        mp4[offset + 1],
        mp4[offset + 2],
        mp4[offset + 3],
      );
    const ftypSize = view.getUint32(0, false);
    expect(readFourCc(4)).toBe("ftyp");
    const moovSize = view.getUint32(ftypSize, false);
    expect(readFourCc(ftypSize + 4)).toBe("moov");
    const mdatOffset = ftypSize + moovSize;
    expect(readFourCc(mdatOffset + 4)).toBe("mdat");
    expect(mp4.subarray(mdatOffset + 8)).toEqual(frame);
    const latin1 = new TextDecoder("latin1").decode(mp4);
    expect(latin1).toContain("esds");
    expect(latin1).toContain("stco");
  });

  test("aborts stale local interim STT on final utterance, skips when busy, and forwards WorkerRpcClient deltas", async () => {
    const prevFetch = globalThis.fetch;
    const interimSignals: AbortSignal[] = [];
    let sttCalls = 0;
    globalThis.fetch = ((url: string | URL | Request, init?: RequestInit) => {
      const target =
        typeof url === "string" ? url : url instanceof URL ? url.href : url.url;
      if (target.includes("/audio/transcriptions")) {
        sttCalls += 1;
        if (init?.signal) interimSignals.push(init.signal);
        return new Promise<Response>((resolve, reject) => {
          init?.signal?.addEventListener("abort", () =>
            reject(new DOMException("Aborted", "AbortError")),
          );
          if (sttCalls >= 2) {
            resolve(Response.json({ text: "Final line." }));
          }
        });
      }
      return prevFetch(url, init);
    }) as typeof fetch;

    try {
      const pipeline = new HostSpeechPipeline({
        getSettings: () => ({
          ...loadHostAiSettings(),
          mode: "local",
          localSttUrl: "http://localhost:8081/v1",
          localTranslateUrl: "http://localhost:8080/v1",
        }),
        onPublish: () => {},
        onLocalFailure: () => {},
        onError: () => {},
      });
      pipeline.enqueueInterim(
        makeFrame(0.1),
        "ko-en",
        () => true,
        () => {},
      );
      expect(interimSignals).toHaveLength(1);
      expect(interimSignals[0].aborted).toBe(false);
      pipeline.enqueueAudio(makeFrame(0.1), "ko-en", () => true);
      expect(interimSignals[0].aborted).toBe(true);
      // While final STT is queued/running, another interim is skipped.
      pipeline.enqueueInterim(
        makeFrame(0.1),
        "ko-en",
        () => true,
        () => {},
      );
      expect(sttCalls).toBe(2);
      pipeline.clearPendingWork();
    } finally {
      globalThis.fetch = prevFetch;
    }

    let listener: ((ev: MessageEvent<unknown>) => void) | null = null;
    const client = new WorkerRpcClient<{ id: number; type: "translate" }>(
      () =>
        ({
          addEventListener: (
            type: string,
            cb: (ev: MessageEvent<unknown>) => void,
          ) => {
            if (type === "message") listener = cb;
          },
          postMessage: (msg: { id: number }) => {
            queueMicrotask(() => {
              listener?.({
                data: { type: "delta", id: msg.id, text: "Grace" },
              } as MessageEvent<unknown>);
              listener?.({
                data: { type: "delta", id: msg.id, text: "Grace and peace." },
              } as MessageEvent<unknown>);
              listener?.({
                data: {
                  id: msg.id,
                  ok: true,
                  data: { text: "Grace and peace." },
                },
              } as MessageEvent<unknown>);
            });
          },
          terminate: () => {},
        }) as unknown as Worker,
      "TestTranslate",
    );
    const deltas: string[] = [];
    const res = await client.call<{ text: string }>(
      { type: "translate" },
      "high",
      [],
      (text) => deltas.push(text),
    );
    expect(deltas).toEqual(["Grace", "Grace and peace."]);
    expect(res).toEqual({ text: "Grace and peace." });
  });

  test("keeps health/models ready while sleeping, wakes once on concurrent speech, and disposes sessions once", async () => {
    let loadedEngine: Pick<
      SupertonicEngine,
      "sampleRate" | "synthesize"
    > | null = null;
    let wakeCalls = 0;
    let synthCalls = 0;
    const busyEvents: boolean[] = [];

    const handler = createSupertonicHandler(() => loadedEngine, {
      isReady: () => true,
      onBusyChange: (busy) => busyEvents.push(busy),
      ensureEngine: async () => {
        wakeCalls += 1;
        await Bun.sleep(10);
        loadedEngine = {
          sampleRate: 24_000,
          synthesize: () => {
            synthCalls += 1;
            return Promise.resolve(new Float32Array([0.1, -0.1]));
          },
        };
        return loadedEngine;
      },
    });

    const health = await handler(new Request("http://127.0.0.1:8082/health"));
    expect(health.status).toBe(200);
    expect(await health.json()).toEqual({ ok: true, sleeping: true });
    const models = await handler(
      new Request("http://127.0.0.1:8082/v1/models"),
    );
    expect(models.status).toBe(200);
    expect(wakeCalls).toBe(0);

    const speechReq = (input: string) =>
      new Request("http://127.0.0.1:8082/v1/audio/speech", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ input }),
      });
    const [r1, r2] = await Promise.all([
      handler(speechReq("First")),
      handler(speechReq("Second")),
    ]);
    expect(r1.status).toBe(200);
    expect(r2.status).toBe(200);
    expect(wakeCalls).toBe(1);
    expect(synthCalls).toBe(2);
    expect(busyEvents).toEqual([true, false]);

    const awakeHealth = await handler(
      new Request("http://127.0.0.1:8082/health"),
    );
    expect(await awakeHealth.json()).toEqual({ ok: true });

    let disposedTensors = 0;
    let releasedSessions = 0;
    class FakeTensor {
      readonly data: Float32Array | BigInt64Array;
      constructor(
        _type: "float32" | "int64",
        data: Float32Array | BigInt64Array,
        _dims: readonly number[],
      ) {
        this.data = data;
      }
      dispose() {
        disposedTensors += 1;
      }
    }
    const fakeSession = () => ({
      run: () => Promise.resolve({}),
      release: () => {
        releasedSessions += 1;
        return Promise.resolve();
      },
    });
    const engine = createSupertonicEngine<FakeTensor>({
      Tensor: FakeTensor,
      sessions: {
        dp: fakeSession(),
        textEnc: fakeSession(),
        vectorEst: fakeSession(),
        vocoder: fakeSession(),
      },
      config: {
        ae: { sample_rate: 24_000, base_chunk_size: 512 },
        ttl: { chunk_compress_factor: 6, latent_dim: 24 },
      },
      indexer: [],
      loadVoiceStyle: () =>
        Promise.resolve({
          style_ttl: { dims: [1, 1], data: [[0]] },
          style_dp: { dims: [1, 1], data: [[0]] },
        }),
      steps: 2,
    });
    await engine.dispose();
    await engine.dispose();
    // 1 totalStepTensor + 2 stepTensors = 3 tensors; 4 sessions released once.
    expect(disposedTensors).toBe(3);
    expect(releasedSessions).toBe(4);
  });
});

describe("pipeline hardening and booth controllers", () => {
  test("VadFrameQueue sheds backlog to RMS fallback, resets once per burst, and drains cleanly after reset", async () => {
    const seen: Array<{ id: number; busy: boolean }> = [];
    let busySkips = 0;
    let releaseFirst!: () => void;
    let firstGate = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    const queue = new VadFrameQueue({
      busyThreshold: 2,
      onBusySkip: () => {
        busySkips += 1;
      },
      onFrame: async ({ rms }, busy) => {
        const id = Math.round(rms * 100);
        seen.push({ id, busy });
        if (id === 1) await firstGate;
      },
    });

    queue.push({ samples: makeFrame(0.01), rms: 0.01 });
    queue.push({ samples: makeFrame(0.02), rms: 0.02 });
    queue.push({ samples: makeFrame(0.03), rms: 0.03 });
    queue.push({ samples: makeFrame(0.04), rms: 0.04 });
    releaseFirst();
    await queue.drain();

    // Frame 1 runs normally; frames 2 & 3 see backlog >= 2 (one burst reset); frame 4 resumes normal scoring.
    expect(seen).toEqual([
      { id: 1, busy: false },
      { id: 2, busy: true },
      { id: 3, busy: true },
      { id: 4, busy: false },
    ]);
    expect(busySkips).toBe(1);

    // reset() cancels queued frames without emitting them during drain().
    firstGate = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    seen.length = 0;
    queue.push({ samples: makeFrame(0.01), rms: 0.01 });
    queue.push({ samples: makeFrame(0.05), rms: 0.05 });
    queue.reset();
    releaseFirst();
    await queue.drain();
    expect(seen).toEqual([{ id: 1, busy: false }]);
  });

  test("WorkerRpcClient crashes wedged workers on timeout only when crashOnTimeout is set", async () => {
    type Req = { id: number; type: "work" };
    type Res =
      | { id: number; ok: true; data: string }
      | { id: number; ok: false; error: string };
    const makeWorker = () => {
      let terminated = 0;
      let onMsg: ((ev: MessageEvent<Res>) => void) | null = null;
      const posted: Req[] = [];
      return {
        posted,
        get terminated() {
          return terminated;
        },
        reply(msg: Res) {
          onMsg?.({ data: msg } as MessageEvent<Res>);
        },
        worker: {
          addEventListener(type: string, fn: (ev: MessageEvent<Res>) => void) {
            if (type === "message") onMsg = fn;
          },
          postMessage(msg: Req) {
            posted.push(msg);
          },
          terminate() {
            terminated += 1;
          },
        } as unknown as Worker,
      };
    };

    const workers: Array<ReturnType<typeof makeWorker>> = [];
    let crashes = 0;
    const rpc = new WorkerRpcClient<Req, Res>(() => {
      const next = makeWorker();
      workers.push(next);
      return next.worker;
    }, "TimeoutTest");
    rpc.onCrash(() => {
      crashes += 1;
    });

    // Non-fatal timeout keeps worker alive and pumps queued job.
    const soft = rpc.call<string>({ type: "work" }, "high", [], undefined, {
      timeoutMs: 15,
    });
    const afterSoft = rpc.call<string>({ type: "work" }, "high");
    await expect(soft).rejects.toThrow("timed out");
    expect(workers[0].terminated).toBe(0);
    expect(crashes).toBe(0);
    workers[0].reply({ id: workers[0].posted[1].id, ok: true, data: "ok" });
    expect(await afterSoft).toBe("ok");

    // Fatal timeout terminates wedged worker, invokes onCrash, and rejects queued high job.
    const hard = rpc.call<string>({ type: "work" }, "high", [], undefined, {
      timeoutMs: 15,
      crashOnTimeout: true,
    });
    const queued = rpc.call<string>({ type: "work" }, "high");
    await expect(hard).rejects.toThrow("timed out");
    await expect(queued).rejects.toThrow("timed out");
    expect(workers[0].terminated).toBe(1);
    expect(crashes).toBe(1);
  });

  test("clearPendingWork aborts in-flight local STT and translation finals without emitting local failure", async () => {
    const prevFetch = globalThis.fetch;
    const aborts: string[] = [];
    const failures: LocalFailureEvent[] = [];
    let mode: "hang-stt" | "hang-mt" = "hang-stt";

    globalThis.fetch = ((input: string | Request, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.url;
      if (url.endsWith("/audio/transcriptions") && mode === "hang-stt") {
        return new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => {
            aborts.push("stt");
            reject(new DOMException("Aborted", "AbortError"));
          });
        });
      }
      if (url.endsWith("/chat/completions") && mode === "hang-mt") {
        return new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => {
            aborts.push("mt");
            reject(new DOMException("Aborted", "AbortError"));
          });
        });
      }
      return Promise.resolve(Response.json({ text: "은혜입니다." }));
    }) as unknown as typeof fetch;

    try {
      const pipeline = makePipeline(
        { onLocalFailure: (ev) => failures.push(ev) },
        { mode: "local" },
      );

      pipeline.enqueueAudio(makeFrame(0.1), "ko-en", () => true);
      await flushMicrotasks();
      pipeline.clearPendingWork();
      await flushMicrotasks();

      mode = "hang-mt";
      const manual = pipeline.sendManualText("은혜입니다.", "ko-en");
      await flushMicrotasks();
      pipeline.clearPendingWork();
      expect(await manual).toBe(false);

      expect(aborts).toEqual(["stt", "mt"]);
      expect(failures).toHaveLength(0);
    } finally {
      globalThis.fetch = prevFetch;
    }
  });

  test("Browser WebGPU commits completed sentences mid-speech only when translator is idle and strips them on final", async () => {
    let releaseMt!: () => void;
    const mtGate = new Promise<void>((resolve) => {
      releaseMt = resolve;
    });
    const interimSpy = spyOn(sttClient, "transcribeInterim").mockResolvedValue({
      text: "오늘 하나님께서 우리에게 크신 은혜를 부어 주셨습니다. 그리고",
    });
    const sttSpy = spyOn(sttClient, "transcribe").mockResolvedValue({
      text: "오늘 하나님께서 우리에게 크신 은혜를 부어 주셨습니다. 그리고 기도합시다.",
    });
    const translated: string[] = [];
    const translateSpy = spyOn(translateClient, "translate").mockImplementation(
      async (messages) => {
        const text =
          /Translate to (?:English|Korean):\n([\s\S]*)$/.exec(
            messages[1]?.content ?? "",
          )?.[1] ?? "";
        translated.push(text);
        if (text === "busy") await mtGate;
        return { text: `EN:${text}` };
      },
    );
    const previews: string[] = [];
    const published: string[] = [];
    let waitPub!: () => void;
    const nextPub = (n: number) =>
      new Promise<void>((resolve) => {
        if (published.length >= n) {
          resolve();
          return;
        }
        waitPub = () => {
          if (published.length >= n) resolve();
        };
      });

    try {
      const pipeline = makePipeline({
        onPublish: (seg) => {
          published.push(seg.sourceText);
          waitPub?.();
        },
      });

      // While translator is busy, Browser interim stays preview-only.
      const busyManual = pipeline.sendManualText("busy", "ko-en");
      await new Promise<void>((resolve) => {
        pipeline.enqueueInterim(
          makeFrame(0.1),
          "ko-en",
          () => true,
          (text) => {
            previews.push(text);
            resolve();
          },
        );
      });
      expect(previews).toEqual([
        "오늘 하나님께서 우리에게 크신 은혜를 부어 주셨습니다. 그리고",
      ]);
      releaseMt();
      await busyManual;

      // Once idle, Browser commits the completed sentence mid-speech and strips it on final.
      previews.length = 0;
      let p = nextPub(2);
      pipeline.enqueueInterim(
        makeFrame(0.1),
        "ko-en",
        () => true,
        (text) => previews.push(text),
      );
      await p;
      expect(previews).toEqual(["그리고"]);
      expect(published[1]).toBe(
        "오늘 하나님께서 우리에게 크신 은혜를 부어 주셨습니다.",
      );

      p = nextPub(3);
      pipeline.enqueueAudio(makeFrame(0.1), "ko-en", () => true);
      await p;
      expect(published[2]).toBe("그리고 기도합시다.");
    } finally {
      interimSpy.mockRestore();
      sttSpy.mockRestore();
      translateSpy.mockRestore();
    }
  });

  test("BoothVoiceDispatcher enforces cap-4 overflow, skips zero listeners, aborts on clear, and clears warning on recovery", async () => {
    let listeners = 1;
    let active = true;
    const warnings: Array<string | null> = [];
    const sentIds: string[] = [];
    let localFailures = 0;
    let failId = "";
    let releaseFirst!: () => void;
    const firstGate = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    let aborted = 0;

    const dispatcher = new BoothVoiceDispatcher({
      isActive: () => active,
      getListenerCount: () => listeners,
      sendBinary: (frame) => {
        const decoded = decodeAudioFrame(frame);
        if (decoded) sentIds.push(decoded.segmentId);
        return true;
      },
      onWarning: (msg) => warnings.push(msg),
      onLocalFailure: () => {
        localFailures += 1;
      },
      synthesizeBrowser: async (text) => {
        if (text === "s0") await firstGate;
        if (text === failId) {
          failId = "";
          throw new Error("synth error");
        }
        return { bytes: new Uint8Array([1, 2, 3]), codec: "mp4" };
      },
      synthesizeLocal: ({ signal }) =>
        new Promise((_resolve, reject) => {
          signal?.addEventListener("abort", () => {
            aborted += 1;
            reject(new DOMException("Aborted", "AbortError"));
          });
        }),
    });

    const job = (id: string, mode: "browser" | "local" = "browser") => ({
      id,
      mode,
      text: id,
      lang: "en" as const,
      voice: "M2" as const,
      baseUrl: "http://localhost:8082/v1",
    });

    // Overflow past 4 pending drops s1 with warning.
    dispatcher.enqueue(job("s0"));
    dispatcher.enqueue(job("s1"));
    dispatcher.enqueue(job("s2"));
    dispatcher.enqueue(job("s3"));
    dispatcher.enqueue(job("s4"));
    dispatcher.enqueue(job("s5"));
    failId = "s2";
    releaseFirst();
    await new Promise((r) => setTimeout(r, 10));
    expect(sentIds).toEqual(["s0", "s3", "s4", "s5"]);
    expect(warnings.some((w) => w?.includes("skipped an older line"))).toBe(
      true,
    );
    expect(warnings.some((w) => w?.includes("synth error"))).toBe(true);
    expect(warnings.at(-1)).toBeNull();

    // Zero listeners skips synthesis silently.
    listeners = 0;
    dispatcher.enqueue(job("skip"));
    await flushMicrotasks();
    expect(sentIds).not.toContain("skip");

    // clear() aborts active local synthesis without warning or local failure callback.
    listeners = 1;
    warnings.length = 0;
    dispatcher.enqueue(job("local-1", "local"));
    await flushMicrotasks();
    dispatcher.clear();
    await flushMicrotasks();
    expect(aborted).toBe(1);
    expect(localFailures).toBe(0);
    expect(warnings).toEqual([]);
    active = false;
  });

  test("InterimCaptionController restores pending listening on segment echo and cleans up cancel/flush", () => {
    let current: InterimState | null = null;
    const sent: Array<{ sourceText: string; translatedText: string }> = [];
    let empties = 0;
    const ctrl = new InterimCaptionController({
      setInterim: (next) => {
        current = typeof next === "function" ? next(current) : next;
      },
      sendInterim: (msg) =>
        sent.push({
          sourceText: msg.sourceText,
          translatedText: msg.translatedText,
        }),
      sendEmptyInterim: () => {
        empties += 1;
      },
    });

    // Translating holds incoming listening interim until matching segment echo restores it.
    ctrl.onListening("ko", "en", "첫 문장");
    expect(current).toMatchObject({
      sourceText: "첫 문장",
      stage: "listening",
    });
    ctrl.onTranslating("ko", "en", "첫 문장");
    ctrl.onTranslationDelta("ko", "en", "첫 문장", "First");
    ctrl.onListening("ko", "en", "둘째 문장");
    expect(current).toMatchObject({
      translatedText: "First",
      stage: "translating",
    });
    ctrl.onPublish("seg-1", true);
    expect(sent.at(-1)).toEqual({
      sourceText: "둘째 문장",
      translatedText: "",
    });
    ctrl.onSegmentEcho("seg-1");
    expect(current).toMatchObject({
      sourceText: "둘째 문장",
      stage: "listening",
    });

    // Mic flush idle clears dangling listening interim; cancel clears active translation.
    ctrl.onStopMic(true);
    ctrl.onMicFlushIdle();
    expect(current).toBeNull();
    expect(empties).toBe(1);

    ctrl.onTranslating("ko", "en", "셋째");
    ctrl.onTranslationDelta("ko", "en", "셋째", "Third");
    ctrl.onTranslatingCancel();
    expect(current).toBeNull();
    expect(empties).toBe(2);
  });
});
