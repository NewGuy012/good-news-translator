import { rankNativeVoices } from "../../shared/ai.ts";
import { type Lang, SUPPORTED_LANGUAGES } from "../../shared/protocol.ts";

interface TtsPlayerCallbacks {
  onSkipChange?: (count: number) => void;
  onPlaybackBlocked?: () => void;
}

interface TtsQueueItem {
  text: string;
  lang: Lang;
}

const MAX_BACKLOG = 6;
const CATCH_UP_THRESHOLD = 2;
const CATCH_UP_BOOST = 0.15;
const MAX_UTTERANCE_CHARS = 160;
const CANCEL_SETTLE_MS = 60;
const RESUME_POLL_MS = 5_000;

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

export function listNativeVoices(): SpeechSynthesisVoice[] {
  if (!("speechSynthesis" in window)) return [];
  const all = window.speechSynthesis.getVoices();
  const ranked: SpeechSynthesisVoice[] = [];
  for (const code of Object.keys(SUPPORTED_LANGUAGES) as Lang[]) {
    ranked.push(...rankNativeVoices(all, code));
  }
  return ranked;
}

export class TtsPlayer {
  private queue: TtsQueueItem[] = [];
  private playing = false;
  private enabled = false;
  private speed = 1;
  private nativeVoiceUri: string | null = null;
  private activeUtterance: SpeechSynthesisUtterance | null = null;
  private primingUtterance: SpeechSynthesisUtterance | null = null;
  private cancelActive: (() => void) | null = null;
  private settleTimer: number | null = null;
  private cancelSettleResolve: (() => void) | null = null;
  private speechUnlocked = false;
  private lastCancelAt = 0;
  private playbackGen = 0;
  private skippedCount = 0;
  private readonly callbacks: TtsPlayerCallbacks;

  constructor(callbacks: TtsPlayerCallbacks = {}) {
    this.callbacks = callbacks;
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
    const hadActive =
      this.activeUtterance !== null ||
      this.cancelActive !== null ||
      this.settleTimer !== null;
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
    this.queue = [];
    this.playing = false;
    this.resetSkipped();
    this.cancelCurrent();
    this.callbacks.onPlaybackBlocked?.();
  }

  configure(opts: {
    enabled: boolean;
    speed: number;
    nativeVoiceUri: string | null;
  }): void {
    const wasEnabled = this.enabled;
    this.enabled = opts.enabled;
    this.speed = Math.min(1.5, Math.max(0.75, opts.speed));
    this.nativeVoiceUri = opts.nativeVoiceUri;

    if (!opts.enabled && wasEnabled) {
      this.stop();
    } else if (opts.enabled && !wasEnabled) {
      this.unlockAudio();
      if (!this.playing && this.queue.length > 0) {
        void this.drain();
      }
    }
  }

  unlockAudio(): void {
    if (!("speechSynthesis" in window)) return;
    if (window.speechSynthesis.paused) {
      window.speechSynthesis.resume();
    }
    if (!this.speechUnlocked) {
      // Synchronous empty utterance inside user gesture unlocks iOS Safari speechSynthesis.
      this.speechUnlocked = true;
      const priming = new SpeechSynthesisUtterance("");
      priming.volume = 0;
      const clearPriming = () => {
        if (this.primingUtterance === priming) {
          this.primingUtterance = null;
        }
      };
      priming.onend = clearPriming;
      priming.onerror = clearPriming;
      this.primingUtterance = priming;
      try {
        window.speechSynthesis.speak(priming);
      } catch {
        clearPriming();
      }
    }
  }

  enqueueText(text: string, lang: Lang): void {
    const trimmed = text.trim();
    if (!this.enabled || !trimmed) return;
    this.queue.push({ text: trimmed, lang });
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

  speakNow(text: string, lang: Lang, onDone?: () => void): void {
    const trimmed = text.trim();
    if (!trimmed || !("speechSynthesis" in window)) {
      onDone?.();
      return;
    }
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

  stop(): void {
    this.queue = [];
    this.playing = false;
    this.resetSkipped();
    this.cancelCurrent();
  }

  dispose(): void {
    this.stop();
    this.primingUtterance = null;
  }

  private async drain(): Promise<void> {
    const gen = this.playbackGen;
    this.playing = true;
    while (this.enabled && gen === this.playbackGen && this.queue.length > 0) {
      const next = this.queue.shift();
      if (!next) break;
      try {
        await this.playText(next.text, next.lang, gen);
      } catch {
        // Skip failed utterance without breaking live playback queue.
      }
    }
    if (gen === this.playbackGen) {
      this.playing = false;
    }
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

  private playChunk(text: string, lang: Lang, gen: number): Promise<void> {
    if (!("speechSynthesis" in window) || gen !== this.playbackGen) {
      return Promise.resolve();
    }
    const wait = this.waitForCancelSettle(gen);
    if (wait) {
      return wait.then(() => this.speakChunk(text, lang, gen));
    }
    return this.speakChunk(text, lang, gen);
  }

  private speakChunk(text: string, lang: Lang, gen: number): Promise<void> {
    if (!("speechSynthesis" in window) || gen !== this.playbackGen) {
      return Promise.resolve();
    }
    return new Promise<void>((resolve) => {
      let settled = false;
      const rate =
        this.queue.length >= CATCH_UP_THRESHOLD
          ? Math.min(1.5, this.speed + CATCH_UP_BOOST)
          : this.speed;
      const utterance = new SpeechSynthesisUtterance(text);
      utterance.lang = SUPPORTED_LANGUAGES[lang].bcp47;
      utterance.rate = rate;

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
        finish();
      }, watchdogMs);

      const finish = () => {
        if (settled) return;
        settled = true;
        clearTimeout(watchdog);
        if (resumeTimer !== null) clearInterval(resumeTimer);
        utterance.onend = null;
        utterance.onerror = null;
        if (this.activeUtterance === utterance) this.activeUtterance = null;
        if (this.cancelActive === finish) this.cancelActive = null;
        resolve();
      };
      this.cancelActive = finish;
      utterance.onend = finish;
      utterance.onerror = (event) => {
        const errorCode =
          typeof event === "object" && event !== null && "error" in event
            ? event.error
            : undefined;
        finish();
        if (errorCode === "not-allowed" && gen === this.playbackGen) {
          this.handlePlaybackBlocked();
        }
      };
      if (window.speechSynthesis.paused) {
        window.speechSynthesis.resume();
      }
      try {
        window.speechSynthesis.speak(utterance);
      } catch {
        finish();
      }
    });
  }
}
