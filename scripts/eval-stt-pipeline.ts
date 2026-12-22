import { existsSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { dirname, join } from "node:path";
import {
  PreTrainedModel,
  PretrainedConfig,
  Tensor,
} from "@huggingface/transformers";
import {
  VadChunker,
  type VadChunkerOptions,
  cleanTranscriptText,
  isIncompleteClause,
  trimBoundaryOverlap,
  validateLocalBaseUrl,
} from "../src/shared/ai.ts";
import { encodeWavMono } from "../src/shared/audio-codec.ts";
import type { Lang } from "../src/shared/protocol.ts";
import {
  DEFAULT_CACHE_DIR,
  type PromptMode,
  SAMPLE_RATE,
  applyHighPass85Hz,
  applyTieredSanctuaryAcoustics,
  buildPromptForMode,
  fmtPct,
  makeOrganChord,
  maybePostCorrect,
  normalizeAudioForStt,
  prepareDataset,
  readWavSamples,
  scoreErrorRate,
  synthesizeSpeechWav,
} from "./eval-stt-lib.ts";

const VAD_MODEL_ID = "onnx-community/silero-vad";
const FRAME_SAMPLES = 512;
const CONTEXT_SAMPLES = 64;
const STATE_SIZE = 2 * 1 * 128;

interface StreamSpec {
  id: string;
  lang: Lang;
  noisy: boolean;
  reference: string;
  wavPath: string;
  durationSec: number;
  withPrompt: boolean;
}

interface StreamResult {
  streamId: string;
  lang: Lang;
  hangMs: number;
  chunks: number;
  spuriousChunks: number;
  stitchedCount: number;
  cerOrWer: number;
  subs: number;
  dels: number;
  ins: number;
  avgVadWaitMs: number;
  avgSttMs: number;
  avgPerceivedMs: number;
  transcript: string;
  reference: string;
}

function parseArgs(argv: string[]) {
  let url = "http://localhost:8081/v1";
  let preset = "cohere-transcribe-2.0";
  let promptMode: PromptMode = "app";
  let cacheDir = DEFAULT_CACHE_DIR;
  let outPath = "";
  let hpf = true;
  let normalize = false;
  let postCorrect = false;
  let hangList = [700];
  let speechStartProb = 0.5;
  let speechContProb = 0.35;
  let preRollFrames = 12;
  let trailingSilenceFrames = 5;
  let softMaxMs = 8_000;
  let softPauseMs = 350;
  let hardMaxMs = 16_000;
  let overlapMs = 450;
  let minVoicedFrames = 6;
  let minVoicedRatio = 0.2;
  let showTranscripts = false;

  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--url" && argv[i + 1]) url = argv[++i];
    else if (a === "--preset" && argv[i + 1]) preset = argv[++i];
    else if (a === "--prompt-mode" && argv[i + 1]) {
      promptMode = argv[++i] as PromptMode;
    } else if (a === "--cache-dir" && argv[i + 1]) cacheDir = argv[++i];
    else if (a === "--out" && argv[i + 1]) outPath = argv[++i];
    else if (a === "--no-hpf") hpf = false;
    else if (a === "--hpf") hpf = true;
    else if (a === "--normalize") normalize = true;
    else if (a === "--post-correct") postCorrect = true;
    else if (a === "--show") showTranscripts = true;
    else if (a === "--hang-ms" && argv[i + 1]) {
      hangList = argv[++i]
        .split(",")
        .map((x) => Number(x.trim()))
        .filter((x) => Number.isFinite(x) && x >= 100);
    } else if (a === "--start-prob" && argv[i + 1]) {
      speechStartProb = Number(argv[++i]);
    } else if (a === "--cont-prob" && argv[i + 1]) {
      speechContProb = Number(argv[++i]);
    } else if (a === "--pre-roll" && argv[i + 1]) {
      preRollFrames = Number(argv[++i]);
    } else if (a === "--trail" && argv[i + 1]) {
      trailingSilenceFrames = Number(argv[++i]);
    } else if (a === "--soft-max-ms" && argv[i + 1]) {
      softMaxMs = Number(argv[++i]);
    } else if (a === "--soft-pause-ms" && argv[i + 1]) {
      softPauseMs = Number(argv[++i]);
    } else if (a === "--hard-max-ms" && argv[i + 1]) {
      hardMaxMs = Number(argv[++i]);
    } else if (a === "--overlap-ms" && argv[i + 1]) {
      overlapMs = Number(argv[++i]);
    } else if (a === "--min-voiced" && argv[i + 1]) {
      minVoicedFrames = Number(argv[++i]);
    } else if (a === "--min-ratio" && argv[i + 1]) {
      minVoicedRatio = Number(argv[++i]);
    }
  }
  return {
    url,
    preset,
    promptMode,
    cacheDir,
    outPath,
    hpf,
    normalize,
    postCorrect,
    hangList,
    speechStartProb,
    speechContProb,
    preRollFrames,
    trailingSilenceFrames,
    softMaxMs,
    softPauseMs,
    hardMaxMs,
    overlapMs,
    minVoicedFrames,
    minVoicedRatio,
    showTranscripts,
  };
}

