import {
  type Lang,
  MAX_CONTEXT_SEGMENTS,
  MAX_GLOSSARY_LENGTH,
  SUPPORTED_LANGUAGES,
} from "./protocol.ts";

export interface TranslationContextItem {
  sourceText: string;
  translatedText: string;
}

interface ChatMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

interface CloudProviderPreset {
  label: string;
  baseUrl: string;
  sttModel: string;
  translateModel: string;
}

export const CLOUD_PROVIDERS = {
  openai: {
    label: "OpenAI",
    baseUrl: "https://api.openai.com/v1",
    sttModel: "gpt-4o-mini-transcribe",
    translateModel: "gpt-4o-mini",
  },
  groq: {
    label: "Groq",
    baseUrl: "https://api.groq.com/openai/v1",
    sttModel: "whisper-large-v3-turbo",
    translateModel: "llama-3.3-70b-versatile",
  },
  gemini: {
    label: "Google Gemini",
    baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
    sttModel: "",
    translateModel: "gemini-2.5-flash",
  },
  openrouter: {
    label: "OpenRouter",
    baseUrl: "https://openrouter.ai/api/v1",
    sttModel: "",
    translateModel: "google/gemini-2.5-flash",
  },
} as const satisfies Record<string, CloudProviderPreset>;

type CloudProviderPresetId = keyof typeof CLOUD_PROVIDERS;
export type CloudProviderId = "server" | CloudProviderPresetId;

const ALLOWED_CLOUD_HOSTS: ReadonlySet<string> = new Set(
  Object.values(CLOUD_PROVIDERS).map((preset) => new URL(preset.baseUrl).host),
);

export const MAX_CLOUD_KEY_LENGTH = 256;
export const MAX_STT_PROMPT_LENGTH = 400;

function stripTrailingSlash(url: URL): string {
  const pathname = url.pathname.replace(/\/+$/, "");
  return `${url.origin}${pathname}`;
}

function parseCleanUrl(rawUrl: string): URL | null {
  const trimmed = rawUrl.trim();
  if (!trimmed) return null;
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }
  if (parsed.username || parsed.password || parsed.search || parsed.hash) {
    return null;
  }
  return parsed;
}

export function validateCloudBaseUrl(
  rawUrl: string,
  adminBaseUrl?: string,
): string | null {
  const parsed = parseCleanUrl(rawUrl);
  if (!parsed || parsed.protocol !== "https:") return null;
  if (ALLOWED_CLOUD_HOSTS.has(parsed.host)) {
    return stripTrailingSlash(parsed);
  }
  if (adminBaseUrl) {
    const adminParsed = parseCleanUrl(adminBaseUrl);
    if (
      adminParsed &&
      adminParsed.protocol === "https:" &&
      parsed.origin === adminParsed.origin
    ) {
      return stripTrailingSlash(parsed);
    }
  }
  return null;
}

function isLoopbackOrLocalHost(hostname: string): boolean {
  const lower = hostname.toLowerCase();
  return (
    lower === "localhost" ||
    lower === "127.0.0.1" ||
    lower === "[::1]" ||
    lower.endsWith(".local")
  );
}

export function validateLocalBaseUrl(rawUrl: string): string | null {
  const parsed = parseCleanUrl(rawUrl);
  if (!parsed) return null;
  if (parsed.protocol === "https:") {
    return stripTrailingSlash(parsed);
  }
  if (parsed.protocol === "http:" && isLoopbackOrLocalHost(parsed.hostname)) {
    return stripTrailingSlash(parsed);
  }
  return null;
}

