interface LanguageMeta {
  name: string;
  nativeName: string;
  shortLabel: string;
  bcp47: string;
  whisperName: string;
  hallucinations: readonly string[];
}

export const SUPPORTED_LANGUAGES = {
  en: {
    name: "English",
    nativeName: "English",
    shortLabel: "EN",
    bcp47: "en-US",
    whisperName: "english",
    hallucinations: [
      "thank you for watching",
      "thanks for watching",
      "please subscribe",
      "subscribe to my channel",
      "subtitles by",
      "transcribed by",
      "like and subscribe",
    ],
  },
  ko: {
    name: "Korean",
    nativeName: "한국어",
    shortLabel: "KO",
    bcp47: "ko-KR",
    whisperName: "korean",
    hallucinations: [
      "구독과 좋아요",
      "시청해 주셔서 감사합니다",
      "시청해주셔서 감사합니다",
      "자막 제공",
      "자막제작",
      "mbc 뉴스",
      "kbs 뉴스",
      "sbs 뉴스",
      "이 시각 세계였습니다",
      "영상을 시청해 주셔서",
      "한글자막",
    ],
  },
} as const satisfies Record<string, LanguageMeta>;

export type Lang = keyof typeof SUPPORTED_LANGUAGES;
export const LANGUAGE_CODES = Object.keys(SUPPORTED_LANGUAGES) as Lang[];
export type Direction = {
  [S in Lang]: `${S}-${Exclude<Lang, S>}`;
}[Lang];
export type Role = "host" | "listener";

export const WS_PROTOCOL = "gnt-v1";
export const PING_FRAME = '{"type":"ping"}';
export const PONG_FRAME = '{"type":"pong"}';
export const MAX_FRAME_BYTES = 16_384;
export const MAX_TEXT_LENGTH = 2_000;
export const MAX_ID_LENGTH = 64;
export const MAX_PASSCODE_LENGTH = 128;
export const MAX_GLOSSARY_LENGTH = 2_000;
export const MAX_TOPIC_LENGTH = 200;
export const MAX_SERMON_NOTES_LENGTH = 600;
export const MAX_CONTEXT_SEGMENTS = 1;
export const MAX_SEGMENTS = 200;
export const ROOM_TTL_MS = 2 * 60 * 60 * 1_000;
export const MAX_VALID_TS_MS = 8_640_000_000_000_000;

export const DEFAULT_ROOM_ID = "sunday";
export const PRESET_ROOMS = ["sunday", "main"] as const;
export type PresetRoomId = (typeof PRESET_ROOMS)[number];
export function isPresetRoomId(roomId: string): roomId is PresetRoomId {
  return (PRESET_ROOMS as readonly string[]).includes(roomId);
}
export const DEFAULT_DIRECTION: Direction = "ko-en";
const ROOM_ID_PATTERN = /^[a-z0-9][a-z0-9-]{1,31}$/;
const ROOM_CODE_ALPHABET = "abcdefghjkmnpqrstuvwxyz23456789";
const HEX_64_PATTERN = /^[a-f0-9]{64}$/;

export interface RoomStatus {
  roomId: string;
  hosted: boolean;
  live: boolean;
  listenerCount: number;
  segmentCount: number;
  createdAt: number;
  lastActivityAt: number;
  isHost: boolean;
}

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
  | { type: "start" }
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
  return typeof value === "string" && Object.hasOwn(SUPPORTED_LANGUAGES, value);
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

export function resolveDirection(direction: Direction): {
  srcLang: Lang;
  tgtLang: Lang;
} {
  const [srcLang, tgtLang] = direction.split("-") as [Lang, Lang];
  return { srcLang, tgtLang };
}

export function formatDirectionLabel(srcLang: Lang, tgtLang: Lang): string {
  return `${SUPPORTED_LANGUAGES[srcLang].shortLabel} → ${SUPPORTED_LANGUAGES[tgtLang].shortLabel}`;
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
  if (
    raw.length > MAX_FRAME_BYTES ||
    textEncoder.encode(raw).length > MAX_FRAME_BYTES
  ) {
    return null;
  }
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
    case "start":
      return { type: "start" };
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
      let ts: number | undefined;
      if (data.ts !== undefined) {
        if (
          typeof data.ts !== "number" ||
          !Number.isFinite(data.ts) ||
          data.ts < 0 ||
          data.ts > MAX_VALID_TS_MS
        ) {
          return null;
        }
        ts = Math.floor(data.ts);
      }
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
  if (!Number.isFinite(ts) || Math.abs(ts) > MAX_VALID_TS_MS) {
    return "--:--:--";
  }
  return new Date(ts).toISOString().slice(11, 19);
}

export function formatTranscript(
  segments: readonly TranscriptSegment[],
  format: "txt" | "md",
  roomId?: string,
): string {
  if (format === "md") {
    const title = roomId
      ? `# Good News Translator — ${roomId}`
      : "# Good News Translator";
    const lines = segments.map((seg) => {
      const header = `**[${formatClock(seg.ts)}] ${formatDirectionLabel(seg.srcLang, seg.tgtLang)}**`;
      const quotedSource = seg.sourceText
        ? `\n> ${seg.sourceText.replace(/\r?\n/g, "\n> ")}`
        : "";
      return `${header}\n${seg.translatedText}${quotedSource}`;
    });
    return [title, ...lines].join("\n\n").trim() + "\n";
  }
  return (
    segments
      .map((seg) => {
        const header = `[${formatClock(seg.ts)}] (${formatDirectionLabel(seg.srcLang, seg.tgtLang)})`;
        return seg.sourceText
          ? `${header}\n${seg.translatedText}\n(${seg.sourceText})`
          : `${header}\n${seg.translatedText}`;
      })
      .join("\n\n") + (segments.length > 0 ? "\n" : "")
  );
}
