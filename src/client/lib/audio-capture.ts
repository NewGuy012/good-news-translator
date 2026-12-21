import { type ChunkEvent, VadChunker } from "../../shared/ai.ts";
import {
  type Direction,
  SUPPORTED_LANGUAGES,
  resolveDirection,
} from "../../shared/protocol.ts";
import type { VadRequest, VadResponse } from "../workers/vad.worker.ts";

export interface AudioInputDevice {
  deviceId: string;
  label: string;
}

const SAMPLE_RATE = 16_000;
const MAX_PENDING_VAD_FRAMES = 16;

export async function listAudioInputs(): Promise<AudioInputDevice[]> {
  if (!navigator.mediaDevices?.enumerateDevices) return [];
  const devices = await navigator.mediaDevices.enumerateDevices();
  return devices
    .filter((device) => device.kind === "audioinput")
    .map((device, index) => ({
      deviceId: device.deviceId,
      label: device.label || `Microphone ${index + 1}`,
    }));
}

class VadWorkerClient {
  private worker: Worker | null = null;
  private nextId = 1;
  private ready = false;
  private failed = false;
  private loadPromise: Promise<boolean> | null = null;
  private pending = new Map<
    number,
    {
      resolve: (value: unknown) => void;
      reject: (reason: Error) => void;
    }
  >();
  private progressListeners = new Set<(percent: number) => void>();

  onProgress(listener: (percent: number) => void): () => void {
    this.progressListeners.add(listener);
    return () => this.progressListeners.delete(listener);
  }

  private failAll(message: string): void {
    for (const entry of this.pending.values()) {
      entry.reject(new Error(message));
    }
    this.pending.clear();
  }

  private getWorker(): Worker | null {
    if (this.failed) return null;
    if (this.worker) return this.worker;
    try {
      const worker = new Worker(__VAD_WORKER_URL__, { type: "module" });
      worker.addEventListener("message", (event: MessageEvent<VadResponse>) => {
        const msg = event.data;
        if (!("id" in msg)) {
          for (const listener of this.progressListeners) {
            listener(Math.round(msg.progress));
          }
          return;
        }
        const entry = this.pending.get(msg.id);
        if (!entry) return;
        this.pending.delete(msg.id);
        if (msg.ok) {
          entry.resolve(msg.data);
        } else {
          entry.reject(new Error(msg.error));
        }
      });
      worker.addEventListener("error", (event) => {
        this.ready = false;
        this.failed = true;
        this.failAll(event.message || "VAD worker crashed.");
        worker.terminate();
        if (this.worker === worker) this.worker = null;
      });
      worker.addEventListener("messageerror", () => {
        this.failAll("VAD worker sent an unreadable message.");
      });
      this.worker = worker;
      return worker;
    } catch {
      this.failed = true;
      return null;
    }
  }

  preload(): Promise<boolean> {
    if (this.ready && !this.failed) return Promise.resolve(true);
    if (this.loadPromise) return this.loadPromise;
    this.failed = false;
    const worker = this.getWorker();
    if (!worker) return Promise.resolve(false);
    const id = this.nextId++;
    const next = new Promise<void>((resolve, reject) => {
      this.pending.set(id, {
        resolve: () => resolve(),
        reject,
      });
      worker.postMessage({ id, type: "load" } satisfies VadRequest);
    })
      .then(() => {
        this.ready = true;
        return true;
      })
      .catch(() => false)
      .finally(() => {
        this.loadPromise = null;
      });
    this.loadPromise = next;
    return next;
  }

  get isReady(): boolean {
    return this.ready && !this.failed;
  }

  reset(): void {
    this.worker?.postMessage({ type: "reset" } satisfies VadRequest);
  }

  score(samples: Float32Array): Promise<number | null> {
    if (!this.isReady || !this.worker) return Promise.resolve(null);
    const id = this.nextId++;
    const copy = samples.slice();
    return new Promise<number | null>((resolve) => {
      this.pending.set(id, {
        resolve: (value) => {
          const prob =
            typeof value === "object" &&
            value !== null &&
            "probability" in value &&
            typeof (value as { probability?: unknown }).probability === "number"
              ? (value as { probability: number }).probability
              : null;
          resolve(prob);
        },
        reject: () => resolve(null),
      });
      this.worker?.postMessage(
        { id, type: "score", samples: copy } satisfies VadRequest,
        [copy.buffer],
      );
    });
  }
}

const vadClient = new VadWorkerClient();

export function preloadVad(
  onProgress?: (percent: number) => void,
): Promise<boolean> {
  const unsub = onProgress ? vadClient.onProgress(onProgress) : () => {};
  return vadClient.preload().finally(unsub);
}

