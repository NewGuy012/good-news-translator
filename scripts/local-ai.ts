import { existsSync } from "node:fs";
import { mkdir, rename, rm } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

export const LLM_PRESETS = {
  "gemma4-26b-a4b": {
    repo: "unsloth/gemma-4-26B-A4B-it-GGUF:UD-IQ4_XS",
    ctxSize: "4096",
    chatTemplate: null,
    disableThinking: true,
    swaFull: true,
  },
  "qwen3-4b": {
    repo: "unsloth/Qwen3-4B-Instruct-2507-GGUF:Q4_K_M",
    ctxSize: "4096",
    chatTemplate: null,
    disableThinking: false,
    swaFull: false,
  },
} as const;
type LlmPreset = keyof typeof LLM_PRESETS;

interface LlamaServerArgsOptions {
  modelPath?: string;
  hfRepo?: string;
  port: number;
  ctxSize: string;
  chatTemplate?: string | null;
  disableThinking?: boolean;
  swaFull?: boolean;
  cacheReuse?: number;
  kvType?: "f16" | "q8_0" | "q4_0";
  flashAttn?: "on" | "off" | "auto";
}

export function buildLlamaServerArgs(opts: LlamaServerArgsOptions): string[] {
  const kvType = opts.kvType ?? "q8_0";
  const cacheReuse = opts.cacheReuse ?? 256;
  const flashAttn = opts.flashAttn ?? "on";
  return [
    ...(opts.modelPath ? ["-m", opts.modelPath] : ["-hf", opts.hfRepo ?? ""]),
    "--host",
    "127.0.0.1",
    "--port",
    String(opts.port),
    "--no-mmproj",
    "--jinja",
    ...(opts.chatTemplate ? ["--chat-template", opts.chatTemplate] : []),
    ...(opts.disableThinking
      ? ["--chat-template-kwargs", '{"enable_thinking":false}']
      : []),
    ...(opts.swaFull ? ["--swa-full"] : []),
    "-c",
    opts.ctxSize,
    "-np",
    "1",
    "-fa",
    flashAttn,
    "--cache-reuse",
    String(cacheReuse),
    "--cache-type-k",
    kvType,
    "--cache-type-v",
    kvType,
    "-ngl",
    "99",
    "--cors-origins",
    "localhost",
  ];
}

const STT_PRESETS = {
  "cohere-transcribe-2.0": {
    engine: "llama" as const,
    repo: "ggml-org/cohere-transcribe-2.0-GGUF:Q8_0",
    ctxSize: "2048",
  },
  "cohere-transcribe-2.0-nano": {
    engine: "llama" as const,
    repo: "ggml-org/cohere-transcribe-2.0-nano-GGUF:Q8_0",
    ctxSize: "2048",
  },
  "whisper-large-v3-turbo": {
    engine: "whisper" as const,
    file: "ggml-large-v3-turbo-q8_0.bin",
    url: "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-large-v3-turbo-q8_0.bin",
  },
  "whisper-large-v3": {
    engine: "whisper" as const,
    file: "ggml-large-v3-q5_0.bin",
    url: "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-large-v3-q5_0.bin",
  },
} as const;
type SttPreset = keyof typeof STT_PRESETS;

const WHISPER_VAD_FILE = "ggml-silero-v6.2.0.bin";
const WHISPER_VAD_URL = `https://huggingface.co/ggml-org/whisper-vad/resolve/main/${WHISPER_VAD_FILE}`;
const CACHE_DIR = join(homedir(), ".cache", "good-news-translator");
const DEFAULT_CORS_ORIGINS =
  "https://good-news-translator.juyoung-m-yoo.workers.dev,http://localhost:8787,http://127.0.0.1:8787";
const PROXY_ALLOW_HEADERS = "content-type, authorization";
const PROXY_ALLOW_METHODS = "GET, POST, OPTIONS";

// Top-level CLI validation runs inside main() so callers can import presets/args without side effects.

export function findBinary(name: string): string | null {
  const fromPath = Bun.which(name);
  if (fromPath) return fromPath;
  for (const dir of ["/opt/homebrew/bin", "/usr/bin", "/usr/local/bin"]) {
    const full = join(dir, name);
    if (existsSync(full)) return full;
  }
  return null;
}

