import { existsSync } from "node:fs";
import { totalmem } from "node:os";
import { join } from "node:path";

export const LLM_PRESETS = {
  "gemma4-26b-a4b": {
    repo: "unsloth/gemma-4-26B-A4B-it-GGUF:UD-IQ4_XS",
    ctxSize: "2048",
    disableThinking: true,
    swaFull: true,
    estimatedWiredGb: 14.2,
  },
  "gemma4-26b-a4b-q2": {
    repo: "unsloth/gemma-4-26B-A4B-it-GGUF:UD-Q2_K_XL",
    ctxSize: "2048",
    disableThinking: true,
    swaFull: true,
    estimatedWiredGb: 11.2,
  },
  "qwen3-4b": {
    repo: "unsloth/Qwen3-4B-Instruct-2507-GGUF:Q4_K_M",
    ctxSize: "2048",
    disableThinking: false,
    swaFull: false,
    estimatedWiredGb: 2.8,
  },
} as const;
type LlmPreset = keyof typeof LLM_PRESETS;
type KvType = "f16" | "q8_0" | "q4_0";

const STT_PRESETS = {
  "cohere-transcribe-2.0": {
    repo: "ggml-org/cohere-transcribe-2.0-GGUF:Q8_0",
    ctxSize: "2048",
    estimatedWiredGb: 2.5,
  },
  "cohere-transcribe-2.0-nano": {
    repo: "ggml-org/cohere-transcribe-2.0-nano-GGUF:Q8_0",
    ctxSize: "2048",
    estimatedWiredGb: 0.8,
  },
} as const;
type SttPreset = keyof typeof STT_PRESETS;

export const LOCAL_AI_PRESETS = {
  light: {
    llmPreset: "qwen3-4b",
    sttPreset: "cohere-transcribe-2.0-nano",
  },
  balanced: {
    llmPreset: "gemma4-26b-a4b-q2",
    sttPreset: "cohere-transcribe-2.0",
  },
  best: {
    llmPreset: "gemma4-26b-a4b",
    sttPreset: "cohere-transcribe-2.0",
  },
} as const;
export type LocalAiPreset = keyof typeof LOCAL_AI_PRESETS;

const GIB = 1024 ** 3;
const DEFAULT_IDLE_SLEEP_SECONDS = 900;
const WIRED_HEADROOM_WARN_GB = 4.0;
const WIRED_HEADROOM_CRITICAL_GB = 2.0;
export const TTS_GPU_WIRED_GB = 0.45;
const VALID_TTS_DEVICES = new Set(["auto", "gpu", "cpu"]);

export function resolveTtsDevice(params: {
  raw?: string;
  macWired: { wireLimitBytes: number; currentWiredBytes: number } | null;
  baseAiGb: number;
  hasKnownWeights: boolean;
}): "gpu" | "cpu" {
  const mode = params.raw?.trim().toLowerCase() || "auto";
  if (mode === "cpu") return "cpu";
  if (mode === "gpu") return "gpu";
  if (params.macWired && params.hasKnownWeights) {
    const check = evaluateWiredHeadroom({
      ...params.macWired,
      estimatedAiGb: params.baseAiGb + TTS_GPU_WIRED_GB,
    });
    return check.level === "critical" ? "cpu" : "gpu";
  }
  return "gpu";
}

export function selectDefaultPresetForMemory(
  totalBytes: number,
): LocalAiPreset {
  if (totalBytes < 20 * GIB) return "light";
  if (totalBytes < 32 * GIB) return "balanced";
  return "best";
}

export type ServerPhase =
  "downloading" | "loading" | "ready" | "restarting" | "stopped";

interface LlamaServerArgsOptions {
  modelPath?: string;
  hfRepo?: string;
  port: number;
  ctxSize: string;
  disableThinking?: boolean;
  swaFull?: boolean;
  cacheReuse?: number;
  kvType?: KvType;
  sleepIdleSeconds?: number;
  offline?: boolean;
}

interface SttServerArgsOptions {
  port: number;
  ctxSize: string;
  modelPath?: string;
  hfRepo?: string;
  sleepIdleSeconds?: number;
  offline?: boolean;
}

const VALID_KV_TYPES = new Set<KvType>(["f16", "q8_0", "q4_0"]);
const DEFAULT_CORS_ORIGINS =
  "https://good-news-translator.juyoung-m-yoo.workers.dev,http://localhost:8787,http://127.0.0.1:8787";
