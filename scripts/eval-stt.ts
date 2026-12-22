import { existsSync } from "node:fs";
import { mkdir, rm } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import {
  buildSermonSttPrompt,
  cleanTranscriptText,
  validateLocalBaseUrl,
} from "../src/shared/ai.ts";
import { encodeWavMono } from "../src/shared/audio-codec.ts";
import type { Lang } from "../src/shared/protocol.ts";

type SuiteFilter = "all" | "sermon" | "noisy" | "real" | "edge";
type PromptMode =
  "app" | "none" | "tail" | "glossary-only" | "compact-tail-first" | "prose";

interface AudioSample {
  id: string;
  suite: "sermon" | "noisy" | "real" | "edge";
  tag: string;
  lang: Lang;
  reference: string;
  wavPath: string;
  durationSec: number;
  expectedTerms?: readonly string[];
  expectEmpty?: boolean;
  withPrompt?: boolean;
}

interface EvalResultItem {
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
  refUnits: number;
  termsMatched: string[];
  termsMissed: string[];
  expectEmpty: boolean;
  rawClean: boolean;
  appClean: boolean;
}

interface EvalSummary {
  preset: string;
  model: string;
  promptMode: PromptMode;
  suite: SuiteFilter;
  extraForm: Record<string, string>;
  url: string;
  timestamp: string;
  totalItems: number;
  totalAudioSec: number;
  meanMs: number;
  p50Ms: number;
  p95Ms: number;
  maxMs: number;
  avgRtfx: number;
  sermonKoCer: number | null;
  sermonEnWer: number | null;
  sermonTermHits: number;
  sermonTermTotal: number;
  noisyKoCer: number | null;
  noisyTermHits: number;
  noisyTermTotal: number;
  realKoCer: number | null;
  realEnWer: number | null;
  edgeSilenceRawClean: number;
  edgeSilenceAppClean: number;
  edgeSilenceTotal: number;
  edgeShortKeep: number;
  edgeShortTotal: number;
  items: EvalResultItem[];
}

interface SermonLine {
  id: string;
  tag: string;
  lang: Lang;
  voice: string;
  text: string;
  expectedTerms: readonly string[];
}

const MANIFEST_VERSION = 1;
const SAMPLE_RATE = 16_000;
const SERMON_TOPIC = "에베소서 2장 — 구원은 하나님의 은혜";
const SERMON_GLOSSARY = "김목사님 = Pastor Kim\n은혜교회 = Grace Church";