async function ensureDownloaded(
  destPath: string,
  url: string,
  label: string,
): Promise<void> {
  if (existsSync(destPath)) return;
  await mkdir(dirname(destPath), { recursive: true });
  const tmpPath = `${destPath}.tmp`;
  console.log(`Downloading ${label} to ${destPath}…`);
  try {
    const res = await fetch(url);
    if (!res.ok || !res.body) {
      throw new Error(`HTTP ${res.status} downloading ${url}`);
    }
    await Bun.write(tmpPath, res);
    await rename(tmpPath, destPath);
    console.log(`${label} downloaded.`);
  } catch (err) {
    await rm(tmpPath, { force: true });
    throw err;
  }
}

function parsePort(raw: string, label: string): number {
  const port = Number(raw);
  if (!Number.isInteger(port) || port < 1 || port > 65_535) {
    console.error(`Invalid ${label} "${raw}". Expected 1–65535.`);
    process.exit(1);
  }
  return port;
}

export async function pickFreeLoopbackPorts(count: number): Promise<number[]> {
  const probes: Array<ReturnType<typeof Bun.serve>> = [];
  try {
    for (let i = 0; i < count; i++) {
      probes.push(
        Bun.serve({
          hostname: "127.0.0.1",
          port: 0,
          fetch: () => new Response(),
        }),
      );
    }
    return probes.map((probe) => {
      if (typeof probe.port !== "number") {
        throw new Error("Could not allocate a free loopback port.");
      }
      return probe.port;
    });
  } finally {
    await Promise.all(probes.map((probe) => probe.stop(true)));
  }
}

function buildCorsHeaders(origin: string | null): Headers {
  const headers = new Headers({
    "Cross-Origin-Resource-Policy": "cross-origin",
  });
  if (origin) {
    headers.set("Access-Control-Allow-Origin", origin);
    headers.set("Vary", "Origin");
    headers.set("Access-Control-Allow-Methods", PROXY_ALLOW_METHODS);
    headers.set("Access-Control-Allow-Headers", PROXY_ALLOW_HEADERS);
    headers.set("Access-Control-Allow-Private-Network", "true");
  }
  return headers;
}

// Proxy loopback requests so public HTTPS origins satisfy Chrome's Private/Local Network Access preflight.
export function startCorsProxy(
  listenPort: number,
  upstreamPort: number,
  allowedOrigins: Set<string>,
  getUnavailableMessage: () => string,
) {
  const upstreamBase = `http://127.0.0.1:${upstreamPort}`;
  return Bun.serve({
    hostname: "127.0.0.1",
    port: listenPort,
    idleTimeout: 60,
    async fetch(req) {
      const origin = req.headers.get("origin");
      const secFetchSite = req.headers.get("sec-fetch-site");
      if (
        (origin && !allowedOrigins.has(origin)) ||
        (!origin && secFetchSite === "cross-site")
      ) {
        return new Response("Forbidden origin", { status: 403 });
      }
      const corsHeaders = buildCorsHeaders(origin);
      if (req.method === "OPTIONS") {
        return new Response(null, { status: 204, headers: corsHeaders });
      }
      if (
        req.method !== "GET" &&
        req.method !== "HEAD" &&
        req.method !== "POST"
      ) {
        return new Response("Method not allowed", {
          status: 405,
          headers: corsHeaders,
        });
      }

      const url = new URL(req.url);
      const forwardHeaders = new Headers(req.headers);
      forwardHeaders.delete("host");
      forwardHeaders.delete("origin");
      forwardHeaders.delete("accept-encoding");
      // Strip Sec-Fetch-* after verifying Origin so llama-server accepts the proxied request.
      forwardHeaders.delete("sec-fetch-site");
      forwardHeaders.delete("sec-fetch-mode");
      forwardHeaders.delete("sec-fetch-dest");
      try {
        const upstream = await fetch(
          `${upstreamBase}${url.pathname}${url.search}`,
          {
            method: req.method,
            headers: forwardHeaders,
            body:
              req.method === "GET" || req.method === "HEAD"
                ? undefined
                : req.body,
            signal: req.signal,
          },
        );
        const resHeaders = new Headers(upstream.headers);
        for (const name of [
          "access-control-allow-origin",
          "access-control-allow-methods",
          "access-control-allow-headers",
          "access-control-allow-credentials",
          "access-control-allow-private-network",
          "cross-origin-resource-policy",
          "vary",
        ]) {
          resHeaders.delete(name);
        }
        corsHeaders.forEach((value, key) => resHeaders.set(key, value));
        return new Response(upstream.body, {
          status: upstream.status,
          statusText: upstream.statusText,
          headers: resHeaders,
        });
      } catch {
        corsHeaders.set("content-type", "application/json");
        return new Response(
          JSON.stringify({ error: { message: getUnavailableMessage() } }),
          { status: 503, headers: corsHeaders },
        );
      }
    },
  });
}

