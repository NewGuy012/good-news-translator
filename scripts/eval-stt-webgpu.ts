import { existsSync } from "node:fs";
import { mkdir, rm } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import {
  applyHighPass85Hz,
  cleanTranscriptText,
  normalizeAudioForStt,
} from "../src/shared/ai.ts";
import { encodeWavMono } from "../src/shared/audio-codec.ts";
import {
  type AudioSample,
  DEFAULT_CACHE_DIR,
  type EvalResultItem,
  type EvalSummary,
  type Profile,
  type PromptMode,
  SAMPLE_RATE,
  type SuiteFilter,
  buildPromptForMode,
  buildSummary,
  hasSentenceEndingPunct,
  matchExpectedTerm,
  maybePostCorrect,
  prepareDataset,
  printSummary,
  readWavSamples,
  scoreErrorRate,
} from "./eval-stt-lib.ts";

const EDGE_BIN =
  "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge";
const PROFILE_DIR = join(
  homedir(),
  ".cache",
  "good-news-translator",
  "webgpu-eval-profile",
);

function parseArgs(argv: string[]) {
  let preset = "webgpu-whisper-turbo";
  let modelId = "onnx-community/whisper-large-v3-turbo";
  let encoderDtype = "fp16";
  let decoderDtype = "q4f16";
  let uniformDtype = "";
  let promptMode: PromptMode = "app";
  let profile: Profile = "fast";
  let suite: SuiteFilter = "all";
  let cacheDir = DEFAULT_CACHE_DIR;
  let outPath = "";
  let hpf = false;
  let normalize = false;
  let postCorrect = false;
  let showAll = false;
  let headless = false;

  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--preset" && argv[i + 1]) preset = argv[++i];
    else if (a === "--model" && argv[i + 1]) modelId = argv[++i];
    else if (a === "--encoder-dtype" && argv[i + 1]) encoderDtype = argv[++i];
    else if (a === "--decoder-dtype" && argv[i + 1]) decoderDtype = argv[++i];
    else if (a === "--dtype" && argv[i + 1]) uniformDtype = argv[++i];
    else if (a === "--prompt-mode" && argv[i + 1]) {
      promptMode = argv[++i] as PromptMode;
    } else if (a === "--profile" && argv[i + 1]) {
      profile = argv[++i] === "full" ? "full" : "fast";
    } else if (a === "--suite" && argv[i + 1]) suite = argv[++i] as SuiteFilter;
    else if (a === "--cache-dir" && argv[i + 1]) cacheDir = argv[++i];
    else if (a === "--out" && argv[i + 1]) outPath = argv[++i];
    else if (a === "--hpf") hpf = true;
    else if (a === "--normalize") normalize = true;
    else if (a === "--post-correct") postCorrect = true;
    else if (a === "--show-all") showAll = true;
    else if (a === "--headless") headless = true;
  }
  return {
    preset,
    modelId,
    encoderDtype,
    decoderDtype,
    uniformDtype,
    promptMode,
    profile,
    suite,
    cacheDir,
    outPath,
    hpf,
    normalize,
    postCorrect,
    showAll,
    headless,
  };
}

