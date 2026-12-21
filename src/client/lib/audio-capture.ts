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
const FRAME_SAMPLES = 512;
const FRAME_MS = (FRAME_SAMPLES / SAMPLE_RATE) * 1_000; // 32 ms
const VAD_RMS_THRESHOLD = 0.012;
const SPEECH_START_PROB = 0.5;
const SPEECH_CONT_PROB = 0.35;
const PRE_ROLL_FRAMES = 12; // ~384 ms
const MIN_UTTERANCE_SAMPLES = SAMPLE_RATE * 0.45;
const MIN_VOICED_FRAMES = 6; // ~192 ms actual speech
const MIN_VOICED_RATIO = 0.2;
const SILENCE_HANG_FRAMES = Math.round(900 / FRAME_MS); // ~896 ms rhetorical pause tolerance
const SOFT_MAX_FRAMES = Math.round(6_500 / FRAME_MS); // ~6.5 s
const SOFT_PAUSE_FRAMES = Math.round(250 / FRAME_MS); // ~256 ms breath dip
const HARD_MAX_FRAMES = Math.round(14_000 / FRAME_MS); // ~14 s safety cap
const SEARCH_TAIL_FRAMES = Math.round(1_500 / FRAME_MS); // search final ~1.5 s for quietest dip
const OVERLAP_FRAMES = Math.round(350 / FRAME_MS); // ~352 ms audio overlap on hard split
const INTERIM_INTERVAL_FRAMES = Math.round(2_000 / FRAME_MS); // ~2 s
const MAX_PENDING_VAD_FRAMES = 8;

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

function concatFrames(frames: readonly Float32Array[]): Float32Array {
  let total = 0;
  for (const frame of frames) total += frame.length;
  const out = new Float32Array(total);
  let offset = 0;
  for (const frame of frames) {
    out.set(frame, offset);
    offset += frame.length;
  }
  return out;
}

export type ChunkEvent =
  | { type: "interim"; audio: Float32Array }
  | { type: "utterance"; audio: Float32Array };

interface BufferedFrame {
  samples: Float32Array;
  rms: number;
  voiced: boolean;
}

export class VadChunker {
  private preRoll: BufferedFrame[] = [];
  private utterance: BufferedFrame[] = [];
  private speaking = false;
  private silenceFrames = 0;
  private framesSinceInterim = 0;
  private enableInterim: boolean;

  constructor(options?: { enableInterim?: boolean }) {
    this.enableInterim = options?.enableInterim ?? true;
  }

  setInterimEnabled(enabled: boolean): void {
    this.enableInterim = enabled;
  }

  reset(): void {
    this.preRoll = [];
    this.utterance = [];
    this.speaking = false;
    this.silenceFrames = 0;
    this.framesSinceInterim = 0;
  }

  private passesSpeechGate(frames: readonly BufferedFrame[]): boolean {
    let totalSamples = 0;
    let firstVoiced = -1;
    let lastVoiced = -1;
    let voicedCount = 0;
    for (let i = 0; i < frames.length; i++) {
      totalSamples += frames[i].samples.length;
      if (frames[i].voiced) {
        if (firstVoiced === -1) firstVoiced = i;
        lastVoiced = i;
        voicedCount += 1;
      }
    }
    if (totalSamples < MIN_UTTERANCE_SAMPLES || voicedCount < MIN_VOICED_FRAMES) {
      return false;
    }
    const activeSpan = lastVoiced - firstVoiced + 1;
    return voicedCount / activeSpan >= MIN_VOICED_RATIO;
  }

  private emitIfValid(
    frames: readonly BufferedFrame[],
    events: ChunkEvent[],
  ): void {
    if (!this.passesSpeechGate(frames)) return;
    events.push({
      type: "utterance",
      audio: concatFrames(frames.map((frame) => frame.samples)),
    });
  }

