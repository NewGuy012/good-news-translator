import {
  type ChatMessage,
  MAX_CONTEXT_SEGMENTS,
  MAX_GLOSSARY_LENGTH,
  MAX_SERMON_NOTES_LENGTH,
  MAX_TOPIC_LENGTH,
  type TranslationContextItem,
  applyConservativeSttCorrections,
  buildSermonTranslationMessages,
  cleanTranscriptText,
  computeMaxTranslationTokens,
  createStreamCleaner,
  isIncompleteClause,
  pickInterimCommit,
  splitCompletedSentences,
  splitManualPassage,
  stripCommittedPrefix,
  stripThinkingTags,
  trimBoundaryOverlap,
  validateLocalBaseUrl,
} from "../../shared/ai.ts";
import {
  MAX_LOCAL_WAV_BYTES,
  decodeWavMonoWithRate,
  encodeAudioClipBrowser,
  encodeWavMono,
} from "../../shared/audio-codec.ts";
import {
  type AudioCodec,
  DEFAULT_SUPERTONIC_VOICE,
  type Direction,
  type Lang,
  MAX_AUDIO_FRAME_BYTES,
  MAX_TEXT_LENGTH,
  type SupertonicVoiceId,
  resolveDirection,
} from "../../shared/protocol.ts";
import { sttClient, translateClient } from "./ai-client.ts";
import { readStorage, writeStorage } from "./storage.ts";

export type AiMode = "browser" | "local";
export const LOCAL_AI_PRESET_OPTIONS = [
  "auto",
  "light",
  "balanced",
  "best",
] as const;
export type LocalAiPresetOption = (typeof LOCAL_AI_PRESET_OPTIONS)[number];

export interface HostAiSettings {
  mode: AiMode;
  rawAudio: boolean;
  sermonTopic: string;
  sermonNotes: string;
  weeklyGlossary: string;
  glossary: string;
  localPreset: LocalAiPresetOption;
  localSttUrl: string;
  localSttModel: string;
  localTranslateUrl: string;
  localTranslateModel: string;
  localTtsEnabled: boolean;
  localTtsUrl: string;
  localTtsVoice: SupertonicVoiceId;
}

type LocalEndpointStatus =
  "ready" | "loading" | "unreachable" | "invalid-url" | "error";

export type LocalLoadingPhase = "downloading" | "loading";

type LocalErrorKind =
  "loading" | "unreachable" | "timeout" | "invalid-url" | "empty" | "http";

export interface LocalFailureEvent {
  stage: "stt" | "translate";
  kind: LocalErrorKind;
  loadingPhase?: LocalLoadingPhase;
  detail: string;
}

const SETTINGS_STORAGE_KEY = "gnt-host-ai-settings-v3";
const MAX_PENDING_STT = 4;
const MAX_PENDING_TRANSLATE = 4;
const LOCAL_STT_TIMEOUT_MS = 20_000;
const LOCAL_INTERIM_TIMEOUT_MS = 6_000;
const LOCAL_TRANSLATE_TIMEOUT_MS = 20_000;
const LOCAL_TTS_TIMEOUT_MS = 20_000;
// Keep hold tight (on top of VAD's silence hang) so captions stay responsive while stitching mid-clause pauses.
const DEFAULT_CLAUSE_FLUSH_TIMEOUT_MS = 1_800;
const LOCAL_CLAUSE_FLUSH_TIMEOUT_MS = 1_100;
const DEFAULT_MAX_BUFFERED_CHUNKS = 2;
const DEFAULT_MAX_BUFFERED_CHARS = 160;
const LOCAL_MAX_BUFFERED_KO_CHARS = 80;
const LOCAL_MAX_BUFFERED_EN_CHARS = 160;
const TRANSLATION_DELTA_THROTTLE_MS = 75;

const DEFAULT_HOST_AI_SETTINGS: HostAiSettings = {
  mode: "browser",
  rawAudio: false,
  sermonTopic: "",
  sermonNotes: "",
  weeklyGlossary: "",
  glossary: "",
  localPreset: "auto",
  localSttUrl: "http://localhost:8081/v1",
  localSttModel: "cohere-transcribe-2.0",
  localTranslateUrl: "http://localhost:8080/v1",
  localTranslateModel: "",
  localTtsEnabled: true,
  localTtsUrl: "http://localhost:8082/v1",
  localTtsVoice: DEFAULT_SUPERTONIC_VOICE,
};

