import {
  type TranslationContextItem,
  buildSermonSttPrompt,
  buildSermonTranslationMessages,
  buildTranslateGemmaPrompt,
  cleanTranscriptText,
  stripThinkingTags,
  trimBoundaryOverlap,
  validateLocalBaseUrl,
} from "../../shared/ai.ts";
import {
  type AudioFrameHeader,
  downsampleHalf,
  encodeImaAdpcm,
  encodeWavMono,
  packAudioFrame,
} from "../../shared/audio-codec.ts";
import {
  type Direction,
  type Lang,
  MAX_AUDIO_FRAME_BYTES,
  MAX_CONTEXT_SEGMENTS,
  MAX_GLOSSARY_LENGTH,
  MAX_TEXT_LENGTH,
  MAX_TOPIC_LENGTH,
  resolveDirection,
} from "../../shared/protocol.ts";
import type { WhisperModelId } from "../workers/stt.worker.ts";
import type { BrowserTranslatorEngine } from "../workers/translate.worker.ts";
import type { SupertonicVoiceId } from "../workers/tts.worker.ts";
import { sttClient, translateClient, ttsClient } from "./ai-client.ts";
import { translateWithChrome } from "./chrome-translator.ts";

export type AiMode = "browser" | "local";
export type BrowserPreset = "light" | "moderate" | "heavy" | "intensive";
export type LocalLlmPreset = "qwen3-4b" | "translategemma-4b";

const DEFAULT_VOICE_ID: SupertonicVoiceId = "M3";

export const SUPERTONIC_VOICES: ReadonlyArray<{
  id: SupertonicVoiceId;
  label: string;
}> = [
  { id: "M3", label: "M3 — Authoritative Male (Default)" },
  { id: "M2", label: "M2 — Deep Calm Male" },
  { id: "M5", label: "M5 — Warm Storytelling Male" },
  { id: "M1", label: "M1 — Clear Upbeat Male" },
  { id: "M4", label: "M4 — Gentle Soft Male" },
  { id: "F1", label: "F1 — Calm Composed Female" },
  { id: "F3", label: "F3 — Clear Announcer Female" },
  { id: "F5", label: "F5 — Kind Gentle Female" },
  { id: "F4", label: "F4 — Crisp Confident Female" },
  { id: "F2", label: "F2 — Bright Cheerful Female" },
];

export interface HostAiSettings {
  mode: AiMode;
  browserPreset: BrowserPreset;
  rawAudio: boolean;
  voiceEnabled: boolean;
  voiceId: SupertonicVoiceId;
  sermonTopic: string;
  glossary: string;
  localSttUrl: string;
  localSttModel: string;
  localLlmPreset: LocalLlmPreset;
  localTranslateUrl: string;
  localTranslateModel: string;
  localTtsUrl: string;
  localTtsModel: string;
  localTtsVoice: string;
}

export interface FallbackEvent {
  stage: "stt" | "translate" | "tts";
  message: string;
  source?: "local" | "chrome";
}

const SETTINGS_STORAGE_KEY = "gnt-host-ai-settings-v3";
const MAX_PENDING_STT = 4;
const MAX_PENDING_TRANSLATE = 4;
const MAX_PENDING_TTS = 2;
const LOCAL_STT_TIMEOUT_MS = 20_000;
const LOCAL_INTERIM_TIMEOUT_MS = 6_000;
const LOCAL_TRANSLATE_TIMEOUT_MS = 15_000;
const LOCAL_TTS_TIMEOUT_MS = 15_000;
const MAX_LOCAL_AUDIO_PAYLOAD = MAX_AUDIO_FRAME_BYTES - 512;

export const BROWSER_PRESETS: Record<
  BrowserPreset,
  {
    whisperModel: WhisperModelId;
    translatorEngine: BrowserTranslatorEngine;
    sttLabel: string;
    translatorLabel: string;
  }
> = {
  light: {
    whisperModel: "onnx-community/whisper-large-v3-turbo",
    translatorEngine: "chrome",
    sttLabel: "Whisper Turbo",
    translatorLabel: "Chrome Translator",
  },
  moderate: {
    whisperModel: "onnx-community/whisper-large-v3-turbo",
    translatorEngine: "lfm2",
    sttLabel: "Whisper Turbo",
    translatorLabel: "LFM2.5-1.2B",
  },
  heavy: {
    whisperModel: "onnx-community/whisper-large-v3-turbo",
    translatorEngine: "hymt",
    sttLabel: "Whisper Turbo",
    translatorLabel: "HY-MT1.5",
  },
  intensive: {
    whisperModel: "onnx-community/whisper-large-v3-ONNX",
    translatorEngine: "qwen3",
    sttLabel: "Whisper Large-v3",
    translatorLabel: "Qwen3-4B",
  },
};

