import {
  type AudioCodec,
  type Lang,
  type SupertonicVoiceId,
  encodeAudioFrame,
} from "../../shared/protocol.ts";
import { ttsClient } from "./ai-client.ts";
import { type AiMode, SerialQueue, synthesizeLocalSpeech } from "./host-ai.ts";

const MAX_PENDING_BOOTH_VOICE = 4;

export interface BoothVoiceJob {
  id: string;
  mode: AiMode;
  text: string;
  lang: Lang;
  voice: SupertonicVoiceId;
  baseUrl: string;
}

interface SynthClipResult {
  bytes: Uint8Array;
  codec: AudioCodec;
}

export interface BoothVoiceDispatcherOptions {
  isActive: () => boolean;
  getListenerCount: () => number;
  sendBinary: (frame: ArrayBuffer) => boolean;
  onWarning: (message: string | null) => void;
  onLocalFailure?: () => void;
  synthesizeBrowser?: (
    text: string,
    lang: Lang,
    voice: SupertonicVoiceId,
  ) => Promise<SynthClipResult>;
  synthesizeLocal?: (params: {
    text: string;
    lang: Lang;
    voice: SupertonicVoiceId;
    baseUrl: string;
    signal?: AbortSignal;
  }) => Promise<SynthClipResult>;
}

export class BoothVoiceDispatcher {
  private readonly queue: SerialQueue;
  private readonly opts: BoothVoiceDispatcherOptions;
  private readonly synthesizeBrowser: NonNullable<
    BoothVoiceDispatcherOptions["synthesizeBrowser"]
  >;
  private readonly synthesizeLocal: NonNullable<
    BoothVoiceDispatcherOptions["synthesizeLocal"]
  >;
  private gen = 0;
  private abortController: AbortController | null = null;
  private failureStreak = 0;

  constructor(opts: BoothVoiceDispatcherOptions) {
    this.opts = opts;
    this.synthesizeBrowser = opts.synthesizeBrowser ?? ttsClient.synthesize;
    this.synthesizeLocal = opts.synthesizeLocal ?? synthesizeLocalSpeech;
    this.queue = new SerialQueue(MAX_PENDING_BOOTH_VOICE, (message) => {
      this.opts.onWarning(`Booth Voice clip skipped: ${message}`);
    });
  }

  enqueue(job: BoothVoiceJob): void {
    const jobGen = this.gen;
    this.queue.enqueue({
      onDrop: () => {
        if (jobGen === this.gen) {
          this.opts.onWarning(
            "Booth Voice fell behind and skipped an older line.",
          );
        }
      },
      run: async () => {
        if (
          jobGen !== this.gen ||
          !this.opts.isActive() ||
          this.opts.getListenerCount() <= 0
        ) {
          return;
        }
        const controller = new AbortController();
        this.abortController = controller;
        try {
          const clip =
            job.mode === "browser"
              ? await this.synthesizeBrowser(job.text, job.lang, job.voice)
              : await this.synthesizeLocal({
                  text: job.text,
                  lang: job.lang,
                  voice: job.voice,
                  baseUrl: job.baseUrl,
                  signal: controller.signal,
                });
          if (jobGen !== this.gen || !this.opts.isActive()) {
            return;
          }
          const frame = encodeAudioFrame({
            segmentId: job.id,
            lang: job.lang,
            codec: clip.codec,
            bytes: clip.bytes,
          });
          if (!this.opts.sendBinary(frame)) {
            this.opts.onWarning("Booth Voice clip could not be sent.");
          } else if (this.failureStreak > 0) {
            this.failureStreak = 0;
            this.opts.onWarning(null);
          }
        } catch (err) {
          if (controller.signal.aborted || jobGen !== this.gen) return;
          // Drop failed clip silently on phones rather than switching to device TTS mid-sermon.
          this.failureStreak += 1;
          const reason = err instanceof Error ? err.message : String(err);
          this.opts.onWarning(`Booth Voice clip skipped: ${reason}`);
          if (job.mode === "local") {
            this.opts.onLocalFailure?.();
          }
        } finally {
          if (this.abortController === controller) {
            this.abortController = null;
          }
        }
      },
    });
  }

  clear(): void {
    this.gen += 1;
    this.abortController?.abort();
    this.abortController = null;
    this.queue.clear();
  }

  resetFailures(): void {
    this.failureStreak = 0;
  }
}

export interface InterimState {
  srcLang: Lang;
  tgtLang: Lang;
  sourceText: string;
  translatedText: string;
  stage?: "listening" | "translating";
}

interface PendingListening {
  srcLang: Lang;
  tgtLang: Lang;
  sourceText: string;
}

