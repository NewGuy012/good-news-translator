import type { AudioCodec } from "./protocol.ts";

export const MAX_LOCAL_WAV_BYTES = 16 * 1024 * 1024;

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

const SILENCE_THRESHOLD = 0.005;
const ACTIVE_RMS_THRESHOLD = 0.01;
const TARGET_RMS = 0.16;
const MIN_NORM_GAIN = 0.25;
const MAX_NORM_GAIN = 3.0;
const LIMITER_KNEE = 0.9;
const LIMITER_HEADROOM = 0.08;
const TRIM_PAD_SECONDS = 0.025;
const EDGE_FADE_SECONDS = 0.005;

interface WavChunks {
  audioFormat: number | null;
  channels: number | null;
  sampleRate: number | null;
  bitsPerSample: number | null;
  dataOffset: number | null;
  dataBytes: number;
}

function readWavChunks(buffer: ArrayBuffer): WavChunks {
  const view = new DataView(buffer);
  let offset = 12;
  let audioFormat: number | null = null;
  let channels: number | null = null;
  let sampleRate: number | null = null;
  let bitsPerSample: number | null = null;
  let dataOffset: number | null = null;
  let dataBytes = 0;

  while (offset + 8 <= buffer.byteLength) {
    const id = String.fromCharCode(
      view.getUint8(offset),
      view.getUint8(offset + 1),
      view.getUint8(offset + 2),
      view.getUint8(offset + 3),
    );
    const size = view.getUint32(offset + 4, true);
    if (id === "fmt " && size >= 16 && offset + 8 + size <= buffer.byteLength) {
      audioFormat = view.getUint16(offset + 8, true);
      channels = view.getUint16(offset + 10, true);
      sampleRate = view.getUint32(offset + 12, true);
      bitsPerSample = view.getUint16(offset + 22, true);
    } else if (id === "data") {
      dataOffset = offset + 8;
      dataBytes = Math.min(size, buffer.byteLength - dataOffset);
    }
    offset += 8 + size + (size % 2);
  }
  return {
    audioFormat,
    channels,
    sampleRate,
    bitsPerSample,
    dataOffset,
    dataBytes,
  };
}

function decodePcm16(
  buffer: ArrayBuffer,
  dataOffset: number,
  dataBytes: number,
): Float32Array {
  const view = new DataView(buffer);
  const sampleCount = Math.floor(dataBytes / 2);
  const out = new Float32Array(sampleCount);
  for (let i = 0; i < sampleCount; i++) {
    out[i] = view.getInt16(dataOffset + i * 2, true) / 32768;
  }
  return out;
}

export function decodeWavMono(buffer: ArrayBuffer): Float32Array {
  const chunks = readWavChunks(buffer);
  const dataOffset = chunks.dataOffset ?? 44;
  const dataBytes =
    chunks.dataOffset !== null
      ? chunks.dataBytes
      : Math.max(0, buffer.byteLength - 44);
  return decodePcm16(buffer, dataOffset, dataBytes);
}

export function decodeWavMonoWithRate(
  buffer: ArrayBuffer,
): { samples: Float32Array; sampleRate: number } | null {
  if (buffer.byteLength < 44) return null;
  const view = new DataView(buffer);
  const riff = String.fromCharCode(
    view.getUint8(0),
    view.getUint8(1),
    view.getUint8(2),
    view.getUint8(3),
  );
  const wave = String.fromCharCode(
    view.getUint8(8),
    view.getUint8(9),
    view.getUint8(10),
    view.getUint8(11),
  );
  if (riff !== "RIFF" || wave !== "WAVE") return null;
  const chunks = readWavChunks(buffer);
  if (
    chunks.audioFormat !== 1 ||
    chunks.channels !== 1 ||
    chunks.bitsPerSample !== 16 ||
    chunks.sampleRate === null ||
    chunks.sampleRate < 1_000 ||
    chunks.sampleRate > 192_000 ||
    chunks.dataOffset === null ||
    chunks.dataBytes < 2
  ) {
    return null;
  }
  return {
    samples: decodePcm16(buffer, chunks.dataOffset, chunks.dataBytes),
    sampleRate: chunks.sampleRate,
  };
}

