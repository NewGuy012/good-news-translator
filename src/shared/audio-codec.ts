import type { AudioCodec } from "./protocol.ts";

export function encodeWavMono(
  samples: Float32Array,
  sampleRate = 16_000,
): ArrayBuffer {
  const bytesPerSample = 2;
  const dataBytes = samples.length * bytesPerSample;
  const buffer = new ArrayBuffer(44 + dataBytes);
  const view = new DataView(buffer);

  const writeAscii = (offset: number, value: string) => {
    for (let i = 0; i < value.length; i++) {
      view.setUint8(offset + i, value.charCodeAt(i));
    }
  };

  writeAscii(0, "RIFF");
  view.setUint32(4, 36 + dataBytes, true);
  writeAscii(8, "WAVE");
  writeAscii(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * bytesPerSample, true);
  view.setUint16(32, bytesPerSample, true);
  view.setUint16(34, 16, true);
  writeAscii(36, "data");
  view.setUint32(40, dataBytes, true);

  let offset = 44;
  for (let i = 0; i < samples.length; i++) {
    const clamped = Math.max(-1, Math.min(1, samples[i]));
    view.setInt16(
      offset,
      clamped < 0 ? Math.round(clamped * 0x8000) : Math.round(clamped * 0x7fff),
      true,
    );
    offset += 2;
  }
  return buffer;
}

export function decodeWavMono(buffer: ArrayBuffer): Float32Array {
  const view = new DataView(buffer);
  let offset = 12;
  let dataOffset = 44;
  let dataBytes = Math.max(0, buffer.byteLength - 44);
  while (offset + 8 <= buffer.byteLength) {
    const id = String.fromCharCode(
      view.getUint8(offset),
      view.getUint8(offset + 1),
      view.getUint8(offset + 2),
      view.getUint8(offset + 3),
    );
    const size = view.getUint32(offset + 4, true);
    if (id === "data") {
      dataOffset = offset + 8;
      dataBytes = Math.min(size, buffer.byteLength - dataOffset);
      break;
    }
    offset += 8 + size + (size % 2);
  }
  const sampleCount = Math.floor(dataBytes / 2);
  const out = new Float32Array(sampleCount);
  for (let i = 0; i < sampleCount; i++) {
    out[i] = view.getInt16(dataOffset + i * 2, true) / 32768;
  }
  return out;
}

export function downsampleLinear(
  samples: Float32Array,
  fromRate: number,
  toRate: number,
): Float32Array {
  if (fromRate === toRate || samples.length === 0) return samples;
  const ratio = fromRate / toRate;
  const outLen = Math.max(1, Math.floor(samples.length / ratio));
  const out = new Float32Array(outLen);
  for (let i = 0; i < outLen; i++) {
    const srcIdx = i * ratio;
    const left = Math.floor(srcIdx);
    const right = Math.min(samples.length - 1, left + 1);
    const frac = srcIdx - left;
    out[i] = samples[left] * (1 - frac) + samples[right] * frac;
  }
  return out;
}

const AAC_SAMPLE_RATES = [
  96_000, 88_200, 64_000, 48_000, 44_100, 32_000, 24_000, 22_050, 16_000,
  12_000, 11_025, 8_000, 7_350,
] as const;

const AAC_FRAME_SAMPLES = 1_024;
const BROWSER_AAC_BITRATE = 32_000;
const BROWSER_AAC_CANDIDATE_RATES = [44_100, 48_000, 24_000] as const;
const IDENTITY_MATRIX = [
  0x00010000, 0, 0, 0, 0x00010000, 0, 0, 0, 0x40000000,
] as const;

function buildAacAudioSpecificConfig(
  sampleRate: number,
  channels = 1,
): Uint8Array {
  const freqIdx = AAC_SAMPLE_RATES.indexOf(
    sampleRate as (typeof AAC_SAMPLE_RATES)[number],
  );
  if (freqIdx < 0) {
    throw new Error(`Unsupported AAC sample rate: ${sampleRate}`);
  }
  // AAC-LC (object type 2): 5-bit type, 4-bit freq index, 4-bit channel count, 3-bit GA flags.
  return new Uint8Array([
    (2 << 3) | (freqIdx >> 1),
    ((freqIdx & 1) << 7) | (channels << 3),
  ]);
}

