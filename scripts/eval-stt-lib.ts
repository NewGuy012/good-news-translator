import { existsSync } from "node:fs";
import { mkdir, readdir, rm } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, extname, join } from "node:path";
import {
  applyConservativeSttCorrections,
  buildSermonSttPrompt,
  cleanTranscriptText,
} from "../src/shared/ai.ts";
import { decodeWavMono, encodeWavMono } from "../src/shared/audio-codec.ts";
import type { Lang } from "../src/shared/protocol.ts";
import { summarizeStats } from "./eval-metrics.ts";
import { findBinary } from "./local-ai.ts";

export type SuiteFilter =
  "all" | "sermon" | "noisy" | "real" | "edge" | "long" | "custom";
export type Profile = "fast" | "full";
const PROMPT_MODES = [
  "app",
  "none",
  "tail",
  "glossary-only",
  "compact-tail-first",
  "prose",
] as const;
export type PromptMode = (typeof PROMPT_MODES)[number];
const VALID_PROMPT_MODES = new Set<string>(PROMPT_MODES);

export function parsePromptMode(raw: string): PromptMode {
  if (VALID_PROMPT_MODES.has(raw)) return raw as PromptMode;
  throw new Error(
    `Invalid --prompt-mode "${raw}". Expected one of: ${PROMPT_MODES.join(", ")}.`,
  );
}

export const EDGE_RECENT_SOURCE: Record<Lang, string> = {
  ko: "너희는 그 은혜에 의하여 믿음으로 말미암아 구원을 받았으니",
  en: "Let us open our Bibles to Romans 8:28.",
};
type AcousticTier = "moderate" | "harsh" | "organ";

export interface AudioSample {
  id: string;
  suite: "sermon" | "noisy" | "real" | "edge" | "long" | "custom";
  tag: string;
  lang: Lang;
  reference: string;
  wavPath: string;
  durationSec: number;
  expectedTerms?: readonly string[];
  termCategory?: "core" | "rare" | "custom" | "code-switch";
  acousticTier?: AcousticTier;
  expectEmpty?: boolean;
  withPrompt?: boolean;
  fast?: boolean;
}

export interface EvalResultItem {
  id: string;
  suite: AudioSample["suite"];
  tag: string;
  lang: Lang;
  durationSec: number;
  reference: string;
  rawText: string;
  cleanedText: string;
  latencyMs: number;
  rtfx: number;
  errorRate: number | null;
  edits: number;
  subs: number;
  dels: number;
  ins: number;
  refUnits: number;
  hasPunct: boolean;
  refHasPunct: boolean;
  termsMatched: string[];
  termsMissed: string[];
  termCategory?: AudioSample["termCategory"];
  acousticTier?: AcousticTier;
  expectEmpty: boolean;
  rawClean: boolean;
  appClean: boolean;
}

interface ErrorBreakdown {
  rate: number | null;
  edits: number;
  subs: number;
  dels: number;
  ins: number;
  units: number;
}

export interface EvalSummary {
  version: number;
  preset: string;
  model: string;
  runtime: "local" | "webgpu";
  profile: Profile;
  promptMode: PromptMode;
  suite: SuiteFilter;
  hpf: boolean;
  normalize: boolean;
  postCorrect: boolean;
  extraForm: Record<string, string>;
  url: string;
  timestamp: string;
  runs: number;
  totalItems: number;
  totalAudioSec: number;
  meanMs: number;
  p50Ms: number;
  p95Ms: number;
  maxMs: number;
  avgRtfx: number;
  loadMs?: number;
  warmupMs?: number;
  contentionMeanMs?: number;
  contentionDeltaMs?: number;
  sermonKoCer: number | null;
  sermonEnWer: number | null;
  sermonKoBreakdown: ErrorBreakdown;
  sermonEnBreakdown: ErrorBreakdown;
  sermonTermHits: number;
  sermonTermTotal: number;
  rareTermHits: number;
  rareTermTotal: number;
  customTermHits: number;
  customTermTotal: number;
  codeSwitchTermHits: number;
  codeSwitchTermTotal: number;
  punctuationRate: number | null;
  noisyModerateKoCer: number | null;
  noisyHarshKoCer: number | null;
  noisyOrganKoCer: number | null;
  noisyKoCer: number | null;
  noisyEnWer: number | null;
  noisyTermHits: number;
  noisyTermTotal: number;
  realKoZerothCer: number | null;
  realKoKssCer: number | null;
  realKoCer: number | null;
  realEnCleanWer: number | null;
  realEnOtherWer: number | null;
  realEnPeoplesWer: number | null;
  realEnWer: number | null;
  longKoCer: number | null;
  longEnWer: number | null;
  edgeSilenceRawClean: number;
  edgeSilenceAppClean: number;
  edgeSilenceTotal: number;
  edgeShortKeep: number;
  edgeShortTotal: number;
  customCer: number | null;
  items: EvalResultItem[];
}

interface SermonLine {
  id: string;
  tag: string;
  lang: Lang;
  voice: string;
  rate?: string;
  text: string;
  expectedTerms: readonly string[];
  termCategory?: AudioSample["termCategory"];
  fast?: boolean;
}

const MANIFEST_VERSION = 3;
export const SAMPLE_RATE = 16_000;
export const DEFAULT_CACHE_DIR = join(
  homedir(),
  ".cache",
  "good-news-translator",
  "eval-stt",
);
export const SERMON_TOPIC =
  "에베소서 2장 — 구원은 하나님의 은혜 (하박국 2장, 스바냐 3장)";
export const SERMON_GLOSSARY =
  "김목사님 = Pastor Kim\n은혜교회 = Grace Church\n새생명침례교회 = New Life Baptist Church\n정현우 담임목사님 = Senior Pastor Hyunwoo Jung\n스바냐 = Zephaniah\n하박국 = Habakkuk";