const DEFAULT_HOST_AI_SETTINGS: HostAiSettings = {
  mode: "browser",
  browserPreset: "moderate",
  rawAudio: false,
  voiceEnabled: true,
  voiceId: DEFAULT_VOICE_ID,
  sermonTopic: "",
  glossary: "",
  localSttUrl: "http://localhost:8081/v1",
  localSttModel: "whisper-large-v3",
  localLlmPreset: "qwen3-4b",
  localTranslateUrl: "http://localhost:8080/v1",
  localTranslateModel: "",
  localTtsUrl: "",
  localTtsModel: "",
  localTtsVoice: "",
};

const VALID_VOICE_IDS = new Set<string>(SUPERTONIC_VOICES.map((v) => v.id));

function readString(value: unknown, fallback: string, maxLen = 256): string {
  return typeof value === "string" ? value.slice(0, maxLen) : fallback;
}

function parseBrowserPreset(raw: unknown): BrowserPreset {
  switch (raw) {
    case "light":
    case "moderate":
    case "heavy":
    case "intensive":
      return raw;
    case "balanced":
      return "moderate";
    case "accurate":
      return "heavy";
    default:
      return "moderate";
  }
}

export function loadHostAiSettings(): HostAiSettings {
  try {
    const raw = localStorage.getItem(SETTINGS_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_HOST_AI_SETTINGS };
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    return {
      mode: parsed.mode === "local" ? "local" : "browser",
      browserPreset: parseBrowserPreset(parsed.browserPreset),
      rawAudio: parsed.rawAudio === true,
      voiceEnabled: parsed.voiceEnabled !== false,
      voiceId: VALID_VOICE_IDS.has(String(parsed.voiceId))
        ? (parsed.voiceId as SupertonicVoiceId)
        : DEFAULT_VOICE_ID,
      sermonTopic: readString(parsed.sermonTopic, "", MAX_TOPIC_LENGTH),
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
      localLlmPreset:
        parsed.localLlmPreset === "translategemma-4b"
          ? "translategemma-4b"
          : "qwen3-4b",
      localTranslateUrl: readString(
        parsed.localTranslateUrl,
        DEFAULT_HOST_AI_SETTINGS.localTranslateUrl,
      ),
      localTranslateModel: readString(
        parsed.localTranslateModel,
        DEFAULT_HOST_AI_SETTINGS.localTranslateModel,
        128,
      ),
      localTtsUrl: readString(
        parsed.localTtsUrl,
        DEFAULT_HOST_AI_SETTINGS.localTtsUrl,
      ),
      localTtsModel: readString(
        parsed.localTtsModel,
        DEFAULT_HOST_AI_SETTINGS.localTtsModel,
        128,
      ),
      localTtsVoice: readString(
        parsed.localTtsVoice,
        DEFAULT_HOST_AI_SETTINGS.localTtsVoice,
        128,
      ),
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

export function shouldEnableInterim(settings: HostAiSettings): boolean {
  return settings.mode === "local" || settings.browserPreset !== "intensive";
}

export interface LocalEndpointProbe {
  ok: boolean;
  message: string;
  detectedModel?: string;
}

export async function testLocalEndpoint(
  rawUrl: string,
  options?: { allowHealthFallback?: boolean },
): Promise<LocalEndpointProbe> {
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
            return { ok: true, message: "Connected (whisper-server)" };
          }
        }
        if (healthRes.status === 503) {
          return { ok: false, message: "Loading model…" };
        }
      }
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
        "Unreachable or blocked by CORS. Enable CORS headers on your local server.",
    };
  }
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

