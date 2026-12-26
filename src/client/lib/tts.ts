import { rankNativeVoices, voiceMatchesLang } from "../../shared/ai.ts";
import {
  LANGUAGE_CODES,
  type Lang,
  SUPPORTED_LANGUAGES,
} from "../../shared/protocol.ts";

interface TtsPlayerCallbacks {
  onSkipChange?: (count: number) => void;
  onPlaybackBlocked?: () => void;
}

type TtsQueueItem =
  | { kind: "speech"; text: string; lang: Lang }
  | { kind: "clip"; id: string; blob: Blob; lang: Lang };

type ChunkOutcome = "ok" | "retry" | "blocked" | "aborted";

type PitchPreservingAudio = HTMLAudioElement & {
  playsInline?: boolean;
  preservesPitch?: boolean;
  webkitPreservesPitch?: boolean;
};

const SILENT_WAV =
  "data:audio/wav;base64,UklGRigAAABXQVZFZm10IBIAAAABAAEARKwAAIhYAQACABAAAABkYXRhAgAAAAEA";
const CLIP_WATCHDOG_MS = 45_000;

const MAX_BACKLOG = 4;
const CATCH_UP_BOOST_1 = 0.1;
const CATCH_UP_BOOST_2 = 0.2;
const MAX_CATCH_UP_RATE = 1.6;
const MAX_UTTERANCE_CHARS = 160;
const CANCEL_SETTLE_MS = 60;
const PRIMING_TIMEOUT_MS = 350;
const START_TIMEOUT_MS = 3_500;
const RESUME_POLL_MS = 5_000;
const RECOVERABLE_ERRORS = new Set([
  "synthesis-failed",
  "synthesis-unavailable",
  "voice-unavailable",
  "language-unavailable",
  "network",
  "audio-busy",
  "audio-hardware",
  "invalid-argument",
]);

function configureAudioSession(): void {
  if (typeof navigator === "undefined") return;
  const session = (
    navigator as Navigator & { audioSession?: { type?: string } }
  ).audioSession;
  if (!session) return;
  try {
    session.type = "playback";
  } catch {
    // Ignore unsupported or restricted audioSession implementations.
  }
}

function needsWebKitSpeechPriming(): boolean {
  if (typeof navigator === "undefined") return false;
  const ua = navigator.userAgent ?? "";
  if (/iPad|iPhone|iPod/i.test(ua)) return true;
  if (
    /Macintosh/i.test(ua) &&
    typeof navigator.maxTouchPoints === "number" &&
    navigator.maxTouchPoints > 1
  ) {
    return true;
  }
  return (
    /Safari/i.test(ua) &&
    !/Chrome|Chromium|CriOS|FxiOS|Edg|OPR|Android/i.test(ua)
  );
}

function packParts(
  parts: readonly string[],
  maxLen: number,
  out: string[],
  hardSlice = false,
): void {
  const pushOversized = (part: string) => {
    if (!hardSlice) {
      out.push(part);
      return;
    }
    for (let i = 0; i < part.length; i += maxLen) {
      out.push(part.slice(i, i + maxLen));
    }
  };
  let current = "";
  for (const raw of parts) {
    const part = raw.trim();
    if (!part) continue;
    if (!current) {
      if (part.length <= maxLen) {
        current = part;
      } else {
        pushOversized(part);
      }
      continue;
    }
    if (current.length + part.length + 1 <= maxLen) {
      current = `${current} ${part}`;
    } else {
      out.push(current);
      if (part.length <= maxLen) {
        current = part;
      } else {
        pushOversized(part);
        current = "";
      }
    }
  }
  if (current) out.push(current);
}

