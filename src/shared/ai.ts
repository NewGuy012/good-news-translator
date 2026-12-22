import {
  type Lang,
  MAX_CONTEXT_SEGMENTS,
  MAX_GLOSSARY_LENGTH,
  MAX_TOPIC_LENGTH,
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

interface GlossaryEntry {
  source: string;
  target: string;
  isCustom: boolean;
}

export const CORE_BIBLICAL_GLOSSARY: ReadonlyArray<
  readonly [ko: string, en: string]
> = [
  ["하나님", "God"],
  ["여호와", "the LORD"],
  ["주님", "Lord"],
  ["예수 그리스도", "Jesus Christ"],
  ["성부", "God the Father"],
  ["성자", "God the Son"],
  ["성령", "Holy Spirit"],
  ["삼위일체", "Trinity"],
  ["독생자", "one and only Son"],
  ["은혜", "grace"],
  ["구원", "salvation"],
  ["복음", "gospel"],
  ["영생", "eternal life"],
  ["십자가", "cross"],
  ["보혈", "precious blood"],
  ["부활", "resurrection"],
  ["승천", "ascension"],
  ["재림", "second coming"],
  ["회개", "repentance"],
  ["죄사함", "forgiveness of sins"],
  ["칭의", "justification"],
  ["성화", "sanctification"],
  ["구속", "redemption"],
  ["언약", "covenant"],
  ["멸망", "perish"],
  ["천국", "Kingdom of Heaven"],
  ["하나님 나라", "Kingdom of God"],
  ["말씀", "the Word"],
  ["성경", "Scripture"],
  ["믿음", "faith"],
  ["소망", "hope"],
  ["사랑", "love"],
  ["순종", "obedience"],
  ["겸손", "humility"],
  ["평강", "peace"],
  ["축복", "blessing"],
  ["기도", "prayer"],
  ["중보기도", "intercessory prayer"],
  ["예배", "worship"],
  ["찬양", "praise"],
  ["경배", "adoration"],
  ["교회", "church"],
  ["성찬", "Communion"],
  ["세례", "baptism"],
  ["십일조", "tithe"],
  ["헌금", "offering"],
  ["축도", "benediction"],
  ["사도신경", "Apostles' Creed"],
  ["주기도문", "the Lord's Prayer"],
  ["간증", "testimony"],
  ["사명", "calling"],
  ["제자", "disciple"],
  ["선교", "mission"],
  ["전도", "evangelism"],
  ["목자", "shepherd"],
  ["광야", "wilderness"],
  ["가나안", "Canaan"],
  ["할렐루야", "Hallelujah"],
  ["아멘", "Amen"],
  ["목사님", "Pastor"],
  ["장로님", "Elder"],
  ["권사님", "Deaconess"],
  ["집사님", "Deacon"],
  ["전도사님", "Evangelist"],
  ["성도님", "believer"],
];

export const BIBLE_BOOKS_GLOSSARY: ReadonlyArray<
  readonly [ko: string, en: string]
> = [
  ["창세기", "Genesis"],
  ["출애굽기", "Exodus"],
  ["레위기", "Leviticus"],
  ["민수기", "Numbers"],
  ["신명기", "Deuteronomy"],
  ["여호수아", "Joshua"],
  ["사사기", "Judges"],
  ["룻기", "Ruth"],
  ["사무엘상", "1 Samuel"],
  ["사무엘하", "2 Samuel"],
  ["열왕기상", "1 Kings"],
  ["열왕기하", "2 Kings"],
  ["역대상", "1 Chronicles"],
  ["역대하", "2 Chronicles"],
  ["에스라", "Ezra"],
  ["느헤미야", "Nehemiah"],
  ["에스더", "Esther"],
  ["욥기", "Job"],
  ["시편", "Psalms"],
  ["잠언", "Proverbs"],
  ["전도서", "Ecclesiastes"],
  ["아가", "Song of Songs"],
  ["이사야", "Isaiah"],
  ["예레미야", "Jeremiah"],
  ["예레미야애가", "Lamentations"],
  ["에스겔", "Ezekiel"],
  ["다니엘", "Daniel"],
  ["호세아", "Hosea"],
  ["요엘", "Joel"],
  ["아모스", "Amos"],
  ["오바댜", "Obadiah"],
  ["요나", "Jonah"],
  ["미가", "Micah"],
  ["나훔", "Nahum"],
  ["하박국", "Habakkuk"],
  ["스바냐", "Zephaniah"],
  ["학개", "Haggai"],
  ["스가랴", "Zechariah"],
  ["말라기", "Malachi"],
  ["마태복음", "Matthew"],
  ["마가복음", "Mark"],
  ["누가복음", "Luke"],
  ["요한복음", "John"],
  ["사도행전", "Acts"],
  ["로마서", "Romans"],
  ["고린도전서", "1 Corinthians"],
  ["고린도후서", "2 Corinthians"],
  ["갈라디아서", "Galatians"],
  ["에베소서", "Ephesians"],
  ["빌립보서", "Philippians"],
  ["골로새서", "Colossians"],
  ["데살로니가전서", "1 Thessalonians"],
  ["데살로니가후서", "2 Thessalonians"],
  ["디모데전서", "1 Timothy"],
  ["디모데후서", "2 Timothy"],
  ["디도서", "Titus"],
  ["빌레몬서", "Philemon"],
  ["히브리서", "Hebrews"],
  ["야고보서", "James"],
  ["베드로전서", "1 Peter"],
  ["베드로후서", "2 Peter"],
  ["요한일서", "1 John"],
  ["요한이서", "2 John"],
  ["요한삼서", "3 John"],
  ["유다서", "Jude"],
  ["요한계시록", "Revelation"],
];

function pairToEntry(
  pair: readonly [ko: string, en: string],
  swap: boolean,
): GlossaryEntry {
  return {
    source: swap ? pair[1] : pair[0],
    target: swap ? pair[0] : pair[1],
    isCustom: false,
  };
}

function isAsciiWordChar(ch: string): boolean {
  const code = ch.charCodeAt(0);
  return (
    (code >= 48 && code <= 57) ||
    (code >= 65 && code <= 90) ||
    (code >= 97 && code <= 122) ||
    code === 95
  );
}

function matchesTerm(haystackLower: string, term: string, lang: Lang): boolean {
  const needle = term.toLowerCase();
  if (!needle) return false;
  if (lang !== "en") return haystackLower.includes(needle);
  let start = 0;
  while (start <= haystackLower.length - needle.length) {
    const idx = haystackLower.indexOf(needle, start);
    if (idx === -1) return false;
    const beforeOk = idx === 0 || !isAsciiWordChar(haystackLower[idx - 1]);
    const end = idx + needle.length;
    const afterOk =
      end === haystackLower.length || !isAsciiWordChar(haystackLower[end]);
    if (beforeOk && afterOk) return true;
    start = idx + 1;
  }
  return false;
}

function matchBibleBooks(
  text: string,
  srcLang: Lang,
  tgtLang: Lang,
): GlossaryEntry[] {
  const lower = text.trim().toLowerCase();
  if (!lower) return [];
  const swap = srcLang === "en" && tgtLang === "ko";
  const matched: GlossaryEntry[] = [];
  for (const pair of BIBLE_BOOKS_GLOSSARY) {
    const entry = pairToEntry(pair, swap);
    if (matchesTerm(lower, entry.source, srcLang)) {
      matched.push(entry);
    }
  }
  return matched;
}

function normalizeTopic(topic?: string): string {
  return (topic ?? "").trim().replace(/\s+/g, " ").slice(0, MAX_TOPIC_LENGTH);
}

export function parseCustomGlossary(
  customGlossary?: string,
): Array<{ source: string; target: string }> {
  const bounded = (customGlossary ?? "").trim().slice(0, MAX_GLOSSARY_LENGTH);
  if (!bounded) return [];
  const bySource = new Map<string, { source: string; target: string }>();
  for (const rawLine of bounded.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    const eqIdx = line.indexOf("=");
    if (eqIdx === -1) {
      const key = line.toLowerCase();
      if (!bySource.has(key)) {
        bySource.set(key, { source: line, target: "" });
      }
      continue;
    }
    const source = line.slice(0, eqIdx).trim();
    const target = line.slice(eqIdx + 1).trim();
    if (!source || !target) continue;
    bySource.set(source.toLowerCase(), { source, target });
  }
  return Array.from(bySource.values());
}

export function parseGlossaryEntries(
  customGlossary?: string,
  srcLang: Lang = "ko",
  tgtLang: Lang = "en",
): GlossaryEntry[] {
  const bySource = new Map<string, GlossaryEntry>();
  const swapCore = srcLang === "en" && tgtLang === "ko";
  for (const pair of CORE_BIBLICAL_GLOSSARY) {
    const entry = pairToEntry(pair, swapCore);
    bySource.set(entry.source.toLowerCase(), entry);
  }

  for (const { source, target } of parseCustomGlossary(customGlossary)) {
    const key = source.toLowerCase();
    if (!target && bySource.has(key)) continue;
    bySource.set(key, { source, target, isCustom: true });
  }
  return Array.from(bySource.values());
}

function formatGlossaryLines(entries: readonly GlossaryEntry[]): string {
  return entries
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
  topic?: string;
}): ChatMessage[] {
  const srcName = SUPPORTED_LANGUAGES[params.srcLang].name;
  const tgtName = SUPPORTED_LANGUAGES[params.tgtLang].name;
  const topic = normalizeTopic(params.topic);
  const rules = [
    `You are a live church sermon interpreter translating from ${srcName} to ${tgtName}.`,
    "Preserve a reverent, natural pastoral tone—not stiff word-for-word literalism and not overly casual slang.",
    "Use faithful theological and biblical terminology and standard book/chapter:verse references (e.g., Ephesians 2:8 / 에베소서 2장 8절).",
    "Translate every name, title, and key phrase faithfully without omitting details.",
    "Maintain continuity across prayers, Scripture exposition, pronouns, and extended metaphors using any recent context below.",
    "Never converse, greet back, answer questions, or add commentary. Output ONLY the translation text with no explanations, quotation marks, labels, or preamble.",
  ];

  // Keep system prompt static across turns (rules + topic) for LLM KV-cache reuse,
  // and pass only current-line matched glossary terms in the user turn so 4B attention stays sharp.
  if (topic) {
    rules.push(`Today's sermon topic / Scripture: ${topic}`);
  }

  const recent = (params.context ?? [])
    .filter((item) => item.sourceText.trim() && item.translatedText.trim())
    .slice(-MAX_CONTEXT_SEGMENTS);
  const sourceText = params.text.trim();
  const matchedTerms = selectMatchedGlossaryTerms({
    sourceText,
    srcLang: params.srcLang,
    tgtLang: params.tgtLang,
    glossary: params.glossary,
  });

  const userParts: string[] = [];
  if (matchedTerms.length > 0) {
    userParts.push(
      `Preferred glossary terms:\n${formatGlossaryLines(matchedTerms)}`,
    );
  }
  if (recent.length > 0) {
    const history = recent
      .map(
        (item) => `${item.sourceText.trim()} => ${item.translatedText.trim()}`,
      )
      .join("\n");
    userParts.push(
      `Recent sermon context for continuity (do not re-translate):\n${history}`,
    );
  }
  userParts.push(
    `Translate this ${srcName} line into ${tgtName}:\n${sourceText}`,
  );

  return [
    { role: "system", content: rules.join("\n") },
    { role: "user", content: userParts.join("\n\n") },
  ];
}