const SERMON_LINES: readonly SermonLine[] = [
  {
    id: "ko-01",
    tag: "greeting",
    lang: "ko",
    voice: "ko-KR-InJoonNeural",
    text: "사랑하는 성도 여러분, 오늘 주일 예배에 오신 모든 분들을 주님의 이름으로 축복합니다.",
    expectedTerms: ["성도", "주일 예배|주일예배", "축복"],
    termCategory: "core",
    fast: true,
  },
  {
    id: "ko-02",
    tag: "custom-glossary",
    lang: "ko",
    voice: "ko-KR-SunHiNeural",
    text: "은혜교회 김목사님께서 오늘 함께 말씀을 전해 주시겠습니다.",
    expectedTerms: ["은혜교회|은혜 교회", "김목사님|김 목사님"],
    termCategory: "custom",
    fast: true,
  },
  {
    id: "ko-03",
    tag: "scripture-intro",
    lang: "ko",
    voice: "ko-KR-InJoonNeural",
    text: "오늘 우리가 함께 나눌 본문은 에베소서 2장 8절에서 9절 말씀입니다.",
    expectedTerms: ["에베소서", "2장|이장", "8절|팔절", "9절|구절"],
    termCategory: "core",
    fast: true,
  },
  {
    id: "ko-04",
    tag: "bible-eph2",
    lang: "ko",
    voice: "ko-KR-InJoonNeural",
    text: "너희는 그 은혜에 의하여 믿음으로 말미암아 구원을 받았으니 이것은 너희에게서 난 것이 아니요 하나님의 선물이라.",
    expectedTerms: ["은혜", "믿음", "말미암아", "구원", "선물"],
    termCategory: "core",
  },
  {
    id: "ko-05",
    tag: "bible-eph2-v9",
    lang: "ko",
    voice: "ko-KR-SunHiNeural",
    text: "행위에서 난 것이 아니니 이는 누구든지 자랑하지 못하게 함이라.",
    expectedTerms: ["행위", "자랑"],
    termCategory: "core",
  },
  {
    id: "ko-06",
    tag: "pro-drop-1",
    lang: "ko",
    voice: "ko-KR-InJoonNeural",
    text: "하나님께서는 죄와 허물로 죽었던 우리를 먼저 사랑하셨습니다.",
    expectedTerms: ["하나님", "허물", "사랑"],
    termCategory: "core",
  },
  {
    id: "ko-07",
    tag: "pro-drop-2",
    lang: "ko",
    voice: "ko-KR-SunHiNeural",
    text: "우리의 연약함을 아시고 친히 십자가에서 보혈을 흘려 주셨습니다.",
    expectedTerms: ["연약함", "십자가", "보혈"],
    termCategory: "core",
    fast: true,
  },
  {
    id: "ko-08",
    tag: "pro-drop-3",
    lang: "ko",
    voice: "ko-KR-InJoonNeural",
    text: "지금도 성령님을 통해 우리 안에 거하시며 인도해 주십니다.",
    expectedTerms: ["성령님", "인도"],
    termCategory: "core",
  },
  {
    id: "ko-09",
    tag: "pro-drop-4",
    lang: "ko",
    voice: "ko-KR-SunHiNeural",
    text: "그러므로 낙심하지 말고 끝까지 믿음으로 순종하며 나아갑시다.",
    expectedTerms: ["낙심", "믿음", "순종"],
    termCategory: "core",
  },
  {
    id: "ko-10",
    tag: "sov-stitched-1",
    lang: "ko",
    voice: "ko-KR-InJoonNeural",
    text: "오늘 우리가 하나님 앞에 나아갈 때에 겸손한 마음으로 기도해야 합니다.",
    expectedTerms: ["하나님", "겸손", "기도"],
    termCategory: "core",
  },
  {
    id: "ko-11",
    tag: "sov-stitched-2",
    lang: "ko",
    voice: "ko-KR-SunHiNeural",
    text: "예수님께서 십자가 위에서 모든 죄의 값을 치르시고 사흘 만에 부활하셨습니다.",
    expectedTerms: ["예수님", "십자가", "사흘", "부활"],
    termCategory: "core",
  },
  {
    id: "ko-12",
    tag: "bible-ps23",
    lang: "ko",
    voice: "ko-KR-InJoonNeural",
    text: "여호와는 나의 목자시니 내게 부족함이 없으리로다. 내가 사망의 음침한 골짜기로 다닐지라도 해를 두려워하지 않을 것은 주께서 나와 함께 하심이라.",
    expectedTerms: ["여호와", "목자", "사망의 음침한 골짜기"],
    termCategory: "core",
    fast: true,
  },
  {
    id: "ko-13",
    tag: "bible-rom8",
    lang: "ko",
    voice: "ko-KR-SunHiNeural",
    text: "로마서 8장 28절처럼 하나님을 사랑하는 자 곧 그의 뜻대로 부르심을 입은 자들에게는 모든 것이 합력하여 선을 이루느니라.",
    expectedTerms: ["로마서", "8장|팔장", "28절|이십팔절", "합력"],
    termCategory: "core",
  },
  {
    id: "ko-14",
    tag: "bible-jn316",
    lang: "ko",
    voice: "ko-KR-InJoonNeural",
    text: "요한복음 3장 16절 말씀입니다. 하나님이 세상을 이처럼 사랑하사 독생자를 주셨으니 이는 그를 믿는 자마다 멸망하지 않고 영생을 얻게 하려 하심이라.",
    expectedTerms: ["요한복음", "독생자", "멸망", "영생"],
    termCategory: "core",
  },
  {
    id: "ko-15",
    tag: "church-idioms-1",
    lang: "ko",
    voice: "ko-KR-SunHiNeural",
    text: "예배 후에는 각 구역별로 모여 교제를 나누고 서로의 기도 제목을 위해 중보기도 하겠습니다.",
    expectedTerms: ["구역", "교제", "기도 제목|기도제목", "중보기도|중보 기도"],
    termCategory: "core",
  },
  {
    id: "ko-16",
    tag: "church-idioms-2",
    lang: "ko",
    voice: "ko-KR-InJoonNeural",
    text: "삶의 시험과 연단 속에서도 하나님 나라의 소망을 잃지 마시기 바랍니다.",
    expectedTerms: ["시험", "연단", "하나님 나라|하나님나라", "소망"],
    termCategory: "core",
  },
  {
    id: "ko-17",
    tag: "church-titles",
    lang: "ko",
    voice: "ko-KR-SunHiNeural",
    text: "이 권사님과 박 집사님, 그리고 새벽 기도에 나오신 모든 분들께 감사드립니다.",
    expectedTerms: [
      "이 권사님|이권사님",
      "박 집사님|박집사님",
      "새벽 기도|새벽기도",
    ],
    termCategory: "core",
    fast: true,
  },
  {
    id: "ko-18",
    tag: "homophone-blood",
    lang: "ko",
    voice: "ko-KR-InJoonNeural",
    text: "예수님의 보혈로 우리가 죄사함을 받았습니다.",
    expectedTerms: ["보혈", "죄사함|죄 사함"],
    termCategory: "core",
    fast: true,
  },
  {
    id: "ko-19",
    tag: "homophone-repent",
    lang: "ko",
    voice: "ko-KR-SunHiNeural",
    text: "이제 진심으로 회개하고 주님께 돌아가야 합니다.",
    expectedTerms: ["회개"],
    termCategory: "core",
    fast: true,
  },
  {
    id: "ko-20",
    tag: "prayer-closing",
    lang: "ko",
    voice: "ko-KR-InJoonNeural",
    text: "주님, 이 한 주간도 말씀을 붙들고 살아가도록 인도하여 주시옵소서. 예수님의 이름으로 기도드립니다. 아멘.",
    expectedTerms: ["말씀", "주시옵소서", "아멘"],
    termCategory: "core",
  },
  {
    id: "ko-21",
    tag: "rare-habakkuk",
    lang: "ko",
    voice: "ko-KR-InJoonNeural",
    text: "하박국 2장 4절 말씀처럼 오직 의인은 그의 믿음으로 말미암아 살리라.",
    expectedTerms: ["하박국", "2장|이장", "4절|사절", "의인"],
    termCategory: "rare",
    fast: true,
  },
  {
    id: "ko-22",
    tag: "rare-zephaniah",
    lang: "ko",
    voice: "ko-KR-SunHiNeural",
    text: "스바냐 3장 17절에는 너의 하나님 여호와가 너의 가운데 계시니 그는 구원을 베푸실 전능자시라고 기록되어 있습니다.",
    expectedTerms: ["스바냐", "3장|삼장", "17절|십칠절", "전능자"],
    termCategory: "rare",
    fast: true,
  },
  {
    id: "ko-23",
    tag: "rare-thess-lam",
    lang: "ko",
    voice: "ko-KR-InJoonNeural",
    text: "데살로니가전서 5장 16절에서 18절과 예레미야애가 3장 22절을 함께 묵상하겠습니다.",
    expectedTerms: ["데살로니가전서", "예레미야애가|예레미야 애가", "묵상"],
    termCategory: "rare",
    fast: true,
  },
  {
    id: "ko-24",
    tag: "rare-ot-names",
    lang: "ko",
    voice: "ko-KR-SunHiNeural",
    text: "살렘 왕 멜기세덱의 반차와 바벨론 왕 느부갓네살의 이야기를 구약 성경에서 찾아볼 수 있습니다.",
    expectedTerms: ["멜기세덱", "느부갓네살", "구약"],
    termCategory: "rare",
  },
  {
    id: "ko-25",
    tag: "custom-new-life",
    lang: "ko",
    voice: "ko-KR-HyunsuMultilingualNeural",
    text: "새생명침례교회 정현우 담임목사님께서 오늘 축도와 성찬을 집례해 주시겠습니다.",
    expectedTerms: [
      "새생명침례교회|새생명 침례교회|새 생명 침례교회",
      "정현우",
      "담임목사님|담임 목사님",
      "축도",
      "성찬",
    ],
    termCategory: "custom",
    fast: true,
  },
  {
    id: "ko-26",
    tag: "liturgy-terms",
    lang: "ko",
    voice: "ko-KR-SunHiNeural",
    text: "다 함께 일어나셔서 사도신경을 고백하시고 십일조와 헌금을 드리며 안수집사님께서 대표로 기도해 주시겠습니다.",
    expectedTerms: ["사도신경", "십일조", "헌금", "안수집사님|안수 집사님"],
    termCategory: "rare",
  },
  {
    id: "ko-27",
    tag: "code-switch-ko-1",
    lang: "ko",
    voice: "ko-KR-HyunsuMultilingualNeural",
    text: "오늘 설교의 핵심 키워드는 바로 grace, 하나님의 조건 없는 은혜입니다.",
    expectedTerms: ["grace|그레이스", "은혜"],
    termCategory: "code-switch",
    fast: true,
  },
  {
    id: "ko-28",
    tag: "code-switch-ko-2",
    lang: "ko",
    voice: "ko-KR-InJoonNeural",
    text: "예배 후에 fellowship hall에서 youth group과 함께 점심 교제를 나눕니다.",
    expectedTerms: ["fellowship|펠로우십", "youth group|유스 그룹|유스그룹"],
    termCategory: "code-switch",
  },
  {
    id: "en-01",
    tag: "en-scripture",
    lang: "en",
    voice: "en-US-AndrewNeural",
    text: "Let us open our Bibles to Romans 8:28.",
    expectedTerms: ["romans", "8:28|8 28|8 verse 28|eight twenty eight|828"],
    termCategory: "core",
    fast: true,
  },
  {
    id: "en-02",
    tag: "en-pastoral",
    lang: "en",
    voice: "en-US-AvaNeural",
    text: "May the grace and peace of our Lord Jesus Christ be with you all today.",
    expectedTerms: ["grace", "peace", "jesus christ"],
    termCategory: "core",
    fast: true,
  },
  {
    id: "en-03",
    tag: "en-prayer",
    lang: "en",
    voice: "en-US-AndrewNeural",
    text: "Father, forgive our sins and strengthen us by Your Holy Spirit. Amen.",
    expectedTerms: ["forgive", "holy spirit", "amen"],
    termCategory: "core",
    fast: true,
  },
  {
    id: "en-04",
    tag: "en-rare-habakkuk",
    lang: "en",
    voice: "en-US-BrianNeural",
    text: "As it is written in Habakkuk chapter 2, verse 4, the righteous shall live by faith.",
    expectedTerms: ["habakkuk", "2|two", "4|four", "righteous", "faith"],
    termCategory: "rare",
    fast: true,
  },
  {
    id: "en-05",
    tag: "en-rare-zephaniah",
    lang: "en",
    voice: "en-US-EmmaNeural",
    text: "Zephaniah 3:17 reminds us that the Lord your God is with you, the Mighty Warrior who saves.",
    expectedTerms: ["zephaniah", "3:17|3 17|3 verse 17", "mighty warrior"],
    termCategory: "rare",
    fast: true,
  },
  {
    id: "en-06",
    tag: "en-rare-1thess",
    lang: "en",
    voice: "en-US-BrianNeural",
    text: "Turn with me to 1 Thessalonians 5:16 through 18: rejoice always, pray continually, give thanks in all circumstances.",
    expectedTerms: ["thessalonians", "rejoice", "circumstances"],
    termCategory: "rare",
  },
  {
    id: "en-07",
    tag: "en-rare-names",
    lang: "en",
    voice: "en-US-EmmaNeural",
    text: "Hebrews points us back to Melchizedek, king of Salem, priest of God Most High.",
    expectedTerms: ["hebrews", "melchizedek", "salem"],
    termCategory: "rare",
  },
  {
    id: "en-08",
    tag: "en-custom-names",
    lang: "en",
    voice: "en-US-AndrewNeural",
    text: "Senior Pastor Hyunwoo Jung of New Life Baptist Church will lead us in Communion and the benediction.",
    expectedTerms: [
      "hyunwoo jung|hyun woo jung",
      "new life baptist church",
      "communion",
      "benediction",
    ],
    termCategory: "custom",
    fast: true,
  },
  {
    id: "en-09",
    tag: "en-custom-kim",
    lang: "en",
    voice: "en-US-AvaNeural",
    text: "Today Pastor Kim at Grace Church continues our series through Ephesians chapter 2.",
    expectedTerms: ["pastor kim", "grace church", "ephesians"],
    termCategory: "custom",
  },
  {
    id: "en-10",
    tag: "en-ephesians-quote",
    lang: "en",
    voice: "en-US-BrianNeural",
    text: "For it is by grace you have been saved, through faith, and this is not from yourselves, it is the gift of God.",
    expectedTerms: ["grace", "saved", "faith", "gift of god"],
    termCategory: "core",
  },
  {
    id: "en-11",
    tag: "en-psalm-23",
    lang: "en",
    voice: "en-US-AvaNeural",
    text: "Even though I walk through the valley of the shadow of death, I will fear no evil, for You are with me.",
    expectedTerms: ["valley", "shadow of death", "evil"],
    termCategory: "core",
  },
  {
    id: "en-12",
    tag: "en-theology",
    lang: "en",
    voice: "en-US-AndrewNeural",
    text: "Justification is a gracious act of God, and sanctification is His ongoing work in every believer.",
    expectedTerms: ["justification", "sanctification", "believer"],
    termCategory: "rare",
  },
  {
    id: "en-13",
    tag: "en-liturgy",
    lang: "en",
    voice: "en-US-EmmaNeural",
    text: "Let us stand together and recite the Apostles' Creed before we bring our tithes and offerings.",
    expectedTerms: ["apostles' creed|apostles creed", "tithes", "offerings"],
    termCategory: "core",
  },
  {
    id: "en-14",
    tag: "en-code-switch",
    lang: "en",
    voice: "en-US-AndrewMultilingualNeural",
    text: "Our Korean congregation calls this grace 은혜, and after service we gather for 새벽 기도 tomorrow morning.",
    expectedTerms: ["은혜", "새벽 기도|새벽기도"],
    termCategory: "code-switch",
    fast: true,
  },
  // 4 prosody / speaking-rate stress lines
  {
    id: "ko-29",
    tag: "prosody-fast-ko",
    lang: "ko",
    voice: "ko-KR-InJoonNeural",
    rate: "+20%",
    text: "사랑하는 성도 여러분, 절대 낙심하지 마십시오. 하나님께서 지금도 여러분의 기도를 듣고 계십니다!",
    expectedTerms: ["성도", "낙심", "하나님", "기도"],
    termCategory: "core",
    fast: true,
  },
  {
    id: "ko-30",
    tag: "prosody-slow-ko",
    lang: "ko",
    voice: "ko-KR-HyunsuMultilingualNeural",
    rate: "-15%",
    text: "주님, 우리의 상한 마음을 만지시고 십자가의 보혈로 정결하게 씻어 주시옵소서.",
    expectedTerms: ["십자가", "보혈", "정결"],
    termCategory: "core",
  },
  {
    id: "en-15",
    tag: "prosody-fast-en",
    lang: "en",
    voice: "en-US-BrianNeural",
    rate: "+20%",
    text: "Brothers and sisters, never lose hope! God is working all things together for the good of those who love Him!",
    expectedTerms: ["brothers and sisters", "hope", "love him"],
    termCategory: "core",
    fast: true,
  },
  {
    id: "en-16",
    tag: "prosody-slow-en",
    lang: "en",
    voice: "en-US-AvaNeural",
    rate: "-15%",
    text: "Lord, search our hearts today, forgive our transgressions, and renew a steadfast spirit within us.",
    expectedTerms: ["forgive", "transgressions", "steadfast spirit"],
    termCategory: "core",
  },
];