function concatBytes(parts: readonly Uint8Array[]): Uint8Array<ArrayBuffer> {
  let total = 0;
  for (const part of parts) total += part.byteLength;
  const out = new Uint8Array(new ArrayBuffer(total));
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.byteLength;
  }
  return out;
}

function mp4Box(type: string, ...payloads: Uint8Array[]): Uint8Array {
  let size = 8;
  for (const p of payloads) size += p.byteLength;
  const header = new Uint8Array(8);
  const view = new DataView(header.buffer);
  view.setUint32(0, size, false);
  for (let i = 0; i < 4; i++) header[4 + i] = type.charCodeAt(i);
  return concatBytes([header, ...payloads]);
}

function encodeDescriptor(tag: number, body: Uint8Array): Uint8Array {
  const lenBytes: number[] = [];
  let n = body.byteLength;
  do {
    lenBytes.unshift(n & 0x7f);
    n >>>= 7;
  } while (n > 0);
  for (let i = 0; i < lenBytes.length - 1; i++) lenBytes[i] |= 0x80;
  return concatBytes([new Uint8Array([tag, ...lenBytes]), body]);
}

export function muxAacToMp4(params: {
  frames: readonly Uint8Array[];
  sampleRate: number;
  asc?: Uint8Array;
  bitrate?: number;
}): Uint8Array<ArrayBuffer> {
  const { frames, sampleRate } = params;
  if (frames.length === 0) {
    throw new Error("Cannot mux empty AAC frame list.");
  }
  const asc = params.asc ?? buildAacAudioSpecificConfig(sampleRate, 1);
  const bitrate = params.bitrate ?? BROWSER_AAC_BITRATE;
  const duration = frames.length * AAC_FRAME_SAMPLES;

  const ftypBody = new Uint8Array(20);
  const ftypView = new DataView(ftypBody.buffer);
  const writeFourCc = (view: DataView, offset: number, code: string) => {
    for (let i = 0; i < 4; i++) view.setUint8(offset + i, code.charCodeAt(i));
  };
  writeFourCc(ftypView, 0, "M4A ");
  ftypView.setUint32(4, 0, false);
  writeFourCc(ftypView, 8, "M4A ");
  writeFourCc(ftypView, 12, "mp42");
  writeFourCc(ftypView, 16, "isom");
  const ftyp = mp4Box("ftyp", ftypBody);

  const mvhd = new Uint8Array(100);
  const mvhdView = new DataView(mvhd.buffer);
  mvhdView.setUint32(12, sampleRate, false);
  mvhdView.setUint32(16, duration, false);
  mvhdView.setUint32(20, 0x00010000, false);
  mvhdView.setUint16(24, 0x0100, false);
  for (let i = 0; i < IDENTITY_MATRIX.length; i++) {
    mvhdView.setUint32(36 + i * 4, IDENTITY_MATRIX[i], false);
  }
  mvhdView.setUint32(96, 2, false);

  const tkhd = new Uint8Array(84);
  const tkhdView = new DataView(tkhd.buffer);
  tkhdView.setUint32(0, 0x00000003, false); // track enabled | in_movie
  tkhdView.setUint32(12, 1, false);
  tkhdView.setUint32(20, duration, false);
  for (let i = 0; i < IDENTITY_MATRIX.length; i++) {
    tkhdView.setUint32(40 + i * 4, IDENTITY_MATRIX[i], false);
  }

  const mdhd = new Uint8Array(24);
  const mdhdView = new DataView(mdhd.buffer);
  mdhdView.setUint32(12, sampleRate, false);
  mdhdView.setUint32(16, duration, false);
  mdhdView.setUint16(20, 0x55c4, false); // und

  const hdlr = new Uint8Array(37);
  const hdlrView = new DataView(hdlr.buffer);
  writeFourCc(hdlrView, 8, "soun");
  const hdlrName = "SoundHandler\0";
  for (let i = 0; i < hdlrName.length; i++) {
    hdlr[24 + i] = hdlrName.charCodeAt(i);
  }

  const smhd = new Uint8Array(8);
  const urlBox = mp4Box("url ", new Uint8Array([0, 0, 0, 1]));
  const drefHead = new Uint8Array(8);
  new DataView(drefHead.buffer).setUint32(4, 1, false);
  const dinf = mp4Box("dinf", mp4Box("dref", drefHead, urlBox));

  const decSpecific = encodeDescriptor(0x05, asc);
  const decConfigHead = new Uint8Array(13);
  const decConfigView = new DataView(decConfigHead.buffer);
  decConfigView.setUint8(0, 0x40); // MPEG-4 Audio
  decConfigView.setUint8(1, 0x15); // audio stream
  decConfigView.setUint32(5, bitrate, false);
  decConfigView.setUint32(9, bitrate, false);
  const decConfig = encodeDescriptor(
    0x04,
    concatBytes([decConfigHead, decSpecific]),
  );
  const slConfig = encodeDescriptor(0x06, new Uint8Array([0x02]));
  const esDesc = encodeDescriptor(
    0x03,
    concatBytes([new Uint8Array([0, 1, 0]), decConfig, slConfig]),
  );
  const esds = mp4Box("esds", new Uint8Array(4), esDesc);

  const mp4aHead = new Uint8Array(28);
  const mp4aView = new DataView(mp4aHead.buffer);
  mp4aView.setUint16(6, 1, false); // data_reference_index
  mp4aView.setUint16(16, 1, false); // mono
  mp4aView.setUint16(18, 16, false); // sample size
  mp4aView.setUint32(24, (sampleRate << 16) >>> 0, false);
  const stsdHead = new Uint8Array(8);
  new DataView(stsdHead.buffer).setUint32(4, 1, false);
  const stsd = mp4Box("stsd", stsdHead, mp4Box("mp4a", mp4aHead, esds));

  const stts = new Uint8Array(16);
  const sttsView = new DataView(stts.buffer);
  sttsView.setUint32(4, 1, false);
  sttsView.setUint32(8, frames.length, false);
  sttsView.setUint32(12, AAC_FRAME_SAMPLES, false);

  const stsc = new Uint8Array(20);
  const stscView = new DataView(stsc.buffer);
  stscView.setUint32(4, 1, false);
  stscView.setUint32(8, 1, false);
  stscView.setUint32(12, frames.length, false);
  stscView.setUint32(16, 1, false);

  const stsz = new Uint8Array(12 + frames.length * 4);
  const stszView = new DataView(stsz.buffer);
  stszView.setUint32(8, frames.length, false);
  for (let i = 0; i < frames.length; i++) {
    stszView.setUint32(12 + i * 4, frames[i].byteLength, false);
  }

  const makeMoov = (chunkOffset: number) => {
    const stco = new Uint8Array(12);
    const stcoView = new DataView(stco.buffer);
    stcoView.setUint32(4, 1, false);
    stcoView.setUint32(8, chunkOffset, false);
    return mp4Box(
      "moov",
      mp4Box("mvhd", mvhd),
      mp4Box(
        "trak",
        mp4Box("tkhd", tkhd),
        mp4Box(
          "mdia",
          mp4Box("mdhd", mdhd),
          mp4Box("hdlr", hdlr),
          mp4Box(
            "minf",
            mp4Box("smhd", smhd),
            dinf,
            mp4Box(
              "stbl",
              stsd,
              mp4Box("stts", stts),
              mp4Box("stsc", stsc),
              mp4Box("stsz", stsz),
              mp4Box("stco", stco),
            ),
          ),
        ),
      ),
    );
  };

  const moov = makeMoov(ftyp.byteLength + makeMoov(0).byteLength + 8);
  const mdat = mp4Box("mdat", ...frames);
  return concatBytes([ftyp, moov, mdat]);
}