const SERMON_LINES: readonly SermonLine[] = [
  {
    id: "ko-01",
    tag: "greeting",
    lang: "ko",
    voice: "ko-KR-InJoonNeural",
    text: "사랑하는 성도 여러분, 오늘 주일 예배에 오신 모든 분들을 주님의 이름으로 축복합니다.",
    expectedTerms: ["성도", "주일 예배|주일예배", "축복"],
  },
  {
    id: "ko-02",
    tag: "custom-glossary",
    lang: "ko",
    voice: "ko-KR-SunHiNeural",
    text: "은혜교회 김목사님께서 오늘 함께 말씀을 전해 주시겠습니다.",
    expectedTerms: ["은혜교회|은혜 교회", "김목사님|김 목사님"],
  },
  {
    id: "ko-03",
    tag: "scripture-intro",
    lang: "ko",
    voice: "ko-KR-InJoonNeural",
    text: "오늘 우리가 함께 나눌 본문은 에베소서 2장 8절에서 9절 말씀입니다.",
    expectedTerms: ["에베소서", "2장|이장", "8절|팔절", "9절|구절"],
  },
  {
    id: "ko-04",
    tag: "bible-eph2",
    lang: "ko",
    voice: "ko-KR-InJoonNeural",
    text: "너희는 그 은혜에 의하여 믿음으로 말미암아 구원을 받았으니 이것은 너희에게서 난 것이 아니요 하나님의 선물이라.",
    expectedTerms: ["은혜", "믿음", "말미암아", "구원", "선물"],
  },
  {
    id: "ko-05",
    tag: "bible-eph2-v9",
    lang: "ko",
    voice: "ko-KR-SunHiNeural",
    text: "행위에서 난 것이 아니니 이는 누구든지 자랑하지 못하게 함이라.",
    expectedTerms: ["행위", "자랑"],
  },
  {
    id: "ko-06",
    tag: "pro-drop-1",
    lang: "ko",
    voice: "ko-KR-InJoonNeural",
    text: "하나님께서는 죄와 허물로 죽었던 우리를 먼저 사랑하셨습니다.",
    expectedTerms: ["하나님", "허물", "사랑"],
  },
  {
    id: "ko-07",
    tag: "pro-drop-2",
    lang: "ko",
    voice: "ko-KR-SunHiNeural",
    text: "우리의 연약함을 아시고 친히 십자가에서 보혈을 흘려 주셨습니다.",
    expectedTerms: ["연약함", "십자가", "보혈"],
  },
  {
    id: "ko-08",
    tag: "pro-drop-3",
    lang: "ko",
    voice: "ko-KR-InJoonNeural",
    text: "지금도 성령님을 통해 우리 안에 거하시며 인도해 주십니다.",
    expectedTerms: ["성령님", "인도"],
  },
  {
    id: "ko-09",
    tag: "pro-drop-4",
    lang: "ko",
    voice: "ko-KR-SunHiNeural",
    text: "그러므로 낙심하지 말고 끝까지 믿음으로 순종하며 나아갑시다.",
    expectedTerms: ["낙심", "믿음", "순종"],
  },
  {
    id: "ko-10",
    tag: "sov-stitched-1",
    lang: "ko",
    voice: "ko-KR-InJoonNeural",
    text: "오늘 우리가 하나님 앞에 나아갈 때에 겸손한 마음으로 기도해야 합니다.",
    expectedTerms: ["하나님", "겸손", "기도"],
  },
  {
    id: "ko-11",
    tag: "sov-stitched-2",
    lang: "ko",
    voice: "ko-KR-SunHiNeural",
    text: "예수님께서 십자가 위에서 모든 죄의 값을 치르시고 사흘 만에 부활하셨습니다.",
    expectedTerms: ["예수님", "십자가", "사흘", "부활"],
  },
  {
    id: "ko-12",
    tag: "bible-ps23",
    lang: "ko",
    voice: "ko-KR-InJoonNeural",
    text: "여호와는 나의 목자시니 내게 부족함이 없으리로다. 내가 사망의 음침한 골짜기로 다닐지라도 해를 두려워하지 않을 것은 주께서 나와 함께 하심이라.",
    expectedTerms: ["여호와", "목자", "사망의 음침한 골짜기"],
  },
  {
    id: "ko-13",
    tag: "bible-rom8",
    lang: "ko",
    voice: "ko-KR-SunHiNeural",
    text: "로마서 8장 28절처럼 하나님을 사랑하는 자 곧 그의 뜻대로 부르심을 입은 자들에게는 모든 것이 합력하여 선을 이루느니라.",
    expectedTerms: ["로마서", "8장|팔장", "28절|이십팔절", "합력"],
  },
  {
    id: "ko-14",
    tag: "bible-jn316",
    lang: "ko",
    voice: "ko-KR-InJoonNeural",
    text: "요한복음 3장 16절 말씀입니다. 하나님이 세상을 이처럼 사랑하사 독생자를 주셨으니 이는 그를 믿는 자마다 멸망하지 않고 영생을 얻게 하려 하심이라.",
    expectedTerms: ["요한복음", "독생자", "멸망", "영생"],
  },
  {
    id: "ko-15",
    tag: "church-idioms-1",
    lang: "ko",
    voice: "ko-KR-SunHiNeural",
    text: "예배 후에는 각 구역별로 모여 교제를 나누고 서로의 기도 제목을 위해 중보기도 하겠습니다.",
    expectedTerms: ["구역", "교제", "기도 제목|기도제목", "중보기도|중보 기도"],
  },
  {
    id: "ko-16",
    tag: "church-idioms-2",
    lang: "ko",
    voice: "ko-KR-InJoonNeural",
    text: "삶의 시험과 연단 속에서도 하나님 나라의 소망을 잃지 마시기 바랍니다.",
    expectedTerms: ["시험", "연단", "하나님 나라|하나님나라", "소망"],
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
  },
  {
    id: "ko-18",
    tag: "homophone-blood",
    lang: "ko",
    voice: "ko-KR-InJoonNeural",
    text: "예수님의 보혈로 우리가 죄사함을 받았습니다.",
    expectedTerms: ["보혈", "죄사함|죄 사함"],
  },
  {
    id: "ko-19",
    tag: "homophone-repent",
    lang: "ko",
    voice: "ko-KR-SunHiNeural",
    text: "이제 진심으로 회개하고 주님께 돌아가야 합니다.",
    expectedTerms: ["회개"],
  },
  {
    id: "ko-20",
    tag: "prayer-closing",
    lang: "ko",
    voice: "ko-KR-InJoonNeural",
    text: "주님, 이 한 주간도 말씀을 붙들고 살아가도록 인도하여 주시옵소서. 예수님의 이름으로 기도드립니다. 아멘.",
    expectedTerms: ["말씀", "주시옵소서", "아멘"],
  },
  {
    id: "en-01",
    tag: "en-scripture",
    lang: "en",
    voice: "en-US-AndrewNeural",
    text: "Let us open our Bibles to Romans 8:28.",
    expectedTerms: ["romans", "8:28|8 28|8 verse 28|eight twenty eight|828"],
  },
  {
    id: "en-02",
    tag: "en-pastoral",
    lang: "en",
    voice: "en-US-AvaNeural",
    text: "May the grace and peace of our Lord Jesus Christ be with you all today.",
    expectedTerms: ["grace", "peace", "jesus christ"],
  },
  {
    id: "en-03",
    tag: "en-prayer",
    lang: "en",
    voice: "en-US-AndrewNeural",
    text: "Father, forgive our sins and strengthen us by Your Holy Spirit. Amen.",
    expectedTerms: ["forgive", "holy spirit", "amen"],
  },
];

const NOISY_SUBSET_IDS = [
  "ko-02",
  "ko-03",
  "ko-12",
  "ko-17",
  "ko-18",
  "ko-19",
] as const;

const EDGE_SHORT_SPEECH = [
  {
    id: "edge-amen-ko",
    tag: "short-amen-ko",
    lang: "ko" as const,
    voice: "ko-KR-InJoonNeural",
    text: "아멘.",
    expectedTerms: ["아멘"],
  },
  {
    id: "edge-hallelujah-ko",
    tag: "short-hallelujah-ko",
    lang: "ko" as const,
    voice: "ko-KR-SunHiNeural",
    text: "할렐루야!",
    expectedTerms: ["할렐루야"],
  },
  {
    id: "edge-amen-en",
    tag: "short-amen-en",
    lang: "en" as const,
    voice: "en-US-AndrewNeural",
    text: "Amen.",
    expectedTerms: ["amen"],
  },
] as const;

