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

const llamaArgs = [
  ...(llmModelPath ? ["-m", llmModelPath] : ["-hf", llmRepo]),
  "--host",
  "127.0.0.1",
  "--port",
  llmPort,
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
  corsOrigins,
];

const whisperArgs = [
  "-m",
  whisperModelPath,
  "--host",
  "127.0.0.1",
  "--port",
  sttPort,
  "--inference-path",
  "/v1/audio/transcriptions",
];

console.log(
  `Starting local AI:\n` +
    `  LLM: http://localhost:${llmPort}/v1 (${llmModelPath || llmRepo}, preset: ${llmPreset})\n` +
    `  STT: http://localhost:${sttPort}/v1 (${whisperModelPath})\n` +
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