const PROXY_ALLOW_HEADERS = "content-type, authorization";
const PROXY_ALLOW_METHODS = "GET, POST, OPTIONS";
const CORS_MAX_AGE_SECONDS = "600";
const STRIP_REQ_HEADERS = [
  "host",
  "origin",
  "accept-encoding",
  "connection",
  "keep-alive",
  "proxy-connection",
  "te",
  "transfer-encoding",
  "upgrade",
  // Strip Sec-Fetch-* after verifying Origin so llama-server accepts proxied requests.
  "sec-fetch-site",
  "sec-fetch-mode",
  "sec-fetch-dest",
];
const STRIP_RES_HEADERS = [
  "access-control-allow-origin",
  "access-control-allow-methods",
  "access-control-allow-headers",
  "access-control-allow-credentials",
  "access-control-allow-private-network",
  "access-control-max-age",
  "cross-origin-resource-policy",
  "vary",
];

export function buildLlamaServerArgs(opts: LlamaServerArgsOptions): string[] {
  const kvType = opts.kvType ?? "q8_0";
  return [
    ...(opts.modelPath ? ["-m", opts.modelPath] : ["-hf", opts.hfRepo ?? ""]),
    "--host",
    "127.0.0.1",
    "--port",
    String(opts.port),
    "--no-mmproj",
    "--no-webui",
    ...(opts.offline ? ["--offline"] : []),
    "--jinja",
    ...(opts.disableThinking
      ? ["--chat-template-kwargs", '{"enable_thinking":false}']
      : []),
    ...(opts.swaFull ? ["--swa-full"] : []),
    "-c",
    opts.ctxSize,
    "-np",
    "1",
    "-fa",
    "on",
    "--cache-reuse",
    String(opts.cacheReuse ?? 256),
    "--cache-ram",
    "256",
    "--cache-type-k",
    kvType,
    "--cache-type-v",
    kvType,
    "-ngl",
    "all",
    ...(opts.sleepIdleSeconds && opts.sleepIdleSeconds > 0
      ? ["--sleep-idle-seconds", String(opts.sleepIdleSeconds)]
      : []),
    "--cors-origins",
    "localhost",
  ];
}

export function buildSttServerArgs(opts: SttServerArgsOptions): string[] {
  // Greedy decoding (--temp 0) avoids sampling noise; q8_0 KV + --cache-ram 0 trim RSS with identical accuracy.
  return [
    ...(opts.modelPath ? ["-m", opts.modelPath] : ["-hf", opts.hfRepo ?? ""]),
    "--host",
    "127.0.0.1",
    "--port",
    String(opts.port),
    "--no-webui",
    ...(opts.offline ? ["--offline"] : []),
    "-c",
    opts.ctxSize,
    "-np",
    "1",
    "-fa",
    "on",
    "--cache-type-k",
    "q8_0",
    "--cache-type-v",
    "q8_0",
    "--cache-ram",
    "0",
    "-ngl",
    "all",
    ...(opts.sleepIdleSeconds && opts.sleepIdleSeconds > 0
      ? ["--sleep-idle-seconds", String(opts.sleepIdleSeconds)]
      : []),
    "--temp",
    "0",
    "--cors-origins",
    "localhost",
  ];
}

export function parseMacVmStat(output: string): number | null {
  const pageMatch = /page size of (\d+) bytes/i.exec(output);
  const wiredMatch = /Pages wired down:\s*(\d+)/i.exec(output);
  if (!pageMatch || !wiredMatch) return null;
  const pageSize = Number(pageMatch[1]);
  const wiredPages = Number(wiredMatch[1]);
  if (!Number.isFinite(pageSize) || !Number.isFinite(wiredPages)) return null;
  return pageSize * wiredPages;
}

export function evaluateWiredHeadroom(params: {
  wireLimitBytes: number;
  currentWiredBytes: number;
  estimatedAiGb: number;
}): {
  availableGb: number;
  projectedFreeGb: number;
  level: "ok" | "warn" | "critical";
} {
  const availableGb = (params.wireLimitBytes - params.currentWiredBytes) / 1e9;
  const projectedFreeGb = availableGb - params.estimatedAiGb;
  const level =
    projectedFreeGb < WIRED_HEADROOM_CRITICAL_GB
      ? "critical"
      : projectedFreeGb < WIRED_HEADROOM_WARN_GB
        ? "warn"
        : "ok";
  return { availableGb, projectedFreeGb, level };
}

