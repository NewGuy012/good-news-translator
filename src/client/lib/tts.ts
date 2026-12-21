import { type Lang, SUPPORTED_LANGUAGES } from "../../shared/protocol.ts";
import type { NeuralVoiceId } from "../workers/ai.worker.ts";
import { aiClient } from "./ai-client.ts";

export type TtsEngine = "native" | "neural";

interface TtsQueueItem {
  text: string;
  lang: Lang;
}

const MAX_BACKLOG = 2;

export function listNativeVoices(): SpeechSynthesisVoice[] {
  if (!("speechSynthesis" in window)) return [];
  const supportedPrefixes = Object.keys(SUPPORTED_LANGUAGES);
  return window.speechSynthesis
    .getVoices()
    .filter((voice) => {
      const lower = voice.lang.toLowerCase();
      return supportedPrefixes.some((code) => lower.startsWith(code));
    })
    .sort(
      (a, b) => a.lang.localeCompare(b.lang) || a.name.localeCompare(b.name),
    );
}

export class TtsPlayer {
  private queue: TtsQueueItem[] = [];
  private playing = false;
  private enabled = false;
  private engine: TtsEngine = "native";
  private speed = 1;
  private nativeVoiceUri: string | null = null;
  private neuralVoice: NeuralVoiceId = "F1";
  private audioContext: AudioContext | null = null;
  private activeSource: AudioBufferSourceNode | null = null;
  private activeUtterance: SpeechSynthesisUtterance | null = null;
  private playbackGen = 0;
  private skippedCount = 0;
  private readonly onSkipChange?: (count: number) => void;

  constructor(onSkipChange?: (count: number) => void) {
    this.onSkipChange = onSkipChange;
  }

  configure(opts: {
    enabled: boolean;
    engine: TtsEngine;
    speed: number;
    nativeVoiceUri: string | null;
    neuralVoice: NeuralVoiceId;
  }): void {
    const wasEnabled = this.enabled;
    this.enabled = opts.enabled;
    this.engine = opts.engine;
    this.speed = Math.min(1.5, Math.max(0.75, opts.speed));
    this.nativeVoiceUri = opts.nativeVoiceUri;
    this.neuralVoice = opts.neuralVoice;

    if (!opts.enabled && wasEnabled) {
      this.stop();
    } else if (opts.enabled && !wasEnabled) {
      this.unlockAudio();
    }
  }

  unlockAudio(): void {
    if (!this.audioContext && "AudioContext" in window) {
      this.audioContext = new AudioContext();
    }
    if (this.audioContext?.state === "suspended") {
      void this.audioContext.resume();
    }
    if ("speechSynthesis" in window && window.speechSynthesis.paused) {
      window.speechSynthesis.resume();
    }
  }

  enqueue(item: TtsQueueItem): void {
    const text = item.text.trim();
    if (!this.enabled || !text) return;

    this.queue.push({ text, lang: item.lang });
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

  stop(): void {
    this.playbackGen += 1;
    this.queue = [];
    this.playing = false;
    this.activeUtterance = null;
    if ("speechSynthesis" in window) {
      window.speechSynthesis.cancel();
    }
    if (this.activeSource) {
      try {
        this.activeSource.stop();
      } catch {
        // Source may have finished already.
      }
      this.activeSource.disconnect();
      this.activeSource = null;
    }
  }

  dispose(): void {
    this.stop();
    if (this.audioContext) {
      void this.audioContext.close();
      this.audioContext = null;
    }
  }

  private async drain(): Promise<void> {
    const gen = this.playbackGen;
    this.playing = true;
    while (this.enabled && gen === this.playbackGen && this.queue.length > 0) {
      const next = this.queue.shift();
      if (!next) break;
      try {
        const useNeural =
          this.engine === "neural" &&
          SUPPORTED_LANGUAGES[next.lang].supertonicSupported;
        if (useNeural) {
          await this.playNeural(next, gen);
        } else {
          await this.playNative(next, gen);
        }
      } catch {
        if (
          this.engine === "neural" &&
          SUPPORTED_LANGUAGES[next.lang].supertonicSupported &&
          this.enabled &&
          gen === this.playbackGen
        ) {
          try {
            await this.playNative(next, gen);
          } catch {
            // Ignore fallback speech errors on locked devices.
          }
        }
      }
    }
    if (gen === this.playbackGen) {
      this.playing = false;
    }
  }

  private playNative(item: TtsQueueItem, gen: number): Promise<void> {
    if (!("speechSynthesis" in window) || gen !== this.playbackGen) {
      return Promise.resolve();
    }
    return new Promise((resolve) => {
      const utterance = new SpeechSynthesisUtterance(item.text);
      utterance.lang = SUPPORTED_LANGUAGES[item.lang].bcp47;
      utterance.rate = this.speed;

      const voices = window.speechSynthesis.getVoices();
      const selected = this.nativeVoiceUri
        ? voices.find(
            (voice) =>
              voice.voiceURI === this.nativeVoiceUri &&
              voice.lang.toLowerCase().startsWith(item.lang),
          )
        : voices.find((voice) =>
            voice.lang.toLowerCase().startsWith(item.lang),
          );
      if (selected) utterance.voice = selected;

      const finish = () => {
        if (this.activeUtterance === utterance) this.activeUtterance = null;
        resolve();
      };
      this.activeUtterance = utterance;
      utterance.onend = finish;
      utterance.onerror = finish;
      window.speechSynthesis.speak(utterance);
    });
  }

  private async playNeural(item: TtsQueueItem, gen: number): Promise<void> {
    const { audio, sampleRate } = await aiClient.speak(
      item.text,
      item.lang,
      this.neuralVoice,
      this.speed,
    );
    if (!this.enabled || gen !== this.playbackGen || audio.length === 0) {
      return;
    }
    this.unlockAudio();
    const ctx = this.audioContext;
    if (!ctx) return;
    if (ctx.state === "suspended") {
      await ctx.resume();
    }
    if (!this.enabled || gen !== this.playbackGen) return;

    const buffer = ctx.createBuffer(1, audio.length, sampleRate);
    buffer.getChannelData(0).set(audio);
    const source = ctx.createBufferSource();
    source.buffer = buffer;
    source.connect(ctx.destination);
    this.activeSource = source;

    await new Promise<void>((resolve) => {
      source.onended = () => {
        if (this.activeSource === source) this.activeSource = null;
        resolve();
      };
      source.start();
    });
  }
}