export function buildSermonTranslationMessages(params: {
  text: string;
  srcLang: Lang;
  tgtLang: Lang;
  context?: readonly TranslationContextItem[];
  glossary?: string;
}): ChatMessage[] {
  const srcName = SUPPORTED_LANGUAGES[params.srcLang].name;
  const tgtName = SUPPORTED_LANGUAGES[params.tgtLang].name;
  const rules = [
    `You are a live church sermon interpreter translating from ${srcName} to ${tgtName}.`,
    "Preserve a reverent, natural pastoral tone—not stiff word-for-word literalism and not overly casual slang.",
    "Use faithful theological and biblical terminology and standard book/chapter:verse references (e.g., Ephesians 2:8 / 에베소서 2장 8절).",
    "Maintain continuity across prayers, Scripture exposition, pronouns, and extended metaphors using any recent context below.",
    "Smooth out minor spoken disfluencies or brief code-switching while keeping the speaker's full meaning and reverence.",
    "Output ONLY the translation text with no explanations, quotation marks, labels, or preamble.",
  ];

  const cleanGlossary = (params.glossary ?? "")
    .trim()
    .slice(0, MAX_GLOSSARY_LENGTH);
  if (cleanGlossary) {
    rules.push(
      `Church glossary (prefer these exact renderings):\n${cleanGlossary}`,
    );
  }

  const messages: ChatMessage[] = [
    { role: "system", content: rules.join("\n") },
  ];

  const recent = (params.context ?? [])
    .filter((item) => item.sourceText.trim() && item.translatedText.trim())
    .slice(-MAX_CONTEXT_SEGMENTS);
  if (recent.length > 0) {
    const history = recent
      .map(
        (item) => `${item.sourceText.trim()} => ${item.translatedText.trim()}`,
      )
      .join("\n");
    messages.push({
      role: "user",
      content: `Recent sermon context for continuity (do not re-translate):\n${history}\n\nTranslate this next line into ${tgtName}:\n${params.text.trim()}`,
    });
  } else {
    messages.push({ role: "user", content: params.text.trim() });
  }

  return messages;
}

export function buildSermonSttPrompt(
  glossary?: string,
  recentSource?: string,
): string {
  const tail = (recentSource ?? "").trim().slice(-160);
  const cleanGlossary = (glossary ?? "")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .join(", ");
  if (!cleanGlossary) return tail;
  if (!tail) return cleanGlossary.slice(0, MAX_STT_PROMPT_LENGTH);
  const sep = " | ";
  const glossaryBudget = Math.max(
    0,
    MAX_STT_PROMPT_LENGTH - sep.length - tail.length,
  );
  if (glossaryBudget === 0) return tail;
  return `${cleanGlossary.slice(0, glossaryBudget)}${sep}${tail}`;
}

const NON_SPEECH_TAG_PATTERN =
  /\[[^\]]*\]|\((?:music|applause|laughter|silence|blank_audio|음악|박수|웃음|한숨|기침|침묵)\)|♪+/gi;

const HAS_WORD_CHAR_PATTERN = /[\p{L}\p{N}]/u;

function normalizeToken(token: string): string {
  return token.toLowerCase().replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "");
}

function hasRepetitionLoop(text: string): boolean {
  const tokens = text.split(/\s+/).map(normalizeToken).filter(Boolean);
  if (tokens.length < 4) return false;

  // Single-token or 2..4-token phrase repeated 4+ times consecutively.
  for (let size = 1; size <= 4; size++) {
    if (tokens.length < size * 4) continue;
    for (let start = 0; start <= tokens.length - size * 4; start++) {
      let matched = true;
      for (let rep = 1; rep < 4 && matched; rep++) {
        for (let k = 0; k < size; k++) {
          if (tokens[start + k] !== tokens[start + rep * size + k]) {
            matched = false;
            break;
          }
        }
      }
      if (matched) return true;
    }
  }
  return false;
}

export function cleanTranscriptText(text: string, lang: Lang): string {
  const stripped = text
    .replace(NON_SPEECH_TAG_PATTERN, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!stripped || !HAS_WORD_CHAR_PATTERN.test(stripped)) {
    return "";
  }

  const lower = stripped.toLowerCase();
  const normalized = normalizeToken(stripped).trim();

  // Only drop boilerplate silence hallucinations, never ordinary gratitude like "Amen" or "감사합니다".
  for (const phrase of SUPPORTED_LANGUAGES[lang].hallucinations) {
    const p = phrase.toLowerCase();
    if (
      normalized === p ||
      (stripped.length <= p.length + 12 && lower.includes(p))
    ) {
      return "";
    }
  }

  if (hasRepetitionLoop(stripped)) {
    return "";
  }
  return stripped;
}