function readCmdStdout(cmd: string[]): string | null {
  try {
    const res = Bun.spawnSync(cmd, {
      stdin: "ignore",
      stdout: "pipe",
      stderr: "ignore",
      timeout: 2_000,
    });
    if (res.exitCode !== 0) return null;
    return res.stdout.toString();
  } catch {
    return null;
  }
}

function readMacWiredMemory(): {
  wireLimitBytes: number;
  currentWiredBytes: number;
} | null {
  if (process.platform !== "darwin") return null;
  const limitRaw = readCmdStdout(["sysctl", "-n", "vm.global_user_wire_limit"]);
  const vmStatRaw = readCmdStdout(["vm_stat"]);
  if (!limitRaw || !vmStatRaw) return null;
  const wireLimitBytes = Number(limitRaw.trim());
  const currentWiredBytes = parseMacVmStat(vmStatRaw);
  if (
    !Number.isFinite(wireLimitBytes) ||
    wireLimitBytes <= 0 ||
    currentWiredBytes === null
  ) {
    return null;
  }
  return { wireLimitBytes, currentWiredBytes };
}

export function getUnavailableMessageForPhase(phase: ServerPhase): string {
  if (phase === "downloading") return "Downloading models…";
  if (phase === "loading" || phase === "restarting") return "Loading model…";
  return "Local server unavailable";
}

export function detectDownloadLogLine(line: string): boolean {
  return /\bdownloading\s+from\b|\bdownloading\b.*(?:gguf|huggingface|model)/i.test(
    line,
  );
}

export function recordRestartAttempt(
  timestamps: number[],
  nowMs: number,
  maxRestarts = 3,
  windowMs = 60_000,
): { allow: boolean; delayMs: number } {
  const cutoff = nowMs - windowMs;
  while (timestamps.length > 0 && timestamps[0] < cutoff) timestamps.shift();
  if (timestamps.length >= maxRestarts) return { allow: false, delayMs: 0 };
  timestamps.push(nowMs);
  return { allow: true, delayMs: 1_000 * 2 ** (timestamps.length - 1) };
}

export function findBinary(name: string): string | null {
  const fromPath = Bun.which(name);
  if (fromPath) return fromPath;
  for (const dir of ["/opt/homebrew/bin", "/usr/bin", "/usr/local/bin"]) {
    const full = join(dir, name);
    if (existsSync(full)) return full;
  }
  return null;
}

const parseEnvFlag = (raw: string | undefined): boolean =>
  /^(?:1|true)$/i.test(raw?.trim() ?? "");

function parseBoundedInt(
  raw: string,
  label: string,
  min: number,
  max: number,
): number {
  const value = Number(raw);
  if (!Number.isInteger(value) || value < min || value > max) {
    console.error(`Invalid ${label} "${raw}". Expected ${min}–${max}.`);
    process.exit(1);
  }
  return value;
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
    headers.set("Access-Control-Max-Age", CORS_MAX_AGE_SECONDS);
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
      if (
        (origin && !allowedOrigins.has(origin)) ||
        (!origin && req.headers.get("sec-fetch-site") === "cross-site")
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
      for (const name of STRIP_REQ_HEADERS) forwardHeaders.delete(name);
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
        for (const name of STRIP_RES_HEADERS) resHeaders.delete(name);
        corsHeaders.forEach((value, key) => resHeaders.set(key, value));
        return new Response(upstream.body, {
          status: upstream.status,
          statusText: upstream.statusText,
          headers: resHeaders,
        });
      } catch {
        if (req.signal.aborted) return new Response(null, { status: 499 });
        corsHeaders.set("content-type", "application/json");
        return new Response(
          JSON.stringify({ error: { message: getUnavailableMessage() } }),
          { status: 503, headers: corsHeaders },
        );
      }
    },
  });
}

export function parseLocalTtsEnabled(raw: string | undefined): boolean {
  const normalized = raw?.trim().toLowerCase() ?? "";
  return normalized !== "0" && normalized !== "false";
}