interface VadCaptureOptions {
  deviceId?: string;
  rawAudio?: boolean;
  enableInterim?: boolean;
  onLevel: (level: number) => void;
  onInterim: (audio: Float32Array) => void;
  onUtterance: (audio: Float32Array, flushed?: boolean) => void;
}

export class VadAudioCapture {
  private stream: MediaStream | null = null;
  private context: AudioContext | null = null;
  private worklet: AudioWorkletNode | null = null;
  private chunker = new VadChunker();
  private onUtterance:
    ((audio: Float32Array, flushed?: boolean) => void) | null = null;
  private pendingScores = 0;
  private vadDesynced = false;
  private vadChain: Promise<void> = Promise.resolve();
  private startGen = 0;

  setInterimEnabled(enabled: boolean): void {
    this.chunker.setInterimEnabled(enabled);
  }

  async start(options: VadCaptureOptions): Promise<void> {
    this.stop();
    const gen = this.startGen;
    const rawAudio = options.rawAudio ?? false;
    this.chunker = new VadChunker({ enableInterim: options.enableInterim });
    this.onUtterance = options.onUtterance;
    this.vadDesynced = false;
    vadClient.reset();
    // Kick off Silero VAD loading in parallel; RMS fallback covers frames until ready.
    void vadClient.preload();

    // Disable EC/NS so browsers don't muffle Korean consonants; Raw Audio also disables AGC for mixers.
    const audioConstraints: MediaTrackConstraints = {
      channelCount: 1,
      echoCancellation: false,
      noiseSuppression: false,
      autoGainControl: !rawAudio,
      ...(options.deviceId ? { deviceId: { exact: options.deviceId } } : {}),
    };
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: audioConstraints,
    });
    if (gen !== this.startGen) {
      for (const track of stream.getTracks()) track.stop();
      return;
    }

    let context: AudioContext | null = null;
    try {
      try {
        context = new AudioContext({ sampleRate: SAMPLE_RATE });
      } catch {
        context = new AudioContext();
      }
      if (context.state === "suspended") {
        await context.resume();
      }
      await context.audioWorklet.addModule(__PCM_WORKLET_URL__);
      if (gen !== this.startGen) {
        void context.close();
        for (const track of stream.getTracks()) track.stop();
        return;
      }

      const source = context.createMediaStreamSource(stream);
      // Remove sanctuary HVAC rumble, organ sub-bass, and podium thumps before VAD/STT.
      const highpass = context.createBiquadFilter();
      highpass.type = "highpass";
      highpass.frequency.value = 85;
      highpass.Q.value = Math.SQRT1_2;

      const worklet = new AudioWorkletNode(context, "pcm-downsample-processor");
      const emitEvents = (events: ChunkEvent[]) => {
        for (const ev of events) {
          if (ev.type === "interim") options.onInterim(ev.audio);
          else options.onUtterance(ev.audio);
        }
      };

      worklet.port.onmessage = (
        event: MessageEvent<{
          type: string;
          samples: Float32Array;
          rms: number;
        }>,
      ) => {
        if (event.data.type !== "pcm" || gen !== this.startGen) return;
        const { samples, rms } = event.data;
        options.onLevel(Math.min(1, rms * 12));

        const useNeural =
          vadClient.isReady && this.pendingScores < MAX_PENDING_VAD_FRAMES;
        if (!useNeural) {
          if (vadClient.isReady && !this.vadDesynced) {
            this.vadDesynced = true;
            vadClient.reset();
          }
          this.vadChain = this.vadChain
            .then(() => {
              if (gen !== this.startGen) return;
              emitEvents(this.chunker.push(samples, rms, null));
            })
            .catch(() => {});
          return;
        }

        this.vadDesynced = false;
        this.pendingScores += 1;
        this.vadChain = this.vadChain
          .then(async () => {
            const prob =
              gen === this.startGen ? await vadClient.score(samples) : null;
            if (gen !== this.startGen) return;
            emitEvents(this.chunker.push(samples, rms, prob));
          })
          .catch(() => {})
          .finally(() => {
            this.pendingScores = Math.max(0, this.pendingScores - 1);
          });
      };

      source.connect(highpass);
      if (context.sampleRate > SAMPLE_RATE) {
        // Anti-aliasing low-pass before worklet decimation to 16 kHz.
        const lowpass = context.createBiquadFilter();
        lowpass.type = "lowpass";
        lowpass.frequency.value = 7_200;
        lowpass.Q.value = Math.SQRT1_2;
        highpass.connect(lowpass);
        lowpass.connect(worklet);
      } else {
        highpass.connect(worklet);
      }
      this.stream = stream;
      this.context = context;
      this.worklet = worklet;
    } catch (error) {
      this.onUtterance = null;
      if (context) void context.close();
      for (const track of stream.getTracks()) track.stop();
      throw error;
    }
  }

  stop(options?: { flush?: boolean }): void {
    this.startGen += 1;
    this.pendingScores = 0;
    this.vadDesynced = false;
    this.vadChain = Promise.resolve();
    const onUtterance = this.onUtterance;
    this.onUtterance = null;
    if (options?.flush && onUtterance) {
      for (const ev of this.chunker.flush()) {
        if (ev.type === "utterance") onUtterance(ev.audio, true);
      }
    } else {
      this.chunker.reset();
    }
    vadClient.reset();
    if (this.worklet) {
      this.worklet.port.onmessage = null;
      this.worklet.disconnect();
      this.worklet = null;
    }
    if (this.context) {
      void this.context.close();
      this.context = null;
    }
    if (this.stream) {
      for (const track of this.stream.getTracks()) track.stop();
      this.stream = null;
    }
  }
}