function readString(value: unknown, fallback: string, maxLen = 256): string {
  return typeof value === "string" ? value.slice(0, maxLen) : fallback;
}

export function parseAiModeQueryParam(search: string): {
  mode: AiMode | null;
  cleanedSearch: string;
} {
  if (!search) return { mode: null, cleanedSearch: "" };
  const params = new URLSearchParams(search);
  const raw = params.get("ai")?.trim().toLowerCase() ?? null;
  const mode: AiMode | null = raw === "local" || raw === "browser" ? raw : null;
  if (!params.has("ai")) return { mode: null, cleanedSearch: search };
  params.delete("ai");
  const next = params.toString();
  return { mode, cleanedSearch: next ? `?${next}` : "" };
}

export function loadHostAiSettings(): HostAiSettings {
  const raw = readStorage(SETTINGS_STORAGE_KEY);
  if (!raw) return { ...DEFAULT_HOST_AI_SETTINGS };
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const rawLocalSttModel = readString(
      parsed.localSttModel,
      DEFAULT_HOST_AI_SETTINGS.localSttModel,
      128,
    );
    return {
      mode: parsed.mode === "local" ? "local" : "browser",
      rawAudio: parsed.rawAudio === true,
      sermonTopic: readString(parsed.sermonTopic, "", MAX_TOPIC_LENGTH),
      sermonNotes: readString(parsed.sermonNotes, "", MAX_SERMON_NOTES_LENGTH),
      weeklyGlossary: readString(
        parsed.weeklyGlossary,
        "",
        MAX_GLOSSARY_LENGTH,
      ),
      glossary: readString(parsed.glossary, "", MAX_GLOSSARY_LENGTH),
      localPreset:
        typeof parsed.localPreset === "string" &&
        (LOCAL_AI_PRESET_OPTIONS as readonly string[]).includes(
          parsed.localPreset,
        )
          ? (parsed.localPreset as LocalAiPresetOption)
          : DEFAULT_HOST_AI_SETTINGS.localPreset,
      localSttUrl: readString(
        parsed.localSttUrl,
        DEFAULT_HOST_AI_SETTINGS.localSttUrl,
      ),
      // Migrate stale Whisper IDs saved before Cohere 2.0 became the default.
      localSttModel: /whisper/i.test(rawLocalSttModel)
        ? DEFAULT_HOST_AI_SETTINGS.localSttModel
        : rawLocalSttModel,
      localTranslateUrl: readString(
        parsed.localTranslateUrl,
        DEFAULT_HOST_AI_SETTINGS.localTranslateUrl,
      ),
      localTranslateModel: readString(
        parsed.localTranslateModel,
        DEFAULT_HOST_AI_SETTINGS.localTranslateModel,
        128,
      ),
      localTtsEnabled: parsed.localTtsEnabled !== false,
      localTtsUrl: readString(
        parsed.localTtsUrl,
        DEFAULT_HOST_AI_SETTINGS.localTtsUrl,
      ),
      // Always reset booth voice pick to default on reload.
      localTtsVoice: DEFAULT_SUPERTONIC_VOICE,
    };
  } catch {
    return { ...DEFAULT_HOST_AI_SETTINGS };
  }
}

export function saveHostAiSettings(settings: HostAiSettings): void {
  const { localTtsVoice: _localTtsVoice, ...persisted } = settings;
  writeStorage(SETTINGS_STORAGE_KEY, JSON.stringify(persisted));
}

