import {
  CLOUD_PROVIDERS,
  type CloudProviderId,
  type TranslationContextItem,
  buildSermonSttPrompt,
  buildSermonTranslationMessages,
  cleanTranscriptText,
  trimBoundaryOverlap,
  validateLocalBaseUrl,
} from "../../shared/ai.ts";
import {
  type Direction,
  type Lang,
  MAX_CONTEXT_SEGMENTS,
  MAX_GLOSSARY_LENGTH,
  MAX_TEXT_LENGTH,
  resolveDirection,
} from "../../shared/protocol.ts";
import type { WhisperModelId } from "../workers/ai.worker.ts";
import { aiClient } from "./ai-client.ts";
import { translator } from "./translator.ts";

export type AiMode = "browser" | "local" | "cloud";
export type BrowserSttEngine = "whisper" | "webspeech";
export type StageOverride = "inherit" | AiMode;

export interface HostAiSettings {
  mode: AiMode;
  sttOverride: StageOverride;
  translateOverride: StageOverride;
  rawAudio: boolean;
  browserSttEngine: BrowserSttEngine;
  whisperModel: WhisperModelId;
  localSttUrl: string;
  localSttModel: string;
  localTranslateUrl: string;
  localTranslateModel: string;
  cloudProvider: CloudProviderId;
  cloudSttModel: string;
  cloudTranslateModel: string;
  glossary: string;
}

export interface CloudServerConfig {
  serverCloudEnabled: boolean;
  defaultBaseUrlOrigin: string | null;
  defaultSttModel: string;
  defaultTranslateModel: string;
}

export interface HostAuthHeaders {
  roomId: string;
  tokenHash: string;
}

export interface FallbackEvent {
  stage: "stt" | "translate";
  from: "local" | "cloud";
  message: string;
}

const SETTINGS_STORAGE_KEY = "gnt-host-ai-settings-v1";
const BYOK_STORAGE_KEY = "gnt-cloud-byok-key";
const MAX_PENDING_UTTERANCES = 4;
const LOCAL_STT_TIMEOUT_MS = 20_000;
const LOCAL_TRANSLATE_TIMEOUT_MS = 15_000;
const SAMPLE_RATE = 16_000;

export const WHISPER_LARGE_TURBO_MODEL: WhisperModelId =
  "onnx-community/whisper-large-v3-turbo";

export const DEFAULT_HOST_AI_SETTINGS: HostAiSettings = {
  mode: "browser",
  sttOverride: "inherit",
  translateOverride: "inherit",
  rawAudio: false,
  browserSttEngine: "whisper",
  whisperModel: "onnx-community/whisper-base",
  localSttUrl: "http://localhost:8080/v1",
  localSttModel: "whisper-large-v3-turbo",
  localTranslateUrl: "http://localhost:11434/v1",
  localTranslateModel: "qwen2.5:7b",
  cloudProvider: "openai",
  cloudSttModel: CLOUD_PROVIDERS.openai.sttModel,
  cloudTranslateModel: CLOUD_PROVIDERS.openai.translateModel,
  glossary: "",
};

const VALID_MODES = new Set<string>(["browser", "local", "cloud"]);
const VALID_OVERRIDES = new Set<string>(["inherit", "browser", "local", "cloud"]);
const VALID_WHISPER = new Set<string>([
  "onnx-community/whisper-large-v3-turbo",
  "onnx-community/whisper-base",
  "onnx-community/whisper-tiny",
]);
const VALID_CLOUD_PROVIDERS = new Set<string>([
  "server",
  ...Object.keys(CLOUD_PROVIDERS),
]);

function readString(value: unknown, fallback: string, maxLen = 256): string {
  return typeof value === "string" ? value.slice(0, maxLen) : fallback;
}