const NOISY_SPECS: ReadonlyArray<{
  srcId: string;
  tier: AcousticTier;
  fast?: boolean;
}> = [
  // Moderate sanctuary (14 dB SNR, RT60=0.9s): 12 KO + 6 EN
  { srcId: "ko-02", tier: "moderate", fast: true },
  { srcId: "ko-03", tier: "moderate" },
  { srcId: "ko-07", tier: "moderate" },
  { srcId: "ko-12", tier: "moderate", fast: true },
  { srcId: "ko-15", tier: "moderate" },
  { srcId: "ko-17", tier: "moderate" },
  { srcId: "ko-18", tier: "moderate", fast: true },
  { srcId: "ko-19", tier: "moderate" },
  { srcId: "ko-21", tier: "moderate" },
  { srcId: "ko-22", tier: "moderate", fast: true },
  { srcId: "ko-25", tier: "moderate" },
  { srcId: "ko-27", tier: "moderate" },
  { srcId: "en-01", tier: "moderate", fast: true },
  { srcId: "en-02", tier: "moderate" },
  { srcId: "en-04", tier: "moderate" },
  { srcId: "en-05", tier: "moderate", fast: true },
  { srcId: "en-08", tier: "moderate" },
  { srcId: "en-10", tier: "moderate" },
  // Harsh sanctuary (7 dB SNR, RT60=1.4s, distant -12 dB + soft clip): 6 KO + 4 EN
  { srcId: "ko-02", tier: "harsh" },
  { srcId: "ko-12", tier: "harsh", fast: true },
  { srcId: "ko-17", tier: "harsh" },
  { srcId: "ko-18", tier: "harsh", fast: true },
  { srcId: "ko-19", tier: "harsh" },
  { srcId: "ko-22", tier: "harsh" },
  { srcId: "en-01", tier: "harsh" },
  { srcId: "en-05", tier: "harsh", fast: true },
  { srcId: "en-08", tier: "harsh" },
  { srcId: "en-12", tier: "harsh" },
  // Speech over organ/piano chord pad (~10 dB SIR): 6 KO + 2 EN
  { srcId: "ko-01", tier: "organ" },
  { srcId: "ko-04", tier: "organ" },
  { srcId: "ko-14", tier: "organ" },
  { srcId: "ko-18", tier: "organ", fast: true },
  { srcId: "ko-20", tier: "organ", fast: true },
  { srcId: "ko-25", tier: "organ" },
  { srcId: "en-02", tier: "organ", fast: true },
  { srcId: "en-03", tier: "organ" },
];

const LONG_LINES: readonly SermonLine[] = [
  {
    id: "long-ko-01",
    tag: "long-eph2",
    lang: "ko",
    voice: "ko-KR-InJoonNeural",
    text: "사랑하는 성도 여러분, 오늘 에베소서 2장 말씀은 허물과 죄로 죽었던 우리를 하나님께서 크신 사랑과 긍휼로 그리스도와 함께 살리셨다고 선포합니다. 그러므로 구원은 결코 우리의 행위에서 난 것이 아니며 오직 믿음으로 받는 하나님의 값없는 선물임을 기억하시기 바랍니다.",
    expectedTerms: ["에베소서", "긍휼", "구원", "행위", "선물"],
    fast: true,
  },
  {
    id: "long-ko-02",
    tag: "long-ps23",
    lang: "ko",
    voice: "ko-KR-SunHiNeural",
    text: "여호와는 나의 목자시니 내게 부족함이 없으리로다. 그가 나를 푸른 풀밭에 누이시며 쉴 만한 물 가로 인도하시는도다. 내 영혼을 소생시키시고 자기 이름을 위하여 의의 길로 인도하시는도다.",
    expectedTerms: ["여호와", "푸른 풀밭", "쉴 만한 물", "소생", "의의 길"],
  },
  {
    id: "long-ko-03",
    tag: "long-jn316",
    lang: "ko",
    voice: "ko-KR-HyunsuMultilingualNeural",
    text: "하나님이 세상을 이처럼 사랑하사 독생자를 주셨으니 이는 그를 믿는 자마다 멸망하지 않고 영생을 얻게 하려 하심이라. 하나님이 그 아들을 세상에 보내신 것은 세상을 심판하려 하심이 아니요 그로 말미암아 세상이 구원을 받게 하려 하심이라.",
    expectedTerms: ["독생자", "멸망", "영생", "심판", "구원"],
  },
  {
    id: "long-ko-04",
    tag: "long-announcement",
    lang: "ko",
    voice: "ko-KR-SunHiNeural",
    text: "오늘 예배를 마친 후에는 새생명침례교회 친교실에서 구역별 모임을 갖고 정현우 담임목사님과 김목사님께서 인도하시는 선교 보고와 중보기도 시간에 함께 참여해 주시기를 부탁드립니다.",
    expectedTerms: [
      "새생명침례교회|새생명 침례교회|새 생명 침례교회",
      "정현우",
      "김목사님|김 목사님",
      "중보기도|중보 기도",
    ],
  },
  {
    id: "long-ko-05",
    tag: "long-prayer",
    lang: "ko",
    voice: "ko-KR-InJoonNeural",
    text: "사랑의 하나님 아버지, 한 주간 동안 연약한 우리를 지켜 주시고 오늘도 주일 예배의 자리로 불러 주심을 감사합니다. 십자가의 보혈로 우리의 모든 죄를 씻어 주시고 진심으로 회개하며 성령님의 인도하심 따라 살아가는 은혜교회 성도들이 되게 하여 주시옵소서. 예수님의 이름으로 기도드립니다. 아멘.",
    expectedTerms: ["보혈", "회개", "성령님", "은혜교회|은혜 교회", "아멘"],
  },
  {
    id: "long-en-01",
    tag: "long-en-eph2",
    lang: "en",
    voice: "en-US-AndrewNeural",
    text: "Dear brothers and sisters, Ephesians chapter 2 reminds us that because of His great love for us, God, who is rich in mercy, made us alive with Christ even when we were dead in transgressions. It is by grace you have been saved, through faith, not by works, so that no one can boast.",
    expectedTerms: ["ephesians", "mercy", "transgressions", "grace", "boast"],
    fast: true,
  },
  {
    id: "long-en-02",
    tag: "long-en-rom8",
    lang: "en",
    voice: "en-US-AvaNeural",
    text: "Therefore, there is now no condemnation for those who are in Christ Jesus, because through Christ Jesus the law of the Spirit who gives life has set you free from the law of sin and death.",
    expectedTerms: [
      "condemnation",
      "christ jesus",
      "law of the spirit",
      "free",
    ],
  },
  {
    id: "long-en-03",
    tag: "long-en-prayer",
    lang: "en",
    voice: "en-US-BrianNeural",
    text: "Heavenly Father, we thank you for gathering Grace Church together this Sunday morning. As Senior Pastor Hyunwoo Jung opens Habakkuk and Zephaniah, please speak through Your Word, forgive our sins, and fill every heart with Your peace and joy. In Jesus' name we pray, Amen.",
    expectedTerms: [
      "grace church",
      "hyunwoo jung|hyun woo jung",
      "habakkuk",
      "zephaniah",
      "amen",
    ],
  },
];

const EDGE_SHORT_SPEECH = [
  {
    id: "edge-amen-ko",
    tag: "short-amen-ko",
    lang: "ko" as const,
    voice: "ko-KR-InJoonNeural",
    text: "아멘.",
    expectedTerms: ["아멘"],
    fast: true,
  },
  {
    id: "edge-hallelujah-ko",
    tag: "short-hallelujah-ko",
    lang: "ko" as const,
    voice: "ko-KR-SunHiNeural",
    text: "할렐루야!",
    expectedTerms: ["할렐루야"],
    fast: true,
  },
  {
    id: "edge-yes-ko",
    tag: "short-yes-ko",
    lang: "ko" as const,
    voice: "ko-KR-InJoonNeural",
    text: "네.",
    expectedTerms: ["네"],
  },
  {
    id: "edge-thanks-ko",
    tag: "short-thanks-ko",
    lang: "ko" as const,
    voice: "ko-KR-SunHiNeural",
    text: "감사합니다.",
    expectedTerms: ["감사합니다"],
  },
  {
    id: "edge-lord-ko",
    tag: "short-lord-ko",
    lang: "ko" as const,
    voice: "ko-KR-HyunsuMultilingualNeural",
    text: "주여.",
    expectedTerms: ["주여"],
  },
  {
    id: "edge-amen-en",
    tag: "short-amen-en",
    lang: "en" as const,
    voice: "en-US-AndrewNeural",
    text: "Amen.",
    expectedTerms: ["amen"],
    fast: true,
  },
  {
    id: "edge-hallelujah-en",
    tag: "short-hallelujah-en",
    lang: "en" as const,
    voice: "en-US-AvaNeural",
    text: "Hallelujah!",
    expectedTerms: ["hallelujah"],
  },
  {
    id: "edge-praise-en",
    tag: "short-praise-en",
    lang: "en" as const,
    voice: "en-US-BrianNeural",
    text: "Praise the Lord.",
    expectedTerms: ["praise the lord"],
  },
] as const;