function silence(sec: number): Float32Array {
  return new Float32Array(Math.round(sec * SAMPLE_RATE));
}

function concatPcm(parts: readonly Float32Array[]): Float32Array {
  let len = 0;
  for (const p of parts) len += p.length;
  const out = new Float32Array(len);
  let offset = 0;
  for (const p of parts) {
    out.set(p, offset);
    offset += p.length;
  }
  return out;
}

async function prepareStreams(cacheDir: string): Promise<StreamSpec[]> {
  const samples = await prepareDataset(cacheDir, false);
  const byId = new Map(samples.map((s) => [s.id, s]));
  const streamDir = join(cacheDir, "streams");
  await mkdir(streamDir, { recursive: true });

  // Synthesize two split fragments to simulate a mid-clause Korean SOV pause.
  const sovA = join(streamDir, "sov-part-a.wav");
  const sovB = join(streamDir, "sov-part-b.wav");
  if (!existsSync(sovA)) {
    await synthesizeSpeechWav(
      "오늘 우리가 하나님 앞에 나아갈 때에",
      "ko-KR-InJoonNeural",
      "ko",
      sovA,
    );
  }
  if (!existsSync(sovB)) {
    await synthesizeSpeechWav(
      "겸손한 마음으로 기도해야 합니다.",
      "ko-KR-InJoonNeural",
      "ko",
      sovB,
    );
  }

  const load = async (id: string) => readWavSamples(byId.get(id)!.wavPath);
  const ref = (id: string) => byId.get(id)!.reference;

  const koParts = [
    await load("ko-01"),
    silence(1.15),
    await load("ko-02"),
    silence(1.15),
    await load("ko-03"),
    silence(0.65), // rhetorical pause
    await readWavSamples(sovA),
    silence(0.95), // SOV clause pause
    await readWavSamples(sovB),
    silence(1.15),
    await load("ko-18"),
    silence(1.1),
    await load("ko-19"),
    silence(1.3),
  ];
  const koRef = [
    ref("ko-01"),
    ref("ko-02"),
    ref("ko-03"),
    "오늘 우리가 하나님 앞에 나아갈 때에",
    "겸손한 마음으로 기도해야 합니다.",
    ref("ko-18"),
    ref("ko-19"),
  ].join(" ");

  const koNoisyClean = concatPcm([
    await load("ko-01"),
    silence(1.1),
    await load("ko-02"),
    silence(1.2),
    makeOrganChord(3.0, 0.02),
    silence(0.6),
    await load("ko-18"),
    silence(1.1),
    await load("ko-22"),
    silence(1.3),
  ]);
  const koNoisyPcm = applyTieredSanctuaryAcoustics(
    koNoisyClean,
    "moderate",
    7771,
  );
  const koNoisyRef = [
    ref("ko-01"),
    ref("ko-02"),
    ref("ko-18"),
    ref("ko-22"),
  ].join(" ");

  const koRunonPcm = concatPcm([
    silence(0.3),
    await load("long-ko-01"),
    silence(0.2),
    await load("long-ko-02"),
    silence(1.3),
  ]);
  const koRunonRef = [ref("long-ko-01"), ref("long-ko-02")].join(" ");

  const enClean = concatPcm([
    await load("en-01"),
    silence(1.15),
    await load("en-02"),
    silence(0.6),
    await load("en-04"),
    silence(1.15),
    await load("en-08"),
    silence(1.2),
    await load("edge-amen-en"),
    silence(1.3),
  ]);
  const enPcm = applyTieredSanctuaryAcoustics(enClean, "moderate", 8821);
  const enRef = [
    ref("en-01"),
    ref("en-02"),
    ref("en-04"),
    ref("en-08"),
    ref("edge-amen-en"),
  ].join(" ");

  const specs: Array<{
    id: string;
    lang: Lang;
    noisy: boolean;
    pcm: Float32Array;
    reference: string;
  }> = [
    {
      id: "stream-ko-clean",
      lang: "ko",
      noisy: false,
      pcm: concatPcm(koParts),
      reference: koRef,
    },
    {
      id: "stream-ko-noisy",
      lang: "ko",
      noisy: true,
      pcm: koNoisyPcm,
      reference: koNoisyRef,
    },
    {
      id: "stream-ko-runon",
      lang: "ko",
      noisy: false,
      pcm: koRunonPcm,
      reference: koRunonRef,
    },
    {
      id: "stream-en-sanctuary",
      lang: "en",
      noisy: true,
      pcm: enPcm,
      reference: enRef,
    },
  ];

  const out: StreamSpec[] = [];
  for (const s of specs) {
    const wavPath = join(streamDir, `${s.id}.wav`);
    await Bun.write(wavPath, encodeWavMono(s.pcm, SAMPLE_RATE));
    out.push({
      id: s.id,
      lang: s.lang,
      noisy: s.noisy,
      reference: s.reference,
      wavPath,
      durationSec: s.pcm.length / SAMPLE_RATE,
      withPrompt: true,
    });
  }
  return out;
}