  push(
    samples: Float32Array,
    rms: number,
    speechProb: number | null,
  ): ChunkEvent[] {
    const events: ChunkEvent[] = [];
    const voiced =
      speechProb !== null
        ? speechProb >= (this.speaking ? SPEECH_CONT_PROB : SPEECH_START_PROB)
        : rms >= VAD_RMS_THRESHOLD;
    const entry: BufferedFrame = { samples, rms, voiced };

    if (!this.speaking) {
      if (voiced) {
        this.speaking = true;
        this.silenceFrames = 0;
        this.framesSinceInterim = 0;
        this.utterance = [...this.preRoll, entry];
        this.preRoll = [];
      } else {
        this.preRoll.push(entry);
        if (this.preRoll.length > PRE_ROLL_FRAMES) this.preRoll.shift();
      }
      return events;
    }

    this.utterance.push(entry);
    this.framesSinceInterim += 1;
    if (voiced) {
      this.silenceFrames = 0;
    } else {
      this.silenceFrames += 1;
    }

    const hangExpired = this.silenceFrames >= SILENCE_HANG_FRAMES;
    const softSplit =
      this.utterance.length >= SOFT_MAX_FRAMES &&
      this.silenceFrames >= SOFT_PAUSE_FRAMES;

    if (hangExpired || softSplit) {
      const toEmit = this.utterance;
      this.utterance = [];
      this.speaking = false;
      this.silenceFrames = 0;
      this.framesSinceInterim = 0;
      this.emitIfValid(toEmit, events);
      return events;
    }

    if (this.utterance.length >= HARD_MAX_FRAMES) {
      const searchStart = Math.max(0, this.utterance.length - SEARCH_TAIL_FRAMES);
      let splitIdx = this.utterance.length - 1;
      let lowestRms = Number.POSITIVE_INFINITY;
      for (let i = searchStart; i < this.utterance.length; i++) {
        if (this.utterance[i].rms < lowestRms) {
          lowestRms = this.utterance[i].rms;
          splitIdx = i;
        }
      }
      const head = this.utterance.slice(0, splitIdx + 1);
      const overlapStart = Math.max(0, splitIdx + 1 - OVERLAP_FRAMES);
      this.utterance = this.utterance.slice(overlapStart);
      this.silenceFrames = 0;
      this.framesSinceInterim = 0;
      this.emitIfValid(head, events);
      return events;
    }

    if (
      this.enableInterim &&
      this.framesSinceInterim >= INTERIM_INTERVAL_FRAMES
    ) {
      this.framesSinceInterim = 0;
      events.push({
        type: "interim",
        audio: concatFrames(this.utterance.map((frame) => frame.samples)),
      });
    }
    return events;
  }
}

class VadWorkerClient {
  private worker: Worker | null = null;
  private nextId = 1;
  private ready = false;
  private failed = false;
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
        for (const entry of this.pending.values()) {
          entry.reject(new Error(event.message || "VAD worker crashed."));
        }
        this.pending.clear();
        worker.terminate();
        if (this.worker === worker) this.worker = null;
      });
      this.worker = worker;
      return worker;
    } catch {
      this.failed = true;
      return null;
    }
  }

  async preload(): Promise<boolean> {
    const worker = this.getWorker();
    if (!worker) return false;
    if (this.ready) return true;
    const id = this.nextId++;
    try {
      await new Promise<void>((resolve, reject) => {
        this.pending.set(id, {
          resolve: () => resolve(),
          reject,
        });
        worker.postMessage({ id, type: "load" } satisfies VadRequest);
      });
      this.ready = true;
      return true;
    } catch {
      this.failed = true;
      return false;
    }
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
  onUtterance: (audio: Float32Array) => void;
}

export class VadAudioCapture {
  private stream: MediaStream | null = null;
  private context: AudioContext | null = null;
  private worklet: AudioWorkletNode | null = null;
  private chunker = new VadChunker();
  private pendingScores = 0;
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
    vadClient.reset();
    // Kick off Silero VAD loading in parallel; RMS fallback covers frames until ready.
    void vadClient.preload();

    const audioConstraints: MediaTrackConstraints = {
      channelCount: 1,
      echoCancellation: !rawAudio,
      noiseSuppression: !rawAudio,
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
          this.vadChain = this.vadChain.then(() => {
            if (gen !== this.startGen) return;
            emitEvents(this.chunker.push(samples, rms, null));
          });
          return;
        }

        this.pendingScores += 1;
        this.vadChain = this.vadChain
          .then(async () => {
            const prob =
              gen === this.startGen ? await vadClient.score(samples) : null;
            if (gen !== this.startGen) return;
            emitEvents(this.chunker.push(samples, rms, prob));
          })
          .finally(() => {
            this.pendingScores = Math.max(0, this.pendingScores - 1);
          });
      };

      source.connect(highpass);
      highpass.connect(worklet);
      this.stream = stream;
      this.context = context;
      this.worklet = worklet;
    } catch (error) {
      if (context) void context.close();
      for (const track of stream.getTracks()) track.stop();
      throw error;
    }
  }

  stop(): void {
    this.startGen += 1;
    this.pendingScores = 0;
    this.chunker.reset();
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

export class WebSpeechCapture {
  private recognition: SpeechRecognitionLike | null = null;
  private active = false;
  private lang: string | null = null;

  start(options: {
    direction: Direction;
    onInterim: (text: string) => void;
    onFinal: (text: string) => void;
    onError: (message: string) => void;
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
    };

    recognition.onend = () => {
      if (!this.active) return;
      try {
        recognition.start();
      } catch {
        // Browser may briefly refuse immediate restart.
      }
    };

    recognition.start();
    this.recognition = recognition;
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
