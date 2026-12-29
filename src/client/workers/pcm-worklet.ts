declare class AudioWorkletProcessor {
  readonly port: MessagePort;
  process(
    inputs: Float32Array[][],
    outputs: Float32Array[][],
    parameters: Record<string, Float32Array>,
  ): boolean;
}
declare function registerProcessor(
  name: string,
  processorCtor: new () => AudioWorkletProcessor,
): void;
declare const sampleRate: number;

const TARGET_SAMPLE_RATE = 16_000;
const CHUNK_SAMPLES = 512; // 32 ms at 16 kHz (native Silero VAD frame size)
const LEVEL_EMIT_EVERY_FRAMES = 2; // ~15.6 Hz meter updates

type WorkletControlMessage =
  { type: "attach-vad"; port: MessagePort } | { type: "flush" };

class PcmDownsampleProcessor extends AudioWorkletProcessor {
  private buffer = new Float32Array(CHUNK_SAMPLES);
  private readonly ratio = sampleRate / TARGET_SAMPLE_RATE;
  private offset = 0;
  private phase = 0;
  private sumSq = 0;
  private peak = 0;
  private prevSample = 0;
  private framesSinceLevel = 0;
  private vadPort: MessagePort | null = null;

  constructor() {
    super();
    this.port.onmessage = (event: MessageEvent<WorkletControlMessage>) => {
      const data = event.data;
      if (!data) return;
      if (data.type === "attach-vad") {
        this.vadPort?.close();
        this.vadPort = data.port;
      } else if (data.type === "flush") {
        if (this.offset > 0) {
          this.buffer.fill(0, this.offset);
          this.emitFrame();
        }
        this.port.postMessage({ type: "flushed" });
      }
    };
  }

  private emitFrame(): void {
    const frame = this.buffer;
    this.buffer = new Float32Array(CHUNK_SAMPLES);
    const rms = Math.sqrt(this.sumSq / CHUNK_SAMPLES);
    const peak = this.peak;
    this.offset = 0;
    this.sumSq = 0;
    this.peak = 0;

    if (this.vadPort) {
      this.vadPort.postMessage({ type: "pcm", samples: frame, rms }, [
        frame.buffer,
      ]);
      this.framesSinceLevel += 1;
      if (this.framesSinceLevel >= LEVEL_EMIT_EVERY_FRAMES) {
        this.framesSinceLevel = 0;
        this.port.postMessage({ type: "level", rms, peak });
      }
      return;
    }
    this.port.postMessage({ type: "pcm", samples: frame, rms, peak }, [
      frame.buffer,
    ]);
  }

  private pushSample(sample: number): void {
    this.buffer[this.offset++] = sample;
    this.sumSq += sample * sample;
    const abs = sample < 0 ? -sample : sample;
    if (abs > this.peak) this.peak = abs;
    if (this.offset >= CHUNK_SAMPLES) {
      this.emitFrame();
    }
  }

  override process(inputs: Float32Array[][]): boolean {
    const channels = inputs[0];
    const ch0 = channels?.[0];
    if (!ch0 || ch0.length === 0) return true;
    const len = ch0.length;
    const chCount = channels.length;
    // Downmix all channels so stereo USB interfaces wired to Input 2 are captured.
    const readSample = (i: number): number => {
      if (chCount === 1) return ch0[i];
      let sum = 0;
      for (let c = 0; c < chCount; c++) {
        sum += channels[c]?.[i] ?? 0;
      }
      return sum / chCount;
    };

    if (sampleRate === TARGET_SAMPLE_RATE) {
      for (let i = 0; i < len; i++) {
        this.pushSample(readSample(i));
      }
      return true;
    }

    // AudioCapture applies the 2nd-order Butterworth 7.2 kHz LPF ahead of the worklet.
    while (this.phase < len) {
      const idx = Math.floor(this.phase);
      const frac = this.phase - idx;
      const s0 = idx === 0 ? this.prevSample : readSample(idx - 1);
      const s1 = readSample(idx);
      this.pushSample(s0 + (s1 - s0) * frac);
      this.phase += this.ratio;
    }
    this.prevSample = readSample(len - 1);
    this.phase -= len;
    return true;
  }
}

registerProcessor("pcm-downsample-processor", PcmDownsampleProcessor);