function buildBrowserHarnessSource(transformersEntry: string): string {
  return `
import { env, pipeline } from ${JSON.stringify(transformersEntry)};

env.allowLocalModels = false;
env.useBrowserCache = true;

const WHISPER_MAX_AUDIO_SAMPLES = 16000 * 30;
const WHISPER_MAX_PROMPT_TOKENS = 160;
const WHISPER_DEFAULT_MAX_TARGET = 448;
const WHISPER_MAX_NEW_TOKENS = 224;

function decodeWav16k(buf) {
  const view = new DataView(buf);
  let offset = 12;
  let dataOffset = 44;
  let dataBytes = Math.max(0, buf.byteLength - 44);
  while (offset + 8 <= buf.byteLength) {
    const id = String.fromCharCode(
      view.getUint8(offset), view.getUint8(offset + 1),
      view.getUint8(offset + 2), view.getUint8(offset + 3),
    );
    const size = view.getUint32(offset + 4, true);
    if (id === "data") {
      dataOffset = offset + 8;
      dataBytes = Math.min(size, buf.byteLength - dataOffset);
      break;
    }
    offset += 8 + size + (size % 2);
  }
  const n = Math.floor(dataBytes / 2);
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) out[i] = view.getInt16(dataOffset + i * 2, true) / 32768;
  return out;
}

async function transcribeWhisperWithPrompt(asr, audio, srcLang, prompt) {
  const trimmedPrompt = prompt.trim();
  if (!trimmedPrompt || audio.length > WHISPER_MAX_AUDIO_SAMPLES) return null;
  const genConfig = asr.model.generation_config;
  const tokenizer = asr.tokenizer;
  if (!genConfig || !tokenizer?.convert_tokens_to_ids || !tokenizer?.encode) return null;
  const startOfPrev = tokenizer.convert_tokens_to_ids("<|startofprev|>");
  const startOfTranscript = genConfig.decoder_start_token_id;
  const langId = genConfig.lang_to_id?.[\`<|\${srcLang}|>\`];
  const taskId = genConfig.task_to_id?.transcribe;
  const noTimestampsId = genConfig.no_timestamps_token_id;
  if ([startOfPrev, startOfTranscript, langId, taskId, noTimestampsId].some((x) => typeof x !== "number")) return null;

  let promptSlice = trimmedPrompt;
  let promptIds = tokenizer.encode(promptSlice, { add_special_tokens: false });
  while (promptIds.length > WHISPER_MAX_PROMPT_TOKENS && promptSlice.length > 1) {
    const ratio = WHISPER_MAX_PROMPT_TOKENS / promptIds.length;
    const targetLen = Math.max(1, Math.min(promptSlice.length - 1, Math.floor(promptSlice.length * ratio * 0.95)));
    const cut = promptSlice.slice(-targetLen);
    const spaceIdx = cut.indexOf(" ");
    promptSlice = spaceIdx > 0 && spaceIdx < cut.length - 4 ? cut.slice(spaceIdx + 1).trim() : cut.trim();
    if (!promptSlice) break;
    promptIds = tokenizer.encode(promptSlice, { add_special_tokens: false });
  }
  if (promptIds.length === 0 || promptIds.length > WHISPER_MAX_PROMPT_TOKENS) return null;

  const initTokens = [startOfPrev, ...promptIds, startOfTranscript, langId, taskId, noTimestampsId];
  const maxTarget = genConfig.max_length ?? WHISPER_DEFAULT_MAX_TARGET;
  const maxNewTokens = Math.min(WHISPER_MAX_NEW_TOKENS, Math.max(32, maxTarget - initTokens.length));
  const features = await asr.processor(audio);
  let outTensor = null;
  try {
    outTensor = await asr.model.generate({
      inputs: features.input_features,
      decoder_input_ids: initTokens,
      max_new_tokens: maxNewTokens,
      return_timestamps: false,
    });
    const rows = outTensor.tolist();
    const seq = Array.isArray(rows) ? (Array.isArray(rows[0]) ? rows[0] : rows) : [];
    const genIds = seq.slice(initTokens.length).filter((id) => typeof id === "number" || typeof id === "bigint");
    return tokenizer.decode(genIds, { skip_special_tokens: true }).trim();
  } finally {
    outTensor?.dispose?.();
    features.input_features?.dispose?.();
  }
}

async function log(msg) {
  console.log("[eval-webgpu] " + msg);
  await fetch("/log", { method: "POST", body: msg }).catch(() => {});
}

async function run() {
  try {
    const cfg = await (await fetch("/config.json")).json();
    const manifest = await (await fetch("/manifest.json")).json();

    let shaderF16 = false;
    if (navigator.gpu) {
      const adapter = await navigator.gpu.requestAdapter();
      shaderF16 = Boolean(adapter?.features?.has("shader-f16"));
      await log("WebGPU adapter ready, shader-f16=" + shaderF16);
    } else {
      throw new Error("navigator.gpu unavailable in Edge");
    }

    const dtype = cfg.uniformDtype
      ? cfg.uniformDtype
      : { encoder_model: cfg.encoderDtype, decoder_model_merged: cfg.decoderDtype };
    await log("Loading " + cfg.modelId + " dtype=" + JSON.stringify(dtype));

    const tLoad0 = performance.now();
    const asr = await pipeline("automatic-speech-recognition", cfg.modelId, {
      device: "webgpu",
      dtype,
    });
    const loadMs = performance.now() - tLoad0;
    const isWhisper = cfg.modelId.toLowerCase().includes("whisper");
    const isLiteWhisper = cfg.modelId.toLowerCase().includes("lite-whisper");
    if (isLiteWhisper && asr.model?.generation_config) {
      asr.model.generation_config.is_multilingual = true;
    }

    await log("Model loaded in " + (loadMs / 1000).toFixed(1) + "s. Warming up...");
    const tWarm0 = performance.now();
    await asr(new Float32Array(8000), {
      ...(isWhisper
        ? { task: "transcribe", language: "korean", ...(isLiteWhisper ? { is_multilingual: true } : {}) }
        : { language: "ko" }),
      max_new_tokens: 4,
    }).catch(() => {});
    const warmupMs = performance.now() - tWarm0;
    await log("Warmup finished in " + warmupMs.toFixed(0) + "ms. Evaluating " + manifest.length + " clips...");

    const results = [];
    for (let i = 0; i < manifest.length; i++) {
      const item = manifest[i];
      const wavBuf = await (await fetch("/wav/" + encodeURIComponent(item.id))).arrayBuffer();
      const audio = decodeWav16k(wavBuf);
      const t0 = performance.now();
      let rawText = "";
      if (isWhisper && item.prompt) {
        const prompted = await transcribeWhisperWithPrompt(asr, audio, item.lang, item.prompt).catch(() => null);
        if (prompted !== null) {
          rawText = prompted;
        } else {
          const out = await asr(audio, {
            task: "transcribe",
            language: item.lang === "ko" ? "korean" : "english",
            ...(isLiteWhisper ? { is_multilingual: true } : {}),
          });
          rawText = (Array.isArray(out) ? out.map((x) => x.text || "").join(" ") : out?.text || "").trim();
        }
      } else {
        const opts = isWhisper
          ? {
              task: "transcribe",
              language: item.lang === "ko" ? "korean" : "english",
              ...(isLiteWhisper ? { is_multilingual: true } : {}),
            }
          : { language: item.lang, max_new_tokens: 256 };
        const out = await asr(audio, opts);
        rawText = (Array.isArray(out) ? out.map((x) => x.text || "").join(" ") : out?.text || "").trim();
      }
      const latencyMs = performance.now() - t0;
      results.push({ id: item.id, rawText, latencyMs });
      if ((i + 1) % 10 === 0 || i + 1 === manifest.length) {
        await log("Progress " + (i + 1) + "/" + manifest.length + " (last=" + item.id + " " + latencyMs.toFixed(0) + "ms)");
      }
    }

    await asr.dispose?.().catch(() => {});
    await fetch("/report", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ok: true, shaderF16, loadMs, warmupMs, results }),
    });
  } catch (err) {
    await fetch("/report", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ok: false, error: err?.stack || String(err) }),
    });
  }
}

void run();
`;
}