export interface InterimCaptionControllerOptions {
  setInterim: (
    next:
      | InterimState
      | null
      | ((prev: InterimState | null) => InterimState | null),
  ) => void;
  sendInterim: (msg: {
    srcLang: Lang;
    tgtLang: Lang;
    sourceText: string;
    translatedText: string;
  }) => void;
  sendEmptyInterim: () => void;
}

export class InterimCaptionController {
  private readonly opts: InterimCaptionControllerOptions;
  private hasListening = false;
  private hasTranslation = false;
  private isTranslating = false;
  private pendingListening: PendingListening | null = null;
  private restoreListeningForId: string | null = null;

  constructor(opts: InterimCaptionControllerOptions) {
    this.opts = opts;
  }

  private resetFlags(): void {
    this.hasListening = false;
    this.hasTranslation = false;
    this.isTranslating = false;
    this.pendingListening = null;
    this.restoreListeningForId = null;
  }

  private emitListening(
    srcLang: Lang,
    tgtLang: Lang,
    sourceText: string,
  ): void {
    this.hasListening = true;
    this.opts.setInterim({
      srcLang,
      tgtLang,
      sourceText,
      translatedText: "",
      stage: "listening",
    });
    this.opts.sendInterim({
      srcLang,
      tgtLang,
      sourceText,
      translatedText: "",
    });
  }

  onListening(srcLang: Lang, tgtLang: Lang, sourceText: string): void {
    if (this.isTranslating) {
      this.pendingListening = { srcLang, tgtLang, sourceText };
      return;
    }
    this.pendingListening = null;
    this.emitListening(srcLang, tgtLang, sourceText);
  }

  onInterimEmpty(): void {
    this.pendingListening = null;
    if (!this.isTranslating) this.clearListening(true);
  }

  onTranslating(srcLang: Lang, tgtLang: Lang, sourceText: string): void {
    this.hasListening = false;
    this.isTranslating = true;
    this.pendingListening = null;
    this.restoreListeningForId = null;
    this.opts.setInterim({
      srcLang,
      tgtLang,
      sourceText,
      translatedText: "",
      stage: "translating",
    });
  }

  onTranslationDelta(
    srcLang: Lang,
    tgtLang: Lang,
    sourceText: string,
    translatedText: string,
  ): void {
    if (!this.isTranslating) return;
    this.hasListening = false;
    this.hasTranslation = true;
    this.opts.setInterim({
      srcLang,
      tgtLang,
      sourceText,
      translatedText,
      stage: "translating",
    });
    this.opts.sendInterim({
      srcLang,
      tgtLang,
      sourceText,
      translatedText,
    });
  }

  onTranslatingCancel(): void {
    this.clearTranslation();
    this.resetFlags();
    this.opts.setInterim(null);
  }

  onPublish(segmentId: string, sent: boolean): void {
    this.isTranslating = false;
    this.hasTranslation = false;
    if (!sent) {
      this.pendingListening = null;
      this.restoreListeningForId = null;
      this.opts.setInterim(null);
      return;
    }
    if (this.pendingListening) {
      this.restoreListeningForId = segmentId;
      this.hasListening = true;
      this.opts.sendInterim({
        ...this.pendingListening,
        translatedText: "",
      });
    } else {
      this.restoreListeningForId = null;
    }
  }

  onSegmentEcho(segmentId: string): void {
    if (this.restoreListeningForId === segmentId && this.pendingListening) {
      const pending = this.pendingListening;
      this.restoreListeningForId = null;
      this.hasListening = true;
      this.opts.setInterim({
        ...pending,
        translatedText: "",
        stage: "listening",
      });
    } else if (!this.isTranslating) {
      this.hasListening = false;
      this.opts.setInterim(null);
    }
  }

  clearListening(clearLocal = false): void {
    if (!this.hasListening) return;
    this.hasListening = false;
    if (clearLocal) {
      this.opts.setInterim((prev) =>
        prev?.stage === "listening" ? null : prev,
      );
    }
    this.opts.sendEmptyInterim();
  }

  clearTranslation(): void {
    if (!this.hasTranslation) return;
    this.hasTranslation = false;
    this.opts.sendEmptyInterim();
  }

  onStopMic(flushing: boolean): void {
    this.pendingListening = null;
    this.restoreListeningForId = null;
    if (!flushing) this.resetFlags();
  }

  onMicFlushIdle(): void {
    if (!this.isTranslating) this.clearListening(true);
  }

  reset(sendEmptyIfActive = false): void {
    if (sendEmptyIfActive && (this.hasListening || this.hasTranslation)) {
      this.opts.sendEmptyInterim();
    }
    this.resetFlags();
    if (sendEmptyIfActive) this.opts.setInterim(null);
  }
}