export function validateLocalAiPorts(
  llmPort: number,
  sttPort: number,
  ttsPort: number | null,
): string | null {
  const entries: Array<[string, number]> = [
    ["LLM_PORT", llmPort],
    ["STT_PORT", sttPort],
    ...(ttsPort !== null ? [["TTS_PORT", ttsPort] as [string, number]] : []),
  ];
  for (let i = 0; i < entries.length; i++) {
    for (let j = i + 1; j < entries.length; j++) {
      if (entries[i][1] === entries[j][1]) {
        return `${entries[i][0]} and ${entries[j][0]} cannot both be ${entries[i][1]}. Choose distinct ports.`;
      }
    }
  }
  return null;
}

interface ManagedServerOptions {
  tag: "LLM" | "STT" | "TTS";
  label: string;
  bin: string;
  args: string[];
  env?: Record<string, string | undefined>;
  internalPort: number;
  verbose: boolean;
  setPhase: (phase: ServerPhase) => void;
  isStopping: () => boolean;
  onFatal: (reason: string, code: number) => void;
}

function startManagedServer(opts: ManagedServerOptions) {
  let phase: ServerPhase = "loading";
  let everReady = false;
  let loggedDownload = false;
  let child: ReturnType<typeof Bun.spawn> | null = null;
  const recentLogs: string[] = [];
  const restartTimes: number[] = [];

  let resolveReady!: (ms: number) => void;
  const ready = new Promise<number>((resolve) => {
    resolveReady = resolve;
  });

  const setPhase = (next: ServerPhase): void => {
    phase = next;
    opts.setPhase(next);
  };

  async function drainStream(
    stream: ReadableStream<Uint8Array> | number | undefined,
  ): Promise<void> {
    if (!stream || typeof stream === "number") return;
    const reader = stream.getReader();
    const decoder = new TextDecoder();
    let buf = "";
    const onLine = (raw: string): void => {
      const line = raw.trim();
      if (!line) return;
      recentLogs.push(line);
      if (recentLogs.length > 30) recentLogs.shift();
      if (opts.verbose) console.log(`[${opts.tag}] ${line}`);
      if (phase === "ready") return;
      if (detectDownloadLogLine(line)) {
        setPhase("downloading");
        if (!opts.verbose && !loggedDownload) {
          loggedDownload = true;
          console.log(`[${opts.tag}] Downloading model…`);
        }
      } else if (
        phase === "downloading" &&
        /\b(?:llama_model_load|load_model|loading model)\b/i.test(line)
      ) {
        setPhase("loading");
      }
    };
    try {
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        const parts = buf.split(/\r\n|\n|\r/);
        buf = parts.pop() ?? "";
        for (const part of parts) onLine(part);
      }
      if (buf) onLine(buf);
    } catch {
      // Stream closed during teardown.
    }
  }

  async function pollHealth(
    proc: ReturnType<typeof Bun.spawn>,
    bootStart: number,
  ): Promise<void> {
    const url = `http://127.0.0.1:${opts.internalPort}/health`;
    while (child === proc && !opts.isStopping()) {
      try {
        const res = await fetch(url, { signal: AbortSignal.timeout(2_000) });
        await res.body?.cancel();
        if (res.ok && child === proc && !opts.isStopping()) {
          const elapsedMs = performance.now() - bootStart;
          const wasReady = everReady;
          everReady = true;
          setPhase("ready");
          if (wasReady) {
            console.log(
              `[${opts.tag}] Recovered and ready (${(elapsedMs / 1_000).toFixed(1)}s).`,
            );
          } else {
            resolveReady(elapsedMs);
          }
          return;
        }
      } catch {
        // Server still booting.
      }
      await Bun.sleep(250);
    }
  }

  async function launch(): Promise<void> {
    if (opts.isStopping()) return;

    const bootStart = performance.now();
    recentLogs.length = 0;
    if (!everReady) setPhase("loading");
    let proc: ReturnType<typeof Bun.spawn>;
    try {
      proc = Bun.spawn([opts.bin, ...opts.args], {
        stdin: "ignore",
        stdout: "pipe",
        stderr: "pipe",
        ...(opts.env ? { env: { ...process.env, ...opts.env } } : {}),
      });
    } catch (err) {
      setPhase("stopped");
      const msg = err instanceof Error ? err.message : String(err);
      opts.onFatal(`Failed to spawn ${opts.label}: ${msg}`, 1);
      return;
    }
    child = proc;
    const drain = Promise.allSettled([
      drainStream(proc.stdout),
      drainStream(proc.stderr),
    ]);
    void pollHealth(proc, bootStart);

    const code = await proc.exited;
    await Promise.race([drain, Bun.sleep(200)]);
    if (child === proc) child = null;
    if (opts.isStopping()) {
      setPhase("stopped");
      return;
    }

    const tail = recentLogs.slice(-15).join("\n");
    if (!everReady) {
      setPhase("stopped");
      if (tail) console.error(`[${opts.tag}] Last output:\n${tail}`);
      const reason = `${opts.label} exited during startup (code ${code}).`;
      opts.onFatal(reason, code || 1);
      return;
    }

    const attempt = recordRestartAttempt(restartTimes, Date.now());
    if (!attempt.allow) {
      setPhase("stopped");
      if (tail) console.error(`[${opts.tag}] Last output:\n${tail}`);
      opts.onFatal(
        `${opts.label} crashed repeatedly (last exit code ${code}). Stopping…`,
        code || 1,
      );
      return;
    }

    setPhase("restarting");
    console.error(
      `[${opts.tag}] ${opts.label} exited unexpectedly (code ${code}); restarting in ${attempt.delayMs / 1_000}s…`,
    );
    if (tail && !opts.verbose) {
      console.error(`[${opts.tag}] Last output:\n${tail}`);
    }
    await Bun.sleep(attempt.delayMs);
    if (!opts.isStopping()) void launch();
  }

  void launch();

  return {
    ready,
    stop: (signal?: NodeJS.Signals): Promise<number> => {
      setPhase("stopped");
      const proc = child;
      if (!proc) return Promise.resolve(0);
      try {
        proc.kill(signal);
      } catch {
        // Already exited.
      }
      return proc.exited;
    },
  };
}