// Skip Zeroth utterances with spelled-out Sino-Korean numbers so models writing "2016년" aren't penalized.
const ZEROTH_NUMBER_PATTERN =
  /(?:^|\s)(?:이천|일천|구백|팔백|칠백|육백|오백|사백|삼백|이백|백|구십|팔십|칠십|육십|오십|사십|삼십|이십|십|영|일|이|삼|사|오|육|칠|팔|구)\s*(?:년|월|일|시|분|초|원|억|만|명|개|호|층|퍼센트|달러|킬로|미터|센티|점|십|백|천)/;

const EN_NUMBER_WORD_PATTERN =
  /\b(?:zero|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundred|thousand|million)\b/i;

async function runProcess(cmd: string[]): Promise<void> {
  const proc = Bun.spawn(cmd, { stdout: "ignore", stderr: "pipe" });
  const [code, stderr] = await Promise.all([
    proc.exited,
    new Response(proc.stderr).text(),
  ]);
  if (code !== 0) {
    throw new Error(
      `Command failed (${code}): ${cmd.join(" ")}\n${stderr.trim()}`,
    );
  }
}

async function convertToWav16k(inPath: string, outPath: string): Promise<void> {
  const afconvert = findBinary("afconvert");
  if (afconvert) {
    await runProcess([
      afconvert,
      "-f",
      "WAVE",
      "-d",
      `LEI16@${SAMPLE_RATE}`,
      "-c",
      "1",
      inPath,
      outPath,
    ]);
    return;
  }
  const ffmpeg = findBinary("ffmpeg");
  if (ffmpeg) {
    await runProcess([
      ffmpeg,
      "-y",
      "-i",
      inPath,
      "-ar",
      String(SAMPLE_RATE),
      "-ac",
      "1",
      "-c:a",
      "pcm_s16le",
      outPath,
    ]);
    return;
  }
  throw new Error(
    "Neither afconvert (macOS) nor ffmpeg found to convert audio to 16 kHz WAV.",
  );
}

export async function synthesizeSpeechWav(
  text: string,
  voice: string,
  lang: Lang,
  outWavPath: string,
  rate?: string,
): Promise<void> {
  const tmpRaw = `${outWavPath}.tmp.mp3`;
  const uvx = findBinary("uvx");
  try {
    if (uvx) {
      let lastErr: unknown;
      for (let attempt = 1; attempt <= 4; attempt++) {
        try {
          await runProcess([
            uvx,
            "--from",
            "edge-tts",
            "edge-tts",
            "--voice",
            voice,
            ...(rate ? [`--rate=${rate}`] : []),
            "--text",
            text,
            "--write-media",
            tmpRaw,
          ]);
          await convertToWav16k(tmpRaw, outWavPath);
          return;
        } catch (err) {
          lastErr = err;
          if (attempt < 4) await Bun.sleep(1_200 * attempt);
        }
      }
      console.warn(
        `  edge-tts failed for "${voice}", falling back to macOS say: ${lastErr instanceof Error ? lastErr.message.split("\n")[0] : String(lastErr)}`,
      );
    }
    const say = findBinary("say");
    if (say) {
      const aiff = `${outWavPath}.tmp.aiff`;
      const fallbackVoice = lang === "ko" ? "Yuna" : "Samantha";
      try {
        await runProcess([say, "-v", fallbackVoice, "-o", aiff, text]);
        await convertToWav16k(aiff, outWavPath);
      } finally {
        await rm(aiff, { force: true });
      }
      return;
    }
    throw new Error("Neither uvx (edge-tts) nor macOS say found.");
  } finally {
    await rm(tmpRaw, { force: true });
  }
}

export async function readWavSamples(wavPath: string): Promise<Float32Array> {
  return decodeWavMono(await Bun.file(wavPath).arrayBuffer());
}

export async function transcribeWavBytes(opts: {
  baseUrl: string;
  wavBytes: ArrayBuffer;
  filename: string;
  lang: Lang;
  prompt?: string;
  extraForm?: Record<string, string>;
}): Promise<{ rawText: string; latencyMs: number }> {
  const form = new FormData();
  form.set(
    "file",
    new Blob([opts.wavBytes], { type: "audio/wav" }),
    opts.filename,
  );
  form.set("language", opts.lang);
  if (opts.prompt) form.set("prompt", opts.prompt);
  form.set("response_format", "json");
  if (opts.extraForm) {
    for (const [k, v] of Object.entries(opts.extraForm)) {
      form.set(k, v);
    }
  }
  const t0 = performance.now();
  const res = await fetch(`${opts.baseUrl}/audio/transcriptions`, {
    method: "POST",
    body: form,
    signal: AbortSignal.timeout(60_000),
  });
  const latencyMs = performance.now() - t0;
  if (!res.ok) {
    throw new Error(
      `HTTP ${res.status} on ${opts.filename}: ${(await res.text()).slice(0, 200)}`,
    );
  }
  const data = await res.json<{ text?: unknown }>();
  return {
    rawText: typeof data.text === "string" ? data.text.trim() : "",
    latencyMs,
  };
}

async function getWavDurationSec(wavPath: string): Promise<number> {
  return (await readWavSamples(wavPath)).length / SAMPLE_RATE;
}

export function applyHighPass85Hz(
  pcm: Float32Array,
  sampleRate = SAMPLE_RATE,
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

export async function loadPreparedWavBytes(
  wavPath: string,
  hpf: boolean,
  normalize: boolean,
): Promise<ArrayBuffer> {
  if (!hpf && !normalize) {
    return Bun.file(wavPath).arrayBuffer();
  }
  let pcm = await readWavSamples(wavPath);
  if (hpf) pcm = applyHighPass85Hz(pcm, SAMPLE_RATE);
  if (normalize) pcm = normalizeAudioForStt(pcm);
  return encodeWavMono(pcm, SAMPLE_RATE);
}

function makePrng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1_664_525) + 1_013_904_223) >>> 0;
    return state / 0x1_0000_0000;
  };
}

function makeRmsScaledOrgan(
  sampleCount: number,
  targetRms: number,
): Float32Array {
  const out = new Float32Array(sampleCount);
  const freqs = [130.81, 164.81, 196.0, 261.63, 329.63, 392.0];
  let sumSq = 0;
  const fade = Math.round(0.15 * SAMPLE_RATE);
  for (let i = 0; i < sampleCount; i++) {
    const t = i / SAMPLE_RATE;
    const env = Math.min(1, i / fade) * Math.min(1, (sampleCount - i) / fade);
    // Gentle swell simulates sanctuary organ/piano sustain behind preaching.
    const swell = 0.8 + 0.2 * Math.sin(2 * Math.PI * 0.35 * t);
    let s = 0;
    for (let f = 0; f < freqs.length; f++) {
      s += Math.sin(2 * Math.PI * freqs[f] * t) / (f + 1);
    }
    const v = s * env * swell;
    out[i] = v;
    sumSq += v * v;
  }
  const scale = targetRms / Math.max(1e-6, Math.sqrt(sumSq / sampleCount));
  for (let i = 0; i < sampleCount; i++) out[i] *= scale;
  return out;
}

export function computeRms(pcm: Float32Array): number {
  let sumSq = 0;
  for (let i = 0; i < pcm.length; i++) sumSq += pcm[i] * pcm[i];
  return Math.sqrt(sumSq / Math.max(1, pcm.length));
}

function buildReverbTaps(
  rt60Sec: number,
  seed: number,
  tapCount: number,
): Array<[delaySamples: number, gain: number]> {
  const rand = makePrng(seed);
  const taps: Array<[number, number]> = [];
  const maxDelaySec = Math.min(0.85, rt60Sec * 0.65);
  for (let i = 0; i < tapCount; i++) {
    const frac = (i + 1) / tapCount;
    const delaySec = 0.012 + frac * frac * maxDelaySec + (rand() - 0.5) * 0.008;
    const clampedDelay = Math.max(0.01, delaySec);
    // Exponential RT60 decay (-60 dB at rt60Sec).
    const amp =
      Math.pow(10, (-3 * clampedDelay) / rt60Sec) * (0.45 + 0.55 * rand());
    const sign = rand() < 0.5 ? -1 : 1;
    taps.push([Math.round(clampedDelay * SAMPLE_RATE), sign * amp]);
  }
  let energy = 0;
  for (const [, g] of taps) energy += g * g;
  const norm = 0.52 / Math.max(1e-6, Math.sqrt(energy));
  for (const tap of taps) tap[1] *= norm;
  return taps;
}

export function applyTieredSanctuaryAcoustics(
  clean: Float32Array,
  tier: AcousticTier,
  seed: number,
): Float32Array {
  const rt60 = tier === "harsh" ? 1.4 : 0.9;
  const snrDb = tier === "harsh" ? 7 : tier === "moderate" ? 14 : 20;
  const dryGain = tier === "harsh" ? 0.58 : 0.72;
  const distantScale = tier === "harsh" ? 0.25 : 1.0; // -12 dB distant mic
  const tailSamples = Math.round((tier === "harsh" ? 0.45 : 0.3) * SAMPLE_RATE);
  const out = new Float32Array(clean.length + tailSamples);
  const taps = buildReverbTaps(rt60, seed, tier === "harsh" ? 28 : 20);
  const rand = makePrng(seed + 7919);

  // Convolve dry + exponentially decaying sanctuary IR.
  for (let i = 0; i < out.length; i++) {
    let wet = i < clean.length ? clean[i] * dryGain : 0;
    for (const [delay, gain] of taps) {
      const idx = i - delay;
      if (idx >= 0 && idx < clean.length) wet += clean[idx] * gain;
    }
    out[i] = wet;
  }

  const speechRms = Math.max(0.01, computeRms(out));
  const noiseTarget = speechRms / Math.pow(10, snrDb / 20);
  const noise = new Float32Array(out.length);
  let lp1 = 0;
  let lp2 = 0;
  for (let i = 0; i < out.length; i++) {
    const white = rand() * 2 - 1;
    // Band-limited pink-ish HVAC rumble.
    lp1 = 0.86 * lp1 + 0.14 * white;
    lp2 = 0.96 * lp2 + 0.04 * white;
    noise[i] = 0.65 * lp1 + 0.35 * lp2;
  }
  const noiseScale = noiseTarget / Math.max(1e-6, computeRms(noise));
  const organ =
    tier === "organ"
      ? makeRmsScaledOrgan(out.length, speechRms / Math.pow(10, 10 / 20))
      : null;

  for (let i = 0; i < out.length; i++) {
    let s = out[i] + noise[i] * noiseScale + (organ ? organ[i] : 0);
    if (tier === "harsh") {
      // Simulate slight podium limiter/soft-clipping before distance attenuation.
      s = Math.tanh(s * 1.35) * distantScale;
    }
    out[i] = Math.max(-0.98, Math.min(0.98, s));
  }
  return out;
}

