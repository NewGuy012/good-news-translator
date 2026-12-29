import { type Lang, SUPPORTED_LANGUAGES } from "./protocol.ts";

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
  "bruce",
  "damon",
  "daniel",
  "evan",
  "gordon",
  "gryphon",
  "jamie",
  "lee",
  "malcolm",
  "martin",
  "minsu",
  "nathan",
  "oliver",
  "rishi",
  "tom",
  "민수",
  // Microsoft Windows / Edge English & Korean
  "andrew",
  "bongjin",
  "brandon",
  "brian",
  "christopher",
  "david",
  "davis",
  "eric",
  "george",
  "gookmin",
  "guy",
  "hyunsu",
  "injoon",
  "jacob",
  "james",
  "jason",
  "liam",
  "mark",
  "richard",
  "roger",
  "ryan",
  "sean",
  "steffan",
  "tony",
  "william",
  "국민",
  "봉진",
  "인준",
  "현수",
]);

const ANDROID_MALE_VOICE_PATTERN =
  /(?:en-us-x-(?:iol|iom|tpd)|en-gb-x-(?:gbb|gbd|rjs)|ko-kr-x-(?:koc|kod))(?:$|[^a-z0-9])/i;

const SIRI_US_MALE_VOICE_PATTERN =
  /(?:^|[^a-z0-9])voice[^a-z0-9]*[23](?:$|[^a-z0-9])/;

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

function isMaleVoice(
  voice: { name: string; voiceURI?: string },
  normalizedLang: string,
): boolean {
  const combined = `${voice.name} ${voice.voiceURI ?? ""}`.toLowerCase();
  const tokens = combined.split(/[^a-z가-힣]+/).filter(Boolean);
  if (tokens.includes("female")) return false;
  if (
    tokens.includes("male") ||
    ANDROID_MALE_VOICE_PATTERN.test(combined.replace(/_/g, "-"))
  ) {
    return true;
  }
  if (
    (normalizedLang === "en-us" || normalizedLang.startsWith("en-us-")) &&
    tokens.includes("siri") &&
    SIRI_US_MALE_VOICE_PATTERN.test(combined)
  ) {
    return true;
  }
  return tokens.some(
    (token) =>
      MALE_VOICE_NAMES.has(token) ||
      (token.endsWith("multilingual") &&
        MALE_VOICE_NAMES.has(token.slice(0, -"multilingual".length))),
  );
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
  const qualityText = `${voice.name} ${voice.voiceURI ?? ""}`.toLowerCase();
  const normalizedLang = normalizeVoiceLang(voice.lang);
  const targetBcp47 = normalizeVoiceLang(SUPPORTED_LANGUAGES[lang].bcp47);
  const isTargetLocale =
    normalizedLang === targetBcp47 ||
    normalizedLang.startsWith(`${targetBcp47}-`);
  const isMale = isMaleVoice(voice, normalizedLang);

  // Space tiers by 20 (> max 15 intra-tier bonus) so target-locale male voices always win.
  let score: number;
  if (voice.localService && isTargetLocale && isMale) {
    score = 160;
  } else if (!voice.localService && isTargetLocale && isMale) {
    score = 140;
  } else if (voice.localService && isMale) {
    score = 120;
  } else if (voice.localService && isTargetLocale) {
    score = 100;
  } else if (voice.localService) {
    score = 80;
  } else if (isMale) {
    score = 60;
  } else if (isTargetLocale) {
    score = 40;
  } else {
    score = 20;
  }

  if (
    qualityText.includes("premium") ||
    qualityText.includes("enhanced") ||
    qualityText.includes("neural")
  ) {
    score += 10;
  } else if (
    qualityText.includes("natural") ||
    qualityText.includes("siri") ||
    qualityText.includes("google")
  ) {
    score += 6;
  }
  if (
    !isTargetLocale &&
    lang === "en" &&
    PREFERRED_EN_LOCALES.has(normalizedLang)
  ) {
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
