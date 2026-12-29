interface LanguageMeta {
  name: string;
  nativeName: string;
  shortLabel: string;
  bcp47: string;
  hallucinations: readonly string[];
}

export const SUPPORTED_LANGUAGES = {
  en: {
    name: "English",
    nativeName: "English",
    shortLabel: "EN",
    bcp47: "en-US",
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
export const MAX_AUDIO_FRAME_BYTES = 256 * 1024;
export const SUPERTONIC_VOICES = [
  "M1",
  "M2",
  "M3",
  "M4",
  "M5",
  "F1",
  "F2",
  "F3",
  "F4",
  "F5",
] as const;
export type SupertonicVoiceId = (typeof SUPERTONIC_VOICES)[number];
export const DEFAULT_SUPERTONIC_VOICE: SupertonicVoiceId = "M2";

export function isSupertonicVoice(value: unknown): value is SupertonicVoiceId {
  return (
    typeof value === "string" &&
    (SUPERTONIC_VOICES as readonly string[]).includes(value)
  );
}
const AUDIO_FRAME_HEADER_BYTES = 8;
const AUDIO_FRAME_VERSION = 1;
const AUDIO_FRAME_MAGIC = [0x47, 0x4e, 0x54, 0x41] as const; // "GNTA"

export type AudioCodec = "mp4" | "wav";

export interface AudioClipFrame {
  segmentId: string;
  lang: Lang;
  codec: AudioCodec;
  bytes: Uint8Array;
}

export function audioCodecToMime(codec: AudioCodec): string {
  return codec === "mp4" ? "audio/mp4" : "audio/wav";
}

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
  hasAudio?: boolean;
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
      hasAudio?: boolean;
    }
  | {
      type: "interim";
      srcLang: Lang;
      tgtLang: Lang;
      sourceText: string;
      translatedText: string;
    }
  | { type: "booth_audio"; enabled: boolean; voice?: SupertonicVoiceId }
  | { type: "start" }
  | { type: "clear" }
  | { type: "end" }
  | { type: "ping" };

export type ServerMessage =
  | {
      type: "snapshot";
      roomId: string;
      live: boolean;
      boothAudio?: boolean;
      boothVoice?: SupertonicVoiceId;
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
  | {
      type: "status";
      live: boolean;
      boothAudio?: boolean;
      boothVoice?: SupertonicVoiceId;
    }
  | { type: "cleared" }
  | { type: "error"; code: string; message: string }
  | { type: "pong" };

const textEncoder = new TextEncoder();
const strictTextDecoder = new TextDecoder("utf-8", {
  fatal: true,
  ignoreBOM: false,
});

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

export async function readBoundedBody(
  request: Request,
  maxBytes: number,
): Promise<string | null> {
  const contentLength = request.headers.get("content-length");
  if (contentLength !== null) {
    const declared = Number(contentLength);
    if (Number.isFinite(declared) && declared > maxBytes) {
      return null;
    }
  }
  if (!request.body) return "";

  const reader =
    request.body.getReader() as ReadableStreamDefaultReader<Uint8Array>;
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => {});
        return null;
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(merged);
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
    case "booth_audio":
      if (typeof data.enabled !== "boolean") return null;
      if (data.voice !== undefined && !isSupertonicVoice(data.voice)) {
        return null;
      }
      return {
        type: "booth_audio",
        enabled: data.enabled,
        ...(data.enabled && isSupertonicVoice(data.voice)
          ? { voice: data.voice }
          : {}),
      };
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
      if (data.hasAudio !== undefined && typeof data.hasAudio !== "boolean") {
        return null;
      }
      return {
        type: "publish",
        id,
        srcLang: data.srcLang,
        tgtLang: data.tgtLang,
        sourceText,
        translatedText,
        ...(ts !== undefined ? { ts } : {}),
        ...(data.hasAudio === true ? { hasAudio: true } : {}),
      };
    }
    default:
      return null;
  }
}

export function encodeAudioFrame(frame: AudioClipFrame): ArrayBuffer {
  const idBytes = textEncoder.encode(frame.segmentId);
  if (idBytes.byteLength < 1 || idBytes.byteLength > MAX_ID_LENGTH) {
    throw new Error("Audio frame segmentId must be 1–64 UTF-8 bytes.");
  }
  if (
    frame.bytes.byteLength < 1 ||
    frame.bytes.byteLength > MAX_AUDIO_FRAME_BYTES
  ) {
    throw new Error("Audio frame payload exceeds allowed bounds.");
  }
  const langIdx = LANGUAGE_CODES.indexOf(frame.lang);
  if (langIdx < 0) {
    throw new Error(`Unsupported audio frame language: ${frame.lang}`);
  }
  const codecId = frame.codec === "mp4" ? 1 : frame.codec === "wav" ? 2 : 0;
  if (codecId === 0) {
    throw new Error(`Unsupported audio codec: ${String(frame.codec)}`);
  }
  const buffer = new ArrayBuffer(
    AUDIO_FRAME_HEADER_BYTES + idBytes.byteLength + frame.bytes.byteLength,
  );
  const out = new Uint8Array(buffer);
  out.set(AUDIO_FRAME_MAGIC, 0);
  out[4] = AUDIO_FRAME_VERSION;
  out[5] = codecId;
  out[6] = langIdx;
  out[7] = idBytes.byteLength;
  out.set(idBytes, AUDIO_FRAME_HEADER_BYTES);
  out.set(frame.bytes, AUDIO_FRAME_HEADER_BYTES + idBytes.byteLength);
  return buffer;
}

export function decodeAudioFrame(buffer: ArrayBuffer): AudioClipFrame | null {
  if (buffer.byteLength < AUDIO_FRAME_HEADER_BYTES + 2) return null;
  const view = new Uint8Array(buffer);
  for (let i = 0; i < AUDIO_FRAME_MAGIC.length; i++) {
    if (view[i] !== AUDIO_FRAME_MAGIC[i]) return null;
  }
  if (view[4] !== AUDIO_FRAME_VERSION) return null;
  const codec: AudioCodec | null =
    view[5] === 1 ? "mp4" : view[5] === 2 ? "wav" : null;
  const lang = LANGUAGE_CODES[view[6]];
  const idLen = view[7];
  if (!codec || !lang || idLen < 1 || idLen > MAX_ID_LENGTH) return null;
  const payloadOffset = AUDIO_FRAME_HEADER_BYTES + idLen;
  const payloadLen = buffer.byteLength - payloadOffset;
  if (payloadLen < 1 || payloadLen > MAX_AUDIO_FRAME_BYTES) return null;
  let segmentId: string;
  try {
    segmentId = strictTextDecoder.decode(
      view.subarray(AUDIO_FRAME_HEADER_BYTES, payloadOffset),
    );
  } catch {
    return null;
  }
  if (!segmentId || segmentId.length > MAX_ID_LENGTH) return null;
  return {
    segmentId,
    lang,
    codec,
    bytes: view.subarray(payloadOffset),
  };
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