function makeRoomNoise(durationSec: number, rmsTarget: number): Float32Array {
  const n = Math.round(durationSec * SAMPLE_RATE);
  const out = new Float32Array(n);
  const rand = makePrng(42);
  let lp = 0;
  for (let i = 0; i < n; i++) {
    lp = 0.85 * lp + 0.15 * (rand() * 2 - 1);
    out[i] = lp;
  }
  const scale = rmsTarget / Math.max(1e-6, computeRms(out));
  for (let i = 0; i < n; i++) out[i] *= scale;
  return out;
}

export function makeOrganChord(
  durationSec: number,
  rmsTarget: number,
): Float32Array {
  return makeRmsScaledOrgan(Math.round(durationSec * SAMPLE_RATE), rmsTarget);
}

function makeThumpApplauseBurst(durationSec: number): Float32Array {
  const n = Math.round(durationSec * SAMPLE_RATE);
  const out = new Float32Array(n);
  const rand = makePrng(991);
  // Two low-frequency podium thumps + short diffuse clap-like bursts.
  for (const offsetSec of [0.35, 1.35]) {
    const start = Math.round(offsetSec * SAMPLE_RATE);
    for (let i = 0; i < Math.round(0.28 * SAMPLE_RATE) && start + i < n; i++) {
      const t = i / SAMPLE_RATE;
      out[start + i] +=
        0.35 * Math.exp(-t * 14) * Math.sin(2 * Math.PI * (72 - 22 * t) * t);
    }
  }
  for (let c = 0; c < 42; c++) {
    const start = Math.round((0.55 + rand() * 1.4) * SAMPLE_RATE);
    const len = Math.round((0.015 + rand() * 0.025) * SAMPLE_RATE);
    for (let i = 0; i < len && start + i < n; i++) {
      const env = Math.exp(-i / (0.006 * SAMPLE_RATE));
      out[start + i] += (rand() * 2 - 1) * 0.08 * env;
    }
  }
  for (let i = 0; i < n; i++) {
    out[i] = Math.max(-0.98, Math.min(0.98, out[i]));
  }
  return out;
}

interface HfDatasetRow {
  row: {
    text?: string;
    original_script?: string;
    expanded_script?: string;
    speaker_id?: number | string;
    audio?: Array<{ src?: string; type?: string }>;
  };
}

async function fetchHfRows(
  dataset: string,
  config: string,
  split: string,
  offset: number,
  length: number,
): Promise<HfDatasetRow[]> {
  const url = `https://datasets-server.huggingface.co/rows?dataset=${encodeURIComponent(dataset)}&config=${encodeURIComponent(config)}&split=${encodeURIComponent(split)}&offset=${offset}&length=${length}`;
  const res = await fetch(url, { signal: AbortSignal.timeout(30_000) });
  if (!res.ok) {
    throw new Error(`HF datasets-server HTTP ${res.status} for ${dataset}`);
  }
  const json = await res.json<{ rows?: HfDatasetRow[] }>();
  return json.rows ?? [];
}

async function runPool<T>(
  items: readonly T[],
  concurrency: number,
  fn: (item: T, idx: number) => Promise<void>,
): Promise<void> {
  let next = 0;
  const workers = Array.from(
    { length: Math.min(concurrency, items.length) },
    async () => {
      while (next < items.length) {
        const idx = next++;
        await fn(items[idx], idx);
      }
    },
  );
  await Promise.all(workers);
}

export async function loadCustomDir(dir: string): Promise<AudioSample[]> {
  if (!existsSync(dir)) {
    throw new Error(`Custom dir does not exist: ${dir}`);
  }
  const manifestPath = join(dir, "manifest.json");
  if (existsSync(manifestPath)) {
    const raw = (await Bun.file(manifestPath).json()) as Array<{
      id?: string;
      wav: string;
      text: string;
      lang: Lang;
      tag?: string;
      expectedTerms?: string[];
    }>;
    return Promise.all(
      raw.map(async (item, idx) => {
        const wavPath = item.wav.startsWith("/")
          ? item.wav
          : join(dir, item.wav);
        return {
          id: item.id ?? `custom-${String(idx + 1).padStart(2, "0")}`,
          suite: "custom" as const,
          tag: item.tag ?? "custom",
          lang: item.lang,
          reference: item.text,
          wavPath,
          durationSec: await getWavDurationSec(wavPath),
          expectedTerms: item.expectedTerms,
          withPrompt: true,
          fast: true,
        };
      }),
    );
  }
  const entries = (await readdir(dir)).filter((f) =>
    f.toLowerCase().endsWith(".wav"),
  );
  entries.sort();
  const samples: AudioSample[] = [];
  for (const file of entries) {
    const stem = basename(file, extname(file));
    const txtPath = join(dir, `${stem}.txt`);
    if (!existsSync(txtPath)) continue;
    const reference = (await Bun.file(txtPath).text()).trim();
    const lang: Lang = /[가-힣]/.test(reference) ? "ko" : "en";
    const wavPath = join(dir, file);
    samples.push({
      id: `custom-${stem}`,
      suite: "custom",
      tag: "custom-wav",
      lang,
      reference,
      wavPath,
      durationSec: await getWavDurationSec(wavPath),
      withPrompt: true,
      fast: true,
    });
  }
  return samples;
}