const MAX_COMPACT_TERMS = 16;
const MAX_TRANSLATEGEMMA_CONTEXT = 4;

export function buildTranslateGemmaPrompt(params: {
  text: string;
  srcLang: Lang;
  tgtLang: Lang;
  context?: readonly TranslationContextItem[];
  glossary?: string;
  topic?: string;
}): string {
  const srcName = SUPPORTED_LANGUAGES[params.srcLang].name;
  const tgtName = SUPPORTED_LANGUAGES[params.tgtLang].name;
  const sourceText = params.text.trim();
  const topic = normalizeTopic(params.topic);
  const matchedTerms = selectMatchedGlossaryTerms({
    sourceText,
    srcLang: params.srcLang,
    tgtLang: params.tgtLang,
    glossary: params.glossary,
  });
  const recent = (params.context ?? [])
    .filter((item) => item.sourceText.trim() && item.translatedText.trim())
    .slice(-MAX_TRANSLATEGEMMA_CONTEXT);

  const blocks = [
    `You are a professional ${srcName} (${params.srcLang}) to ${tgtName} (${params.tgtLang}) church sermon translator. Your goal is to accurately convey the reverent, natural pastoral tone, honorifics, and theological meaning of the original ${srcName} sermon while adhering to natural ${tgtName} grammar, biblical terminology, and standard Scripture references (e.g., Ephesians 2:8 / 에베소서 2장 8절). Recover omitted ${srcName} subjects or obvious phonetic speech-recognition errors from context when needed without inventing ideas. Produce only the ${tgtName} translation, without any additional explanations, quotation marks, or commentary.`,
  ];
  if (topic) {
    blocks.push(`Sermon topic / Scripture: ${topic}`);
  }
  if (matchedTerms.length > 0) {
    blocks.push(
      `Preferred glossary terms (use these exact renderings):\n${formatGlossaryLines(matchedTerms)}`,
    );
  }
  if (recent.length > 0) {
    const history = recent
      .map(
        (item) => `${item.sourceText.trim()} => ${item.translatedText.trim()}`,
      )
      .join("\n");
    blocks.push(
      `Recent sermon context for continuity (do not re-translate):\n${history}`,
    );
  }
  // TranslateGemma expects a double blank line right before the source text.
  blocks.push(
    `Please translate the following ${srcName} text into ${tgtName}:\n\n\n${sourceText}`,
  );
  return blocks.join("\n\n");
}

