import {
  type ChunkEvent,
  VadChunker,
  type VadChunkerOptions,
} from "../../shared/vad.ts";
import type { VadRequest } from "../workers/vad.worker.ts";
import { WorkerRpcClient } from "./ai-client.ts";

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

type VadCallRequest = Extract<VadRequest, { id: number }>;

class VadWorkerClient {
  private readonly rpc: WorkerRpcClient<VadCallRequest>;
  private ready = false;
  private failed = false;
  private loadPromise: Promise<boolean> | null = null;
  private loadGen = 0;

  constructor() {
    this.rpc = new WorkerRpcClient<VadCallRequest>(
      () => new Worker(__VAD_WORKER_URL__, { type: "module" }),
      "VAD",
      () => {
        this.ready = false;
        this.failed = true;
      },
    );
  }

  onProgress(listener: (percent: number, status: string) => void): () => void {
    return this.rpc.onProgress((msg) =>
      listener(Math.round(msg.progress), msg.status),
    );
  }

  preload(): Promise<boolean> {
    if (this.ready && !this.failed) return Promise.resolve(true);
    if (this.loadPromise) return this.loadPromise;
    this.failed = false;
    const gen = ++this.loadGen;
    const next = this.rpc
      .call<{ ready: boolean }>({ type: "load" })
      .then(() => {
        if (gen !== this.loadGen) return false;
        this.ready = true;
        return true;
      })
      .catch(() => {
        if (gen !== this.loadGen) return false;
        this.failed = true;
        return false;
      })
      .finally(() => {
        if (this.loadPromise === next) this.loadPromise = null;
      });
    this.loadPromise = next;
    return next;
  }

  get isReady(): boolean {
    return this.ready && !this.failed;
  }

  reset(): void {
    this.rpc.notify({ type: "reset" } satisfies VadRequest);
  }

  terminate(): void {
    this.loadGen += 1;
    this.ready = false;
    this.failed = false;
    this.loadPromise = null;
    this.rpc.terminateNow("VAD worker terminated.");
  }

  score(samples: Float32Array): Promise<number | null> {
    if (!this.isReady) return Promise.resolve(null);
    const copy = samples.slice();
    return this.rpc
      .call<{ probability?: unknown }>(
        { type: "score", samples: copy },
        "high",
        [copy.buffer],
      )
      .then((value) =>
        typeof value?.probability === "number" ? value.probability : null,
      )
      .catch(() => null);
  }
}

const vadClient = new VadWorkerClient();

export function preloadVad(
  onProgress?: (percent: number, status: string) => void,
): Promise<boolean> {
  const unsub = onProgress ? vadClient.onProgress(onProgress) : () => {};
  return vadClient.preload().finally(unsub);
}

export function terminateVad(): void {
  vadClient.terminate();
}

interface VadCaptureOptions {
  deviceId?: string;
  rawAudio?: boolean;
  enableInterim?: boolean;
  chunkerOptions?: VadChunkerOptions;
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

  updateChunkerOptions(options?: VadChunkerOptions): void {
    this.chunker.updateOptions(options);
  }

  async start(options: VadCaptureOptions): Promise<void> {
    this.stop();
    const gen = this.startGen;
    const rawAudio = options.rawAudio ?? false;
    this.chunker = new VadChunker({
      enableInterim: options.enableInterim,
      ...options.chunkerOptions,
    });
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
      if (gen !== this.startGen) {
        void context.close();
        for (const track of stream.getTracks()) track.stop();
        return;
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
          const shouldReset = vadClient.isReady && !this.vadDesynced;
          if (shouldReset) this.vadDesynced = true;
          this.vadChain = this.vadChain
            .then(() => {
              if (gen !== this.startGen) return;
              if (shouldReset) vadClient.reset();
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
            if (gen === this.startGen) {
              this.pendingScores = Math.max(0, this.pendingScores - 1);
            }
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
      this.onUtterance = options.onUtterance;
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