interface WebCodecsAudioEncoderConfig {
  codec: string;
  sampleRate: number;
  numberOfChannels: number;
  bitrate: number;
  aac: { format: "aac" };
}

interface WebCodecsEncodedChunk {
  readonly byteLength: number;
  copyTo(destination: Uint8Array): void;
}

interface WebCodecsChunkMetadata {
  decoderConfig?: { description?: BufferSource };
}

interface WebCodecsAudioEncoder {
  readonly state: string;
  configure(config: WebCodecsAudioEncoderConfig): void;
  encode(data: unknown): void;
  flush(): Promise<void>;
  close(): void;
}

interface WebCodecsGlobals {
  AudioEncoder?: {
    new (init: {
      output(
        chunk: WebCodecsEncodedChunk,
        metadata?: WebCodecsChunkMetadata,
      ): void;
      error(err: unknown): void;
    }): WebCodecsAudioEncoder;
    isConfigSupported(
      config: WebCodecsAudioEncoderConfig,
    ): Promise<{ supported?: boolean }>;
  };
  AudioData?: new (init: {
    format: "f32-planar";
    sampleRate: number;
    numberOfFrames: number;
    numberOfChannels: number;
    timestamp: number;
    data: Float32Array<ArrayBuffer>;
  }) => { close(): void };
}

