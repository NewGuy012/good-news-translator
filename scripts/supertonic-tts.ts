import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { encodeWavMono } from "../src/shared/audio-codec.ts";
import {
  type AudioCodec,
  DEFAULT_SUPERTONIC_VOICE,
  MAX_AUDIO_FRAME_BYTES,
  MAX_FRAME_BYTES,
  MAX_TEXT_LENGTH,
  SUPERTONIC_VOICES,
  type Lang,
  type SupertonicVoiceId,
  isLang,
  isSupertonicVoice,
  readBoundedBody,
} from "../src/shared/protocol.ts";

const HF_BASE = "https://huggingface.co/Supertone/supertonic-3/resolve/main";
const DEFAULT_MODEL_DIR = join(
  homedir(),
  ".cache",
  "good-news-translator",
  "supertonic-3",
);
const DEFAULT_TTS_STEPS = 5;
const DEFAULT_TTS_SPEED = 1.05;
const CHUNK_SILENCE_SECONDS = 0.25;
const TAIL_MARGIN_SECONDS = 0.06;
const ENCODE_TIMEOUT_MS = 10_000;
const MAX_PENDING_JOBS = 4;

const REQUIRED_FILES = [
  "onnx/duration_predictor.onnx",
  "onnx/text_encoder.onnx",
  "onnx/vector_estimator.onnx",
  "onnx/vocoder.onnx",
  "onnx/tts.json",
  "onnx/unicode_indexer.json",
  ...SUPERTONIC_VOICES.map((voice) => `voice_styles/${voice}.json`),
] as const;

const EMOJI_PATTERN =
  /[\u{1F600}-\u{1F64F}\u{1F300}-\u{1F5FF}\u{1F680}-\u{1F6FF}\u{1F700}-\u{1F77F}\u{1F780}-\u{1F7FF}\u{1F800}-\u{1F8FF}\u{1F900}-\u{1F9FF}\u{1FA00}-\u{1FA6F}\u{1FA70}-\u{1FAFF}\u{2600}-\u{26FF}\u{2700}-\u{27BF}\u{1F1E6}-\u{1F1FF}]+/gu;

const TEXT_REPLACEMENTS: ReadonlyArray<[string, string]> = [
  ["–", "-"],
  ["‑", "-"],
  ["—", "-"],
  ["_", " "],
  ["\u201C", '"'],
  ["\u201D", '"'],
  ["\u2018", "'"],
  ["\u2019", "'"],
  ["´", "'"],
  ["`", "'"],
  ["[", " "],
  ["]", " "],
  ["|", " "],
  ["/", " "],
  ["#", " "],
  ["→", " "],
  ["←", " "],
  ["@", " at "],
  ["e.g.,", "for example, "],
  ["i.e.,", "that is, "],
];

const SENTENCE_SPLIT_PATTERN =
  /(?<!Mr\.|Mrs\.|Ms\.|Dr\.|Prof\.|Sr\.|Jr\.|Ph\.D\.|etc\.|e\.g\.|i\.e\.|vs\.|Inc\.|Ltd\.|Co\.|Corp\.|St\.|Ave\.|Blvd\.)(?<!\b[A-Z]\.)(?<=[.!?])\s+/;

