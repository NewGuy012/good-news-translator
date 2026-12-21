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
const CHUNK_SAMPLES = 1_600; // 100 ms at 16 kHz

class PcmDownsampleProcessor extends AudioWorkletProcessor {
  private buffer = new Float32Array(CHUNK_SAMPLES);
  private offset = 0;
  private phase = 0;

  override process(inputs: Float32Array[][]): boolean {
    const channel = inputs[0]?.[0];
    if (!channel || channel.length === 0) return true;

    const ratio = sampleRate / TARGET_SAMPLE_RATE;
    let sumSq = 0;
    for (let i = 0; i < channel.length; i++) {
      sumSq += channel[i] * channel[i];
    }
    const rms = Math.sqrt(sumSq / channel.length);

    while (this.phase < channel.length) {
      const idx = Math.floor(this.phase);
      this.buffer[this.offset++] = channel[idx];
      if (this.offset >= CHUNK_SAMPLES) {
        const frame = this.buffer.slice();
        this.port.postMessage({ type: "pcm", samples: frame, rms }, [
          frame.buffer,
        ]);
        this.offset = 0;
      }
      this.phase += ratio;
    }
    this.phase -= channel.length;
    return true;
  }
}

registerProcessor("pcm-downsample-processor", PcmDownsampleProcessor);