type VadRunner = (inputs: Record<string, Tensor>) => Promise<{
  output: Tensor;
  stateN?: Tensor;
  state?: Tensor;
}>;

function disposeTensor(
  tensor: { dispose?: () => void } | null | undefined,
): void {
  if (typeof tensor?.dispose === "function") tensor.dispose();
}

async function scoreStreamWithSilero(
  vad: VadRunner,
  pcm: Float32Array,
): Promise<Array<{ frame: Float32Array; rms: number; prob: number }>> {
  const srTensor = new Tensor(
    "int64",
    BigInt64Array.from([BigInt(SAMPLE_RATE)]),
    [1],
  );
  let state = new Tensor("float32", new Float32Array(STATE_SIZE), [2, 1, 128]);
  const context = new Float32Array(CONTEXT_SAMPLES);
  const scored: Array<{ frame: Float32Array; rms: number; prob: number }> = [];

  try {
    for (let i = 0; i + FRAME_SAMPLES <= pcm.length; i += FRAME_SAMPLES) {
      const frame = pcm.slice(i, i + FRAME_SAMPLES);
      let sumSq = 0;
      for (let k = 0; k < frame.length; k++) sumSq += frame[k] * frame[k];
      const rms = Math.sqrt(sumSq / frame.length);

      const windowSamples = new Float32Array(CONTEXT_SAMPLES + frame.length);
      windowSamples.set(context, 0);
      windowSamples.set(frame, CONTEXT_SAMPLES);
      context.set(frame.subarray(frame.length - CONTEXT_SAMPLES));

      const input = new Tensor("float32", windowSamples, [
        1,
        windowSamples.length,
      ]);
      try {
        const outputs = await vad({ input, state, sr: srTensor });
        const nextState = outputs.stateN ?? outputs.state;
        if (nextState && nextState !== state) {
          disposeTensor(state);
          state = nextState;
        }
        const prob = Number(outputs.output.data[0] ?? 0);
        disposeTensor(outputs.output);
        scored.push({ frame, rms, prob });
      } finally {
        disposeTensor(input);
      }
    }
    return scored;
  } finally {
    disposeTensor(state);
    disposeTensor(srTensor);
  }
}

