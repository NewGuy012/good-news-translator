import { existsSync } from "node:fs";
import { mkdir, rename, rm } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

// Built-in llama-server `--chat-template gemma` drops user content in v1.2.0 for TranslateGemma GGUFs.
const GEMMA_PASSTHROUGH_TEMPLATE =
  '{% for message in messages %}{% if message["role"] == "user" %}<start_of_turn>user\n{{ message["content"] }}<end_of_turn>\n{% elif message["role"] == "assistant" %}<start_of_turn>model\n{{ message["content"] }}<end_of_turn>\n{% endif %}{% endfor %}{% if add_generation_prompt %}<start_of_turn>model\n{% endif %}';

const LLM_PRESETS = {
  "gemma4-26b-a4b": {
    repo: "unsloth/gemma-4-26B-A4B-it-GGUF:UD-IQ4_XS",
    ctxSize: "8192",
    chatTemplate: null,
    disableThinking: true,
  },
  "qwen3-4b": {
    repo: "unsloth/Qwen3-4B-Instruct-2507-GGUF:Q4_K_M",
    ctxSize: "8192",
    chatTemplate: null,
    disableThinking: false,
  },
  "exaone35-7.8b": {
    repo: "LGAI-EXAONE/EXAONE-3.5-7.8B-Instruct-GGUF:Q4_K_M",
    ctxSize: "8192",
    chatTemplate: null,
    disableThinking: false,
  },
  "kanana15-8b": {
    repo: "mradermacher/kanana-1.5-8b-instruct-2505-i1-GGUF:i1-Q4_K_M",
    ctxSize: "8192",
    chatTemplate: null,
    disableThinking: false,
  },
  "qwen35-9b": {
    repo: "unsloth/Qwen3.5-9B-GGUF:Q4_K_M",
    ctxSize: "8192",
    chatTemplate: null,
    disableThinking: true,
  },
  "translategemma-12b": {
    repo: "mradermacher/translategemma-12b-it-i1-GGUF:i1-Q4_K_M",
    ctxSize: "2048",
    chatTemplate: GEMMA_PASSTHROUGH_TEMPLATE,
    disableThinking: false,
  },
  "translategemma-4b": {
    repo: "mradermacher/translategemma-4b-it-GGUF:Q4_K_M",
    ctxSize: "2048",
    chatTemplate: GEMMA_PASSTHROUGH_TEMPLATE,
    disableThinking: false,
  },
} as const;
type LlmPreset = keyof typeof LLM_PRESETS;

const DEFAULT_WHISPER_FILE = "ggml-large-v3-turbo-q5_0.bin";
const DEFAULT_WHISPER_URL = `https://huggingface.co/ggerganov/whisper.cpp/resolve/main/${DEFAULT_WHISPER_FILE}`;
const DEFAULT_CORS_ORIGINS =
  "https://good-news-translator.juyoung-m-yoo.workers.dev,http://localhost:8787,http://127.0.0.1:8787";
const PROXY_ALLOW_HEADERS = "content-type, authorization";
const PROXY_ALLOW_METHODS = "GET, POST, OPTIONS";

const rawPreset =
  process.env.LLM_PRESET?.trim().toLowerCase() || "gemma4-26b-a4b";
if (!Object.hasOwn(LLM_PRESETS, rawPreset)) {
  console.error(
    `Unknown LLM_PRESET "${rawPreset}". Valid presets: ${Object.keys(LLM_PRESETS).join(", ")}.`,
  );
  process.exit(1);
}
const llmPreset = rawPreset as LlmPreset;
const selectedPreset = LLM_PRESETS[llmPreset];

const llmPort = process.env.LLM_PORT?.trim() || "8080";
const sttPort = process.env.STT_PORT?.trim() || "8081";
const llmRepo = process.env.LLM_REPO?.trim() || selectedPreset.repo;
const llmModelPath = process.env.LLM_MODEL?.trim() || "";
const whisperModelPath =
  process.env.WHISPER_MODEL?.trim() ||
  join(homedir(), ".cache", "good-news-translator", DEFAULT_WHISPER_FILE);
const whisperModelUrl =
  process.env.WHISPER_MODEL_URL?.trim() || DEFAULT_WHISPER_URL;
const corsOrigins = process.env.CORS_ORIGINS?.trim() || DEFAULT_CORS_ORIGINS;

function findBinary(name: string): string | null {
  const fromPath = Bun.which(name);
  if (fromPath) return fromPath;
  const brewPath = join("/opt/homebrew/bin", name);
  return existsSync(brewPath) ? brewPath : null;
}

