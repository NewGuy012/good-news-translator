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

interface StructuredTranslateMessage {
  role: "user";
  content: Array<{
    type: "text";
    source_lang_code: Lang;
    target_lang_code: Lang;
    text: string;
  }>;
}

// Keep under ~160 Whisper BPE tokens for Korean (~0.85–1.0 tok/char) so neither
// Browser WebGPU (160-token cap) nor whisper.cpp (224-token cap) truncates topic/glossary.
export const MAX_STT_PROMPT_LENGTH = 180;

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
      host.endsWith(".local"));
  if (parsed.protocol !== "https:" && !isLocalHttp) return null;
  return `${parsed.origin}${parsed.pathname.replace(/\/+$/, "")}`;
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
  ["하나님 아버지", "God the Father"],
  ["여호와", "the LORD"],
  ["주님", "Lord"],
  ["예수님", "Jesus"],
  ["예수 그리스도", "Jesus Christ"],
  ["주 예수 그리스도", "the Lord Jesus Christ"],
  ["성부", "God the Father"],
  ["성자", "God the Son"],
  ["성령", "Holy Spirit"],
  ["성령님", "Holy Spirit"],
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
  ["거듭남", "being born again"],
  ["죄사함", "forgiveness of sins"],
  ["칭의", "justification"],
  ["성화", "sanctification"],
  ["구속", "redemption"],
  ["언약", "covenant"],
  ["심판", "judgment"],
  ["멸망", "perish"],
  ["천국", "Kingdom of Heaven"],
  ["하나님 나라", "Kingdom of God"],
  ["말씀", "the Word"],
  ["본문", "Scripture passage"],
  ["성경", "Scripture"],
  ["구약", "Old Testament"],
  ["신약", "New Testament"],
  ["복음서", "the Gospels"],
  ["율법", "the Law"],
  ["시편 기자", "the Psalmist"],
  ["믿음", "faith"],
  ["소망", "hope"],
  ["사랑", "love"],
  ["순종", "obedience"],
  ["헌신", "devotion"],
  ["순교", "martyrdom"],
  ["겸손", "humility"],
  ["평강", "peace"],
  ["축복", "blessing"],
  ["시험", "trial"],
  ["연단", "refining"],
  ["우상", "idol"],
  ["기도", "prayer"],
  ["대표기도", "congregational prayer"],
  ["통성기도", "united prayer aloud"],
  ["중보기도", "intercessory prayer"],
  ["기도 제목", "prayer request"],
  ["기도하시겠습니다", "Let us pray"],
  ["묵상", "meditation"],
  ["심방", "pastoral visitation"],
  ["예배", "worship"],
  ["주일 예배", "Sunday worship service"],
  ["새벽 기도", "early morning prayer"],
  ["수요 예배", "Wednesday service"],
  ["금요 기도회", "Friday prayer meeting"],
  ["수련회", "retreat"],
  ["새신자", "newcomer"],
  ["청년부", "young adult ministry"],
  ["설교", "sermon"],
  ["강단", "pulpit"],
  ["교제", "fellowship"],
  ["구역", "small group"],
  ["찬양", "praise"],
  ["찬송가", "hymn"],
  ["성가대", "choir"],
  ["경배", "adoration"],
  ["교회", "church"],
  ["성찬식", "Communion service"],
  ["성찬", "Communion"],
  ["세례", "baptism"],
  ["십일조", "tithe"],
  ["헌금", "offering"],
  ["봉헌", "offering"],
  ["축도", "benediction"],
  ["긍휼", "compassion"],
  ["사도신경", "Apostles' Creed"],
  ["주기도문", "the Lord's Prayer"],
  ["간증", "testimony"],
  ["사명", "calling"],
  ["제자", "disciple"],
  ["사도", "apostle"],
  ["선지자", "prophet"],
  ["바리새인", "Pharisee"],
  ["천사", "angel"],
  ["사탄", "Satan"],
  ["마귀", "the devil"],
  ["선교", "mission"],
  ["전도", "evangelism"],
  ["목자", "shepherd"],
  ["광야", "wilderness"],
  ["가나안", "Canaan"],
  ["할렐루야", "Hallelujah"],
  ["아멘", "Amen"],
  ["담임목사님", "Senior Pastor"],
  ["부목사님", "Associate Pastor"],
  ["목사님", "Pastor"],
  ["장로님", "Elder"],
  ["권사님", "Deaconess"],
  ["안수집사님", "Ordained Deacon"],
  ["집사님", "Deacon"],
  ["전도사님", "Evangelist"],
  ["성도 여러분", "brothers and sisters"],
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

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function buildFlexibleKoPattern(termLower: string): RegExp {
  const parts = termLower.split(/\s+/).filter(Boolean).map(escapeRegex);
  return new RegExp(parts.join("\\s*"), "g");
}

