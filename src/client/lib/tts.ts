import {
  type AudioFrameHeader,
  decodeImaAdpcm,
  encodeWavMono,
} from "../../shared/audio-codec.ts";
import { type Lang, SUPPORTED_LANGUAGES } from "../../shared/protocol.ts";

export type TtsMode = "broadcast" | "device";

export interface BroadcastAudioClip {
  header: AudioFrameHeader;
  payload: Uint8Array;
}

type TtsQueueItem =
  | { kind: "clip"; clip: BroadcastAudioClip }
  | { kind: "text"; text: string; lang: Lang };

const MAX_BACKLOG = 3;
const CATCH_UP_THRESHOLD = 2;
const CATCH_UP_BOOST = 0.15;
const SILENT_WAV_DATA_URI =
  "data:audio/wav;base64,UklGRiQAAABXQVZFZm10IBAAAAABAAEAQB8AAEAfAAABAAgAZGF0YQAAAAA=";

const NOVELTY_VOICES = new Set([
  "albert",
  "bad news",
  "bahh",
  "bells",
  "boing",
  "bubbles",
  "cellos",
  "deranged",
  "fred",
  "good news",
  "jester",
  "junior",
  "kathy",
  "organ",
  "pipe organ",
  "ralph",
  "superstar",
  "trinoids",
  "whisper",
  "wobble",
  "zarvox",
]);

function voiceQualityScore(voice: SpeechSynthesisVoice): number {
  const lower = voice.name.toLowerCase();
  let score = 0;
  if (
    lower.includes("premium") ||
    lower.includes("enhanced") ||
    lower.includes("neural")
  ) {
    score += 10;
  } else if (
    lower.includes("natural") ||
    lower.includes("siri") ||
    lower.includes("google")
  ) {
    score += 6;
  }
  if (voice.localService) score += 1;
  return score;
}

export function rankNativeVoices(
  voices: readonly SpeechSynthesisVoice[],
  lang: Lang,
): SpeechSynthesisVoice[] {
  return voices
    .filter(
      (voice) =>
        voice.lang.toLowerCase().startsWith(lang) &&
        !NOVELTY_VOICES.has(voice.name.toLowerCase()),
    )
    .sort(
      (a, b) =>
        voiceQualityScore(b) - voiceQualityScore(a) ||
        a.name.localeCompare(b.name),
    );
}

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

function setMediaSessionMetadata(lang: Lang): void {
  if (!("mediaSession" in navigator) || typeof MediaMetadata !== "function") {
    return;
  }
  try {
    navigator.mediaSession.metadata = new MediaMetadata({
      title: "Good News Translator",
      artist: SUPPORTED_LANGUAGES[lang].name,
    });
  } catch {
    // Ignore restricted MediaSession implementations.
  }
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
  private readonly onSkipChange?: (count: number) => void;

  constructor(onSkipChange?: (count: number) => void) {
    this.onSkipChange = onSkipChange;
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
    const el = new Audio() as HTMLAudioElement & {
      preservesPitch?: boolean;
      webkitPreservesPitch?: boolean;
    };
    el.preload = "auto";
    if ("preservesPitch" in el) el.preservesPitch = true;
    if ("webkitPreservesPitch" in el) el.webkitPreservesPitch = true;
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

  private pushItem(item: TtsQueueItem): void {
    this.queue.push(item);
    if (this.queue.length > MAX_BACKLOG) {
      const dropped = this.queue.length - MAX_BACKLOG;
      this.queue.splice(0, dropped);
      this.skippedCount += dropped;
      this.onSkipChange?.(this.skippedCount);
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
    if (this.cancelActive) {
      const cancel = this.cancelActive;
      this.cancelActive = null;
      cancel();
    }
    if (this.audioEl) {
      this.audioEl.pause();
      this.audioEl.onended = null;
      this.audioEl.onerror = null;
      this.audioEl.removeAttribute("src");
    }
    this.releaseCurrentUrl();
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

    return new Promise<void>((resolve) => {
      let settled = false;
      const finish = () => {
        if (settled) return;
        settled = true;
        el.onended = null;
        el.onerror = null;
        if (this.cancelActive === finish) this.cancelActive = null;
        if (this.currentObjectUrl === url) {
          this.releaseCurrentUrl();
        }
        resolve();
      };
      this.cancelActive = finish;
      el.onended = finish;
      el.onerror = finish;
      void el.play().catch(finish);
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
      window.speechSynthesis.speak(utterance);
    });
  }
}