async function main(): Promise<void> {
  const rawLlmPreset =
    process.env.LLM_PRESET?.trim().toLowerCase() || "gemma4-26b-a4b";
  if (!Object.hasOwn(LLM_PRESETS, rawLlmPreset)) {
    console.error(
      `Unknown LLM_PRESET "${rawLlmPreset}". Valid presets: ${Object.keys(LLM_PRESETS).join(", ")}.`,
    );
    process.exit(1);
  }
  const llmPreset = rawLlmPreset as LlmPreset;
  const selectedLlm = LLM_PRESETS[llmPreset];

  // Respect explicit WHISPER_MODEL / WHISPER_MODEL_URL env overrides when STT_PRESET is unset.
  const hasWhisperOverride = Boolean(
    process.env.WHISPER_MODEL?.trim() || process.env.WHISPER_MODEL_URL?.trim(),
  );
  const rawSttPreset =
    process.env.STT_PRESET?.trim().toLowerCase() ||
    (hasWhisperOverride ? "whisper-large-v3-turbo" : "cohere-transcribe-2.0");
  if (!Object.hasOwn(STT_PRESETS, rawSttPreset)) {
    console.error(
      `Unknown STT_PRESET "${rawSttPreset}". Valid presets: ${Object.keys(STT_PRESETS).join(", ")}.`,
    );
    process.exit(1);
  }
  const sttPreset = rawSttPreset as SttPreset;
  const selectedStt = STT_PRESETS[sttPreset];

  const llmPort = process.env.LLM_PORT?.trim() || "8080";
  const sttPort = process.env.STT_PORT?.trim() || "8081";
  const llmRepo = process.env.LLM_REPO?.trim() || selectedLlm.repo;
  const llmModelPath = process.env.LLM_MODEL?.trim() || "";
  const sttRepo =
    process.env.STT_REPO?.trim() ||
    (selectedStt.engine === "llama" ? selectedStt.repo : "");
  const corsOrigins = process.env.CORS_ORIGINS?.trim() || DEFAULT_CORS_ORIGINS;

  const llamaBin = findBinary("llama-server");
  const whisperBin =
    selectedStt.engine === "whisper" ? findBinary("whisper-server") : null;
  if (!llamaBin || (selectedStt.engine === "whisper" && !whisperBin)) {
    const missing = [
      ...(!llamaBin ? ["llama-server"] : []),
      ...(selectedStt.engine === "whisper" && !whisperBin
        ? ["whisper-server"]
        : []),
    ];
    const brewPkgs = [
      ...(!llamaBin ? ["llama.cpp"] : []),
      ...(selectedStt.engine === "whisper" && !whisperBin
        ? ["whisper.cpp"]
        : []),
    ];
    console.error(
      `Missing ${missing.join(" and ")}. Install with:\n  brew install ${brewPkgs.join(" ")}`,
    );
    process.exit(1);
  }

  let sttBin: string;
  let sttArgs: string[];
  let sttDisplayModel: string;

  const allowedOrigins = new Set(
    corsOrigins
      .split(",")
      .map((origin) => origin.trim().replace(/\/+$/, ""))
      .filter(Boolean),
  );

  const publicLlmPort = parsePort(llmPort, "LLM_PORT");
  const publicSttPort = parsePort(sttPort, "STT_PORT");
  if (publicLlmPort === publicSttPort) {
    console.error(
      `LLM_PORT and STT_PORT cannot both be ${publicLlmPort}. Choose distinct ports.`,
    );
    process.exit(1);
  }
  const [internalLlmPort, internalSttPort] = await pickFreeLoopbackPorts(2);

  // Bind CORS proxies before downloads/spawns so the browser receives 503 status instead of Failed to fetch.
  let startupMessage = "Loading model…";
  const proxies = [
    startCorsProxy(
      publicLlmPort,
      internalLlmPort,
      allowedOrigins,
      () => startupMessage,
    ),
    startCorsProxy(
      publicSttPort,
      internalSttPort,
      allowedOrigins,
      () => startupMessage,
    ),
  ];

  const llamaArgs = buildLlamaServerArgs({
    modelPath: llmModelPath || undefined,
    hfRepo: llmRepo,
    port: internalLlmPort,
    ctxSize: selectedLlm.ctxSize,
    chatTemplate: selectedLlm.chatTemplate,
    disableThinking: selectedLlm.disableThinking,
    swaFull: selectedLlm.swaFull,
  });

  if (selectedStt.engine === "whisper") {
    const whisperModelPath =
      process.env.WHISPER_MODEL?.trim() || join(CACHE_DIR, selectedStt.file);
    const whisperModelUrl =
      process.env.WHISPER_MODEL_URL?.trim() || selectedStt.url;
    const whisperVadPath = join(CACHE_DIR, WHISPER_VAD_FILE);
    startupMessage = "Downloading models…";
    try {
      await Promise.all([
        ensureDownloaded(whisperModelPath, whisperModelUrl, "Whisper model"),
        ensureDownloaded(whisperVadPath, WHISPER_VAD_URL, "Silero VAD model"),
      ]);
    } catch (err) {
      for (const proxy of proxies) void proxy.stop(true);
      throw err;
    }
    startupMessage = "Loading model…";
    sttBin = whisperBin!;
    // Silero VAD with 250 ms speech padding eliminates silence/organ hallucinations in ~7 ms
    // without clipping initial consonants; -sns -nf -nt suppresses non-speech tags and retry spikes.
    sttArgs = [
      "-m",
      whisperModelPath,
      "--host",
      "127.0.0.1",
      "--port",
      String(internalSttPort),
      "--inference-path",
      "/v1/audio/transcriptions",
      "--vad",
      "--vad-model",
      whisperVadPath,
      "-vp",
      "250",
      "-vt",
      "0.45",
      "-sns",
      "-nf",
      "-nt",
    ];
    sttDisplayModel = whisperModelPath;
  } else {
    sttBin = llamaBin;
    // Use deterministic greedy decoding (--temp 0) so /v1/audio/transcriptions doesn't sample at default temp 0.8.
    sttArgs = [
      "-hf",
      sttRepo,
      "--host",
      "127.0.0.1",
      "--port",
      String(internalSttPort),
      "-c",
      selectedStt.ctxSize,
      "-np",
      "1",
      "-fa",
      "on",
      "-ngl",
      "99",
      "--temp",
      "0",
      "--cors-origins",
      "localhost",
    ];
    sttDisplayModel = sttRepo;
  }

  console.log(
    `Starting local AI:\n` +
      `  LLM: http://localhost:${publicLlmPort}/v1 (${llmModelPath || llmRepo}, preset: ${llmPreset})\n` +
      `  STT: http://localhost:${publicSttPort}/v1 (${sttDisplayModel}, preset: ${sttPreset})\n` +
      `  Allowed origins: ${Array.from(allowedOrigins).join(", ")}\n` +
      `Tip: If your browser blocks or prompts for localhost access, allow "Apps on device" (Site settings) and reload.\n` +
      `Press Ctrl+C to stop both servers.`,
  );

  const children = [
    Bun.spawn([llamaBin, ...llamaArgs], {
      stdin: "inherit",
      stdout: "inherit",
      stderr: "inherit",
    }),
    Bun.spawn([sttBin, ...sttArgs], {
      stdin: "inherit",
      stdout: "inherit",
      stderr: "inherit",
    }),
  ];

  let stopping = false;
  let signalExitCode: number | null = null;
  let resolveSignal!: (code: number) => void;
  const signalPromise = new Promise<number>((resolve) => {
    resolveSignal = resolve;
  });

  function stopAll(): void {
    if (stopping) return;
    stopping = true;
    for (const proxy of proxies) {
      void proxy.stop(true);
    }
    for (const child of children) {
      try {
        child.kill();
      } catch {
        // Child may already be exited.
      }
    }
  }

  const handleSignal = (code: number): void => {
    if (stopping) process.exit(code);
    signalExitCode = code;
    stopAll();
    resolveSignal(code);
  };
  process.on("SIGINT", () => handleSignal(130));
  process.on("SIGTERM", () => handleSignal(143));

  const first = await Promise.race([
    ...children.map((child, idx) =>
      child.exited.then((code) => ({
        name:
          idx === 0
            ? "llama-server (LLM)"
            : selectedStt.engine === "whisper"
              ? "whisper-server (STT)"
              : "llama-server (STT)",
        code,
      })),
    ),
    signalPromise.then((code) => ({ name: "signal", code })),
  ]);
  if (!stopping) {
    console.error(`${first.name} exited with code ${first.code}. Stopping…`);
    stopAll();
  }
  await Promise.race([
    Promise.allSettled(children.map((child) => child.exited)),
    Bun.sleep(3_000),
  ]);
  process.exit(signalExitCode ?? first.code);
}

if (import.meta.main) {
  await main();
}