// Skip Zeroth utterances with spelled-out Sino-Korean numbers so models writing "2016년" aren't penalized.
const ZEROTH_NUMBER_PATTERN =
  /(?:^|\s)(?:이천|일천|구백|팔백|칠백|육백|오백|사백|삼백|이백|백|구십|팔십|칠십|육십|오십|사십|삼십|이십|십|영|일|이|삼|사|오|육|칠|팔|구)\s*(?:년|월|일|시|분|초|원|억|만|명|개|호|층|퍼센트|달러|킬로|미터|센티|점|십|백|천)/;

function parseArgs(argv: string[]) {
  let url = "http://localhost:8081/v1";
  let preset = "whisper-large-v3-turbo-q5_0";
  let promptMode: PromptMode = "app";
  let suite: SuiteFilter = "all";
  let cacheDir = join(homedir(), ".cache", "good-news-translator", "eval-stt");
  let outPath = "";
  let showAll = false;
  let prepareOnly = false;
  let rebuildCache = false;
  let warmup = 1;
  const extraForm: Record<string, string> = {};
  const comparePaths: string[] = [];

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--url" && argv[i + 1]) url = argv[++i];
    else if (arg === "--preset" && argv[i + 1]) preset = argv[++i];
    else if (arg === "--prompt-mode" && argv[i + 1]) {
      const val = argv[++i] as PromptMode;
      promptMode = val;
    } else if (arg === "--suite" && argv[i + 1]) {
      suite = argv[++i] as SuiteFilter;
    } else if (arg === "--cache-dir" && argv[i + 1]) cacheDir = argv[++i];
    else if (arg === "--out" && argv[i + 1]) outPath = argv[++i];
    else if (arg === "--warmup" && argv[i + 1]) warmup = Number(argv[++i]) || 0;
    else if (arg === "--show-all") showAll = true;
    else if (arg === "--prepare") prepareOnly = true;
    else if (arg === "--rebuild-cache") rebuildCache = true;
    else if (arg === "--extra-form" && argv[i + 1]) {
      const pair = argv[++i];
      const eq = pair.indexOf("=");
      if (eq > 0) extraForm[pair.slice(0, eq)] = pair.slice(eq + 1);
    } else if (arg === "--compare") {
      while (argv[i + 1] && !argv[i + 1].startsWith("--")) {
        comparePaths.push(argv[++i]);
      }
    }
  }
  return {
    url,
    preset,
    promptMode,
    suite,
    cacheDir,
    outPath,
    showAll,
    prepareOnly,
    rebuildCache,
    warmup,
    extraForm,
    comparePaths,
  };
}

function findBinary(name: string): string | null {
  const fromPath = Bun.which(name);
  if (fromPath) return fromPath;
  for (const dir of ["/opt/homebrew/bin", "/usr/bin", "/usr/local/bin"]) {
    const full = join(dir, name);
    if (existsSync(full)) return full;
  }
  return null;
}

async function runProcess(cmd: string[]): Promise<void> {
  const proc = Bun.spawn(cmd, { stdout: "ignore", stderr: "pipe" });
  const code = await proc.exited;
  if (code !== 0) {
    const stderr = await new Response(proc.stderr).text();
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

async function synthesizeSpeechWav(
  text: string,
  voice: string,
  lang: Lang,
  outWavPath: string,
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
      await runProcess([say, "-v", fallbackVoice, "-o", aiff, text]);
      await convertToWav16k(aiff, outWavPath);
      await rm(aiff, { force: true });
      return;
    }
    throw new Error("Neither uvx (edge-tts) nor macOS say found.");
  } finally {
    await rm(tmpRaw, { force: true });
  }
}

async function readWavSamples(wavPath: string): Promise<Float32Array> {
  const buf = await Bun.file(wavPath).arrayBuffer();
  const view = new DataView(buf);
  // Locate the "data" chunk rather than assuming offset 44 (afconvert may write FLLR chunks).
  let offset = 12;
  let dataOffset = 44;
  let dataBytes = Math.max(0, buf.byteLength - 44);
  while (offset + 8 <= buf.byteLength) {
    const id = String.fromCharCode(
      view.getUint8(offset),
      view.getUint8(offset + 1),
      view.getUint8(offset + 2),
      view.getUint8(offset + 3),
    );
    const size = view.getUint32(offset + 4, true);
    if (id === "data") {
      dataOffset = offset + 8;
      dataBytes = Math.min(size, buf.byteLength - dataOffset);
      break;
    }
    offset += 8 + size + (size % 2);
  }
  const sampleCount = Math.floor(dataBytes / 2);
  const out = new Float32Array(sampleCount);
  for (let i = 0; i < sampleCount; i++) {
    out[i] = view.getInt16(dataOffset + i * 2, true) / 32768;
  }
  return out;
}

async function getWavDurationSec(wavPath: string): Promise<number> {
  const samples = await readWavSamples(wavPath);
  return samples.length / SAMPLE_RATE;
}

function makePrng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1_664_525) + 1_013_904_223) >>> 0;
    return state / 0x1_0000_0000;
  };
}

