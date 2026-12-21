import { rankNativeVoices } from "../../shared/ai.ts";
import {
  type AudioFrameHeader,
  decodeImaAdpcm,
  encodeWavMono,
} from "../../shared/audio-codec.ts";
import { type Lang, SUPPORTED_LANGUAGES } from "../../shared/protocol.ts";

export type TtsMode = "broadcast" | "device";

interface BroadcastAudioClip {
  header: AudioFrameHeader;
  payload: Uint8Array;
}

export interface TtsPlayerCallbacks {
  onSkipChange?: (count: number) => void;
  onPlaybackBlocked?: () => void;
  onMediaAction?: (action: "play" | "pause" | "stop") => void;
}

type TtsQueueItem =
  | { kind: "clip"; clip: BroadcastAudioClip }
  | { kind: "text"; text: string; lang: Lang };

const MAX_BACKLOG = 3;
const CATCH_UP_THRESHOLD = 2;
const CATCH_UP_BOOST = 0.15;
// 10 ms 8 kHz 16-bit mono silent PCM WAV so iOS Safari reliably activates the audio session.
const SILENT_WAV_DATA_URI =
  "data:audio/wav;base64,UklGRsQAAABXQVZFZm10IBAAAAABAAEAQB8AAIA+AAACABAAZGF0YaAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";

export function listNativeVoices(): SpeechSynthesisVoice[] {
  if (!("speechSynthesis" in window)) return [];
  const all = window.speechSynthesis.getVoices();
  const ranked: SpeechSynthesisVoice[] = [];
  for (const code of Object.keys(SUPPORTED_LANGUAGES) as Lang[]) {
    ranked.push(...rankNativeVoices(all, code));
  }
  return ranked;
}

export function clipToAudioBlob(clip: BroadcastAudioClip): Blob | null {
  const { header, payload } = clip;
  if (header.codec === "adpcm") {
    if (!header.sampleRate || !header.sampleCount) return null;
    const pcm = decodeImaAdpcm(payload, header.sampleCount);
    return new Blob([encodeWavMono(pcm, header.sampleRate)], {
      type: "audio/wav",
    });
  }
  const copy = new Uint8Array(payload.byteLength);
  copy.set(payload);
  return new Blob([copy], {
    type: header.codec === "mp4" ? "audio/mp4" : "audio/mpeg",
  });
}

function getMediaSession(): MediaSession | null {
  return "mediaSession" in navigator ? navigator.mediaSession : null;
}

function setMediaSessionMetadata(lang: Lang): void {
  const session = getMediaSession();
  if (!session || typeof MediaMetadata !== "function") return;
  try {
    session.metadata = new MediaMetadata({
      title: "Good News Translator",
      artist: SUPPORTED_LANGUAGES[lang].name,
    });
  } catch {
    // Ignore restricted MediaSession implementations.
  }
}

function setMediaSessionPlaybackState(state: MediaSessionPlaybackState): void {
  const session = getMediaSession();
  if (!session) return;
  try {
    session.playbackState = state;
  } catch {
    // Ignore restricted MediaSession implementations.
  }
}

function estimateClipWatchdogMs(
  header: AudioFrameHeader,
  speed: number,
): number {
  const rate = Math.max(0.75, speed);
  const estimatedMs =
    header.codec === "adpcm" && header.sampleRate && header.sampleCount
      ? ((header.sampleCount / header.sampleRate) * 1_000) / rate
      : 15_000;
  return Math.min(60_000, Math.max(15_000, estimatedMs + 10_000));
}

export class TtsPlayer {
  private queue: TtsQueueItem[] = [];
  private playing = false;
  private enabled = false;
  private mode: TtsMode = "broadcast";
  private speed = 1;
  private nativeVoiceUri: string | null = null;
  private audioEl: HTMLAudioElement | null = null;
  private currentObjectUrl: string | null = null;
  private cancelActive: (() => void) | null = null;
  private speechUnlocked = false;
  private playbackGen = 0;
  private skippedCount = 0;
  private readonly callbacks: TtsPlayerCallbacks;

  constructor(callbacks: TtsPlayerCallbacks = {}) {
    this.callbacks = callbacks;
  }

  private bindMediaSessionHandlers(): void {
    const session = getMediaSession();
    if (!session || typeof session.setActionHandler !== "function") return;
    const actions: Array<"play" | "pause" | "stop"> = ["play", "pause", "stop"];
    for (const action of actions) {
      try {
        session.setActionHandler(action, () => {
          this.callbacks.onMediaAction?.(action);
        });
      } catch {
        // Older browsers throw on unsupported media session actions.
      }
    }
  }

