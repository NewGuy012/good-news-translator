import { rankNativeVoices, voiceMatchesLang } from "../../shared/voices.ts";
import {
  LANGUAGE_CODES,
  type Lang,
  SUPPORTED_LANGUAGES,
} from "../../shared/protocol.ts";

interface TtsPlayerCallbacks {
  onSkipChange?: (count: number) => void;
  onPlaybackBlocked?: () => void;
  onMediaPlay?: () => void;
  onMediaPause?: () => void;
  mediaTitle?: string;
}

type TtsQueueItem =
  { kind: "speech"; text: string; lang: Lang } | { kind: "clip"; blob: Blob };

type ChunkOutcome = "ok" | "retry" | "blocked" | "aborted";

type PitchPreservingAudio = HTMLAudioElement & {
  playsInline?: boolean;
  preservesPitch?: boolean;
  webkitPreservesPitch?: boolean;
};

const SILENT_WAV =
  "data:audio/wav;base64,UklGRigAAABXQVZFZm10IBIAAAABAAEARKwAAIhYAQACABAAAABkYXRhAgAAAAEA";
const CLIP_WATCHDOG_MS = 45_000;
const CLIP_STALL_TIMEOUT_MS = 6_000;
const PAUSE_CONFIRM_DELAY_MS = 120;