export function trimBoundaryOverlap(
  prevSource: string,
  nextSource: string,
  maxTokens = 6,
): string {
  const nextTokens = nextSource.trim().split(/\s+/).filter(Boolean);
  const prevTokens = prevSource.trim().split(/\s+/).filter(Boolean);
  if (nextTokens.length === 0 || prevTokens.length === 0) {
    return nextSource.trim();
  }

  const limit = Math.min(maxTokens, prevTokens.length, nextTokens.length - 1);
  for (let overlap = limit; overlap >= 1; overlap--) {
    let matches = true;
    for (let i = 0; i < overlap; i++) {
      const a = normalizeToken(prevTokens[prevTokens.length - overlap + i]);
      const b = normalizeToken(nextTokens[i]);
      if (!a || !b || a !== b) {
        matches = false;
        break;
      }
    }
    if (matches) {
      return nextTokens.slice(overlap).join(" ").trim();
    }
  }
  return nextSource.trim();
}

const AUDIO_SAMPLE_RATE = 16_000;
const VAD_FRAME_SAMPLES = 512;
const VAD_FRAME_MS = (VAD_FRAME_SAMPLES / AUDIO_SAMPLE_RATE) * 1_000; // 32 ms
const VAD_RMS_THRESHOLD = 0.012;
const SPEECH_START_PROB = 0.5;
const SPEECH_CONT_PROB = 0.35;
const PRE_ROLL_FRAMES = 12; // ~384 ms
const MIN_UTTERANCE_SAMPLES = AUDIO_SAMPLE_RATE * 0.45;
const MIN_VOICED_FRAMES = 6; // ~192 ms actual speech
const MIN_VOICED_RATIO = 0.2;
const SILENCE_HANG_FRAMES = Math.round(900 / VAD_FRAME_MS); // ~896 ms rhetorical pause tolerance
const SOFT_MAX_FRAMES = Math.round(6_500 / VAD_FRAME_MS); // ~6.5 s
const SOFT_PAUSE_FRAMES = Math.round(250 / VAD_FRAME_MS); // ~256 ms breath dip
const HARD_MAX_FRAMES = Math.round(14_000 / VAD_FRAME_MS); // ~14 s safety cap
const SEARCH_TAIL_FRAMES = Math.round(1_500 / VAD_FRAME_MS); // final ~1.5 s dip search
const OVERLAP_FRAMES = Math.round(350 / VAD_FRAME_MS); // ~352 ms overlap on hard split
const INTERIM_INTERVAL_FRAMES = Math.round(2_000 / VAD_FRAME_MS); // ~2 s

function concatFrames(frames: readonly Float32Array[]): Float32Array {
  let total = 0;
  for (const frame of frames) total += frame.length;
  const out = new Float32Array(total);
  let offset = 0;
  for (const frame of frames) {
    out.set(frame, offset);
    offset += frame.length;
  }
  return out;
}

export type ChunkEvent =
  | { type: "interim"; audio: Float32Array }
  | { type: "utterance"; audio: Float32Array };

interface BufferedFrame {
  samples: Float32Array;
  rms: number;
  voiced: boolean;
}

export class VadChunker {
  private preRoll: BufferedFrame[] = [];
  private utterance: BufferedFrame[] = [];
  private speaking = false;
  private silenceFrames = 0;
  private framesSinceInterim = 0;
  private enableInterim: boolean;

  constructor(options?: { enableInterim?: boolean }) {
    this.enableInterim = options?.enableInterim ?? true;
  }

  setInterimEnabled(enabled: boolean): void {
    this.enableInterim = enabled;
  }

  reset(): void {
    this.preRoll = [];
    this.utterance = [];
    this.speaking = false;
    this.silenceFrames = 0;
    this.framesSinceInterim = 0;
  }

  private passesSpeechGate(frames: readonly BufferedFrame[]): boolean {
    let totalSamples = 0;
    let firstVoiced = -1;
    let lastVoiced = -1;
    let voicedCount = 0;
    for (let i = 0; i < frames.length; i++) {
      totalSamples += frames[i].samples.length;
      if (frames[i].voiced) {
        if (firstVoiced === -1) firstVoiced = i;
        lastVoiced = i;
        voicedCount += 1;
      }
    }
    if (
      totalSamples < MIN_UTTERANCE_SAMPLES ||
      voicedCount < MIN_VOICED_FRAMES
    ) {
      return false;
    }
    const activeSpan = lastVoiced - firstVoiced + 1;
    return voicedCount / activeSpan >= MIN_VOICED_RATIO;
  }