export function preprocessSupertonicText(text: string, lang: Lang): string {
  // NFKD is required so Hangul syllables decompose into the Jamo code points indexed by unicode_indexer.json.
  let out = text.normalize("NFKD").replace(EMOJI_PATTERN, "");
  for (const [from, to] of TEXT_REPLACEMENTS) {
    out = out.replaceAll(from, to);
  }
  out = out
    .replace(/[♥☆♡©\\]/g, "")
    .replace(/ ,/g, ",")
    .replace(/ \./g, ".")
    .replace(/ !/g, "!")
    .replace(/ \?/g, "?")
    .replace(/ ;/g, ";")
    .replace(/ :/g, ":")
    .replace(/ '/g, "'")
    .replace(/"{2,}/g, '"')
    .replace(/'{2,}/g, "'")
    .replace(/`{2,}/g, "`")
    .replace(/\s+/g, " ")
    .trim();
  if (!out) return "";
  if (!/[.!?;:,'"')\]{}…。」』】〉》›»]$/.test(out)) {
    out += ".";
  }
  return `<${lang}>${out}</${lang}>`;
}

export function chunkSupertonicText(text: string, lang: Lang): string[] {
  const maxLen = lang === "ko" ? 120 : 300;
  const paragraphs = text
    .trim()
    .split(/\n\s*\n+/)
    .map((p) => p.trim())
    .filter(Boolean);
  const chunks: string[] = [];

  const pushLongSegment = (segment: string): void => {
    const words = segment.split(/\s+/).filter(Boolean);
    let current = "";
    for (const word of words) {
      if (word.length > maxLen) {
        if (current) {
          chunks.push(current);
          current = "";
        }
        for (let i = 0; i < word.length; i += maxLen) {
          chunks.push(word.slice(i, i + maxLen));
        }
      } else if (!current) {
        current = word;
      } else if (current.length + word.length + 1 <= maxLen) {
        current = `${current} ${word}`;
      } else {
        chunks.push(current);
        current = word;
      }
    }
    if (current) chunks.push(current);
  };

  for (const paragraph of paragraphs) {
    const sentences = paragraph
      .split(SENTENCE_SPLIT_PATTERN)
      .map((s) => s.trim())
      .filter(Boolean);
    let current = "";
    for (const sentence of sentences) {
      if (sentence.length > maxLen) {
        if (current) {
          chunks.push(current);
          current = "";
        }
        pushLongSegment(sentence);
      } else if (!current) {
        current = sentence;
      } else if (current.length + sentence.length + 1 <= maxLen) {
        current = `${current} ${sentence}`;
      } else {
        chunks.push(current);
        current = sentence;
      }
    }
    if (current) chunks.push(current);
  }
  return chunks;
}

export interface SpeechRequest {
  input: string;
  voice: SupertonicVoiceId;
  lang: Lang;
  speed: number;
}

export function validateSpeechRequest(body: unknown): SpeechRequest | null {
  if (typeof body !== "object" || body === null) return null;
  const data = body as Record<string, unknown>;
  if (typeof data.input !== "string") return null;
  const input = data.input.trim();
  if (!input || input.length > MAX_TEXT_LENGTH) return null;

  const voice =
    data.voice === undefined ? DEFAULT_SUPERTONIC_VOICE : data.voice;
  if (!isSupertonicVoice(voice)) return null;

  const lang = data.lang === undefined ? "en" : data.lang;
  if (!isLang(lang)) return null;

  let speed = DEFAULT_TTS_SPEED;
  if (data.speed !== undefined) {
    if (typeof data.speed !== "number" || !Number.isFinite(data.speed)) {
      return null;
    }
    speed = Math.min(1.5, Math.max(0.75, data.speed));
  }
  return { input, voice, lang, speed };
}

export function downsampleLinear(
  samples: Float32Array,
  fromRate: number,
  toRate: number,
): Float32Array {
  if (fromRate === toRate || samples.length === 0) return samples;
  const ratio = fromRate / toRate;
  const outLen = Math.max(1, Math.floor(samples.length / ratio));
  const out = new Float32Array(outLen);
  for (let i = 0; i < outLen; i++) {
    const srcIdx = i * ratio;
    const left = Math.floor(srcIdx);
    const right = Math.min(samples.length - 1, left + 1);
    const frac = srcIdx - left;
    out[i] = samples[left] * (1 - frac) + samples[right] * frac;
  }
  return out;
}

interface TtsConfig {
  ae: { sample_rate: number; base_chunk_size: number };
  ttl: { chunk_compress_factor: number; latent_dim: number };
}

interface VoiceStyleJson {
  style_ttl: { dims: number[]; data: unknown[] };
  style_dp: { dims: number[]; data: unknown[] };
}

type OrtModule = typeof import("onnxruntime-node");
type OrtTensor = import("onnxruntime-node").Tensor;

function disposeOrtTensor(tensor: OrtTensor | undefined): void {
  if (tensor && typeof tensor.dispose === "function") {
    tensor.dispose();
  }
}

async function ensureModelFiles(
  modelDir: string,
  offline: boolean,
): Promise<void> {
  const missing = REQUIRED_FILES.filter(
    (rel) => !existsSync(join(modelDir, rel)),
  );
  if (missing.length === 0) return;
  if (offline) {
    throw new Error(
      `OFFLINE=1 set, but Supertonic 3 files are missing in ${modelDir}: ${missing.slice(0, 3).join(", ")}${missing.length > 3 ? ` (+${missing.length - 3} more)` : ""}`,
    );
  }
  console.log(
    `Downloading from huggingface.co/Supertone/supertonic-3 (${missing.length} files)…`,
  );
  for (const rel of missing) {
    const dest = join(modelDir, rel);
    const tmp = `${dest}.tmp`;
    mkdirSync(dirname(dest), { recursive: true });
    const res = await fetch(`${HF_BASE}/${rel}`, {
      signal: AbortSignal.timeout(5 * 60_000),
    });
    if (!res.ok) {
      throw new Error(
        `Failed to download ${rel} from Hugging Face (HTTP ${res.status}).`,
      );
    }
    try {
      await Bun.write(tmp, res);
      renameSync(tmp, dest);
    } catch (err) {
      rmSync(tmp, { force: true });
      throw err;
    }
  }
  console.log("Loading model…");
}

interface EncodedSpeechClip {
  bytes: Uint8Array<ArrayBuffer>;
  codec: AudioCodec;
  contentType: string;
}

async function runEncoderToMp4(
  cmd: string[],
  outPath: string,
  stdin: "ignore" | Uint8Array,
): Promise<Uint8Array<ArrayBuffer> | null> {
  const proc = Bun.spawn(cmd, { stdin, stdout: "ignore", stderr: "ignore" });
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    proc.kill("SIGKILL");
  }, ENCODE_TIMEOUT_MS);
  try {
    const exitCode = await proc.exited;
    if (timedOut || exitCode !== 0 || !existsSync(outPath)) return null;
    const m4a = new Uint8Array(await Bun.file(outPath).arrayBuffer());
    return m4a.byteLength > 0 && m4a.byteLength <= MAX_AUDIO_FRAME_BYTES
      ? m4a
      : null;
  } finally {
    clearTimeout(timer);
  }
}

