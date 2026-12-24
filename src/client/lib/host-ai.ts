import {
  type TranslationContextItem,
  applyConservativeSttCorrections,
  buildSermonSttPrompt,
  buildSermonTranslationMessages,
  buildTranslateGemmaPrompt,
  buildTranslateGemmaStructuredMessages,
  cleanTranscriptText,
  computeMaxTranslationTokens,
  isIncompleteClause,
  stripThinkingTags,
  trimBoundaryOverlap,
  validateLocalBaseUrl,
} from "../../shared/ai.ts";
import { encodeWavMono } from "../../shared/audio-codec.ts";
import {
  type Direction,
  type Lang,
  MAX_CONTEXT_SEGMENTS,
  MAX_GLOSSARY_LENGTH,
  MAX_SERMON_NOTES_LENGTH,
  MAX_TEXT_LENGTH,
  MAX_TOPIC_LENGTH,
  resolveDirection,
} from "../../shared/protocol.ts";
import type { WhisperModelId } from "../workers/stt.worker.ts";
import type { WorkerTranslatorEngine } from "../workers/translate.worker.ts";
import { sttClient, translateClient } from "./ai-client.ts";

export type AiMode = "browser" | "local";
export type BrowserPreset = "default";
export type LocalLlmPreset = "gemma4-26b-a4b" | "qwen3-4b";

export const LOCAL_LLM_PRESETS: Record<LocalLlmPreset, { label: string }> = {
  "gemma4-26b-a4b": { label: "Gemma 4 26B-A4B" },
  "qwen3-4b": { label: "Qwen3-4B" },
};

export const LOCAL_LLM_PRESET_IDS = Object.keys(
  LOCAL_LLM_PRESETS,
) as LocalLlmPreset[];

export interface HostAiSettings {
  mode: AiMode;
  browserPreset: BrowserPreset;
  rawAudio: boolean;
  sermonTopic: string;
  sermonNotes: string;
  weeklyGlossary: string;
  glossary: string;
  localSttUrl: string;
  localSttModel: string;
  localLlmPreset: LocalLlmPreset;
  localTranslateUrl: string;
  localTranslateModel: string;
}

export type LocalEndpointStatus =
  "ready" | "loading" | "unreachable" | "invalid-url" | "error";

export type LocalLoadingPhase = "downloading" | "loading";

export type LocalErrorKind =
  "loading" | "unreachable" | "timeout" | "invalid-url" | "empty" | "http";

export interface LocalFailureEvent {
  stage: "stt" | "translate";
  kind: LocalErrorKind;
  loadingPhase?: LocalLoadingPhase;
  httpStatus?: number;
  detail: string;
}

const SETTINGS_STORAGE_KEY = "gnt-host-ai-settings-v3";
const MAX_PENDING_STT = 4;
const MAX_PENDING_TRANSLATE = 4;
const LOCAL_STT_TIMEOUT_MS = 20_000;
const LOCAL_INTERIM_TIMEOUT_MS = 6_000;
const LOCAL_TRANSLATE_TIMEOUT_MS = 20_000;
// Keep hold tight (on top of VAD's ~0.7 s silence hang) so captions stay responsive while stitching mid-clause Korean pauses.
const DEFAULT_CLAUSE_FLUSH_TIMEOUT_MS = 1_800;
const DEFAULT_MAX_BUFFERED_CHUNKS = 2;
const DEFAULT_MAX_BUFFERED_CHARS = 160;

export const BROWSER_PRESETS: Record<
  BrowserPreset,
  {
    whisperModel: WhisperModelId;
    translatorEngine: WorkerTranslatorEngine;
    translatorModel: string;
    translatorLabel: string;
  }
> = {
  default: {
    whisperModel: "onnx-community/whisper-large-v3-turbo",
    translatorEngine: "qwen3",
    translatorModel: "onnx-community/Qwen3-4B-Instruct-2507-ONNX",
    translatorLabel: "Qwen3-4B",
  },
};

const DEFAULT_HOST_AI_SETTINGS: HostAiSettings = {
  mode: "browser",
  browserPreset: "default",
  rawAudio: false,
  sermonTopic: "",
  sermonNotes: "",
  weeklyGlossary: "",
  glossary: "",
  localSttUrl: "http://localhost:8081/v1",
  localSttModel: "cohere-transcribe-2.0",
  localLlmPreset: "gemma4-26b-a4b",
  localTranslateUrl: "http://localhost:8080/v1",
  localTranslateModel: "",
};

