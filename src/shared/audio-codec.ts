import {
  type Lang,
  MAX_AUDIO_FRAME_BYTES,
  MAX_ID_LENGTH,
  isLang,
} from "./protocol.ts";

export type BroadcastAudioCodec = "adpcm" | "mp3" | "mp4";

export interface AudioFrameHeader {
  segmentId: string;
  lang: Lang;
  codec: BroadcastAudioCodec;
  sampleRate?: number;
  sampleCount?: number;
}

const FRAME_MAGIC = [0x47, 0x4e, 0x54, 0x41] as const; // "GNTA"
const FRAME_PREFIX_BYTES = 6;
const MAX_HEADER_BYTES = 512;
const MIN_SAMPLE_RATE = 8_000;
const MAX_SAMPLE_RATE = 48_000;
const VALID_CODECS = new Set<string>(["adpcm", "mp3", "mp4"]);

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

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

export function downsampleHalf(samples: Float32Array): Float32Array {
  const outLen = Math.floor(samples.length / 2);
  const out = new Float32Array(outLen);
  for (let i = 0; i < outLen; i++) {
    const idx = i * 2;
    const prev = idx > 0 ? samples[idx - 1] : samples[idx];
    const next = idx + 1 < samples.length ? samples[idx + 1] : samples[idx];
    out[i] = 0.25 * prev + 0.5 * samples[idx] + 0.25 * next;
  }
  return out;
}

// Standard IMA-ADPCM step and index adjustment tables (4:1 vs 16-bit PCM).
const IMA_INDEX_TABLE = [
  -1, -1, -1, -1, 2, 4, 6, 8, -1, -1, -1, -1, 2, 4, 6, 8,
];

const IMA_STEP_TABLE = [
  7, 8, 9, 10, 11, 12, 13, 14, 16, 17, 19, 21, 23, 25, 28, 31, 34, 37, 41, 45,
  50, 55, 60, 66, 73, 80, 88, 97, 107, 118, 130, 143, 157, 173, 190, 209, 230,
  253, 279, 307, 337, 371, 408, 449, 494, 544, 598, 658, 724, 796, 876, 963,
  1060, 1166, 1282, 1411, 1552, 1707, 1878, 2066, 2272, 2499, 2749, 3024, 3327,
  3660, 4026, 4428, 4871, 5358, 5894, 6484, 7132, 7845, 8630, 9493, 10442,
  11487, 12635, 13899, 15289, 16818, 18500, 20350, 22385, 24623, 27086, 29794,
  32767,
];

export function encodeImaAdpcm(samples: Float32Array): Uint8Array {
  const out = new Uint8Array(Math.ceil(samples.length / 2));
  let predictor = 0;
  let stepIndex = 0;

  for (let i = 0; i < samples.length; i++) {
    const clamped = Math.max(-1, Math.min(1, samples[i]));
    const pcm =
      clamped < 0 ? Math.round(clamped * 32768) : Math.round(clamped * 32767);
    const step = IMA_STEP_TABLE[stepIndex];
    let diff = pcm - predictor;
    let nibble = 0;
    if (diff < 0) {
      nibble = 8;
      diff = -diff;
    }
    let vpdiff = step >> 3;
    if (diff >= step) {
      nibble |= 4;
      diff -= step;
      vpdiff += step;
    }
    const half = step >> 1;
    if (diff >= half) {
      nibble |= 2;
      diff -= half;
      vpdiff += half;
    }
    const quarter = step >> 2;
    if (diff >= quarter) {
      nibble |= 1;
      vpdiff += quarter;
    }

    predictor =
      nibble & 8
        ? Math.max(-32768, predictor - vpdiff)
        : Math.min(32767, predictor + vpdiff);
    stepIndex = Math.max(
      0,
      Math.min(IMA_STEP_TABLE.length - 1, stepIndex + IMA_INDEX_TABLE[nibble]),
    );

    const byteIdx = i >> 1;
    if ((i & 1) === 0) {
      out[byteIdx] = nibble;
    } else {
      out[byteIdx] |= nibble << 4;
    }
  }
  return out;
}