function copyBufferSource(source: BufferSource): Uint8Array {
  if (ArrayBuffer.isView(source)) {
    return new Uint8Array(
      source.buffer.slice(
        source.byteOffset,
        source.byteOffset + source.byteLength,
      ),
    );
  }
  return new Uint8Array(source.slice(0));
}

async function encodeAacWebCodecs(
  samples: Float32Array,
  sampleRate: number,
): Promise<Uint8Array<ArrayBuffer> | null> {
  const { AudioEncoder: AudioEncoderCtor, AudioData: AudioDataCtor } =
    globalThis as unknown as WebCodecsGlobals;
  if (!AudioEncoderCtor || !AudioDataCtor || samples.length === 0) {
    return null;
  }
  // Prefer native sample rate (Supertonic 3 outputs 44.1 kHz; macOS WebCodecs rejects 24 kHz AAC).
  const candidateRates = Array.from(
    new Set([sampleRate, ...BROWSER_AAC_CANDIDATE_RATES]),
  );
  let targetRate: number | null = null;
  let config: WebCodecsAudioEncoderConfig | null = null;
  for (const rate of candidateRates) {
    if (!AAC_SAMPLE_RATES.includes(rate as (typeof AAC_SAMPLE_RATES)[number])) {
      continue;
    }
    const candidate: WebCodecsAudioEncoderConfig = {
      codec: "mp4a.40.2",
      sampleRate: rate,
      numberOfChannels: 1,
      bitrate: BROWSER_AAC_BITRATE,
      aac: { format: "aac" },
    };
    const support = await AudioEncoderCtor.isConfigSupported(candidate).catch(
      () => null,
    );
    if (support?.supported) {
      targetRate = rate;
      config = candidate;
      break;
    }
  }
  if (!config || targetRate === null) return null;

  const pcm = downsampleLinear(samples, sampleRate, targetRate);
  if (pcm.length === 0) return null;

  const frames: Uint8Array[] = [];
  let asc: Uint8Array | undefined;
  let encodeError: Error | null = null;
  const encoder = new AudioEncoderCtor({
    output(chunk, metadata) {
      if (metadata?.decoderConfig?.description && !asc) {
        asc = copyBufferSource(metadata.decoderConfig.description);
      }
      const bytes = new Uint8Array(chunk.byteLength);
      chunk.copyTo(bytes);
      frames.push(bytes);
    },
    error(err) {
      encodeError = err instanceof Error ? err : new Error(String(err));
    },
  });

  try {
    encoder.configure(config);
    const data = new AudioDataCtor({
      format: "f32-planar",
      sampleRate: targetRate,
      numberOfFrames: pcm.length,
      numberOfChannels: 1,
      timestamp: 0,
      data: pcm as Float32Array<ArrayBuffer>,
    });
    try {
      encoder.encode(data);
    } finally {
      data.close();
    }
    await encoder.flush();
    if (encodeError || frames.length === 0) return null;
    return muxAacToMp4({
      frames,
      sampleRate: targetRate,
      asc,
      bitrate: BROWSER_AAC_BITRATE,
    });
  } catch {
    return null;
  } finally {
    if (encoder.state !== "closed") encoder.close();
  }
}

export async function encodeAudioClipBrowser(
  samples: Float32Array,
  sampleRate: number,
  maxBytes: number,
): Promise<{ bytes: Uint8Array<ArrayBuffer>; codec: AudioCodec }> {
  const m4a = await encodeAacWebCodecs(samples, sampleRate);
  if (m4a && m4a.byteLength > 0 && m4a.byteLength <= maxBytes) {
    return { bytes: m4a, codec: "mp4" };
  }
  const wav16k = new Uint8Array(
    encodeWavMono(downsampleLinear(samples, sampleRate, 16_000), 16_000),
  );
  if (wav16k.byteLength <= maxBytes) {
    return { bytes: wav16k, codec: "wav" };
  }
  const wav12k = new Uint8Array(
    encodeWavMono(downsampleLinear(samples, sampleRate, 12_000), 12_000),
  );
  return { bytes: wav12k, codec: "wav" };
}