function readString(value: unknown, fallback: string, maxLen = 256): string {
  return typeof value === "string" ? value.slice(0, maxLen) : fallback;
}

export function loadHostAiSettings(): HostAiSettings {
  try {
    const raw = localStorage.getItem(SETTINGS_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_HOST_AI_SETTINGS };
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    return {
      mode: parsed.mode === "local" ? "local" : "browser",
      // Always reset preset picks to defaults on reload.
      browserPreset: DEFAULT_HOST_AI_SETTINGS.browserPreset,
      rawAudio: parsed.rawAudio === true,
      sermonTopic: readString(parsed.sermonTopic, "", MAX_TOPIC_LENGTH),
      sermonNotes: readString(parsed.sermonNotes, "", MAX_SERMON_NOTES_LENGTH),
      weeklyGlossary: readString(
        parsed.weeklyGlossary,
        "",
        MAX_GLOSSARY_LENGTH,
      ),
      glossary: readString(parsed.glossary, "", MAX_GLOSSARY_LENGTH),
      localSttUrl: readString(
        parsed.localSttUrl,
        DEFAULT_HOST_AI_SETTINGS.localSttUrl,
      ),
      localSttModel: readString(
        parsed.localSttModel,
        DEFAULT_HOST_AI_SETTINGS.localSttModel,
        128,
      ),
      localLlmPreset: DEFAULT_HOST_AI_SETTINGS.localLlmPreset,
      localTranslateUrl: readString(
        parsed.localTranslateUrl,
        DEFAULT_HOST_AI_SETTINGS.localTranslateUrl,
      ),
      localTranslateModel: readString(
        parsed.localTranslateModel,
        DEFAULT_HOST_AI_SETTINGS.localTranslateModel,
        128,
      ),
    };
  } catch {
    return { ...DEFAULT_HOST_AI_SETTINGS };
  }
}

export function saveHostAiSettings(settings: HostAiSettings): void {
  try {
    const {
      browserPreset: _browserPreset,
      localLlmPreset: _localLlmPreset,
      ...persisted
    } = settings;
    localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(persisted));
  } catch {
    // Ignore storage write errors.
  }
}

export interface LocalEndpointProbe {
  ok: boolean;
  status: LocalEndpointStatus;
  message: string;
  loadingPhase?: LocalLoadingPhase;
  httpStatus?: number;
  detectedModel?: string;
}

function detectLoadingPhase(message: string): LocalLoadingPhase {
  return /download/i.test(message) ? "downloading" : "loading";
}

function makeLoadingProbe(detail: string): LocalEndpointProbe {
  const loadingPhase = detectLoadingPhase(detail);
  return {
    ok: false,
    status: "loading",
    loadingPhase,
    message:
      loadingPhase === "downloading" ? "Downloading models…" : "Loading model…",
  };
}

export async function testLocalEndpoint(
  rawUrl: string,
  options?: { allowHealthFallback?: boolean },
): Promise<LocalEndpointProbe> {
  const baseUrl = validateLocalBaseUrl(rawUrl);
  if (!baseUrl) {
    return {
      ok: false,
      status: "invalid-url",
      message:
        "Use http://localhost:<port>/v1 or https:// for local endpoints.",
    };
  }
  try {
    const res = await fetch(`${baseUrl}/models`, {
      signal: AbortSignal.timeout(5_000),
    });
    if (!res.ok) {
      if (res.status === 503) {
        return makeLoadingProbe(await readErrorMessage(res));
      }
      // Native whisper-server exposes /health instead of /v1/models.
      if (res.status === 404 && options?.allowHealthFallback) {
        const healthRes = await fetch(`${new URL(baseUrl).origin}/health`, {
          signal: AbortSignal.timeout(5_000),
        });
        if (healthRes.ok) {
          const data = (await healthRes.json().catch(() => null)) as {
            status?: unknown;
          } | null;
          if (data?.status === "ok") {
            return {
              ok: true,
              status: "ready",
              message: "Connected (whisper-server)",
            };
          }
        }
        if (healthRes.status === 503) {
          return makeLoadingProbe(await readErrorMessage(healthRes));
        }
      }
      return {
        ok: false,
        status: "error",
        httpStatus: res.status,
        message: `HTTP ${res.status} from ${baseUrl}`,
      };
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
      status: "ready",
      message: detectedModel
        ? `Connected (${detectedModel})`
        : `Connected (${baseUrl})`,
      ...(detectedModel ? { detectedModel } : {}),
    };
  } catch {
    return {
      ok: false,
      status: "unreachable",
      message:
        "Unreachable or blocked by browser (allow Apps on device in Site settings / CORS).",
    };
  }
}