interface SpeechRecognitionAlternativeLike {
  transcript: string;
}

interface SpeechRecognitionResultLike {
  isFinal: boolean;
  length: number;
  [index: number]: SpeechRecognitionAlternativeLike;
}

interface SpeechRecognitionEventLike {
  resultIndex: number;
  results: ArrayLike<SpeechRecognitionResultLike>;
}

interface SpeechRecognitionLike {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  onresult: ((event: SpeechRecognitionEventLike) => void) | null;
  onerror: ((event: { error: string }) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
}

type SpeechRecognitionCtor = new () => SpeechRecognitionLike;

function getSpeechRecognitionCtor(): SpeechRecognitionCtor | null {
  const win = window as unknown as {
    SpeechRecognition?: SpeechRecognitionCtor;
    webkitSpeechRecognition?: SpeechRecognitionCtor;
  };
  return win.SpeechRecognition ?? win.webkitSpeechRecognition ?? null;
}

export function isWebSpeechSupported(): boolean {
  return getSpeechRecognitionCtor() !== null;
}

const FATAL_SPEECH_ERRORS = new Set([
  "not-allowed",
  "service-not-allowed",
  "audio-capture",
]);

export class WebSpeechCapture {
  private recognition: SpeechRecognitionLike | null = null;
  private active = false;
  private lang: string | null = null;

  start(options: {
    direction: Direction;
    onInterim: (text: string) => void;
    onFinal: (text: string) => void;
    onError: (message: string) => void;
    onStop?: () => void;
  }): boolean {
    const Ctor = getSpeechRecognitionCtor();
    if (!Ctor) return false;
    this.stop();
    this.active = true;

    const recognition = new Ctor();
    recognition.continuous = true;
    recognition.interimResults = true;
    const { srcLang } = resolveDirection(options.direction);
    this.lang = SUPPORTED_LANGUAGES[srcLang].bcp47;
    recognition.lang = this.lang;

    recognition.onresult = (event) => {
      let interim = "";
      for (let i = event.resultIndex; i < event.results.length; i++) {
        const result = event.results[i];
        const transcript = result[0]?.transcript ?? "";
        if (result.isFinal) {
          const finalText = transcript.trim();
          if (finalText) options.onFinal(finalText);
        } else {
          interim += transcript;
        }
      }
      const cleaned = interim.trim();
      if (cleaned) options.onInterim(cleaned);
    };

    recognition.onerror = (event) => {
      if (event.error === "no-speech" || event.error === "aborted") return;
      options.onError(event.error);
      if (FATAL_SPEECH_ERRORS.has(event.error)) {
        this.stop();
        options.onStop?.();
      }
    };

    recognition.onend = () => {
      if (!this.active) return;
      try {
        recognition.start();
      } catch {
        // Browser may briefly refuse immediate restart.
      }
    };

    this.recognition = recognition;
    try {
      recognition.start();
    } catch (err) {
      this.stop();
      throw err;
    }
    return true;
  }

  setDirection(direction: Direction): void {
    const { srcLang } = resolveDirection(direction);
    const nextLang = SUPPORTED_LANGUAGES[srcLang].bcp47;
    if (!this.recognition || !this.active || this.lang === nextLang) return;
    this.lang = nextLang;
    this.recognition.lang = nextLang;
    try {
      this.recognition.stop();
    } catch {
      // Recognition may already be restarting.
    }
  }

  stop(): void {
    this.active = false;
    this.lang = null;
    if (this.recognition) {
      this.recognition.onend = null;
      this.recognition.onresult = null;
      this.recognition.onerror = null;
      try {
        this.recognition.stop();
      } catch {
        // Already stopped.
      }
      this.recognition = null;
    }
  }
}
