export type Lang = "en" | "ko";
export type Direction = "en-ko" | "ko-en" | "auto";
export type Role = "host" | "listener";

export const MAX_FRAME_BYTES = 16_384;
export const MAX_TEXT_LENGTH = 2_000;
export const MAX_ID_LENGTH = 64;
export const MAX_PASSCODE_LENGTH = 128;
export const MAX_SEGMENTS = 200;
export const ROOM_TTL_MS = 2 * 60 * 60 * 1_000;

export const DEFAULT_ROOM_ID = "sunday";
export const ROOM_ID_PATTERN = /^[a-z0-9][a-z0-9-]{1,31}$/;
const ROOM_CODE_ALPHABET = "abcdefghjkmnpqrstuvwxyz23456789";
const HANGUL_PATTERN = /[\uAC00-\uD7A3\u1100-\u11FF\u3130-\u318F]/g;
const LATIN_PATTERN = /[A-Za-z]/g;
const HEX_64_PATTERN = /^[a-f0-9]{64}$/;

export interface TranscriptSegment {
  id: string;
  seq: number;
  srcLang: Lang;
  tgtLang: Lang;
  sourceText: string;
  translatedText: string;
  ts: number;
}

export type ClientMessage =
  | {
      type: "publish";
      id: string;
      srcLang: Lang;
      tgtLang: Lang;
      sourceText: string;
      translatedText: string;
      ts?: number;
    }
  | {
      type: "interim";
      srcLang: Lang;
      tgtLang: Lang;
      sourceText: string;
      translatedText: string;
    }
  | { type: "clear" }
  | { type: "end" }
  | { type: "ping" };

export type ServerMessage =
  | {
      type: "snapshot";
      roomId: string;
      live: boolean;
      listenerCount: number;
      segments: TranscriptSegment[];
    }
  | { type: "segment"; segment: TranscriptSegment }
  | {
      type: "interim";
      srcLang: Lang;
      tgtLang: Lang;
      sourceText: string;
      translatedText: string;
    }
  | { type: "presence"; listenerCount: number }
  | { type: "status"; live: boolean }
  | { type: "cleared" }
  | { type: "error"; code: string; message: string }
  | { type: "pong" };

const textEncoder = new TextEncoder();

export function isLang(value: unknown): value is Lang {
  return value === "en" || value === "ko";
}

export function isHexHash(value: unknown): value is string {
  return typeof value === "string" && HEX_64_PATTERN.test(value);
}

export function normalizeRoomId(raw: string): string | null {
  const cleaned = raw.trim().toLowerCase();
  return ROOM_ID_PATTERN.test(cleaned) ? cleaned : null;
}

export function generateRoomId(length = 6): string {
  const bytes = new Uint8Array(length);
  crypto.getRandomValues(bytes);
  let out = "";
  for (const byte of bytes) {
    out += ROOM_CODE_ALPHABET[byte % ROOM_CODE_ALPHABET.length];
  }
  return out;
}

export function detectLang(text: string): Lang {
  const hangulCount = text.match(HANGUL_PATTERN)?.length ?? 0;
  if (hangulCount === 0) return "en";
  const latinCount = text.match(LATIN_PATTERN)?.length ?? 0;
  return hangulCount * 2 >= latinCount ? "ko" : "en";
}

export function resolveDirection(
  direction: Direction,
  text: string,
): { srcLang: Lang; tgtLang: Lang } {
  if (direction === "en-ko") return { srcLang: "en", tgtLang: "ko" };
  if (direction === "ko-en") return { srcLang: "ko", tgtLang: "en" };
  const srcLang = detectLang(text);
  return { srcLang, tgtLang: srcLang === "en" ? "ko" : "en" };
}

export async function hashHostToken(
  roomId: string,
  passcode: string,
): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    textEncoder.encode(`gnt-v1:${roomId}:${passcode}`),
  );
  return Array.from(new Uint8Array(digest), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
}

export function timingSafeEqual(a: string, b: string): boolean {
  const ab = textEncoder.encode(a);
  const bb = textEncoder.encode(b);
  const maxLen = Math.max(ab.length, bb.length);
  let diff = ab.length ^ bb.length;
  for (let i = 0; i < maxLen; i++) {
    diff |= (ab[i] ?? 0) ^ (bb[i] ?? 0);
  }
  return diff === 0;
}

function readBoundedText(
  value: unknown,
  maxLen = MAX_TEXT_LENGTH,
): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (trimmed.length > maxLen) return null;
  return trimmed;
}

export function parseClientMessage(raw: string): ClientMessage | null {
  if (textEncoder.encode(raw).length > MAX_FRAME_BYTES) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof parsed !== "object" || parsed === null || !("type" in parsed)) {
    return null;
  }
  const data = parsed as Record<string, unknown>;
  switch (data.type) {
    case "ping":
      return { type: "ping" };
    case "clear":
      return { type: "clear" };
    case "end":
      return { type: "end" };
    case "interim": {
      if (!isLang(data.srcLang) || !isLang(data.tgtLang)) return null;
      const sourceText = readBoundedText(data.sourceText);
      const translatedText = readBoundedText(data.translatedText);
      if (sourceText === null || translatedText === null) return null;
      return {
        type: "interim",
        srcLang: data.srcLang,
        tgtLang: data.tgtLang,
        sourceText,
        translatedText,
      };
    }
    case "publish": {
      if (!isLang(data.srcLang) || !isLang(data.tgtLang)) return null;
      const id = readBoundedText(data.id, MAX_ID_LENGTH);
      const sourceText = readBoundedText(data.sourceText);
      const translatedText = readBoundedText(data.translatedText);
      if (
        !id ||
        sourceText === null ||
        translatedText === null ||
        (!sourceText && !translatedText)
      ) {
        return null;
      }
      const ts =
        typeof data.ts === "number" && Number.isFinite(data.ts)
          ? Math.floor(data.ts)
          : undefined;
      return {
        type: "publish",
        id,
        srcLang: data.srcLang,
        tgtLang: data.tgtLang,
        sourceText,
        translatedText,
        ...(ts !== undefined ? { ts } : {}),
      };
    }
    default:
      return null;
  }
}

function formatClock(ts: number): string {
  return new Date(ts).toISOString().slice(11, 19);
}

export function formatTranscript(
  segments: readonly TranscriptSegment[],
  format: "txt" | "md",
  roomId?: string,
): string {
  if (format === "md") {
    const title = roomId
      ? `# Good News Translation — ${roomId}`
      : "# Good News Translation";
    const lines = segments.map((seg) => {
      const header = `**[${formatClock(seg.ts)}] ${seg.srcLang.toUpperCase()} → ${seg.tgtLang.toUpperCase()}**`;
      return `${header}\n${seg.translatedText}\n> ${seg.sourceText}`;
    });
    return [title, "", ...lines].join("\n\n").trim() + "\n";
  }
  return (
    segments
      .map(
        (seg) =>
          `[${formatClock(seg.ts)}] (${seg.srcLang.toUpperCase()} → ${seg.tgtLang.toUpperCase()})\n${seg.translatedText}\n(${seg.sourceText})`,
      )
      .join("\n\n") + (segments.length > 0 ? "\n" : "")
  );
}