export function loadHostAiSettings(): HostAiSettings {
  try {
    const raw = localStorage.getItem(SETTINGS_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_HOST_AI_SETTINGS };
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    return {
      mode: VALID_MODES.has(String(parsed.mode))
        ? (parsed.mode as AiMode)
        : DEFAULT_HOST_AI_SETTINGS.mode,
      sttOverride: VALID_OVERRIDES.has(String(parsed.sttOverride))
        ? (parsed.sttOverride as StageOverride)
        : DEFAULT_HOST_AI_SETTINGS.sttOverride,
      translateOverride: VALID_OVERRIDES.has(String(parsed.translateOverride))
        ? (parsed.translateOverride as StageOverride)
        : DEFAULT_HOST_AI_SETTINGS.translateOverride,
      rawAudio: parsed.rawAudio === true,
      browserSttEngine:
        parsed.browserSttEngine === "webspeech" ? "webspeech" : "whisper",
      whisperModel: VALID_WHISPER.has(String(parsed.whisperModel))
        ? (parsed.whisperModel as WhisperModelId)
        : DEFAULT_HOST_AI_SETTINGS.whisperModel,
      localSttUrl: readString(
        parsed.localSttUrl,
        DEFAULT_HOST_AI_SETTINGS.localSttUrl,
      ),
      localSttModel: readString(
        parsed.localSttModel,
        DEFAULT_HOST_AI_SETTINGS.localSttModel,
        128,
      ),
      localTranslateUrl: readString(
        parsed.localTranslateUrl,
        DEFAULT_HOST_AI_SETTINGS.localTranslateUrl,
      ),
      localTranslateModel: readString(
        parsed.localTranslateModel,
        DEFAULT_HOST_AI_SETTINGS.localTranslateModel,
        128,
      ),
      cloudProvider: VALID_CLOUD_PROVIDERS.has(String(parsed.cloudProvider))
        ? (parsed.cloudProvider as CloudProviderId)
        : DEFAULT_HOST_AI_SETTINGS.cloudProvider,
      cloudSttModel: readString(
        parsed.cloudSttModel,
        DEFAULT_HOST_AI_SETTINGS.cloudSttModel,
        128,
      ),
      cloudTranslateModel: readString(
        parsed.cloudTranslateModel,
        DEFAULT_HOST_AI_SETTINGS.cloudTranslateModel,
        128,
      ),
      glossary: readString(parsed.glossary, "", MAX_GLOSSARY_LENGTH),
    };
  } catch {
    return { ...DEFAULT_HOST_AI_SETTINGS };
  }
}

export function saveHostAiSettings(settings: HostAiSettings): void {
  try {
    localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(settings));
  } catch {
    // Ignore storage write errors.
  }
}

export function loadCloudByokKey(): string {
  try {
    return sessionStorage.getItem(BYOK_STORAGE_KEY) ?? "";
  } catch {
    return "";
  }
}

export function saveCloudByokKey(key: string): void {
  try {
    if (key.trim()) {
      sessionStorage.setItem(BYOK_STORAGE_KEY, key.trim());
    } else {
      sessionStorage.removeItem(BYOK_STORAGE_KEY);
    }
  } catch {
    // Ignore sessionStorage restrictions.
  }
}

export function resolveEffectiveEngines(settings: HostAiSettings): {
  stt: AiMode;
  translate: AiMode;
} {
  return {
    stt: settings.sttOverride === "inherit" ? settings.mode : settings.sttOverride,
    translate:
      settings.translateOverride === "inherit"
        ? settings.mode
        : settings.translateOverride,
  };
}

export function shouldEnableInterim(settings: HostAiSettings): boolean {
  const { stt } = resolveEffectiveEngines(settings);
  if (stt !== "browser") return false;
  if (settings.browserSttEngine === "webspeech") return true;
  return settings.whisperModel !== WHISPER_LARGE_TURBO_MODEL;
}

