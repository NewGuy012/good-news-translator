import { describe, expect, test } from "bun:test";
import { formatTranscript } from "../src/client/lib/transcript-export.ts";
import {
  MAX_AUDIO_FRAME_BYTES,
  MAX_FRAME_BYTES,
  MAX_ID_LENGTH,
  MAX_TEXT_LENGTH,
  MAX_VALID_TS_MS,
  audioCodecToMime,
  decodeAudioFrame,
  encodeAudioFrame,
  generateRoomId,
  hashHostToken,
  isHexHash,
  isLang,
  normalizeRoomId,
  parseClientMessage,
  resolveDirection,
  timingSafeEqual,
} from "../src/shared/protocol.ts";

function publishFrame(overrides: Record<string, unknown> = {}): string {
  return JSON.stringify({
    type: "publish",
    id: "seg-1",
    srcLang: "en",
    tgtLang: "ko",
    sourceText: "hello",
    translatedText: "안녕",
    ...overrides,
  });
}

describe("protocol", () => {
  test("normalizes valid room slugs and rejects invalid ones", () => {
    expect(normalizeRoomId("  Sunday-AM ")).toBe("sunday-am");
    expect(normalizeRoomId("a")).toBeNull();
    expect(normalizeRoomId("-sunday")).toBeNull();
    expect(normalizeRoomId("sunday/room")).toBeNull();
    expect(normalizeRoomId("a".repeat(33))).toBeNull();
    expect(normalizeRoomId(generateRoomId())).not.toBeNull();
  });

  test("resolves explicit directions and validates language codes", () => {
    expect(resolveDirection("ko-en")).toEqual({
      srcLang: "ko",
      tgtLang: "en",
    });
    expect(resolveDirection("en-ko")).toEqual({
      srcLang: "en",
      tgtLang: "ko",
    });
    expect(isLang("ko")).toBe(true);
    expect(isLang("en")).toBe(true);
    expect(isLang("toString")).toBe(false);
    expect(isLang("fr")).toBe(false);
  });

  test("hashes host tokens deterministically, validates hex format, and compares in constant time", async () => {
    const a = await hashHostToken("sunday", "secret-123");
    const b = await hashHostToken("sunday", "secret-123");
    const c = await hashHostToken("main", "secret-123");
    expect(a).toHaveLength(64);
    expect(isHexHash(a)).toBe(true);
    expect(isHexHash(a.toUpperCase())).toBe(false);
    expect(isHexHash(a.slice(0, 63))).toBe(false);
    expect(isHexHash(123)).toBe(false);
    expect(timingSafeEqual(a, b)).toBe(true);
    expect(timingSafeEqual(a, c)).toBe(false);
    expect(timingSafeEqual(a, a.slice(0, 10))).toBe(false);
  });

  test("validates client frames and rejects oversized or malformed payloads", () => {
    expect(parseClientMessage(JSON.stringify({ type: "ping" }))).toEqual({
      type: "ping",
    });
    expect(parseClientMessage(JSON.stringify({ type: "start" }))).toEqual({
      type: "start",
    });
    expect(
      parseClientMessage(
        JSON.stringify({ type: "booth_audio", enabled: true }),
      ),
    ).toEqual({ type: "booth_audio", enabled: true });
    expect(
      parseClientMessage(
        JSON.stringify({ type: "booth_audio", enabled: true, voice: "M2" }),
      ),
    ).toEqual({ type: "booth_audio", enabled: true, voice: "M2" });
    expect(
      parseClientMessage(
        JSON.stringify({ type: "booth_audio", enabled: false, voice: "M2" }),
      ),
    ).toEqual({ type: "booth_audio", enabled: false });
    expect(
      parseClientMessage(
        JSON.stringify({ type: "booth_audio", enabled: true, voice: "X9" }),
      ),
    ).toBeNull();
    expect(
      parseClientMessage(
        JSON.stringify({ type: "booth_audio", enabled: "yes" }),
      ),
    ).toBeNull();
    expect(
      parseClientMessage(
        JSON.stringify({
          type: "interim",
          srcLang: "ko",
          tgtLang: "en",
          sourceText: "은혜와 평강",
          translatedText: "",
        }),
      ),
    ).toMatchObject({ type: "interim", sourceText: "은혜와 평강" });
    expect(
      parseClientMessage(
        JSON.stringify({
          type: "interim",
          srcLang: "ko",
          tgtLang: "en",
          sourceText: "x".repeat(MAX_TEXT_LENGTH + 1),
          translatedText: "",
        }),
      ),
    ).toBeNull();
    expect(
      parseClientMessage(
        JSON.stringify({
          type: "interim",
          srcLang: "ko",
          tgtLang: "en",
          sourceText: 42,
          translatedText: "",
        }),
      ),
    ).toBeNull();
    expect(
      parseClientMessage(
        publishFrame({
          sourceText: "Good morning",
          translatedText: "좋은 아침입니다",
          ts: 1_700_000_000_000.9,
          hasAudio: true,
        }),
      ),
    ).toMatchObject({
      type: "publish",
      id: "seg-1",
      ts: 1_700_000_000_000,
      hasAudio: true,
    });
    expect(parseClientMessage(publishFrame({ hasAudio: "true" }))).toBeNull();
    expect(
      parseClientMessage(
        publishFrame({ sourceText: "x".repeat(MAX_TEXT_LENGTH + 1) }),
      ),
    ).toBeNull();
    expect(
      parseClientMessage(publishFrame({ id: "x".repeat(MAX_ID_LENGTH + 1) })),
    ).toBeNull();
    expect(
      parseClientMessage(
        publishFrame({ sourceText: "   ", translatedText: "" }),
      ),
    ).toBeNull();
    expect(
      parseClientMessage(publishFrame({ srcLang: "ko", tgtLang: "ko" })),
    ).toBeNull();
    expect(
      parseClientMessage(
        publishFrame({ id: "가".repeat(Math.floor(MAX_ID_LENGTH / 3) + 1) }),
      ),
    ).toBeNull();
    expect(
      parseClientMessage(
        JSON.stringify({
          type: "interim",
          srcLang: "en",
          tgtLang: "en",
          sourceText: "same",
          translatedText: "",
        }),
      ),
    ).toBeNull();
    expect(
      parseClientMessage(publishFrame({ srcLang: "__proto__" })),
    ).toBeNull();
    expect(parseClientMessage(publishFrame({ tgtLang: "fr" }))).toBeNull();
    expect(parseClientMessage(publishFrame({ ts: 1e20 }))).toBeNull();
    expect(parseClientMessage(publishFrame({ ts: -1 }))).toBeNull();
    expect(
      parseClientMessage(publishFrame({ ts: "1700000000000" })),
    ).toBeNull();
    expect(
      parseClientMessage(
        publishFrame({
          srcLang: "ko",
          tgtLang: "en",
          sourceText: "가".repeat(Math.ceil(MAX_FRAME_BYTES / 3)),
          translatedText: "ok",
        }),
      ),
    ).toBeNull();
    expect(parseClientMessage("not-json")).toBeNull();
    expect(parseClientMessage("null")).toBeNull();
    expect(parseClientMessage("[]")).toBeNull();
    expect(parseClientMessage(JSON.stringify({ type: "unknown" }))).toBeNull();
  });

  test("exports bilingual transcripts as txt and markdown", () => {
    const segments = [
      {
        id: "1",
        seq: 1,
        srcLang: "en" as const,
        tgtLang: "ko" as const,
        sourceText: "Welcome to church.\nPlease be seated.",
        translatedText: "교회에 오신 것을 환영합니다.",
        ts: Date.UTC(2026, 11, 20, 18, 30, 0),
      },
      {
        id: "2",
        seq: 2,
        srcLang: "en" as const,
        tgtLang: "ko" as const,
        sourceText: "Fallback clock",
        translatedText: "대체 시각",
        ts: Number.NaN,
      },
      {
        id: "3",
        seq: 3,
        srcLang: "ko" as const,
        tgtLang: "en" as const,
        sourceText: "",
        translatedText: "Announcement only",
        ts: MAX_VALID_TS_MS + 1,
      },
    ];
    const txt = formatTranscript(segments, "txt", "sunday");
    expect(txt).toContain("[18:30:00] (EN → KO)");
    expect(txt).toContain("교회에 오신 것을 환영합니다.");
    expect(txt).toContain("[--:--:--] (EN → KO)");
    expect(txt).toContain("[--:--:--] (KO → EN)\nAnnouncement only\n");
    expect(txt).not.toContain("()");
    const md = formatTranscript(segments, "md", "sunday");
    expect(
      md.startsWith("# Good News Translator — sunday\n\n**[18:30:00]"),
    ).toBe(true);
    expect(md).not.toContain("\n\n\n");
    expect(md).toContain("> Welcome to church.\n> Please be seated.");
    expect(md).toContain("**[--:--:--] KO → EN**\nAnnouncement only\n");
    expect(md).not.toContain("> \n");
  });

  test("encodes and decodes binary audio frames with strict bounds checking", () => {
    const payload = new Uint8Array([0x00, 0x01, 0xfe, 0xff]);
    const mp4Buf = encodeAudioFrame({
      segmentId: "seg-abc-123",
      lang: "en",
      codec: "mp4",
      bytes: payload,
    });
    const decodedMp4 = decodeAudioFrame(mp4Buf);
    expect(decodedMp4).not.toBeNull();
    expect(decodedMp4?.segmentId).toBe("seg-abc-123");
    expect(decodedMp4?.lang).toBe("en");
    expect(decodedMp4?.codec).toBe("mp4");
    expect(Array.from(decodedMp4?.bytes ?? [])).toEqual([0, 1, 254, 255]);
    expect(audioCodecToMime("mp4")).toBe("audio/mp4");
    expect(audioCodecToMime("wav")).toBe("audio/wav");

    const wavBuf = encodeAudioFrame({
      segmentId: "seg-ko",
      lang: "ko",
      codec: "wav",
      bytes: new Uint8Array([0x52, 0x49]),
    });
    expect(decodeAudioFrame(wavBuf)?.lang).toBe("ko");
    expect(decodeAudioFrame(wavBuf)?.codec).toBe("wav");

    // Corrupt magic, version, codec, lang, ID length, truncated payload, and oversized payload.
    const badMagic = new Uint8Array(mp4Buf.slice(0));
    badMagic[0] = 0x58;
    expect(decodeAudioFrame(badMagic.buffer)).toBeNull();
    const badVersion = new Uint8Array(mp4Buf.slice(0));
    badVersion[4] = 9;
    expect(decodeAudioFrame(badVersion.buffer)).toBeNull();
    const badCodec = new Uint8Array(mp4Buf.slice(0));
    badCodec[5] = 7;
    expect(decodeAudioFrame(badCodec.buffer)).toBeNull();
    const badLang = new Uint8Array(mp4Buf.slice(0));
    badLang[6] = 9;
    expect(decodeAudioFrame(badLang.buffer)).toBeNull();
    const badIdLen = new Uint8Array(mp4Buf.slice(0));
    badIdLen[7] = 0;
    expect(decodeAudioFrame(badIdLen.buffer)).toBeNull();
    const blankId = new Uint8Array([
      0x47, 0x4e, 0x54, 0x41, 1, 1, 0, 2, 0x20, 0x20, 0x01,
    ]);
    expect(decodeAudioFrame(blankId.buffer)).toBeNull();
    expect(decodeAudioFrame(new ArrayBuffer(9))).toBeNull();
    const oversized = new Uint8Array(8 + 1 + MAX_AUDIO_FRAME_BYTES + 1);
    oversized.set([0x47, 0x4e, 0x54, 0x41, 1, 1, 0, 1, 0x61], 0);
    expect(decodeAudioFrame(oversized.buffer)).toBeNull();
    expect(() =>
      encodeAudioFrame({
        segmentId: "",
        lang: "en",
        codec: "mp4",
        bytes: payload,
      }),
    ).toThrow();
    expect(() =>
      encodeAudioFrame({
        segmentId: "seg",
        lang: "en",
        codec: "mp4",
        bytes: new Uint8Array(0),
      }),
    ).toThrow();
  });
});