export async function prepareDataset(
  cacheDir: string,
  rebuild: boolean,
): Promise<AudioSample[]> {
  const manifestPath = join(cacheDir, "manifest.json");
  if (!rebuild && existsSync(manifestPath)) {
    const cached = (await Bun.file(manifestPath).json()) as {
      version?: number;
      samples?: AudioSample[];
    };
    if (
      cached.version === MANIFEST_VERSION &&
      Array.isArray(cached.samples) &&
      cached.samples.length > 0 &&
      cached.samples.every((s) => existsSync(s.wavPath))
    ) {
      return cached.samples;
    }
  }

  for (const sub of ["sermon", "noisy", "real", "edge", "long"]) {
    await mkdir(join(cacheDir, sub), { recursive: true });
  }

  console.log(`Preparing deterministic v2 STT benchmark audio in ${cacheDir}…`);
  const samples: AudioSample[] = [];

  console.log(
    `  [1/5] Synthesizing ${SERMON_LINES.length} sermon domain clips (edge-tts)…`,
  );
  const sermonSamples = new Array<AudioSample>(SERMON_LINES.length);
  await runPool(SERMON_LINES, 3, async (line, idx) => {
    const wavPath = join(cacheDir, "sermon", `${line.id}.wav`);
    if (rebuild || !existsSync(wavPath)) {
      await synthesizeSpeechWav(
        line.text,
        line.voice,
        line.lang,
        wavPath,
        line.rate,
      );
    }
    sermonSamples[idx] = {
      id: line.id,
      suite: "sermon",
      tag: line.tag,
      lang: line.lang,
      reference: line.text,
      wavPath,
      durationSec: await getWavDurationSec(wavPath),
      expectedTerms: line.expectedTerms,
      termCategory: line.termCategory,
      withPrompt: true,
      fast: line.fast === true,
    };
  });
  samples.push(...sermonSamples);

  console.log(
    `  [2/5] Generating ${NOISY_SPECS.length} tiered sanctuary acoustic clips…`,
  );
  for (let i = 0; i < NOISY_SPECS.length; i++) {
    const spec = NOISY_SPECS[i];
    const base = sermonSamples.find((s) => s.id === spec.srcId);
    if (!base) continue;
    const wavPath = join(cacheDir, "noisy", `${spec.srcId}-${spec.tier}.wav`);
    if (rebuild || !existsSync(wavPath)) {
      const clean = await readWavSamples(base.wavPath);
      const degraded = applyTieredSanctuaryAcoustics(
        clean,
        spec.tier,
        2000 + i * 131,
      );
      await Bun.write(wavPath, encodeWavMono(degraded, SAMPLE_RATE));
    }
    samples.push({
      id: `noisy-${spec.tier}-${spec.srcId}`,
      suite: "noisy",
      tag: `${spec.tier}-${base.tag}`,
      lang: base.lang,
      reference: base.reference,
      wavPath,
      durationSec: await getWavDurationSec(wavPath),
      expectedTerms: base.expectedTerms,
      termCategory: base.termCategory,
      acousticTier: spec.tier,
      withPrompt: true,
      fast: spec.fast === true,
    });
  }

  // Stride across splits for speaker diversity; use KSS + People's Speech instead of noisy auto-transcribed Minds14.
  console.log(
    "  [3/5] Downloading real human clips (Zeroth-KO + KSS + LibriSpeech + People's Speech)…",
  );
  const [
    zerothA,
    zerothB,
    zerothC,
    kssA,
    kssB,
    lsCleanA,
    lsCleanB,
    lsCleanC,
    lsOtherA,
    lsOtherB,
    lsOtherC,
    psA,
  ] = await Promise.all([
    fetchHfRows("Bingsu/zeroth-korean", "default", "test", 0, 60),
    fetchHfRows("Bingsu/zeroth-korean", "default", "test", 180, 60),
    fetchHfRows("Bingsu/zeroth-korean", "default", "test", 350, 60),
    fetchHfRows("Bingsu/KSS_Dataset", "default", "train", 0, 35),
    fetchHfRows("Bingsu/KSS_Dataset", "default", "train", 600, 35),
    fetchHfRows("openslr/librispeech_asr", "clean", "test", 0, 60),
    fetchHfRows("openslr/librispeech_asr", "clean", "test", 750, 60),
    fetchHfRows("openslr/librispeech_asr", "clean", "test", 1600, 60),
    fetchHfRows("openslr/librispeech_asr", "other", "test", 0, 60),
    fetchHfRows("openslr/librispeech_asr", "other", "test", 900, 60),
    fetchHfRows("openslr/librispeech_asr", "other", "test", 1900, 60),
    fetchHfRows("MLCommons/peoples_speech", "clean", "test", 0, 60),
  ]);

  const realJobs: Array<{
    id: string;
    tag: string;
    lang: Lang;
    text: string;
    audioUrl: string;
    fast: boolean;
  }> = [];

  const pushZeroth = (rows: HfDatasetRow[], targetTotal: number) => {
    let added = 0;
    for (const r of rows) {
      if (realJobs.filter((j) => j.tag === "zeroth-ko").length >= targetTotal) {
        break;
      }
      const text = r.row.text?.trim() ?? "";
      const audioUrl = r.row.audio?.[0]?.src ?? "";
      if (!text || !audioUrl) continue;
      if (text.length < 18 || text.length > 105) continue;
      if (ZEROTH_NUMBER_PATTERN.test(text)) continue;
      const n = realJobs.filter((j) => j.tag === "zeroth-ko").length + 1;
      realJobs.push({
        id: `real-ko-z${String(n).padStart(2, "0")}`,
        tag: "zeroth-ko",
        lang: "ko",
        text,
        audioUrl,
        fast: added < 4,
      });
      added += 1;
    }
  };
  pushZeroth(zerothA, 15);
  pushZeroth(zerothB, 30);
  pushZeroth(zerothC, 45);

  const pushKss = (rows: HfDatasetRow[], targetTotal: number) => {
    for (const r of rows) {
      if (realJobs.filter((j) => j.tag === "kss-ko").length >= targetTotal) {
        break;
      }
      const text = (
        r.row.expanded_script ??
        r.row.original_script ??
        ""
      ).trim();
      const audioUrl = r.row.audio?.[0]?.src ?? "";
      if (!text || !audioUrl || text.length < 14 || text.length > 80) continue;
      if (/[0-9]/.test(text) || ZEROTH_NUMBER_PATTERN.test(text)) continue;
      const n = realJobs.filter((j) => j.tag === "kss-ko").length + 1;
      realJobs.push({
        id: `real-ko-k${String(n).padStart(2, "0")}`,
        tag: "kss-ko",
        lang: "ko",
        text,
        audioUrl,
        fast: n <= 4,
      });
    }
  };
  pushKss(kssA, 10);
  pushKss(kssB, 20);

  const pushLibri = (
    rows: HfDatasetRow[],
    tag: "librispeech-clean" | "librispeech-other",
    prefix: string,
    targetTotal: number,
  ) => {
    const seenSpeakers = new Map<string, number>();
    for (const r of rows) {
      if (realJobs.filter((j) => j.tag === tag).length >= targetTotal) break;
      const text = r.row.text?.trim() ?? "";
      const audioUrl = r.row.audio?.[0]?.src ?? "";
      const words = text.split(/\s+/).filter(Boolean).length;
      if (!text || !audioUrl || words < 7 || words > 26) continue;
      const spk = String(r.row.speaker_id ?? "");
      if (spk && (seenSpeakers.get(spk) ?? 0) >= 3) continue;
      if (spk) seenSpeakers.set(spk, (seenSpeakers.get(spk) ?? 0) + 1);
      const n = realJobs.filter((j) => j.tag === tag).length + 1;
      realJobs.push({
        id: `${prefix}${String(n).padStart(2, "0")}`,
        tag,
        lang: "en",
        text,
        audioUrl,
        fast: n <= 5,
      });
    }
  };
  pushLibri(lsCleanA, "librispeech-clean", "real-en-c", 7);
  pushLibri(lsCleanB, "librispeech-clean", "real-en-c", 14);
  pushLibri(lsCleanC, "librispeech-clean", "real-en-c", 20);
  pushLibri(lsOtherA, "librispeech-other", "real-en-o", 7);
  pushLibri(lsOtherB, "librispeech-other", "real-en-o", 14);
  pushLibri(lsOtherC, "librispeech-other", "real-en-o", 20);

  for (const r of psA) {
    if (realJobs.filter((j) => j.tag === "peoples-speech").length >= 10) {
      break;
    }
    const text = r.row.text?.trim() ?? "";
    const audioUrl = r.row.audio?.[0]?.src ?? "";
    const words = text.split(/\s+/).filter(Boolean).length;
    if (!text || !audioUrl || words < 8 || words > 28) continue;
    if (/[0-9]/.test(text) || EN_NUMBER_WORD_PATTERN.test(text)) continue;
    const n = realJobs.filter((j) => j.tag === "peoples-speech").length + 1;
    realJobs.push({
      id: `real-en-p${String(n).padStart(2, "0")}`,
      tag: "peoples-speech",
      lang: "en",
      text,
      audioUrl,
      fast: n <= 3,
    });
  }

  const realSamples = new Array<AudioSample>(realJobs.length);
  await runPool(realJobs, 6, async (job, idx) => {
    const wavPath = join(cacheDir, "real", `${job.id}.wav`);
    if (rebuild || !existsSync(wavPath)) {
      const tmpExt = job.audioUrl.includes(".wav") ? "wav" : "flac";
      const tmpPath = `${wavPath}.tmp.${tmpExt}`;
      try {
        const res = await fetch(job.audioUrl, {
          signal: AbortSignal.timeout(30_000),
        });
        if (!res.ok) throw new Error(`HTTP ${res.status} for ${job.id}`);
        await Bun.write(tmpPath, res);
        await convertToWav16k(tmpPath, wavPath);
      } finally {
        await rm(tmpPath, { force: true });
      }
    }
    realSamples[idx] = {
      id: job.id,
      suite: "real",
      tag: job.tag,
      lang: job.lang,
      reference: job.text,
      wavPath,
      durationSec: await getWavDurationSec(wavPath),
      withPrompt: false,
      fast: job.fast,
    };
  });
  samples.push(...realSamples);

  console.log("  [4/5] Creating 16 hallucination & short-utterance clips…");
  const syntheticEdges: Array<{
    id: string;
    tag: string;
    lang: Lang;
    pcm: Float32Array;
    fast?: boolean;
  }> = [
    {
      id: "edge-silence-ko",
      tag: "silence-2.5s-ko",
      lang: "ko",
      pcm: new Float32Array(Math.round(2.5 * SAMPLE_RATE)),
      fast: true,
    },
    {
      id: "edge-noise-ko",
      tag: "room-noise-2.5s-ko",
      lang: "ko",
      pcm: makeRoomNoise(2.5, 0.008),
      fast: true,
    },
    {
      id: "edge-organ-ko",
      tag: "organ-hum-2.5s-ko",
      lang: "ko",
      pcm: makeOrganChord(2.5, 0.025),
      fast: true,
    },
    {
      id: "edge-thump-ko",
      tag: "thump-applause-2.5s-ko",
      lang: "ko",
      pcm: makeThumpApplauseBurst(2.5),
    },
    {
      id: "edge-silence-en",
      tag: "silence-2.5s-en",
      lang: "en",
      pcm: new Float32Array(Math.round(2.5 * SAMPLE_RATE)),
    },
    {
      id: "edge-noise-en",
      tag: "room-noise-2.5s-en",
      lang: "en",
      pcm: makeRoomNoise(2.5, 0.008),
    },
    {
      id: "edge-organ-en",
      tag: "organ-hum-2.5s-en",
      lang: "en",
      pcm: makeOrganChord(2.5, 0.025),
      fast: true,
    },
    {
      id: "edge-thump-en",
      tag: "thump-applause-2.5s-en",
      lang: "en",
      pcm: makeThumpApplauseBurst(2.5),
    },
  ];
  for (const edge of syntheticEdges) {
    const wavPath = join(cacheDir, "edge", `${edge.id}.wav`);
    if (rebuild || !existsSync(wavPath)) {
      await Bun.write(wavPath, encodeWavMono(edge.pcm, SAMPLE_RATE));
    }
    samples.push({
      id: edge.id,
      suite: "edge",
      tag: edge.tag,
      lang: edge.lang,
      reference: "",
      wavPath,
      durationSec: 2.5,
      expectEmpty: true,
      withPrompt: true,
      fast: edge.fast === true,
    });
  }
  for (const s of EDGE_SHORT_SPEECH) {
    const wavPath = join(cacheDir, "edge", `${s.id}.wav`);
    if (rebuild || !existsSync(wavPath)) {
      await synthesizeSpeechWav(s.text, s.voice, s.lang, wavPath);
    }
    samples.push({
      id: s.id,
      suite: "edge",
      tag: s.tag,
      lang: s.lang,
      reference: s.text,
      wavPath,
      durationSec: await getWavDurationSec(wavPath),
      expectedTerms: s.expectedTerms,
      expectEmpty: false,
      withPrompt: true,
      fast: "fast" in s && s.fast === true,
    });
  }

  console.log(`  [5/5] Synthesizing ${LONG_LINES.length} long-form clips…`);
  const longSamples = new Array<AudioSample>(LONG_LINES.length);
  await runPool(LONG_LINES, 3, async (line, idx) => {
    const wavPath = join(cacheDir, "long", `${line.id}.wav`);
    if (rebuild || !existsSync(wavPath)) {
      await synthesizeSpeechWav(line.text, line.voice, line.lang, wavPath);
    }
    longSamples[idx] = {
      id: line.id,
      suite: "long",
      tag: line.tag,
      lang: line.lang,
      reference: line.text,
      wavPath,
      durationSec: await getWavDurationSec(wavPath),
      expectedTerms: line.expectedTerms,
      withPrompt: true,
      fast: line.fast === true,
    };
  });
  samples.push(...longSamples);

  await Bun.write(
    manifestPath,
    `${JSON.stringify({ version: MANIFEST_VERSION, samples }, null, 2)}\n`,
  );
  console.log(`Prepared ${samples.length} audio clips in ${cacheDir}.`);
  return samples;
}

function normalizeKoChars(text: string): string[] {
  return Array.from(
    text
      .toLowerCase()
      .replace(/[^\p{L}\p{N}]/gu, "")
      .trim(),
  );
}