const MAX_BACKLOG = 4;
const CATCH_UP_BOOST_1 = 0.1;
const CATCH_UP_BOOST_2 = 0.2;
const MAX_CATCH_UP_RATE = 1.6;
const MAX_UTTERANCE_CHARS = 160;
const MAX_CJK_UTTERANCE_CHARS = 65;
const CJK_PATTERN = /[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]/;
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
export function splitSpeechChunks(text: string, maxLen?: number): string[] {
  const trimmed = text.trim().replace(/\s+/g, " ");
  if (!trimmed) return [];
  const effectiveMax =
    maxLen ??
    (CJK_PATTERN.test(trimmed) ? MAX_CJK_UTTERANCE_CHARS : MAX_UTTERANCE_CHARS);
  if (trimmed.length <= effectiveMax) return [trimmed];

  const out: string[] = [];
  const sentences: string[] = [];
  packParts(
    trimmed.split(/(?<=[.!?。！？])\s*|(?<=[。！？])/),
    effectiveMax,
    sentences,
  );
  for (const sentence of sentences) {
    if (sentence.length <= effectiveMax) {
      out.push(sentence);
      continue;
    }
    const clauses: string[] = [];
    packParts(
      sentence.split(/(?<=[,;:，、；：])\s*|(?<=[，、；：])/),
      effectiveMax,
      clauses,
    );
    for (const clause of clauses) {
      if (clause.length <= effectiveMax) {
        out.push(clause);
      } else {
        packParts(clause.split(/\s+/), effectiveMax, out, true);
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
      document.visibilityState !== "visible"
    ) {
      return;
    }
    if (this.enabled && !this.playing && this.queue.length > 0) {
      void this.drain();
    }
    if (!("speechSynthesis" in window)) return;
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
    this.registerMediaSessionHandlers();
  }

  private registerMediaSessionHandlers(): void {
    if (typeof navigator === "undefined" || !("mediaSession" in navigator)) {
      return;
    }
    try {
      const session = navigator.mediaSession;
      session.setActionHandler("play", () => {
        this.callbacks.onMediaPlay?.();
      });
      session.setActionHandler("pause", () => {
        this.callbacks.onMediaPause?.();
      });
    } catch {
      // MediaSession actions may be unsupported on older browsers.
    }
  }

  private updateMediaSession(state: "playing" | "paused" | "none"): void {
    if (typeof navigator === "undefined" || !("mediaSession" in navigator)) {
      return;
    }
    try {
      const session = navigator.mediaSession;
      if (
        state !== "none" &&
        typeof MediaMetadata !== "undefined" &&
        this.callbacks.mediaTitle
      ) {
        session.metadata = new MediaMetadata({
          title: this.callbacks.mediaTitle,
          artist: "Good News Translator",
        });
      }
      session.playbackState = state;
    } catch {
      // Ignore restricted mediaSession implementations.
    }
  }

  private clearMediaSessionHandlers(): void {
    if (typeof navigator === "undefined" || !("mediaSession" in navigator)) {
      return;
    }
    try {
      const session = navigator.mediaSession;
      session.setActionHandler("play", null);
      session.setActionHandler("pause", null);
      session.playbackState = "none";
    } catch {
      // Ignore restricted mediaSession implementations.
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
    const hadSpeech =
      this.activeUtterance !== null ||
      this.primingUtterance !== null ||
      Boolean(synth && (synth.speaking || synth.pending));
    this.clearPriming(false);
    this.clearSettleTimer();
    if (this.cancelActive) {
      const cancel = this.cancelActive;
      this.cancelActive = null;
      cancel();
    }
    this.activeUtterance = null;
    // Only cancel speechSynthesis when speech was active so clip interruption keeps iOS gesture chains intact.
    if (hadSpeech) {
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

  private computePlaybackRate(useCatchUp = true): number {
    if (!useCatchUp) return this.speed;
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
    const nextSpeed = Math.min(1.5, Math.max(0.75, opts.speed));
    const speedChanged = nextSpeed !== this.speed;
    this.enabled = opts.enabled;
    this.speed = nextSpeed;
    this.nativeVoiceUris = nextVoices;
    if (speedChanged && this.audioEl) {
      this.audioEl.defaultPlaybackRate = nextSpeed;
      this.audioEl.playbackRate = nextSpeed;
    }
    if (voiceChanged) {
      this.failedVoices.clear();
    }

    if (!opts.enabled && wasEnabled) {
      this.stop();
      this.updateMediaSession("paused");
    } else if (opts.enabled && !wasEnabled) {
      this.failedVoices.clear();
      this.unlockAudio();
      this.updateMediaSession("playing");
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
      audioEl.muted = false;
      void audioEl
        .play()
        .then(() => {
          // Only pause the silent primer; never interrupt a real clip that already started.
          if (this.playbackGen === unlockGen && audioEl.src === SILENT_WAV) {
            audioEl.pause();
            audioEl.currentTime = 0;
          }
        })
        .catch(() => {
          if (this.playbackGen === unlockGen && audioEl.src === SILENT_WAV) {
            this.audioUnlocked = false;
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

  enqueueClip(blob: Blob): void {
    if (!this.enabled || blob.size === 0) return;
    this.enqueueItem({ kind: "clip", blob });
  }

  private runImmediate(
    task: (gen: number) => Promise<void>,
    onDone?: () => void,
  ): void {
    configureAudioSession();
    // Interrupt active playback without discarding queued live lines.
    this.cancelCurrent();
    const gen = this.playbackGen;
    this.playing = true;
    void task(gen).finally(() => {
      onDone?.();
      if (gen === this.playbackGen) {
        this.playing = false;
        if (this.enabled && this.queue.length > 0) {
          void this.drain();
        }
      }
    });
  }

  playClipNow(blob: Blob, onDone?: () => void): void {
    if (blob.size === 0 || !this.ensureAudioEl()) {
      onDone?.();
      return;
    }
    this.audioUnlocked = true;
    this.runImmediate((gen) => this.playClip(blob, gen, false), onDone);
  }

  speakNow(text: string, lang: Lang, onDone?: () => void): void {
    const trimmed = text.trim();
    if (!trimmed || !("speechSynthesis" in window)) {
      onDone?.();
      return;
    }
    this.speechUnlocked = true;
    this.runImmediate(
      (gen) => this.playText(trimmed, lang, gen, false),
      onDone,
    );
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
    this.clearMediaSessionHandlers();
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
          await this.playClip(next.blob, gen, true);
        } else {
          await this.playText(next.text, next.lang, gen, true);
        }
      } catch {
        // Skip failed utterance without breaking live playback queue.
      }
    }
    if (gen === this.playbackGen) {
      this.playing = false;
      if (this.queue.length === 0) {
        this.resetSkipped();
      }
    }
  }

  private playClip(blob: Blob, gen: number, useCatchUp = true): Promise<void> {
    const el = this.ensureAudioEl();
    if (!el || gen !== this.playbackGen) return Promise.resolve();
    return new Promise<void>((resolve) => {
      let settled = false;
      let stallTimer: number | null = null;
      let pauseTimer: number | null = null;
      const rate = this.computePlaybackRate(useCatchUp);
      this.revokeActiveClipUrl();
      const url = URL.createObjectURL(blob);
      this.activeClipUrl = url;

      const watchdog = window.setTimeout(() => finish("ok"), CLIP_WATCHDOG_MS);
      const clearSubTimers = () => {
        if (stallTimer !== null) {
          window.clearTimeout(stallTimer);
          stallTimer = null;
        }
        if (pauseTimer !== null) {
          window.clearTimeout(pauseTimer);
          pauseTimer = null;
        }
      };
      const finish = (outcome: ChunkOutcome) => {
        if (settled) return;
        settled = true;
        window.clearTimeout(watchdog);
        clearSubTimers();
        el.onended = null;
        el.onerror = null;
        el.onabort = null;
        el.onstalled = null;
        el.onwaiting = null;
        el.onplaying = null;
        el.onpause = null;
        // Keep the media slot warm on normal completion so iOS lock-screen audio stays active.
        if (outcome === "aborted" || outcome === "blocked") {
          el.pause();
          el.removeAttribute?.("src");
          el.load?.();
          this.revokeActiveClipUrl();
        }
        if (this.cancelActive === abort) this.cancelActive = null;
        if (outcome === "blocked" && gen === this.playbackGen) {
          this.handlePlaybackBlocked();
        }
        resolve();
      };
      const abort = () => finish("aborted");
      const armStallWatchdog = () => {
        if (settled) return;
        if (stallTimer !== null) window.clearTimeout(stallTimer);
        stallTimer = window.setTimeout(
          () => finish("ok"),
          CLIP_STALL_TIMEOUT_MS,
        );
      };

      this.cancelActive = abort;
      el.onended = () => finish("ok");
      el.onerror = () => finish("ok");
      el.onabort = () => finish("aborted");
      el.onstalled = armStallWatchdog;
      el.onwaiting = armStallWatchdog;
      el.onplaying = () => {
        if (stallTimer !== null) {
          window.clearTimeout(stallTimer);
          stallTimer = null;
        }
      };
      el.onpause = () => {
        if (settled || el.ended !== false || gen !== this.playbackGen) return;
        if (pauseTimer !== null) window.clearTimeout(pauseTimer);
        pauseTimer = window.setTimeout(() => {
          pauseTimer = null;
          if (
            !settled &&
            el.paused &&
            el.ended === false &&
            gen === this.playbackGen
          ) {
            this.handlePlaybackBlocked();
          }
        }, PAUSE_CONFIRM_DELAY_MS);
      };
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

  private playText(
    text: string,
    lang: Lang,
    gen: number,
    useCatchUp = true,
  ): Promise<void> {
    const chunks = splitSpeechChunks(text);
    if (chunks.length === 0 || gen !== this.playbackGen) {
      return Promise.resolve();
    }
    // Kick off the first chunk synchronously so user gestures stay intact on iOS Safari.
    return this.playChunk(chunks[0], lang, gen, useCatchUp).then(async () => {
      for (let i = 1; i < chunks.length; i++) {
        if (gen !== this.playbackGen) return;
        await this.playChunk(chunks[i], lang, gen, useCatchUp);
      }
    });
  }

  private selectVoice(
    lang: Lang,
    attempt: number,
  ): SpeechSynthesisVoice | null {
    if (attempt >= 2 || !("speechSynthesis" in window)) return null;
    const voices = window.speechSynthesis.getVoices();
    const configuredUri = this.nativeVoiceUris[lang];
    if (
      attempt === 0 &&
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

  private playChunk(
    text: string,
    lang: Lang,
    gen: number,
    useCatchUp = true,
  ): Promise<void> {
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
    const runAttempt = (attempt: number): Promise<void> =>
      this.speakChunk(text, lang, gen, attempt, useCatchUp).then((outcome) => {
        if (gen !== this.playbackGen) return;
        if (outcome === "blocked") {
          this.handlePlaybackBlocked();
          return;
        }
        if (outcome === "retry" && attempt < 2) {
          const settle = this.waitForCancelSettle(gen);
          return settle
            ? settle.then(() => runAttempt(attempt + 1))
            : runAttempt(attempt + 1);
        }
      });

    const wait = this.waitForCancelSettle(gen);
    return wait ? wait.then(() => runAttempt(0)) : runAttempt(0);
  }

  private speakChunk(
    text: string,
    lang: Lang,
    gen: number,
    attempt: number,
    useCatchUp: boolean,
  ): Promise<ChunkOutcome> {
    if (!("speechSynthesis" in window) || gen !== this.playbackGen) {
      return Promise.resolve("aborted");
    }
    return new Promise<ChunkOutcome>((resolve) => {
      let settled = false;
      let started = false;
      const rate = this.computePlaybackRate(useCatchUp);
      const chosen = this.selectVoice(lang, attempt);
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

      const msPerChar = CJK_PATTERN.test(text) ? 420 : 180;
      const watchdogMs = Math.max(
        12_000,
        Math.ceil((text.length * msPerChar) / Math.max(0.75, rate)),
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
        if (speaking) {
          // Working Android/desktop voices may play without emitting onstart; keep duration watchdog.
          return;
        }
        if (chosen) {
          this.failedVoices.add(chosen.voiceURI);
          if (attempt < 2) {
            this.cancelSpeech();
            finish("retry");
            return;
          }
        }
        if (pending) {
          this.cancelSpeech();
          finish(attempt >= 2 ? "blocked" : "retry");
          return;
        }
        if (attempt < 2 && chosen) {
          this.cancelSpeech();
          finish("retry");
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
          if (attempt < 2) {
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
