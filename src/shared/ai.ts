import {
  MAX_SERMON_NOTES_LENGTH,
  MAX_TOPIC_LENGTH,
  formatGlossaryLines,
  normalizeBoundedText,
  selectMatchedGlossaryTerms,
} from "./glossary.ts";
import { type Lang, SUPPORTED_LANGUAGES } from "./protocol.ts";

import { splitCompletedSentences } from "./transcript.ts";

export {
  BIBLE_BOOKS_GLOSSARY,
  MAX_GLOSSARY_LENGTH,
  MAX_SERMON_NOTES_LENGTH,
  MAX_TOPIC_LENGTH,
  formatGlossaryFile,
  listGlossaryDisplayEntries,
  parseCustomGlossary,
  parseGlossaryEntries,
  parseImportedGlossaryText,
} from "./glossary.ts";
export {
  applyConservativeSttCorrections,
  cleanTranscriptText,
  isIncompleteClause,
  pickInterimCommit,
  splitCompletedSentences,
  stripCommittedPrefix,
  trimBoundaryOverlap,
} from "./transcript.ts";
export {
  type ChunkEvent,
  LOCAL_VAD_OPTIONS,
  VadChunker,
  type VadChunkerOptions,
} from "./vad.ts";
export { rankNativeVoices, voiceMatchesLang } from "./voices.ts";

export const MAX_CONTEXT_SEGMENTS = 1;
const MAX_CONTEXT_ITEM_CHARS = 240;
export const MAX_MANUAL_CHUNK_CHARS = 450;

export interface TranslationContextItem {
  sourceText: string;
  translatedText: string;
}

export interface ChatMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

export function computeMaxTranslationTokens(
  text: string,
  tgtLang: Lang,
): number {
  const len = text.trim().length;
  const est =
    tgtLang === "en" ? Math.ceil(len * 2.4) + 32 : Math.ceil(len * 1.3) + 32;
  return Math.min(384, Math.max(64, est));
}

export function validateLocalBaseUrl(rawUrl: string): string | null {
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
  const host = parsed.hostname.toLowerCase();
  const isLocalHttp =
    parsed.protocol === "http:" &&
    (host === "localhost" ||
      host === "127.0.0.1" ||
      host === "[::1]" ||
      (host.endsWith(".local") &&
        host.length > ".local".length &&
        !host.startsWith(".")));
  if (parsed.protocol !== "https:" && !isLocalHttp) return null;
  return `${parsed.origin}${parsed.pathname.replace(/\/+$/, "")}`;
}

function formatRecentContext(
  context: readonly TranslationContextItem[] | undefined,
): string {
  return (context ?? [])
    .filter((item) => item.sourceText.trim() && item.translatedText.trim())
    .slice(-MAX_CONTEXT_SEGMENTS)
    .map(
      (item) =>
        `${item.sourceText.trim().slice(0, MAX_CONTEXT_ITEM_CHARS)} => ${item.translatedText.trim().slice(0, MAX_CONTEXT_ITEM_CHARS)}`,
    )
    .join("\n");
}

export function buildSermonTranslationMessages(params: {
  text: string;
  srcLang: Lang;
  tgtLang: Lang;
  context?: readonly TranslationContextItem[];
  glossary?: string;
  weeklyGlossary?: string;
  topic?: string;
  notes?: string;
}): ChatMessage[] {
  const srcName = SUPPORTED_LANGUAGES[params.srcLang].name;
  const tgtName = SUPPORTED_LANGUAGES[params.tgtLang].name;
  const topic = normalizeBoundedText(params.topic, MAX_TOPIC_LENGTH);
  const notes = normalizeBoundedText(params.notes, MAX_SERMON_NOTES_LENGTH);
  // Keep system prompt static across turns (rules + topic + optional notes) for LLM KV-cache reuse,
  // keep context tight (1 recent line) for low prefill latency, and put dynamic
  // matched glossary terms right before the target line so attention stays sharp.
  const rules = [
    `You are a live church sermon interpreter (${srcName} to ${tgtName}). Keep a natural, reverent pastoral tone and faithful biblical terms.`,
    "Translate ONLY what was actually spoken—never add unstated verses, citations, or [Name] brackets.",
  ];
  if (params.srcLang === "ko" && params.tgtLang === "en") {
    rules.push(
      "Natural NIV/ESV English (no thee/thou; understand KRV archaic forms like 가라사대/~하사/애굽/다메섹). Recover omitted subjects (God/He/Christ/we; -시-/께서=3rd person outside prayer; complete clauses). Natural church idioms (역사하시다=work powerfully). Fix STT typos/spacing and spoken refs (보열=precious blood, 회계=repent, 구언=salvation, 여호아=the LORD, 두 장 사 절=2:4).",
    );
  } else if (params.srcLang === "en" && params.tgtLang === "ko") {
    rules.push(
      "Use natural, reverent Korean pastoral speech (하십시오체: -습니다/-십니다, never plain -다; prayerful endings for prayers), pure Hangul (no Hanja), and standard 개역개정 (NKRV) terms and references without extra spaces (e.g., 로마서 8장 28절).",
    );
  }
  rules.push(
    "Never converse or add commentary. Output ONLY the translation with no quotes, labels, or preamble.",
  );
  if (topic) {
    rules.push(
      `Background sermon topic (never substitute into verses spoken in the line): ${topic}`,
    );
  }
  if (notes) {
    rules.push(
      `Background sermon notes (context only — never copy or add unstated points or verses): ${notes}`,
    );
  }

  const history = formatRecentContext(params.context);
  const sourceText = params.text.trim();
  const matchedTerms = selectMatchedGlossaryTerms({
    sourceText,
    srcLang: params.srcLang,
    tgtLang: params.tgtLang,
    glossary: params.glossary,
    weeklyGlossary: params.weeklyGlossary,
  });

  const userParts: string[] = [];
  if (history) {
    userParts.push(`Context (do not re-translate):\n${history}`);
  }
  if (matchedTerms.length > 0) {
    userParts.push(
      `Glossary (use exact terms):\n${formatGlossaryLines(matchedTerms)}`,
    );
  }
  userParts.push(`Translate to ${tgtName}:\n${sourceText}`);

  return [
    { role: "system", content: rules.join("\n") },
    { role: "user", content: userParts.join("\n\n") },
  ];
}