function applySanctuaryAcoustics(
  clean: Float32Array,
  seed: number,
): Float32Array {
  // Multi-tap room reverb + soft band-limited HVAC noise floor (~18 dB SNR) + distance gain.
  const taps: ReadonlyArray<readonly [delayMs: number, gain: number]> = [
    [18, 0.22],
    [37, 0.16],
    [63, 0.11],
    [110, 0.07],
    [168, 0.04],
  ];
  const tailSamples = Math.round(0.2 * SAMPLE_RATE);
  const out = new Float32Array(clean.length + tailSamples);
  let sumSq = 0;
  for (let i = 0; i < clean.length; i++) sumSq += clean[i] * clean[i];
  const rms = Math.sqrt(sumSq / Math.max(1, clean.length));
  const noiseScale = Math.max(0.004, rms * 0.11);
  const rand = makePrng(seed);

  let lp = 0;
  for (let i = 0; i < out.length; i++) {
    const dry = i < clean.length ? clean[i] : 0;
    let wet = dry * 0.68;
    for (const [delayMs, gain] of taps) {
      const idx = i - Math.round((delayMs / 1000) * SAMPLE_RATE);
      if (idx >= 0 && idx < clean.length) wet += clean[idx] * gain;
    }
    const white = rand() * 2 - 1;
    lp = 0.82 * lp + 0.18 * white;
    out[i] = Math.max(-0.98, Math.min(0.98, wet + lp * noiseScale));
  }
  return out;
}

function makeRoomNoise(durationSec: number, rmsTarget: number): Float32Array {
  const n = Math.round(durationSec * SAMPLE_RATE);
  const out = new Float32Array(n);
  const rand = makePrng(42);
  let lp = 0;
  let sumSq = 0;
  for (let i = 0; i < n; i++) {
    lp = 0.85 * lp + 0.15 * (rand() * 2 - 1);
    out[i] = lp;
    sumSq += lp * lp;
  }
  const scale = rmsTarget / Math.max(1e-6, Math.sqrt(sumSq / n));
  for (let i = 0; i < n; i++) out[i] *= scale;
  return out;
}

function makeOrganChord(durationSec: number, rmsTarget: number): Float32Array {
  const n = Math.round(durationSec * SAMPLE_RATE);
  const out = new Float32Array(n);
  const freqs = [130.81, 164.81, 196.0, 261.63, 329.63];
  let sumSq = 0;
  for (let i = 0; i < n; i++) {
    const t = i / SAMPLE_RATE;
    const env = Math.min(1, t / 0.15) * Math.min(1, (durationSec - t) / 0.15);
    let s = 0;
    for (let f = 0; f < freqs.length; f++) {
      s += Math.sin(2 * Math.PI * freqs[f] * t) / (f + 1);
    }
    out[i] = s * env;
    sumSq += out[i] * out[i];
  }
  const scale = rmsTarget / Math.max(1e-6, Math.sqrt(sumSq / n));
  for (let i = 0; i < n; i++) out[i] *= scale;
  return out;
}

interface HfDatasetRow {
  row: {
    text?: string;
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

async function prepareDataset(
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
      const termsById = new Map<string, readonly string[]>([
        ...SERMON_LINES.map((l) => [l.id, l.expectedTerms] as const),
        ...SERMON_LINES.map((l) => [`noisy-${l.id}`, l.expectedTerms] as const),
        ...EDGE_SHORT_SPEECH.map((l) => [l.id, l.expectedTerms] as const),
      ]);
      return cached.samples.map((s) => ({
        ...s,
        ...(termsById.has(s.id) ? { expectedTerms: termsById.get(s.id) } : {}),
      }));
    }
  }

  await mkdir(join(cacheDir, "sermon"), { recursive: true });
  await mkdir(join(cacheDir, "noisy"), { recursive: true });
  await mkdir(join(cacheDir, "real"), { recursive: true });
  await mkdir(join(cacheDir, "edge"), { recursive: true });

  console.log(`Preparing deterministic STT benchmark audio in ${cacheDir}…`);
  const samples: AudioSample[] = [];

  // 1. Sermon domain suite (23 lines: 20 KO + 3 EN via multi-voice neural TTS).
  console.log("  [1/4] Synthesizing 23 sermon domain clips (edge-tts)…");
  const sermonSamples = new Array<AudioSample>(SERMON_LINES.length);
  await runPool(SERMON_LINES, 2, async (line, idx) => {
    const wavPath = join(cacheDir, "sermon", `${line.id}.wav`);
    if (rebuild || !existsSync(wavPath)) {
      await synthesizeSpeechWav(line.text, line.voice, line.lang, wavPath);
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
      withPrompt: true,
    };
  });
  samples.push(...sermonSamples);

  // 2. Sanctuary acoustics stress test (6 reverberant + noisy KO sermon clips).
  console.log("  [2/4] Generating 6 sanctuary reverb + noise clips…");
  for (let i = 0; i < NOISY_SUBSET_IDS.length; i++) {
    const srcId = NOISY_SUBSET_IDS[i];
    const base = sermonSamples.find((s) => s.id === srcId);
    if (!base) continue;
    const wavPath = join(cacheDir, "noisy", `${srcId}-sanctuary.wav`);
    if (rebuild || !existsSync(wavPath)) {
      const clean = await readWavSamples(base.wavPath);
      const degraded = applySanctuaryAcoustics(clean, 1000 + i * 97);
      await Bun.write(wavPath, encodeWavMono(degraded, SAMPLE_RATE));
    }
    samples.push({
      id: `noisy-${srcId}`,
      suite: "noisy",
      tag: `sanctuary-${base.tag}`,
      lang: base.lang,
      reference: base.reference,
      wavPath,
      durationSec: await getWavDurationSec(wavPath),
      expectedTerms: base.expectedTerms,
      withPrompt: true,
    });
  }