  private clearMediaSession(): void {
    const session = getMediaSession();
    if (!session) return;
    setMediaSessionPlaybackState("none");
    if (typeof session.setActionHandler !== "function") return;
    for (const action of ["play", "pause", "stop"] as const) {
      try {
        session.setActionHandler(action, null);
      } catch {
        // Ignore unsupported actions.
      }
    }
  }

  private resetSkipped(): void {
    if (this.skippedCount === 0) return;
    this.skippedCount = 0;
    this.callbacks.onSkipChange?.(0);
  }

  private handlePlaybackBlocked(): void {
    if (!this.enabled) return;
    this.playbackGen += 1;
    this.enabled = false;
    this.queue = [];
    this.playing = false;
    this.cancelActive = null;
    this.clearAudioListeners();
    this.releaseCurrentUrl();
    setMediaSessionPlaybackState("paused");
    this.callbacks.onPlaybackBlocked?.();
  }

  private clearAudioListeners(): void {
    if (!this.audioEl) return;
    this.audioEl.onended = null;
    this.audioEl.onerror = null;
    this.audioEl.onabort = null;
    this.audioEl.onpause = null;
  }

  configure(opts: {
    enabled: boolean;
    mode: TtsMode;
    speed: number;
    nativeVoiceUri: string | null;
  }): void {
    const wasEnabled = this.enabled;
    const modeChanged = this.mode !== opts.mode;
    this.enabled = opts.enabled;
    this.mode = opts.mode;
    this.speed = Math.min(1.5, Math.max(0.75, opts.speed));
    this.nativeVoiceUri = opts.nativeVoiceUri;

    if (!opts.enabled && wasEnabled) {
      this.stop();
    } else if (opts.enabled && (!wasEnabled || modeChanged)) {
      if (modeChanged) this.stop();
      this.unlockAudio();
    }
    if (this.audioEl && this.playing) {
      this.applyPlaybackRate(this.audioEl);
    }
  }

  private ensureAudioElement(): HTMLAudioElement {
    if (this.audioEl) return this.audioEl;
    const el = new Audio();
    el.preload = "auto";
    this.applyPlaybackRate(el);
    this.audioEl = el;
    return el;
  }

  private applyPlaybackRate(el: HTMLAudioElement): void {
    const boost = this.queue.length >= CATCH_UP_THRESHOLD ? CATCH_UP_BOOST : 0;
    const rate = Math.min(1.5, Math.max(0.75, this.speed + boost));
    const pitchEl = el as HTMLAudioElement & {
      preservesPitch?: boolean;
      webkitPreservesPitch?: boolean;
    };
    if ("preservesPitch" in pitchEl) pitchEl.preservesPitch = true;
    if ("webkitPreservesPitch" in pitchEl) pitchEl.webkitPreservesPitch = true;
    // Safari resets playbackRate to defaultPlaybackRate whenever src changes.
    el.defaultPlaybackRate = rate;
    el.playbackRate = rate;
  }

  unlockAudio(): void {
    if (this.mode === "broadcast" && typeof Audio !== "undefined") {
      const el = this.ensureAudioElement();
      if (!this.playing && !this.currentObjectUrl) {
        el.src = SILENT_WAV_DATA_URI;
        void el.play().catch(() => {});
      }
    }
    if ("speechSynthesis" in window) {
      if (window.speechSynthesis.paused) {
        window.speechSynthesis.resume();
      }
      if (this.mode === "device" && !this.speechUnlocked) {
        // Synchronous empty utterance inside user gesture unlocks iOS Safari speechSynthesis.
        this.speechUnlocked = true;
        const priming = new SpeechSynthesisUtterance("");
        priming.volume = 0;
        window.speechSynthesis.speak(priming);
      }
    }
  }

  enqueueBroadcast(clip: BroadcastAudioClip): void {
    if (!this.enabled || this.mode !== "broadcast") return;
    this.pushItem({ kind: "clip", clip });
  }

  enqueueText(text: string, lang: Lang): void {
    const trimmed = text.trim();
    if (!this.enabled || this.mode !== "device" || !trimmed) return;
    this.pushItem({ kind: "text", text: trimmed, lang });
  }

  speakNow(text: string, lang: Lang, onDone?: () => void): void {
    const trimmed = text.trim();
    if (!trimmed || !("speechSynthesis" in window)) {
      onDone?.();
      return;
    }
    this.stop();
    const gen = this.playbackGen;
    this.playing = true;
    void this.playNative(trimmed, lang, gen).finally(() => {
      onDone?.();
      if (gen === this.playbackGen) {
        this.playing = false;
        if (this.enabled && this.queue.length > 0) {
          void this.drain();
        }
      }
    });
  }

