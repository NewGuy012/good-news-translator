import { describe, expect, test } from "bun:test";
import {
  DEFAULT_DIRECTION,
  MAX_FRAME_BYTES,
  MAX_ID_LENGTH,
  MAX_TEXT_LENGTH,
  MAX_VALID_TS_MS,
  formatTranscript,
  generateRoomId,
  hashHostToken,
  isLang,
  normalizeRoomId,
  parseClientMessage,
  resolveDirection,
  timingSafeEqual,
} from "../src/shared/protocol.ts";

describe("protocol", () => {
  test("normalizes valid room slugs and rejects invalid ones", () => {
    expect(normalizeRoomId("  Sunday-AM ")).toBe("sunday-am");
    expect(normalizeRoomId("a")).toBeNull();
    expect(normalizeRoomId("-sunday")).toBeNull();
    expect(normalizeRoomId("sunday/room")).toBeNull();
    expect(normalizeRoomId("a".repeat(33))).toBeNull();
    expect(normalizeRoomId(generateRoomId())).not.toBeNull();
  });

  test("defaults to ko-en and resolves explicit directions", () => {
    expect(DEFAULT_DIRECTION).toBe("ko-en");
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

  test("hashes host tokens deterministically and compares in constant time", async () => {
    const a = await hashHostToken("sunday", "secret-123");
    const b = await hashHostToken("sunday", "secret-123");
    const c = await hashHostToken("main", "secret-123");
    expect(a).toHaveLength(64);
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
          type: "publish",
          id: "seg-1",
          srcLang: "en",
          tgtLang: "ko",
          sourceText: "Good morning",
          translatedText: "좋은 아침입니다",
          ts: 1_700_000_000_000,
        }),
      ),
    ).toMatchObject({ type: "publish", id: "seg-1" });
    expect(
      parseClientMessage(
        JSON.stringify({
          type: "publish",
          id: "seg-2",
          srcLang: "en",
          tgtLang: "ko",
          sourceText: "x".repeat(MAX_TEXT_LENGTH + 1),
          translatedText: "y",
        }),
      ),
    ).toBeNull();
    expect(
      parseClientMessage(
        JSON.stringify({
          type: "publish",
          id: "x".repeat(MAX_ID_LENGTH + 1),
          srcLang: "en",
          tgtLang: "ko",
          sourceText: "hello",
          translatedText: "안녕",
        }),
      ),
    ).toBeNull();
    expect(
      parseClientMessage(
        JSON.stringify({
          type: "publish",
          id: "seg-empty",
          srcLang: "en",
          tgtLang: "ko",
          sourceText: "   ",
          translatedText: "",
        }),
      ),
    ).toBeNull();
    expect(
      parseClientMessage(
        JSON.stringify({
          type: "publish",
          id: "seg-bad-ts",
          srcLang: "en",
          tgtLang: "ko",
          sourceText: "hello",
          translatedText: "안녕",
          ts: 1e20,
        }),
      ),
    ).toBeNull();
    expect(
      parseClientMessage(
        JSON.stringify({
          type: "publish",
          id: "seg-neg-ts",
          srcLang: "en",
          tgtLang: "ko",
          sourceText: "hello",
          translatedText: "안녕",
          ts: -1,
        }),
      ),
    ).toBeNull();
    expect(
      parseClientMessage(
        JSON.stringify({
          type: "publish",
          id: "seg-utf8",
          srcLang: "ko",
          tgtLang: "en",
          sourceText: "가".repeat(Math.ceil(MAX_FRAME_BYTES / 3)),
          translatedText: "ok",
        }),
      ),
    ).toBeNull();
    expect(parseClientMessage("not-json")).toBeNull();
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
});