  // 3. Real human speech (20 Zeroth-Korean test + 10 LibriSpeech test-clean + 5 test-other).
  console.log(
    "  [3/4] Downloading 35 real human clips (20 Zeroth-Korean + 15 LibriSpeech)…",
  );
  const [zerothRows, lsCleanRows, lsOtherRows] = await Promise.all([
    fetchHfRows("Bingsu/zeroth-korean", "default", "test", 0, 70),
    fetchHfRows("openslr/librispeech_asr", "clean", "test", 0, 30),
    fetchHfRows("openslr/librispeech_asr", "other", "test", 0, 20),
  ]);

  const realJobs: Array<{
    id: string;
    tag: string;
    lang: Lang;
    text: string;
    audioUrl: string;
  }> = [];

  for (const r of zerothRows) {
    if (realJobs.filter((j) => j.lang === "ko").length >= 20) break;
    const text = r.row.text?.trim() ?? "";
    const audioUrl = r.row.audio?.[0]?.src ?? "";
    if (!text || !audioUrl) continue;
    if (text.length < 18 || text.length > 105) continue;
    if (ZEROTH_NUMBER_PATTERN.test(text)) continue;
    const n = realJobs.filter((j) => j.lang === "ko").length + 1;
    realJobs.push({
      id: `real-ko-${String(n).padStart(2, "0")}`,
      tag: "zeroth-ko",
      lang: "ko",
      text,
      audioUrl,
    });
  }

  let enCleanCount = 0;
  for (const r of lsCleanRows) {
    if (enCleanCount >= 10) break;
    const text = r.row.text?.trim() ?? "";
    const audioUrl = r.row.audio?.[0]?.src ?? "";
    const words = text.split(/\s+/).filter(Boolean).length;
    if (!text || !audioUrl || words < 7 || words > 26) continue;
    enCleanCount += 1;
    realJobs.push({
      id: `real-en-${String(enCleanCount).padStart(2, "0")}`,
      tag: "librispeech-clean",
      lang: "en",
      text,
      audioUrl,
    });
  }

  let enOtherCount = 0;
  for (const r of lsOtherRows) {
    if (enOtherCount >= 5) break;
    const text = r.row.text?.trim() ?? "";
    const audioUrl = r.row.audio?.[0]?.src ?? "";
    const words = text.split(/\s+/).filter(Boolean).length;
    if (!text || !audioUrl || words < 7 || words > 26) continue;
    enOtherCount += 1;
    realJobs.push({
      id: `real-en-${String(10 + enOtherCount).padStart(2, "0")}`,
      tag: "librispeech-other",
      lang: "en",
      text,
      audioUrl,
    });
  }

  const realSamples = new Array<AudioSample>(realJobs.length);
  await runPool(realJobs, 5, async (job, idx) => {
    const wavPath = join(cacheDir, "real", `${job.id}.wav`);
    if (rebuild || !existsSync(wavPath)) {
      const flacPath = `${wavPath}.tmp.flac`;
      try {
        const res = await fetch(job.audioUrl, {
          signal: AbortSignal.timeout(30_000),
        });
        if (!res.ok) throw new Error(`HTTP ${res.status} for ${job.id}`);
        await Bun.write(flacPath, res);
        await convertToWav16k(flacPath, wavPath);
      } finally {
        await rm(flacPath, { force: true });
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
    };
  });
  samples.push(...realSamples);

  // 4. Hallucination & short-utterance edge cases (3 non-speech + 3 short genuine utterances).
  console.log("  [4/4] Creating 6 hallucination & short-utterance clips…");
  const syntheticEdges: Array<{
    id: string;
    tag: string;
    pcm: Float32Array;
  }> = [
    {
      id: "edge-silence-ko",
      tag: "silence-2.5s",
      pcm: new Float32Array(Math.round(2.5 * SAMPLE_RATE)),
    },
    {
      id: "edge-noise-ko",
      tag: "room-noise-2.5s",
      pcm: makeRoomNoise(2.5, 0.008),
    },
    {
      id: "edge-organ-ko",
      tag: "organ-hum-2.5s",
      pcm: makeOrganChord(2.5, 0.025),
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
      lang: "ko",
      reference: "",
      wavPath,
      durationSec: 2.5,
      expectEmpty: true,
      withPrompt: true,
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
    });
  }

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

function levenshtein<T>(a: readonly T[], b: readonly T[]): number {
  const m = a.length;
  const n = b.length;
  if (m === 0) return n;
  if (n === 0) return m;
  let prev = new Int32Array(n + 1);
  let curr = new Int32Array(n + 1);
  for (let j = 0; j <= n; j++) prev[j] = j;
  for (let i = 1; i <= m; i++) {
    curr[0] = i;
    const ai = a[i - 1];
    for (let j = 1; j <= n; j++) {
      const cost = ai === b[j - 1] ? 0 : 1;
      curr[j] = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost);
    }
    const tmp = prev;
    prev = curr;
    curr = tmp;
  }
  return prev[n];
}

