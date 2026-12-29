import {
  HANGUL_PATTERN,
  MAX_SERMON_NOTES_LENGTH,
  MAX_TOPIC_LENGTH,
  normalizeBoundedText,
  parseCustomGlossary,
} from "./glossary.ts";
import type { Lang } from "./protocol.ts";

const STT_HALLUCINATIONS: Record<Lang, readonly string[]> = {
  en: [
    "thank you for watching",
    "thanks for watching",
    "please subscribe",
    "subscribe to my channel",
    "subtitles by",
    "transcribed by",
    "like and subscribe",
  ],
  ko: [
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
};

const KO_TRAILING_NOISE_PATTERN = /[\s.·。"'”’)\]]+$/u;
const KO_DISCOURSE_OPENERS_WITH_YO = new Set([
  "그런데요",
  "그래서요",
  "왜냐하면요",
]);
const KO_FINAL_ENDINGS = [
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
  "거든요",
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
  "샬롬",
];
const KO_INCOMPLETE_EXACT = new Set([
  "그러나",
  "그런데",
  "그래서",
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
const KO_INCOMPLETE_SUFFIXES = [
  "에게서",
  "께서",
  "에서",
  "에게",
  "까지",
  "부터",
  "처럼",
  "보다",
  "조차",
  "마저",
  "아니라",
  "따라서",
  "면서",
  "지만",
  "는데",
  "은데",
  "아서",
  "어서",
  "해서",
  "여서",
  "셔서",
  "으니",
  "시니",
  "니까",
  "도록",
  "위해",
  "통해",
  "향해",
  "대해",
  "따라",
  "하사",
  "하여",
  "지라도",
  "주신",
  "오신",
  "계신",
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
  "고",
  "며",
  "면",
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
  "여호와",
  "베드로",
  "나사로",
  "아볼로",
  "장로",
  "위로",
  "통로",
  "하와",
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
    if (/[.?!]["'”’)\]]*$/.test(raw)) return false;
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
  if (
    lastToken.length >= 2 &&
    KO_INCOMPLETE_SUFFIXES.some((suffix) => lastToken.endsWith(suffix))
  ) {
    return true;
  }
  return false;
}

const SENTENCE_END_PATTERN = /([.?!。？！]+)(["'”’)\]]*)(?=\s|$)/g;
const EN_ABBREVIATIONS = new Set([
  "mr",
  "mrs",
  "ms",
  "dr",
  "rev",
  "prof",
  "st",
  "sr",
  "jr",
  "vs",
  "etc",
  "eg",
  "ie",
  "e.g",
  "i.e",
  "a.m",
  "p.m",
  "cf",
  "no",
  "vol",
  "ch",
  "p",
  "pp",
]);

function isNonBoundaryPeriod(
  raw: string,
  dotIdx: number,
  punct: string,
  lang: Lang,
): boolean {
  if (punct.length >= 2 && /^\.+$/.test(punct)) return true;
  if (punct !== ".") return false;
  // Skip standalone numbered list markers like "1. " at start/newline/colon or right after sentence punct (not "Psalm 23. ").
  if (dotIdx + 1 < raw.length) {
    const beforeSlice = raw.slice(Math.max(0, dotIdx - 6), dotIdx);
    if (/(?:^|[\n:.!?])\s*\d{1,2}$/.test(beforeSlice)) return true;
  }
  if (lang !== "en") return false;
  const wordStart = Math.max(
    raw.lastIndexOf(" ", dotIdx - 1),
    raw.lastIndexOf("\n", dotIdx - 1),
  );
  const rawToken = raw
    .slice(wordStart + 1, dotIdx)
    .toLowerCase()
    .replace(/^[^a-z]+/, "");
  if (!rawToken) return false;
  return (
    EN_ABBREVIATIONS.has(rawToken) ||
    (rawToken.length === 1 && /^[a-z]$/.test(rawToken))
  );
}

export function splitCompletedSentences(
  text: string,
  lang: Lang,
): { completed: string[]; remainder: string } {
  const raw = text.trim();
  if (!raw) return { completed: [], remainder: "" };
  const completed: string[] = [];
  let segmentStart = 0;
  SENTENCE_END_PATTERN.lastIndex = 0;
  for (
    let match = SENTENCE_END_PATTERN.exec(raw);
    match !== null;
    match = SENTENCE_END_PATTERN.exec(raw)
  ) {
    const punct = match[1];
    const dotIdx = match.index;
    if (isNonBoundaryPeriod(raw, dotIdx, punct, lang)) continue;
    const endIdx = match.index + match[0].length;
    const candidate = raw.slice(segmentStart, endIdx).trim();
    if (!candidate) continue;
    // Keep spurious STT periods on incomplete Korean clauses attached to what follows.
    if (isIncompleteClause(candidate, lang)) continue;
    completed.push(candidate);
    segmentStart = endIdx;
  }
  return { completed, remainder: raw.slice(segmentStart).trim() };
}

function hasMeaningfulTrailingSpeech(remainder: string, lang: Lang): boolean {
  if (!remainder) return false;
  if (lang === "ko") {
    return (remainder.match(/[가-힣A-Za-z0-9]/g)?.length ?? 0) >= 3;
  }
  return (
    remainder.split(/\s+/).filter(Boolean).length >= 2 ||
    remainder.replace(/[^\p{L}\p{N}]/gu, "").length >= 8
  );
}

export function pickInterimCommit(
  text: string,
  lang: Lang,
): { commitText: string; commitCount: number; remainder: string } | null {
  const { completed, remainder } = splitCompletedSentences(text, lang);
  if (completed.length === 0) return null;
  const hasTrailing = hasMeaningfulTrailingSpeech(remainder, lang);
  const confirmed = hasTrailing
    ? completed
    : completed.length >= 2
      ? completed.slice(0, -1)
      : [];
  if (confirmed.length === 0) return null;
  const commitText = confirmed.join(" ");
  const minSingleChars = lang === "ko" ? 24 : 45;
  if (confirmed.length < 2 && commitText.length < minSingleChars) return null;
  const uncommitted = [
    ...completed.slice(confirmed.length),
    ...(remainder ? [remainder] : []),
  ].join(" ");
  return { commitText, commitCount: confirmed.length, remainder: uncommitted };
}

function tokenizeWithSpans(
  text: string,
): Array<{ norm: string; start: number; end: number }> {
  const tokens: Array<{ norm: string; start: number; end: number }> = [];
  const pattern = /\S+/g;
  for (let m = pattern.exec(text); m !== null; m = pattern.exec(text)) {
    const norm = normalizeToken(m[0]);
    if (norm) {
      tokens.push({ norm, start: m.index, end: m.index + m[0].length });
    }
  }
  return tokens;
}

export function toCompactWithEndMap(text: string): {
  compact: string;
  endIdx: number[];
} {
  let compact = "";
  const endIdx: number[] = [];
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (!/[\s,.!?;:'"“”‘’。？！]/u.test(ch)) {
      compact += ch.toLowerCase();
      endIdx.push(i + 1);
    }
  }
  return { compact, endIdx };
}

function trimAfterCompactSlice(full: string, endPos: number): string {
  return full
    .slice(endPos)
    .replace(/^[\s,.!?;:'”’。？！]+/u, "")
    .trim();
}

function bigramDice(a: string, b: string): number {
  if (a.length < 2 || b.length < 2) return a === b ? 1 : 0;
  const counts = new Map<string, number>();
  for (let i = 0; i < a.length - 1; i++) {
    const bg = a.slice(i, i + 2);
    counts.set(bg, (counts.get(bg) ?? 0) + 1);
  }
  let overlap = 0;
  for (let i = 0; i < b.length - 1; i++) {
    const bg = b.slice(i, i + 2);
    const left = counts.get(bg) ?? 0;
    if (left > 0) {
      overlap += 1;
      counts.set(bg, left - 1);
    }
  }
  return (2 * overlap) / (a.length - 1 + (b.length - 1));
}

export function stripCommittedPrefix(
  fullText: string,
  committed: string,
  committedSentenceCount = 0,
  lang?: Lang,
): string {
  const full = fullText.trim();
  const prefix = committed.trim();
  if (!full || !prefix) return full;

  // 1. Exact normalized token prefix match.
  const fullTokens = tokenizeWithSpans(full);
  const prefixTokens = tokenizeWithSpans(prefix);
  if (prefixTokens.length > 0 && fullTokens.length >= prefixTokens.length) {
    let allMatch = true;
    for (let i = 0; i < prefixTokens.length; i++) {
      if (prefixTokens[i].norm !== fullTokens[i].norm) {
        allMatch = false;
        break;
      }
    }
    if (allMatch) {
      return full.slice(fullTokens[prefixTokens.length - 1].end).trim();
    }
  }

  // 1b. Exact compact Hangul prefix match (tolerates STT spacing/punctuation revisions).
  const isKo =
    lang === "ko" ||
    (lang === undefined &&
      HANGUL_PATTERN.test(prefix) &&
      HANGUL_PATTERN.test(full));
  const prefixCompactInfo = isKo ? toCompactWithEndMap(prefix) : null;
  const fullCompactInfo = isKo ? toCompactWithEndMap(full) : null;
  if (
    prefixCompactInfo &&
    fullCompactInfo &&
    prefixCompactInfo.compact.length > 0 &&
    fullCompactInfo.compact.startsWith(prefixCompactInfo.compact)
  ) {
    if (fullCompactInfo.compact.length === prefixCompactInfo.compact.length) {
      return "";
    }
    return trimAfterCompactSlice(
      full,
      fullCompactInfo.endIdx[prefixCompactInfo.compact.length - 1],
    );
  }

  // 2. Bounded tail-anchor match (handles earlier wording revisions).
  const minEnd = Math.max(1, Math.floor(prefix.length * 0.5));
  const maxEnd = Math.min(full.length, Math.ceil(prefix.length * 1.5) + 4);
  for (let size = Math.min(4, prefixTokens.length); size >= 2; size--) {
    const anchor = prefixTokens.slice(-size);
    let bestEnd = -1;
    let bestDist = Number.POSITIVE_INFINITY;
    for (let start = 0; start <= fullTokens.length - size; start++) {
      let matched = true;
      for (let k = 0; k < size; k++) {
        if (fullTokens[start + k].norm !== anchor[k].norm) {
          matched = false;
          break;
        }
      }
      if (!matched) continue;
      const endPos = fullTokens[start + size - 1].end;
      if (endPos < minEnd || endPos > maxEnd) continue;
      const dist = Math.abs(endPos - prefix.length);
      if (dist < bestDist) {
        bestDist = dist;
        bestEnd = endPos;
      }
    }
    if (bestEnd !== -1) {
      return full.slice(bestEnd).trim();
    }
  }
  if (
    prefixCompactInfo &&
    fullCompactInfo &&
    prefixCompactInfo.compact.length >= 6
  ) {
    const minC = Math.max(
      1,
      Math.floor(prefixCompactInfo.compact.length * 0.5),
    );
    const maxC = Math.min(
      fullCompactInfo.compact.length,
      Math.ceil(prefixCompactInfo.compact.length * 1.5),
    );
    for (
      let len = Math.min(10, prefixCompactInfo.compact.length);
      len >= 6;
      len--
    ) {
      const anchor = prefixCompactInfo.compact.slice(-len);
      let cursor = 0;
      let bestCompactEnd = -1;
      let bestDist = Number.POSITIVE_INFINITY;
      while (cursor <= fullCompactInfo.compact.length - len) {
        const idx = fullCompactInfo.compact.indexOf(anchor, cursor);
        if (idx === -1) break;
        const cEnd = idx + len;
        if (cEnd >= minC && cEnd <= maxC) {
          const dist = Math.abs(cEnd - prefixCompactInfo.compact.length);
          if (dist < bestDist) {
            bestDist = dist;
            bestCompactEnd = cEnd;
          }
        }
        cursor = idx + 1;
      }
      if (bestCompactEnd !== -1) {
        return trimAfterCompactSlice(
          full,
          fullCompactInfo.endIdx[bestCompactEnd - 1],
        );
      }
    }
  }

  // 3. Sentence-count fallback gated on length ratio and bigram overlap.
  if (committedSentenceCount > 0) {
    const { completed, remainder } = splitCompletedSentences(
      full,
      isKo ? "ko" : "en",
    );
    if (completed.length >= committedSentenceCount) {
      const candidate = completed.slice(0, committedSentenceCount).join(" ");
      const pNorm = toCompactWithEndMap(prefix).compact;
      const cNorm = toCompactWithEndMap(candidate).compact;
      const ratio = cNorm.length / Math.max(1, pNorm.length);
      if (ratio >= 0.5 && ratio <= 1.5 && bigramDice(pNorm, cNorm) >= 0.5) {
        return [
          ...completed.slice(committedSentenceCount),
          ...(remainder ? [remainder] : []),
        ].join(" ");
      }
    }
  }

  return full;
}

const NON_SPEECH_TAG_PATTERN =
  /\[[^\]]*\]|\((?:music|applause|laughter|silence|blank_audio|음악|박수|웃음|한숨|기침|침묵)\)|♪+/gi;

const HAS_WORD_CHAR_PATTERN = /[\p{L}\p{N}]/u;

function normalizeToken(token: string): string {
  return token.toLowerCase().replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "");
}

function collapseOrDropRepetitions(text: string): string {
  const rawTokens = text.split(/\s+/).filter(Boolean);
  const norms = rawTokens.map(normalizeToken);
  if (norms.length >= 4) {
    for (let size = 1; size <= 4; size++) {
      if (norms.length < size * 4) continue;
      for (let start = 0; start <= norms.length - size * 4; start++) {
        let reps = 1;
        while (start + (reps + 1) * size <= norms.length) {
          let match = true;
          for (let k = 0; k < size; k++) {
            if (
              !norms[start + k] ||
              norms[start + k] !== norms[start + reps * size + k]
            ) {
              match = false;
              break;
            }
          }
          if (!match) break;
          reps += 1;
        }
        if (reps >= 4) {
          const repeatedCount = reps * size;
          // Drop when repetition dominates the utterance; otherwise collapse the stutter to 1 copy.
          if (repeatedCount * 2 >= norms.length) return "";
          const collapsed = [
            ...rawTokens.slice(0, start + size),
            ...rawTokens.slice(start + repeatedCount),
          ].join(" ");
          return collapseOrDropRepetitions(collapsed);
        }
      }
    }
  }
  // Catch unspaced Korean phrase loops (e.g. "감사합니다감사합니다감사합니다감사합니다").
  if (/(.)\1{5,}|([가-힣]{2,12})\2{3,}/.test(text.replace(/\s+/g, ""))) {
    return "";
  }
  return text;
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

  // Drop pure foreign-script filler hallucinations in Korean mode.
  if (lang === "ko" && !/[가-힣A-Za-z0-9]/.test(stripped)) {
    return "";
  }

  // Drop exact "the end" organ/silence hallucinations without touching sentences containing "to the end".
  if (lang === "en" && normalized === "the end") {
    return "";
  }

  // Only drop boilerplate silence hallucinations, never ordinary gratitude like "Amen" or "감사합니다".
  for (const phrase of STT_HALLUCINATIONS[lang]) {
    const p = phrase.toLowerCase();
    if (
      normalized === p ||
      (stripped.length <= p.length + 36 && lower.includes(p))
    ) {
      return "";
    }
  }

  return collapseOrDropRepetitions(stripped);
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
    const prevCompact = toCompactWithEndMap(prevSource).compact;
    const nextTrimmed = nextSource.trim();
    const { compact: nextCompact, endIdx: nextOrigEndIdx } =
      toCompactWithEndMap(nextTrimmed);
    const maxChars = Math.min(18, prevCompact.length, nextCompact.length - 1);
    for (let len = maxChars; len >= 4; len--) {
      if (prevCompact.endsWith(nextCompact.slice(0, len))) {
        const sliced = trimAfterCompactSlice(
          nextTrimmed,
          nextOrigEndIdx[len - 1],
        );
        if (sliced) return sliced;
      }
    }
  }
  return nextSource.trim();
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
const KO_CHURCH_OFFERING_CUE =
  /(?:십일조|예배|주일|봉헌|선교|건축|드려|드리|바치|축도|헌금|주머니|바구니)/;
const KO_RETAIL_BANK_CUE =
  /(?:결제|카드|할인|영수증|은행|인출|입금|출금|계좌|지폐|동전|부족|만원|원짜리|지갑|atm|물건|구매|가게|현금영수증|현금화)/i;
const KO_BIBLICAL_SALVATION_CUE =
  /(?:하나님|예수|주님|은혜|은애|믿음|십자가|복음|영생|죄|목자|여호와|여호아|구원)/;
const KO_BIBLICAL_GRACE_CUE =
  /(?:하나님|예수|주님|십자가|구원|구언|믿음|복음|은혜|베푸|충만|부어|여호와|여호아)/;
const KO_EUNAE_NAME_CUE =
  /(?:은애\s*(?:씨|양|님|야|집사|권사|성도|자매|목사|선생)|(?:김|이|박|최|정|강|조|윤|장|임|한|오|서|신|권|황|안|송|류|전|홍|고|문|양|손|배|백|허|유|남|심|노|하|곽|성|차|주|우|구|민)\s*은애)/;
const KO_UNAMBIGUOUS_CHURCH_FIXES: ReadonlyArray<
  readonly [canonical: string, pattern: RegExp]
> = [
  ["성령님", /성령임(?![을이은의도])/g],
  ["예수님", /예수임(?![을이은의도])/g],
  ["여호와", /여호아/g],
  ["할렐루야", /할레루야|하늘로야/g],
  ["데살로니가전서", /대살로니가\s*전서/g],
  ["데살로니가후서", /대살로니가\s*후서/g],
  ["예레미야애가", /예레미야\s*에가/g],
  ["빌립보서", /빌리보서|필립보서/g],
  ["골로새서", /골로세서|콜로새서/g],
  ["에베소서", /에베소스/g],
  ["출애굽기", /출에굽기/g],
];
const KO_TOPIC_GATED_NAME_VARIANTS: ReadonlyArray<
  readonly [canonical: string, pattern: RegExp]
> = [
  ["스바냐", /스바니아/g],
  ["하박국", /하박곡|하바국/g],
  ["스가랴", /스가리아/g],
  ["오바댜", /오바디아/g],
  ["느헤미야", /네헤미야/g],
  ["말라기", /말라키/g],
  ["레위기", /래위기/g],
  ["신명기", /심명기/g],
  ["에스겔", /에스갤/g],
  ["빌레몬서", /빌래몬서/g],
  ["멜기세덱", /멜기세댁/g],
  ["느부갓네살", /느부갓내살/g],
  ["겟세마네", /갯세마네|겟세마내/g],
  ["바리새인", /바리세인/g],
  ["사두개인", /사두게인/g],
];
const EN_TOPIC_GATED_NAME_VARIANTS: ReadonlyArray<
  readonly [canonical: string, pattern: RegExp]
> = [
  ["Zephaniah", /\bzephania\b/gi],
  ["Habakkuk", /\bhabakuk\b|\bhabakkok\b/gi],
  ["Melchizedek", /\bmelchisedec\b|\bmelchizidek\b/gi],
  ["Deuteronomy", /\bdeutronomy\b|\bdeuteronmy\b/gi],
  ["Ecclesiastes", /\becclesiates\b|\becclesiasters\b/gi],
  ["Thessalonians", /\bthesalonians\b/gi],
  ["Colossians", /\bcolosians\b|\bcollosians\b/gi],
  ["Gethsemane", /\bgethsemene\b|\bgethsemani\b|\bgetsemane\b/gi],
  ["Zacchaeus", /\bzacheus\b|\bzaccheus\b/gi],
  ["Nebuchadnezzar", /\bnebuchadnezar\b|\bnebukadnezzar\b|\bnebuchadnezer\b/gi],
];

const KO_SPOKEN_DIGITS: Readonly<Record<string, number>> = {
  일: 1,
  이: 2,
  삼: 3,
  사: 4,
  오: 5,
  육: 6,
  칠: 7,
  팔: 8,
  구: 9,
  한: 1,
  하나: 1,
  두: 2,
  둘: 2,
  세: 3,
  셋: 3,
  네: 4,
  넷: 4,
  다섯: 5,
  여섯: 6,
  일곱: 7,
  여덟: 8,
  아홉: 9,
};

function parseKoVerseNumber(raw: string): number | null {
  const cleaned = raw.replace(/\s+/g, "");
  if (!cleaned) return null;
  if (/^\d+$/.test(cleaned)) return Number(cleaned);
  let total = 0;
  let rest = cleaned;
  const tensWordMatch = /^(스물|서른|마흔|쉰|예순|일흔|여든|아흔)(.*)$/.exec(
    rest,
  );
  if (tensWordMatch) {
    const map: Record<string, number> = {
      스물: 20,
      서른: 30,
      마흔: 40,
      쉰: 50,
      예순: 60,
      일흔: 70,
      여든: 80,
      아흔: 90,
    };
    total += map[tensWordMatch[1]];
    rest = tensWordMatch[2];
    if (!rest) return total;
    const unit = KO_SPOKEN_DIGITS[rest];
    return unit ? total + unit : null;
  }
  const hundredMatch = /^([일이삼사오육칠팔구])?백(.*)$/.exec(rest);
  if (hundredMatch) {
    total +=
      (hundredMatch[1] ? (KO_SPOKEN_DIGITS[hundredMatch[1]] ?? 0) : 1) * 100;
    rest = hundredMatch[2];
  }
  const tenMatch = /^([일이삼사오육칠팔구])?십(.*)$/.exec(rest);
  if (tenMatch) {
    total += (tenMatch[1] ? (KO_SPOKEN_DIGITS[tenMatch[1]] ?? 0) : 1) * 10;
    rest = tenMatch[2];
  }
  if (rest) {
    const unit = KO_SPOKEN_DIGITS[rest];
    if (!unit) return null;
    total += unit;
  }
  return total > 0 && total <= 200 ? total : null;
}

const KO_SPOKEN_NUM_TOKEN =
  "(?:[일이삼사오육칠팔구]?백\\s*)?(?:[일이삼사오육칠팔구]?십\\s*)?(?:다섯|여섯|일곱|여덟|아홉|하나|스물|서른|마흔|예순|일흔|여든|아흔|일|이|삼|사|오|육|칠|팔|구|한|두|둘|세|셋|네|넷|쉰)?";
const KO_VERSE_REF_PATTERN = new RegExp(
  `(${KO_SPOKEN_NUM_TOKEN})\\s*장\\s*(${KO_SPOKEN_NUM_TOKEN})\\s*절(\\s*(?:에서|부터|~|-)\\s*(${KO_SPOKEN_NUM_TOKEN})\\s*절)?`,
  "g",
);

// Convert spoken Korean chapter/verse refs ("다섯 장 십육 절에서 십팔 절" -> "5장 16절에서 18절").
function normalizeKoSpokenVerseRefs(text: string): string {
  if (!text.includes("장") || !text.includes("절")) return text;
  return text.replace(
    KO_VERSE_REF_PATTERN,
    (
      full,
      chRaw: string,
      vRaw: string,
      rangeRaw?: string,
      vEndRaw?: string,
    ) => {
      const ch = parseKoVerseNumber(chRaw);
      const v = parseKoVerseNumber(vRaw);
      if (ch === null || v === null) return full;
      let out = `${ch}장 ${v}절`;
      if (rangeRaw && vEndRaw) {
        const vEnd = parseKoVerseNumber(vEndRaw);
        if (vEnd !== null) {
          const sep = rangeRaw.slice(0, rangeRaw.indexOf(vEndRaw));
          out += `${sep}${vEnd}절`;
        }
      }
      return out;
    },
  );
}

export function applyConservativeSttCorrections(
  text: string,
  lang: Lang,
  glossary?: string,
  topic?: string,
  notes?: string,
  weeklyGlossary?: string,
): string {
  if (!text) return text;
  let out = text;
  const normalizedTopic = normalizeBoundedText(topic, MAX_TOPIC_LENGTH);
  const normalizedNotes = normalizeBoundedText(notes, MAX_SERMON_NOTES_LENGTH);
  const customEntries = [
    ...parseCustomGlossary(weeklyGlossary),
    ...parseCustomGlossary(glossary),
  ];
  const domainHint = [
    normalizedTopic,
    normalizedNotes,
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
    if (
      out.includes("현금") &&
      !KO_RETAIL_BANK_CUE.test(out) &&
      (KO_CHURCH_OFFERING_CUE.test(out) || domainHint.includes("헌금"))
    ) {
      out = out.replaceAll("현금", "헌금");
    }
    if (
      out.includes("구언") &&
      (KO_BIBLICAL_SALVATION_CUE.test(out) || domainHint.includes("구원"))
    ) {
      out = out.replaceAll("구언", "구원");
    }
    if (
      out.includes("은애") &&
      !KO_EUNAE_NAME_CUE.test(out) &&
      (KO_BIBLICAL_GRACE_CUE.test(out) || domainHint.includes("은혜"))
    ) {
      out = out.replaceAll("은애", "은혜");
    }
    for (const [canonical, pattern] of KO_UNAMBIGUOUS_CHURCH_FIXES) {
      out = out.replace(pattern, canonical);
    }
    for (const [canonical, pattern] of KO_TOPIC_GATED_NAME_VARIANTS) {
      if (domainHint.includes(canonical)) {
        out = out.replace(pattern, canonical);
      }
    }
    return normalizeKoSpokenVerseRefs(out);
  }

  if (lang === "en") {
    for (const [canonical, pattern] of EN_TOPIC_GATED_NAME_VARIANTS) {
      if (domainHintLower.includes(canonical.toLowerCase())) {
        out = out.replace(pattern, canonical);
      }
    }
  }
  return out;
}