// Keep utterances short so Chromium does not hit its ~15 s speechSynthesis stall.
export function splitSpeechChunks(
  text: string,
  maxLen = MAX_UTTERANCE_CHARS,
): string[] {
  const trimmed = text.trim().replace(/\s+/g, " ");
  if (!trimmed) return [];
  if (trimmed.length <= maxLen) return [trimmed];

  const out: string[] = [];
  const sentences: string[] = [];
  packParts(trimmed.split(/(?<=[.!?])\s+/), maxLen, sentences);
  for (const sentence of sentences) {
    if (sentence.length <= maxLen) {
      out.push(sentence);
      continue;
    }
    const clauses: string[] = [];
    packParts(sentence.split(/(?<=[,;:])\s+/), maxLen, clauses);
    for (const clause of clauses) {
      if (clause.length <= maxLen) {
        out.push(clause);
      } else {
        packParts(clause.split(/\s+/), maxLen, out, true);
      }
    }
  }
  return out;
}

export type NativeVoiceMap = Partial<Record<Lang, string>>;

export const VOICE_SAMPLE_TEXT: Record<Lang, string> = {
  en: "Grace and peace to you.",
  ko: "은혜와 평강이 함께하시기를 바랍니다.",
};

export function listNativeVoicesByLang(): Record<Lang, SpeechSynthesisVoice[]> {
  const result = Object.fromEntries(
    LANGUAGE_CODES.map((code) => [code, [] as SpeechSynthesisVoice[]]),
  ) as Record<Lang, SpeechSynthesisVoice[]>;
  if (typeof window === "undefined" || !("speechSynthesis" in window)) {
    return result;
  }
  const all = window.speechSynthesis.getVoices();
  for (const code of LANGUAGE_CODES) {
    const seen = new Set<string>();
    result[code] = rankNativeVoices(all, code).filter((voice) => {
      if (seen.has(voice.voiceURI)) return false;
      seen.add(voice.voiceURI);
      return true;
    });
  }
  return result;
}

