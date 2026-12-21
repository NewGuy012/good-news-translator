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
    sttModel: "gpt-4o-transcribe",
    translateModel: "gpt-4o-mini",
  },
  groq: {
    label: "Groq",
    baseUrl: "https://api.groq.com/openai/v1",
    sttModel: "whisper-large-v3",
    translateModel: "llama-3.3-70b-versatile",
  },
  gemini: {
    label: "Google Gemini",
    baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
    sttModel: "gemini-2.5-flash",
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

export interface GlossaryEntry {
  source: string;
  target: string;
  isCustom: boolean;
}

const CORE_BIBLICAL_GLOSSARY: ReadonlyArray<readonly [ko: string, en: string]> =
  [
    ["하나님", "God"],
    ["예수 그리스도", "Jesus Christ"],
    ["성령", "Holy Spirit"],
    ["독생자", "one and only Son"],
    ["은혜", "grace"],
    ["구원", "salvation"],
    ["복음", "gospel"],
    ["영생", "eternal life"],
    ["십자가", "cross"],
    ["부활", "resurrection"],
    ["회개", "repentance"],
    ["멸망", "perish"],
    ["말씀", "the Word"],
    ["믿음", "faith"],
    ["기도", "prayer"],
    ["예배", "worship"],
    ["교회", "church"],
    ["아멘", "Amen"],
  ];

export function parseGlossaryEntries(
  customGlossary?: string,
  srcLang: Lang = "ko",
  tgtLang: Lang = "en",
): GlossaryEntry[] {
  const bySource = new Map<string, GlossaryEntry>();
  const swapCore = srcLang === "en" && tgtLang === "ko";
  for (const [ko, en] of CORE_BIBLICAL_GLOSSARY) {
    const source = swapCore ? en : ko;
    const target = swapCore ? ko : en;
    bySource.set(source.toLowerCase(), { source, target, isCustom: false });
  }

  const bounded = (customGlossary ?? "").trim().slice(0, MAX_GLOSSARY_LENGTH);
  if (bounded) {
    for (const rawLine of bounded.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line) continue;
      const eqIdx = line.indexOf("=");
      if (eqIdx === -1) {
        const key = line.toLowerCase();
        if (!bySource.has(key)) {
          bySource.set(key, { source: line, target: "", isCustom: true });
        }
        continue;
      }
      const source = line.slice(0, eqIdx).trim();
      const target = line.slice(eqIdx + 1).trim();
      if (!source || !target) continue;
      bySource.set(source.toLowerCase(), { source, target, isCustom: true });
    }
  }
  return Array.from(bySource.values());
}

