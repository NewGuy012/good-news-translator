import type { VadChunkerOptions } from "../../shared/vad.ts";
import type { VadRequest } from "../workers/vad.worker.ts";
import { WorkerRpcClient } from "./ai-client.ts";

export interface AudioInputDevice {
  deviceId: string;
  label: string;
}

const SAMPLE_RATE = 16_000;
const FLUSH_TIMEOUT_MS = 180;
const MAX_VAD_RESTARTS = 2;
const LEVEL_MIN_DB = -55;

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

function rmsToMeterLevel(rms: number): number {
  if (!Number.isFinite(rms) || rms <= 0) return 0;
  const db = 20 * Math.log10(rms);
  return Math.max(0, Math.min(1, (db - LEVEL_MIN_DB) / -LEVEL_MIN_DB));
}

function levelQuietUtterance(audio: Float32Array): Float32Array {
  if (audio.length === 0) return audio;
  let sumSq = 0;
  let peak = 0;
  for (let i = 0; i < audio.length; i++) {
    const s = audio[i];
    sumSq += s * s;
    const abs = s < 0 ? -s : s;
    if (abs > peak) peak = abs;
  }
  const rms = Math.sqrt(sumSq / audio.length);
  if (rms < 0.002 || rms >= 0.04 || peak <= 0) return audio;
  const gain = Math.min(3, 0.09 / rms, 0.92 / peak);
  if (gain <= 1.05) return audio;
  const out = new Float32Array(audio.length);
  for (let i = 0; i < audio.length; i++) {
    out[i] = audio[i] * gain;
  }
  return out;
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

  onChunk(
    listener: (ev: {
      eventType: "interim" | "utterance";
      audio: Float32Array;
      flushed?: boolean;
    }) => void,
  ): () => void {
    return this.rpc.onChunk(listener);
  }

  onCrash(listener: () => void): () => void {
    return this.rpc.onCrash(listener);
  }

  preload(): Promise<boolean> {
    if (this.ready && !this.failed) return Promise.resolve(true);
    if (this.loadPromise) return this.loadPromise;
    this.failed = false;
    const gen = ++this.loadGen;
    const next = this.rpc
      .call<{ ready: boolean }>({ type: "load" }, "high", [], undefined, {
        timeoutMs: 60_000,
      })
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

  attachPcm(port: MessagePort, options?: VadChunkerOptions): void {
    this.rpc.ensureStarted();
    this.rpc.notify(
      { type: "attach-pcm", port, options } satisfies VadRequest,
      [port],
    );
  }

  detachPcm(): void {
    this.rpc.notify({ type: "detach-pcm" } satisfies VadRequest);
  }

  configure(options?: VadChunkerOptions): void {
    this.rpc.notify({ type: "configure", options } satisfies VadRequest);
  }

  flush(): Promise<boolean> {
    return this.rpc
      .call<{ flushed: boolean }>({ type: "flush" }, "high", [], undefined, {
        timeoutMs: FLUSH_TIMEOUT_MS,
      })
      .then(() => true)
      .catch(() => false);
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

export type CaptureIssue = "mic-disconnected" | "mic-fallback" | "vad-degraded";

interface VadCaptureOptions {
  deviceId?: string;
  rawAudio?: boolean;
  enableInterim?: boolean;
  chunkerOptions?: VadChunkerOptions;
  onLevel: (level: number, clipped?: boolean) => void;
  onInterim: (audio: Float32Array) => void;
  onUtterance: (audio: Float32Array, flushed?: boolean) => void;
  onIssue?: (issue: CaptureIssue) => void;
}

export class VadAudioCapture {
  private stream: MediaStream | null = null;
  private context: AudioContext | null = null;
  private worklet: AudioWorkletNode | null = null;
  private silentSink: GainNode | null = null;
  private unsubChunk: (() => void) | null = null;
  private unsubCrash: (() => void) | null = null;
  private onUtterance:
    ((audio: Float32Array, flushed?: boolean) => void) | null = null;
  private startGen = 0;
  private flushingGen: number | null = null;
  private flushTimer: ReturnType<typeof setTimeout> | null = null;
  private currentOptions: VadChunkerOptions = {};

  updateChunkerOptions(options?: VadChunkerOptions): void {
    this.currentOptions = { ...this.currentOptions, ...options };
    vadClient.configure(this.currentOptions);
  }

  async start(options: VadCaptureOptions): Promise<void> {
    this.stop();
    const gen = this.startGen;
    const rawAudio = options.rawAudio ?? false;
    this.currentOptions = {
      enableInterim: options.enableInterim,
      ...options.chunkerOptions,
    };

    // Disable EC/NS so browsers don't muffle Korean consonants; Raw Audio disables AGC for mixers.
    const baseConstraints: MediaTrackConstraints = {
      channelCount: 1,
      echoCancellation: false,
      noiseSuppression: false,
      autoGainControl: !rawAudio,
    };
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: options.deviceId
          ? { ...baseConstraints, deviceId: { exact: options.deviceId } }
          : baseConstraints,
      });
    } catch (err) {
      const name = (err as { name?: string } | null)?.name;
      if (
        options.deviceId &&
        (name === "OverconstrainedError" || name === "NotFoundError")
      ) {
        stream = await navigator.mediaDevices.getUserMedia({
          audio: baseConstraints,
        });
        options.onIssue?.("mic-fallback");
      } else {
        throw err;
      }
    }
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
      // Explicit mono downmix ensures stereo USB soundboards wired to Input 2 are preserved.
      const highpass = context.createBiquadFilter();
      highpass.type = "highpass";
      highpass.frequency.value = 85;
      highpass.Q.value = Math.SQRT1_2;
      highpass.channelCount = 1;
      highpass.channelCountMode = "explicit";
      highpass.channelInterpretation = "speakers";

      const worklet = new AudioWorkletNode(
        context,
        "pcm-downsample-processor",
        {
          numberOfInputs: 1,
          numberOfOutputs: 1,
          outputChannelCount: [1],
        },
      );
      // Keep muted sink connected to destination so WebKit always pulls the AudioWorklet graph.
      const silentSink = context.createGain();
      silentSink.gain.value = 0;

      const handleChunk = (ev: {
        eventType: "interim" | "utterance";
        audio: Float32Array;
        flushed?: boolean;
      }) => {
        const allowFlushed =
          this.flushingGen === gen && ev.eventType === "utterance";
        if (gen !== this.startGen && !allowFlushed) return;
        const audio =
          rawAudio && ev.eventType === "utterance"
            ? levelQuietUtterance(ev.audio)
            : ev.audio;
        if (ev.eventType === "interim") options.onInterim(audio);
        else
          options.onUtterance(audio, ev.flushed || allowFlushed || undefined);
      };

      const attachWorkletChannel = () => {
        const channel = new MessageChannel();
        worklet.port.postMessage({ type: "attach-vad", port: channel.port1 }, [
          channel.port1,
        ]);
        vadClient.attachPcm(channel.port2, this.currentOptions);
        void vadClient.preload();
      };

      let restarts = 0;
      this.unsubChunk = vadClient.onChunk(handleChunk);
      this.unsubCrash = vadClient.onCrash(() => {
        if (gen !== this.startGen) return;
        if (restarts < MAX_VAD_RESTARTS) {
          restarts += 1;
          attachWorkletChannel();
        } else {
          options.onIssue?.("vad-degraded");
        }
      });

      worklet.port.onmessage = (
        event: MessageEvent<{ type: string; rms?: number; peak?: number }>,
      ) => {
        if (gen !== this.startGen) return;
        if (event.data?.type === "level" || event.data?.type === "pcm") {
          const rms = event.data.rms ?? 0;
          const peak = event.data.peak ?? rms;
          options.onLevel(rmsToMeterLevel(rms), peak >= 0.98);
        }
      };

      for (const track of stream.getTracks()) {
        track.onended = () => {
          if (gen === this.startGen) options.onIssue?.("mic-disconnected");
        };
      }
      context.onstatechange = () => {
        if (gen !== this.startGen || !context) return;
        if (
          context.state === "suspended" ||
          (context.state as string) === "interrupted"
        ) {
          void context.resume().catch(() => {
            if (gen === this.startGen) options.onIssue?.("mic-disconnected");
          });
        }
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
      worklet.connect(silentSink);
      silentSink.connect(context.destination);

      // Start Silero VAD only after getUserMedia succeeds so denied mic prompts don't download WASM.
      attachWorkletChannel();

      this.stream = stream;
      this.context = context;
      this.worklet = worklet;
      this.silentSink = silentSink;
      this.onUtterance = options.onUtterance;
    } catch (error) {
      this.unsubChunk?.();
      this.unsubChunk = null;
      this.unsubCrash?.();
      this.unsubCrash = null;
      this.onUtterance = null;
      if (context) void context.close();
      for (const track of stream.getTracks()) track.stop();
      throw error;
    }
  }

  private teardownGraph(): void {
    this.unsubChunk?.();
    this.unsubChunk = null;
    this.unsubCrash?.();
    this.unsubCrash = null;
    if (this.worklet) {
      this.worklet.port.onmessage = null;
      this.worklet.disconnect();
      this.worklet = null;
    }
    if (this.silentSink) {
      this.silentSink.disconnect();
      this.silentSink = null;
    }
    if (this.context) {
      this.context.onstatechange = null;
      void this.context.close();
      this.context = null;
    }
  }

  stop(options?: { flush?: boolean; onFlushed?: () => void }): void {
    const activeGen = this.startGen;
    this.startGen += 1;
    this.flushingGen = null;
    if (this.flushTimer !== null) {
      clearTimeout(this.flushTimer);
      this.flushTimer = null;
    }
    if (this.stream) {
      for (const track of this.stream.getTracks()) {
        track.onended = null;
        track.stop();
      }
      this.stream = null;
    }

    const onUtterance = this.onUtterance;
    this.onUtterance = null;

    if (options?.flush && onUtterance && this.worklet) {
      const worklet = this.worklet;
      this.flushingGen = activeGen;
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        if (this.flushingGen === activeGen) this.flushingGen = null;
        if (this.flushTimer !== null) {
          clearTimeout(this.flushTimer);
          this.flushTimer = null;
        }
        vadClient.detachPcm();
        this.teardownGraph();
        options.onFlushed?.();
      };
      worklet.port.onmessage = (ev: MessageEvent<{ type: string }>) => {
        if (ev.data?.type === "flushed") {
          void vadClient.flush().finally(finish);
        }
      };
      this.flushTimer = setTimeout(() => {
        void vadClient.flush().finally(finish);
      }, FLUSH_TIMEOUT_MS);
      worklet.port.postMessage({ type: "flush" });
      return;
    }

    vadClient.detachPcm();
    this.teardownGraph();
    options?.onFlushed?.();
  }
}