function findEnglishTermSpan(
  haystackLower: string,
  needle: string,
  startFrom = 0,
): [start: number, end: number] | null {
  // Match exact phrase or simple plural/possessive inflections (trial→trials, testimony→testimonies).
  const variants =
    needle.endsWith("y") && needle.length > 2
      ? [needle, `${needle.slice(0, -1)}ies`]
      : [needle];
  let best: [number, number] | null = null;
  for (const variant of variants) {
    let cursor = startFrom;
    while (cursor <= haystackLower.length - variant.length) {
      const idx = haystackLower.indexOf(variant, cursor);
      if (idx === -1) break;
      const beforeOk = idx === 0 || !isAsciiWordChar(haystackLower[idx - 1]);
      if (beforeOk) {
        let end = idx + variant.length;
        if (
          end < haystackLower.length &&
          !isAsciiWordChar(haystackLower[end])
        ) {
          if (
            (haystackLower[end] === "'" || haystackLower[end] === "’") &&
            haystackLower[end + 1] === "s" &&
            (end + 2 === haystackLower.length ||
              !isAsciiWordChar(haystackLower[end + 2]))
          ) {
            end += 2;
          }
          if (!best || idx < best[0]) best = [idx, end];
          break;
        }
        if (end === haystackLower.length) {
          if (!best || idx < best[0]) best = [idx, end];
          break;
        }
        if (variant === needle) {
          for (const suffix of ["s", "es"]) {
            if (
              haystackLower.startsWith(suffix, end) &&
              (end + suffix.length === haystackLower.length ||
                !isAsciiWordChar(haystackLower[end + suffix.length]))
            ) {
              if (!best || idx < best[0]) best = [idx, end + suffix.length];
              break;
            }
          }
          if (best && best[0] === idx) break;
        }
      }
      cursor = idx + 1;
    }
  }
  return best;
}

function matchesTerm(haystackLower: string, term: string, lang: Lang): boolean {
  const needle = term.toLowerCase();
  if (!needle) return false;
  if (lang === "ko") {
    if (haystackLower.includes(needle)) return true;
    // Match multi-word Korean glossary entries even when Whisper omits internal spaces (e.g. "하나님나라").
    if (/\s/.test(needle)) {
      return haystackLower
        .replace(/\s+/g, "")
        .includes(needle.replace(/\s+/g, ""));
    }
    return false;
  }
  if (lang !== "en") return haystackLower.includes(needle);
  return findEnglishTermSpan(haystackLower, needle) !== null;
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
    const key = entry.source.toLowerCase();
    // Preserve primary pastoral rendering on reverse swaps (e.g. "God the Father" -> "하나님 아버지", not "성부").
    if (swapCore && bySource.has(key)) continue;
    bySource.set(key, entry);
  }

  for (const { source, target } of parseCustomGlossary(customGlossary)) {
    const key = source.toLowerCase();
    if (!target && bySource.has(key)) continue;
    bySource.set(key, { source, target, isCustom: true });
  }
  return Array.from(bySource.values());
}

export function listGlossaryDisplayEntries(
  customGlossary?: string,
  srcLang: Lang = "ko",
  tgtLang: Lang = "en",
): GlossaryEntry[] {
  const merged = parseGlossaryEntries(customGlossary, srcLang, tgtLang);
  const swap = srcLang === "en" && tgtLang === "ko";
  const byKey = new Map<string, GlossaryEntry>();
  for (const entry of merged) {
    byKey.set(entry.source.toLowerCase(), entry);
  }
  const bibleBooks: GlossaryEntry[] = [];
  for (const pair of BIBLE_BOOKS_GLOSSARY) {
    const entry = pairToEntry(pair, swap);
    const key = entry.source.toLowerCase();
    const existing = byKey.get(key);
    if (!existing || (existing.isCustom && !existing.target)) {
      byKey.delete(key);
      bibleBooks.push(entry);
    }
  }
  const custom: GlossaryEntry[] = [];
  const core: GlossaryEntry[] = [];
  for (const entry of byKey.values()) {
    (entry.isCustom ? custom : core).push(entry);
  }
  return [...custom, ...core, ...bibleBooks];
}

function formatGlossaryLines(entries: readonly GlossaryEntry[]): string {
  return entries
    .map((entry) =>
      entry.target ? `${entry.source} = ${entry.target}` : entry.source,
    )
    .join("\n");
}