  private pushItem(item: TtsQueueItem): void {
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

  private releaseCurrentUrl(): void {
    if (this.currentObjectUrl) {
      URL.revokeObjectURL(this.currentObjectUrl);
      this.currentObjectUrl = null;
    }
  }

  stop(): void {
    this.playbackGen += 1;
    this.queue = [];
    this.playing = false;
    this.resetSkipped();
    if (this.cancelActive) {
      const cancel = this.cancelActive;
      this.cancelActive = null;
      cancel();
    }
    this.clearAudioListeners();
    if (this.audioEl) {
      this.audioEl.pause();
      this.audioEl.removeAttribute("src");
    }
    this.releaseCurrentUrl();
    this.clearMediaSession();
    if ("speechSynthesis" in window) {
      window.speechSynthesis.cancel();
    }
  }

  dispose(): void {
    this.stop();
    this.audioEl = null;
  }

  private async drain(): Promise<void> {
    const gen = this.playbackGen;
    this.playing = true;
    while (this.enabled && gen === this.playbackGen && this.queue.length > 0) {
      const next = this.queue.shift();
      if (!next) break;
      try {
        if (next.kind === "clip") {
          await this.playClip(next.clip, gen);
        } else {
          await this.playNative(next.text, next.lang, gen);
        }
      } catch {
        // Skip failed clip/utterance without breaking live playback queue.
      }
    }
    if (gen === this.playbackGen) {
      this.playing = false;
    }
  }

  private playClip(clip: BroadcastAudioClip, gen: number): Promise<void> {
    if (gen !== this.playbackGen || typeof Audio === "undefined") {
      return Promise.resolve();
    }
    const blob = clipToAudioBlob(clip);
    if (!blob) return Promise.resolve();

    const el = this.ensureAudioElement();
    this.releaseCurrentUrl();
    const url = URL.createObjectURL(blob);
    this.currentObjectUrl = url;
    el.src = url;
    this.applyPlaybackRate(el);
    setMediaSessionMetadata(clip.header.lang);
    this.bindMediaSessionHandlers();
    setMediaSessionPlaybackState("playing");

    return new Promise<void>((resolve) => {
      let settled = false;
      const watchdog = window.setTimeout(
        () => finish(),
        estimateClipWatchdogMs(clip.header, this.speed),
      );
      const finish = () => {
        if (settled) return;
        settled = true;
        clearTimeout(watchdog);
        this.clearAudioListeners();
        if (this.cancelActive === finish) this.cancelActive = null;
        if (this.currentObjectUrl === url) {
          this.releaseCurrentUrl();
        }
        resolve();
      };
      this.cancelActive = finish;
      el.onended = finish;
      el.onerror = finish;
      el.onabort = finish;
      el.onpause = () => {
        if (el.ended || !this.enabled || gen !== this.playbackGen) return;
        finish();
        this.handlePlaybackBlocked();
      };
      void el.play().catch((err: unknown) => {
        if (settled) return;
        const blocked =
          typeof err === "object" &&
          err !== null &&
          "name" in err &&
          err.name === "NotAllowedError";
        finish();
        if (blocked && gen === this.playbackGen) {
          this.handlePlaybackBlocked();
        }
      });
    });
  }

  private playNative(text: string, lang: Lang, gen: number): Promise<void> {
    if (!("speechSynthesis" in window) || gen !== this.playbackGen) {
      return Promise.resolve();
    }
    return new Promise<void>((resolve) => {
      let settled = false;
      const utterance = new SpeechSynthesisUtterance(text);
      utterance.lang = SUPPORTED_LANGUAGES[lang].bcp47;
      utterance.rate =
        this.queue.length >= CATCH_UP_THRESHOLD
          ? Math.min(1.5, this.speed + CATCH_UP_BOOST)
          : this.speed;

      const voices = window.speechSynthesis.getVoices();
      const chosen =
        (this.nativeVoiceUri
          ? voices.find(
              (voice) =>
                voice.voiceURI === this.nativeVoiceUri &&
                voice.lang.toLowerCase().startsWith(lang),
            )
          : undefined) ?? rankNativeVoices(voices, lang)[0];
      if (chosen) utterance.voice = chosen;

      const watchdogMs = Math.max(12_000, text.length * 180);
      const watchdog = window.setTimeout(() => {
        if ("speechSynthesis" in window) {
          window.speechSynthesis.cancel();
        }
        finish();
      }, watchdogMs);

      const finish = () => {
        if (settled) return;
        settled = true;
        clearTimeout(watchdog);
        if (this.cancelActive === finish) this.cancelActive = null;
        resolve();
      };
      this.cancelActive = finish;
      utterance.onend = finish;
      utterance.onerror = finish;
      if (window.speechSynthesis.paused) {
        window.speechSynthesis.resume();
      }
      window.speechSynthesis.speak(utterance);
    });
  }
}