async function transcribeChunk(
  baseUrl: string,
  audio: Float32Array,
  lang: Lang,
  prompt: string,
  normalize: boolean,
): Promise<{ rawText: string; latencyMs: number }> {
  const processed = normalize ? normalizeAudioForStt(audio) : audio;
  const wavBytes = encodeWavMono(processed, SAMPLE_RATE);
  const form = new FormData();
  form.set("file", new Blob([wavBytes], { type: "audio/wav" }), "chunk.wav");
  form.set("language", lang);
  if (prompt) form.set("prompt", prompt);
  form.set("response_format", "json");
  const t0 = performance.now();
  const res = await fetch(`${baseUrl}/audio/transcriptions`, {
    method: "POST",
    body: form,
    signal: AbortSignal.timeout(60_000),
  });
  const latencyMs = performance.now() - t0;
  if (!res.ok) {
    throw new Error(`HTTP ${res.status}: ${(await res.text()).slice(0, 160)}`);
  }
  const data = await res.json<{ text?: unknown }>();
  return {
    rawText: typeof data.text === "string" ? data.text.trim() : "",
    latencyMs,
  };
}

async function main(): Promise<void> {
  const args = parseArgs(Bun.argv.slice(2));
  const baseUrl = validateLocalBaseUrl(args.url);
  if (!baseUrl) {
    console.error(`Invalid URL "${args.url}".`);
    process.exit(1);
  }

  console.log("Preparing continuous sermon streams & loading Silero VAD…");
  const streams = await prepareStreams(args.cacheDir);
  // PretrainedConfig avoids the 404 on onnx-community/silero-vad's missing config.json.
  const vad = (await PreTrainedModel.from_pretrained(VAD_MODEL_ID, {
    config: new PretrainedConfig({ model_type: "custom" }),
    dtype: "fp32",
  })) as unknown as VadRunner;

  const streamFrames = new Map<
    string,
    Array<{ frame: Float32Array; rms: number; prob: number }>
  >();
  for (const stream of streams) {
    let pcm = await readWavSamples(stream.wavPath);
    if (args.hpf) pcm = applyHighPass85Hz(pcm, SAMPLE_RATE);
    streamFrames.set(stream.id, await scoreStreamWithSilero(vad, pcm));
  }

  // Warmup STT server with a short clip.
  await transcribeChunk(
    baseUrl,
    new Float32Array(SAMPLE_RATE),
    "ko",
    "",
    false,
  );

  const allResults: StreamResult[] = [];
  for (const hangMs of args.hangList) {
    const vadOpts: VadChunkerOptions = {
      enableInterim: false,
      silenceHangMs: hangMs,
      speechStartProb: args.speechStartProb,
      speechContProb: args.speechContProb,
      preRollFrames: args.preRollFrames,
      trailingSilenceFrames: args.trailingSilenceFrames,
      softMaxMs: args.softMaxMs,
      softPauseMs: args.softPauseMs,
      hardMaxMs: args.hardMaxMs,
      overlapMs: args.overlapMs,
      minVoicedFrames: args.minVoicedFrames,
      minVoicedRatio: args.minVoicedRatio,
    };

    const runResults: StreamResult[] = [];
    for (const stream of streams) {
      const frames = streamFrames.get(stream.id)!;
      const chunker = new VadChunker(vadOpts);
      const emitted: Array<{ audio: Float32Array; vadWaitMs: number }> = [];
      let lastVoicedIdx = -1;
      for (let i = 0; i < frames.length; i++) {
        const { frame, rms, prob } = frames[i];
        const voiced = prob >= args.speechContProb;
        if (voiced) lastVoicedIdx = i;
        const events = chunker.push(frame, rms, prob);
        for (const ev of events) {
          if (ev.type !== "utterance") continue;
          const waitFrames = Math.max(0, i - Math.max(0, lastVoicedIdx));
          emitted.push({ audio: ev.audio, vadWaitMs: waitFrames * 32 });
        }
      }
      for (const ev of chunker.flush()) {
        if (ev.type === "utterance") {
          emitted.push({ audio: ev.audio, vadWaitMs: 0 });
        }
      }

      const published: string[] = [];
      let lastSource = "";
      let pendingClause = "";
      let stitchedCount = 0;
      let spuriousChunks = 0;
      const sttMsList: number[] = [];
      const vadWaitList: number[] = [];

      for (const chunk of emitted) {
        const prompt = stream.withPrompt
          ? buildPromptForMode(args.promptMode, stream.lang, lastSource)
          : "";
        const { rawText, latencyMs } = await transcribeChunk(
          baseUrl,
          chunk.audio,
          stream.lang,
          prompt,
          args.normalize,
        );
        sttMsList.push(latencyMs);
        vadWaitList.push(chunk.vadWaitMs);
        const cleaned = maybePostCorrect(
          cleanTranscriptText(rawText, stream.lang),
          stream.lang,
          args.postCorrect,
        );
        if (!cleaned) {
          spuriousChunks += 1;
          continue;
        }
        const deduped = pendingClause
          ? `${pendingClause} ${trimBoundaryOverlap(pendingClause, cleaned)}`.trim()
          : trimBoundaryOverlap(lastSource, cleaned);
        lastSource = deduped;
        if (isIncompleteClause(deduped, stream.lang)) {
          pendingClause = deduped;
          stitchedCount += 1;
        } else {
          pendingClause = "";
          published.push(deduped);
        }
      }
      if (pendingClause) published.push(pendingClause);

      const transcript = published.join(" ").trim();
      const scored = scoreErrorRate(stream.reference, transcript, stream.lang);
      const avgVadWaitMs =
        vadWaitList.reduce((a, b) => a + b, 0) /
        Math.max(1, vadWaitList.length);
      const avgSttMs =
        sttMsList.reduce((a, b) => a + b, 0) / Math.max(1, sttMsList.length);

      runResults.push({
        streamId: stream.id,
        lang: stream.lang,
        hangMs,
        chunks: emitted.length,
        spuriousChunks,
        stitchedCount,
        cerOrWer: scored.rate,
        subs: scored.subs,
        dels: scored.dels,
        ins: scored.ins,
        avgVadWaitMs,
        avgSttMs,
        avgPerceivedMs: avgVadWaitMs + avgSttMs,
        transcript,
        reference: stream.reference,
      });
    }

    allResults.push(...runResults);
    const meanErr =
      runResults.reduce((s, r) => s + r.cerOrWer, 0) / runResults.length;
    const meanPerceived =
      runResults.reduce((s, r) => s + r.avgPerceivedMs, 0) / runResults.length;
    console.log(
      `\n=== ${args.preset} | hang=${hangMs}ms start=${args.speechStartProb} cont=${args.speechContProb} pre=${args.preRollFrames} trail=${args.trailingSilenceFrames} (avgErr=${fmtPct(meanErr)}, avgPerceived=${meanPerceived.toFixed(0)}ms) ===`,
    );
    console.log(
      "| Stream | Chunks | Spurious | Stitched | Err | S/D/I | VAD Wait ms | STT ms | Perceived ms |",
    );
    console.log(
      "| --- | ---: | ---: | ---: | ---: | :---: | ---: | ---: | ---: |",
    );
    for (const r of runResults) {
      console.log(
        `| ${r.streamId} | ${r.chunks} | ${r.spuriousChunks} | ${r.stitchedCount} | ${fmtPct(r.cerOrWer)} | ${r.subs}/${r.dels}/${r.ins} | ${r.avgVadWaitMs.toFixed(0)} | ${r.avgSttMs.toFixed(0)} | ${r.avgPerceivedMs.toFixed(0)} |`,
      );
      if (args.showTranscripts) {
        console.log(`  REF: ${r.reference}`);
        console.log(`  HYP: ${r.transcript}`);
      }
    }
  }

  if (args.outPath) {
    await mkdir(dirname(args.outPath), { recursive: true });
    await Bun.write(
      args.outPath,
      `${JSON.stringify({ preset: args.preset, promptMode: args.promptMode, hpf: args.hpf, normalize: args.normalize, postCorrect: args.postCorrect, results: allResults }, null, 2)}\n`,
    );
    console.log(`\nSaved streaming results to ${args.outPath}`);
  }
}

await main();