function formatRecentContext(
  context: readonly TranslationContextItem[] | undefined,
  separator: string,
): string {
  return (context ?? [])
    .filter((item) => item.sourceText.trim() && item.translatedText.trim())
    .slice(-MAX_CONTEXT_SEGMENTS)
    .map((item) => `${item.sourceText.trim()} => ${item.translatedText.trim()}`)
    .join(separator);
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
  // Keep system prompt static across turns (rules + topic) for LLM KV-cache reuse,
  // keep context tight (1 recent line) for low prefill latency, and put dynamic
  // matched glossary terms right before the target line so attention stays sharp.
  const rules = [
    `You are a live church sermon interpreter (${srcName} to ${tgtName}). Preserve a reverent, natural pastoral tone and faithful biblical terminology (e.g., Ephesians 2:8 / 에베소서 2장 8절).`,
    "Translate ONLY what was actually spoken—never add unstated Scripture verses, verse citation tags, or placeholder brackets like [Name].",
  ];
  if (params.srcLang === "ko" && params.tgtLang === "en") {
    rules.push(
      "Use natural NIV/ESV cadence for Scripture. Recover omitted subjects (God, He, we) from honorifics (-시-, 께서) and context. Romanize Korean surnames accurately with titles (e.g., 김=Kim, 이=Lee, 박=Park, 최=Choi). Silently fix Korean STT homophone/spacing typos from church context (e.g., 보열=precious blood, 회계=repent).",
    );
  } else if (params.srcLang === "en" && params.tgtLang === "ko") {
    rules.push(
      "Use reverent Korean pastoral speech (하십시오체: -습니다/-십니다, never plain -다; prayerful endings for prayers), pure Korean/Hangul with no Chinese characters, and standard 개역개정 references without extra spaces (e.g., 로마서 8장 28절).",
    );
  }
  rules.push(
    "Never converse or add commentary. Output ONLY the translation text with no quotes, labels, or preamble.",
  );
  if (topic) {
    rules.push(
      `Background sermon topic (never substitute into verses spoken in the line): ${topic}`,
    );
  }

  const history = formatRecentContext(params.context, "\n");
  const sourceText = params.text.trim();
  const matchedTerms = selectMatchedGlossaryTerms({
    sourceText,
    srcLang: params.srcLang,
    tgtLang: params.tgtLang,
    glossary: params.glossary,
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

const MAX_COMPACT_TERMS = 16;

export function buildTranslateGemmaStructuredMessages(
  text: string,
  srcLang: Lang,
  tgtLang: Lang,
): StructuredTranslateMessage[] {
  return [
    {
      role: "user",
      content: [
        {
          type: "text",
          source_lang_code: srcLang,
          target_lang_code: tgtLang,
          text: text.trim(),
        },
      ],
    },
  ];
}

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
  const history = formatRecentContext(params.context, " | ");

  const guidance = [
    `You are a professional ${srcName} (${params.srcLang}) to ${tgtName} (${params.tgtLang}) translator. Convey the exact meaning in a reverent church sermon tone. Translate ONLY the words given: never add unstated Scripture lines, citation tags, or [Name] brackets. Preserve Korean surnames (이=Lee, 박=Park, 김=Kim) and fix obvious speech typos (보열=precious blood, 회계=repent).`,
  ];
  if (topic) {
    guidance.push(`Topic (background only): ${topic}.`);
  }
  if (history) {
    guidance.push(`Context: ${history}.`);
  }
  if (matchedTerms.length > 0) {
    guidance.push(
      `Glossary: ${matchedTerms.map((entry) => `${entry.source}=${entry.target}`).join("; ")}.`,
    );
  }
  // Keep Google's exact TranslateGemma closing instruction and double blank line before source text.
  guidance.push(
    `Produce only the ${tgtName} translation, without any additional explanations or commentary. Please translate the following ${srcName} text into ${tgtName}:\n\n\n${sourceText}`,
  );
  return guidance.join(" ");
}

function consumeTerm(
  haystackLower: string,
  termLower: string,
  lang: Lang,
): string {
  if (lang === "ko") {
    return /\s/.test(termLower)
      ? haystackLower.replace(buildFlexibleKoPattern(termLower), " ")
      : haystackLower.replaceAll(termLower, " ");
  }
  if (lang !== "en") return haystackLower.replaceAll(termLower, " ");
  let out = "";
  let cursor = 0;
  while (cursor < haystackLower.length) {
    const span = findEnglishTermSpan(haystackLower, termLower, cursor);
    if (!span) {
      out += haystackLower.slice(cursor);
      break;
    }
    out += `${haystackLower.slice(cursor, span[0])} `;
    cursor = span[1];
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

const THINK_BLOCK_PATTERN = /<think>[\s\S]*?<\/think>/gi;
const UNCLOSED_THINK_PATTERN = /<think>[\s\S]*$/i;
const GEMMA_CHANNEL_PATTERN = /<\|channel>thought[\s\S]*?<channel\|>/gi;
const UNCLOSED_GEMMA_CHANNEL_PATTERN = /<\|channel>thought[\s\S]*$/i;
const LEADING_META_LABEL_PATTERN =
  /^(?:translation|english|korean|output|translated text)\s*:\s+/i;
const SPECIAL_STOP_TOKEN_PATTERN =
  /<\|(?:eot_id|im_end|endofturn|end_of_text)\|>|<end_of_turn>|<\/s>/gi;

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

const HANGUL_PATTERN = /[가-힣]/;
const KO_TRAILING_NOISE_PATTERN = /[\s.·。"'”’)\]]+$/u;
const KO_DISCOURSE_OPENERS_WITH_YO = new Set([
  "그런데요",
  "그래서요",
  "왜냐하면요",
]);
const KO_FINAL_ENDINGS = [
  "습니다",
  "습니까",
  "십시오",
  "합시다",
  "읍시다",
  "옵소서",
  "소서",
  "시오",
  "해요",
  "예요",
  "이에요",
  "네요",
  "군요",
  "래요",
  "대요",
  "지요",
  "까요",
  "나요",
  "가요",
  "세요",
  "셔요",
  "어요",
  "아요",
  "여요",
  "워요",
  "와요",
  "봐요",
  "줘요",
  "돼요",
  "거예요",
  "거든요",
  "잖아요",
  "말이에요",
  "인데요",
  "는데요",
  "죠",
  "한다",
  "된다",
  "있다",
  "없다",
  "이다",
  "아니다",
  "했다",
  "였다",
  "었다",
  "았다",
  "겠다",
  "셨다",
  "렸다",
  "졌다",
  "났다",
  "왔다",
  "갔다",
  "봤다",
  "줬다",
  "는다",
  "하리라",
  "되리라",
  "으리라",
  "리라",
  "노라",
  "도다",
  "로다",
  "지어다",
  "이니라",
  "느니라",
  "더라",
  "이라",
  "느냐",
  "는가",
  "인가",
  "을까",
  "거라",
  "아라",
  "어라",
  "하라",
  "말라",
  "되라",
  "보라",
  "오라",
  "가라",
  "주라",
  "아멘",
  "할렐루야",
  "감사합니다",
  "안녕하세요",
  "반갑습니다",
  "축복합니다",
  "사랑합니다",
  "평안하세요",
  "샬롬",
];
const KO_INCOMPLETE_EXACT = new Set([
  "그리고",
  "그러나",
  "하지만",
  "그런데",
  "그래서",
  "왜냐하면",
  "그러므로",
  "또한",
  "만약",
  "만일",
  "비록",
  "여러분",
  ...KO_DISCOURSE_OPENERS_WITH_YO,
  "할",
  "될",
  "갈",
  "올",
  "볼",
  "줄",
]);
const KO_INCOMPLETE_PARTICLES = [
  "에게서",
  "께서",
  "에서",
  "에게",
  "으로",
  "까지",
  "부터",
  "처럼",
  "같이",
  "보다",
  "밖에",
  "조차",
  "마저",
  "하고",
  "은",
  "는",
  "을",
  "를",
  "의",
  "에",
  "께",
  "로",
  "와",
  "과",
  "이",
  "가",
];
const KO_INCOMPLETE_CONNECTIVES = [
  "위해서",
  "통해서",
  "대해서",
  "때문에",
  "아니라",
  "안에서",
  "속에서",
  "앞에서",
  "따라서",
  "면서",
  "지만",
  "는데",
  "은데",
  "으면",
  "다면",
  "라면",
  "아서",
  "어서",
  "해서",
  "여서",
  "셔서",
  "으니",
  "시니",
  "니까",
  "므로",
  "도록",
  "려고",
  "위해",
  "때에",
  "중에",
  "통해",
  "향해",
  "대해",
  "따라",
  "않고",
  "말고",
  "없이",
  "하사",
  "하여",
  "지라도",
  "고",
  "며",
  "면",
];
const KO_INCOMPLETE_MODIFIER_SUFFIXES = [
  "하는",
  "되는",
  "있는",
  "없는",
  "받은",
  "주신",
  "오신",
  "계신",
  "믿는",
  "드리는",
  "구하는",
  "찾는",
  "할",
  "될",
  "갈",
  "올",
  "볼",
  "줄",
];
const KO_COMPLETE_EXCEPTIONS = new Set([
  "십자가",
  "아가",
  "성가",
  "찬송가",
  "찬가",
  "정의",
  "어린이",
  "사과",
  "결과",
  "효과",
  "광고",
  "경고",
  "수고",
  "장면",
  "내면",
  "설교",
  "선교",
  "순교",
  "종교",
]);
const EN_INCOMPLETE_TAIL = new Set([
  "and",
  "but",
  "or",
  "that",
  "which",
  "who",
  "because",
  "when",
  "if",
  "to",
  "of",
  "in",
  "for",
  "with",
  "the",
  "a",
  "an",
]);

function isDeferentialKoEnding(token: string): boolean {
  for (const suffix of ["니다", "니까", "시다"]) {
    if (token.endsWith(suffix) && token.length > suffix.length) {
      const code = token.charCodeAt(token.length - suffix.length - 1);
      // Hangul final consonant ㅂ (jongseong index 17) marks deferential verb stems (합니다, 믿습니다, 입니까, 갑시다).
      if (code >= 0xac00 && code <= 0xd7a3 && (code - 0xac00) % 28 === 17) {
        return true;
      }
    }
  }
  return false;
}

export function isIncompleteClause(text: string, lang: Lang): boolean {
  const raw = text.trim();
  if (!raw) return false;
  if (/[,…—-]$|\.\.\.$/.test(raw)) return true;

  if (lang === "en") {
    if (/[.?!]$/.test(raw)) return false;
    const last = normalizeToken(raw.split(/\s+/).at(-1) ?? "");
    return EN_INCOMPLETE_TAIL.has(last);
  }

  if (/[?!]["'”’)\]]*$/.test(raw)) return false;
  const cleaned = raw.replace(KO_TRAILING_NOISE_PATTERN, "");
  if (!cleaned) return false;
  const lastToken = normalizeToken(cleaned.split(/\s+/).at(-1) ?? "");
  if (!lastToken || !HANGUL_PATTERN.test(lastToken)) return false;
  if (KO_COMPLETE_EXCEPTIONS.has(lastToken)) return false;
  if (
    !KO_DISCOURSE_OPENERS_WITH_YO.has(lastToken) &&
    (isDeferentialKoEnding(lastToken) ||
      KO_FINAL_ENDINGS.some((ending) => lastToken.endsWith(ending)))
  ) {
    return false;
  }
  if (KO_INCOMPLETE_EXACT.has(lastToken)) return true;
  if (lastToken.length >= 2) {
    if (
      KO_INCOMPLETE_PARTICLES.some((suffix) => lastToken.endsWith(suffix)) ||
      KO_INCOMPLETE_CONNECTIVES.some((suffix) => lastToken.endsWith(suffix)) ||
      KO_INCOMPLETE_MODIFIER_SUFFIXES.some((suffix) =>
        lastToken.endsWith(suffix),
      )
    ) {
      return true;
    }
  }
  return false;
}

const KO_STT_PRIORITY_TERMS = [
  "보혈",
  "회개",
  "여호와",
  "성령님",
  "십자가",
  "독생자",
  "권사님",
  "집사님",
  "중보기도",
  "하나님",
  "예수님",
  "은혜",
  "구원",
] as const;

const EN_STT_PRIORITY_TERMS = [
  "Jesus Christ",
  "Holy Spirit",
  "Scripture",
  "Ephesians",
  "Romans",
  "Amen",
] as const;

function sliceWordBoundaryTail(text: string, maxChars: number): string {
  const clean = text.trim().replace(/\s+/g, " ");
  if (clean.length <= maxChars) return clean;
  const raw = clean.slice(-maxChars);
  const firstSpace = raw.indexOf(" ");
  return firstSpace > 0 && firstSpace < raw.length - 8
    ? raw.slice(firstSpace + 1).trim()
    : raw.trim();
}

function ensureSentencePunctuation(text: string): string {
  const trimmed = text.trim();
  if (!trimmed) return "";
  return /[.?!。]$/.test(trimmed) ? trimmed : `${trimmed}.`;
}

export function buildSermonSttPrompt(
  srcLang: Lang,
  glossary?: string,
  recentSource?: string,
  topic?: string,
): string {
  const tgtLang: Lang = srcLang === "ko" ? "en" : "ko";
  const normalizedTopic = normalizeTopic(topic);
  // Avoid leaking raw Hangul topic prose into English Whisper prompts (wastes BPE tokens);
  // instead translate any Bible book mentioned in the topic into srcLang.
  const includeRawTopic =
    Boolean(normalizedTopic) &&
    (srcLang === "ko" || !HANGUL_PATTERN.test(normalizedTopic));
  const topicBooks = [
    ...matchBibleBooks(normalizedTopic, srcLang, tgtLang).map(
      (entry) => entry.source,
    ),
    ...(srcLang === "en" && HANGUL_PATTERN.test(normalizedTopic)
      ? matchBibleBooks(normalizedTopic, "ko", "en").map(
          (entry) => entry.target,
        )
      : []),
  ];
  const customTerms = parseCustomGlossary(glossary).map((entry) => {
    if (!entry.target) return entry.source;
    const srcHasHangul = HANGUL_PATTERN.test(entry.source);
    const tgtHasHangul = HANGUL_PATTERN.test(entry.target);
    if (srcLang === "en" && srcHasHangul && !tgtHasHangul) return entry.target;
    if (srcLang === "ko" && !srcHasHangul && tgtHasHangul) return entry.target;
    return entry.source;
  });
  const priorityTerms =
    srcLang === "ko" ? KO_STT_PRIORITY_TERMS : EN_STT_PRIORITY_TERMS;

  // Build compact punctuated terms block (topic + custom glossary + confusable church terms)
  // and place it AFTER a short recent tail so right-aligned Whisper windows never drop custom terms,
  // while sentence-ending periods keep Whisper outputting punctuated captions.
  const orderedTerms = [...customTerms, ...topicBooks, ...priorityTerms];
  const tail = ensureSentencePunctuation(
    sliceWordBoundaryTail(recentSource ?? "", 56),
  );
  const topicSentence = includeRawTopic
    ? ensureSentencePunctuation(normalizedTopic)
    : "";
  const topicLower = includeRawTopic ? normalizedTopic.toLowerCase() : "";
  const fitTerms = (budget: number): string => {
    let out = "";
    const seen = new Set<string>();
    if (topicLower) seen.add(topicLower);
    for (const term of orderedTerms) {
      const key = term.toLowerCase();
      if (!key || seen.has(key) || (topicLower && topicLower.includes(key))) {
        continue;
      }
      seen.add(key);
      const candidate = out ? `${out}, ${term}` : term;
      if (candidate.length > budget) break;
      out = candidate;
    }
    return out;
  };

  let prefix = [tail, topicSentence].filter(Boolean).join(" ");
  // Reserve space for trailing period and separator space.
  let termBudget = Math.max(
    0,
    MAX_STT_PROMPT_LENGTH - prefix.length - (prefix ? 2 : 1),
  );
  let termsText = fitTerms(termBudget);
  // If topic + tail crowds out terms, drop older tail before term budgeting.
  if (
    tail &&
    topicSentence &&
    (prefix.length > MAX_STT_PROMPT_LENGTH || (!termsText && termBudget < 24))
  ) {
    prefix = topicSentence.slice(0, MAX_STT_PROMPT_LENGTH).trim();
    termBudget = Math.max(
      0,
      MAX_STT_PROMPT_LENGTH - prefix.length - (prefix ? 2 : 1),
    );
    termsText = fitTerms(termBudget);
  }

  const termsSentence = termsText ? `${termsText}.` : "";
  const full = [prefix, termsSentence].filter(Boolean).join(" ").trim();
  if (full.length <= MAX_STT_PROMPT_LENGTH) return full;
  return full.slice(-MAX_STT_PROMPT_LENGTH).trim();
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
  "eddy",
  "flo",
  "fred",
  "good news",
  "grandma",
  "grandpa",
  "jester",
  "junior",
  "kathy",
  "organ",
  "pipe organ",
  "ralph",
  "reed",
  "rocko",
  "sandy",
  "shelley",
  "superstar",
  "trinoids",
  "whisper",
  "wobble",
  "zarvox",
]);

const MALE_VOICE_NAMES = new Set([
  // Apple macOS / iOS English & Korean
  "aaron",
  "alex",
  "aman",
  "arthur",
  "daniel",
  "evan",
  "gordon",
  "jamie",
  "lee",
  "malcolm",
  "minsu",
  "nathan",
  "oliver",
  "rishi",
  "tom",
  "민수",
  // Microsoft Windows / Edge English & Korean
  "andrew",
  "bongjin",
  "brian",
  "christopher",
  "david",
  "eric",
  "george",
  "gookmin",
  "guy",
  "hyunsu",
  "injoon",
  "james",
  "liam",
  "mark",
  "richard",
  "roger",
  "ryan",
  "sean",
  "steffan",
  "william",
  "국민",
  "봉진",
  "인준",
  "현수",
]);

const ANDROID_MALE_VOICE_PATTERN =
  /(?:en-us-x-(?:iol|iom|tpd)|en-gb-x-(?:gbb|gbd|rjs)|ko-kr-x-(?:koc|kod))\b/i;

const PREFERRED_EN_LOCALES = new Set(["en-gb", "en-au", "en-ca", "en-ie"]);

function normalizeVoiceLang(tag: string): string {
  return tag.trim().toLowerCase().replace(/_/g, "-");
}

export function voiceMatchesLang(voiceLang: string, lang: Lang): boolean {
  const normalized = normalizeVoiceLang(voiceLang);
  return normalized === lang || normalized.startsWith(`${lang}-`);
}

function isNoveltyVoice(name: string): boolean {
  const lower = name.trim().toLowerCase();
  if (NOVELTY_VOICES.has(lower)) return true;
  const parenIdx = lower.indexOf("(");
  return parenIdx > 0 && NOVELTY_VOICES.has(lower.slice(0, parenIdx).trim());
}

function isMaleVoice(voice: { name: string; voiceURI?: string }): boolean {
  const combined = `${voice.name} ${voice.voiceURI ?? ""}`.toLowerCase();
  if (/\bfemale\b/.test(combined)) return false;
  if (/\bmale\b/.test(combined) || ANDROID_MALE_VOICE_PATTERN.test(combined)) {
    return true;
  }
  const tokens = voice.name
    .toLowerCase()
    .split(/[^a-z가-힣]+/)
    .filter(Boolean);
  return tokens.some((token) => MALE_VOICE_NAMES.has(token));
}

function voiceQualityScore(
  voice: {
    name: string;
    lang: string;
    voiceURI?: string;
    localService: boolean;
    default?: boolean;
  },
  lang: Lang,
): number {
  const lower = voice.name.toLowerCase();
  const normalizedLang = normalizeVoiceLang(voice.lang);
  let score = 0;
  // Prefer local on-device voices over remote cloud voices, which frequently stall in Chromium.
  if (voice.localService) score += 40;
  if (isMaleVoice(voice)) score += 20;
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
  if (normalizedLang === normalizeVoiceLang(SUPPORTED_LANGUAGES[lang].bcp47)) {
    score += 5;
  } else if (lang === "en" && PREFERRED_EN_LOCALES.has(normalizedLang)) {
    score += 2;
  }
  if (voice.default) score += 3;
  return score;
}

export function rankNativeVoices<
  T extends {
    name: string;
    lang: string;
    voiceURI?: string;
    localService: boolean;
    default?: boolean;
  },
>(voices: readonly T[], lang: Lang): T[] {
  return voices
    .filter(
      (voice) =>
        voiceMatchesLang(voice.lang, lang) && !isNoveltyVoice(voice.name),
    )
    .sort(
      (a, b) =>
        voiceQualityScore(b, lang) - voiceQualityScore(a, lang) ||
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

  // Drop pure foreign-script filler hallucinations in Korean mode (e.g. Qwen3-ASR "嗯。" on silence).
  if (lang === "ko" && !/[가-힣A-Za-z0-9]/.test(stripped)) {
    return "";
  }

  // Drop exact "the end" organ/silence hallucinations without touching sentences containing "to the end".
  if (lang === "en" && normalized === "the end") {
    return "";
  }

  // Only drop boilerplate silence hallucinations, never ordinary gratitude like "Amen" or "감사합니다".
  for (const phrase of SUPPORTED_LANGUAGES[lang].hallucinations) {
    const p = phrase.toLowerCase();
    if (
      normalized === p ||
      (stripped.length <= p.length + 36 && lower.includes(p))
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
  if (HANGUL_PATTERN.test(prevSource) && HANGUL_PATTERN.test(nextSource)) {
    const prevCompact = prevSource
      .replace(/[\s,.!?;:'"“”‘’]+$/u, "")
      .replace(/\s+/g, "")
      .toLowerCase();
    const nextTrimmed = nextSource.trim();
    let nextCompact = "";
    const nextOrigEndIdx: number[] = [];
    for (let i = 0; i < nextTrimmed.length; i++) {
      const ch = nextTrimmed[i];
      if (!/\s/.test(ch)) {
        nextCompact += ch.toLowerCase();
        nextOrigEndIdx.push(i + 1);
      }
    }
    const maxChars = Math.min(18, prevCompact.length, nextCompact.length - 1);
    for (let len = maxChars; len >= 4; len--) {
      if (prevCompact.endsWith(nextCompact.slice(0, len))) {
        const sliced = nextTrimmed.slice(nextOrigEndIdx[len - 1]).trim();
        if (sliced) return sliced;
      }
    }
  }
  return nextSource.trim();
}

export function applyHighPass85Hz(
  pcm: Float32Array,
  sampleRate = AUDIO_SAMPLE_RATE,
): Float32Array {
  // 2nd-order Butterworth HPF matching audio-capture.ts (fc=85 Hz, Q=1/sqrt(2)).
  const w0 = (2 * Math.PI * 85) / sampleRate;
  const cos = Math.cos(w0);
  const alpha = Math.sin(w0) / (2 * Math.SQRT1_2);
  const a0 = 1 + alpha;
  const b0 = (1 + cos) / 2 / a0;
  const b1 = -(1 + cos) / a0;
  const b2 = b0;
  const a1 = (-2 * cos) / a0;
  const a2 = (1 - alpha) / a0;
  const out = new Float32Array(pcm.length);
  let x1 = 0;
  let x2 = 0;
  let y1 = 0;
  let y2 = 0;
  for (let i = 0; i < pcm.length; i++) {
    const x0 = pcm[i];
    const y0 = b0 * x0 + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2;
    x2 = x1;
    x1 = x0;
    y2 = y1;
    y1 = y0;
    out[i] = y0;
  }
  return out;
}

export function normalizeAudioForStt(pcm: Float32Array): Float32Array {
  if (pcm.length === 0) return pcm;
  let sumSq = 0;
  let peak = 0;
  for (let i = 0; i < pcm.length; i++) {
    const v = pcm[i];
    sumSq += v * v;
    const av = Math.abs(v);
    if (av > peak) peak = av;
  }
  const rms = Math.sqrt(sumSq / pcm.length);
  // Leave silence, HVAC floor, and faint organ tails untouched.
  if (rms < 0.008 || peak < 0.02) return pcm;
  const targetGain = Math.min(0.09 / rms, 4.0, 0.92 / peak);
  if (Math.abs(targetGain - 1) < 0.05) return pcm;
  const out = new Float32Array(pcm.length);
  for (let i = 0; i < pcm.length; i++) {
    const s = pcm[i] * targetGain;
    out[i] = s > 0.98 ? 0.98 : s < -0.98 ? -0.98 : s;
  }
  return out;
}

const KO_BIBLICAL_BLOOD_CUE =
  /(?:예수|주님|그리스도|십자가|흘리|흘려|죄사함|죄 사함|구원|은혜|성찬|어린양|보혈)/;
const KO_BIBLICAL_REPENT_CUE =
  /(?:죄|주님|하나님|예수|기도|돌아가|돌이키|용서|진심으로|구원|심판|은혜|회개|거듭)/;
const KO_FINANCIAL_CUE =
  /(?:감사|보고|장부|회계사|재무|예산|결산|법인|세무|회계처리|회계학|기업|분식|회사)/;
const KO_CHURCH_FELLOWSHIP_CUE =
  /(?:구역|모여|점심|성도|예배|교회|친교|교제|기도 제목|기도제목|중보)/;
const KO_TEXTBOOK_CUE =
  /(?:책|수업|강의|학교|학습|시험문제|과목|출판|저자|학원|학생|교과서)/;
const KO_UNAMBIGUOUS_BOOK_FIXES: ReadonlyArray<
  readonly [canonical: string, pattern: RegExp]
> = [
  ["데살로니가전서", /대살로니가\s*전서/g],
  ["데살로니가후서", /대살로니가\s*후서/g],
  ["예레미야애가", /예레미야\s*에가/g],
];
const KO_TOPIC_GATED_BOOK_VARIANTS: ReadonlyArray<
  readonly [canonical: string, pattern: RegExp]
> = [
  ["스바냐", /스바니아/g],
  ["하박국", /하박곡|하바국/g],
  ["스가랴", /스가리아/g],
  ["오바댜", /오바디아/g],
  ["느헤미야", /네헤미야/g],
  ["말라기", /말라키/g],
];
const EN_TOPIC_GATED_BOOK_VARIANTS: ReadonlyArray<
  readonly [canonical: string, pattern: RegExp]
> = [
  ["Zephaniah", /\bzephania\b/gi],
  ["Habakkuk", /\bhabakuk\b|\bhabakkok\b/gi],
  ["Melchizedek", /\bmelchisedec\b|\bmelchizidek\b/gi],
];

export function applyConservativeSttCorrections(
  text: string,
  lang: Lang,
  glossary?: string,
  topic?: string,
): string {
  if (!text) return text;
  let out = text;
  const normalizedTopic = normalizeTopic(topic);
  const customEntries = parseCustomGlossary(glossary);
  const domainHint = [
    normalizedTopic,
    ...customEntries.flatMap((e) => [e.source, e.target]),
  ]
    .filter(Boolean)
    .join(" ");
  const domainHintLower = domainHint.toLowerCase();

  if (lang === "ko") {
    if (
      out.includes("보열") &&
      (KO_BIBLICAL_BLOOD_CUE.test(out) || domainHint.includes("보혈"))
    ) {
      out = out.replaceAll("보열", "보혈");
    }
    if (
      out.includes("회계") &&
      !KO_FINANCIAL_CUE.test(out) &&
      (KO_BIBLICAL_REPENT_CUE.test(out) || domainHint.includes("회개"))
    ) {
      out = out.replaceAll("회계", "회개");
    }
    if (
      out.includes("교재") &&
      !KO_TEXTBOOK_CUE.test(out) &&
      KO_CHURCH_FELLOWSHIP_CUE.test(out)
    ) {
      out = out.replaceAll("교재", "교제");
    }
    for (const [canonical, pattern] of KO_UNAMBIGUOUS_BOOK_FIXES) {
      out = out.replace(pattern, canonical);
    }
    for (const [canonical, pattern] of KO_TOPIC_GATED_BOOK_VARIANTS) {
      if (domainHint.includes(canonical)) {
        out = out.replace(pattern, canonical);
      }
    }
    return out;
  }

  if (lang === "en") {
    for (const [canonical, pattern] of EN_TOPIC_GATED_BOOK_VARIANTS) {
      if (domainHintLower.includes(canonical.toLowerCase())) {
        out = out.replace(pattern, canonical);
      }
    }
  }
  return out;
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
const SILENCE_HANG_FRAMES = Math.round(700 / VAD_FRAME_MS); // ~704 ms (shaves ~192 ms vs 900 ms; SOV buffer stitches longer pauses)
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

export interface VadChunkerOptions {
  enableInterim?: boolean;
  rmsThreshold?: number;
  speechStartProb?: number;
  speechContProb?: number;
  preRollFrames?: number;
  trailingSilenceFrames?: number;
  minVoicedFrames?: number;
  minVoicedRatio?: number;
  silenceHangMs?: number;
  softMaxMs?: number;
  softPauseMs?: number;
  hardMaxMs?: number;
  overlapMs?: number;
  interimIntervalMs?: number;
}

export class VadChunker {
  private preRoll: BufferedFrame[] = [];
  private utterance: BufferedFrame[] = [];
  private speaking = false;
  private silenceFrames = 0;
  private framesSinceInterim = 0;
  private readonly enableInterim: boolean;
  private readonly rmsThreshold: number;
  private readonly speechStartProb: number;
  private readonly speechContProb: number;
  private readonly preRollFrames: number;
  private readonly trailingSilenceFrames: number;
  private readonly minVoicedFrames: number;
  private readonly minVoicedRatio: number;
  private readonly silenceHangFrames: number;
  private readonly softMaxFrames: number;
  private readonly softPauseFrames: number;
  private readonly hardMaxFrames: number;
  private readonly overlapFrames: number;
  private readonly interimIntervalFrames: number;

  constructor(options?: VadChunkerOptions) {
    this.enableInterim = options?.enableInterim ?? true;
    this.rmsThreshold = options?.rmsThreshold ?? VAD_RMS_THRESHOLD;
    this.speechStartProb = options?.speechStartProb ?? SPEECH_START_PROB;
    this.speechContProb = options?.speechContProb ?? SPEECH_CONT_PROB;
    this.preRollFrames = options?.preRollFrames ?? PRE_ROLL_FRAMES;
    this.trailingSilenceFrames =
      options?.trailingSilenceFrames ?? TRAILING_SILENCE_FRAMES;
    this.minVoicedFrames = options?.minVoicedFrames ?? MIN_VOICED_FRAMES;
    this.minVoicedRatio = options?.minVoicedRatio ?? MIN_VOICED_RATIO;
    this.silenceHangFrames =
      options?.silenceHangMs !== undefined
        ? Math.max(1, Math.round(options.silenceHangMs / VAD_FRAME_MS))
        : SILENCE_HANG_FRAMES;
    this.softMaxFrames =
      options?.softMaxMs !== undefined
        ? Math.max(1, Math.round(options.softMaxMs / VAD_FRAME_MS))
        : SOFT_MAX_FRAMES;
    this.softPauseFrames =
      options?.softPauseMs !== undefined
        ? Math.max(1, Math.round(options.softPauseMs / VAD_FRAME_MS))
        : SOFT_PAUSE_FRAMES;
    this.hardMaxFrames =
      options?.hardMaxMs !== undefined
        ? Math.max(1, Math.round(options.hardMaxMs / VAD_FRAME_MS))
        : HARD_MAX_FRAMES;
    this.overlapFrames =
      options?.overlapMs !== undefined
        ? Math.max(0, Math.round(options.overlapMs / VAD_FRAME_MS))
        : OVERLAP_FRAMES;
    this.interimIntervalFrames =
      options?.interimIntervalMs !== undefined
        ? Math.max(1, Math.round(options.interimIntervalMs / VAD_FRAME_MS))
        : INTERIM_INTERVAL_FRAMES;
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
      voicedCount < this.minVoicedFrames
    ) {
      return null;
    }
    const activeSpan = lastVoiced - firstVoiced + 1;
    if (voicedCount / activeSpan < this.minVoicedRatio) return null;

    const endIdx = Math.min(
      frames.length,
      lastVoiced + 1 + this.trailingSilenceFrames,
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
      frames.length - i < this.preRollFrames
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
        ? speechProb >=
          (this.speaking ? this.speechContProb : this.speechStartProb)
        : rms >= this.rmsThreshold;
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
        if (this.preRoll.length > this.preRollFrames) this.preRoll.shift();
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

    const hangExpired = this.silenceFrames >= this.silenceHangFrames;
    const softSplit =
      this.utterance.length >= this.softMaxFrames &&
      this.silenceFrames >= this.softPauseFrames;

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

    if (this.utterance.length >= this.hardMaxFrames) {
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
      const overlapStart = Math.max(0, splitIdx + 1 - this.overlapFrames);
      this.utterance = this.utterance.slice(overlapStart);
      this.silenceFrames = 0;
      this.framesSinceInterim = 0;
      this.emitIfValid(head, events);
      return events;
    }

    if (
      this.enableInterim &&
      this.framesSinceInterim >= this.interimIntervalFrames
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