async function readErrorMessage(res: Response): Promise<string> {
  try {
    const data = (await res.json()) as {
      error?: string | { message?: string };
      status?: unknown;
    };
    if (typeof data.error === "string" && data.error.trim()) {
      return data.error.trim();
    }
    if (
      typeof data.error === "object" &&
      typeof data.error?.message === "string" &&
      data.error.message.trim()
    ) {
      return data.error.message.trim();
    }
    if (typeof data.status === "string" && data.status.trim()) {
      return data.status.trim();
    }
  } catch {
    // Ignore non-JSON error bodies.
  }
  return `HTTP ${res.status}`;
}

class LocalRequestError extends Error {
  readonly kind: LocalErrorKind;
  readonly loadingPhase?: LocalLoadingPhase;
  readonly httpStatus?: number;

  constructor(
    kind: LocalErrorKind,
    message: string,
    extra?: { loadingPhase?: LocalLoadingPhase; httpStatus?: number },
  ) {
    super(message);
    this.name = "LocalRequestError";
    this.kind = kind;
    this.loadingPhase = extra?.loadingPhase;
    this.httpStatus = extra?.httpStatus;
  }
}

async function fetchLocal(url: string, init: RequestInit): Promise<Response> {
  try {
    return await fetch(url, init);
  } catch (err) {
    if (
      err instanceof Error &&
      (err.name === "TimeoutError" || err.name === "AbortError")
    ) {
      throw new LocalRequestError("timeout", "Request timed out.");
    }
    throw new LocalRequestError(
      "unreachable",
      err instanceof Error ? err.message : String(err),
    );
  }
}

async function throwHttpLocalError(res: Response): Promise<never> {
  const detail = await readErrorMessage(res);
  if (res.status === 503) {
    throw new LocalRequestError("loading", detail, {
      loadingPhase: detectLoadingPhase(detail),
      httpStatus: 503,
    });
  }
  throw new LocalRequestError("http", detail, { httpStatus: res.status });
}

async function transcribeLocal(params: {
  audio: Float32Array;
  srcLang: Lang;
  prompt: string;
  settings: HostAiSettings;
  timeoutMs: number;
}): Promise<string> {
  const baseUrl = validateLocalBaseUrl(params.settings.localSttUrl);
  if (!baseUrl) {
    throw new LocalRequestError(
      "invalid-url",
      "Invalid local STT URL (use localhost or https://).",
    );
  }
  const wav = new Blob([encodeWavMono(params.audio, 16_000)], {
    type: "audio/wav",
  });
  const form = new FormData();
  form.set("file", wav, "chunk.wav");
  form.set("language", params.srcLang);
  if (params.prompt) form.set("prompt", params.prompt);
  if (params.settings.localSttModel.trim()) {
    form.set("model", params.settings.localSttModel.trim());
  }
  form.set("response_format", "json");
  const res = await fetchLocal(`${baseUrl}/audio/transcriptions`, {
    method: "POST",
    body: form,
    signal: AbortSignal.timeout(params.timeoutMs),
  });
  if (!res.ok) await throwHttpLocalError(res);
  const data = (await res.json()) as { text?: unknown };
  return typeof data.text === "string" ? data.text.trim() : "";
}