function consumeTerm(
  haystackLower: string,
  termLower: string,
  lang: Lang,
): string {
  if (lang !== "en") return haystackLower.replaceAll(termLower, " ");
  let out = "";
  let cursor = 0;
  while (cursor < haystackLower.length) {
    const idx = haystackLower.indexOf(termLower, cursor);
    if (idx === -1) {
      out += haystackLower.slice(cursor);
      break;
    }
    const end = idx + termLower.length;
    const beforeOk = idx === 0 || !isAsciiWordChar(haystackLower[idx - 1]);
    const afterOk =
      end === haystackLower.length || !isAsciiWordChar(haystackLower[end]);
    if (beforeOk && afterOk) {
      out += `${haystackLower.slice(cursor, idx)} `;
      cursor = end;
    } else {
      out += haystackLower.slice(cursor, idx + 1);
      cursor = idx + 1;
    }
  }
  return out;
}

function selectMatchedGlossaryTerms(params: {
  sourceText: string;
  srcLang: Lang;
  tgtLang: Lang;
  glossary?: string;
}): GlossaryEntry[] {
  const currentLower = params.sourceText.toLowerCase();
  if (!currentLower) return [];
  const entries = parseGlossaryEntries(
    params.glossary,
    params.srcLang,
    params.tgtLang,
  ).filter((entry) => entry.target.length > 0);
  const customKeys = new Set(
    entries
      .filter((entry) => entry.isCustom)
      .map((entry) => entry.source.toLowerCase()),
  );
  const currentBooks = matchBibleBooks(
    params.sourceText,
    params.srcLang,
    params.tgtLang,
  ).filter((entry) => !customKeys.has(entry.source.toLowerCase()));

  const byLongest = (list: GlossaryEntry[]) =>
    [...list].sort((a, b) => b.source.length - a.source.length);

  // Match custom overrides, then Bible books, then built-in terms (longest first), consuming
  // matched spans so shorter substrings like "목사님" don't conflict with "김목사님".
  const ordered = [
    ...byLongest(entries.filter((entry) => entry.isCustom)),
    ...byLongest(currentBooks),
    ...byLongest(entries.filter((entry) => !entry.isCustom)),
  ];
  const selected: GlossaryEntry[] = [];
  const seen = new Set<string>();
  let remaining = currentLower;
  for (const entry of ordered) {
    const key = entry.source.toLowerCase();
    if (
      seen.has(key) ||
      !matchesTerm(remaining, entry.source, params.srcLang)
    ) {
      continue;
    }
    seen.add(key);
    selected.push(entry);
    remaining = consumeTerm(remaining, key, params.srcLang);
    if (selected.length >= MAX_COMPACT_TERMS) break;
  }
  return selected;
}

