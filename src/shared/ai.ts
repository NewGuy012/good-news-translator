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

export interface ChatMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

export interface CloudProviderPreset {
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

export type CloudProviderPresetId = keyof typeof CLOUD_PROVIDERS;
export type CloudProviderId = "server" | CloudProviderPresetId;

export const ALLOWED_CLOUD_HOSTS: ReadonlySet<string> = new Set(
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

  const cleanGlossary = (params.glossary ?? "").trim().slice(0, MAX_GLOSSARY_LENGTH);
  if (cleanGlossary) {
    rules.push(`Church glossary (prefer these exact renderings):\n${cleanGlossary}`);
  }

  const messages: ChatMessage[] = [
    { role: "system", content: rules.join("\n") },
  ];

  const recent = (params.context ?? [])
    .filter((item) => item.sourceText.trim() && item.translatedText.trim())
    .slice(-MAX_CONTEXT_SEGMENTS);
  if (recent.length > 0) {
    const history = recent
      .map((item) => `${item.sourceText.trim()} => ${item.translatedText.trim()}`)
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
  const parts: string[] = [];
  const cleanGlossary = (glossary ?? "")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .join(", ");
  if (cleanGlossary) parts.push(cleanGlossary);

  const tail = (recentSource ?? "").trim().slice(-160);
  if (tail) parts.push(tail);

  return parts.join(" | ").slice(0, MAX_STT_PROMPT_LENGTH);
}

const NON_SPEECH_TAG_PATTERN =
  /\[[^\]]*\]|\((?:music|applause|laughter|silence|blank_audio|음악|박수|웃음|한숨|기침|침묵)\)|♪+/gi;

const HAS_WORD_CHAR_PATTERN = /[\p{L}\p{N}]/u;

function hasRepetitionLoop(text: string): boolean {
  const tokens = text
    .toLowerCase()
    .split(/\s+/)
    .map((token) => token.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, ""))
    .filter(Boolean);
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
  const normalized = lower
    .replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "")
    .trim();

  // Only drop boilerplate silence hallucinations, never ordinary gratitude like "Amen" or "감사합니다".
  for (const phrase of SUPPORTED_LANGUAGES[lang].hallucinations) {
    const p = phrase.toLowerCase();
    if (normalized === p || (stripped.length <= p.length + 12 && lower.includes(p))) {
      return "";
    }
  }

  if (hasRepetitionLoop(stripped)) {
    return "";
  }
  return stripped;
}

function normalizeToken(token: string): string {
  return token
    .toLowerCase()
    .replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "");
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