  private emitIfValid(
    frames: readonly BufferedFrame[],
    events: ChunkEvent[],
  ): void {
    if (!this.passesSpeechGate(frames)) return;
    events.push({
      type: "utterance",
      audio: concatFrames(frames.map((frame) => frame.samples)),
    });
  }

  push(
    samples: Float32Array,
    rms: number,
    speechProb: number | null,
  ): ChunkEvent[] {
    const events: ChunkEvent[] = [];
    const voiced =
      speechProb !== null
        ? speechProb >= (this.speaking ? SPEECH_CONT_PROB : SPEECH_START_PROB)
        : rms >= VAD_RMS_THRESHOLD;
    const entry: BufferedFrame = { samples, rms, voiced };

    if (!this.speaking) {
      if (voiced) {
        this.speaking = true;
        this.silenceFrames = 0;
        this.framesSinceInterim = 0;
        this.utterance = [...this.preRoll, entry];
        this.preRoll = [];
      } else {
        this.preRoll.push(entry);
        if (this.preRoll.length > PRE_ROLL_FRAMES) this.preRoll.shift();
      }
      return events;
    }

    this.utterance.push(entry);
    this.framesSinceInterim += 1;
    if (voiced) {
      this.silenceFrames = 0;
    } else {
      this.silenceFrames += 1;
    }

    const hangExpired = this.silenceFrames >= SILENCE_HANG_FRAMES;
    const softSplit =
      this.utterance.length >= SOFT_MAX_FRAMES &&
      this.silenceFrames >= SOFT_PAUSE_FRAMES;

    if (hangExpired || softSplit) {
      const toEmit = this.utterance;
      this.utterance = [];
      this.speaking = false;
      this.silenceFrames = 0;
      this.framesSinceInterim = 0;
      this.emitIfValid(toEmit, events);
      return events;
    }

    if (this.utterance.length >= HARD_MAX_FRAMES) {
      const searchStart = Math.max(
        0,
        this.utterance.length - SEARCH_TAIL_FRAMES,
      );
      let splitIdx = this.utterance.length - 1;
      let lowestRms = Number.POSITIVE_INFINITY;
      for (let i = searchStart; i < this.utterance.length; i++) {
        if (this.utterance[i].rms < lowestRms) {
          lowestRms = this.utterance[i].rms;
          splitIdx = i;
        }
      }
      const head = this.utterance.slice(0, splitIdx + 1);
      const overlapStart = Math.max(0, splitIdx + 1 - OVERLAP_FRAMES);
      this.utterance = this.utterance.slice(overlapStart);
      this.silenceFrames = 0;
      this.framesSinceInterim = 0;
      this.emitIfValid(head, events);
      return events;
    }

    if (
      this.enableInterim &&
      this.framesSinceInterim >= INTERIM_INTERVAL_FRAMES
    ) {
      this.framesSinceInterim = 0;
      events.push({
        type: "interim",
        audio: concatFrames(this.utterance.map((frame) => frame.samples)),
      });
    }
    return events;
  }
}

export function encodeWav16kMono(samples: Float32Array): ArrayBuffer {
  const bytesPerSample = 2;
  const dataBytes = samples.length * bytesPerSample;
  const buffer = new ArrayBuffer(44 + dataBytes);
  const view = new DataView(buffer);

  const writeAscii = (offset: number, value: string) => {
    for (let i = 0; i < value.length; i++) {
      view.setUint8(offset + i, value.charCodeAt(i));
    }
  };

  writeAscii(0, "RIFF");
  view.setUint32(4, 36 + dataBytes, true);
  writeAscii(8, "WAVE");
  writeAscii(12, "fmt ");
  view.setUint32(16, 16, true); // PCM chunk size
  view.setUint16(20, 1, true); // PCM format
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, AUDIO_SAMPLE_RATE, true);
  view.setUint32(28, AUDIO_SAMPLE_RATE * bytesPerSample, true);
  view.setUint16(32, bytesPerSample, true);
  view.setUint16(34, 16, true); // bits per sample
  writeAscii(36, "data");
  view.setUint32(40, dataBytes, true);

  let offset = 44;
  for (let i = 0; i < samples.length; i++) {
    const clamped = Math.max(-1, Math.min(1, samples[i]));
    view.setInt16(
      offset,
      clamped < 0 ? Math.round(clamped * 0x8000) : Math.round(clamped * 0x7fff),
      true,
    );
    offset += 2;
  }
  return buffer;
}