function formatGlossaryLines(
  entries: readonly GlossaryEntry[],
  onlyCustom = false,
): string {
  return entries
    .filter((entry) => !onlyCustom || entry.isCustom)
    .map((entry) =>
      entry.target ? `${entry.source} = ${entry.target}` : entry.source,
    )
    .join("\n");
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
    "If the source text has obvious phonetic speech-recognition errors (especially Korean church/Scripture terms or names), silently recover the intended meaning from context and the glossary without inventing unstated ideas.",
    "Smooth out minor spoken disfluencies or brief code-switching while keeping the speaker's full meaning and reverence.",
    "Output ONLY the translation text with no explanations, quotation marks, labels, or preamble.",
  ];

  const entries = parseGlossaryEntries(
    params.glossary,
    params.srcLang,
    params.tgtLang,
  );
  const glossaryText = formatGlossaryLines(entries);
  if (glossaryText) {
    rules.push(
      `Church glossary (prefer these exact renderings):\n${glossaryText}`,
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

const MAX_HY_MT_TERMS = 8;

export function buildHyMtPrompt(params: {
  text: string;
  srcLang: Lang;
  tgtLang: Lang;
  context?: readonly TranslationContextItem[];
  glossary?: string;
}): string {
  const sourceText = params.text.trim();
  const sourceLower = sourceText.toLowerCase();
  const tgtName = SUPPORTED_LANGUAGES[params.tgtLang].name;
  const entries = parseGlossaryEntries(
    params.glossary,
    params.srcLang,
    params.tgtLang,
  ).filter((entry) => entry.target.length > 0);

  // Prefer entries directly mentioned in the current line, then host custom entries.
  const matched = entries.filter((entry) =>
    sourceLower.includes(entry.source.toLowerCase()),
  );
  const selected: GlossaryEntry[] = [];
  const seen = new Set<string>();
  for (const entry of [
    ...matched.filter((item) => item.isCustom),
    ...matched.filter((item) => !item.isCustom),
    ...entries.filter((item) => item.isCustom),
  ]) {
    const key = entry.source.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    selected.push(entry);
    if (selected.length >= MAX_HY_MT_TERMS) break;
  }

  const sections: string[] = [];
  if (selected.length > 0) {
    const termLines = selected
      .map((entry) => `${entry.source} 翻译成 ${entry.target}`)
      .join("\n");
    sections.push(`参考下面的翻译：\n${termLines}`);
  }

  const recentSources = (params.context ?? [])
    .map((item) => item.sourceText.trim())
    .filter(Boolean)
    .slice(-2);
  if (recentSources.length > 0) {
    sections.push(
      `Previous context (for reference only, do not translate):\n${recentSources.join("\n")}`,
    );
  }

  sections.push(
    `Translate the following segment into ${tgtName}, without additional explanation.\n\n${sourceText}`,
  );
  return sections.join("\n\n");
}

const THINK_BLOCK_PATTERN = /<think>[\s\S]*?<\/think>/gi;
const UNCLOSED_THINK_PATTERN = /<think>[\s\S]*$/i;

export function stripThinkingTags(text: string): string {
  const cleaned = text
    .replace(THINK_BLOCK_PATTERN, "")
    .replace(UNCLOSED_THINK_PATTERN, "")
    .trim();
  if (cleaned.length >= 2) {
    const first = cleaned[0];
    const last = cleaned[cleaned.length - 1];
    if (
      (first === '"' &&
        last === '"' &&
        cleaned.indexOf('"', 1) === cleaned.length - 1) ||
      (first === "“" &&
        last === "”" &&
        cleaned.indexOf("”", 1) === cleaned.length - 1)
    ) {
      return cleaned.slice(1, -1).trim();
    }
  }
  return cleaned;
}

export function buildSermonSttPrompt(
  srcLang: Lang,
  glossary?: string,
  recentSource?: string,
): string {
  const tail = (recentSource ?? "").trim().slice(-160);
  const tgtLang: Lang = srcLang === "ko" ? "en" : "ko";
  const entries = parseGlossaryEntries(glossary, srcLang, tgtLang);
  // Keep host-specific terms ahead of built-in biblical terms so they always fit budget.
  const orderedTerms = [
    ...entries.filter((entry) => entry.isCustom).map((entry) => entry.source),
    ...entries.filter((entry) => !entry.isCustom).map((entry) => entry.source),
  ];
  const sep = " | ";
  const glossaryBudget = tail
    ? Math.max(0, MAX_STT_PROMPT_LENGTH - sep.length - tail.length)
    : MAX_STT_PROMPT_LENGTH;

  let termsText = "";
  for (const term of orderedTerms) {
    const candidate = termsText ? `${termsText}, ${term}` : term;
    if (candidate.length > glossaryBudget) break;
    termsText = candidate;
  }

  if (!termsText) return tail;
  if (!tail) return termsText;
  return `${termsText}${sep}${tail}`;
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
const TRAILING_SILENCE_FRAMES = 5; // ~160 ms natural tail after last voiced frame
const MIN_UTTERANCE_SAMPLES = AUDIO_SAMPLE_RATE * 0.45;
const MIN_VOICED_FRAMES = 6; // ~192 ms actual speech
const MIN_VOICED_RATIO = 0.2;
const SILENCE_HANG_FRAMES = Math.round(900 / VAD_FRAME_MS); // ~896 ms rhetorical pause tolerance
const SOFT_MAX_FRAMES = Math.round(8_000 / VAD_FRAME_MS); // ~8.0 s Korean clause completion
const SOFT_PAUSE_FRAMES = Math.round(350 / VAD_FRAME_MS); // ~352 ms breath pause
const HARD_MAX_FRAMES = Math.round(16_000 / VAD_FRAME_MS); // ~16 s safety cap
const SEARCH_TAIL_FRAMES = Math.round(1_500 / VAD_FRAME_MS); // final ~1.5 s dip search
const OVERLAP_FRAMES = Math.round(450 / VAD_FRAME_MS); // ~448 ms overlap on hard split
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

  private trimIfValid(frames: readonly BufferedFrame[]): Float32Array | null {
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
      return null;
    }
    const activeSpan = lastVoiced - firstVoiced + 1;
    if (voicedCount / activeSpan < MIN_VOICED_RATIO) return null;

    const endIdx = Math.min(
      frames.length,
      lastVoiced + 1 + TRAILING_SILENCE_FRAMES,
    );
    return concatFrames(frames.slice(0, endIdx).map((frame) => frame.samples));
  }

  private emitIfValid(
    frames: readonly BufferedFrame[],
    events: ChunkEvent[],
  ): void {
    const audio = this.trimIfValid(frames);
    if (!audio) return;
    events.push({ type: "utterance", audio });
  }

  private trailingUnvoicedPreRoll(
    frames: readonly BufferedFrame[],
  ): BufferedFrame[] {
    let i = frames.length;
    while (
      i > 0 &&
      !frames[i - 1].voiced &&
      frames.length - i < PRE_ROLL_FRAMES
    ) {
      i -= 1;
    }
    return frames.slice(i);
  }

  flush(): ChunkEvent[] {
    const events: ChunkEvent[] = [];
    if (this.utterance.length > 0) {
      this.emitIfValid(this.utterance, events);
    }
    this.reset();
    return events;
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
      this.preRoll = this.trailingUnvoicedPreRoll(toEmit);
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