function scoreErrorRate(
  reference: string,
  hypothesis: string,
  lang: Lang,
): { edits: number; refUnits: number; rate: number } {
  const refUnits =
    lang === "ko" ? normalizeKoChars(reference) : normalizeEnWords(reference);
  const hypUnits =
    lang === "ko" ? normalizeKoChars(hypothesis) : normalizeEnWords(hypothesis);
  const edits = levenshtein(refUnits, hypUnits);
  return {
    edits,
    refUnits: refUnits.length,
    rate: refUnits.length > 0 ? edits / refUnits.length : 0,
  };
}

function matchExpectedTerm(
  hypothesis: string,
  termSpec: string,
  lang: Lang,
): boolean {
  const lower = hypothesis.toLowerCase();
  const compact = lower.replace(/[\s,.!?;:'"“”‘’]/g, "");
  const alts = termSpec.split("|").map((x) => x.trim().toLowerCase());
  return alts.some((alt) => {
    if (lang === "ko") {
      return lower.includes(alt) || compact.includes(alt.replace(/\s+/g, ""));
    }
    return lower.includes(alt);
  });
}

function buildPromptForMode(
  mode: PromptMode,
  lang: Lang,
  recentSource: string,
): string {
  if (mode === "none") return "";
  if (mode === "app") {
    return buildSermonSttPrompt(
      lang,
      SERMON_GLOSSARY,
      recentSource,
      SERMON_TOPIC,
    );
  }
  if (mode === "tail") {
    return recentSource.trim().slice(-120);
  }
  if (mode === "glossary-only") {
    return buildSermonSttPrompt(lang, SERMON_GLOSSARY, "", SERMON_TOPIC);
  }
  if (mode === "compact-tail-first") {
    // Keep short recent tail first and high-priority topic/custom terms at the END so
    // Whisper's right-aligned token window never drops custom glossary or Bible books.
    const tail = recentSource.trim().slice(-80);
    const terms =
      lang === "ko"
        ? "에베소서 2장, 은혜교회, 김목사님, 보혈, 회개, 여호와, 독생자, 권사님, 집사님, 중보기도"
        : "Ephesians 2, Grace Church, Pastor Kim, Romans 8:28, Holy Spirit, Jesus Christ";
    return tail ? `${tail} ${terms}` : terms;
  }
  // Natural prose style (matches Whisper's <|startofprev|> pretraining distribution).
  const prose =
    lang === "ko"
      ? "은혜교회 김목사님의 주일 예배 설교입니다. 오늘 본문은 에베소서 2장 말씀이며, 예수님의 보혈과 회개, 성령님과 중보기도에 대해 나눕니다."
      : "Sunday sermon at Grace Church by Pastor Kim on Ephesians 2, Romans 8:28, the grace of our Lord Jesus Christ, and the Holy Spirit.";
  const tail = recentSource.trim().slice(-80);
  return tail ? `${prose} ${tail}` : prose;
}

function percentile(values: number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(
    sorted.length - 1,
    Math.max(0, Math.ceil((p / 100) * sorted.length) - 1),
  );
  return sorted[idx];
}

function weightedErrorRate(items: readonly EvalResultItem[]): number | null {
  let edits = 0;
  let units = 0;
  for (const item of items) {
    if (item.errorRate === null || item.refUnits <= 0) continue;
    edits += item.edits;
    units += item.refUnits;
  }
  return units > 0 ? edits / units : null;
}

function fmtPct(v: number | null): string {
  return v === null ? "—" : `${(v * 100).toFixed(2)}%`;
}

async function detectServerModel(
  baseUrl: string,
  fallback: string,
): Promise<string> {
  try {
    const modelsRes = await fetch(`${baseUrl}/models`, {
      signal: AbortSignal.timeout(5_000),
    });
    if (modelsRes.ok) {
      const data = await modelsRes.json<{
        data?: Array<{ id?: unknown }>;
      }>();
      const id = data.data?.[0]?.id;
      if (typeof id === "string" && id.trim()) return id.trim();
    }
    if (modelsRes.status === 404) {
      const healthRes = await fetch(`${new URL(baseUrl).origin}/health`, {
        signal: AbortSignal.timeout(5_000),
      });
      if (healthRes.ok) return fallback;
    }
    throw new Error(`HTTP ${modelsRes.status}`);
  } catch (err) {
    throw new Error(
      `Cannot reach STT server at ${baseUrl}: ${err instanceof Error ? err.message : String(err)}`,
      { cause: err },
    );
  }
}

function printSummary(s: EvalSummary, showAll: boolean): void {
  const extraStr =
    Object.keys(s.extraForm).length > 0
      ? ` extra=${JSON.stringify(s.extraForm)}`
      : "";
  console.log(
    `\n=== ${s.preset} (${s.model}) [prompt=${s.promptMode} suite=${s.suite}${extraStr}] ===`,
  );
  console.log(
    `Latency: mean=${s.meanMs.toFixed(0)}ms  p50=${s.p50Ms.toFixed(0)}ms  p95=${s.p95Ms.toFixed(0)}ms  max=${s.maxMs.toFixed(0)}ms  RTFx=${s.avgRtfx.toFixed(1)}×`,
  );
  console.log(
    `Sermon:  KO CER=${fmtPct(s.sermonKoCer)}  EN WER=${fmtPct(s.sermonEnWer)}  Terms=${s.sermonTermHits}/${s.sermonTermTotal} (${((s.sermonTermHits / Math.max(1, s.sermonTermTotal)) * 100).toFixed(1)}%)`,
  );
  if (s.noisyKoCer !== null) {
    console.log(
      `Noisy:   KO CER=${fmtPct(s.noisyKoCer)}  Terms=${s.noisyTermHits}/${s.noisyTermTotal} (${((s.noisyTermHits / Math.max(1, s.noisyTermTotal)) * 100).toFixed(1)}%)`,
    );
  }
  if (s.realKoCer !== null || s.realEnWer !== null) {
    console.log(
      `Real:    KO CER=${fmtPct(s.realKoCer)} (Zeroth)  EN WER=${fmtPct(s.realEnWer)} (LibriSpeech)`,
    );
  }
  if (s.edgeSilenceTotal > 0 || s.edgeShortTotal > 0) {
    console.log(
      `Edge:    Silence clean raw=${s.edgeSilenceRawClean}/${s.edgeSilenceTotal} app=${s.edgeSilenceAppClean}/${s.edgeSilenceTotal}  |  Short keep=${s.edgeShortKeep}/${s.edgeShortTotal}`,
    );
  }

  for (const item of s.items) {
    const flags = [
      ...(item.termsMissed.length > 0
        ? [`miss:${item.termsMissed.join(",")}`]
        : []),
      ...(item.expectEmpty && !item.rawClean ? ["RAW-HALLUC"] : []),
      ...(item.expectEmpty && !item.appClean ? ["APP-HALLUC"] : []),
      ...(!item.expectEmpty && item.errorRate !== null && item.errorRate >= 0.1
        ? [`err:${(item.errorRate * 100).toFixed(1)}%`]
        : []),
    ];
    if (showAll || flags.length > 0) {
      const flagStr = flags.length > 0 ? ` [${flags.join(" ")}]` : "";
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

async function runCompare(paths: string[]): Promise<void> {
  const summaries: EvalSummary[] = [];
  for (const p of paths) {
    summaries.push((await Bun.file(p).json()) as EvalSummary);
  }
  console.log(
    "| Run | Prompt | Mean ms | p95 ms | RTFx | Sermon KO CER | Sermon EN WER | Terms | Noisy KO CER | Real KO CER | Real EN WER | Silence (Raw/App) | Short |",
  );
  console.log(
    "| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | :---: | :---: |",
  );
  for (const s of summaries) {
    const terms = `${s.sermonTermHits}/${s.sermonTermTotal} (${((s.sermonTermHits / Math.max(1, s.sermonTermTotal)) * 100).toFixed(0)}%)`;
    const sil = `${s.edgeSilenceRawClean}/${s.edgeSilenceTotal} → ${s.edgeSilenceAppClean}/${s.edgeSilenceTotal}`;
    const sh = `${s.edgeShortKeep}/${s.edgeShortTotal}`;
    console.log(
      `| ${s.preset} | ${s.promptMode} | ${s.meanMs.toFixed(0)} | ${s.p95Ms.toFixed(0)} | ${s.avgRtfx.toFixed(1)}× | ${fmtPct(s.sermonKoCer)} | ${fmtPct(s.sermonEnWer)} | ${terms} | ${fmtPct(s.noisyKoCer)} | ${fmtPct(s.realKoCer)} | ${fmtPct(s.realEnWer)} | ${sil} | ${sh} |`,
    );
  }

  console.log("\n--- Key Sermon & Edge Diffs ---");
  const sampleIds = [
    "ko-02",
    "ko-03",
    "ko-12",
    "ko-15",
    "ko-17",
    "ko-18",
    "ko-19",
    "noisy-ko-18",
    "en-01",
    "edge-silence-ko",
    "edge-organ-ko",
  ];
  for (const id of sampleIds) {
    const ref = summaries[0]?.items.find((x) => x.id === id)?.reference;
    if (ref === undefined) continue;
    console.log(`\n[${id}] ${ref || "<silence/noise>"}`);
    for (const s of summaries) {
      const hit = s.items.find((x) => x.id === id);
      if (!hit) continue;
      console.log(
        `  - ${s.preset}/${s.promptMode} (${hit.latencyMs.toFixed(0)}ms): ${hit.rawText || "<empty>"}`,
      );
    }
  }
}

async function main(): Promise<void> {
  const args = parseArgs(Bun.argv.slice(2));
  if (args.comparePaths.length > 0) {
    await runCompare(args.comparePaths);
    return;
  }

  const allSamples = await prepareDataset(args.cacheDir, args.rebuildCache);
  if (args.prepareOnly) return;

  const baseUrl = validateLocalBaseUrl(args.url);
  if (!baseUrl) {
    console.error(`Invalid URL "${args.url}". Use localhost or https://.`);
    process.exit(1);
  }
  const detectedModel = await detectServerModel(baseUrl, args.preset);

  const selected = allSamples.filter(
    (s) => args.suite === "all" || s.suite === args.suite,
  );
  if (selected.length === 0) {
    console.error(`No samples matched suite "${args.suite}".`);
    process.exit(1);
  }

  const transcribe = async (sample: AudioSample, prompt: string) => {
    const wavBytes = await Bun.file(sample.wavPath).arrayBuffer();
    const form = new FormData();
    form.set(
      "file",
      new Blob([wavBytes], { type: "audio/wav" }),
      `${sample.id}.wav`,
    );
    form.set("language", sample.lang);
    if (prompt) form.set("prompt", prompt);
    form.set("response_format", "json");
    for (const [k, v] of Object.entries(args.extraForm)) {
      form.set(k, v);
    }
    const t0 = performance.now();
    const res = await fetch(`${baseUrl}/audio/transcriptions`, {
      method: "POST",
      body: form,
      signal: AbortSignal.timeout(60_000),
    });
    const latencyMs = performance.now() - t0;
    if (!res.ok) {
      throw new Error(
        `HTTP ${res.status} on ${sample.id}: ${(await res.text()).slice(0, 200)}`,
      );
    }
    const data = await res.json<{ text?: unknown }>();
    const rawText = typeof data.text === "string" ? data.text.trim() : "";
    return { rawText, latencyMs };
  };

  for (let w = 0; w < args.warmup; w++) {
    await transcribe(selected[0], "");
  }

  const results: EvalResultItem[] = [];
  let recentSource = "";
  let lastSuiteLang = "";

  for (const sample of selected) {
    const suiteLang = `${sample.suite}:${sample.lang}`;
    if (sample.suite === "sermon") {
      if (lastSuiteLang && lastSuiteLang !== suiteLang) recentSource = "";
    } else if (sample.suite === "noisy") {
      recentSource = "";
    } else if (sample.suite === "edge") {
      // Simulate mid-sermon silence/organ noise with active recentSource.
      recentSource =
        sample.lang === "ko"
          ? "너희는 그 은혜에 의하여 믿음으로 말미암아 구원을 받았으니"
          : "Let us open our Bibles to Romans 8:28.";
    } else {
      recentSource = "";
    }
    lastSuiteLang = suiteLang;

    const prompt = sample.withPrompt
      ? buildPromptForMode(args.promptMode, sample.lang, recentSource)
      : "";
    const { rawText, latencyMs } = await transcribe(sample, prompt);
    const cleanedText = cleanTranscriptText(rawText, sample.lang);

    if (sample.suite === "sermon" && cleanedText) {
      recentSource = cleanedText;
    }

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

    results.push({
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
      refUnits: scored ? scored.refUnits : 0,
      termsMatched,
      termsMissed,
      expectEmpty,
      rawClean: expectEmpty ? rawText === "" : cleanedText !== "",
      appClean: expectEmpty ? cleanedText === "" : cleanedText !== "",
    });
  }

  const latencies = results.map((r) => r.latencyMs);
  const totalAudioSec = results.reduce((sum, r) => sum + r.durationSec, 0);
  const totalLatencySec = latencies.reduce((sum, ms) => sum + ms, 0) / 1000;

  const sermonItems = results.filter((r) => r.suite === "sermon");
  const noisyItems = results.filter((r) => r.suite === "noisy");
  const realItems = results.filter((r) => r.suite === "real");
  const edgeSilence = results.filter(
    (r) => r.suite === "edge" && r.expectEmpty,
  );
  const edgeShort = results.filter((r) => r.suite === "edge" && !r.expectEmpty);

  const summary: EvalSummary = {
    preset: args.preset,
    model: detectedModel,
    promptMode: args.promptMode,
    suite: args.suite,
    extraForm: args.extraForm,
    url: baseUrl,
    timestamp: new Date().toISOString(),
    totalItems: results.length,
    totalAudioSec,
    meanMs:
      latencies.reduce((a, b) => a + b, 0) / Math.max(1, latencies.length),
    p50Ms: percentile(latencies, 50),
    p95Ms: percentile(latencies, 95),
    maxMs: Math.max(...latencies),
    avgRtfx: totalAudioSec / Math.max(0.001, totalLatencySec),
    sermonKoCer: weightedErrorRate(sermonItems.filter((r) => r.lang === "ko")),
    sermonEnWer: weightedErrorRate(sermonItems.filter((r) => r.lang === "en")),
    sermonTermHits: sermonItems.reduce((s, r) => s + r.termsMatched.length, 0),
    sermonTermTotal: sermonItems.reduce(
      (s, r) => s + r.termsMatched.length + r.termsMissed.length,
      0,
    ),
    noisyKoCer: weightedErrorRate(noisyItems),
    noisyTermHits: noisyItems.reduce((s, r) => s + r.termsMatched.length, 0),
    noisyTermTotal: noisyItems.reduce(
      (s, r) => s + r.termsMatched.length + r.termsMissed.length,
      0,
    ),
    realKoCer: weightedErrorRate(realItems.filter((r) => r.lang === "ko")),
    realEnWer: weightedErrorRate(realItems.filter((r) => r.lang === "en")),
    edgeSilenceRawClean: edgeSilence.filter((r) => r.rawClean).length,
    edgeSilenceAppClean: edgeSilence.filter((r) => r.appClean).length,
    edgeSilenceTotal: edgeSilence.length,
    edgeShortKeep: edgeShort.filter(
      (r) => r.appClean && r.termsMissed.length === 0,
    ).length,
    edgeShortTotal: edgeShort.length,
    items: results,
  };

  printSummary(summary, args.showAll);

  if (args.outPath) {
    await mkdir(dirname(args.outPath), { recursive: true });
    await Bun.write(args.outPath, `${JSON.stringify(summary, null, 2)}\n`);
    console.log(`Saved results to ${args.outPath}`);
  }
}

await main();
