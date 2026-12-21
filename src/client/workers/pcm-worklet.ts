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

class PcmDownsampleProcessor extends AudioWorkletProcessor {
  private buffer = new Float32Array(CHUNK_SAMPLES);
  private filtered = new Float32Array(0);
  private readonly ratio = sampleRate / TARGET_SAMPLE_RATE;
  private readonly alpha = (() => {
    const cutoffHz = TARGET_SAMPLE_RATE * 0.45;
    const rc = 1 / (2 * Math.PI * cutoffHz);
    const dt = 1 / sampleRate;
    return dt / (rc + dt);
  })();
  private offset = 0;
  private phase = 0;
  private sumSq = 0;
  private lpState = 0;
  private prevSample = 0;

  private pushSample(sample: number): void {
    this.buffer[this.offset++] = sample;
    this.sumSq += sample * sample;
    if (this.offset >= CHUNK_SAMPLES) {
      const frame = this.buffer;
      this.buffer = new Float32Array(CHUNK_SAMPLES);
      const rms = Math.sqrt(this.sumSq / CHUNK_SAMPLES);
      this.port.postMessage({ type: "pcm", samples: frame, rms }, [
        frame.buffer,
      ]);
      this.offset = 0;
      this.sumSq = 0;
    }
  }

  override process(inputs: Float32Array[][]): boolean {
    const channel = inputs[0]?.[0];
    if (!channel || channel.length === 0) return true;

    // Fast path when AudioContext already resampled natively to 16 kHz.
    if (sampleRate === TARGET_SAMPLE_RATE) {
      for (let i = 0; i < channel.length; i++) {
        this.pushSample(channel[i]);
      }
      return true;
    }

    // Fallback: 1-pole low-pass pre-filter + linear interpolation before decimation.
    const len = channel.length;
    if (this.filtered.length < len) {
      this.filtered = new Float32Array(len);
    }
    const filtered = this.filtered;
    for (let i = 0; i < len; i++) {
      this.lpState += this.alpha * (channel[i] - this.lpState);
      filtered[i] = this.lpState;
    }

    while (this.phase < len) {
      const idx = Math.floor(this.phase);
      const frac = this.phase - idx;
      const s0 = idx === 0 ? this.prevSample : filtered[idx - 1];
      const s1 = filtered[idx];
      this.pushSample(s0 + (s1 - s0) * frac);
      this.phase += this.ratio;
    }
    this.prevSample = filtered[len - 1];
    this.phase -= len;
    return true;
  }
}

registerProcessor("pcm-downsample-processor", PcmDownsampleProcessor);
