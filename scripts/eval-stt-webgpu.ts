import { existsSync } from "node:fs";
import { mkdir, rm } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { writeJsonFile } from "./eval-metrics.ts";
import {
  type AudioSample,
  DEFAULT_CACHE_DIR,
  EDGE_RECENT_SOURCE,
  type EvalResultItem,
  type EvalSummary,
  type Profile,
  type PromptMode,
  type SuiteFilter,
  buildPromptForMode,
  buildSummary,
  loadPreparedWavBytes,
  parsePromptMode,
  prepareDataset,
  printSummary,
  scoreEvalSample,
} from "./eval-stt-lib.ts";

const ROOT = join(import.meta.dir, "..");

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
      promptMode = parsePromptMode(argv[++i]);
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

function buildBrowserHarnessSource(
  transformersEntry: string,
  audioCodecEntry: string,
  workerUtilsEntry: string,
): string {
  return `
import { env, pipeline } from ${JSON.stringify(transformersEntry)};
import { decodeWavMono } from ${JSON.stringify(audioCodecEntry)};
import { transcribeWhisperWithPrompt } from ${JSON.stringify(workerUtilsEntry)};

env.allowLocalModels = false;
env.useBrowserCache = true;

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
      const wavRes = await fetch("/wav/" + encodeURIComponent(item.id));
      if (!wavRes.ok) {
        throw new Error("Failed to fetch WAV " + item.id + " (HTTP " + wavRes.status + ")");
      }
      const audio = decodeWavMono(await wavRes.arrayBuffer());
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
    ROOT,
    "node_modules",
    "@huggingface",
    "transformers",
    "dist",
    "transformers.web.js",
  );
  await Bun.write(
    entryPath,
    buildBrowserHarnessSource(
      transformersEntry,
      join(ROOT, "src", "shared", "audio-codec.ts"),
      join(ROOT, "src", "client", "workers", "worker-utils.ts"),
    ),
  );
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
          s.suite === "edge" ? EDGE_RECENT_SOURCE[s.lang] : "",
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
        const bytes = await loadPreparedWavBytes(
          sample.wavPath,
          args.hpf,
          args.normalize,
        );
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
    stderr: "ignore",
  });

  const timeoutId = setTimeout(() => {
    resolveReport({
      ok: false,
      error: "Timed out waiting for Edge WebGPU eval (12 min).",
    });
  }, 12 * 60_000);

  let cleanedUp = false;
  const cleanup = async () => {
    if (cleanedUp) return;
    cleanedUp = true;
    clearTimeout(timeoutId);
    try {
      browser.kill();
    } catch {
      // Already exited.
    }
    let exited = false;
    await Promise.race([
      browser.exited.then(() => {
        exited = true;
      }),
      Bun.sleep(3_000),
    ]);
    if (!exited) {
      try {
        browser.kill("SIGKILL");
      } catch {
        // Already exited.
      }
      await Promise.race([browser.exited, Bun.sleep(500)]);
    }
    await server.stop(true);
    await rm(tmpDir, { recursive: true, force: true });
  };
  const onSignal = (code: number) => {
    void cleanup().finally(() => process.exit(code));
  };
  const onSigint = () => onSignal(130);
  const onSigterm = () => onSignal(143);
  process.once("SIGINT", onSigint);
  process.once("SIGTERM", onSigterm);

  let report: Parameters<typeof resolveReport>[0];
  try {
    report = await Promise.race([
      reportPromise,
      browser.exited.then((code) => ({
        ok: false as const,
        error: `Edge exited before reporting results (code ${code}).`,
      })),
    ]);
  } finally {
    process.off("SIGINT", onSigint);
    process.off("SIGTERM", onSigterm);
    await cleanup();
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
    items.push(
      scoreEvalSample(sample, out.rawText, out.latencyMs, args.postCorrect),
    );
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
    await writeJsonFile(args.outPath, summary);
    console.log(`Saved WebGPU results to ${args.outPath}`);
  }
}

await main();