const THINK_BLOCK_PATTERN = /<think>[\s\S]*?<\/think>/gi;
const UNCLOSED_THINK_PATTERN = /<think>[\s\S]*$/i;
const GEMMA_CHANNEL_PATTERN = /<\|channel>thought[\s\S]*?<channel\|>/gi;
const UNCLOSED_GEMMA_CHANNEL_PATTERN = /<\|channel>thought[\s\S]*$/i;
const LEADING_META_LABEL_PATTERN =
  /^(?:translation|english|korean|output|translated text)\s*:\s+/i;
const SPECIAL_STOP_TOKEN_PATTERN =
  /<\|(?:eot_id|im_end|endofturn|end_of_text)\|>|<end_of_turn>|<turn\|>|<\/s>/gi;
const PARTIAL_TAG_PREFIX_PATTERN =
  /<(?:t(?:h(?:i(?:n(?:k)?)?)?)?|\|(?:c(?:h(?:a(?:n(?:n(?:e(?:l)?)?)?)?)?)?)?)?$/i;
const PARTIAL_LABEL_PREFIX_PATTERN =
  /^(?:translation|english|korean|output|translated text)\s*:?$/i;

export function stripThinkingTags(text: string): string {
  let cleaned = text
    .replace(THINK_BLOCK_PATTERN, "")
    .replace(UNCLOSED_THINK_PATTERN, "")
    .replace(GEMMA_CHANNEL_PATTERN, "")
    .replace(UNCLOSED_GEMMA_CHANNEL_PATTERN, "")
    .replace(SPECIAL_STOP_TOKEN_PATTERN, "")
    .trim();
  const withoutLabel = cleaned.replace(LEADING_META_LABEL_PATTERN, "").trim();
  if (withoutLabel) cleaned = withoutLabel;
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

export function createStreamCleaner(): {
  push: (piece: string) => string | null;
  finish: () => string;
} {
  let accumulated = "";
  let lastVisible = "";
  return {
    push(piece: string): string | null {
      accumulated += piece;
      const stripped = stripThinkingTags(accumulated);
      if (
        !stripped ||
        PARTIAL_TAG_PREFIX_PATTERN.test(stripped) ||
        PARTIAL_LABEL_PREFIX_PATTERN.test(stripped) ||
        (stripped.startsWith('"') && !stripped.slice(1).includes('"')) ||
        (stripped.startsWith("“") && !stripped.slice(1).includes("”"))
      ) {
        return null;
      }
      if (stripped === lastVisible) return null;
      lastVisible = stripped;
      return stripped;
    },
    finish(): string {
      return stripThinkingTags(accumulated);
    },
  };
}

// Split long pasted passages at sentence boundaries so neither token caps nor -c 2048 truncate them.
export function splitManualPassage(
  text: string,
  lang: Lang,
  maxChars = MAX_MANUAL_CHUNK_CHARS,
): string[] {
  const trimmed = text.trim();
  if (!trimmed || trimmed.length <= maxChars) return trimmed ? [trimmed] : [];
  const { completed, remainder } = splitCompletedSentences(trimmed, lang);
  const parts = [...completed, ...(remainder ? [remainder] : [])];
  const chunks: string[] = [];
  let current = "";
  for (const part of parts) {
    if (part.length > maxChars) {
      if (current) {
        chunks.push(current);
        current = "";
      }
      let rest = part;
      while (rest.length > maxChars) {
        const cut = rest.lastIndexOf(" ", maxChars);
        const idx = cut > maxChars * 0.4 ? cut : maxChars;
        chunks.push(rest.slice(0, idx).trim());
        rest = rest.slice(idx).trim();
      }
      if (rest) current = rest;
      continue;
    }
    const candidate = current ? `${current} ${part}` : part;
    if (candidate.length <= maxChars) {
      current = candidate;
    } else {
      if (current) chunks.push(current);
      current = part;
    }
  }
  if (current) chunks.push(current);
  return chunks;
}
