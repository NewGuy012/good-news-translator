import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
} from "node:fs";
import { availableParallelism, homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { downsampleLinear, encodeWavMono } from "../src/shared/audio-codec.ts";
import {
  type AudioCodec,
  DEFAULT_SUPERTONIC_VOICE,
  MAX_AUDIO_FRAME_BYTES,
  MAX_FRAME_BYTES,
  MAX_TEXT_LENGTH,
  SUPERTONIC_VOICES,
  isLang,
  isSupertonicVoice,
  readBoundedBody,
} from "../src/shared/protocol.ts";
import {
  DEFAULT_TTS_SPEED,
  DEFAULT_TTS_STEPS,
  SUPERTONIC_HF_BASE,
  SUPERTONIC_REQUIRED_FILES,
  type SupertonicConfig,
  type SupertonicEngine,
  type SupertonicSpeechRequest,
  type SupertonicVoiceStyleJson,
  chunkSupertonicText,
  createSupertonicEngine,
  preprocessSupertonicText,
} from "../src/shared/supertonic.ts";

export {
  chunkSupertonicText,
  downsampleLinear,
  preprocessSupertonicText,
  type SupertonicEngine,
};

const DEFAULT_MODEL_DIR = join(
  homedir(),
  ".cache",
  "good-news-translator",
  "supertonic-3",
);
const ENCODE_TIMEOUT_MS = 10_000;
const MAX_PENDING_JOBS = 4;

type TtsDeviceMode = "auto" | "gpu" | "cpu";
export type TtsBackend = "gpu" | "cpu";

export function validateSpeechRequest(
  body: unknown,
): SupertonicSpeechRequest | null {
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

type OrtModule = typeof import("onnxruntime-node");

async function ensureModelFiles(
  modelDir: string,
  offline: boolean,
): Promise<void> {
  const missing = SUPERTONIC_REQUIRED_FILES.filter(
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
    const res = await fetch(`${SUPERTONIC_HF_BASE}/${rel}`, {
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

async function loadSupertonicEngine(
  modelDir: string,
  steps: number,
  device: TtsDeviceMode,
): Promise<{ engine: SupertonicEngine; backend: TtsBackend }> {
  const ort: OrtModule = await import("onnxruntime-node");
  const onnxDir = join(modelDir, "onnx");
  const config = JSON.parse(
    readFileSync(join(onnxDir, "tts.json"), "utf8"),
  ) as SupertonicConfig;
  const indexer = JSON.parse(
    readFileSync(join(onnxDir, "unicode_indexer.json"), "utf8"),
  ) as number[];

  // Cap CPU intra-op threads at 4 (avoids E-core contention on hybrid CPUs) and keep tiny models off GPU.
  const cpuThreads = Math.min(4, Math.max(1, availableParallelism()));
  const cpuOpts = {
    executionProviders: ["cpu"] as string[],
    intraOpNumThreads: cpuThreads,
    interOpNumThreads: 1,
  };

  let backend: TtsBackend = "cpu";
  const createVectorEst = async () => {
    if (device === "cpu") {
      return ort.InferenceSession.create(
        join(onnxDir, "vector_estimator.onnx"),
        cpuOpts,
      );
    }
    try {
      const session = await ort.InferenceSession.create(
        join(onnxDir, "vector_estimator.onnx"),
        { executionProviders: ["webgpu", "cpu"] },
      );
      backend = "gpu";
      return session;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.warn(
        `[TTS] WebGPU unavailable for vector_estimator (${msg}); falling back to CPU.`,
      );
      return ort.InferenceSession.create(
        join(onnxDir, "vector_estimator.onnx"),
        cpuOpts,
      );
    }
  };

  const [dp, textEnc, vectorEst, vocoder] = await Promise.all([
    ort.InferenceSession.create(
      join(onnxDir, "duration_predictor.onnx"),
      cpuOpts,
    ),
    ort.InferenceSession.create(join(onnxDir, "text_encoder.onnx"), cpuOpts),
    createVectorEst(),
    ort.InferenceSession.create(join(onnxDir, "vocoder.onnx"), cpuOpts),
  ]);

  const engine = createSupertonicEngine<import("onnxruntime-node").Tensor>({
    Tensor: ort.Tensor,
    sessions: { dp, textEnc, vectorEst, vocoder },
    config,
    indexer,
    loadVoiceStyle: (voice) =>
      Promise.resolve(
        JSON.parse(
          readFileSync(join(modelDir, "voice_styles", `${voice}.json`), "utf8"),
        ) as SupertonicVoiceStyleJson,
      ),
    steps,
  });
  await engine.warmup();
  return { engine, backend };
}

const parseEnvFlag = (raw: string | undefined): boolean =>
  /^(?:1|true)$/i.test(raw?.trim() ?? "");

function parseTtsDevice(raw: string | undefined): TtsDeviceMode {
  const normalized = raw?.trim().toLowerCase() || "auto";
  if (normalized === "auto" || normalized === "gpu" || normalized === "cpu") {
    return normalized;
  }
  console.error(`Invalid TTS_DEVICE "${raw}". Expected auto, gpu, or cpu.`);
  process.exit(1);
}

export function createSupertonicHandler(
  getEngine: () => Pick<SupertonicEngine, "sampleRate" | "synthesize"> | null,
  options?: {
    maxPending?: number;
    getBackend?: () => TtsBackend;
    encodeClip?: (
      samples: Float32Array,
      sampleRate: number,
    ) => Promise<EncodedSpeechClip>;
  },
): (req: Request) => Promise<Response> {
  const maxPending = options?.maxPending ?? MAX_PENDING_JOBS;
  const encodeClip = options?.encodeClip ?? encodeSpeechClip;
  let synthQueue: Promise<void> = Promise.resolve();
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
        data: [
          {
            id: "supertonic-3",
            voices: [...SUPERTONIC_VOICES],
            ...(options?.getBackend ? { backend: options.getBackend() } : {}),
          },
        ],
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
      // Serialize ONNX inference only so audio encoding overlaps with the next sentence.
      const prevTurn = synthQueue;
      let releaseTurn!: () => void;
      synthQueue = new Promise<void>((resolve) => {
        releaseTurn = resolve;
      });
      const job = (async () => {
        let samples: Float32Array;
        try {
          await prevTurn;
          if (req.signal.aborted) {
            return new Response(null, { status: 499 });
          }
          samples = await activeEngine.synthesize(parsed);
        } finally {
          releaseTurn();
        }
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
      })().finally(() => {
        pendingJobs -= 1;
      });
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
  const device = parseTtsDevice(process.env.TTS_DEVICE);
  const modelDir = process.env.TTS_MODEL_DIR?.trim() || DEFAULT_MODEL_DIR;
  const offline = parseEnvFlag(process.env.OFFLINE);

  let engine: SupertonicEngine | null = null;
  let backend: TtsBackend = "cpu";
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port,
    idleTimeout: 30,
    fetch: createSupertonicHandler(() => engine, {
      getBackend: () => backend,
    }),
  });

  const shutdown = (): void => {
    void server.stop(true);
    process.exit(0);
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);

  try {
    await ensureModelFiles(modelDir, offline);
    const loaded = await loadSupertonicEngine(modelDir, steps, device);
    backend = loaded.backend;
    engine = loaded.engine;
    const label = backend === "gpu" ? "hybrid WebGPU" : "CPU";
    console.log(
      `Supertonic 3 ready on http://127.0.0.1:${port} (${label}, steps=${steps})`,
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