export interface LocalEndpointProbe {
  ok: boolean;
  status: LocalEndpointStatus;
  message: string;
  loadingPhase?: LocalLoadingPhase;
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
      return {
        ok: false,
        status: "error",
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

  constructor(
    kind: LocalErrorKind,
    message: string,
    extra?: { loadingPhase?: LocalLoadingPhase },
  ) {
    super(message);
    this.name = "LocalRequestError";
    this.kind = kind;
    this.loadingPhase = extra?.loadingPhase;
  }
}

function classifyLocalError(err: unknown): LocalRequestError {
  if (err instanceof LocalRequestError) return err;
  if (
    err instanceof Error &&
    (err.name === "TimeoutError" || err.name === "AbortError")
  ) {
    return new LocalRequestError("timeout", "Request timed out.");
  }
  return new LocalRequestError(
    "unreachable",
    err instanceof Error ? err.message : String(err),
  );
}

async function fetchLocal(url: string, init: RequestInit): Promise<Response> {
  try {
    return await fetch(url, init);
  } catch (err) {
    throw classifyLocalError(err);
  }
}

async function throwHttpLocalError(res: Response): Promise<never> {
  const detail = await readErrorMessage(res);
  if (res.status === 503) {
    throw new LocalRequestError("loading", detail, {
      loadingPhase: detectLoadingPhase(detail),
    });
  }
  if (res.status === 502) {
    throw new LocalRequestError("unreachable", detail);
  }
  throw new LocalRequestError("http", detail);
}

async function transcribeLocal(params: {
  audio: Float32Array;
  srcLang: Lang;
  settings: HostAiSettings;
  timeoutMs: number;
  signal?: AbortSignal;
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
  if (params.settings.localSttModel.trim()) {
    form.set("model", params.settings.localSttModel.trim());
  }
  form.set("response_format", "json");
  const timeout = AbortSignal.timeout(params.timeoutMs);
  const signal = params.signal
    ? AbortSignal.any([params.signal, timeout])
    : timeout;
  const res = await fetchLocal(`${baseUrl}/audio/transcriptions`, {
    method: "POST",
    body: form,
    signal,
  });
  if (!res.ok) await throwHttpLocalError(res);
  let data: { text?: unknown };
  try {
    data = (await res.json()) as { text?: unknown };
  } catch (err) {
    throw classifyLocalError(err);
  }
  return typeof data.text === "string" ? data.text.trim() : "";
}

async function readSseTranslation(
  body: ReadableStream<Uint8Array>,
  onDelta?: (partialText: string) => void,
): Promise<string> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  const cleaner = createStreamCleaner();
  let buf = "";
  let done = false;
  let eof = false;

  const consumeSseLine = (rawLine: string, emit: boolean): boolean => {
    const trimmed = rawLine.trim();
    if (!trimmed.startsWith("data:")) return false;
    const payload = trimmed.slice(5).trim();
    if (!payload) return false;
    if (payload === "[DONE]") return true;
    let parsed: {
      error?: string | { message?: string };
      choices?: Array<{ delta?: { content?: unknown } }>;
    };
    try {
      parsed = JSON.parse(payload) as typeof parsed;
    } catch {
      // Ignore malformed SSE keepalive or trailing partial frames.
      return false;
    }
    if (parsed.error) {
      const msg =
        typeof parsed.error === "string"
          ? parsed.error
          : parsed.error.message || "Local translation stream error.";
      throw new LocalRequestError("http", msg);
    }
    const piece = parsed.choices?.[0]?.delta?.content;
    if (typeof piece === "string" && piece) {
      const visible = cleaner.push(piece);
      if (emit && visible) onDelta?.(visible);
    }
    return false;
  };

  try {
    while (!done) {
      const chunk = await reader.read();
      if (chunk.done) {
        eof = true;
        buf += decoder.decode();
        break;
      }
      buf += decoder.decode(chunk.value, { stream: true });
      const lines = buf.split(/\r?\n/);
      buf = lines.pop() ?? "";
      for (const line of lines) {
        if (consumeSseLine(line, true)) {
          done = true;
          break;
        }
      }
    }
    if (!done && buf.trim()) consumeSseLine(buf, false);
  } catch (err) {
    throw classifyLocalError(err);
  } finally {
    // Cancel remaining body on [DONE] or error so single-slot llama-server frees the socket.
    if (!eof) await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
  return cleaner.finish();
}

async function translateLocal(params: {
  messages: ChatMessage[];
  maxTokens: number;
  settings: HostAiSettings;
  onDelta?: (partialText: string) => void;
  signal?: AbortSignal;
}): Promise<string> {
  const baseUrl = validateLocalBaseUrl(params.settings.localTranslateUrl);
  if (!baseUrl) {
    throw new LocalRequestError(
      "invalid-url",
      "Invalid local translation URL (use localhost or https://).",
    );
  }
  const model = params.settings.localTranslateModel.trim();
  const timeout = AbortSignal.timeout(LOCAL_TRANSLATE_TIMEOUT_MS);
  const signal = params.signal
    ? AbortSignal.any([params.signal, timeout])
    : timeout;
  const res = await fetchLocal(`${baseUrl}/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      ...(model ? { model } : {}),
      messages: params.messages,
      temperature: 0.15,
      top_p: 0.9,
      max_tokens: params.maxTokens,
      stream: true,
      chat_template_kwargs: { enable_thinking: false },
    }),
    signal,
  });
  if (!res.ok) await throwHttpLocalError(res);
  const contentType = res.headers.get("content-type") ?? "";
  if (contentType.includes("text/event-stream") && res.body) {
    return readSseTranslation(res.body, params.onDelta);
  }
  let data: {
    choices?: Array<{ message?: { content?: unknown } }>;
  };
  try {
    data = (await res.json()) as typeof data;
  } catch (err) {
    throw classifyLocalError(err);
  }
  const content = data.choices?.[0]?.message?.content;
  return typeof content === "string" ? stripThinkingTags(content) : "";
}

export async function synthesizeLocalSpeech(params: {
  text: string;
  lang: Lang;
  voice: SupertonicVoiceId;
  baseUrl: string;
  signal?: AbortSignal;
}): Promise<{ bytes: Uint8Array<ArrayBuffer>; codec: AudioCodec }> {
  const baseUrl = validateLocalBaseUrl(params.baseUrl);
  if (!baseUrl) {
    throw new LocalRequestError(
      "invalid-url",
      "Invalid local TTS URL (use localhost or https://).",
    );
  }
  const timeout = AbortSignal.timeout(LOCAL_TTS_TIMEOUT_MS);
  const signal = params.signal
    ? AbortSignal.any([params.signal, timeout])
    : timeout;
  const res = await fetchLocal(`${baseUrl}/audio/speech`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      input: params.text.trim().slice(0, MAX_TEXT_LENGTH),
      voice: params.voice,
      lang: params.lang,
    }),
    signal,
  });
  if (!res.ok) await throwHttpLocalError(res);
  const declaredLen = Number(res.headers.get("content-length") ?? "0");
  if (Number.isFinite(declaredLen) && declaredLen > MAX_LOCAL_WAV_BYTES) {
    throw new LocalRequestError("http", "Audio clip size out of bounds.");
  }
  let rawBuffer: ArrayBuffer;
  try {
    rawBuffer = await res.arrayBuffer();
  } catch (err) {
    throw classifyLocalError(err);
  }
  if (rawBuffer.byteLength < 1 || rawBuffer.byteLength > MAX_LOCAL_WAV_BYTES) {
    throw new LocalRequestError("http", "Audio clip size out of bounds.");
  }
  const contentType = res.headers.get("content-type")?.toLowerCase() ?? "";
  if (contentType.includes("audio/mp4")) {
    if (rawBuffer.byteLength > MAX_AUDIO_FRAME_BYTES) {
      throw new LocalRequestError("http", "Audio clip size out of bounds.");
    }
    return { bytes: new Uint8Array(rawBuffer), codec: "mp4" };
  }
  const decoded = decodeWavMonoWithRate(rawBuffer);
  if (!decoded) {
    throw new LocalRequestError("http", "Invalid local WAV audio.");
  }
  const clip = await encodeAudioClipBrowser(
    decoded.samples,
    decoded.sampleRate,
    MAX_AUDIO_FRAME_BYTES,
  );
  if (
    clip.bytes.byteLength < 1 ||
    clip.bytes.byteLength > MAX_AUDIO_FRAME_BYTES
  ) {
    throw new LocalRequestError("http", "Audio clip size out of bounds.");
  }
  return clip;
}

interface PipelineSegmentResult {
  id: string;
  srcLang: Lang;
  tgtLang: Lang;
  sourceText: string;
  translatedText: string;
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
  onTranslationDelta?: (info: {
    srcLang: Lang;
    tgtLang: Lang;
    sourceText: string;
    translatedText: string;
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

export class SerialQueue {
  private pending: PendingJob[] = [];
  private running = false;
  private readonly maxPending: number;
  private readonly onError: (message: string) => void;

  constructor(maxPending: number, onError: (message: string) => void) {
    this.maxPending = maxPending;
    this.onError = onError;
  }

  get length(): number {
    return this.pending.length;
  }

  get isBusy(): boolean {
    return this.running || this.pending.length > 0;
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
  private interimAbort: AbortController | null = null;
  private activeSttAbort: AbortController | null = null;
  private activeTranslateAbort: AbortController | null = null;
  private interimGen = 0;
  private utteranceCommitted = "";
  private utteranceCommittedSentences = 0;
  private interimCommitDir: Direction | null = null;
  private pendingFlushCallback: {
    beforeCount: number;
    onIdle?: () => void;
  } | null = null;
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

  private abortLocalInterim(): void {
    if (this.interimAbort) {
      this.interimAbort.abort();
      this.interimAbort = null;
    }
  }

  private abortActiveLocalRequests(): void {
    if (this.activeSttAbort) {
      this.activeSttAbort.abort();
      this.activeSttAbort = null;
    }
    if (this.activeTranslateAbort) {
      this.activeTranslateAbort.abort();
      this.activeTranslateAbort = null;
    }
  }

  private enqueueTranslation(
    text: string,
    direction: Direction,
    isActive: () => boolean,
  ): void {
    this.translateEnqueuedCount += 1;
    this.translateQueue.enqueue({
      run: () =>
        this.translateAndEmit(text, direction, isActive).then(() => undefined),
    });
  }

  private bufferClause(
    text: string,
    direction: Direction,
    chunks: number,
    isActive: () => boolean,
    holdTimeoutMs: number,
  ): void {
    const { srcLang, tgtLang } = resolveDirection(direction);
    this.pendingClause = { text, direction, chunks, isActive };
    this.clearClauseTimer();
    this.clauseTimer = setTimeout(
      () => this.flushPendingClause(),
      holdTimeoutMs,
    );
    this.callbacks.onClauseBuffered?.({ srcLang, tgtLang, sourceText: text });
  }

  flushPendingClause(): void {
    this.interimGen += 1;
    this.abortLocalInterim();
    this.clearClauseTimer();
    this.clearUtteranceCommit();
    const pending = this.pendingClause;
    this.pendingClause = null;
    if (!pending) return;
    this.enqueueTranslation(pending.text, pending.direction, pending.isActive);
  }

  enqueueFlush(onIdle?: () => void): void {
    const beforeCount = this.translateEnqueuedCount;
    if (!this.sttQueue.isBusy) {
      if (this.pendingClause) {
        this.flushPendingClause();
      } else {
        onIdle?.();
      }
      return;
    }
    // Defer flush behind in-flight STT without pushing a sentinel that could evict real audio.
    this.pendingFlushCallback = { beforeCount, onIdle };
  }

  private runDeferredFlushIfIdle(): void {
    const flush = this.pendingFlushCallback;
    if (!flush || this.sttQueue.length > 0) return;
    this.pendingFlushCallback = null;
    if (this.pendingClause) {
      this.flushPendingClause();
    } else if (this.translateEnqueuedCount === flush.beforeCount) {
      flush.onIdle?.();
    }
  }

  private joinClauseText(prefix: string, next: string): string {
    const trimmed = trimBoundaryOverlap(prefix, next);
    if (!trimmed) return prefix;
    return `${prefix} ${trimmed}`;
  }

  private clearUtteranceCommit(): void {
    this.utteranceCommitted = "";
    this.utteranceCommittedSentences = 0;
    this.interimCommitDir = null;
  }

  clearPendingWork(): void {
    this.interimGen += 1;
    this.abortLocalInterim();
    this.abortActiveLocalRequests();
    this.clearClauseTimer();
    this.pendingClause = null;
    this.pendingFlushCallback = null;
    this.clearUtteranceCommit();
    this.sttQueue.clear();
    this.translateQueue.clear();
  }

  private emitLocalFailure(stage: "stt" | "translate", err: unknown): void {
    if (err instanceof LocalRequestError) {
      this.callbacks.onLocalFailure({
        stage,
        kind: err.kind,
        ...(err.loadingPhase ? { loadingPhase: err.loadingPhase } : {}),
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
    this.abortLocalInterim();
    this.abortActiveLocalRequests();
    this.clearClauseTimer();
    this.pendingClause = null;
    this.clearUtteranceCommit();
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

    if (settings.mode === "local") {
      const controller = new AbortController();
      this.activeSttAbort = controller;
      try {
        return await transcribeLocal({
          audio,
          srcLang,
          settings,
          timeoutMs: LOCAL_STT_TIMEOUT_MS,
          signal: controller.signal,
        });
      } catch (err) {
        if (controller.signal.aborted) return null;
        this.emitLocalFailure("stt", err);
        return null;
      } finally {
        if (this.activeSttAbort === controller) {
          this.activeSttAbort = null;
        }
      }
    }

    const { text } = await sttClient.transcribe(audio, direction);
    return text;
  }

  private async runTranslate(
    text: string,
    srcLang: Lang,
    tgtLang: Lang,
    settings: HostAiSettings,
    onDelta?: (partialText: string) => void,
  ): Promise<string | null> {
    const messages = buildSermonTranslationMessages({
      text,
      srcLang,
      tgtLang,
      context: this.context,
      glossary: settings.glossary,
      weeklyGlossary: settings.weeklyGlossary,
      topic: settings.sermonTopic,
      notes: settings.sermonNotes,
    });
    const maxTokens = computeMaxTranslationTokens(text, tgtLang);
    if (settings.mode === "local") {
      const controller = new AbortController();
      this.activeTranslateAbort = controller;
      try {
        const translated = await translateLocal({
          messages,
          maxTokens,
          settings,
          onDelta,
          signal: controller.signal,
        });
        if (controller.signal.aborted) return null;
        if (translated) return translated;
        throw new LocalRequestError("empty", "Empty translation response.");
      } catch (err) {
        if (controller.signal.aborted) return null;
        this.emitLocalFailure("translate", err);
        return null;
      } finally {
        if (this.activeTranslateAbort === controller) {
          this.activeTranslateAbort = null;
        }
      }
    }

    const result = await translateClient.translate(messages, maxTokens, {
      onDelta,
    });
    return result.text.trim() ? result.text : null;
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

    let lastDeltaAt = 0;
    let latestDelta = "";
    let deltaTimer: ReturnType<typeof setTimeout> | null = null;
    const clearDeltaTimer = () => {
      if (deltaTimer !== null) {
        clearTimeout(deltaTimer);
        deltaTimer = null;
      }
    };
    const emitDelta = (partial: string) => {
      if (!isActive() || !this.callbacks.onTranslationDelta) return;
      this.callbacks.onTranslationDelta({
        srcLang,
        tgtLang,
        sourceText: boundedSource,
        translatedText: partial,
      });
    };
    const onDelta = this.callbacks.onTranslationDelta
      ? (partial: string) => {
          if (!isActive()) return;
          latestDelta = partial;
          const now = Date.now();
          const elapsed = now - lastDeltaAt;
          if (elapsed >= TRANSLATION_DELTA_THROTTLE_MS) {
            clearDeltaTimer();
            lastDeltaAt = now;
            emitDelta(partial);
          } else if (deltaTimer === null) {
            deltaTimer = setTimeout(() => {
              deltaTimer = null;
              lastDeltaAt = Date.now();
              emitDelta(latestDelta);
            }, TRANSLATION_DELTA_THROTTLE_MS - elapsed);
          }
        }
      : undefined;

    let translatedText: string | null;
    try {
      translatedText = await this.runTranslate(
        boundedSource,
        srcLang,
        tgtLang,
        settings,
        onDelta,
      );
    } catch (err) {
      clearDeltaTimer();
      this.callbacks.onTranslatingCancel?.();
      throw err;
    }
    clearDeltaTimer();
    if (translatedText === null || !isActive()) {
      this.callbacks.onTranslatingCancel?.();
      return false;
    }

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
    });
    return true;
  }

  enqueueInterim(
    audio: Float32Array,
    direction: Direction,
    isActive: () => boolean,
    onInterim: (text: string) => void,
    commitIsActive: () => boolean = isActive,
  ): void {
    const settings = this.callbacks.getSettings();
    if (!isActive()) return;
    const { srcLang } = resolveDirection(direction);
    const gen = this.interimGen;
    const emit = (rawText: string) => {
      if (!rawText || gen !== this.interimGen || !isActive()) return;
      const pending =
        this.pendingClause?.direction === direction
          ? this.pendingClause.text
          : "";
      const cleaned = cleanTranscriptText(rawText, srcLang);
      if (!cleaned) {
        onInterim(pending);
        return;
      }
      const committedForDir =
        this.interimCommitDir === direction ? this.utteranceCommitted : "";
      const committedCountForDir =
        this.interimCommitDir === direction
          ? this.utteranceCommittedSentences
          : 0;
      const rawUncommitted = committedForDir
        ? stripCommittedPrefix(
            cleaned,
            committedForDir,
            committedCountForDir,
            srcLang,
          )
        : cleaned;
      if (!rawUncommitted) {
        onInterim(pending);
        return;
      }
      const candidate = pending
        ? this.joinClauseText(pending, rawUncommitted)
        : rawUncommitted;
      // Gate Browser WebGPU commits on an idle translator to avoid queuing behind slower GPU decodes.
      const canCommit =
        !this.sttQueue.isBusy &&
        (settings.mode === "local"
          ? this.translateQueue.length < 2
          : !this.translateQueue.isBusy);
      if (canCommit) {
        const picked = pickInterimCommit(candidate, srcLang);
        if (picked) {
          const liveSettings = this.callbacks.getSettings();
          const corrected = applyConservativeSttCorrections(
            picked.commitText,
            srcLang,
            liveSettings.glossary,
            liveSettings.sermonTopic,
            liveSettings.sermonNotes,
            liveSettings.weeklyGlossary,
          );
          if (pending) {
            this.clearClauseTimer();
            this.pendingClause = null;
            let consumedFromRaw: string;
            if (!picked.remainder) {
              consumedFromRaw = rawUncommitted;
            } else if (rawUncommitted.endsWith(picked.remainder)) {
              consumedFromRaw = rawUncommitted
                .slice(0, rawUncommitted.length - picked.remainder.length)
                .trim();
            } else {
              consumedFromRaw = stripCommittedPrefix(
                picked.commitText,
                pending,
                0,
                srcLang,
              );
            }
            if (consumedFromRaw) {
              this.utteranceCommitted = committedForDir
                ? `${committedForDir} ${consumedFromRaw}`
                : consumedFromRaw;
              this.utteranceCommittedSentences =
                committedCountForDir +
                splitCompletedSentences(consumedFromRaw, srcLang).completed
                  .length;
              this.interimCommitDir = direction;
            }
          } else {
            this.utteranceCommitted = committedForDir
              ? `${committedForDir} ${picked.commitText}`
              : picked.commitText;
            this.utteranceCommittedSentences =
              committedCountForDir + picked.commitCount;
            this.interimCommitDir = direction;
          }
          this.lastSourceText = corrected;
          this.enqueueTranslation(corrected, direction, commitIsActive);
          onInterim(picked.remainder);
          return;
        }
      }
      onInterim(candidate);
    };

    if (settings.mode === "local") {
      // Avoid occupying single-slot local STT (-np 1) when an interim or final job is already running.
      if (this.interimAbort || this.sttQueue.isBusy) return;
      const controller = new AbortController();
      this.interimAbort = controller;
      void transcribeLocal({
        audio,
        srcLang,
        settings,
        timeoutMs: LOCAL_INTERIM_TIMEOUT_MS,
        signal: controller.signal,
      })
        .then(emit)
        .catch(() => {
          // Ignore transient or aborted interim errors without interrupting live speech.
        })
        .finally(() => {
          if (this.interimAbort === controller) {
            this.interimAbort = null;
          }
        });
      return;
    }

    void sttClient
      .transcribeInterim(audio, direction)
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
    this.abortLocalInterim();
    const committedForUtterance =
      this.interimCommitDir === direction ? this.utteranceCommitted : "";
    const committedCountForUtterance =
      this.interimCommitDir === direction
        ? this.utteranceCommittedSentences
        : 0;
    this.clearUtteranceCommit();
    this.sttQueue.enqueue({
      onDrop: () => {
        this.clearUtteranceCommit();
      },
      run: async () => {
        try {
          if (!isActive()) return;
          if (
            this.pendingClause &&
            this.pendingClause.direction !== direction
          ) {
            this.flushPendingClause();
          }
          if (this.lastSttDirection && this.lastSttDirection !== direction) {
            this.lastSourceText = "";
          }
          this.lastSttDirection = direction;

          const settings = this.callbacks.getSettings();
          const { srcLang } = resolveDirection(direction);
          const raw = await this.runStt(audio, direction, settings);
          if (raw === null || !isActive()) return;
          // Strip committed prefix against uncorrected text first so typo fixes never break prefix matching.
          const cleanedUncommitted = cleanTranscriptText(raw, srcLang);
          const stripped = committedForUtterance
            ? stripCommittedPrefix(
                cleanedUncommitted,
                committedForUtterance,
                committedCountForUtterance,
                srcLang,
              )
            : cleanedUncommitted;
          const cleaned = applyConservativeSttCorrections(
            stripped,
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

          const isLocal = settings.mode === "local";
          const holdTimeoutMs = isLocal
            ? Math.min(this.clauseFlushTimeoutMs, LOCAL_CLAUSE_FLUSH_TIMEOUT_MS)
            : this.clauseFlushTimeoutMs;
          const holdMaxChars = isLocal
            ? Math.min(
                this.maxBufferedChars,
                srcLang === "ko"
                  ? LOCAL_MAX_BUFFERED_KO_CHARS
                  : LOCAL_MAX_BUFFERED_EN_CHARS,
              )
            : this.maxBufferedChars;

          // Flush completed sentences immediately even if the chunk ends with an incomplete fragment.
          if (!flushed && isIncompleteClause(deduped, srcLang)) {
            const { completed, remainder } = splitCompletedSentences(
              deduped,
              srcLang,
            );
            if (completed.length > 0 && remainder) {
              const completedText = completed.join(" ");
              const queueWasEmpty = this.translateQueue.length === 0;
              this.clearClauseTimer();
              this.pendingClause = null;
              this.enqueueTranslation(completedText, direction, isActive);
              if (queueWasEmpty && remainder.length < holdMaxChars) {
                this.bufferClause(
                  remainder,
                  direction,
                  1,
                  isActive,
                  holdTimeoutMs,
                );
              } else {
                this.enqueueTranslation(remainder, direction, isActive);
              }
              return;
            }

            // Hold incomplete clauses briefly so the trailing verb arrives before translation.
            const shouldHold =
              (!isLocal || this.translateQueue.length === 0) &&
              chunks < this.maxBufferedChunks &&
              deduped.length < holdMaxChars;
            if (shouldHold) {
              this.bufferClause(
                deduped,
                direction,
                chunks,
                isActive,
                holdTimeoutMs,
              );
              return;
            }
          }

          this.clearClauseTimer();
          this.pendingClause = null;
          this.enqueueTranslation(deduped, direction, isActive);
        } finally {
          this.runDeferredFlushIfIdle();
        }
      },
    });
  }

  async sendManualText(
    text: string,
    direction: Direction,
    isActive: () => boolean = () => true,
  ): Promise<boolean> {
    const { srcLang } = resolveDirection(direction);
    const chunks = splitManualPassage(text, srcLang);
    if (chunks.length === 0 || !isActive()) return false;
    let anySent = false;
    for (const chunk of chunks) {
      if (!isActive()) break;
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
              sent = await this.translateAndEmit(chunk, direction, isActive);
              resolve();
            } catch (err) {
              reject(err instanceof Error ? err : new Error(String(err)));
            }
          },
        });
      });
      if (sent) anySent = true;
    }
    return anySent;
  }
}