function extractVoiceVariantTag(voice: {
  name: string;
  voiceURI: string;
}): string | null {
  const uri = voice.voiceURI.trim();
  if (!uri) return null;
  const androidMatch =
    /(?:^|[-_])x[-_]([a-z0-9]+)(?:[-_](local|network))?$/i.exec(uri);
  if (androidMatch) {
    return androidMatch[2]
      ? `${androidMatch[1].toLowerCase()}-${androidMatch[2].toLowerCase()}`
      : androidMatch[1].toLowerCase();
  }
  const qualityMatch =
    /(?:^|[._\s-])(premium|enhanced|compact|local|network)(?:$|[._\s-])/i.exec(
      uri,
    );
  if (qualityMatch) return qualityMatch[1].toLowerCase();
  const tail = uri
    .split(/[./:#]/)
    .filter(Boolean)
    .at(-1);
  if (tail && tail.toLowerCase() !== voice.name.trim().toLowerCase()) {
    return tail;
  }
  return null;
}

export function formatNativeVoiceLabels(
  voices: readonly { name: string; lang: string; voiceURI: string }[],
): string[] {
  const bases = voices.map((voice) => `${voice.name} · ${voice.lang}`);
  const counts = new Map<string, number>();
  for (const base of bases) {
    counts.set(base, (counts.get(base) ?? 0) + 1);
  }
  const seenBase = new Map<string, number>();
  const labels = voices.map((voice, idx) => {
    const base = bases[idx];
    if ((counts.get(base) ?? 0) <= 1) return base;
    const tag = extractVoiceVariantTag(voice);
    if (tag) return `${base} (${tag})`;
    const n = (seenBase.get(base) ?? 0) + 1;
    seenBase.set(base, n);
    return `${base} (#${n})`;
  });
  // Ensure uniqueness even if two duplicate-named voices share the same extracted tag.
  const finalCounts = new Map<string, number>();
  for (const label of labels) {
    finalCounts.set(label, (finalCounts.get(label) ?? 0) + 1);
  }
  const finalSeen = new Map<string, number>();
  return labels.map((label) => {
    if ((finalCounts.get(label) ?? 0) <= 1) return label;
    const n = (finalSeen.get(label) ?? 0) + 1;
    finalSeen.set(label, n);
    return `${label} #${n}`;
  });
}

export class TtsPlayer {
  private queue: TtsQueueItem[] = [];
  private playing = false;
  private enabled = false;
  private speed = 1;
  private nativeVoiceUris: NativeVoiceMap = {};
  private activeUtterance: SpeechSynthesisUtterance | null = null;
  private primingUtterance: SpeechSynthesisUtterance | null = null;
  private primingTimer: number | null = null;
  private audioEl: PitchPreservingAudio | null = null;
  private audioUnlocked = false;
  private activeClipUrl: string | null = null;
  private cancelActive: (() => void) | null = null;
  private settleTimer: number | null = null;
  private cancelSettleResolve: (() => void) | null = null;
  private speechUnlocked = false;
  private lastCancelAt = 0;
  private playbackGen = 0;
  private skippedCount = 0;
  private readonly failedVoices = new Set<string>();
  private readonly callbacks: TtsPlayerCallbacks;

  private readonly handleVisibilityChange = (): void => {
    if (
      typeof document === "undefined" ||
      document.visibilityState !== "visible" ||
      !("speechSynthesis" in window)
    ) {
      return;
    }
    const synth = window.speechSynthesis;
    if (this.enabled && synth.paused) {
      synth.resume();
    }
    if (
      this.enabled &&
      !this.playing &&
      !this.activeUtterance &&
      (synth.speaking || synth.pending)
    ) {
      this.clearPriming(false);
      this.cancelSpeech();
      if (this.queue.length > 0) {
        void this.drain();
      }
    }
  };

  constructor(callbacks: TtsPlayerCallbacks = {}) {
    this.callbacks = callbacks;
    if (typeof document !== "undefined") {
      document.addEventListener(
        "visibilitychange",
        this.handleVisibilityChange,
      );
    }
  }

  private resetSkipped(): void {
    if (this.skippedCount === 0) return;
    this.skippedCount = 0;
    this.callbacks.onSkipChange?.(0);
  }

  private cancelSpeech(): void {
    if (!("speechSynthesis" in window)) return;
    this.lastCancelAt = Date.now();
    window.speechSynthesis.cancel();
  }

  private clearPriming(cancelIfActive = false): void {
    if (this.primingTimer !== null) {
      clearTimeout(this.primingTimer);
      this.primingTimer = null;
    }
    const hadPriming = this.primingUtterance !== null;
    if (this.primingUtterance) {
      this.primingUtterance.onend = null;
      this.primingUtterance.onerror = null;
      this.primingUtterance = null;
    }
    if (cancelIfActive && hadPriming && !this.activeUtterance) {
      this.cancelSpeech();
    }
  }

  private clearSettleTimer(): void {
    if (this.settleTimer !== null) {
      clearTimeout(this.settleTimer);
      this.settleTimer = null;
    }
    if (this.cancelSettleResolve) {
      const resolve = this.cancelSettleResolve;
      this.cancelSettleResolve = null;
      resolve();
    }
  }

  private cancelCurrent(): void {
    this.playbackGen += 1;
    const synth = "speechSynthesis" in window ? window.speechSynthesis : null;
    const hadActive =
      this.activeUtterance !== null ||
      this.primingUtterance !== null ||
      this.cancelActive !== null ||
      this.settleTimer !== null ||
      Boolean(synth && (synth.speaking || synth.pending));
    this.clearPriming(false);
    this.clearSettleTimer();
    if (this.cancelActive) {
      const cancel = this.cancelActive;
      this.cancelActive = null;
      cancel();
    }
    this.activeUtterance = null;
    if (hadActive) {
      this.cancelSpeech();
    }
  }

  private handlePlaybackBlocked(): void {
    if (!this.enabled) return;
    this.enabled = false;
    this.speechUnlocked = false;
    this.audioUnlocked = false;
    this.queue = [];
    this.playing = false;
    this.resetSkipped();
    this.cancelCurrent();
    this.callbacks.onPlaybackBlocked?.();
  }

  private ensureAudioEl(): PitchPreservingAudio | null {
    if (this.audioEl) return this.audioEl;
    if (typeof Audio === "undefined") return null;
    const el = new Audio() as PitchPreservingAudio;
    el.playsInline = true;
    el.preload = "auto";
    el.setAttribute?.("playsinline", "");
    if (el.style) el.style.display = "none";
    if (typeof document !== "undefined" && document.body?.appendChild) {
      document.body.appendChild(el);
    }
    this.audioEl = el;
    return el;
  }

  private revokeActiveClipUrl(): void {
    if (this.activeClipUrl && typeof URL !== "undefined") {
      URL.revokeObjectURL?.(this.activeClipUrl);
    }
    this.activeClipUrl = null;
  }

  private computePlaybackRate(): number {
    const boost =
      this.queue.length >= 2
        ? CATCH_UP_BOOST_2
        : this.queue.length >= 1
          ? CATCH_UP_BOOST_1
          : 0;
    return boost > 0
      ? Math.min(MAX_CATCH_UP_RATE, this.speed + boost)
      : this.speed;
  }

  private enqueueItem(item: TtsQueueItem): void {
    if (!this.enabled) return;
    this.queue.push(item);
    if (this.queue.length > MAX_BACKLOG) {
      const dropped = this.queue.length - MAX_BACKLOG;
      this.queue.splice(0, dropped);
      this.skippedCount += dropped;
      this.callbacks.onSkipChange?.(this.skippedCount);
    }
    if (!this.playing) {
      void this.drain();
    }
  }

  configure(opts: {
    enabled: boolean;
    speed: number;
    nativeVoiceUris: NativeVoiceMap;
  }): void {
    const wasEnabled = this.enabled;
    const nextVoices: NativeVoiceMap = {};
    for (const code of LANGUAGE_CODES) {
      const uri = opts.nativeVoiceUris[code]?.trim();
      if (uri) nextVoices[code] = uri;
    }
    const voiceChanged = LANGUAGE_CODES.some(
      (code) => this.nativeVoiceUris[code] !== nextVoices[code],
    );
    this.enabled = opts.enabled;
    this.speed = Math.min(1.5, Math.max(0.75, opts.speed));
    this.nativeVoiceUris = nextVoices;
    if (voiceChanged) {
      this.failedVoices.clear();
    }

    if (!opts.enabled && wasEnabled) {
      this.stop();
    } else if (opts.enabled && !wasEnabled) {
      this.failedVoices.clear();
      this.unlockAudio();
      if (!this.playing && this.queue.length > 0) {
        void this.drain();
      }
    }
  }

  private unlockAudio(): void {
    configureAudioSession();
    const audioEl = this.ensureAudioEl();
    if (audioEl && !this.audioUnlocked) {
      this.audioUnlocked = true;
      const unlockGen = this.playbackGen;
      audioEl.src = SILENT_WAV;
      audioEl.muted = true;
      void audioEl
        .play()
        .then(() => {
          // Only pause the silent primer; never interrupt a real clip that already started.
          if (this.playbackGen === unlockGen && audioEl.src === SILENT_WAV) {
            audioEl.pause();
            audioEl.currentTime = 0;
            audioEl.muted = false;
          }
        })
        .catch(() => {
          if (this.playbackGen === unlockGen && audioEl.src === SILENT_WAV) {
            this.audioUnlocked = false;
            audioEl.muted = false;
          }
        });
    }
    if (!("speechSynthesis" in window)) return;
    const synth = window.speechSynthesis;
    synth.getVoices();
    if (synth.paused) {
      synth.resume();
    }
    if (this.speechUnlocked) return;
    this.speechUnlocked = true;

    // Only WebKit requires an in-gesture speak() call; empty "" priming wedges Chromium (#40764956).
    if (!needsWebKitSpeechPriming()) {
      if (!this.playing && (synth.speaking || synth.pending)) {
        this.cancelSpeech();
      }
      return;
    }

    const priming = new SpeechSynthesisUtterance(" ");
    priming.volume = 0;
    priming.rate = 2;
    const finishPriming = () => {
      if (this.primingUtterance === priming) {
        this.clearPriming(false);
      }
    };
    priming.onend = finishPriming;
    priming.onerror = finishPriming;
    this.primingUtterance = priming;
    this.primingTimer = window.setTimeout(() => {
      if (this.primingUtterance === priming) {
        this.clearPriming(true);
      }
    }, PRIMING_TIMEOUT_MS);
    try {
      synth.speak(priming);
    } catch {
      finishPriming();
    }
  }

  enqueueText(text: string, lang: Lang): void {
    const trimmed = text.trim();
    if (!this.enabled || !trimmed) return;
    this.enqueueItem({ kind: "speech", text: trimmed, lang });
  }

  enqueueClip(id: string, blob: Blob, lang: Lang): void {
    if (!this.enabled || blob.size === 0) return;
    this.enqueueItem({ kind: "clip", id, blob, lang });
  }

  playClipNow(blob: Blob, onDone?: () => void): void {
    if (blob.size === 0 || !this.ensureAudioEl()) {
      onDone?.();
      return;
    }
    configureAudioSession();
    this.audioUnlocked = true;
    this.cancelCurrent();
    const gen = this.playbackGen;
    this.playing = true;
    void this.playClip(blob, gen).finally(() => {
      onDone?.();
      if (gen === this.playbackGen) {
        this.playing = false;
        if (this.enabled && this.queue.length > 0) {
          void this.drain();
        }
      }
    });
  }

  speakNow(text: string, lang: Lang, onDone?: () => void): void {
    const trimmed = text.trim();
    if (!trimmed || !("speechSynthesis" in window)) {
      onDone?.();
      return;
    }
    configureAudioSession();
    this.speechUnlocked = true;
    // Interrupt active speech without discarding queued live lines.
    this.cancelCurrent();
    const gen = this.playbackGen;
    this.playing = true;
    void this.playText(trimmed, lang, gen).finally(() => {
      onDone?.();
      if (gen === this.playbackGen) {
        this.playing = false;
        if (this.enabled && this.queue.length > 0) {
          void this.drain();
        }
      }
    });
  }

  stopReplay(): void {
    this.cancelCurrent();
    this.playing = false;
    if (this.enabled && this.queue.length > 0) {
      void this.drain();
    }
  }

  stop(): void {
    this.queue = [];
    this.playing = false;
    this.resetSkipped();
    this.cancelCurrent();
  }

  dispose(): void {
    if (typeof document !== "undefined") {
      document.removeEventListener(
        "visibilitychange",
        this.handleVisibilityChange,
      );
    }
    this.stop();
    if (this.audioEl) {
      this.audioEl.pause();
      this.audioEl.removeAttribute?.("src");
      this.audioEl.remove?.();
      this.audioEl = null;
    }
    this.revokeActiveClipUrl();
  }

  private async drain(): Promise<void> {
    const gen = this.playbackGen;
    this.playing = true;
    while (this.enabled && gen === this.playbackGen && this.queue.length > 0) {
      const next = this.queue.shift();
      if (!next) break;
      try {
        if (next.kind === "clip") {
          await this.playClip(next.blob, gen);
        } else {
          await this.playText(next.text, next.lang, gen);
        }
      } catch {
        // Skip failed utterance without breaking live playback queue.
      }
    }
    if (gen === this.playbackGen) {
      this.playing = false;
    }
  }

  private playClip(blob: Blob, gen: number): Promise<void> {
    const el = this.ensureAudioEl();
    if (!el || gen !== this.playbackGen) return Promise.resolve();
    return new Promise<void>((resolve) => {
      let settled = false;
      const rate = this.computePlaybackRate();
      this.revokeActiveClipUrl();
      const url = URL.createObjectURL(blob);
      this.activeClipUrl = url;

      const watchdog = window.setTimeout(() => finish("ok"), CLIP_WATCHDOG_MS);
      const finish = (outcome: ChunkOutcome) => {
        if (settled) return;
        settled = true;
        window.clearTimeout(watchdog);
        el.onended = null;
        el.onerror = null;
        const keepSourceSlot =
          outcome === "ok" &&
          gen === this.playbackGen &&
          this.queue.length > 0;
        if (!keepSourceSlot) {
          el.pause();
          el.removeAttribute?.("src");
          el.load?.();
        }
        this.revokeActiveClipUrl();
        if (this.cancelActive === abort) this.cancelActive = null;
        if (outcome === "blocked" && gen === this.playbackGen) {
          this.handlePlaybackBlocked();
        }
        resolve();
      };
      const abort = () => finish("aborted");

      this.cancelActive = abort;
      el.onended = () => finish("ok");
      el.onerror = () => finish("ok");
      el.muted = false;
      el.src = url;
      el.defaultPlaybackRate = rate;
      if ("preservesPitch" in el) el.preservesPitch = true;
      if ("webkitPreservesPitch" in el) el.webkitPreservesPitch = true;
      el.load?.();
      // load() resets playbackRate to defaultPlaybackRate per HTML media spec.
      el.playbackRate = rate;

      void el.play().catch((err: unknown) => {
        const name =
          typeof err === "object" && err !== null && "name" in err
            ? String(err.name)
            : "";
        finish(name === "NotAllowedError" ? "blocked" : "ok");
      });
    });
  }

  // Chrome/WebKit silently drops speak() calls issued immediately after cancel().
  private waitForCancelSettle(gen: number): Promise<void> | null {
    if (this.lastCancelAt === 0 || gen !== this.playbackGen) return null;
    const remaining = CANCEL_SETTLE_MS - (Date.now() - this.lastCancelAt);
    if (remaining <= 0) return null;
    this.clearSettleTimer();
    return new Promise<void>((resolve) => {
      this.cancelSettleResolve = resolve;
      this.settleTimer = window.setTimeout(() => {
        this.settleTimer = null;
        this.lastCancelAt = 0;
        if (this.cancelSettleResolve === resolve) {
          this.cancelSettleResolve = null;
        }
        resolve();
      }, remaining);
    });
  }

  private playText(text: string, lang: Lang, gen: number): Promise<void> {
    const chunks = splitSpeechChunks(text);
    if (chunks.length === 0 || gen !== this.playbackGen) {
      return Promise.resolve();
    }
    // Kick off the first chunk synchronously so user gestures stay intact on iOS Safari.
    return this.playChunk(chunks[0], lang, gen).then(async () => {
      for (let i = 1; i < chunks.length; i++) {
        if (gen !== this.playbackGen) return;
        await this.playChunk(chunks[i], lang, gen);
      }
    });
  }

  private selectVoice(
    lang: Lang,
    allowConfigured: boolean,
  ): SpeechSynthesisVoice | null {
    if (!("speechSynthesis" in window)) return null;
    const voices = window.speechSynthesis.getVoices();
    const configuredUri = this.nativeVoiceUris[lang];
    if (
      allowConfigured &&
      configuredUri &&
      !this.failedVoices.has(configuredUri)
    ) {
      const exact = voices.find(
        (voice) =>
          voice.voiceURI === configuredUri &&
          voiceMatchesLang(voice.lang, lang),
      );
      if (exact) return exact;
    }
    const ranked = rankNativeVoices(voices, lang).filter(
      (voice) => !this.failedVoices.has(voice.voiceURI),
    );
    return ranked[0] ?? null;
  }

  private playChunk(text: string, lang: Lang, gen: number): Promise<void> {
    if (!("speechSynthesis" in window) || gen !== this.playbackGen) {
      return Promise.resolve();
    }
    const synth = window.speechSynthesis;
    // Flush stuck priming or zombie utterances before queuing a fresh chunk.
    if (
      this.primingUtterance !== null ||
      (!this.activeUtterance && (synth.speaking || synth.pending))
    ) {
      this.clearPriming(false);
      this.cancelSpeech();
    }
    const runAttempt = (isFallback: boolean): Promise<void> =>
      this.speakChunk(text, lang, gen, isFallback).then((outcome) => {
        if (gen !== this.playbackGen) return;
        if (outcome === "blocked") {
          this.handlePlaybackBlocked();
          return;
        }
        if (outcome === "retry" && !isFallback) {
          const settle = this.waitForCancelSettle(gen);
          return settle
            ? settle.then(() => runAttempt(true))
            : runAttempt(true);
        }
      });

    const wait = this.waitForCancelSettle(gen);
    return wait ? wait.then(() => runAttempt(false)) : runAttempt(false);
  }

  private speakChunk(
    text: string,
    lang: Lang,
    gen: number,
    isFallback: boolean,
  ): Promise<ChunkOutcome> {
    if (!("speechSynthesis" in window) || gen !== this.playbackGen) {
      return Promise.resolve("aborted");
    }
    return new Promise<ChunkOutcome>((resolve) => {
      let settled = false;
      let started = false;
      const rate = this.computePlaybackRate();
      const chosen = this.selectVoice(lang, !isFallback);
      const utterance = new SpeechSynthesisUtterance(text);
      utterance.rate = rate;
      if (chosen) {
        utterance.voice = chosen;
        // Match utterance.lang to voice.lang so Safari/Chromium do not drop mismatched locales.
        utterance.lang = chosen.lang || SUPPORTED_LANGUAGES[lang].bcp47;
      } else {
        utterance.lang = SUPPORTED_LANGUAGES[lang].bcp47;
      }

      // Retain a strong reference so Chrome/Safari cannot GC the utterance before onend.
      this.activeUtterance = utterance;

      const watchdogMs = Math.max(
        12_000,
        Math.ceil((text.length * 180) / Math.max(0.75, rate)),
      );
      const resumeTimer =
        typeof window.setInterval === "function"
          ? window.setInterval(() => {
              if (
                "speechSynthesis" in window &&
                window.speechSynthesis.paused &&
                gen === this.playbackGen
              ) {
                window.speechSynthesis.resume();
              }
            }, RESUME_POLL_MS)
          : null;
      const watchdog = window.setTimeout(() => {
        this.cancelSpeech();
        finish("ok");
      }, watchdogMs);
      const startTimer = window.setTimeout(() => {
        if (settled || started || gen !== this.playbackGen) return;
        const synth = window.speechSynthesis;
        const speaking = Boolean(synth.speaking);
        const pending = Boolean(synth.pending);
        if (chosen) {
          this.failedVoices.add(chosen.voiceURI);
          if (!isFallback) {
            this.cancelSpeech();
            finish("retry");
            return;
          }
        }
        if (speaking) {
          // Default voice may play without emitting onstart on some engines; keep duration watchdog.
          return;
        }
        if (pending) {
          this.cancelSpeech();
          finish(isFallback ? "blocked" : "retry");
          return;
        }
        // Not speaking, not pending, never started: browser silently dropped speak() (e.g. WebKit gesture gate).
        finish("blocked");
      }, START_TIMEOUT_MS);

      const finish = (outcome: ChunkOutcome) => {
        if (settled) return;
        settled = true;
        clearTimeout(watchdog);
        clearTimeout(startTimer);
        if (resumeTimer !== null) clearInterval(resumeTimer);
        utterance.onstart = null;
        utterance.onend = null;
        utterance.onerror = null;
        if (this.activeUtterance === utterance) this.activeUtterance = null;
        if (this.cancelActive === abort) this.cancelActive = null;
        resolve(outcome);
      };
      const abort = () => finish("aborted");

      this.cancelActive = abort;
      utterance.onstart = () => {
        started = true;
        clearTimeout(startTimer);
      };
      utterance.onend = () => finish("ok");
      utterance.onerror = (event) => {
        const errorCode =
          typeof event === "object" && event !== null && "error" in event
            ? String(event.error)
            : "";
        if (errorCode === "not-allowed" && gen === this.playbackGen) {
          finish("blocked");
          return;
        }
        if (gen === this.playbackGen && RECOVERABLE_ERRORS.has(errorCode)) {
          if (chosen) {
            this.failedVoices.add(chosen.voiceURI);
          }
          if (!isFallback) {
            this.cancelSpeech();
            finish("retry");
            return;
          }
        }
        finish("ok");
      };
      if (window.speechSynthesis.paused) {
        window.speechSynthesis.resume();
      }
      try {
        window.speechSynthesis.speak(utterance);
      } catch {
        finish("ok");
      }
    });
  }
}
