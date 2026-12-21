import {
  type Direction,
  SUPPORTED_LANGUAGES,
  resolveDirection,
} from "../../shared/protocol.ts";

export interface AudioInputDevice {
  deviceId: string;
  label: string;
}

const SAMPLE_RATE = 16_000;
const VAD_RMS_THRESHOLD = 0.012;
const SILENCE_HANG_MS = 700;
const MIN_UTTERANCE_SAMPLES = SAMPLE_RATE * 0.45;
const MAX_UTTERANCE_SAMPLES = SAMPLE_RATE * 7;
const PRE_ROLL_FRAMES = 3; // 300 ms pre-roll
const INTERIM_INTERVAL_MS = 2_000;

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

function concatFrames(frames: Float32Array[]): Float32Array {
  const total = frames.reduce((sum, frame) => sum + frame.length, 0);
  const out = new Float32Array(total);
  let offset = 0;
  for (const frame of frames) {
    out.set(frame, offset);
    offset += frame.length;
  }
  return out;
}

interface VadCaptureOptions {
  deviceId?: string;
  onLevel: (level: number) => void;
  onInterim: (audio: Float32Array) => void;
  onUtterance: (audio: Float32Array) => void;
}

export class VadAudioCapture {
  private stream: MediaStream | null = null;
  private context: AudioContext | null = null;
  private worklet: AudioWorkletNode | null = null;
  private preRoll: Float32Array[] = [];
  private utterance: Float32Array[] = [];
  private utteranceSamples = 0;
  private speaking = false;
  private lastVoiceAt = 0;
  private lastInterimAt = 0;
  private startGen = 0;

  async start(options: VadCaptureOptions): Promise<void> {
    this.stop();
    const gen = this.startGen;
    const audioConstraints: MediaTrackConstraints = {
      channelCount: 1,
      echoCancellation: true,
      noiseSuppression: true,
      autoGainControl: true,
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
      context = new AudioContext();
      if (context.state === "suspended") {
        await context.resume();
      }
      await context.audioWorklet.addModule("/pcm-worklet.js");
      if (gen !== this.startGen) {
        void context.close();
        for (const track of stream.getTracks()) track.stop();
        return;
      }

      const source = context.createMediaStreamSource(stream);
      const worklet = new AudioWorkletNode(context, "pcm-downsample-processor");

      worklet.port.onmessage = (
        event: MessageEvent<{
          type: string;
          samples: Float32Array;
          rms: number;
        }>,
      ) => {
        if (event.data.type !== "pcm") return;
        const { samples, rms } = event.data;
        const normalizedLevel = Math.min(1, rms * 12);
        options.onLevel(normalizedLevel);

        const now = performance.now();
        const voiced = rms >= VAD_RMS_THRESHOLD;

        if (!this.speaking) {
          if (voiced) {
            this.speaking = true;
            this.lastVoiceAt = now;
            this.lastInterimAt = now;
            this.utterance = [...this.preRoll, samples];
            this.utteranceSamples = this.utterance.reduce(
              (sum, frame) => sum + frame.length,
              0,
            );
            this.preRoll = [];
          } else {
            this.preRoll.push(samples);
            if (this.preRoll.length > PRE_ROLL_FRAMES) this.preRoll.shift();
          }
          return;
        }

        this.utterance.push(samples);
        this.utteranceSamples += samples.length;
        if (voiced) this.lastVoiceAt = now;

        const silenceExpired = now - this.lastVoiceAt >= SILENCE_HANG_MS;
        const maxWindowReached = this.utteranceSamples >= MAX_UTTERANCE_SAMPLES;

        if (silenceExpired || maxWindowReached) {
          const audio = concatFrames(this.utterance);
          const longEnough = audio.length >= MIN_UTTERANCE_SAMPLES;
          this.utterance = [];
          this.utteranceSamples = 0;
          this.speaking = false;
          if (longEnough) options.onUtterance(audio);
          return;
        }

        if (now - this.lastInterimAt >= INTERIM_INTERVAL_MS) {
          this.lastInterimAt = now;
          options.onInterim(concatFrames(this.utterance));
        }
      };

      source.connect(worklet);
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
    this.preRoll = [];
    this.utterance = [];
    this.utteranceSamples = 0;
    this.speaking = false;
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