export function buildHyMtPrompt(params: {
  text: string;
  srcLang: Lang;
  tgtLang: Lang;
  glossary?: string;
}): string {
  const sourceText = params.text.trim();
  const tgtName = SUPPORTED_LANGUAGES[params.tgtLang].name;
  const selected = selectMatchedGlossaryTerms({
    sourceText,
    srcLang: params.srcLang,
    tgtLang: params.tgtLang,
    glossary: params.glossary,
  });

  const sections: string[] = [];
  if (selected.length > 0) {
    sections.push(
      `Glossary (use these translations when applicable):\n${formatGlossaryLines(selected)}`,
    );
  }
  // Use Tencent's official non-Chinese XX<=>XX template; Chinese prompt templates pull KO->EN
  // outputs into Chinese, and raw context blocks cause HY-MT1.5-1.8B to re-translate prior lines.
  sections.push(
    `Translate the following segment into ${tgtName}, without additional explanation.\n\n${sourceText}`,
  );
  return sections.join("\n\n");
}

export function buildCompactSermonMessages(params: {
  text: string;
  srcLang: Lang;
  tgtLang: Lang;
  glossary?: string;
}): ChatMessage[] {
  const srcName = SUPPORTED_LANGUAGES[params.srcLang].name;
  const tgtName = SUPPORTED_LANGUAGES[params.tgtLang].name;
  const sourceText = params.text.trim();
  const selected = selectMatchedGlossaryTerms({
    sourceText,
    srcLang: params.srcLang,
    tgtLang: params.tgtLang,
    glossary: params.glossary,
  });

  // Keep 1.2B stateless with explicit user framing so greetings aren't answered as chat
  // and topic/prior lines aren't hallucinated or merged into the current translation.
  const sysLines = [
    `You are a ${srcName}-to-${tgtName} sermon translator. Translate the user's ${srcName} text into natural, reverent ${tgtName}. Output ONLY the ${tgtName} translation. Never converse, greet back, answer questions, or add extra sentences.`,
  ];
  if (selected.length > 0) {
    sysLines.push(
      `Glossary: ${selected.map((entry) => `${entry.source} = ${entry.target}`).join("; ")}`,
    );
  }

  return [
    { role: "system", content: sysLines.join("\n") },
    { role: "user", content: `Translate to ${tgtName}:\n${sourceText}` },
  ];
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
  topic?: string,
): string {
  const tail = (recentSource ?? "").trim().slice(-160);
  const tgtLang: Lang = srcLang === "ko" ? "en" : "ko";
  const normalizedTopic = normalizeTopic(topic);
  const topicBooks = matchBibleBooks(normalizedTopic, srcLang, tgtLang).map(
    (entry) => entry.source,
  );
  const entries = parseGlossaryEntries(glossary, srcLang, tgtLang);
  // Prioritize sermon topic + matched Bible books + custom glossary ahead of core biblical terms.
  const orderedTerms = [
    ...(normalizedTopic ? [normalizedTopic] : []),
    ...topicBooks,
    ...entries.filter((entry) => entry.isCustom).map((entry) => entry.source),
    ...entries.filter((entry) => !entry.isCustom).map((entry) => entry.source),
  ];
  const sep = " | ";
  const glossaryBudget = tail
    ? Math.max(0, MAX_STT_PROMPT_LENGTH - sep.length - tail.length)
    : MAX_STT_PROMPT_LENGTH;

  let termsText = "";
  const seen = new Set<string>();
  for (const term of orderedTerms) {
    const key = term.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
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

const NOVELTY_VOICES = new Set([
  "albert",
  "bad news",
  "bahh",
  "bells",
  "boing",
  "bubbles",
  "cellos",
  "deranged",
  "fred",
  "good news",
  "jester",
  "junior",
  "kathy",
  "organ",
  "pipe organ",
  "ralph",
  "superstar",
  "trinoids",
  "whisper",
  "wobble",
  "zarvox",
]);

function voiceQualityScore(voice: {
  name: string;
  localService: boolean;
}): number {
  const lower = voice.name.toLowerCase();
  let score = 0;
  if (
    lower.includes("premium") ||
    lower.includes("enhanced") ||
    lower.includes("neural")
  ) {
    score += 10;
  } else if (
    lower.includes("natural") ||
    lower.includes("siri") ||
    lower.includes("google")
  ) {
    score += 6;
  }
  if (voice.localService) score += 1;
  return score;
}

export function rankNativeVoices<
  T extends { name: string; lang: string; localService: boolean },
>(voices: readonly T[], lang: Lang): T[] {
  return voices
    .filter(
      (voice) =>
        voice.lang.toLowerCase().startsWith(lang) &&
        !NOVELTY_VOICES.has(voice.name.toLowerCase()),
    )
    .sort(
      (a, b) =>
        voiceQualityScore(b) - voiceQualityScore(a) ||
        a.name.localeCompare(b.name),
    );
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