export function decodeImaAdpcm(
  bytes: Uint8Array,
  sampleCount: number,
): Float32Array {
  const out = new Float32Array(sampleCount);
  let predictor = 0;
  let stepIndex = 0;

  for (let i = 0; i < sampleCount; i++) {
    const byte = bytes[i >> 1] ?? 0;
    const nibble = (i & 1) === 0 ? byte & 0x0f : (byte >> 4) & 0x0f;
    const step = IMA_STEP_TABLE[stepIndex];
    let vpdiff = step >> 3;
    if (nibble & 4) vpdiff += step;
    if (nibble & 2) vpdiff += step >> 1;
    if (nibble & 1) vpdiff += step >> 2;

    predictor =
      nibble & 8
        ? Math.max(-32768, predictor - vpdiff)
        : Math.min(32767, predictor + vpdiff);
    stepIndex = Math.max(
      0,
      Math.min(IMA_STEP_TABLE.length - 1, stepIndex + IMA_INDEX_TABLE[nibble]),
    );
    out[i] = predictor / 32768;
  }
  return out;
}

export function packAudioFrame(
  header: AudioFrameHeader,
  payload: Uint8Array,
): ArrayBuffer | null {
  const headerBytes = textEncoder.encode(JSON.stringify(header));
  if (
    headerBytes.byteLength === 0 ||
    headerBytes.byteLength > MAX_HEADER_BYTES ||
    payload.byteLength === 0
  ) {
    return null;
  }
  const total =
    FRAME_PREFIX_BYTES + headerBytes.byteLength + payload.byteLength;
  if (total > MAX_AUDIO_FRAME_BYTES) return null;

  const buffer = new ArrayBuffer(total);
  const view = new DataView(buffer);
  const out = new Uint8Array(buffer);
  out.set(FRAME_MAGIC, 0);
  view.setUint16(4, headerBytes.byteLength, false);
  out.set(headerBytes, FRAME_PREFIX_BYTES);
  out.set(payload, FRAME_PREFIX_BYTES + headerBytes.byteLength);
  return buffer;
}

export function parseAudioFrame(
  buffer: ArrayBuffer,
): { header: AudioFrameHeader; payload: Uint8Array } | null {
  if (
    buffer.byteLength <= FRAME_PREFIX_BYTES ||
    buffer.byteLength > MAX_AUDIO_FRAME_BYTES
  ) {
    return null;
  }
  const bytes = new Uint8Array(buffer);
  for (let i = 0; i < FRAME_MAGIC.length; i++) {
    if (bytes[i] !== FRAME_MAGIC[i]) return null;
  }
  const view = new DataView(buffer);
  const headerLen = view.getUint16(4, false);
  if (
    headerLen === 0 ||
    headerLen > MAX_HEADER_BYTES ||
    FRAME_PREFIX_BYTES + headerLen >= buffer.byteLength
  ) {
    return null;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(
      textDecoder.decode(
        bytes.subarray(FRAME_PREFIX_BYTES, FRAME_PREFIX_BYTES + headerLen),
      ),
    );
  } catch {
    return null;
  }
  if (typeof parsed !== "object" || parsed === null) return null;
  const raw = parsed as Record<string, unknown>;
  const segmentId =
    typeof raw.segmentId === "string" ? raw.segmentId.trim() : "";
  if (
    !segmentId ||
    segmentId.length > MAX_ID_LENGTH ||
    !isLang(raw.lang) ||
    typeof raw.codec !== "string" ||
    !VALID_CODECS.has(raw.codec)
  ) {
    return null;
  }

  const payload = bytes.subarray(FRAME_PREFIX_BYTES + headerLen);
  if (payload.byteLength === 0) return null;

  const codec = raw.codec as BroadcastAudioCodec;
  const header: AudioFrameHeader = { segmentId, lang: raw.lang, codec };
  if (codec === "adpcm") {
    const sampleRate = raw.sampleRate;
    const sampleCount = raw.sampleCount;
    if (
      typeof sampleRate !== "number" ||
      !Number.isInteger(sampleRate) ||
      sampleRate < MIN_SAMPLE_RATE ||
      sampleRate > MAX_SAMPLE_RATE ||
      typeof sampleCount !== "number" ||
      !Number.isInteger(sampleCount) ||
      sampleCount <= 0 ||
      Math.ceil(sampleCount / 2) !== payload.byteLength
    ) {
      return null;
    }
    header.sampleRate = sampleRate;
    header.sampleCount = sampleCount;
  }
  return { header, payload };
}

export function isValidAudioFrame(buffer: ArrayBuffer): boolean {
  return parseAudioFrame(buffer) !== null;
}