async function ensureWhisperModel(destPath: string): Promise<void> {
  if (existsSync(destPath)) return;
  await mkdir(dirname(destPath), { recursive: true });
  const tmpPath = `${destPath}.tmp`;
  console.log(`Downloading Whisper model to ${destPath}…`);
  try {
    const res = await fetch(whisperModelUrl);
    if (!res.ok || !res.body) {
      throw new Error(`HTTP ${res.status} downloading ${whisperModelUrl}`);
    }
    await Bun.write(tmpPath, res);
    await rename(tmpPath, destPath);
    console.log("Whisper model downloaded.");
  } catch (err) {
    await rm(tmpPath, { force: true });
    throw err;
  }
}

const llamaBin = findBinary("llama-server");
const whisperBin = findBinary("whisper-server");
if (!llamaBin || !whisperBin) {
  const missing = [
    ...(!llamaBin ? ["llama-server"] : []),
    ...(!whisperBin ? ["whisper-server"] : []),
  ];
  console.error(
    `Missing ${missing.join(" and ")}. Install both with:\n  brew install llama.cpp whisper.cpp`,
  );
  process.exit(1);
}

await ensureWhisperModel(whisperModelPath);

const allowedOrigins = new Set(
  corsOrigins
    .split(",")
    .map((origin) => origin.trim().replace(/\/+$/, ""))
    .filter(Boolean),
);

function parsePort(raw: string, label: string): number {
  const port = Number(raw);
  if (!Number.isInteger(port) || port < 1 || port > 65_535) {
    console.error(`Invalid ${label} "${raw}". Expected 1–65535.`);
    process.exit(1);
  }
  return port;
}

async function pickFreeLoopbackPorts(count: number): Promise<number[]> {
  const probes = Array.from({ length: count }, () =>
    Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: () => new Response(),
    }),
  );
  const ports = probes.map((probe) => {
    if (typeof probe.port !== "number") {
      throw new Error("Could not allocate a free loopback port.");
    }
    return probe.port;
  });
  await Promise.all(probes.map((probe) => probe.stop(true)));
  return ports;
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
function startCorsProxy(listenPort: number, upstreamPort: number) {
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
          JSON.stringify({ error: { message: "Loading model…" } }),
          { status: 503, headers: corsHeaders },
        );
      }
    },
  });
}

const publicLlmPort = parsePort(llmPort, "LLM_PORT");
const publicSttPort = parsePort(sttPort, "STT_PORT");
const [internalLlmPort, internalSttPort] = await pickFreeLoopbackPorts(2);

const llamaArgs = [
  ...(llmModelPath ? ["-m", llmModelPath] : ["-hf", llmRepo]),
  "--host",
  "127.0.0.1",
  "--port",
  String(internalLlmPort),
  "--no-mmproj",
  "--jinja",
  ...(selectedPreset.chatTemplate
    ? ["--chat-template", selectedPreset.chatTemplate]
    : []),
  ...(selectedPreset.disableThinking
    ? ["--chat-template-kwargs", '{"enable_thinking":false}']
    : []),
  "-c",
  selectedPreset.ctxSize,
  "-np",
  "1",
  "-fa",
  "on",
  "--cache-reuse",
  "256",
  "--cache-type-k",
  "q8_0",
  "--cache-type-v",
  "q8_0",
  "-ngl",
  "99",
  "--cors-origins",
  "localhost",
];

const whisperArgs = [
  "-m",
  whisperModelPath,
  "--host",
  "127.0.0.1",
  "--port",
  String(internalSttPort),
  "--inference-path",
  "/v1/audio/transcriptions",
];

const proxies = [
  startCorsProxy(publicLlmPort, internalLlmPort),
  startCorsProxy(publicSttPort, internalSttPort),
];

console.log(
  `Starting local AI:\n` +
    `  LLM: http://localhost:${publicLlmPort}/v1 (${llmModelPath || llmRepo}, preset: ${llmPreset})\n` +
    `  STT: http://localhost:${publicSttPort}/v1 (${whisperModelPath})\n` +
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
  Bun.spawn([whisperBin, ...whisperArgs], {
    stdin: "inherit",
    stdout: "inherit",
    stderr: "inherit",
  }),
];

let stopping = false;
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

process.on("SIGINT", () => {
  stopAll();
  process.exit(130);
});
process.on("SIGTERM", () => {
  stopAll();
  process.exit(143);
});

const first = await Promise.race(
  children.map((child, idx) =>
    child.exited.then((code) => ({
      name: idx === 0 ? "llama-server" : "whisper-server",
      code,
    })),
  ),
);
if (!stopping) {
  console.error(`${first.name} exited with code ${first.code}. Stopping…`);
  stopAll();
}
await Promise.allSettled(children.map((child) => child.exited));
process.exit(first.code);