async function transcribeLocal(params: {
  audio: Float32Array;
  srcLang: Lang;
  prompt: string;
  settings: HostAiSettings;
  timeoutMs: number;
}): Promise<string> {
  const baseUrl = validateLocalBaseUrl(params.settings.localSttUrl);
  if (!baseUrl) {
    throw new Error("Invalid local STT URL (use localhost or https://).");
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
  const res = await fetch(`${baseUrl}/audio/transcriptions`, {
    method: "POST",
    body: form,
    signal: AbortSignal.timeout(params.timeoutMs),
  });
  if (!res.ok) throw new Error(await readErrorMessage(res));
  const data = (await res.json()) as { text?: unknown };
  return typeof data.text === "string" ? data.text.trim() : "";
}

const strictTranslateGemmaUrls = new Set<string>();

async function postChatCompletion(
  baseUrl: string,
  payload: Record<string, unknown>,
): Promise<Response> {
  return fetch(`${baseUrl}/chat/completions`, {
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
}): Promise<{ text: string; backendLabel: string }> {
  const baseUrl = validateLocalBaseUrl(params.settings.localTranslateUrl);
  if (!baseUrl) {
    throw new Error(
      "Invalid local translation URL (use localhost or https://).",
    );
  }
  const model = params.settings.localTranslateModel.trim();
  const useTranslateGemma =
    params.settings.localLlmPreset === "translategemma-4b" ||
    /translategemma/i.test(model);

  let res: Response;
  if (useTranslateGemma) {
    const strictPayload = {
      ...(model ? { model } : {}),
      messages: [
        {
          role: "user",
          content: [
            {
              type: "text",
              source_lang_code: params.srcLang,
              target_lang_code: params.tgtLang,
              text: params.text.trim(),
            },
          ],
        },
      ],
      temperature: 0.1,
      max_tokens: 512,
    };
    if (strictTranslateGemmaUrls.has(baseUrl)) {
      res = await postChatCompletion(baseUrl, strictPayload);
    } else {
      const prompt = buildTranslateGemmaPrompt({
        text: params.text,
        srcLang: params.srcLang,
        tgtLang: params.tgtLang,
        context: params.context,
        glossary: params.settings.glossary,
        topic: params.settings.sermonTopic,
      });
      res = await postChatCompletion(baseUrl, {
        ...(model ? { model } : {}),
        messages: [{ role: "user", content: prompt }],
        temperature: 0.1,
        max_tokens: 512,
      });
      if (!res.ok && (res.status === 400 || res.status === 500)) {
        const message = await readErrorMessage(res);
        // External llama-server --jinja with TranslateGemma's upstream template requires structured content arrays.
        if (/template|iterable|content|source_lang_code/i.test(message)) {
          strictTranslateGemmaUrls.add(baseUrl);
          res = await postChatCompletion(baseUrl, strictPayload);
        } else {
          throw new Error(message);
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
      topic: params.settings.sermonTopic,
    });
    res = await postChatCompletion(baseUrl, {
      ...(model ? { model } : {}),
      messages,
      temperature: 0.1,
      max_tokens: 512,
      chat_template_kwargs: { enable_thinking: false },
    });
  }

  if (!res.ok) throw new Error(await readErrorMessage(res));
  const data = (await res.json()) as {
    choices?: Array<{ message?: { content?: unknown } }>;
  };
  const content = data.choices?.[0]?.message?.content;
  return {
    text: typeof content === "string" ? stripThinkingTags(content) : "",
    backendLabel: useTranslateGemma ? "TranslateGemma 3 4B" : "Local LLM",
  };
}

export async function synthesizeLocalAudio(
  text: string,
  settings: HostAiSettings,
): Promise<{ codec: "mp3" | "mp4"; payload: Uint8Array }> {
  const baseUrl = validateLocalBaseUrl(settings.localTtsUrl);
  if (!baseUrl) {
    throw new Error("Invalid local TTS URL (use localhost or https://).");
  }
  const model = settings.localTtsModel.trim();
  const voice = settings.localTtsVoice.trim();
  const res = await fetch(`${baseUrl}/audio/speech`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      ...(model ? { model } : {}),
      ...(voice ? { voice } : {}),
      input: text,
      response_format: "mp3",
    }),
    signal: AbortSignal.timeout(LOCAL_TTS_TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(await readErrorMessage(res));
  const bytes = new Uint8Array(await res.arrayBuffer());
  if (bytes.byteLength === 0 || bytes.byteLength > MAX_LOCAL_AUDIO_PAYLOAD) {
    throw new Error("Local TTS audio clip is empty or exceeds frame limit.");
  }
  const contentType = res.headers.get("content-type")?.toLowerCase() ?? "";
  return {
    codec:
      contentType.includes("mp4") || contentType.includes("aac")
        ? "mp4"
        : "mp3",
    payload: bytes,
  };
}

export async function synthesizeBrowserAudioFrame(
  segmentId: string,
  text: string,
  lang: Lang,
  voice: SupertonicVoiceId,
): Promise<ArrayBuffer | null> {
  const { audio, sampleRate } = await ttsClient.speak(text, lang, voice, 1);
  if (audio.length === 0) return null;
  const downsampled = sampleRate >= 40_000 ? downsampleHalf(audio) : audio;
  const outRate =
    sampleRate >= 40_000 ? Math.round(sampleRate / 2) : sampleRate;
  const adpcm = encodeImaAdpcm(downsampled);
  const header: AudioFrameHeader = {
    segmentId,
    lang,
    codec: "adpcm",
    sampleRate: outRate,
    sampleCount: downsampled.length,
  };
  return packAudioFrame(header, adpcm);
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
  onTranslating?: (info: {
    srcLang: Lang;
    tgtLang: Lang;
    sourceText: string;
  }) => void;
  onTranslatingCancel?: () => void;
  onPublish: (segment: PipelineSegmentResult) => void;
  onPublishAudio?: (frame: ArrayBuffer) => void;
  onFallback: (event: FallbackEvent) => void;
  onError: (message: string) => void;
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
  private readonly ttsQueue: SerialQueue;
  private context: TranslationContextItem[] = [];
  private lastSourceText = "";
  private lastSttDirection: Direction | null = null;
  private lastTranslateDirection: Direction | null = null;
  private interimInFlight = false;
  private fallbackStages = new Set<"stt" | "translate" | "tts" | "chrome">();
  private readonly callbacks: PipelineCallbacks;

  constructor(callbacks: PipelineCallbacks) {
    this.callbacks = callbacks;
    this.sttQueue = new SerialQueue(MAX_PENDING_STT, callbacks.onError);
    this.translateQueue = new SerialQueue(
      MAX_PENDING_TRANSLATE,
      callbacks.onError,
    );
    this.ttsQueue = new SerialQueue(MAX_PENDING_TTS, callbacks.onError);
  }

  clearFallback(stage?: "stt" | "translate" | "tts"): void {
    if (stage === "translate") {
      this.fallbackStages.delete("translate");
      this.fallbackStages.delete("chrome");
    } else if (stage) {
      this.fallbackStages.delete(stage);
    } else {
      this.fallbackStages.clear();
    }
  }

  resetContext(): void {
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
  ): Promise<string> {
    const { srcLang } = resolveDirection(direction);
    const prompt = buildSermonSttPrompt(
      srcLang,
      settings.glossary,
      this.lastSourceText,
      settings.sermonTopic,
    );

    if (settings.mode === "local" && !this.fallbackStages.has("stt")) {
      try {
        return await transcribeLocal({
          audio,
          srcLang,
          prompt,
          settings,
          timeoutMs: LOCAL_STT_TIMEOUT_MS,
        });
      } catch (err) {
        this.fallbackStages.add("stt");
        this.callbacks.onFallback({
          stage: "stt",
          message: err instanceof Error ? err.message : String(err),
        });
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
  ): Promise<{ text: string; backendLabel: string }> {
    if (srcLang === tgtLang) {
      return { text, backendLabel: "Passthrough" };
    }
    if (settings.mode === "local" && !this.fallbackStages.has("translate")) {
      try {
        const result = await translateLocal({
          text,
          srcLang,
          tgtLang,
          context: this.context,
          settings,
        });
        if (result.text) {
          return result;
        }
        throw new Error("Empty translation response.");
      } catch (err) {
        this.fallbackStages.add("translate");
        this.callbacks.onFallback({
          stage: "translate",
          source: "local",
          message: err instanceof Error ? err.message : String(err),
        });
      }
    }

    const preset = BROWSER_PRESETS[settings.browserPreset];
    if (preset.translatorEngine === "chrome") {
      if (!this.fallbackStages.has("chrome")) {
        try {
          const translated = await translateWithChrome(text, srcLang, tgtLang);
          if (translated) {
            return { text: translated, backendLabel: preset.translatorLabel };
          }
          throw new Error("Empty translation response.");
        } catch (err) {
          this.fallbackStages.add("chrome");
          this.callbacks.onFallback({
            stage: "translate",
            source: "chrome",
            message: err instanceof Error ? err.message : String(err),
          });
        }
      }
      const fallback = await translateClient.translate(
        "lfm2",
        text,
        srcLang,
        tgtLang,
        {
          context: this.context,
          glossary: settings.glossary,
          topic: settings.sermonTopic,
        },
      );
      return {
        text: fallback.text,
        backendLabel: BROWSER_PRESETS.moderate.translatorLabel,
      };
    }

    const result = await translateClient.translate(
      preset.translatorEngine,
      text,
      srcLang,
      tgtLang,
      {
        context: this.context,
        glossary: settings.glossary,
        topic: settings.sermonTopic,
      },
    );
    return { text: result.text, backendLabel: preset.translatorLabel };
  }

  private enqueueTts(
    segmentId: string,
    text: string,
    lang: Lang,
    isActive: () => boolean,
  ): void {
    const onPublishAudio = this.callbacks.onPublishAudio;
    if (!onPublishAudio) return;
    this.ttsQueue.enqueue({
      run: async () => {
        if (!isActive()) return;
        const settings = this.callbacks.getSettings();
        if (!settings.voiceEnabled) return;

        let frame: ArrayBuffer | null = null;
        const useLocalTts =
          settings.mode === "local" &&
          Boolean(settings.localTtsUrl.trim()) &&
          !this.fallbackStages.has("tts");

        if (useLocalTts) {
          try {
            const { codec, payload } = await synthesizeLocalAudio(
              text,
              settings,
            );
            frame = packAudioFrame({ segmentId, lang, codec }, payload);
          } catch (err) {
            this.fallbackStages.add("tts");
            this.callbacks.onFallback({
              stage: "tts",
              message: err instanceof Error ? err.message : String(err),
            });
          }
        }
        if (!frame && isActive()) {
          frame = await synthesizeBrowserAudioFrame(
            segmentId,
            text,
            lang,
            settings.voiceId,
          );
        }
        if (frame && isActive()) {
          onPublishAudio(frame);
        }
      },
    });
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
    let translatedText: string;
    let backendLabel: string;
    try {
      ({ text: translatedText, backendLabel } = await this.runTranslate(
        boundedSource,
        srcLang,
        tgtLang,
        settings,
      ));
    } catch (err) {
      this.callbacks.onTranslatingCancel?.();
      throw err;
    }
    if (!isActive()) {
      this.callbacks.onTranslatingCancel?.();
      return false;
    }

    const boundedTarget = translatedText.trim().slice(0, MAX_TEXT_LENGTH);
    const segmentId = crypto.randomUUID();
    this.context = [
      ...this.context,
      { sourceText: boundedSource, translatedText: boundedTarget },
    ].slice(-MAX_CONTEXT_SEGMENTS);

    // Publish caption immediately so TTS latency never delays live text.
    this.callbacks.onPublish({
      id: segmentId,
      srcLang,
      tgtLang,
      sourceText: boundedSource,
      translatedText: boundedTarget,
      backendLabel,
    });

    if (settings.voiceEnabled && (boundedTarget || boundedSource)) {
      this.enqueueTts(
        segmentId,
        boundedTarget || boundedSource,
        boundedTarget ? tgtLang : srcLang,
        isActive,
      );
    }
    return true;
  }

  enqueueInterim(
    audio: Float32Array,
    direction: Direction,
    isActive: () => boolean,
    onInterim: (text: string) => void,
  ): void {
    const settings = this.callbacks.getSettings();
    if (!shouldEnableInterim(settings) || !isActive()) return;
    const { srcLang } = resolveDirection(direction);
    const prompt = buildSermonSttPrompt(
      srcLang,
      settings.glossary,
      this.lastSourceText,
      settings.sermonTopic,
    );

    if (settings.mode === "local" && !this.fallbackStages.has("stt")) {
      if (this.interimInFlight) return;
      this.interimInFlight = true;
      void transcribeLocal({
        audio,
        srcLang,
        prompt,
        settings,
        timeoutMs: LOCAL_INTERIM_TIMEOUT_MS,
      })
        .then((text) => {
          if (text && isActive()) onInterim(text);
        })
        .catch(() => {
          // Ignore transient interim errors without latching fallback mid-utterance.
        })
        .finally(() => {
          this.interimInFlight = false;
        });
      return;
    }

    const { whisperModel } = BROWSER_PRESETS[settings.browserPreset];
    void sttClient
      .transcribeInterim(whisperModel, audio, direction, prompt)
      .then(({ text }) => {
        if (text && isActive()) onInterim(text);
      })
      .catch(() => {
        // Ignore transient interim errors without interrupting live speech.
      });
  }

  enqueueAudio(
    audio: Float32Array,
    direction: Direction,
    isActive: () => boolean,
  ): void {
    this.sttQueue.enqueue({
      run: async () => {
        if (!isActive()) return;
        if (this.lastSttDirection && this.lastSttDirection !== direction) {
          this.lastSourceText = "";
        }
        this.lastSttDirection = direction;

        const settings = this.callbacks.getSettings();
        const { srcLang } = resolveDirection(direction);
        const raw = await this.runStt(audio, direction, settings);
        if (!isActive()) return;
        const cleaned = cleanTranscriptText(raw, srcLang);
        if (!cleaned) return;
        const deduped = trimBoundaryOverlap(this.lastSourceText, cleaned);
        if (!deduped) return;
        this.lastSourceText = deduped;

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