async function main(): Promise<void> {
  const args = parseArgs(Bun.argv.slice(2));
  if (!existsSync(EDGE_BIN)) {
    console.error(`Microsoft Edge not found at ${EDGE_BIN}.`);
    process.exit(1);
  }

  const allSamples = await prepareDataset(args.cacheDir, false);
  const selected = allSamples.filter(
    (s) =>
      (args.suite === "all" || s.suite === args.suite) &&
      (args.profile === "full" || s.fast === true),
  );
  if (selected.length === 0) {
    console.error(
      `No samples matched suite="${args.suite}" profile="${args.profile}".`,
    );
    process.exit(1);
  }

  // Bundle browser harness dynamically into a temp file.
  const tmpDir = join(
    homedir(),
    ".cache",
    "good-news-translator",
    "webgpu-eval-build",
  );
  await mkdir(tmpDir, { recursive: true });
  await mkdir(PROFILE_DIR, { recursive: true });
  const entryPath = join(tmpDir, "runner.js");
  const transformersEntry = join(
    process.cwd(),
    "node_modules",
    "@huggingface",
    "transformers",
    "dist",
    "transformers.web.js",
  );
  await Bun.write(entryPath, buildBrowserHarnessSource(transformersEntry));
  const built = await Bun.build({
    entrypoints: [entryPath],
    target: "browser",
    format: "esm",
    minify: false,
  });
  if (!built.success || built.outputs.length === 0) {
    console.error("Failed to bundle WebGPU runner:", built.logs);
    process.exit(1);
  }
  const bundleBytes = await built.outputs[0].arrayBuffer();

  // Compute prompts per sample (note: without prior model output, pass static glossary/topic for deterministic harness).
  const manifest = selected.map((s) => ({
    id: s.id,
    lang: s.lang,
    prompt: s.withPrompt
      ? buildPromptForMode(
          args.promptMode,
          s.lang,
          s.suite === "edge"
            ? s.lang === "ko"
              ? "너희는 그 은혜에 의하여 믿음으로 말미암아 구원을 받았으니"
              : "Let us open our Bibles to Romans 8:28."
            : "",
        )
      : "",
  }));
  const sampleById = new Map<string, AudioSample>(
    selected.map((s) => [s.id, s]),
  );

  let resolveReport!: (data: {
    ok: boolean;
    error?: string;
    loadMs?: number;
    warmupMs?: number;
    results?: Array<{ id: string; rawText: string; latencyMs: number }>;
  }) => void;
  const reportPromise = new Promise<Parameters<typeof resolveReport>[0]>(
    (resolve) => {
      resolveReport = resolve;
    },
  );

  const coopHeaders = {
    "Cross-Origin-Opener-Policy": "same-origin",
    "Cross-Origin-Embedder-Policy": "credentialless",
  };

  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(req) {
      const url = new URL(req.url);
      if (url.pathname === "/") {
        return new Response(
          `<!doctype html><html><body><pre id="s">Running WebGPU eval...</pre><script type="module" src="/runner.js"></script></body></html>`,
          { headers: { "content-type": "text/html", ...coopHeaders } },
        );
      }
      if (url.pathname === "/runner.js") {
        return new Response(bundleBytes, {
          headers: { "content-type": "application/javascript", ...coopHeaders },
        });
      }
      if (url.pathname === "/config.json") {
        return Response.json(
          {
            modelId: args.modelId,
            encoderDtype: args.encoderDtype,
            decoderDtype: args.decoderDtype,
            uniformDtype: args.uniformDtype,
          },
          { headers: coopHeaders },
        );
      }
      if (url.pathname === "/manifest.json") {
        return Response.json(manifest, { headers: coopHeaders });
      }
      if (url.pathname.startsWith("/wav/")) {
        const id = decodeURIComponent(url.pathname.slice(5));
        const sample = sampleById.get(id);
        if (!sample) return new Response("Not found", { status: 404 });
        let bytes: ArrayBuffer;
        if (!args.hpf && !args.normalize) {
          bytes = await Bun.file(sample.wavPath).arrayBuffer();
        } else {
          let pcm = await readWavSamples(sample.wavPath);
          if (args.hpf) pcm = applyHighPass85Hz(pcm, SAMPLE_RATE);
          if (args.normalize) pcm = normalizeAudioForStt(pcm);
          bytes = encodeWavMono(pcm, SAMPLE_RATE);
        }
        return new Response(bytes, {
          headers: { "content-type": "audio/wav", ...coopHeaders },
        });
      }
      if (url.pathname === "/log" && req.method === "POST") {
        console.log(`  [edge] ${await req.text()}`);
        return new Response("ok");
      }
      if (url.pathname === "/report" && req.method === "POST") {
        const data = await req.json<Parameters<typeof resolveReport>[0]>();
        resolveReport(data);
        return new Response("ok");
      }
      return new Response("Not found", { status: 404 });
    },
  });

  const targetUrl = `http://127.0.0.1:${server.port}/`;
  console.log(
    `Launching Edge WebGPU benchmark for ${args.preset} (${args.modelId}) at ${targetUrl}…`,
  );
  const edgeArgs = [
    ...(args.headless ? ["--headless=new"] : ["--window-position=-2000,-2000"]),
    "--window-size=640,480",
    `--user-data-dir=${PROFILE_DIR}`,
    "--no-first-run",
    "--no-default-browser-check",
    "--disable-background-timer-throttling",
    "--disable-renderer-backgrounding",
    "--disable-backgrounding-occluded-windows",
    "--enable-unsafe-webgpu",
    "--ignore-gpu-blocklist",
    targetUrl,
  ];
  const browser = Bun.spawn([EDGE_BIN, ...edgeArgs], {
    stdout: "ignore",
    stderr: "pipe",
  });

  const timeoutId = setTimeout(() => {
    resolveReport({
      ok: false,
      error: "Timed out waiting for Edge WebGPU eval (12 min).",
    });
  }, 12 * 60_000);

  let report: Parameters<typeof resolveReport>[0];
  try {
    report = await reportPromise;
  } finally {
    clearTimeout(timeoutId);
    try {
      browser.kill();
    } catch {
      // Already exited.
    }
    await server.stop(true);
    await rm(tmpDir, { recursive: true, force: true });
  }

  if (!report.ok || !report.results) {
    console.error("Edge WebGPU benchmark failed:", report.error);
    process.exit(1);
  }

  const byId = new Map(report.results.map((r) => [r.id, r]));
  const items: EvalResultItem[] = [];
  for (const sample of selected) {
    const out = byId.get(sample.id);
    if (!out) continue;
    const cleanedBase = cleanTranscriptText(out.rawText, sample.lang);
    const cleanedText = maybePostCorrect(
      cleanedBase,
      sample.lang,
      args.postCorrect,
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

    items.push({
      id: sample.id,
      suite: sample.suite,
      tag: sample.tag,
      lang: sample.lang,
      durationSec: sample.durationSec,
      reference: sample.reference,
      rawText: out.rawText,
      cleanedText,
      latencyMs: out.latencyMs,
      rtfx: sample.durationSec / Math.max(0.001, out.latencyMs / 1000),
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
      rawClean: expectEmpty ? out.rawText === "" : cleanedText !== "",
      appClean: expectEmpty ? cleanedText === "" : cleanedText !== "",
    });
  }

  const summary: EvalSummary = buildSummary({
    preset: args.preset,
    model: args.modelId,
    runtime: "webgpu",
    profile: args.profile,
    promptMode: args.promptMode,
    suite: args.suite,
    hpf: args.hpf,
    normalize: args.normalize,
    postCorrect: args.postCorrect,
    extraForm: args.uniformDtype
      ? { dtype: args.uniformDtype }
      : { encoder: args.encoderDtype, decoder: args.decoderDtype },
    url: targetUrl,
    runs: 1,
    loadMs: report.loadMs,
    warmupMs: report.warmupMs,
    items,
  });

  printSummary(summary, args.showAll);
  if (args.outPath) {
    await mkdir(dirname(args.outPath), { recursive: true });
    await Bun.write(args.outPath, `${JSON.stringify(summary, null, 2)}\n`);
    console.log(`Saved WebGPU results to ${args.outPath}`);
  }
}

await main();
