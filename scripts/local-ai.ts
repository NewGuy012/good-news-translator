import { existsSync } from "node:fs";
import { totalmem } from "node:os";
import { join } from "node:path";
import { parseArgs, styleText } from "node:util";
import { formatIdleDuration, parseEnvFlag } from "./local-utils.ts";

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
const DEFAULT_IDLE_SLEEP_SECONDS = 2_700;
const DEFAULT_IDLE_EXIT_SECONDS = 5_400;
const WIRED_HEADROOM_WARN_GB = 4.0;
const WIRED_HEADROOM_CRITICAL_GB = 2.0;
export const TTS_GPU_WIRED_GB = 0.45;
const VALID_TTS_DEVICES = new Set(["auto", "gpu", "cpu"]);

export interface LocalAiCliOptions {
  preset?: LocalAiPreset;
  interactive?: boolean;
  offline?: boolean;
  noTts?: boolean;
  ttsCpu?: boolean;
  idleSleepSeconds?: number;
  idleExitSeconds?: number;
  verbose?: boolean;
  help?: boolean;
}

export function formatLocalAiHelp(): string {
  return [
    "Usage: bun run local-ai [light|balanced|best] [options]",
    "",
    "Starts local translation (LLM), speech-to-text (STT), and Booth Voice (TTS).",
    "When no preset is given, one is picked automatically for your computer's memory.",
    "",
    "Options:",
    "  -p, --preset <name>    Preset: light (8–16 GB), balanced (24 GB), best (32 GB+)",
    "  -i, --interactive      Pick a preset interactively in the terminal",
    "      --offline          Use cached models only (no downloads)",
    "      --no-tts           Skip Booth Voice (Supertonic 3 TTS)",
    "      --tts-cpu          Run Booth Voice on CPU instead of GPU",
    "      --idle-sleep <m>   Release GPU/TTS memory after idle minutes (default: 45, 0 = off)",
    "      --idle-exit <m>    Shut down completely after idle minutes (default: 90, 0 = off)",
    "  -v, --verbose          Show full server logs",
    "  -h, --help             Show this help message",
    "",
    "Advanced: LLM_PORT, STT_PORT, TTS_PORT, LLM_MODEL, STT_MODEL, LLM_REPO, STT_REPO,",
    "          LLM_CTX_SIZE, LLM_KV_TYPE, TTS_STEPS, TTS_MODEL_DIR, CORS_ORIGINS",
  ].join("\n");
}

function parseMinutesFlag(
  raw: string,
  flag: string,
): { ok: true; seconds: number } | { ok: false; error: string } {
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) {
    return {
      ok: false,
      error: `Invalid ${flag} "${raw}". Expected whole minutes 0–1440 (0 disables).`,
    };
  }
  const minutes = Number(trimmed);
  if (!Number.isSafeInteger(minutes) || minutes > 1_440) {
    return {
      ok: false,
      error: `Invalid ${flag} "${raw}". Expected whole minutes 0–1440 (0 disables).`,
    };
  }
  return { ok: true, seconds: minutes * 60 };
}

export function parseLocalAiCli(
  argv: string[],
): { ok: true; options: LocalAiCliOptions } | { ok: false; error: string } {
  let parsed: ReturnType<typeof parseArgs>;
  try {
    parsed = parseArgs({
      args: argv,
      allowPositionals: true,
      strict: true,
      options: {
        preset: { type: "string", short: "p" },
        interactive: { type: "boolean", short: "i" },
        offline: { type: "boolean" },
        "no-tts": { type: "boolean" },
        "tts-cpu": { type: "boolean" },
        "idle-sleep": { type: "string" },
        "idle-exit": { type: "string" },
        verbose: { type: "boolean", short: "v" },
        help: { type: "boolean", short: "h" },
      },
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return {
      ok: false,
      error: `${msg} Run "bun run local-ai --help" for usage.`,
    };
  }

  const { values, positionals } = parsed;
  if (values.help === true) {
    return { ok: true, options: { help: true } };
  }
  if (positionals.length > 1) {
    return {
      ok: false,
      error: `Unexpected extra arguments: ${positionals.slice(1).join(" ")}. Run "bun run local-ai --help" for usage.`,
    };
  }

  let posPreset: LocalAiPreset | undefined;
  if (positionals.length === 1) {
    const candidate = positionals[0].trim().toLowerCase();
    if (!Object.hasOwn(LOCAL_AI_PRESETS, candidate)) {
      return {
        ok: false,
        error: `Unknown preset "${positionals[0]}". Expected ${Object.keys(LOCAL_AI_PRESETS).join(", ")}.`,
      };
    }
    posPreset = candidate as LocalAiPreset;
  }

  let flagPreset: LocalAiPreset | undefined;
  if (typeof values.preset === "string") {
    const candidate = values.preset.trim().toLowerCase();
    if (!Object.hasOwn(LOCAL_AI_PRESETS, candidate)) {
      return {
        ok: false,
        error: `Unknown preset "${values.preset}". Expected ${Object.keys(LOCAL_AI_PRESETS).join(", ")}.`,
      };
    }
    flagPreset = candidate as LocalAiPreset;
  }

  if (posPreset && flagPreset && posPreset !== flagPreset) {
    return {
      ok: false,
      error: `Conflicting presets "${posPreset}" and "--preset ${flagPreset}". Specify only one.`,
    };
  }

  const options: LocalAiCliOptions = {};
  const preset = flagPreset ?? posPreset;
  if (values.interactive === true && preset) {
    return {
      ok: false,
      error:
        "Cannot combine --interactive with an explicit preset. Specify only one.",
    };
  }
  if (preset) options.preset = preset;
  if (values.interactive === true) options.interactive = true;
  if (values.offline === true) options.offline = true;
  if (values["no-tts"] === true) options.noTts = true;
  if (values["tts-cpu"] === true) options.ttsCpu = true;
  if (values.verbose === true) options.verbose = true;

  if (typeof values["idle-sleep"] === "string") {
    const sleep = parseMinutesFlag(values["idle-sleep"], "--idle-sleep");
    if (!sleep.ok) return sleep;
    options.idleSleepSeconds = sleep.seconds;
  }
  if (typeof values["idle-exit"] === "string") {
    const exit = parseMinutesFlag(values["idle-exit"], "--idle-exit");
    if (!exit.ok) return exit;
    options.idleExitSeconds = exit.seconds;
  }

  return { ok: true, options };
}

export function createIdleMonitor(opts: {
  timeoutMs: number;
  onIdle: () => void;
}) {
  let armed = false;
  let stopped = false;
  let inFlight = 0;
  let timer: Timer | null = null;

  const clear = (): void => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
  };

  const schedule = (): void => {
    clear();
    if (!armed || stopped || inFlight > 0 || opts.timeoutMs <= 0) return;
    timer = setTimeout(() => {
      timer = null;
      if (!armed || stopped || inFlight > 0) return;
      stopped = true;
      opts.onIdle();
    }, opts.timeoutMs);
  };

  return {
    arm(): void {
      if (stopped || armed) return;
      armed = true;
      schedule();
    },
    beginRequest(): () => void {
      inFlight += 1;
      clear();
      let ended = false;
      return () => {
        if (ended) return;
        ended = true;
        inFlight = Math.max(0, inFlight - 1);
        if (inFlight === 0) schedule();
      };
    },
    stop(): void {
      stopped = true;
      clear();
    },
  };
}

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

function buildBaseLlamaArgs(opts: {
  modelPath?: string;
  hfRepo?: string;
  port: number;
  ctxSize: string;
  cacheRam: string;
  kvType: KvType;
  sleepIdleSeconds?: number;
  offline?: boolean;
}): string[] {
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
    opts.kvType,
    "--cache-type-v",
    opts.kvType,
    "--cache-ram",
    opts.cacheRam,
    "-ngl",
    "all",
    ...(opts.sleepIdleSeconds && opts.sleepIdleSeconds > 0
      ? ["--sleep-idle-seconds", String(opts.sleepIdleSeconds)]
      : []),
    "--cors-origins",
    "localhost",
  ];
}