function normalizeEnWords(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/['’]/g, "'")
    .replace(/(\d):(\d)/g, "$1 $2")
    .replace(/(\d)\s+verse\s+(\d)/g, "$1 $2")
    .replace(/[^\p{L}\p{N}'\s]/gu, " ")
    .split(/\s+/)
    .map((w) => w.replace(/^'+|'+$/g, ""))
    .filter(Boolean);
}

function levenshteinWithSdi<T>(
  ref: readonly T[],
  hyp: readonly T[],
): { edits: number; subs: number; dels: number; ins: number } {
  const m = ref.length;
  const n = hyp.length;
  if (m === 0) return { edits: n, subs: 0, dels: 0, ins: n };
  if (n === 0) return { edits: m, subs: 0, dels: m, ins: 0 };
  const stride = n + 1;
  const dp = new Int32Array((m + 1) * stride);
  for (let i = 0; i <= m; i++) dp[i * stride] = i;
  for (let j = 0; j <= n; j++) dp[j] = j;
  for (let i = 1; i <= m; i++) {
    const ri = ref[i - 1];
    for (let j = 1; j <= n; j++) {
      const cost = ri === hyp[j - 1] ? 0 : 1;
      const sub = dp[(i - 1) * stride + (j - 1)] + cost;
      const del = dp[(i - 1) * stride + j] + 1;
      const ins = dp[i * stride + (j - 1)] + 1;
      dp[i * stride + j] = Math.min(sub, del, ins);
    }
  }
  let i = m;
  let j = n;
  let subs = 0;
  let dels = 0;
  let ins = 0;
  while (i > 0 || j > 0) {
    const cur = dp[i * stride + j];
    if (
      i > 0 &&
      j > 0 &&
      cur ===
        dp[(i - 1) * stride + (j - 1)] + (ref[i - 1] === hyp[j - 1] ? 0 : 1)
    ) {
      if (ref[i - 1] !== hyp[j - 1]) subs += 1;
      i -= 1;
      j -= 1;
    } else if (i > 0 && cur === dp[(i - 1) * stride + j] + 1) {
      dels += 1;
      i -= 1;
    } else {
      ins += 1;
      j -= 1;
    }
  }
  return { edits: dp[m * stride + n], subs, dels, ins };
}

export function scoreErrorRate(
  reference: string,
  hypothesis: string,
  lang: Lang,
): {
  edits: number;
  subs: number;
  dels: number;
  ins: number;
  refUnits: number;
  rate: number;
} {
  const refUnits =
    lang === "ko" ? normalizeKoChars(reference) : normalizeEnWords(reference);
  const hypUnits =
    lang === "ko" ? normalizeKoChars(hypothesis) : normalizeEnWords(hypothesis);
  const { edits, subs, dels, ins } = levenshteinWithSdi(refUnits, hypUnits);
  return {
    edits,
    subs,
    dels,
    ins,
    refUnits: refUnits.length,
    rate: refUnits.length > 0 ? edits / refUnits.length : 0,
  };
}

function hasSentenceEndingPunct(text: string): boolean {
  return /[.?!。]["'”’)\]]*$/.test(text.trim());
}

function matchExpectedTerm(
  hypothesis: string,
  termSpec: string,
  lang: Lang,
): boolean {
  const lower = hypothesis.toLowerCase();
  const compact = lower.replace(/[\s,.!?;:'"“”‘’]/g, "");
  const alts = termSpec.split("|").map((x) => x.trim().toLowerCase());
  return alts.some((alt) =>
    lang === "ko"
      ? lower.includes(alt) || compact.includes(alt.replace(/\s+/g, ""))
      : lower.includes(alt),
  );
}

export function scoreEvalSample(
  sample: AudioSample,
  rawText: string,
  latencyMs: number,
  postCorrect: boolean,
): EvalResultItem {
  const cleanedText = maybePostCorrect(
    cleanTranscriptText(rawText, sample.lang),
    sample.lang,
    postCorrect,
  );
  const termsMatched: string[] = [];
  const termsMissed: string[] = [];
  for (const spec of sample.expectedTerms ?? []) {
    if (matchExpectedTerm(cleanedText, spec, sample.lang)) {
      termsMatched.push(spec);
    } else {
      termsMissed.push(spec);
    }
  }
  const expectEmpty = sample.expectEmpty === true;
  const scored = expectEmpty
    ? null
    : scoreErrorRate(sample.reference, cleanedText, sample.lang);
  return {
    id: sample.id,
    suite: sample.suite,
    tag: sample.tag,
    lang: sample.lang,
    durationSec: sample.durationSec,
    reference: sample.reference,
    rawText,
    cleanedText,
    latencyMs,
    rtfx: sample.durationSec / Math.max(0.001, latencyMs / 1000),
    errorRate: scored ? scored.rate : null,
    edits: scored ? scored.edits : 0,
    subs: scored ? scored.subs : 0,
    dels: scored ? scored.dels : 0,
    ins: scored ? scored.ins : 0,
    refUnits: scored ? scored.refUnits : 0,
    hasPunct: hasSentenceEndingPunct(cleanedText),
    refHasPunct: hasSentenceEndingPunct(sample.reference),
    termsMatched,
    termsMissed,
    termCategory: sample.termCategory,
    acousticTier: sample.acousticTier,
    expectEmpty,
    rawClean: expectEmpty ? rawText === "" : cleanedText !== "",
    appClean: expectEmpty ? cleanedText === "" : cleanedText !== "",
  };
}

export function buildPromptForMode(
  mode: PromptMode,
  lang: Lang,
  recentSource: string,
): string {
  switch (mode) {
    case "none":
      return "";
    case "app":
      return buildSermonSttPrompt(
        lang,
        SERMON_GLOSSARY,
        recentSource,
        SERMON_TOPIC,
      );
    case "tail":
      return recentSource.trim().slice(-120);
    case "glossary-only":
      return buildSermonSttPrompt(lang, SERMON_GLOSSARY, "", SERMON_TOPIC);
    case "compact-tail-first": {
      const tail = recentSource.trim().slice(-80);
      const terms =
        lang === "ko"
          ? "에베소서 2장, 은혜교회, 김목사님, 하박국, 스바냐, 보혈, 회개, 여호와, 독생자, 권사님, 집사님, 중보기도"
          : "Ephesians 2, Grace Church, Pastor Kim, Habakkuk, Zephaniah, Romans 8:28, Holy Spirit, Jesus Christ";
      return tail ? `${tail} ${terms}` : terms;
    }
    case "prose": {
      const prose =
        lang === "ko"
          ? "은혜교회 김목사님과 새생명침례교회 정현우 담임목사님의 주일 예배 설교입니다. 본문은 에베소서 2장, 하박국 2장, 스바냐 3장 말씀입니다."
          : "Sunday sermon at Grace Church by Pastor Kim and Senior Pastor Hyunwoo Jung on Ephesians 2, Habakkuk 2:4, Zephaniah 3:17, and Romans 8:28.";
      const tail = recentSource.trim().slice(-80);
      return tail ? `${prose} ${tail}` : prose;
    }
  }
}

export function maybePostCorrect(
  text: string,
  lang: Lang,
  enabled: boolean,
): string {
  return enabled
    ? applyConservativeSttCorrections(text, lang, SERMON_GLOSSARY, SERMON_TOPIC)
    : text;
}

function errorBreakdown(items: readonly EvalResultItem[]): ErrorBreakdown {
  let edits = 0;
  let subs = 0;
  let dels = 0;
  let ins = 0;
  let units = 0;
  for (const item of items) {
    if (item.errorRate === null || item.refUnits <= 0) continue;
    edits += item.edits;
    subs += item.subs;
    dels += item.dels;
    ins += item.ins;
    units += item.refUnits;
  }
  return {
    rate: units > 0 ? edits / units : null,
    edits,
    subs,
    dels,
    ins,
    units,
  };
}

export function fmtPct(v: number | null | undefined): string {
  return v === null || v === undefined ? "—" : `${(v * 100).toFixed(2)}%`;
}

export function buildSummary(params: {
  preset: string;
  model: string;
  runtime: EvalSummary["runtime"];
  profile: Profile;
  promptMode: PromptMode;
  suite: SuiteFilter;
  hpf: boolean;
  normalize: boolean;
  postCorrect: boolean;
  extraForm: Record<string, string>;
  url: string;
  runs: number;
  loadMs?: number;
  warmupMs?: number;
  contentionMeanMs?: number;
  contentionDeltaMs?: number;
  items: EvalResultItem[];
}): EvalSummary {
  const results = params.items;
  const latencies = results.map((r) => r.latencyMs);
  const totalAudioSec = results.reduce((sum, r) => sum + r.durationSec, 0);
  const totalLatencySec = latencies.reduce((sum, ms) => sum + ms, 0) / 1000;

  const sermonItems = results.filter((r) => r.suite === "sermon");
  const noisyItems = results.filter((r) => r.suite === "noisy");
  const realItems = results.filter((r) => r.suite === "real");
  const longItems = results.filter((r) => r.suite === "long");
  const customItems = results.filter((r) => r.suite === "custom");
  const edgeSilence = results.filter(
    (r) => r.suite === "edge" && r.expectEmpty,
  );
  const edgeShort = results.filter((r) => r.suite === "edge" && !r.expectEmpty);

  const termTotals = (
    items: readonly EvalResultItem[],
    cat?: AudioSample["termCategory"],
  ) => {
    const filtered = cat ? items.filter((r) => r.termCategory === cat) : items;
    const hits = filtered.reduce((s, r) => s + r.termsMatched.length, 0);
    const total = filtered.reduce(
      (s, r) => s + r.termsMatched.length + r.termsMissed.length,
      0,
    );
    return { hits, total };
  };

  const sermonTerms = termTotals(sermonItems);
  const rareTerms = termTotals(sermonItems, "rare");
  const customTerms = termTotals(sermonItems, "custom");
  const codeSwitchTerms = termTotals(sermonItems, "code-switch");
  const noisyTerms = termTotals(noisyItems);

  const punctRefItems = sermonItems.filter((r) => r.refHasPunct);
  const punctuationRate =
    punctRefItems.length > 0
      ? punctRefItems.filter((r) => r.hasPunct).length / punctRefItems.length
      : null;

  const sermonKoBreakdown = errorBreakdown(
    sermonItems.filter((r) => r.lang === "ko"),
  );
  const sermonEnBreakdown = errorBreakdown(
    sermonItems.filter((r) => r.lang === "en"),
  );

  const latencyStats = summarizeStats(latencies);
  return {
    version: MANIFEST_VERSION,
    preset: params.preset,
    model: params.model,
    runtime: params.runtime,
    profile: params.profile,
    promptMode: params.promptMode,
    suite: params.suite,
    hpf: params.hpf,
    normalize: params.normalize,
    postCorrect: params.postCorrect,
    extraForm: params.extraForm,
    url: params.url,
    timestamp: new Date().toISOString(),
    runs: params.runs,
    totalItems: results.length,
    totalAudioSec,
    meanMs: latencyStats.mean,
    p50Ms: latencyStats.p50,
    p95Ms: latencyStats.p95,
    maxMs: latencyStats.max,
    avgRtfx: totalAudioSec / Math.max(0.001, totalLatencySec),
    ...(params.loadMs !== undefined ? { loadMs: params.loadMs } : {}),
    ...(params.warmupMs !== undefined ? { warmupMs: params.warmupMs } : {}),
    ...(params.contentionMeanMs !== undefined
      ? { contentionMeanMs: params.contentionMeanMs }
      : {}),
    ...(params.contentionDeltaMs !== undefined
      ? { contentionDeltaMs: params.contentionDeltaMs }
      : {}),
    sermonKoCer: sermonKoBreakdown.rate,
    sermonEnWer: sermonEnBreakdown.rate,
    sermonKoBreakdown,
    sermonEnBreakdown,
    sermonTermHits: sermonTerms.hits,
    sermonTermTotal: sermonTerms.total,
    rareTermHits: rareTerms.hits,
    rareTermTotal: rareTerms.total,
    customTermHits: customTerms.hits,
    customTermTotal: customTerms.total,
    codeSwitchTermHits: codeSwitchTerms.hits,
    codeSwitchTermTotal: codeSwitchTerms.total,
    punctuationRate,
    noisyModerateKoCer: errorBreakdown(
      noisyItems.filter(
        (r) => r.lang === "ko" && r.acousticTier === "moderate",
      ),
    ).rate,
    noisyHarshKoCer: errorBreakdown(
      noisyItems.filter((r) => r.lang === "ko" && r.acousticTier === "harsh"),
    ).rate,
    noisyOrganKoCer: errorBreakdown(
      noisyItems.filter((r) => r.lang === "ko" && r.acousticTier === "organ"),
    ).rate,
    noisyKoCer: errorBreakdown(noisyItems.filter((r) => r.lang === "ko")).rate,
    noisyEnWer: errorBreakdown(noisyItems.filter((r) => r.lang === "en")).rate,
    noisyTermHits: noisyTerms.hits,
    noisyTermTotal: noisyTerms.total,
    realKoZerothCer: errorBreakdown(
      realItems.filter((r) => r.tag === "zeroth-ko"),
    ).rate,
    realKoKssCer: errorBreakdown(realItems.filter((r) => r.tag === "kss-ko"))
      .rate,
    realKoCer: errorBreakdown(realItems.filter((r) => r.lang === "ko")).rate,
    realEnCleanWer: errorBreakdown(
      realItems.filter((r) => r.tag === "librispeech-clean"),
    ).rate,
    realEnOtherWer: errorBreakdown(
      realItems.filter((r) => r.tag === "librispeech-other"),
    ).rate,
    realEnPeoplesWer: errorBreakdown(
      realItems.filter((r) => r.tag === "peoples-speech"),
    ).rate,
    realEnWer: errorBreakdown(realItems.filter((r) => r.lang === "en")).rate,
    longKoCer: errorBreakdown(longItems.filter((r) => r.lang === "ko")).rate,
    longEnWer: errorBreakdown(longItems.filter((r) => r.lang === "en")).rate,
    edgeSilenceRawClean: edgeSilence.filter((r) => r.rawClean).length,
    edgeSilenceAppClean: edgeSilence.filter((r) => r.appClean).length,
    edgeSilenceTotal: edgeSilence.length,
    edgeShortKeep: edgeShort.filter(
      (r) => r.appClean && r.termsMissed.length === 0,
    ).length,
    edgeShortTotal: edgeShort.length,
    customCer: errorBreakdown(customItems).rate,
    items: results,
  };
}

function fmtSdi(b: ErrorBreakdown): string {
  return b.units > 0 ? `S=${b.subs}/D=${b.dels}/I=${b.ins}` : "—";
}

export function printSummary(s: EvalSummary, showAll: boolean): void {
  const flags = [
    `profile=${s.profile}`,
    `prompt=${s.promptMode}`,
    `suite=${s.suite}`,
    ...(s.hpf ? ["hpf"] : []),
    ...(s.normalize ? ["norm"] : []),
    ...(s.postCorrect ? ["post"] : []),
    ...(s.runs > 1 ? [`runs=${s.runs}`] : []),
    ...(Object.keys(s.extraForm).length > 0
      ? [`extra=${JSON.stringify(s.extraForm)}`]
      : []),
  ].join(" ");
  console.log(`\n=== ${s.preset} (${s.model}) [${flags}] ===`);
  console.log(
    `Latency: mean=${s.meanMs.toFixed(0)}ms  p50=${s.p50Ms.toFixed(0)}ms  p95=${s.p95Ms.toFixed(0)}ms  max=${s.maxMs.toFixed(0)}ms  RTFx=${s.avgRtfx.toFixed(1)}×` +
      (s.loadMs !== undefined
        ? `  load=${(s.loadMs / 1000).toFixed(1)}s`
        : "") +
      (s.contentionDeltaMs !== undefined
        ? `  llmContention=${s.contentionMeanMs?.toFixed(0)}ms (${s.contentionDeltaMs >= 0 ? "+" : ""}${s.contentionDeltaMs.toFixed(0)}ms)`
        : ""),
  );
  console.log(
    `Sermon:  KO CER=${fmtPct(s.sermonKoCer)} (${fmtSdi(s.sermonKoBreakdown)})  EN WER=${fmtPct(s.sermonEnWer)} (${fmtSdi(s.sermonEnBreakdown)})  Punct=${fmtPct(s.punctuationRate)}`,
  );
  console.log(
    `Terms:   All=${s.sermonTermHits}/${s.sermonTermTotal}  Rare=${s.rareTermHits}/${s.rareTermTotal}  Custom=${s.customTermHits}/${s.customTermTotal}  CodeSw=${s.codeSwitchTermHits}/${s.codeSwitchTermTotal}`,
  );
  if (s.noisyKoCer !== null || s.noisyEnWer !== null) {
    console.log(
      `Noisy:   KO Mod=${fmtPct(s.noisyModerateKoCer)}  Harsh=${fmtPct(s.noisyHarshKoCer)}  Organ=${fmtPct(s.noisyOrganKoCer)}  EN=${fmtPct(s.noisyEnWer)}  Terms=${s.noisyTermHits}/${s.noisyTermTotal}`,
    );
  }
  if (s.realKoCer !== null || s.realEnWer !== null) {
    console.log(
      `Real:    KO=${fmtPct(s.realKoCer)} (Zeroth=${fmtPct(s.realKoZerothCer)} KSS=${fmtPct(s.realKoKssCer)})  EN=${fmtPct(s.realEnWer)} (Clean=${fmtPct(s.realEnCleanWer)} Other=${fmtPct(s.realEnOtherWer)} PS=${fmtPct(s.realEnPeoplesWer)})`,
    );
  }
  if (s.longKoCer !== null || s.longEnWer !== null) {
    console.log(
      `Long:    KO CER=${fmtPct(s.longKoCer)}  EN WER=${fmtPct(s.longEnWer)}`,
    );
  }
  if (s.edgeSilenceTotal > 0 || s.edgeShortTotal > 0) {
    console.log(
      `Edge:    Silence clean raw=${s.edgeSilenceRawClean}/${s.edgeSilenceTotal} app=${s.edgeSilenceAppClean}/${s.edgeSilenceTotal}  |  Short keep=${s.edgeShortKeep}/${s.edgeShortTotal}`,
    );
  }
  if (s.customCer !== null) {
    console.log(`Custom:  Err=${fmtPct(s.customCer)}`);
  }

  for (const item of s.items) {
    const itemFlags = [
      ...(item.termsMissed.length > 0
        ? [`miss:${item.termsMissed.join(",")}`]
        : []),
      ...(item.expectEmpty && !item.rawClean ? ["RAW-HALLUC"] : []),
      ...(item.expectEmpty && !item.appClean ? ["APP-HALLUC"] : []),
      ...(!item.expectEmpty && item.errorRate !== null && item.errorRate >= 0.1
        ? [`err:${(item.errorRate * 100).toFixed(1)}%`]
        : []),
    ];
    if (showAll || itemFlags.length > 0) {
      const flagStr = itemFlags.length > 0 ? ` [${itemFlags.join(" ")}]` : "";
      const metric =
        item.errorRate !== null
          ? `${(item.errorRate * 100).toFixed(1)}%`
          : item.rawClean
            ? "empty"
            : "non-empty";
      console.log(
        `  ${item.id} (${item.latencyMs.toFixed(0)}ms, ${item.durationSec.toFixed(1)}s, ${metric})${flagStr}\n    REF: ${item.reference || "<silence>"}\n    HYP: ${item.cleanedText || (item.rawText ? `<filtered: ${item.rawText}>` : "<empty>")}`,
      );
    }
  }
}

export async function runCompare(paths: string[]): Promise<void> {
  const summaries: EvalSummary[] = [];
  for (const p of paths) {
    summaries.push((await Bun.file(p).json()) as EvalSummary);
  }
  console.log(
    "| Run | Prompt | Mean (p95) | RTFx | Serm KO | Serm EN | Terms (Rare/Cust/CS) | Noisy Mod/Harsh/Org/EN | Real KO (Z/K) | Real EN (C/O/P) | Long KO/EN | Punct | Silence (R→A) | Short |",
  );
  console.log(
    "| --- | --- | ---: | ---: | ---: | ---: | :---: | :---: | :---: | :---: | :---: | ---: | :---: | :---: |",
  );
  for (const s of summaries) {
    const terms = `${s.sermonTermHits}/${s.sermonTermTotal} (${s.rareTermHits}/${s.rareTermTotal}·${s.customTermHits}/${s.customTermTotal}·${s.codeSwitchTermHits}/${s.codeSwitchTermTotal})`;
    const noisy = `${fmtPct(s.noisyModerateKoCer)}/${fmtPct(s.noisyHarshKoCer)}/${fmtPct(s.noisyOrganKoCer)}/${fmtPct(s.noisyEnWer)}`;
    const realKo = `${fmtPct(s.realKoCer)} (${fmtPct(s.realKoZerothCer)}/${fmtPct(s.realKoKssCer)})`;
    const realEn = `${fmtPct(s.realEnWer)} (${fmtPct(s.realEnCleanWer)}/${fmtPct(s.realEnOtherWer)}/${fmtPct(s.realEnPeoplesWer)})`;
    const longCol = `${fmtPct(s.longKoCer)}/${fmtPct(s.longEnWer)}`;
    const sil = `${s.edgeSilenceRawClean}/${s.edgeSilenceTotal}→${s.edgeSilenceAppClean}/${s.edgeSilenceTotal}`;
    const sh = `${s.edgeShortKeep}/${s.edgeShortTotal}`;
    console.log(
      `| ${s.preset} | ${s.promptMode} | ${s.meanMs.toFixed(0)} (${s.p95Ms.toFixed(0)}) | ${s.avgRtfx.toFixed(1)}× | ${fmtPct(s.sermonKoCer)} | ${fmtPct(s.sermonEnWer)} | ${terms} | ${noisy} | ${realKo} | ${realEn} | ${longCol} | ${fmtPct(s.punctuationRate)} | ${sil} | ${sh} |`,
    );
  }

  console.log("\n--- Key Sermon, Rare, Noisy & Edge Diffs ---");
  const sampleIds = [
    "ko-02",
    "ko-18",
    "ko-19",
    "ko-21",
    "ko-22",
    "ko-25",
    "ko-27",
    "noisy-harsh-ko-18",
    "noisy-organ-ko-20",
    "en-05",
    "en-08",
    "en-14",
    "edge-silence-ko",
    "edge-organ-ko",
    "edge-thump-ko",
  ];
  for (const id of sampleIds) {
    const ref = summaries[0]?.items.find((x) => x.id === id)?.reference;
    if (ref === undefined) continue;
    console.log(`\n[${id}] ${ref || "<non-speech>"}`);
    for (const s of summaries) {
      const hit = s.items.find((x) => x.id === id);
      if (!hit) continue;
      console.log(
        `  - ${s.preset}/${s.promptMode} (${hit.latencyMs.toFixed(0)}ms): ${hit.cleanedText || (hit.rawText ? `<filtered: ${hit.rawText}>` : "<empty>")}`,
      );
    }
  }
}