export function encodeWav16kMono(samples: Float32Array): Blob {
  const bytesPerSample = 2;
  const dataBytes = samples.length * bytesPerSample;
  const buffer = new ArrayBuffer(44 + dataBytes);
  const view = new DataView(buffer);

  const writeAscii = (offset: number, value: string) => {
    for (let i = 0; i < value.length; i++) {
      view.setUint8(offset + i, value.charCodeAt(i));
    }
  };

  writeAscii(0, "RIFF");
  view.setUint32(4, 36 + dataBytes, true);
  writeAscii(8, "WAVE");
  writeAscii(12, "fmt ");
  view.setUint32(16, 16, true); // PCM chunk size
  view.setUint16(20, 1, true); // PCM format
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, SAMPLE_RATE, true);
  view.setUint32(28, SAMPLE_RATE * bytesPerSample, true);
  view.setUint16(32, bytesPerSample, true);
  view.setUint16(34, 16, true); // bits per sample
  writeAscii(36, "data");
  view.setUint32(40, dataBytes, true);

  let offset = 44;
  for (let i = 0; i < samples.length; i++) {
    const clamped = Math.max(-1, Math.min(1, samples[i]));
    view.setInt16(
      offset,
      clamped < 0 ? Math.round(clamped * 0x8000) : Math.round(clamped * 0x7fff),
      true,
    );
    offset += 2;
  }
  return new Blob([buffer], { type: "audio/wav" });
}

export async function fetchCloudConfig(): Promise<CloudServerConfig> {
  try {
    const res = await fetch("/api/ai/config");
    if (!res.ok) throw new Error("config fetch failed");
    const data = (await res.json()) as Partial<CloudServerConfig>;
    return {
      serverCloudEnabled: data.serverCloudEnabled === true,
      defaultBaseUrlOrigin:
        typeof data.defaultBaseUrlOrigin === "string"
          ? data.defaultBaseUrlOrigin
          : null,
      defaultSttModel:
        typeof data.defaultSttModel === "string"
          ? data.defaultSttModel
          : CLOUD_PROVIDERS.openai.sttModel,
      defaultTranslateModel:
        typeof data.defaultTranslateModel === "string"
          ? data.defaultTranslateModel
          : CLOUD_PROVIDERS.openai.translateModel,
    };
  } catch {
    return {
      serverCloudEnabled: false,
      defaultBaseUrlOrigin: null,
      defaultSttModel: CLOUD_PROVIDERS.openai.sttModel,
      defaultTranslateModel: CLOUD_PROVIDERS.openai.translateModel,
    };
  }
}

export async function testLocalEndpoint(
  rawUrl: string,
): Promise<{ ok: boolean; message: string }> {
  const baseUrl = validateLocalBaseUrl(rawUrl);
  if (!baseUrl) {
    return {
      ok: false,
      message: "Use http://localhost:<port>/v1 or https:// for local endpoints.",
    };
  }
  try {
    const res = await fetch(`${baseUrl}/models`, {
      signal: AbortSignal.timeout(5_000),
    });
    if (!res.ok) {
      return { ok: false, message: `HTTP ${res.status} from ${baseUrl}` };
    }
    return { ok: true, message: `Connected (${baseUrl})` };
  } catch {
    return {
      ok: false,
      message:
        "Unreachable or blocked by CORS. Enable --cors (whisper.cpp) or OLLAMA_ORIGINS=*.",
    };
  }
}

function buildCloudHeaders(
  auth: HostAuthHeaders,
  byokKey: string,
  contentType?: string,
): Record<string, string> {
  const headers: Record<string, string> = {
    "x-room-id": auth.roomId,
    "x-host-token": auth.tokenHash,
  };
  if (byokKey.trim()) headers["x-cloud-api-key"] = byokKey.trim();
  if (contentType) headers["content-type"] = contentType;
  return headers;
}