export function buildLlamaServerArgs(opts: LlamaServerArgsOptions): string[] {
  return [
    ...buildBaseLlamaArgs({
      ...opts,
      cacheRam: "256",
      kvType: opts.kvType ?? "q8_0",
    }),
    "--no-mmproj",
    "--jinja",
    ...(opts.disableThinking
      ? ["--chat-template-kwargs", '{"enable_thinking":false}']
      : []),
    ...(opts.swaFull ? ["--swa-full"] : []),
    "--cache-reuse",
    String(opts.cacheReuse ?? 256),
  ];
}

export function buildSttServerArgs(opts: SttServerArgsOptions): string[] {
  // Greedy decoding (--temp 0) avoids sampling noise; q8_0 KV + --cache-ram 0 trim RSS.
  return [
    ...buildBaseLlamaArgs({ ...opts, cacheRam: "0", kvType: "q8_0" }),
    "--temp",
    "0",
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

function isLoopbackHostHeader(rawHost: string | null): boolean {
  if (!rawHost) return true;
  const host = rawHost.trim().toLowerCase();
  return (
    host === "localhost" ||
    host.startsWith("localhost:") ||
    host === "127.0.0.1" ||
    host.startsWith("127.0.0.1:") ||
    host === "[::1]" ||
    host.startsWith("[::1]:")
  );
}

function parseBoundedInt(
  raw: string,
  label: string,
  min: number,
  max: number,
): number {
  const value = Number(raw);
  if (!Number.isInteger(value) || value < min || value > max) {
    console.error(
      formatErrorLine(`Invalid ${label} "${raw}". Expected ${min}–${max}.`),
    );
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

function buildCorsHeaders(origin: string | null, proxyTag?: string): Headers {
  const headers = new Headers({
    "Cross-Origin-Resource-Policy": "cross-origin",
  });
  if (proxyTag) headers.set("X-Gnt-Local-Ai", proxyTag);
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
  upstreamPort: number | (() => number),
  allowedOrigins: Set<string>,
  getUnavailableMessage: () => string,
  options?: {
    tag?: "LLM" | "STT" | "TTS";
    getPhase?: () => ServerPhase;
    onRequest?: () => () => void;
  },
) {
  const resolveUpstreamPort =
    typeof upstreamPort === "function" ? upstreamPort : () => upstreamPort;
  const proxyTag = options?.tag ?? "1";
  return Bun.serve({
    hostname: "127.0.0.1",
    port: listenPort,
    idleTimeout: 60,
    async fetch(req) {
      if (!isLoopbackHostHeader(req.headers.get("host"))) {
        return new Response("Forbidden host", { status: 403 });
      }
      const origin = req.headers.get("origin");
      if (
        (origin && !allowedOrigins.has(origin)) ||
        (!origin && req.headers.get("sec-fetch-site") === "cross-site")
      ) {
        return new Response("Forbidden origin", { status: 403 });
      }
      const corsHeaders = buildCorsHeaders(origin, proxyTag);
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
      // Only inference POSTs reset the idle monitor so /health and /v1/models polling never defeat auto-exit.
      const finishRequest =
        req.method === "POST" && url.pathname !== "/health"
          ? options?.onRequest?.()
          : undefined;
      let handedOffStream = false;
      const forwardHeaders = new Headers(req.headers);
      for (const name of STRIP_REQ_HEADERS) forwardHeaders.delete(name);
      try {
        const upstream = await fetch(
          `http://127.0.0.1:${resolveUpstreamPort()}${url.pathname}${url.search}`,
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
        let body = upstream.body;
        if (finishRequest && body) {
          handedOffStream = true;
          const reader =
            body.getReader() as ReadableStreamDefaultReader<Uint8Array>;
          body = new ReadableStream<Uint8Array>({
            async pull(controller) {
              try {
                const { done, value } = await reader.read();
                if (done) {
                  finishRequest();
                  controller.close();
                  return;
                }
                controller.enqueue(value);
              } catch (err) {
                finishRequest();
                controller.error(err);
              }
            },
            async cancel(reason) {
              finishRequest();
              await reader.cancel(reason).catch(() => {});
            },
          });
        }
        return new Response(body, {
          status: upstream.status,
          statusText: upstream.statusText,
          headers: resHeaders,
        });
      } catch {
        if (req.signal.aborted) return new Response(null, { status: 499 });
        const phase = options?.getPhase?.();
        const isLoading =
          phase === undefined ||
          phase === "downloading" ||
          phase === "loading" ||
          phase === "restarting";
        corsHeaders.set("content-type", "application/json");
        return new Response(
          JSON.stringify({ error: { message: getUnavailableMessage() } }),
          { status: isLoading ? 503 : 502, headers: corsHeaders },
        );
      } finally {
        if (!handedOffStream) finishRequest?.();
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

async function probeExistingLocalAi(
  port: number,
): Promise<"ready" | "loading" | null> {
  try {
    const res = await fetch(`http://127.0.0.1:${port}/health`, {
      signal: AbortSignal.timeout(1_000),
    });
    await res.body?.cancel();
    if (!res.headers.has("x-gnt-local-ai")) return null;
    return res.status === 503 ? "loading" : "ready";
  } catch {
    return null;
  }
}

function getBroadcastUrl(allowedOrigins: Set<string>): string {
  const firstOrigin = allowedOrigins.values().next().value;
  const base =
    firstOrigin ?? "https://good-news-translator.juyoung-m-yoo.workers.dev";
  return `${base}/host`;
}

export type ServerTag = "LLM" | "STT" | "TTS";

type StyleFormat = Parameters<typeof styleText>[0];

function paint(
  format: StyleFormat,
  text: string,
  stream: NodeJS.WriteStream = process.stdout,
): string {
  return styleText(format, text, { stream });
}

const PRESET_RAM_LABELS: Record<LocalAiPreset, string> = {
  light: "8–16 GB",
  balanced: "24 GB",
  best: "32 GB+",
};

export type PresetPickerAction =
  | { type: "move"; index: number }
  | { type: "confirm"; index: number }
  | { type: "cancel"; exitCode: number };

export function resolvePresetPickerKey(
  key: string,
  currentIndex: number,
  count: number,
): PresetPickerAction | null {
  if (count <= 0) return null;
  if (key === "\x03") return { type: "cancel", exitCode: 130 };
  if (key === "\x1b" || key === "q" || key === "Q") {
    return { type: "cancel", exitCode: 0 };
  }
  if (key === "\r" || key === "\n" || key === "\r\n") {
    return { type: "confirm", index: currentIndex };
  }
  if (key === "\x1b[A" || key === "\x1bOA" || key === "k" || key === "K") {
    return { type: "move", index: (currentIndex - 1 + count) % count };
  }
  if (key === "\x1b[B" || key === "\x1bOB" || key === "j" || key === "J") {
    return { type: "move", index: (currentIndex + 1) % count };
  }
  if (/^[1-9]$/.test(key)) {
    const idx = Number(key) - 1;
    if (idx < count) return { type: "move", index: idx };
  }
  return null;
}

export function formatPresetPicker(
  selectedIndex: number,
  recommended: LocalAiPreset,
  totalBytes: number,
  stream: NodeJS.WriteStream = process.stdout,
): string {
  const presets = Object.keys(LOCAL_AI_PRESETS) as LocalAiPreset[];
  const detectedGb = Math.round(totalBytes / GIB);
  const lines = [
    `${formatSectionHeader("Select preset", { stream })}  ${paint("dim", `${detectedGb} GiB · ↑/↓ · 1–${presets.length} · Enter · Esc`, stream)}`,
    "",
  ];
  for (let i = 0; i < presets.length; i++) {
    const name = presets[i];
    const cfg = LOCAL_AI_PRESETS[name];
    const estGb =
      LLM_PRESETS[cfg.llmPreset].estimatedWiredGb +
      STT_PRESETS[cfg.sttPreset].estimatedWiredGb;
    const active = i === selectedIndex;
    const marker = active ? paint(["bold", "cyan"], "❯", stream) : " ";
    const label = active
      ? paint(["bold", "cyan"], name.padEnd(8), stream)
      : paint("bold", name.padEnd(8), stream);
    const ram = PRESET_RAM_LABELS[name].padEnd(7);
    const rec =
      name === recommended ? `  ${paint("dim", "(recommended)", stream)}` : "";
    lines.push(`  ${marker} ${i + 1}. ${label}  ${ram}${rec}`);
    lines.push(
      `       ${paint("dim", `${cfg.llmPreset} + ${cfg.sttPreset} (~${estGb.toFixed(1)} GB)`, stream)}`,
    );
  }
  return lines.join("\n");
}

function promptPresetSelection(
  recommended: LocalAiPreset,
  totalBytes: number,
): Promise<
  | { cancelled: true; exitCode: number }
  | { cancelled: false; preset: LocalAiPreset }
> {
  const presets = Object.keys(LOCAL_AI_PRESETS) as LocalAiPreset[];
  let selectedIndex = Math.max(0, presets.indexOf(recommended));
  let renderedLines = 0;
  let cleaned = false;

  const restoreTerminal = (): void => {
    if (cleaned) return;
    cleaned = true;
    process.stdout.write("\x1b[?25h");
    if (process.stdin.isTTY) process.stdin.setRawMode(false);
    process.stdin.pause();
  };

  const draw = (): void => {
    const text = formatPresetPicker(
      selectedIndex,
      recommended,
      totalBytes,
      process.stdout,
    );
    const clear = renderedLines > 0 ? `\x1b[${renderedLines}A\r\x1b[J` : "";
    process.stdout.write(`${clear}${text}\n`);
    renderedLines = text.split("\n").length;
  };

  return new Promise((resolve) => {
    const finish = (
      result:
        | { cancelled: true; exitCode: number }
        | { cancelled: false; preset: LocalAiPreset },
    ): void => {
      process.stdin.removeListener("data", onData);
      process.removeListener("exit", restoreTerminal);
      if (renderedLines > 0) {
        process.stdout.write(`\x1b[${renderedLines}A\r\x1b[J`);
        renderedLines = 0;
      }
      restoreTerminal();
      resolve(result);
    };

    const onData = (chunk: Buffer | string): void => {
      const raw = typeof chunk === "string" ? chunk : chunk.toString("utf8");
      const keys: string[] = [];
      for (let i = 0; i < raw.length; i++) {
        if (
          raw[i] === "\x1b" &&
          (raw[i + 1] === "[" || raw[i + 1] === "O") &&
          raw[i + 2]
        ) {
          keys.push(raw.slice(i, i + 3));
          i += 2;
        } else if (raw[i] === "\r" && raw[i + 1] === "\n") {
          keys.push("\r\n");
          i += 1;
        } else {
          keys.push(raw[i]);
        }
      }
      let moved = false;
      for (const key of keys) {
        const action = resolvePresetPickerKey(
          key,
          selectedIndex,
          presets.length,
        );
        if (!action) continue;
        if (action.type === "move") {
          selectedIndex = action.index;
          moved = true;
        } else if (action.type === "confirm") {
          finish({ cancelled: false, preset: presets[action.index] });
          return;
        } else {
          finish({ cancelled: true, exitCode: action.exitCode });
          return;
        }
      }
      if (moved) draw();
    };

    process.stdout.write("\x1b[?25l");
    process.once("exit", restoreTerminal);
    process.stdin.setEncoding("utf8");
    process.stdin.setRawMode(true);
    process.stdin.resume();
    process.stdin.on("data", onData);
    draw();
  });
}

function formatErrorLine(
  message: string,
  stream: NodeJS.WriteStream = process.stderr,
): string {
  return `${paint(["bold", "red"], "Error:", stream)} ${message}`;
}

function formatSectionHeader(
  title: string,
  options?: { color?: "green" | "cyan"; stream?: NodeJS.WriteStream },
): string {
  const stream = options?.stream ?? process.stdout;
  return paint(
    options?.color ? ["bold", options.color] : "bold",
    title,
    stream,
  );
}

function wrapPlainLine(line: string, width: number): string[] {
  if (width <= 1 || line.length === 0) return [line];
  if (Bun.stringWidth(line) <= width) return [line];

  const out: string[] = [];
  let current = "";
  let currentWidth = 0;

  const pushHardWrapped = (word: string): void => {
    let chunk = "";
    let chunkWidth = 0;
    for (const ch of word) {
      const chWidth = Bun.stringWidth(ch);
      if (chunk && chunkWidth + chWidth > width) {
        out.push(chunk);
        chunk = ch;
        chunkWidth = chWidth;
      } else {
        chunk += ch;
        chunkWidth += chWidth;
      }
    }
    current = chunk;
    currentWidth = chunkWidth;
  };

  for (const word of line.trim().split(/\s+/)) {
    const wordWidth = Bun.stringWidth(word);
    if (!current) {
      if (wordWidth <= width) {
        current = word;
        currentWidth = wordWidth;
      } else {
        pushHardWrapped(word);
      }
    } else if (currentWidth + 1 + wordWidth <= width) {
      current += ` ${word}`;
      currentWidth += 1 + wordWidth;
    } else {
      out.push(current);
      if (wordWidth <= width) {
        current = word;
        currentWidth = wordWidth;
      } else {
        pushHardWrapped(word);
      }
    }
  }
  if (current) out.push(current);
  return out;
}

export function formatCalloutBox(
  title: string,
  lines: readonly string[],
  options?: {
    tone?: "warn" | "critical";
    maxWidth?: number;
    stream?: NodeJS.WriteStream;
  },
): string {
  const tone = options?.tone ?? "warn";
  const stream = options?.stream ?? process.stderr;
  const titleText = ` ${title} `;
  const minWidth = Math.max(24, Bun.stringWidth(titleText) + 4);
  const rawMax = options?.maxWidth ?? (stream.columns || 80) - 1;
  const totalWidth = Math.min(76, Math.max(minWidth, rawMax));
  const innerWidth = Math.max(1, totalWidth - 4);
  const topRuleCount = Math.max(1, totalWidth - 3 - Bun.stringWidth(titleText));
  const borderColor = tone === "critical" ? "red" : "yellow";

  const wrapped = lines.flatMap((line) => wrapPlainLine(line, innerWidth));
  const body = (wrapped.length > 0 ? wrapped : [""]).map((part) => {
    const pad = " ".repeat(Math.max(0, innerWidth - Bun.stringWidth(part)));
    return `${paint(borderColor, "│", stream)} ${part}${pad} ${paint(borderColor, "│", stream)}`;
  });

  return [
    `${paint(borderColor, "╭─", stream)}${paint(["bold", borderColor], titleText, stream)}${paint(borderColor, `${"─".repeat(topRuleCount)}╮`, stream)}`,
    ...body,
    paint(borderColor, `╰${"─".repeat(totalWidth - 2)}╯`, stream),
  ].join("\n");
}

export interface StartupBannerParams {
  profileLabel: string;
  idleLabel: string;
  modeTags: readonly string[];
  llm: {
    port: number;
    preset: string;
    model: string;
    ctxSize: string;
    kvType: string;
  };
  stt: {
    port: number;
    preset: string;
    model: string;
  };
  tts:
    | {
        enabled: true;
        port: number;
        deviceLabel: string;
      }
    | {
        enabled: false;
      };
  wired: {
    summary: string;
    projectedLabel?: string;
    level?: "ok" | "warn" | "critical";
  } | null;
  allowedOrigins: readonly string[];
  stream?: NodeJS.WriteStream;
}

export function formatStartupBanner(params: StartupBannerParams): {
  header: string;
  details: string;
} {
  const stream = params.stream ?? process.stdout;
  const meta = [params.profileLabel, params.idleLabel, ...params.modeTags].join(
    " · ",
  );
  const header = `${paint("bold", "Local AI", stream)}  ${paint("dim", meta, stream)}`;

  const serviceLines = [
    formatSectionHeader("Services", { stream }),
    `  ${paint("bold", "LLM", stream)}  http://localhost:${params.llm.port}/v1  ${paint("dim", `(${params.llm.preset})`, stream)}`,
    `       ${paint("dim", `${params.llm.model} · ctx ${params.llm.ctxSize} · kv ${params.llm.kvType}`, stream)}`,
    `  ${paint("bold", "STT", stream)}  http://localhost:${params.stt.port}/v1  ${paint("dim", `(${params.stt.preset})`, stream)}`,
    `       ${paint("dim", params.stt.model, stream)}`,
    params.tts.enabled
      ? `  ${paint("bold", "TTS", stream)}  http://localhost:${params.tts.port}/v1  ${paint("dim", `(${params.tts.deviceLabel})`, stream)}`
      : `  ${paint("bold", "TTS", stream)}  ${paint("dim", "disabled (--no-tts)", stream)}`,
    ...(params.tts.enabled
      ? [`       ${paint("dim", "Supertone/supertonic-3", stream)}`]
      : []),
  ];

  const accessLines = [
    formatSectionHeader(params.wired ? "Memory & Access" : "Access", {
      stream,
    }),
  ];
  if (params.wired) {
    const projected = params.wired.projectedLabel
      ? params.wired.level === "critical"
        ? paint(["bold", "red"], params.wired.projectedLabel, stream)
        : params.wired.level === "warn"
          ? paint(["bold", "yellow"], params.wired.projectedLabel, stream)
          : params.wired.projectedLabel
      : "";
    const wiredText = params.wired.projectedLabel
      ? `${params.wired.summary} → ${projected})`
      : params.wired.summary;
    accessLines.push(
      `  ${paint("dim", "Wired headroom", stream)}   ${wiredText}`,
    );
  }
  const origins =
    params.allowedOrigins.length > 0 ? params.allowedOrigins : ["(none)"];
  accessLines.push(
    `  ${paint("dim", "Allowed origins", stream)}  ${origins[0]}`,
    ...origins.slice(1).map((origin) => `${" ".repeat(19)}${origin}`),
  );

  return {
    header,
    details: `${serviceLines.join("\n")}\n\n${accessLines.join("\n")}`,
  };
}

function formatReadyBlock(params: {
  llmPort: number;
  sttPort: number;
  ttsPort: number | null;
  idleSuffix: string;
  broadcastUrl: string;
  stream?: NodeJS.WriteStream;
}): string {
  const stream = params.stream ?? process.stdout;
  const ttsSummary = params.ttsPort !== null ? ` · TTS :${params.ttsPort}` : "";
  return [
    formatSectionHeader("Ready", { color: "green", stream }),
    `  ${paint("dim", "Endpoints", stream)}  LLM :${params.llmPort} · STT :${params.sttPort}${ttsSummary}${params.idleSuffix}`,
    `  ${paint("dim", "Console", stream)}    ${paint(["bold", "cyan"], params.broadcastUrl, stream)}`,
    "",
    `  ${paint("dim", 'Tip: If your browser blocks localhost access, allow "Apps on device"', stream)}`,
    `  ${paint("dim", "     in Site settings and reload.", stream)}`,
    `  ${paint("dim", "Press Ctrl+C to stop all servers.", stream)}`,
  ].join("\n");
}

function colorizeStartupRow(
  row: StartupStatusRow,
  line: string,
  stream: NodeJS.WriteStream = process.stdout,
): string {
  if (line.length <= 5) {
    return paint(row.failed ? ["bold", "red"] : "bold", line, stream);
  }
  const tag = line.slice(0, 5);
  const rest = line.slice(5);
  if (row.readyMs !== undefined) {
    const parenIdx = rest.indexOf(" (");
    const status =
      parenIdx >= 0
        ? `${paint("green", rest.slice(0, parenIdx), stream)}${paint("dim", rest.slice(parenIdx), stream)}`
        : paint("green", rest, stream);
    return `${paint("bold", tag, stream)}${status}`;
  }
  if (row.phase === "stopped") {
    return row.failed
      ? `${paint(["bold", "red"], tag, stream)}${paint("red", rest, stream)}`
      : paint("dim", line, stream);
  }
  const statusColor = row.phase === "restarting" ? "yellow" : "cyan";
  const elapsedMatch = /\s+\d+\.\ds$/.exec(rest);
  const status = elapsedMatch
    ? `${paint(statusColor, rest.slice(0, elapsedMatch.index), stream)}${paint("dim", elapsedMatch[0], stream)}`
    : paint(statusColor, rest, stream);
  return `${paint("bold", tag, stream)}${status}`;
}

const SPINNER_FRAMES = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];

export interface StartupStatusRow {
  tag: ServerTag;
  port: number;
  phase: ServerPhase;
  elapsedMs: number;
  readyMs?: number;
  failed?: boolean;
}

export function formatStartupStatusRow(
  row: StartupStatusRow,
  tick: number,
  maxWidth: number,
): string {
  let line: string;
  if (row.readyMs !== undefined) {
    line = `[${row.tag}] Ready (:${row.port}, ${(row.readyMs / 1_000).toFixed(1)}s)`;
  } else if (row.phase === "stopped") {
    line = `[${row.tag}] ${row.failed ? "Failed" : "Stopped"}`;
  } else {
    const label =
      row.phase === "downloading"
        ? "Downloading…"
        : row.phase === "restarting"
          ? "Restarting… "
          : "Loading…    ";
    const spinner = SPINNER_FRAMES[Math.abs(tick) % SPINNER_FRAMES.length];
    const elapsed = `${(Math.max(0, row.elapsedMs) / 1_000).toFixed(1)}s`;
    line = `[${row.tag}] ${label} ${spinner} ${elapsed}`;
  }
  return maxWidth > 0 && line.length > maxWidth
    ? line.slice(0, maxWidth)
    : line;
}

export function createStartupProgressRenderer(
  entries: ReadonlyArray<{ tag: ServerTag; port: number }>,
  options?: {
    write?: (chunk: string) => void;
    getColumns?: () => number;
    now?: () => number;
    intervalMs?: number;
    indent?: string;
    colorize?: (row: StartupStatusRow, line: string) => string;
  },
) {
  const write =
    options?.write ?? ((chunk: string) => process.stdout.write(chunk));
  const getColumns =
    options?.getColumns ?? (() => process.stdout.columns || 80);
  const now = options?.now ?? (() => performance.now());
  const intervalMs = options?.intervalMs ?? 100;
  const indent = options?.indent ?? "";
  const colorize = options?.colorize;
  const startedAt = now();
  const rows: StartupStatusRow[] = entries.map((entry) => ({
    tag: entry.tag,
    port: entry.port,
    phase: "loading",
    elapsedMs: 0,
  }));
  const rowByTag = new Map(rows.map((row) => [row.tag, row]));
  let tick = 0;
  let renderedLines = 0;
  let started = false;
  let finished = false;
  let cursorHidden = false;
  let timer: Timer | null = null;

  const restoreCursor = (): void => {
    if (!cursorHidden) return;
    cursorHidden = false;
    write("\x1b[?25h");
  };

  const clearBlock = (): void => {
    if (renderedLines === 0) return;
    write(`\x1b[${renderedLines}A\r\x1b[J`);
    renderedLines = 0;
  };

  const draw = (): void => {
    const maxWidth = Math.max(20, getColumns() - 1 - indent.length);
    const elapsedMs = Math.max(0, now() - startedAt);
    let out = renderedLines > 0 ? `\x1b[${renderedLines}A` : "";
    for (const row of rows) {
      if (row.readyMs === undefined && row.phase !== "stopped") {
        row.elapsedMs = elapsedMs;
      }
      const plain = formatStartupStatusRow(row, tick, maxWidth);
      const rendered = colorize ? colorize(row, plain) : plain;
      out += `\r\x1b[2K${indent}${rendered}\n`;
    }
    write(out);
    renderedLines = rows.length;
  };

  const allSettled = (): boolean =>
    rows.every((row) => row.readyMs !== undefined || row.phase === "stopped");

  const finish = (): void => {
    if (finished) return;
    finished = true;
    if (timer !== null) {
      clearInterval(timer);
      timer = null;
    }
    if (started) draw();
    restoreCursor();
    process.removeListener("exit", restoreCursor);
  };

  return {
    isActive: (): boolean => started && !finished,
    start(): void {
      if (started || finished || rows.length === 0) return;
      started = true;
      cursorHidden = true;
      write("\x1b[?25l");
      process.once("exit", restoreCursor);
      draw();
      timer = setInterval(() => {
        tick += 1;
        draw();
      }, intervalMs);
    },
    setPhase(tag: ServerTag, phase: ServerPhase): void {
      if (finished) return;
      const row = rowByTag.get(tag);
      if (!row || row.readyMs !== undefined) return;
      row.phase = phase;
      if (started) draw();
      if (phase === "stopped" && allSettled()) finish();
    },
    setReady(tag: ServerTag, elapsedMs: number): void {
      if (finished) return;
      const row = rowByTag.get(tag);
      if (!row) return;
      row.phase = "ready";
      row.readyMs = elapsedMs;
      if (allSettled()) {
        finish();
      } else if (started) {
        draw();
      }
    },
    setFailed(tag: ServerTag): void {
      if (finished) return;
      const row = rowByTag.get(tag);
      if (!row) return;
      row.phase = "stopped";
      row.failed = true;
      if (allSettled()) {
        finish();
      } else if (started) {
        draw();
      }
    },
    logAbove(fn: () => void): void {
      if (!started || finished) {
        fn();
        return;
      }
      clearBlock();
      fn();
      draw();
    },
    finish,
  };
}

interface ManagedServerOptions {
  tag: ServerTag;
  label: string;
  bin: string;
  args: string[];
  env?: Record<string, string | undefined>;
  publicPort: number;
  internalPort: number;
  verbose: boolean;
  setPhase: (phase: ServerPhase) => void;
  isLiveStartup?: () => boolean;
  onReady?: (elapsedMs: number) => void;
  logAbove?: (fn: () => void) => void;
  isStopping: () => boolean;
  onFatal: (reason: string, code: number) => void;
}

function startManagedServer(opts: ManagedServerOptions) {
  let phase: ServerPhase = "loading";
  let everReady = false;
  let loggedDownload = false;
  let loggedLoading = false;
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
        if (!opts.verbose && !opts.isLiveStartup?.() && !loggedDownload) {
          loggedDownload = true;
          console.log(
            `  ${paint("bold", `[${opts.tag}]`)} ${paint("cyan", "Downloading model…")}`,
          );
        }
      } else if (
        phase === "downloading" &&
        /\b(?:llama_model_load|load_model|loading model)\b/i.test(line)
      ) {
        setPhase("loading");
        if (!opts.verbose && !opts.isLiveStartup?.() && !loggedLoading) {
          loggedLoading = true;
          console.log(
            `  ${paint("bold", `[${opts.tag}]`)} ${paint("cyan", "Loading model…")}`,
          );
        }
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
          if (wasReady) {
            setPhase("ready");
            console.log(
              `\n  ${paint("bold", `[${opts.tag}]`)} ${paint("green", "Recovered and ready")} ${paint("dim", `(${(elapsedMs / 1_000).toFixed(1)}s).`)}`,
            );
          } else {
            const liveAtReady = opts.isLiveStartup?.() ?? false;
            opts.onReady?.(elapsedMs);
            setPhase("ready");
            if (!liveAtReady) {
              const readyRow: StartupStatusRow = {
                tag: opts.tag,
                port: opts.publicPort,
                phase: "ready",
                elapsedMs,
                readyMs: elapsedMs,
              };
              console.log(
                `  ${colorizeStartupRow(readyRow, formatStartupStatusRow(readyRow, 0, 0))}`,
              );
            }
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
    const formatTail = (rawTail: string): string =>
      rawTail
        .split("\n")
        .map((line) => `    ${paint("dim", line, process.stderr)}`)
        .join("\n");
    const log = opts.logAbove ?? ((fn: () => void) => fn());
    if (!everReady) {
      setPhase("stopped");
      if (tail) {
        log(() =>
          console.error(
            `\n  ${paint(["bold", "red"], `[${opts.tag}]`, process.stderr)} Last output:\n${formatTail(tail)}`,
          ),
        );
      }
      const reason = `${opts.label} exited during startup (code ${code}).`;
      opts.onFatal(reason, code || 1);
      return;
    }

    const attempt = recordRestartAttempt(restartTimes, Date.now());
    if (!attempt.allow) {
      setPhase("stopped");
      if (tail) {
        log(() =>
          console.error(
            `\n  ${paint(["bold", "red"], `[${opts.tag}]`, process.stderr)} Last output:\n${formatTail(tail)}`,
          ),
        );
      }
      opts.onFatal(
        `${opts.label} crashed repeatedly (last exit code ${code}). Stopping…`,
        code || 1,
      );
      return;
    }

    setPhase("restarting");
    log(() => {
      console.error(
        `\n  ${paint(["bold", "yellow"], `[${opts.tag}]`, process.stderr)} ${opts.label} exited unexpectedly (code ${code}); restarting in ${attempt.delayMs / 1_000}s…`,
      );
      if (tail && !opts.verbose) {
        console.error(
          `  ${paint("dim", "Last output:", process.stderr)}\n${formatTail(tail)}`,
        );
      }
    });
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
  const cliResult = parseLocalAiCli(Bun.argv.slice(2));
  if (!cliResult.ok) {
    console.error(formatErrorLine(cliResult.error));
    process.exit(1);
  }
  const cli = cliResult.options;
  if (cli.help) {
    console.log(formatLocalAiHelp());
    process.exit(0);
  }

  const totalBytes = totalmem();
  let profileAuto: boolean;
  let profile: LocalAiPreset;
  if (cli.interactive) {
    if (!process.stdin.isTTY || !process.stdout.isTTY) {
      console.error(
        formatErrorLine(
          "--interactive requires a terminal (TTY). Pass a preset instead (light, balanced, best).",
        ),
      );
      process.exit(1);
    }
    const picked = await promptPresetSelection(
      selectDefaultPresetForMemory(totalBytes),
      totalBytes,
    );
    if (picked.cancelled) {
      console.log(paint("dim", "Cancelled."));
      process.exit(picked.exitCode);
    }
    profile = picked.preset;
    profileAuto = false;
  } else {
    const rawProfile =
      cli.preset || process.env.LOCAL_AI_PRESET?.trim().toLowerCase() || "";
    if (rawProfile && !Object.hasOwn(LOCAL_AI_PRESETS, rawProfile)) {
      console.error(
        formatErrorLine(
          `Unknown LOCAL_AI_PRESET "${rawProfile}". Valid presets: ${Object.keys(LOCAL_AI_PRESETS).join(", ")}.`,
        ),
      );
      process.exit(1);
    }
    profileAuto = !rawProfile;
    profile = (rawProfile ||
      selectDefaultPresetForMemory(totalBytes)) as LocalAiPreset;
  }
  const selectedProfile = LOCAL_AI_PRESETS[profile];

  const rawLlmPreset =
    process.env.LLM_PRESET?.trim().toLowerCase() || selectedProfile.llmPreset;
  if (!Object.hasOwn(LLM_PRESETS, rawLlmPreset)) {
    console.error(
      formatErrorLine(
        `Unknown LLM_PRESET "${rawLlmPreset}". Valid presets: ${Object.keys(LLM_PRESETS).join(", ")}.`,
      ),
    );
    process.exit(1);
  }
  const llmPreset = rawLlmPreset as LlmPreset;
  const selectedLlm = LLM_PRESETS[llmPreset];

  const rawSttPreset =
    process.env.STT_PRESET?.trim().toLowerCase() || selectedProfile.sttPreset;
  if (!Object.hasOwn(STT_PRESETS, rawSttPreset)) {
    console.error(
      formatErrorLine(
        `Unknown STT_PRESET "${rawSttPreset}". Valid presets: ${Object.keys(STT_PRESETS).join(", ")}.`,
      ),
    );
    process.exit(1);
  }
  const sttPreset = rawSttPreset as SttPreset;
  const selectedStt = STT_PRESETS[sttPreset];

  const sleepIdleSeconds =
    cli.idleSleepSeconds !== undefined
      ? cli.idleSleepSeconds
      : process.env.LOCAL_AI_IDLE_SLEEP_SECONDS?.trim()
        ? parseBoundedInt(
            process.env.LOCAL_AI_IDLE_SLEEP_SECONDS.trim(),
            "LOCAL_AI_IDLE_SLEEP_SECONDS",
            -1,
            86_400,
          )
        : DEFAULT_IDLE_SLEEP_SECONDS;
  const idleExitSeconds =
    cli.idleExitSeconds !== undefined
      ? cli.idleExitSeconds
      : process.env.LOCAL_AI_IDLE_EXIT_SECONDS?.trim()
        ? parseBoundedInt(
            process.env.LOCAL_AI_IDLE_EXIT_SECONDS.trim(),
            "LOCAL_AI_IDLE_EXIT_SECONDS",
            -1,
            86_400,
          )
        : DEFAULT_IDLE_EXIT_SECONDS;

  const offline = cli.offline ?? parseEnvFlag(process.env.OFFLINE);
  const verbose = cli.verbose ?? parseEnvFlag(process.env.LOCAL_AI_VERBOSE);
  const ttsEnabled = cli.noTts
    ? false
    : parseLocalTtsEnabled(process.env.LOCAL_TTS);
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
    console.error(formatErrorLine(portError));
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
      formatErrorLine(
        `Invalid LLM_KV_TYPE "${rawKvType}". Expected f16, q8_0, or q4_0.`,
      ),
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
      console.error(formatErrorLine(`${label} file not found: ${path}`));
      process.exit(1);
    }
  }
  const sttRepo = process.env.STT_REPO?.trim() || selectedStt.repo;
  const corsOrigins = process.env.CORS_ORIGINS?.trim() || DEFAULT_CORS_ORIGINS;

  const llamaBin = findBinary("llama-server");
  if (!llamaBin) {
    console.error(
      formatErrorLine(
        "Missing llama-server. Install with:\n  brew install llama.cpp",
      ),
    );
    process.exit(1);
  }

  const macWired = readMacWiredMemory();
  const rawTtsDevice = cli.ttsCpu
    ? "cpu"
    : process.env.TTS_DEVICE?.trim().toLowerCase() || "auto";
  if (!VALID_TTS_DEVICES.has(rawTtsDevice)) {
    console.error(
      formatErrorLine(
        `Invalid TTS_DEVICE "${rawTtsDevice}". Expected auto, gpu, or cpu.`,
      ),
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
    baseAiGb +
    (ttsEnabled && resolvedTtsDevice === "gpu" ? TTS_GPU_WIRED_GB : 0);
  const lighterAdvice =
    profile === "best"
      ? "Try: bun run local-ai balanced"
      : profile === "balanced"
        ? "Try: bun run local-ai light"
        : "Close other GPU-heavy apps to free wired memory.";
  let wiredInfo: StartupBannerParams["wired"] = null;
  let memoryWarning: {
    tone: "warn" | "critical";
    title: string;
    lines: string[];
  } | null = null;
  if (macWired) {
    const limitGb = macWired.wireLimitBytes / 1e9;
    const currentGb = macWired.currentWiredBytes / 1e9;
    if (hasKnownWeights) {
      const check = evaluateWiredHeadroom({
        ...macWired,
        estimatedAiGb,
      });
      wiredInfo = {
        summary: `${check.availableGb.toFixed(1)} GB free / ${limitGb.toFixed(1)} GB limit (~${estimatedAiGb.toFixed(1)} GB AI`,
        projectedLabel: `~${check.projectedFreeGb.toFixed(1)} GB left`,
        level: check.level,
      };
      if (check.level !== "ok") {
        memoryWarning = {
          tone: check.level === "critical" ? "critical" : "warn",
          title: check.level === "critical" ? "CRITICAL" : "Warning",
          lines: [
            `Low macOS wired headroom (${currentGb.toFixed(1)} / ${limitGb.toFixed(1)} GB used).`,
            `~${estimatedAiGb.toFixed(1)} GB AI leaves ~${check.projectedFreeGb.toFixed(1)} GB — risk of coreaudiod/app stalls.`,
            lighterAdvice,
          ],
        };
      }
    } else {
      wiredInfo = {
        summary: `${(limitGb - currentGb).toFixed(1)} GB free / ${limitGb.toFixed(1)} GB limit`,
      };
    }
  } else if (hasKnownWeights && estimatedAiGb > (totalBytes / GIB) * 0.7) {
    memoryWarning = {
      tone: "warn",
      title: "Warning",
      lines: [
        `Estimated AI memory (~${estimatedAiGb.toFixed(1)} GiB) exceeds 70% of detected RAM (${Math.round(totalBytes / GIB)} GiB).`,
        lighterAdvice,
      ],
    };
  }

  const allowedOrigins = new Set(
    corsOrigins
      .split(",")
      .map((origin) => origin.trim().replace(/\/+$/, ""))
      .filter(Boolean),
  );
  const broadcastUrl = getBroadcastUrl(allowedOrigins);
  const [internalLlmPort, internalSttPort, internalTtsPort] =
    await pickFreeLoopbackPorts(ttsEnabled ? 3 : 2);
  const phases: Record<"LLM" | "STT" | "TTS", ServerPhase> = {
    LLM: "loading",
    STT: "loading",
    TTS: "loading",
  };

  let stopping = false;
  let renderer: ReturnType<typeof createStartupProgressRenderer> | null = null;
  let resolveDone!: (exitCode: number) => void;
  const donePromise = new Promise<number>((resolve) => {
    resolveDone = resolve;
  });
  const finish = (code: number): void => {
    if (stopping) return;
    stopping = true;
    renderer?.finish();
    resolveDone(code);
  };
  const onFatal = (reason: string, code: number): void => {
    if (stopping) return;
    renderer?.finish();
    console.error(
      `\n${formatCalloutBox("Error", [reason], { tone: "critical", stream: process.stderr })}`,
    );
    finish(code);
  };
  const idleMonitor = createIdleMonitor({
    timeoutMs: idleExitSeconds > 0 ? idleExitSeconds * 1_000 : 0,
    onIdle: () => {
      if (stopping) return;
      console.log(
        `\n${paint("dim", `Idle for ${formatIdleDuration(idleExitSeconds)} — shutting down local AI servers.`)}`,
      );
      finish(0);
    },
  });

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
        startCorsProxy(
          listenPort,
          upstreamPort,
          allowedOrigins,
          () => getUnavailableMessageForPhase(phases[tag]),
          {
            tag,
            getPhase: () => phases[tag],
            onRequest: () => idleMonitor.beginRequest(),
          },
        ),
      );
    } catch (err) {
      for (const proxy of proxies) void proxy.stop(true);
      if ((err as { code?: string })?.code === "EADDRINUSE") {
        const existing = await probeExistingLocalAi(listenPort);
        if (existing) {
          const loadingNote =
            existing === "loading"
              ? paint("dim", " (still loading models…)")
              : "";
          console.log(
            `${paint("bold", "Local AI")}  already running on :${listenPort}${loadingNote}\n` +
              `  ${paint("dim", "Console")}  ${paint(["bold", "cyan"], broadcastUrl)}`,
          );
          process.exit(0);
        }
        console.error(
          formatErrorLine(
            `Port ${listenPort} (${tag}) is already in use by another app — stop it or set LLM_PORT / STT_PORT / TTS_PORT.`,
          ),
        );
        process.exit(1);
      }
      throw err;
    }
  }

  const explicitLlmPreset = Boolean(process.env.LLM_PRESET?.trim());
  const customLlmOverride =
    !explicitLlmPreset && Boolean(llmModelPath || process.env.LLM_REPO?.trim());
  const llamaArgs = buildLlamaServerArgs({
    modelPath: llmModelPath || undefined,
    hfRepo: llmRepo,
    port: internalLlmPort,
    ctxSize: llmCtxSize,
    disableThinking: customLlmOverride ? false : selectedLlm.disableThinking,
    swaFull: customLlmOverride ? false : selectedLlm.swaFull,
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
  const idleParts = [
    ...(sleepIdleSeconds > 0
      ? [`sleep ${formatIdleDuration(sleepIdleSeconds)}`]
      : []),
    ...(idleExitSeconds > 0
      ? [`auto-exit ${formatIdleDuration(idleExitSeconds)}`]
      : []),
  ];
  const idleLabel =
    idleParts.length > 0 ? idleParts.join(" · ") : "no idle timeout";
  const idleSuffix = idleParts.length > 0 ? ` (${idleLabel})` : "";

  const modeTags = [
    ...(offline ? ["offline"] : []),
    ...(verbose ? ["verbose"] : []),
  ];
  const ttsDeviceLabel = resolvedTtsDevice === "gpu" ? "hybrid WebGPU" : "CPU";
  const banner = formatStartupBanner({
    profileLabel: `${profile}${profileAuto ? " (auto)" : ""}`,
    idleLabel,
    modeTags,
    llm: {
      port: publicLlmPort,
      preset: llmPreset,
      model: llmModelPath || llmRepo,
      ctxSize: llmCtxSize,
      kvType: llmKvType,
    },
    stt: {
      port: publicSttPort,
      preset: sttPreset,
      model: sttDisplayModel,
    },
    tts:
      publicTtsPort !== null
        ? { enabled: true, port: publicTtsPort, deviceLabel: ttsDeviceLabel }
        : { enabled: false },
    wired: wiredInfo,
    allowedOrigins: Array.from(allowedOrigins),
  });
  console.log(banner.header);
  if (memoryWarning) {
    console.warn(
      `\n${formatCalloutBox(memoryWarning.title, memoryWarning.lines, {
        tone: memoryWarning.tone,
        stream: process.stderr,
      })}`,
    );
  }
  console.log(`\n${banner.details}\n\n${formatSectionHeader("Startup")}`);

  const useLiveProgress =
    process.stdout.isTTY === true && !verbose && process.env.TERM !== "dumb";
  if (useLiveProgress) {
    renderer = createStartupProgressRenderer(
      proxyEntries.map(([listenPort, , tag]) => ({ tag, port: listenPort })),
      {
        indent: "  ",
        colorize: (row, line) => colorizeStartupRow(row, line),
      },
    );
    renderer.start();
  }
  const makeServerHooks = (tag: ServerTag) => ({
    setPhase: (p: ServerPhase) => {
      phases[tag] = p;
      // Ready transitions go through onReady so readyMs is recorded before finishing.
      if (p !== "ready" && p !== "stopped") renderer?.setPhase(tag, p);
    },
    isLiveStartup: () => renderer?.isActive() ?? false,
    onReady: (elapsedMs: number) => renderer?.setReady(tag, elapsedMs),
    logAbove: (fn: () => void) => {
      if (renderer) renderer.logAbove(fn);
      else fn();
    },
  });

  const llmServer = startManagedServer({
    tag: "LLM",
    label: "llama-server (LLM)",
    bin: llamaBin,
    args: llamaArgs,
    publicPort: publicLlmPort,
    internalPort: internalLlmPort,
    verbose,
    ...makeServerHooks("LLM"),
    isStopping: () => stopping,
    onFatal: (reason, code) => {
      renderer?.setFailed("LLM");
      onFatal(reason, code);
    },
  });
  const sttServer = startManagedServer({
    tag: "STT",
    label: "llama-server (STT)",
    bin: llamaBin,
    args: sttArgs,
    publicPort: publicSttPort,
    internalPort: internalSttPort,
    verbose,
    ...makeServerHooks("STT"),
    isStopping: () => stopping,
    onFatal: (reason, code) => {
      renderer?.setFailed("STT");
      onFatal(reason, code);
    },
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
            TTS_IDLE_SLEEP_SECONDS: String(sleepIdleSeconds),
            ...(process.env.TTS_MODEL_DIR
              ? { TTS_MODEL_DIR: process.env.TTS_MODEL_DIR }
              : {}),
            ...(process.env.TTS_STEPS
              ? { TTS_STEPS: process.env.TTS_STEPS }
              : {}),
            OFFLINE: offline ? "1" : "0",
          },
          publicPort: publicTtsPort,
          internalPort: internalTtsPort,
          verbose,
          ...makeServerHooks("TTS"),
          isStopping: () => stopping,
          // Keep live STT and LLM captions running if optional Booth Voice TTS fails.
          onFatal: (reason) => {
            phases.TTS = "stopped";
            const box = formatCalloutBox(
              "Warning",
              ["TTS disabled after error (captions remain live).", reason],
              { tone: "warn", stream: process.stderr },
            );
            const warn = () => {
              const live = renderer?.isActive() ?? false;
              console.warn(live ? `${box}\n` : `\n${box}`);
            };
            if (renderer) renderer.logAbove(warn);
            else warn();
            renderer?.setFailed("TTS");
          },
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
  ]).then(() => {
    if (stopping) return;
    renderer?.finish();
    idleMonitor.arm();
    console.log(
      `\n${formatReadyBlock({
        llmPort: publicLlmPort,
        sttPort: publicSttPort,
        ttsPort: publicTtsPort,
        idleSuffix,
        broadcastUrl,
      })}`,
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
  idleMonitor.stop();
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