async function encodeSpeechClip(
  samples: Float32Array,
  sampleRate: number,
): Promise<EncodedSpeechClip> {
  const wav = encodeWavMono(samples, sampleRate);
  const useAfconvert =
    process.platform === "darwin" && existsSync("/usr/bin/afconvert");
  const ffmpegBin = useAfconvert ? null : Bun.which("ffmpeg");
  if (useAfconvert || ffmpegBin) {
    const dir = mkdtempSync(join(tmpdir(), "gnt-tts-"));
    try {
      const outPath = join(dir, "out.m4a");
      let m4a: Uint8Array<ArrayBuffer> | null;
      if (useAfconvert) {
        const inPath = join(dir, "in.wav");
        await Bun.write(inPath, new Uint8Array(wav));
        m4a = await runEncoderToMp4(
          [
            "/usr/bin/afconvert",
            "-f",
            "m4af",
            "-d",
            "aac@24000",
            "-b",
            "32000",
            inPath,
            outPath,
          ],
          outPath,
          "ignore",
        );
      } else {
        m4a = await runEncoderToMp4(
          [
            ffmpegBin!,
            "-loglevel",
            "error",
            "-y",
            "-i",
            "pipe:0",
            "-ac",
            "1",
            "-ar",
            "24000",
            "-c:a",
            "aac",
            "-b:a",
            "32k",
            "-movflags",
            "+frag_keyframe+empty_moov+default_base_moof",
            "-f",
            "mp4",
            outPath,
          ],
          outPath,
          new Uint8Array(wav),
        );
      }
      if (m4a) {
        return { bytes: m4a, codec: "mp4", contentType: "audio/mp4" };
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  const wav16k = encodeWavMono(
    downsampleLinear(samples, sampleRate, 16_000),
    16_000,
  );
  return {
    bytes: new Uint8Array(wav16k),
    codec: "wav",
    contentType: "audio/wav",
  };
}

export interface SupertonicEngine {
  sampleRate: number;
  synthesize: (req: SpeechRequest) => Promise<Float32Array>;
}

async function loadSupertonicEngine(
  modelDir: string,
  steps: number,
): Promise<SupertonicEngine> {
  const ort: OrtModule = await import("onnxruntime-node");
  const onnxDir = join(modelDir, "onnx");
  const cfg = JSON.parse(
    readFileSync(join(onnxDir, "tts.json"), "utf8"),
  ) as TtsConfig;
  const indexer = JSON.parse(
    readFileSync(join(onnxDir, "unicode_indexer.json"), "utf8"),
  ) as number[];

  const sessionOpts = { executionProviders: ["cpu"] as string[] };
  const [dpOrt, textEncOrt, vectorEstOrt, vocoderOrt] = await Promise.all([
    ort.InferenceSession.create(
      join(onnxDir, "duration_predictor.onnx"),
      sessionOpts,
    ),
    ort.InferenceSession.create(
      join(onnxDir, "text_encoder.onnx"),
      sessionOpts,
    ),
    ort.InferenceSession.create(
      join(onnxDir, "vector_estimator.onnx"),
      sessionOpts,
    ),
    ort.InferenceSession.create(join(onnxDir, "vocoder.onnx"), sessionOpts),
  ]);

  const sampleRate = cfg.ae.sample_rate;
  const baseChunkSize = cfg.ae.base_chunk_size;
  const chunkCompressFactor = cfg.ttl.chunk_compress_factor;
  const ldim = cfg.ttl.latent_dim;
  const latentDim = ldim * chunkCompressFactor;
  const latentStride = baseChunkSize * chunkCompressFactor;
  const totalStepTensor = new ort.Tensor(
    "float32",
    Float32Array.from([steps]),
    [1],
  );

  const styleCache = new Map<
    SupertonicVoiceId,
    { ttl: OrtTensor; dp: OrtTensor }
  >();
  function getStyle(voice: SupertonicVoiceId) {
    const cached = styleCache.get(voice);
    if (cached) return cached;
    const raw = JSON.parse(
      readFileSync(join(modelDir, "voice_styles", `${voice}.json`), "utf8"),
    ) as VoiceStyleJson;
    const ttlFlat = Float32Array.from(
      raw.style_ttl.data.flat(Infinity) as number[],
    );
    const dpFlat = Float32Array.from(
      raw.style_dp.data.flat(Infinity) as number[],
    );
    const loaded = {
      ttl: new ort.Tensor("float32", ttlFlat, raw.style_ttl.dims),
      dp: new ort.Tensor("float32", dpFlat, raw.style_dp.dims),
    };
    styleCache.set(voice, loaded);
    return loaded;
  }

  async function inferChunk(
    chunkText: string,
    lang: Lang,
    voice: SupertonicVoiceId,
    speed: number,
  ): Promise<Float32Array> {
    const processed = preprocessSupertonicText(chunkText, lang);
    if (!processed) return new Float32Array(0);

    const ids: number[] = [];
    for (const ch of processed) {
      const cp = ch.codePointAt(0);
      if (cp === undefined || cp >= indexer.length) continue;
      const mapped = indexer[cp];
      if (typeof mapped === "number" && mapped >= 0) ids.push(mapped);
    }
    if (ids.length === 0) return new Float32Array(0);

    const style = getStyle(voice);
    const textLen = ids.length;
    const textIdsTensor = new ort.Tensor(
      "int64",
      BigInt64Array.from(ids, (v) => BigInt(v)),
      [1, textLen],
    );
    const textMaskData = new Float32Array(textLen);
    textMaskData.fill(1);
    const textMaskTensor = new ort.Tensor("float32", textMaskData, [
      1,
      1,
      textLen,
    ]);

    let textEmbTensor: OrtTensor | undefined;
    let latentMaskTensor: OrtTensor | undefined;
    let latentTensor: OrtTensor | undefined;
    try {
      const dpRes = await dpOrt.run({
        text_ids: textIdsTensor,
        style_dp: style.dp,
        text_mask: textMaskTensor,
      });
      const rawDur = Number(dpRes.duration.data[0] ?? 0.5);
      disposeOrtTensor(dpRes.duration);
      const dur = Math.max(0.15, rawDur / speed);

      const textEncRes = await textEncOrt.run({
        text_ids: textIdsTensor,
        style_ttl: style.ttl,
        text_mask: textMaskTensor,
      });
      textEmbTensor = textEncRes.text_emb;

      const wavLen = Math.floor(dur * sampleRate);
      const latentLen = Math.max(
        1,
        Math.floor((wavLen + latentStride - 1) / latentStride),
      );
      const maskData = new Float32Array(latentLen);
      maskData.fill(1);
      latentMaskTensor = new ort.Tensor("float32", maskData, [1, 1, latentLen]);

      const noise = new Float32Array(latentDim * latentLen);
      for (let i = 0; i < noise.length; i++) {
        const u1 = Math.max(1e-10, Math.random());
        const u2 = Math.random();
        noise[i] = Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
      }
      let currentLatent: OrtTensor = new ort.Tensor("float32", noise, [
        1,
        latentDim,
        latentLen,
      ]);
      latentTensor = currentLatent;

      for (let step = 0; step < steps; step++) {
        const currentStepTensor = new ort.Tensor(
          "float32",
          Float32Array.from([step]),
          [1],
        );
        try {
          const estRes = (await vectorEstOrt.run({
            noisy_latent: currentLatent,
            text_emb: textEmbTensor,
            style_ttl: style.ttl,
            text_mask: textMaskTensor,
            latent_mask: latentMaskTensor,
            total_step: totalStepTensor,
            current_step: currentStepTensor,
          })) as Record<string, OrtTensor>;
          const nextLatent = estRes.denoised_latent;
          disposeOrtTensor(currentLatent);
          currentLatent = nextLatent;
          latentTensor = currentLatent;
        } finally {
          disposeOrtTensor(currentStepTensor);
        }
      }

      const vocRes = await vocoderOrt.run({ latent: currentLatent });
      const wavData = vocRes.wav_tts.data as Float32Array;
      const keepLen = Math.min(
        wavData.length,
        Math.max(1, wavLen + Math.floor(TAIL_MARGIN_SECONDS * sampleRate)),
      );
      const out = wavData.slice(0, keepLen);
      disposeOrtTensor(vocRes.wav_tts);
      return out;
    } finally {
      disposeOrtTensor(textIdsTensor);
      disposeOrtTensor(textMaskTensor);
      disposeOrtTensor(textEmbTensor);
      disposeOrtTensor(latentMaskTensor);
      disposeOrtTensor(latentTensor);
    }
  }

  return {
    sampleRate,
    synthesize: async (req) => {
      const chunks = chunkSupertonicText(req.input, req.lang);
      if (chunks.length === 0) return new Float32Array(0);
      const parts: Float32Array[] = [];
      let totalSamples = 0;
      const silenceLen = Math.floor(CHUNK_SILENCE_SECONDS * sampleRate);
      for (let i = 0; i < chunks.length; i++) {
        const wav = await inferChunk(chunks[i], req.lang, req.voice, req.speed);
        if (wav.length === 0) continue;
        if (parts.length > 0) {
          parts.push(new Float32Array(silenceLen));
          totalSamples += silenceLen;
        }
        parts.push(wav);
        totalSamples += wav.length;
      }
      if (parts.length === 1) return parts[0];
      const merged = new Float32Array(totalSamples);
      let offset = 0;
      for (const part of parts) {
        merged.set(part, offset);
        offset += part.length;
      }
      return merged;
    },
  };
}

const parseEnvFlag = (raw: string | undefined): boolean =>
  /^(?:1|true)$/i.test(raw?.trim() ?? "");

export function createSupertonicHandler(
  getEngine: () => SupertonicEngine | null,
  options?: {
    maxPending?: number;
    encodeClip?: (
      samples: Float32Array,
      sampleRate: number,
    ) => Promise<EncodedSpeechClip>;
  },
): (req: Request) => Promise<Response> {
  const maxPending = options?.maxPending ?? MAX_PENDING_JOBS;
  const encodeClip = options?.encodeClip ?? encodeSpeechClip;
  let queue: Promise<void> = Promise.resolve();
  let pendingJobs = 0;

  return async function handleRequest(req: Request): Promise<Response> {
    const url = new URL(req.url);
    const engine = getEngine();
    if (req.method === "GET" && url.pathname === "/health") {
      return engine
        ? Response.json({ ok: true })
        : Response.json({ error: "Loading model…" }, { status: 503 });
    }
    if (req.method === "GET" && url.pathname === "/v1/models") {
      if (!engine) {
        return Response.json(
          { error: { message: "Loading model…" } },
          { status: 503 },
        );
      }
      return Response.json({
        data: [{ id: "supertonic-3", voices: [...SUPERTONIC_VOICES] }],
      });
    }
    if (req.method === "POST" && url.pathname === "/v1/audio/speech") {
      if (!engine) {
        return Response.json(
          { error: { message: "Loading model…" } },
          { status: 503 },
        );
      }
      let rawText: string | null;
      try {
        rawText = await readBoundedBody(req, MAX_FRAME_BYTES);
      } catch (err) {
        if (req.signal.aborted) return new Response(null, { status: 499 });
        throw err;
      }
      if (rawText === null) {
        return Response.json(
          { error: { message: "Request body too large." } },
          { status: 413 },
        );
      }
      let body: unknown;
      try {
        body = JSON.parse(rawText);
      } catch {
        return Response.json(
          { error: { message: "Invalid JSON body." } },
          { status: 400 },
        );
      }
      const parsed = validateSpeechRequest(body);
      if (!parsed) {
        return Response.json(
          { error: { message: "Invalid speech request payload." } },
          { status: 400 },
        );
      }
      if (req.signal.aborted) {
        return new Response(null, { status: 499 });
      }
      if (pendingJobs >= maxPending) {
        return Response.json(
          { error: { message: "TTS queue full." } },
          { status: 429, headers: { "retry-after": "1" } },
        );
      }
      pendingJobs += 1;
      const activeEngine = engine;
      const job = queue.then(async () => {
        try {
          if (req.signal.aborted) {
            return new Response(null, { status: 499 });
          }
          const samples = await activeEngine.synthesize(parsed);
          if (req.signal.aborted) {
            return new Response(null, { status: 499 });
          }
          if (samples.length === 0) {
            return Response.json(
              { error: { message: "Empty audio output." } },
              { status: 422 },
            );
          }
          const clip = await encodeClip(samples, activeEngine.sampleRate);
          if (clip.bytes.byteLength > MAX_AUDIO_FRAME_BYTES) {
            return Response.json(
              {
                error: { message: "Synthesized clip exceeds frame limit." },
              },
              { status: 413 },
            );
          }
          return new Response(clip.bytes, {
            status: 200,
            headers: {
              "content-type": clip.contentType,
              "cache-control": "no-store",
            },
          });
        } finally {
          pendingJobs -= 1;
        }
      });
      queue = job.then(
        () => undefined,
        () => undefined,
      );
      try {
        return await job;
      } catch (err) {
        if (req.signal.aborted) return new Response(null, { status: 499 });
        const msg = err instanceof Error ? err.message : String(err);
        console.error(`[TTS] synthesis error: ${msg}`);
        return Response.json({ error: { message: msg } }, { status: 500 });
      }
    }
    return Response.json({ error: { message: "Not found." } }, { status: 404 });
  };
}

async function main(): Promise<void> {
  const port = Number(process.env.TTS_PORT?.trim() || "8082");
  if (!Number.isInteger(port) || port < 1 || port > 65_535) {
    console.error(`Invalid TTS_PORT "${process.env.TTS_PORT}".`);
    process.exit(1);
  }
  const steps = Number(
    process.env.TTS_STEPS?.trim() || String(DEFAULT_TTS_STEPS),
  );
  if (!Number.isInteger(steps) || steps < 1 || steps > 20) {
    console.error(
      `Invalid TTS_STEPS "${process.env.TTS_STEPS}". Expected 1–20.`,
    );
    process.exit(1);
  }
  const modelDir = process.env.TTS_MODEL_DIR?.trim() || DEFAULT_MODEL_DIR;
  const offline = parseEnvFlag(process.env.OFFLINE);

  let engine: SupertonicEngine | null = null;
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port,
    idleTimeout: 30,
    fetch: createSupertonicHandler(() => engine),
  });

  const shutdown = (): void => {
    void server.stop(true);
    process.exit(0);
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);

  try {
    await ensureModelFiles(modelDir, offline);
    engine = await loadSupertonicEngine(modelDir, steps);
    console.log(
      `Supertonic 3 ready on http://127.0.0.1:${port} (CPU, steps=${steps})`,
    );
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error(`[TTS] startup failed: ${msg}`);
    void server.stop(true);
    process.exit(1);
  }
}

if (import.meta.main) {
  await main();
}