async function readErrorMessage(res: Response): Promise<string> {
  try {
    const data = (await res.json()) as { error?: string | { message?: string } };
    if (typeof data.error === "string") return data.error;
    if (typeof data.error?.message === "string") return data.error.message;
  } catch {
    // Ignore non-JSON error bodies.
  }
  return `HTTP ${res.status}`;
}

async function transcribeRemote(params: {
  target: "local" | "cloud";
  audio: Float32Array;
  srcLang: Lang;
  prompt: string;
  settings: HostAiSettings;
  auth: HostAuthHeaders | null;
  byokKey: string;
}): Promise<string> {
  const wav = encodeWav16kMono(params.audio);
  const form = new FormData();
  form.set("file", wav, "chunk.wav");
  form.set("language", params.srcLang);
  if (params.prompt) form.set("prompt", params.prompt);

  if (params.target === "local") {
    const baseUrl = validateLocalBaseUrl(params.settings.localSttUrl);
    if (!baseUrl) {
      throw new Error("Invalid local STT URL (use localhost or https://).");
    }
    if (params.settings.localSttModel.trim()) {
      form.set("model", params.settings.localSttModel.trim());
    }
    form.set("response_format", "json");
    const res = await fetch(`${baseUrl}/audio/transcriptions`, {
      method: "POST",
      body: form,
      signal: AbortSignal.timeout(LOCAL_STT_TIMEOUT_MS),
    });
    if (!res.ok) throw new Error(await readErrorMessage(res));
    const data = (await res.json()) as { text?: unknown };
    return typeof data.text === "string" ? data.text.trim() : "";
  }

  if (!params.auth) {
    throw new Error("Start service first to authenticate Cloud Backup.");
  }
  form.set("provider", params.settings.cloudProvider);
  if (params.settings.cloudSttModel.trim()) {
    form.set("model", params.settings.cloudSttModel.trim());
  }
  const res = await fetch("/api/ai/transcribe", {
    method: "POST",
    headers: buildCloudHeaders(params.auth, params.byokKey),
    body: form,
    signal: AbortSignal.timeout(LOCAL_STT_TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(await readErrorMessage(res));
  const data = (await res.json()) as { text?: unknown };
  return typeof data.text === "string" ? data.text.trim() : "";
}

async function translateRemote(params: {
  target: "local" | "cloud";
  text: string;
  srcLang: Lang;
  tgtLang: Lang;
  context: readonly TranslationContextItem[];
  settings: HostAiSettings;
  auth: HostAuthHeaders | null;
  byokKey: string;
}): Promise<string> {
  if (params.target === "local") {
    const baseUrl = validateLocalBaseUrl(params.settings.localTranslateUrl);
    if (!baseUrl) {
      throw new Error(
        "Invalid local translation URL (use localhost or https://).",
      );
    }
    const res = await fetch(`${baseUrl}/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        model: params.settings.localTranslateModel.trim() || "qwen2.5:7b",
        messages: buildSermonTranslationMessages({
          text: params.text,
          srcLang: params.srcLang,
          tgtLang: params.tgtLang,
          context: params.context,
          glossary: params.settings.glossary,
        }),
        temperature: 0.1,
        max_tokens: 512,
      }),
      signal: AbortSignal.timeout(LOCAL_TRANSLATE_TIMEOUT_MS),
    });
    if (!res.ok) throw new Error(await readErrorMessage(res));
    const data = (await res.json()) as {
      choices?: Array<{ message?: { content?: unknown } }>;
    };
    const content = data.choices?.[0]?.message?.content;
    return typeof content === "string" ? content.trim() : "";
  }

  if (!params.auth) {
    throw new Error("Start service first to authenticate Cloud Backup.");
  }
  const res = await fetch("/api/ai/translate", {
    method: "POST",
    headers: buildCloudHeaders(params.auth, params.byokKey, "application/json"),
    body: JSON.stringify({
      provider: params.settings.cloudProvider,
      model: params.settings.cloudTranslateModel.trim() || undefined,
      srcLang: params.srcLang,
      tgtLang: params.tgtLang,
      text: params.text,
      context: params.context,
      glossary: params.settings.glossary,
    }),
    signal: AbortSignal.timeout(LOCAL_TRANSLATE_TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(await readErrorMessage(res));
  const data = (await res.json()) as { text?: unknown };
  return typeof data.text === "string" ? data.text.trim() : "";
}

export interface PipelineSegmentResult {
  srcLang: Lang;
  tgtLang: Lang;
  sourceText: string;
  translatedText: string;
  backendLabel: string;
}

export interface PipelineCallbacks {
  getSettings: () => HostAiSettings;
  getAuth: () => HostAuthHeaders | null;
  getByokKey: () => string;
  hasWebGpu: () => boolean;
  onPublish: (segment: PipelineSegmentResult) => void;
  onFallback: (event: FallbackEvent) => void;
  onError: (message: string) => void;
}

interface PendingJob {
  run: () => Promise<void>;
  onDrop?: () => void;
}

export class HostSpeechPipeline {
  private pending: PendingJob[] = [];
  private running = false;
  private context: TranslationContextItem[] = [];
  private lastSourceText = "";
  private lastDirection: Direction | null = null;
  private readonly callbacks: PipelineCallbacks;

  constructor(callbacks: PipelineCallbacks) {
    this.callbacks = callbacks;
  }

  resetContext(): void {
    this.context = [];
    this.lastSourceText = "";
    this.lastDirection = null;
  }

  seedContext(items: readonly TranslationContextItem[]): void {
    this.context = items.slice(-MAX_CONTEXT_SEGMENTS);
    this.lastSourceText = this.context.at(-1)?.sourceText ?? "";
  }

  private fallbackWhisperModel(settings: HostAiSettings): WhisperModelId {
    if (
      settings.whisperModel === WHISPER_LARGE_TURBO_MODEL &&
      !this.callbacks.hasWebGpu()
    ) {
      return "onnx-community/whisper-base";
    }
    return settings.whisperModel;
  }

  private hasCloudSttModel(settings: HostAiSettings): boolean {
    if (settings.cloudSttModel.trim()) return true;
    return settings.cloudProvider === "server";
  }

  private async runStt(
    audio: Float32Array,
    direction: Direction,
    settings: HostAiSettings,
  ): Promise<string> {
    const { srcLang } = resolveDirection(direction);
    const { stt } = resolveEffectiveEngines(settings);
    const prompt = buildSermonSttPrompt(settings.glossary, this.lastSourceText);

    if (stt === "local" || (stt === "cloud" && this.hasCloudSttModel(settings))) {
      try {
        return await transcribeRemote({
          target: stt,
          audio,
          srcLang,
          prompt,
          settings,
          auth: this.callbacks.getAuth(),
          byokKey: this.callbacks.getByokKey(),
        });
      } catch (err) {
        this.callbacks.onFallback({
          stage: "stt",
          from: stt,
          message: err instanceof Error ? err.message : String(err),
        });
      }
    }

    const { text } = await aiClient.transcribe(
      this.fallbackWhisperModel(settings),
      audio,
      direction,
    );
    return text;
  }

  private async runTranslate(
    text: string,
    srcLang: Lang,
    tgtLang: Lang,
    settings: HostAiSettings,
  ): Promise<{ text: string; backendLabel: string }> {
    if (srcLang === tgtLang) {
      return { text, backendLabel: "Passthrough" };
    }
    const { translate } = resolveEffectiveEngines(settings);
    if (translate === "local" || translate === "cloud") {
      try {
        const translated = await translateRemote({
          target: translate,
          text,
          srcLang,
          tgtLang,
          context: this.context,
          settings,
          auth: this.callbacks.getAuth(),
          byokKey: this.callbacks.getByokKey(),
        });
        if (translated) {
          return {
            text: translated,
            backendLabel: translate === "local" ? "Local LLM" : "Cloud LLM",
          };
        }
        throw new Error("Empty translation response.");
      } catch (err) {
        this.callbacks.onFallback({
          stage: "translate",
          from: translate,
          message: err instanceof Error ? err.message : String(err),
        });
      }
    }

    const result = await translator.translate(text, srcLang, tgtLang);
    return {
      text: result.text,
      backendLabel:
        result.backend === "chrome-builtin" ? "Chrome Built-in" : "NLLB-200",
    };
  }

  private async translateAndEmit(
    sourceText: string,
    direction: Direction,
    isActive: () => boolean,
  ): Promise<boolean> {
    if (this.lastDirection && this.lastDirection !== direction) {
      this.resetContext();
    }
    this.lastDirection = direction;

    const settings = this.callbacks.getSettings();
    const { srcLang, tgtLang } = resolveDirection(direction);
    const boundedSource = sourceText.trim().slice(0, MAX_TEXT_LENGTH);
    if (!boundedSource || !isActive()) return false;

    const { text: translatedText, backendLabel } = await this.runTranslate(
      boundedSource,
      srcLang,
      tgtLang,
      settings,
    );
    if (!isActive()) return false;

    const boundedTarget = translatedText.trim().slice(0, MAX_TEXT_LENGTH);
    this.context = [
      ...this.context,
      { sourceText: boundedSource, translatedText: boundedTarget },
    ].slice(-MAX_CONTEXT_SEGMENTS);
    this.lastSourceText = boundedSource;

    this.callbacks.onPublish({
      srcLang,
      tgtLang,
      sourceText: boundedSource,
      translatedText: boundedTarget,
      backendLabel,
    });
    return true;
  }

  private enqueue(job: PendingJob): void {
    if (this.pending.length >= MAX_PENDING_UTTERANCES) {
      this.pending.shift()?.onDrop?.();
    }
    this.pending.push(job);
    void this.drain();
  }

  private async drain(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      while (this.pending.length > 0) {
        const next = this.pending.shift();
        if (!next) break;
        try {
          await next.run();
        } catch (err) {
          this.callbacks.onError(
            err instanceof Error ? err.message : String(err),
          );
        }
      }
    } finally {
      this.running = false;
    }
  }

  enqueueAudio(
    audio: Float32Array,
    direction: Direction,
    isActive: () => boolean,
  ): void {
    this.enqueue({
      run: async () => {
        if (!isActive()) return;
        const settings = this.callbacks.getSettings();
        const { srcLang } = resolveDirection(direction);
        const raw = await this.runStt(audio, direction, settings);
        if (!isActive()) return;
        const cleaned = cleanTranscriptText(raw, srcLang);
        if (!cleaned) return;
        const deduped = trimBoundaryOverlap(this.lastSourceText, cleaned);
        if (!deduped) return;
        await this.translateAndEmit(deduped, direction, isActive);
      },
    });
  }

  enqueueText(
    text: string,
    direction: Direction,
    isActive: () => boolean,
  ): void {
    this.enqueue({
      run: async () => {
        if (!isActive()) return;
        const { srcLang } = resolveDirection(direction);
        const cleaned = cleanTranscriptText(text, srcLang);
        if (!cleaned) return;
        await this.translateAndEmit(cleaned, direction, isActive);
      },
    });
  }

  async sendManualText(text: string, direction: Direction): Promise<boolean> {
    const trimmed = text.trim();
    if (!trimmed) return false;
    let sent = false;
    await new Promise<void>((resolve, reject) => {
      this.enqueue({
        onDrop: () => resolve(),
        run: async () => {
          try {
            sent = await this.translateAndEmit(trimmed, direction, () => true);
            resolve();
          } catch (err) {
            reject(err instanceof Error ? err : new Error(String(err)));
          }
        },
      });
    });
    return sent;
  }
}