// Top-level CLI validation runs inside main() so callers can import helpers without side effects.
async function main(): Promise<void> {
  const totalBytes = totalmem();
  const rawProfile = process.env.LOCAL_AI_PRESET?.trim().toLowerCase() || "";
  if (rawProfile && !Object.hasOwn(LOCAL_AI_PRESETS, rawProfile)) {
    console.error(
      `Unknown LOCAL_AI_PRESET "${rawProfile}". Valid presets: ${Object.keys(LOCAL_AI_PRESETS).join(", ")}.`,
    );
    process.exit(1);
  }
  const profileAuto = !rawProfile;
  const profile = (rawProfile ||
    selectDefaultPresetForMemory(totalBytes)) as LocalAiPreset;
  const selectedProfile = LOCAL_AI_PRESETS[profile];

  const rawLlmPreset =
    process.env.LLM_PRESET?.trim().toLowerCase() || selectedProfile.llmPreset;
  if (!Object.hasOwn(LLM_PRESETS, rawLlmPreset)) {
    console.error(
      `Unknown LLM_PRESET "${rawLlmPreset}". Valid presets: ${Object.keys(LLM_PRESETS).join(", ")}.`,
    );
    process.exit(1);
  }
  const llmPreset = rawLlmPreset as LlmPreset;
  const selectedLlm = LLM_PRESETS[llmPreset];

  const rawSttPreset =
    process.env.STT_PRESET?.trim().toLowerCase() || selectedProfile.sttPreset;
  if (!Object.hasOwn(STT_PRESETS, rawSttPreset)) {
    console.error(
      `Unknown STT_PRESET "${rawSttPreset}". Valid presets: ${Object.keys(STT_PRESETS).join(", ")}.`,
    );
    process.exit(1);
  }
  const sttPreset = rawSttPreset as SttPreset;
  const selectedStt = STT_PRESETS[sttPreset];

  const sleepIdleSeconds = process.env.LOCAL_AI_IDLE_SLEEP_SECONDS?.trim()
    ? parseBoundedInt(
        process.env.LOCAL_AI_IDLE_SLEEP_SECONDS.trim(),
        "LOCAL_AI_IDLE_SLEEP_SECONDS",
        -1,
        86_400,
      )
    : DEFAULT_IDLE_SLEEP_SECONDS;

  const offline = parseEnvFlag(process.env.OFFLINE);
  const verbose = parseEnvFlag(process.env.LOCAL_AI_VERBOSE);
  const ttsEnabled = parseLocalTtsEnabled(process.env.LOCAL_TTS);
  const publicLlmPort = parseBoundedInt(
    process.env.LLM_PORT?.trim() || "8080",
    "LLM_PORT",
    1,
    65_535,
  );
  const publicSttPort = parseBoundedInt(
    process.env.STT_PORT?.trim() || "8081",
    "STT_PORT",
    1,
    65_535,
  );
  const publicTtsPort = ttsEnabled
    ? parseBoundedInt(
        process.env.TTS_PORT?.trim() || "8082",
        "TTS_PORT",
        1,
        65_535,
      )
    : null;
  const portError = validateLocalAiPorts(
    publicLlmPort,
    publicSttPort,
    publicTtsPort,
  );
  if (portError) {
    console.error(portError);
    process.exit(1);
  }

  const llmCtxSize = process.env.LLM_CTX_SIZE?.trim()
    ? String(
        parseBoundedInt(
          process.env.LLM_CTX_SIZE.trim(),
          "LLM_CTX_SIZE",
          512,
          131_072,
        ),
      )
    : selectedLlm.ctxSize;

  const rawKvType = process.env.LLM_KV_TYPE?.trim().toLowerCase() || "q8_0";
  if (!VALID_KV_TYPES.has(rawKvType as KvType)) {
    console.error(
      `Invalid LLM_KV_TYPE "${rawKvType}". Expected f16, q8_0, or q4_0.`,
    );
    process.exit(1);
  }
  const llmKvType = rawKvType as KvType;

  const llmRepo = process.env.LLM_REPO?.trim() || selectedLlm.repo;
  const llmModelPath = process.env.LLM_MODEL?.trim() || "";
  const sttModelPath = process.env.STT_MODEL?.trim() || "";
  for (const [label, path] of [
    ["LLM_MODEL", llmModelPath],
    ["STT_MODEL", sttModelPath],
  ] as const) {
    if (path && !existsSync(path)) {
      console.error(`${label} file not found: ${path}`);
      process.exit(1);
    }
  }
  const sttRepo = process.env.STT_REPO?.trim() || selectedStt.repo;
  const corsOrigins = process.env.CORS_ORIGINS?.trim() || DEFAULT_CORS_ORIGINS;

  const llamaBin = findBinary("llama-server");
  if (!llamaBin) {
    console.error(
      "Missing llama-server. Install with:\n  brew install llama.cpp",
    );
    process.exit(1);
  }

  const macWired = readMacWiredMemory();
  const rawTtsDevice = process.env.TTS_DEVICE?.trim().toLowerCase() || "auto";
  if (!VALID_TTS_DEVICES.has(rawTtsDevice)) {
    console.error(
      `Invalid TTS_DEVICE "${rawTtsDevice}". Expected auto, gpu, or cpu.`,
    );
    process.exit(1);
  }
  const hasKnownWeights =
    !llmModelPath &&
    !sttModelPath &&
    !process.env.LLM_REPO?.trim() &&
    !process.env.STT_REPO?.trim();
  const baseAiGb = selectedLlm.estimatedWiredGb + selectedStt.estimatedWiredGb;
  const resolvedTtsDevice = ttsEnabled
    ? resolveTtsDevice({
        raw: rawTtsDevice,
        macWired,
        baseAiGb,
        hasKnownWeights,
      })
    : "cpu";
  const estimatedAiGb =
    baseAiGb + (ttsEnabled && resolvedTtsDevice === "gpu" ? TTS_GPU_WIRED_GB : 0);
  const lighterAdvice =
    profile === "best"
      ? " Try:\n  LOCAL_AI_PRESET=balanced bun run local-ai"
      : profile === "balanced"
        ? " Try:\n  LOCAL_AI_PRESET=light bun run local-ai"
        : " Close other GPU-heavy apps to free wired memory.";
  let wiredSummary = "";
  if (macWired) {
    const limitGb = macWired.wireLimitBytes / 1e9;
    const currentGb = macWired.currentWiredBytes / 1e9;
    if (hasKnownWeights) {
      const check = evaluateWiredHeadroom({
        ...macWired,
        estimatedAiGb,
      });
      wiredSummary = `  Wired headroom: ${check.availableGb.toFixed(1)} GB free now / ${limitGb.toFixed(1)} GB limit (~${estimatedAiGb.toFixed(1)} GB AI → ~${check.projectedFreeGb.toFixed(1)} GB left)\n`;
      if (check.level !== "ok") {
        const tag = check.level === "critical" ? "CRITICAL" : "Warning";
        console.warn(
          `${tag}: low macOS wired headroom (${currentGb.toFixed(1)} / ${limitGb.toFixed(1)} GB used; ~${estimatedAiGb.toFixed(1)} GB AI leaves ~${check.projectedFreeGb.toFixed(1)} GB — risk of coreaudiod/app stalls).${lighterAdvice}`,
        );
      }
    } else {
      wiredSummary = `  Wired headroom: ${(limitGb - currentGb).toFixed(1)} GB free now / ${limitGb.toFixed(1)} GB limit\n`;
    }
  } else if (hasKnownWeights && estimatedAiGb > (totalBytes / 1e9) * 0.7) {
    console.warn(
      `Warning: estimated AI memory (~${estimatedAiGb.toFixed(1)} GB) exceeds 70% of detected RAM (${Math.round(totalBytes / GIB)} GB).${lighterAdvice}`,
    );
  }

  const allowedOrigins = new Set(
    corsOrigins
      .split(",")
      .map((origin) => origin.trim().replace(/\/+$/, ""))
      .filter(Boolean),
  );
  const [internalLlmPort, internalSttPort, internalTtsPort] =
    await pickFreeLoopbackPorts(ttsEnabled ? 3 : 2);
  const phases: Record<"LLM" | "STT" | "TTS", ServerPhase> = {
    LLM: "loading",
    STT: "loading",
    TTS: "loading",
  };

  // Bind CORS proxies before downloads/spawns so the browser receives 503 status instead of Failed to fetch.
  const proxyEntries: Array<
    readonly [
      listenPort: number,
      upstreamPort: number,
      tag: "LLM" | "STT" | "TTS",
    ]
  > = [
    [publicLlmPort, internalLlmPort, "LLM"],
    [publicSttPort, internalSttPort, "STT"],
    ...(publicTtsPort !== null && internalTtsPort !== undefined
      ? [[publicTtsPort, internalTtsPort, "TTS"] as const]
      : []),
  ];
  const proxies: Array<ReturnType<typeof Bun.serve>> = [];
  for (const [listenPort, upstreamPort, tag] of proxyEntries) {
    try {
      proxies.push(
        startCorsProxy(listenPort, upstreamPort, allowedOrigins, () =>
          getUnavailableMessageForPhase(phases[tag]),
        ),
      );
    } catch (err) {
      for (const proxy of proxies) void proxy.stop(true);
      if ((err as { code?: string })?.code === "EADDRINUSE") {
        console.error(
          `Port ${listenPort} (${tag}) is already in use — stop the other process or set LLM_PORT / STT_PORT / TTS_PORT.`,
        );
        process.exit(1);
      }
      throw err;
    }
  }

  const llamaArgs = buildLlamaServerArgs({
    modelPath: llmModelPath || undefined,
    hfRepo: llmRepo,
    port: internalLlmPort,
    ctxSize: llmCtxSize,
    disableThinking: selectedLlm.disableThinking,
    swaFull: selectedLlm.swaFull,
    kvType: llmKvType,
    sleepIdleSeconds,
    offline,
  });

  const sttArgs = buildSttServerArgs({
    port: internalSttPort,
    ctxSize: selectedStt.ctxSize,
    modelPath: sttModelPath || undefined,
    hfRepo: sttRepo,
    sleepIdleSeconds,
    offline,
  });
  const sttDisplayModel = sttModelPath || sttRepo;
  const sleepLabel =
    sleepIdleSeconds > 0 ? `${sleepIdleSeconds}s idle sleep` : "no idle sleep";

  const modeTags = [
    ...(offline ? ["offline"] : []),
    ...(verbose ? ["verbose"] : []),
  ];
  const ttsDeviceLabel =
    resolvedTtsDevice === "gpu" ? "hybrid WebGPU" : "CPU";
  const ttsLine =
    publicTtsPort !== null
      ? `  TTS: http://localhost:${publicTtsPort}/v1 (Supertone/supertonic-3, ${ttsDeviceLabel})\n`
      : `  TTS: disabled (LOCAL_TTS=0)\n`;
  console.log(
    `Starting local AI [${profile}${profileAuto ? " (auto)" : ""}, ${sleepLabel}]${modeTags.length > 0 ? ` (${modeTags.join(", ")})` : ""}:\n` +
      `  LLM: http://localhost:${publicLlmPort}/v1 (${llmModelPath || llmRepo}, preset: ${llmPreset}, ctx: ${llmCtxSize}, kv: ${llmKvType})\n` +
      `  STT: http://localhost:${publicSttPort}/v1 (${sttDisplayModel}, preset: ${sttPreset})\n` +
      ttsLine +
      wiredSummary +
      `  Allowed origins: ${Array.from(allowedOrigins).join(", ")}\n` +
      `Tip: If your browser blocks or prompts for localhost access, allow "Apps on device" (Site settings) and reload.\n` +
      `Press Ctrl+C to stop all servers.`,
  );

  let stopping = false;
  let resolveDone!: (exitCode: number) => void;
  const donePromise = new Promise<number>((resolve) => {
    resolveDone = resolve;
  });
  const finish = (code: number): void => {
    if (stopping) return;
    stopping = true;
    resolveDone(code);
  };
  const onFatal = (reason: string, code: number): void => {
    if (stopping) return;
    console.error(reason);
    finish(code);
  };

  const llmServer = startManagedServer({
    tag: "LLM",
    label: "llama-server (LLM)",
    bin: llamaBin,
    args: llamaArgs,
    internalPort: internalLlmPort,
    verbose,
    setPhase: (p) => {
      phases.LLM = p;
    },
    isStopping: () => stopping,
    onFatal,
  });
  const sttServer = startManagedServer({
    tag: "STT",
    label: "llama-server (STT)",
    bin: llamaBin,
    args: sttArgs,
    internalPort: internalSttPort,
    verbose,
    setPhase: (p) => {
      phases.STT = p;
    },
    isStopping: () => stopping,
    onFatal,
  });

  const ttsServer =
    publicTtsPort !== null && internalTtsPort !== undefined
      ? startManagedServer({
          tag: "TTS",
          label: "Supertonic 3 (TTS)",
          bin: process.execPath,
          args: [join(import.meta.dir, "supertonic-tts.ts")],
          env: {
            TTS_PORT: String(internalTtsPort),
            TTS_DEVICE: resolvedTtsDevice,
            ...(process.env.TTS_MODEL_DIR
              ? { TTS_MODEL_DIR: process.env.TTS_MODEL_DIR }
              : {}),
            ...(process.env.TTS_STEPS
              ? { TTS_STEPS: process.env.TTS_STEPS }
              : {}),
            OFFLINE: offline ? "1" : "0",
          },
          internalPort: internalTtsPort,
          verbose,
          setPhase: (p) => {
            phases.TTS = p;
          },
          isStopping: () => stopping,
          onFatal,
        })
      : null;

  const managedServers = [
    llmServer,
    sttServer,
    ...(ttsServer ? [ttsServer] : []),
  ];

  void Promise.all([
    llmServer.ready,
    sttServer.ready,
    ...(ttsServer ? [ttsServer.ready] : []),
  ]).then((times) => {
    if (stopping) return;
    const [llmMs, sttMs, ttsMs] = times;
    const ttsSummary =
      ttsMs !== undefined && publicTtsPort !== null
        ? ` · TTS :${publicTtsPort} (${(ttsMs / 1_000).toFixed(1)}s)`
        : "";
    console.log(
      `Ready — LLM :${publicLlmPort} (${(llmMs / 1_000).toFixed(1)}s) · STT :${publicSttPort} (${(sttMs / 1_000).toFixed(1)}s)${ttsSummary}`,
    );
  });

  const handleSignal = (code: number): void => {
    if (stopping) {
      for (const srv of managedServers) void srv.stop("SIGKILL");
      process.exit(code);
    }
    finish(code);
  };
  process.on("SIGINT", () => handleSignal(130));
  process.on("SIGTERM", () => handleSignal(143));

  const exitCode = await donePromise;
  for (const proxy of proxies) void proxy.stop(true);
  const stopPromises = managedServers.map((srv) => srv.stop());
  let allExited = false;
  await Promise.race([
    Promise.allSettled(stopPromises).then(() => {
      allExited = true;
    }),
    Bun.sleep(3_000),
  ]);
  if (!allExited) {
    for (const srv of managedServers) void srv.stop("SIGKILL");
    await Promise.race([Promise.allSettled(stopPromises), Bun.sleep(500)]);
  }
  process.exit(exitCode);
}

if (import.meta.main) {
  await main();
}