async function postChatCompletion(
  baseUrl: string,
  payload: Record<string, unknown>,
): Promise<Response> {
  return fetchLocal(`${baseUrl}/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(LOCAL_TRANSLATE_TIMEOUT_MS),
  });
}

async function translateLocal(params: {
  text: string;
  srcLang: Lang;
  tgtLang: Lang;
  context: readonly TranslationContextItem[];
  settings: HostAiSettings;
  strictTranslateGemmaUrls: Set<string>;
}): Promise<{ text: string; backendLabel: string }> {
  const baseUrl = validateLocalBaseUrl(params.settings.localTranslateUrl);
  if (!baseUrl) {
    throw new LocalRequestError(
      "invalid-url",
      "Invalid local translation URL (use localhost or https://).",
    );
  }
  const model = params.settings.localTranslateModel.trim();
  const presetMeta = LOCAL_LLM_PRESETS[params.settings.localLlmPreset];
  const useTranslateGemma = /translategemma/i.test(model);

  let res: Response;
  if (useTranslateGemma) {
    const strictPayload = {
      ...(model ? { model } : {}),
      messages: buildTranslateGemmaStructuredMessages(
        params.text,
        params.srcLang,
        params.tgtLang,
      ),
      temperature: 0.1,
      max_tokens: computeMaxTranslationTokens(params.text, params.tgtLang),
      chat_template_kwargs: {
        source_lang_code: params.srcLang,
        target_lang_code: params.tgtLang,
      },
    };
    if (params.strictTranslateGemmaUrls.has(baseUrl)) {
      res = await postChatCompletion(baseUrl, strictPayload);
    } else {
      const prompt = buildTranslateGemmaPrompt({
        text: params.text,
        srcLang: params.srcLang,
        tgtLang: params.tgtLang,
        context: params.context,
        glossary: params.settings.glossary,
        weeklyGlossary: params.settings.weeklyGlossary,
        topic: params.settings.sermonTopic,
        notes: params.settings.sermonNotes,
      });
      res = await postChatCompletion(baseUrl, {
        ...(model ? { model } : {}),
        messages: [{ role: "user", content: prompt }],
        temperature: 0.1,
        max_tokens: computeMaxTranslationTokens(params.text, params.tgtLang),
      });
      if (!res.ok && (res.status === 400 || res.status === 500)) {
        const message = await readErrorMessage(res);
        // External llama-server --jinja with TranslateGemma's upstream template requires structured content arrays.
        if (/template|iterable|content|source_lang_code/i.test(message)) {
          params.strictTranslateGemmaUrls.add(baseUrl);
          res = await postChatCompletion(baseUrl, strictPayload);
        } else {
          throw new LocalRequestError("http", message, {
            httpStatus: res.status,
          });
        }
      }
    }
  } else {
    const messages = buildSermonTranslationMessages({
      text: params.text,
      srcLang: params.srcLang,
      tgtLang: params.tgtLang,
      context: params.context,
      glossary: params.settings.glossary,
      weeklyGlossary: params.settings.weeklyGlossary,
      topic: params.settings.sermonTopic,
      notes: params.settings.sermonNotes,
    });
    res = await postChatCompletion(baseUrl, {
      ...(model ? { model } : {}),
      messages,
      temperature: 0.15,
      top_p: 0.9,
      max_tokens: computeMaxTranslationTokens(params.text, params.tgtLang),
      chat_template_kwargs: { enable_thinking: false },
    });
  }

  if (!res.ok) await throwHttpLocalError(res);
  const data = (await res.json()) as {
    choices?: Array<{ message?: { content?: unknown } }>;
  };
  const content = data.choices?.[0]?.message?.content;
  return {
    text: typeof content === "string" ? stripThinkingTags(content) : "",
    backendLabel: useTranslateGemma ? model : presetMeta.label,
  };
}

interface PipelineSegmentResult {
  id: string;
  srcLang: Lang;
  tgtLang: Lang;
  sourceText: string;
  translatedText: string;
  backendLabel: string;
}

interface PipelineCallbacks {
  getSettings: () => HostAiSettings;
  onClauseBuffered?: (info: {
    srcLang: Lang;
    tgtLang: Lang;
    sourceText: string;
  }) => void;
  onTranslating?: (info: {
    srcLang: Lang;
    tgtLang: Lang;
    sourceText: string;
  }) => void;
  onTranslatingCancel?: () => void;
  onPublish: (segment: PipelineSegmentResult) => void;
  onLocalFailure: (event: LocalFailureEvent) => void;
  onError: (message: string) => void;
}

interface PendingClause {
  text: string;
  direction: Direction;
  chunks: number;
  isActive: () => boolean;
}

interface PipelineOptions {
  clauseFlushTimeoutMs?: number;
  maxBufferedChunks?: number;
  maxBufferedChars?: number;
}

interface PendingJob {
  run: () => Promise<void>;
  onDrop?: () => void;
}

class SerialQueue {
  private pending: PendingJob[] = [];
  private running = false;
  private readonly maxPending: number;
  private readonly onError: (message: string) => void;

  constructor(maxPending: number, onError: (message: string) => void) {
    this.maxPending = maxPending;
    this.onError = onError;
  }

  enqueue(job: PendingJob): void {
    if (this.pending.length >= this.maxPending) {
      this.pending.shift()?.onDrop?.();
    }
    this.pending.push(job);
    void this.drain();
  }

  clear(): void {
    const dropped = this.pending.splice(0);
    for (const job of dropped) {
      job.onDrop?.();
    }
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
          this.onError(err instanceof Error ? err.message : String(err));
        }
      }
    } finally {
      this.running = false;
    }
  }
}

export class HostSpeechPipeline {
  private readonly sttQueue: SerialQueue;
  private readonly translateQueue: SerialQueue;
  private context: TranslationContextItem[] = [];
  private lastSourceText = "";
  private lastSttDirection: Direction | null = null;
  private lastTranslateDirection: Direction | null = null;
  private pendingClause: PendingClause | null = null;
  private clauseTimer: ReturnType<typeof setTimeout> | null = null;
  private translateEnqueuedCount = 0;
  private readonly clauseFlushTimeoutMs: number;
  private readonly maxBufferedChunks: number;
  private readonly maxBufferedChars: number;
  private interimInFlight = false;
  private interimGen = 0;
  private readonly strictTranslateGemmaUrls = new Set<string>();
  private readonly callbacks: PipelineCallbacks;

  constructor(callbacks: PipelineCallbacks, options?: PipelineOptions) {
    this.callbacks = callbacks;
    this.clauseFlushTimeoutMs =
      options?.clauseFlushTimeoutMs ?? DEFAULT_CLAUSE_FLUSH_TIMEOUT_MS;
    this.maxBufferedChunks =
      options?.maxBufferedChunks ?? DEFAULT_MAX_BUFFERED_CHUNKS;
    this.maxBufferedChars =
      options?.maxBufferedChars ?? DEFAULT_MAX_BUFFERED_CHARS;
    this.sttQueue = new SerialQueue(MAX_PENDING_STT, callbacks.onError);
    this.translateQueue = new SerialQueue(
      MAX_PENDING_TRANSLATE,
      callbacks.onError,
    );
  }

  private clearClauseTimer(): void {
    if (this.clauseTimer !== null) {
      clearTimeout(this.clauseTimer);
      this.clauseTimer = null;
    }
  }

  flushPendingClause(): void {
    this.interimGen += 1;
    this.clearClauseTimer();
    const pending = this.pendingClause;
    this.pendingClause = null;
    if (!pending) return;
    this.translateEnqueuedCount += 1;
    this.translateQueue.enqueue({
      run: () =>
        this.translateAndEmit(
          pending.text,
          pending.direction,
          pending.isActive,
        ).then(() => undefined),
    });
  }

  enqueueFlush(onIdle?: () => void): void {
    const before = this.translateEnqueuedCount;
    this.sttQueue.enqueue({
      run: () => {
        if (this.pendingClause) {
          this.flushPendingClause();
        } else if (this.translateEnqueuedCount === before) {
          onIdle?.();
        }
        return Promise.resolve();
      },
    });
  }

  private joinClauseText(prefix: string, next: string): string {
    const trimmed = trimBoundaryOverlap(prefix, next);
    if (!trimmed) return prefix;
    return `${prefix} ${trimmed}`;
  }

  clearPendingWork(): void {
    this.interimGen += 1;
    this.clearClauseTimer();
    this.pendingClause = null;
    this.sttQueue.clear();
    this.translateQueue.clear();
  }

  resetLocalState(): void {
    this.strictTranslateGemmaUrls.clear();
  }

  private emitLocalFailure(stage: "stt" | "translate", err: unknown): void {
    if (err instanceof LocalRequestError) {
      this.callbacks.onLocalFailure({
        stage,
        kind: err.kind,
        ...(err.loadingPhase ? { loadingPhase: err.loadingPhase } : {}),
        ...(err.httpStatus !== undefined ? { httpStatus: err.httpStatus } : {}),
        detail: err.message,
      });
      return;
    }
    this.callbacks.onLocalFailure({
      stage,
      kind: "http",
      detail: err instanceof Error ? err.message : String(err),
    });
  }

  resetContext(): void {
    this.interimGen += 1;
    this.clearClauseTimer();
    this.pendingClause = null;
    this.context = [];
    this.lastSourceText = "";
    this.lastSttDirection = null;
    this.lastTranslateDirection = null;
  }

  seedContext(
    items: ReadonlyArray<
      TranslationContextItem & { srcLang?: Lang; tgtLang?: Lang }
    >,
  ): void {
    this.context = items.slice(-MAX_CONTEXT_SEGMENTS);
    this.lastSourceText = this.context.at(-1)?.sourceText ?? "";
    const last = items.at(-1);
    const seededDir =
      last?.srcLang && last?.tgtLang && last.srcLang !== last.tgtLang
        ? (`${last.srcLang}-${last.tgtLang}` as Direction)
        : null;
    this.lastSttDirection = seededDir;
    this.lastTranslateDirection = seededDir;
  }

  private async runStt(
    audio: Float32Array,
    direction: Direction,
    settings: HostAiSettings,
  ): Promise<string | null> {
    const { srcLang } = resolveDirection(direction);
    const prompt = buildSermonSttPrompt(
      srcLang,
      settings.glossary,
      this.lastSourceText,
      settings.sermonTopic,
      settings.sermonNotes,
      settings.weeklyGlossary,
    );

    if (settings.mode === "local") {
      try {
        return await transcribeLocal({
          audio,
          srcLang,
          prompt,
          settings,
          timeoutMs: LOCAL_STT_TIMEOUT_MS,
        });
      } catch (err) {
        this.emitLocalFailure("stt", err);
        return null;
      }
    }

    const { whisperModel } = BROWSER_PRESETS[settings.browserPreset];
    const { text } = await sttClient.transcribe(
      whisperModel,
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
  ): Promise<{ text: string; backendLabel: string } | null> {
    if (srcLang === tgtLang) {
      return { text, backendLabel: "Passthrough" };
    }
    if (settings.mode === "local") {
      try {
        const result = await translateLocal({
          text,
          srcLang,
          tgtLang,
          context: this.context,
          settings,
          strictTranslateGemmaUrls: this.strictTranslateGemmaUrls,
        });
        if (result.text) {
          return result;
        }
        throw new LocalRequestError("empty", "Empty translation response.");
      } catch (err) {
        this.emitLocalFailure("translate", err);
        return null;
      }
    }

    const preset = BROWSER_PRESETS[settings.browserPreset];
    const result = await translateClient.translate(
      preset.translatorEngine,
      text,
      srcLang,
      tgtLang,
      {
        context: this.context,
        glossary: settings.glossary,
        weeklyGlossary: settings.weeklyGlossary,
        topic: settings.sermonTopic,
        notes: settings.sermonNotes,
      },
    );
    return { text: result.text, backendLabel: preset.translatorLabel };
  }

  private async translateAndEmit(
    sourceText: string,
    direction: Direction,
    isActive: () => boolean,
  ): Promise<boolean> {
    if (
      this.lastTranslateDirection &&
      this.lastTranslateDirection !== direction
    ) {
      this.context = [];
    }
    this.lastTranslateDirection = direction;

    const settings = this.callbacks.getSettings();
    const { srcLang, tgtLang } = resolveDirection(direction);
    const boundedSource = sourceText.trim().slice(0, MAX_TEXT_LENGTH);
    if (!boundedSource || !isActive()) return false;

    this.callbacks.onTranslating?.({
      srcLang,
      tgtLang,
      sourceText: boundedSource,
    });
    let result: { text: string; backendLabel: string } | null;
    try {
      result = await this.runTranslate(
        boundedSource,
        srcLang,
        tgtLang,
        settings,
      );
    } catch (err) {
      this.callbacks.onTranslatingCancel?.();
      throw err;
    }
    if (!result || !isActive()) {
      this.callbacks.onTranslatingCancel?.();
      return false;
    }
    const { text: translatedText, backendLabel } = result;

    const boundedTarget = translatedText.trim().slice(0, MAX_TEXT_LENGTH);
    const segmentId = crypto.randomUUID();
    this.context = [
      ...this.context,
      { sourceText: boundedSource, translatedText: boundedTarget },
    ].slice(-MAX_CONTEXT_SEGMENTS);

    this.callbacks.onPublish({
      id: segmentId,
      srcLang,
      tgtLang,
      sourceText: boundedSource,
      translatedText: boundedTarget,
      backendLabel,
    });
    return true;
  }

  enqueueInterim(
    audio: Float32Array,
    direction: Direction,
    isActive: () => boolean,
    onInterim: (text: string) => void,
  ): void {
    const settings = this.callbacks.getSettings();
    if (!isActive()) return;
    const { srcLang } = resolveDirection(direction);
    const prompt = buildSermonSttPrompt(
      srcLang,
      settings.glossary,
      this.lastSourceText,
      settings.sermonTopic,
      settings.sermonNotes,
      settings.weeklyGlossary,
    );
    const gen = this.interimGen;
    const emit = (rawText: string) => {
      if (!rawText || gen !== this.interimGen || !isActive()) return;
      const pending =
        this.pendingClause?.direction === direction
          ? this.pendingClause.text
          : "";
      const display = pending ? this.joinClauseText(pending, rawText) : rawText;
      onInterim(display);
    };

    if (settings.mode === "local") {
      if (this.interimInFlight) return;
      this.interimInFlight = true;
      void transcribeLocal({
        audio,
        srcLang,
        prompt,
        settings,
        timeoutMs: LOCAL_INTERIM_TIMEOUT_MS,
      })
        .then(emit)
        .catch(() => {
          // Ignore transient interim errors without interrupting live speech.
        })
        .finally(() => {
          this.interimInFlight = false;
        });
      return;
    }

    const { whisperModel } = BROWSER_PRESETS[settings.browserPreset];
    void sttClient
      .transcribeInterim(whisperModel, audio, direction, prompt)
      .then(({ text }) => emit(text))
      .catch(() => {
        // Ignore transient interim errors without interrupting live speech.
      });
  }

  enqueueAudio(
    audio: Float32Array,
    direction: Direction,
    isActive: () => boolean,
    flushed = false,
  ): void {
    this.interimGen += 1;
    this.sttQueue.enqueue({
      run: async () => {
        if (!isActive()) return;
        if (this.pendingClause && this.pendingClause.direction !== direction) {
          this.flushPendingClause();
        }
        if (this.lastSttDirection && this.lastSttDirection !== direction) {
          this.lastSourceText = "";
        }
        this.lastSttDirection = direction;

        const settings = this.callbacks.getSettings();
        const { srcLang, tgtLang } = resolveDirection(direction);
        const raw = await this.runStt(audio, direction, settings);
        if (raw === null || !isActive()) return;
        const cleaned = applyConservativeSttCorrections(
          cleanTranscriptText(raw, srcLang),
          srcLang,
          settings.glossary,
          settings.sermonTopic,
          settings.sermonNotes,
          settings.weeklyGlossary,
        );
        if (!cleaned) {
          if (flushed) this.flushPendingClause();
          return;
        }
        const prevClause =
          this.pendingClause?.direction === direction
            ? this.pendingClause
            : null;
        const deduped = prevClause
          ? this.joinClauseText(prevClause.text, cleaned)
          : trimBoundaryOverlap(this.lastSourceText, cleaned);
        if (!deduped) {
          if (flushed) this.flushPendingClause();
          return;
        }
        const chunks = (prevClause?.chunks ?? 0) + 1;
        this.lastSourceText = deduped;

        // Hold incomplete Korean SOV clauses briefly so the verb arrives before translation.
        const shouldHold =
          !flushed &&
          chunks < this.maxBufferedChunks &&
          deduped.length < this.maxBufferedChars &&
          isIncompleteClause(deduped, srcLang);
        if (shouldHold) {
          this.pendingClause = { text: deduped, direction, chunks, isActive };
          this.clearClauseTimer();
          this.clauseTimer = setTimeout(
            () => this.flushPendingClause(),
            this.clauseFlushTimeoutMs,
          );
          this.callbacks.onClauseBuffered?.({
            srcLang,
            tgtLang,
            sourceText: deduped,
          });
          return;
        }

        this.clearClauseTimer();
        this.pendingClause = null;
        this.translateEnqueuedCount += 1;
        this.translateQueue.enqueue({
          run: () =>
            this.translateAndEmit(deduped, direction, isActive).then(
              () => undefined,
            ),
        });
      },
    });
  }

  async sendManualText(
    text: string,
    direction: Direction,
    isActive: () => boolean = () => true,
  ): Promise<boolean> {
    const trimmed = text.trim();
    if (!trimmed || !isActive()) return false;
    let sent = false;
    await new Promise<void>((resolve, reject) => {
      this.translateQueue.enqueue({
        onDrop: () => resolve(),
        run: async () => {
          if (!isActive()) {
            resolve();
            return;
          }
          try {
            sent = await this.translateAndEmit(trimmed, direction, isActive);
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