export function applyEdgeFade(
  samples: Float32Array,
  sampleRate: number,
  fadeSeconds = EDGE_FADE_SECONDS,
): Float32Array {
  const fadeLen = Math.min(
    Math.round(sampleRate * fadeSeconds),
    Math.floor(samples.length / 2),
  );
  if (fadeLen > 0) {
    for (let i = 0; i < fadeLen; i++) {
      const g = i / fadeLen;
      samples[i] *= g;
      samples[samples.length - 1 - i] *= g;
    }
  }
  return samples;
}

export function conditionSpeechAudio(
  samples: Float32Array,
  sampleRate: number,
): Float32Array {
  if (samples.length === 0 || !Number.isFinite(sampleRate) || sampleRate <= 0) {
    return samples;
  }
  let firstActive = -1;
  let lastActive = -1;
  let hasNonFinite = false;
  for (let i = 0; i < samples.length; i++) {
    const v = samples[i];
    if (!Number.isFinite(v)) {
      hasNonFinite = true;
    } else if (Math.abs(v) >= SILENCE_THRESHOLD) {
      if (firstActive === -1) firstActive = i;
      lastActive = i;
    }
  }
  if (firstActive === -1) {
    return hasNonFinite ? new Float32Array(samples.length) : samples;
  }

  const pad = Math.round(sampleRate * TRIM_PAD_SECONDS);
  const start = Math.max(0, firstActive - pad);
  const end = Math.min(samples.length, lastActive + 1 + pad);
  const len = end - start;

  let activeSumSq = 0;
  let activeCount = 0;
  let fullSumSq = 0;
  for (let i = start; i < end; i++) {
    const v = Number.isFinite(samples[i]) ? samples[i] : 0;
    const sq = v * v;
    fullSumSq += sq;
    if (Math.abs(v) >= ACTIVE_RMS_THRESHOLD) {
      activeSumSq += sq;
      activeCount += 1;
    }
  }
  const rms = Math.sqrt(
    activeCount > 0 ? activeSumSq / activeCount : fullSumSq / len,
  );
  const gain =
    rms > 1e-6
      ? Math.min(MAX_NORM_GAIN, Math.max(MIN_NORM_GAIN, TARGET_RMS / rms))
      : 1;

  const out = new Float32Array(len);
  for (let i = 0; i < len; i++) {
    const raw = samples[start + i];
    let v = (Number.isFinite(raw) ? raw : 0) * gain;
    const abs = Math.abs(v);
    if (abs > LIMITER_KNEE) {
      v =
        Math.sign(v) *
        (LIMITER_KNEE +
          LIMITER_HEADROOM *
            Math.tanh((abs - LIMITER_KNEE) / LIMITER_HEADROOM));
    }
    out[i] = v;
  }

  return applyEdgeFade(out, sampleRate);
}

export function resampleAudio(
  samples: Float32Array,
  fromRate: number,
  toRate: number,
): Float32Array {
  if (fromRate === toRate || samples.length === 0) return samples;
  const ratio = fromRate / toRate;
  const outLen = Math.max(1, Math.floor(samples.length / ratio));
  const out = new Float32Array(outLen);
  if (toRate > fromRate) {
    for (let i = 0; i < outLen; i++) {
      const srcIdx = i * ratio;
      const left = Math.floor(srcIdx);
      const right = Math.min(samples.length - 1, left + 1);
      const frac = srcIdx - left;
      out[i] = samples[left] * (1 - frac) + samples[right] * frac;
    }
    return out;
  }
  // Normalized Hann-windowed low-pass kernel prevents aliasing during WAV fallback decimation.
  const halfWidth = Math.ceil(ratio);
  for (let i = 0; i < outLen; i++) {
    const center = (i + 0.5) * ratio - 0.5;
    const jStart = Math.max(0, Math.floor(center - halfWidth));
    const jEnd = Math.min(samples.length - 1, Math.ceil(center + halfWidth));
    let sum = 0;
    let weightSum = 0;
    for (let j = jStart; j <= jEnd; j++) {
      const d = j - center;
      if (Math.abs(d) > ratio) continue;
      const weight = 0.5 * (1 + Math.cos((Math.PI * d) / ratio));
      sum += samples[j] * weight;
      weightSum += weight;
    }
    out[i] =
      weightSum > 0
        ? sum / weightSum
        : samples[
            Math.min(samples.length - 1, Math.max(0, Math.round(center)))
          ];
  }
  return out;
}

