import {
  CLOUD_PROVIDERS,
  type CloudProviderId,
  type TranslationContextItem,
  buildSermonSttPrompt,
  buildSermonTranslationMessages,
  cleanTranscriptText,
  encodeWav16kMono,
  stripThinkingTags,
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
export type BrowserTranslatorMode = "auto" | "hymt" | "fast";
export type WhisperModelChoice = "auto" | WhisperModelId;
export type StageOverride = "inherit" | AiMode;

export interface HostAiSettings {
  mode: AiMode;
  sttOverride: StageOverride;
  translateOverride: StageOverride;
  rawAudio: boolean;
  browserSttEngine: BrowserSttEngine;
  whisperModel: WhisperModelChoice;
  browserTranslator: BrowserTranslatorMode;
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
  defaultSttModel: string;
  defaultTranslateModel: string;
}

interface HostAuthHeaders {
  roomId: string;
  tokenHash: string;
}

export interface FallbackEvent {
  stage: "stt" | "translate";
  from: "local" | "cloud";
  message: string;
}

const SETTINGS_STORAGE_KEY = "gnt-host-ai-settings-v2";
const LEGACY_SETTINGS_STORAGE_KEY = "gnt-host-ai-settings-v1";
const BYOK_STORAGE_KEY = "gnt-cloud-byok-key";
const MAX_PENDING_UTTERANCES = 4;
const LOCAL_STT_TIMEOUT_MS = 20_000;
const LOCAL_TRANSLATE_TIMEOUT_MS = 15_000;

export const WHISPER_LARGE_TURBO_MODEL: WhisperModelId =
  "onnx-community/whisper-large-v3-turbo";
export const WHISPER_SMALL_MODEL: WhisperModelId =
  "onnx-community/whisper-small";

const DEFAULT_HOST_AI_SETTINGS: HostAiSettings = {
  mode: "browser",
  sttOverride: "inherit",
  translateOverride: "inherit",
  rawAudio: false,
  browserSttEngine: "whisper",
  whisperModel: "auto",
  browserTranslator: "auto",
  localSttUrl: "http://localhost:8081/v1",
  localSttModel: "whisper-large-v3-turbo",
  localTranslateUrl: "http://localhost:8080/v1",
  localTranslateModel: "",
  cloudProvider: "openai",
  cloudSttModel: CLOUD_PROVIDERS.openai.sttModel,
  cloudTranslateModel: CLOUD_PROVIDERS.openai.translateModel,
  glossary: "",
};

const VALID_MODES = new Set<string>(["browser", "local", "cloud"]);
const VALID_OVERRIDES = new Set<string>([
  "inherit",
  "browser",
  "local",
  "cloud",
]);
const VALID_WHISPER = new Set<string>([
  "auto",
  "onnx-community/whisper-large-v3-turbo",
  "onnx-community/whisper-small",
  "onnx-community/whisper-base",
  "onnx-community/whisper-tiny",
]);
const VALID_BROWSER_TRANSLATORS = new Set<string>(["auto", "hymt", "fast"]);
const VALID_CLOUD_PROVIDERS = new Set<string>([
  "server",
  ...Object.keys(CLOUD_PROVIDERS),
]);

function readString(value: unknown, fallback: string, maxLen = 256): string {
  return typeof value === "string" ? value.slice(0, maxLen) : fallback;
}

function parseSettingsRecord(parsed: Record<string, unknown>): HostAiSettings {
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
      ? (parsed.whisperModel as WhisperModelChoice)
      : DEFAULT_HOST_AI_SETTINGS.whisperModel,
    browserTranslator: VALID_BROWSER_TRANSLATORS.has(
      String(parsed.browserTranslator),
    )
      ? (parsed.browserTranslator as BrowserTranslatorMode)
      : DEFAULT_HOST_AI_SETTINGS.browserTranslator,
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
}

function migrateLegacyV1Settings(
  parsed: Record<string, unknown>,
): HostAiSettings {
  const settings = parseSettingsRecord(parsed);
  if (settings.whisperModel === "onnx-community/whisper-base") {
    settings.whisperModel = "auto";
  }
  const untouchedOldLocalPair =
    settings.localSttUrl === "http://localhost:8080/v1" &&
    settings.localTranslateUrl === "http://localhost:11434/v1";
  if (untouchedOldLocalPair) {
    settings.localSttUrl = DEFAULT_HOST_AI_SETTINGS.localSttUrl;
    settings.localTranslateUrl = DEFAULT_HOST_AI_SETTINGS.localTranslateUrl;
    if (settings.localTranslateModel === "qwen2.5:7b") {
      settings.localTranslateModel = "";
    }
  } else if (
    settings.localTranslateUrl === "http://localhost:11434/v1" &&
    settings.localTranslateModel === "qwen2.5:7b" &&
    settings.localSttUrl !== "http://localhost:8080/v1"
  ) {
    settings.localTranslateUrl = DEFAULT_HOST_AI_SETTINGS.localTranslateUrl;
    settings.localTranslateModel = "";
  }
  if (
    settings.cloudProvider === "openai" &&
    settings.cloudSttModel === "gpt-4o-mini-transcribe"
  ) {
    settings.cloudSttModel = CLOUD_PROVIDERS.openai.sttModel;
  } else if (
    settings.cloudProvider === "groq" &&
    settings.cloudSttModel === "whisper-large-v3-turbo"
  ) {
    settings.cloudSttModel = CLOUD_PROVIDERS.groq.sttModel;
  } else if (
    settings.cloudProvider === "gemini" &&
    settings.cloudSttModel === ""
  ) {
    settings.cloudSttModel = CLOUD_PROVIDERS.gemini.sttModel;
  }
  return settings;
}

export function loadHostAiSettings(): HostAiSettings {
  try {
    const rawV2 = localStorage.getItem(SETTINGS_STORAGE_KEY);
    if (rawV2) {
      return parseSettingsRecord(JSON.parse(rawV2) as Record<string, unknown>);
    }
    const rawV1 = localStorage.getItem(LEGACY_SETTINGS_STORAGE_KEY);
    if (rawV1) {
      const migrated = migrateLegacyV1Settings(
        JSON.parse(rawV1) as Record<string, unknown>,
      );
      saveHostAiSettings(migrated);
      return migrated;
    }
    return { ...DEFAULT_HOST_AI_SETTINGS };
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
    stt:
      settings.sttOverride === "inherit" ? settings.mode : settings.sttOverride,
    translate:
      settings.translateOverride === "inherit"
        ? settings.mode
        : settings.translateOverride,
  };
}

export function resolveWhisperModel(
  choice: WhisperModelChoice,
  hasWebGpu: boolean,
): WhisperModelId {
  if (choice === "auto") {
    return hasWebGpu ? WHISPER_LARGE_TURBO_MODEL : WHISPER_SMALL_MODEL;
  }
  if (choice === WHISPER_LARGE_TURBO_MODEL && !hasWebGpu) {
    return WHISPER_SMALL_MODEL;
  }
  return choice;
}

export function resolveUseHyMt(
  mode: BrowserTranslatorMode,
  caps: { hasWebGpu: boolean; highMemoryGpu: boolean },
): boolean {
  if (mode === "fast") return false;
  if (mode === "hymt") return caps.hasWebGpu;
  return caps.highMemoryGpu;
}

export function shouldEnableInterim(
  settings: HostAiSettings,
  hasWebGpu = false,
): boolean {
  const { stt } = resolveEffectiveEngines(settings);
  return (
    stt === "browser" &&
    settings.browserSttEngine === "whisper" &&
    resolveWhisperModel(settings.whisperModel, hasWebGpu) !==
      WHISPER_LARGE_TURBO_MODEL
  );
}

export async function fetchCloudConfig(): Promise<CloudServerConfig> {
  try {
    const res = await fetch("/api/ai/config");
    if (!res.ok) throw new Error("config fetch failed");
    const data = (await res.json()) as Partial<CloudServerConfig>;
    return {
      serverCloudEnabled: data.serverCloudEnabled === true,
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
      defaultSttModel: CLOUD_PROVIDERS.openai.sttModel,
      defaultTranslateModel: CLOUD_PROVIDERS.openai.translateModel,
    };
  }
}

export async function testLocalEndpoint(
  rawUrl: string,
): Promise<{ ok: boolean; message: string; detectedModel?: string }> {
  const baseUrl = validateLocalBaseUrl(rawUrl);
  if (!baseUrl) {
    return {
      ok: false,
      message:
        "Use http://localhost:<port>/v1 or https:// for local endpoints.",
    };
  }
  try {
    const res = await fetch(`${baseUrl}/models`, {
      signal: AbortSignal.timeout(5_000),
    });
    if (!res.ok) {
      return { ok: false, message: `HTTP ${res.status} from ${baseUrl}` };
    }
    let detectedModel: string | undefined;
    try {
      const data = (await res.json()) as { data?: Array<{ id?: unknown }> };
      const id = data.data?.[0]?.id;
      if (typeof id === "string" && id.trim()) {
        detectedModel = id.trim();
      }
    } catch {
      // Ignore non-JSON model list responses.
    }
    return {
      ok: true,
      message: detectedModel
        ? `Connected (${detectedModel})`
        : `Connected (${baseUrl})`,
      ...(detectedModel ? { detectedModel } : {}),
    };
  } catch {
    return {
      ok: false,
      message:
        "Unreachable or blocked by CORS. Enable --cors (whisper.cpp) or CORS headers (llama-server).",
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
    const data = (await res.json()) as {
      error?: string | { message?: string };
    };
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
  const wav = new Blob([encodeWav16kMono(params.audio)], { type: "audio/wav" });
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
    const model = params.settings.localTranslateModel.trim();
    const res = await fetch(`${baseUrl}/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        ...(model ? { model } : {}),
        messages: buildSermonTranslationMessages({
          text: params.text,
          srcLang: params.srcLang,
          tgtLang: params.tgtLang,
          context: params.context,
          glossary: params.settings.glossary,
        }),
        temperature: 0.1,
        max_tokens: 512,
        chat_template_kwargs: { enable_thinking: false },
      }),
      signal: AbortSignal.timeout(LOCAL_TRANSLATE_TIMEOUT_MS),
    });
    if (!res.ok) throw new Error(await readErrorMessage(res));
    const data = (await res.json()) as {
      choices?: Array<{ message?: { content?: unknown } }>;
    };
    const content = data.choices?.[0]?.message?.content;
    return typeof content === "string" ? stripThinkingTags(content) : "";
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
  return typeof data.text === "string" ? stripThinkingTags(data.text) : "";
}

interface PipelineSegmentResult {
  srcLang: Lang;
  tgtLang: Lang;
  sourceText: string;
  translatedText: string;
  backendLabel: string;
}

interface PipelineCallbacks {
  getSettings: () => HostAiSettings;
  getAuth: () => HostAuthHeaders | null;
  getByokKey: () => string;
  hasWebGpu: () => boolean;
  hasHighMemoryGpu?: () => boolean;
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
  private fallbackStages = new Set<"stt" | "translate">();
  private readonly callbacks: PipelineCallbacks;

  constructor(callbacks: PipelineCallbacks) {
    this.callbacks = callbacks;
  }

  clearFallback(stage?: "stt" | "translate"): void {
    if (stage) {
      this.fallbackStages.delete(stage);
    } else {
      this.fallbackStages.clear();
    }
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
    const prompt = buildSermonSttPrompt(
      srcLang,
      settings.glossary,
      this.lastSourceText,
    );

    if (
      !this.fallbackStages.has("stt") &&
      (stt === "local" || (stt === "cloud" && this.hasCloudSttModel(settings)))
    ) {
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
        this.fallbackStages.add("stt");
        this.callbacks.onFallback({
          stage: "stt",
          from: stt,
          message: err instanceof Error ? err.message : String(err),
        });
      }
    }

    const { text } = await aiClient.transcribe(
      resolveWhisperModel(settings.whisperModel, this.callbacks.hasWebGpu()),
      audio,
      direction,
      prompt,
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
    if (
      !this.fallbackStages.has("translate") &&
      (translate === "local" || translate === "cloud")
    ) {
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
        this.fallbackStages.add("translate");
        this.callbacks.onFallback({
          stage: "translate",
          from: translate,
          message: err instanceof Error ? err.message : String(err),
        });
      }
    }

    const hasWebGpu = this.callbacks.hasWebGpu();
    const preferHyMt = resolveUseHyMt(settings.browserTranslator, {
      hasWebGpu,
      highMemoryGpu: this.callbacks.hasHighMemoryGpu?.() ?? false,
    });
    const result = await translator.translate(text, srcLang, tgtLang, {
      preferHyMt,
      hasWebGpu,
      context: this.context,
      glossary: settings.glossary,
    });
    const backendLabel =
      result.backend === "hymt-webgpu"
        ? "HY-MT1.5"
        : result.backend === "chrome-builtin"
          ? "Chrome Built-in"
          : "NLLB-200";
    return {
      text: result.text,
      backendLabel,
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