const AAC_SAMPLE_RATES = [
  96_000, 88_200, 64_000, 48_000, 44_100, 32_000, 24_000, 22_050, 16_000,
  12_000, 11_025, 8_000, 7_350,
] as const;

const AAC_FRAME_SAMPLES = 1_024;
const BROWSER_AAC_BITRATES = [64_000, 32_000, 24_000] as const;
const BROWSER_AAC_CANDIDATE_RATES = [44_100, 48_000, 24_000] as const;
const aacConfigCache = new WeakMap<
  object,
  Map<string, WebCodecsAudioEncoderConfig | null>
>();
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

export function concatBytes(
  parts: readonly Uint8Array[],
): Uint8Array<ArrayBuffer> {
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
  const bitrate = params.bitrate ?? BROWSER_AAC_BITRATES[0];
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
  mp4aView.setUint32(24, (Math.min(sampleRate, 65_535) << 16) >>> 0, false);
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
  bitrate: number,
): Promise<Uint8Array<ArrayBuffer> | null> {
  const { AudioEncoder: AudioEncoderCtor, AudioData: AudioDataCtor } =
    globalThis as unknown as WebCodecsGlobals;
  if (!AudioEncoderCtor || !AudioDataCtor || samples.length === 0) {
    return null;
  }
  const cacheKey = `${sampleRate}:${bitrate}`;
  let ctorCache = aacConfigCache.get(AudioEncoderCtor);
  if (!ctorCache) {
    ctorCache = new Map();
    aacConfigCache.set(AudioEncoderCtor, ctorCache);
  }
  let config: WebCodecsAudioEncoderConfig | null;
  if (ctorCache.has(cacheKey)) {
    config = ctorCache.get(cacheKey) ?? null;
  } else {
    config = null;
    // Prefer native sample rate (Supertonic 3 outputs 44.1 kHz; macOS WebCodecs rejects 24 kHz AAC).
    const candidateRates = Array.from(
      new Set([sampleRate, ...BROWSER_AAC_CANDIDATE_RATES]),
    );
    for (const rate of candidateRates) {
      if (
        !AAC_SAMPLE_RATES.includes(rate as (typeof AAC_SAMPLE_RATES)[number])
      ) {
        continue;
      }
      const candidate: WebCodecsAudioEncoderConfig = {
        codec: "mp4a.40.2",
        sampleRate: rate,
        numberOfChannels: 1,
        bitrate,
        aac: { format: "aac" },
      };
      const support = await AudioEncoderCtor.isConfigSupported(candidate).catch(
        () => null,
      );
      if (support?.supported) {
        config = candidate;
        break;
      }
    }
    ctorCache.set(cacheKey, config);
  }
  const targetRate = config?.sampleRate ?? null;
  if (!config || targetRate === null) return null;

  const pcm = resampleAudio(samples, sampleRate, targetRate);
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
      bitrate,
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
  for (const bitrate of BROWSER_AAC_BITRATES) {
    const m4a = await encodeAacWebCodecs(samples, sampleRate, bitrate);
    if (!m4a) continue;
    if (m4a.byteLength > 0 && m4a.byteLength <= maxBytes) {
      return { bytes: m4a, codec: "mp4" };
    }
  }
  const wav16k = new Uint8Array(
    encodeWavMono(resampleAudio(samples, sampleRate, 16_000), 16_000),
  );
  if (wav16k.byteLength <= maxBytes) {
    return { bytes: wav16k, codec: "wav" };
  }
  const wav12k = new Uint8Array(
    encodeWavMono(resampleAudio(samples, sampleRate, 12_000), 12_000),
  );
  return { bytes: wav12k, codec: "wav" };
}
