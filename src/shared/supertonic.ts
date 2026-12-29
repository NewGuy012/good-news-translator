import { conditionSpeechAudio } from "./audio-codec.ts";
import {
  DEFAULT_SUPERTONIC_VOICE,
  SUPERTONIC_VOICES,
  type Lang,
  type SupertonicVoiceId,
} from "./protocol.ts";

export const SUPERTONIC_HF_BASE =
  "https://huggingface.co/Supertone/supertonic-3/resolve/main";
export const DEFAULT_TTS_STEPS = 5;
export const DEFAULT_GPU_TTS_STEPS = 8;
export const DEFAULT_TTS_SPEED = 1.05;
const CHUNK_SILENCE_SECONDS = 0.25;
const TAIL_MARGIN_SECONDS = 0.06;

export const SUPERTONIC_CORE_FILES = [
  "onnx/duration_predictor.onnx",
  "onnx/text_encoder.onnx",
  "onnx/vector_estimator.onnx",
  "onnx/vocoder.onnx",
  "onnx/tts.json",
  "onnx/unicode_indexer.json",
] as const;

export const SUPERTONIC_REQUIRED_FILES = [
  ...SUPERTONIC_CORE_FILES,
  ...SUPERTONIC_VOICES.map((voice) => `voice_styles/${voice}.json` as const),
] as const;

const EMOJI_PATTERN =
  /[\u{1F600}-\u{1F64F}\u{1F300}-\u{1F5FF}\u{1F680}-\u{1F6FF}\u{1F700}-\u{1F77F}\u{1F780}-\u{1F7FF}\u{1F800}-\u{1F8FF}\u{1F900}-\u{1F9FF}\u{1FA00}-\u{1FA6F}\u{1FA70}-\u{1FAFF}\u{2600}-\u{26FF}\u{2700}-\u{27BF}\u{1F1E6}-\u{1F1FF}]+/gu;

const TEXT_REPLACEMENTS: ReadonlyArray<[string, string]> = [
  ["–", "-"],
  ["‑", "-"],
  ["—", "-"],
  ["_", " "],
  ["\u201C", '"'],
  ["\u201D", '"'],
  ["\u2018", "'"],
  ["\u2019", "'"],
  ["´", "'"],
  ["`", "'"],
  ["[", " "],
  ["]", " "],
  ["|", " "],
  ["/", " "],
  ["#", " "],
  ["→", " "],
  ["←", " "],
];

const EN_TEXT_REPLACEMENTS: ReadonlyArray<[string, string]> = [
  ["@", " at "],
  ["e.g.,", "for example, "],
  ["i.e.,", "that is, "],
];

const SENTENCE_SPLIT_PATTERN =
  /(?<!Mr\.|Mrs\.|Ms\.|Dr\.|Prof\.|Sr\.|Jr\.|Ph\.D\.|etc\.|e\.g\.|i\.e\.|vs\.|Inc\.|Ltd\.|Co\.|Corp\.|St\.|Ave\.|Blvd\.)(?<!\b[A-Z]\.)(?:(?<=[.!?]["'”’)\]]?)|(?<=[。！？…]))\s+/;
const CLAUSE_SPLIT_PATTERN = /(?<=[,;:])\s+/;
const MAX_CHUNK_DURATION_SECONDS = 30;
const CHUNK_EDGE_FADE_SECONDS = 0.005;

function applyEdgeFade(
  samples: Float32Array,
  sampleRate: number,
): Float32Array {
  const fadeLen = Math.min(
    Math.round(sampleRate * CHUNK_EDGE_FADE_SECONDS),
    Math.floor(samples.length / 2),
  );
  if (fadeLen <= 0) return samples;
  for (let i = 0; i < fadeLen; i++) {
    const g = i / fadeLen;
    samples[i] *= g;
    samples[samples.length - 1 - i] *= g;
  }
  return samples;
}

export function preprocessSupertonicText(text: string, lang: Lang): string {
  // NFKD is required so Hangul syllables decompose into the Jamo code points indexed by unicode_indexer.json.
  let out = text.normalize("NFKD").replace(EMOJI_PATTERN, "");
  for (const [from, to] of TEXT_REPLACEMENTS) {
    out = out.replaceAll(from, to);
  }
  if (lang === "en") {
    for (const [from, to] of EN_TEXT_REPLACEMENTS) {
      out = out.replaceAll(from, to);
    }
  }
  out = out
    .replace(/[♥☆♡©\\]/g, "")
    .replace(/ ,/g, ",")
    .replace(/ \./g, ".")
    .replace(/ !/g, "!")
    .replace(/ \?/g, "?")
    .replace(/ ;/g, ";")
    .replace(/ :/g, ":")
    .replace(/ '/g, "'")
    .replace(/"{2,}/g, '"')
    .replace(/'{2,}/g, "'")
    .replace(/\s+/g, " ")
    .trim();
  if (!out) return "";
  if (!/[.!?;:,'"'){}\u2026。」』】〉》›»]$/.test(out)) {
    out += ".";
  }
  return `<${lang}>${out}</${lang}>`;
}

export function chunkSupertonicText(text: string, lang: Lang): string[] {
  const maxLen = lang === "ko" ? 120 : 300;
  const paragraphs = text
    .trim()
    .split(/\n\s*\n+/)
    .map((p) => p.trim())
    .filter(Boolean);
  const chunks: string[] = [];

  const pushLongSegment = (segment: string): void => {
    const clauses = segment
      .split(CLAUSE_SPLIT_PATTERN)
      .map((c) => c.trim())
      .filter(Boolean);
    const pieces =
      clauses.length > 1 ? clauses : segment.split(/\s+/).filter(Boolean);
    let current = "";
    for (const piece of pieces) {
      if (piece.length > maxLen) {
        if (current) {
          chunks.push(current);
          current = "";
        }
        if (clauses.length > 1) {
          const words = piece.split(/\s+/).filter(Boolean);
          let sub = "";
          for (const word of words) {
            if (word.length > maxLen) {
              if (sub) {
                chunks.push(sub);
                sub = "";
              }
              for (let i = 0; i < word.length; i += maxLen) {
                chunks.push(word.slice(i, i + maxLen));
              }
            } else if (!sub) {
              sub = word;
            } else if (sub.length + word.length + 1 <= maxLen) {
              sub = `${sub} ${word}`;
            } else {
              chunks.push(sub);
              sub = word;
            }
          }
          if (sub) chunks.push(sub);
        } else {
          for (let i = 0; i < piece.length; i += maxLen) {
            chunks.push(piece.slice(i, i + maxLen));
          }
        }
      } else if (!current) {
        current = piece;
      } else if (current.length + piece.length + 1 <= maxLen) {
        current = `${current} ${piece}`;
      } else {
        chunks.push(current);
        current = piece;
      }
    }
    if (current) chunks.push(current);
  };

  for (const paragraph of paragraphs) {
    const sentences = paragraph
      .split(SENTENCE_SPLIT_PATTERN)
      .map((s) => s.trim())
      .filter(Boolean);
    let current = "";
    for (const sentence of sentences) {
      if (sentence.length > maxLen) {
        if (current) {
          chunks.push(current);
          current = "";
        }
        pushLongSegment(sentence);
      } else if (!current) {
        current = sentence;
      } else if (current.length + sentence.length + 1 <= maxLen) {
        current = `${current} ${sentence}`;
      } else {
        chunks.push(current);
        current = sentence;
      }
    }
    if (current) chunks.push(current);
  }
  return chunks;
}

export interface SupertonicConfig {
  ae: { sample_rate: number; base_chunk_size: number };
  ttl: { chunk_compress_factor: number; latent_dim: number };
}

export interface SupertonicVoiceStyleJson {
  style_ttl: { dims: number[]; data: unknown[] };
  style_dp: { dims: number[]; data: unknown[] };
}

export interface SupertonicSpeechRequest {
  input: string;
  voice: SupertonicVoiceId;
  lang: Lang;
  speed: number;
}

export interface SupertonicEngine {
  sampleRate: number;
  synthesize: (req: SupertonicSpeechRequest) => Promise<Float32Array>;
  warmup: () => Promise<void>;
  dispose: () => Promise<void>;
}

export interface OrtTensorLike {
  readonly data: ArrayLike<unknown>;
  dispose?: () => void;
}

interface OrtSessionLike<T extends OrtTensorLike> {
  run(feeds: Record<string, T>): Promise<Record<string, T>>;
  release?: () => Promise<void>;
}

interface OrtTensorCtor<T extends OrtTensorLike> {
  new (type: "float32", data: Float32Array, dims: readonly number[]): T;
  new (type: "int64", data: BigInt64Array, dims: readonly number[]): T;
}

function disposeOrtTensor(tensor: OrtTensorLike | undefined): void {
  if (tensor && typeof tensor.dispose === "function") {
    tensor.dispose();
  }
}

export function createSupertonicEngine<T extends OrtTensorLike>(deps: {
  Tensor: OrtTensorCtor<T>;
  sessions: {
    dp: OrtSessionLike<T>;
    textEnc: OrtSessionLike<T>;
    vectorEst: OrtSessionLike<T>;
    vocoder: OrtSessionLike<T>;
  };
  config: SupertonicConfig;
  indexer: readonly number[];
  loadVoiceStyle: (
    voice: SupertonicVoiceId,
  ) => Promise<SupertonicVoiceStyleJson>;
  steps: number;
}): SupertonicEngine {
  const { Tensor, sessions, config, indexer, loadVoiceStyle, steps } = deps;
  const sampleRate = config.ae.sample_rate;
  const baseChunkSize = config.ae.base_chunk_size;
  const chunkCompressFactor = config.ttl.chunk_compress_factor;
  const latentDim = config.ttl.latent_dim * chunkCompressFactor;
  const latentStride = baseChunkSize * chunkCompressFactor;

  const totalStepTensor = new Tensor(
    "float32",
    Float32Array.from([steps]),
    [1],
  );
  const stepTensors = Array.from(
    { length: steps },
    (_, step) => new Tensor("float32", Float32Array.from([step]), [1]),
  );

  const styleCache = new Map<SupertonicVoiceId, { ttl: T; dp: T }>();
  async function getStyle(voice: SupertonicVoiceId) {
    const cached = styleCache.get(voice);
    if (cached) return cached;
    const raw = await loadVoiceStyle(voice);
    const ttlFlat = Float32Array.from(
      raw.style_ttl.data.flat(Infinity) as number[],
    );
    const dpFlat = Float32Array.from(
      raw.style_dp.data.flat(Infinity) as number[],
    );
    const loaded = {
      ttl: new Tensor("float32", ttlFlat, raw.style_ttl.dims),
      dp: new Tensor("float32", dpFlat, raw.style_dp.dims),
    };
    styleCache.set(voice, loaded);
    return loaded;
  }

  async function inferChunk(
    chunkText: string,
    lang: Lang,
    voice: SupertonicVoiceId,
    speed: number,
  ): Promise<Float32Array> {
    const processed = preprocessSupertonicText(chunkText, lang);
    if (!processed) return new Float32Array(0);
    // Reject punctuation-only/unmapped text before wrapping <lang> tags so Supertonic never synthesizes noise.
    const openTag = `<${lang}>`;
    const closeTag = `</${lang}>`;
    const inner = processed.slice(
      openTag.length,
      processed.length - closeTag.length,
    );
    let hasIndexedContent = false;
    for (const ch of inner) {
      if (!/[\p{L}\p{N}]/u.test(ch)) continue;
      const cp = ch.codePointAt(0);
      if (cp !== undefined && cp < indexer.length && indexer[cp] >= 0) {
        hasIndexedContent = true;
        break;
      }
    }
    if (!hasIndexedContent) return new Float32Array(0);

    const ids: number[] = [];
    for (const ch of processed) {
      const cp = ch.codePointAt(0);
      if (cp === undefined || cp >= indexer.length) continue;
      const mapped = indexer[cp];
      if (typeof mapped === "number" && mapped >= 0) ids.push(mapped);
    }
    if (ids.length === 0) return new Float32Array(0);

    const style = await getStyle(voice);
    const textLen = ids.length;
    const textIdsTensor = new Tensor(
      "int64",
      BigInt64Array.from(ids, (v) => BigInt(v)),
      [1, textLen],
    );
    const textMaskData = new Float32Array(textLen);
    textMaskData.fill(1);
    const textMaskTensor = new Tensor("float32", textMaskData, [1, 1, textLen]);

    let durationTensor: T | undefined;
    let textEmbTensor: T | undefined;
    let latentMaskTensor: T | undefined;
    let latentTensor: T | undefined;
    try {
      // Duration predictor and text encoder share identical inputs with no data dependency.
      const [dpRes, textEncRes] = await Promise.all([
        sessions.dp.run({
          text_ids: textIdsTensor,
          style_dp: style.dp,
          text_mask: textMaskTensor,
        }),
        sessions.textEnc.run({
          text_ids: textIdsTensor,
          style_ttl: style.ttl,
          text_mask: textMaskTensor,
        }),
      ]);
      durationTensor = dpRes.duration;
      textEmbTensor = textEncRes.text_emb;
      const rawDur = Number(durationTensor.data[0] ?? 0.5);
      disposeOrtTensor(durationTensor);
      durationTensor = undefined;
      const clampedSpeed = Number.isFinite(speed)
        ? Math.min(2, Math.max(0.5, speed))
        : DEFAULT_TTS_SPEED;
      const dur = Math.min(
        MAX_CHUNK_DURATION_SECONDS,
        Math.max(0.15, rawDur / clampedSpeed),
      );

      const wavLen = Math.floor(dur * sampleRate);
      const latentLen = Math.max(
        1,
        Math.floor((wavLen + latentStride - 1) / latentStride),
      );
      const maskData = new Float32Array(latentLen);
      maskData.fill(1);
      latentMaskTensor = new Tensor("float32", maskData, [1, 1, latentLen]);

      const noise = new Float32Array(latentDim * latentLen);
      for (let i = 0; i < noise.length; i++) {
        const u1 = Math.max(1e-10, Math.random());
        const u2 = Math.random();
        noise[i] = Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
      }
      let currentLatent: T = new Tensor("float32", noise, [
        1,
        latentDim,
        latentLen,
      ]);
      latentTensor = currentLatent;

      for (let step = 0; step < steps; step++) {
        const estRes = await sessions.vectorEst.run({
          noisy_latent: currentLatent,
          text_emb: textEmbTensor,
          style_ttl: style.ttl,
          text_mask: textMaskTensor,
          latent_mask: latentMaskTensor,
          total_step: totalStepTensor,
          current_step: stepTensors[step],
        });
        const nextLatent = estRes.denoised_latent;
        disposeOrtTensor(currentLatent);
        currentLatent = nextLatent;
        latentTensor = currentLatent;
      }

      const vocRes = await sessions.vocoder.run({ latent: currentLatent });
      const wavTensor = vocRes.wav_tts;
      try {
        const wavData = wavTensor.data as Float32Array;
        const keepLen = Math.min(
          wavData.length,
          Math.max(1, wavLen + Math.floor(TAIL_MARGIN_SECONDS * sampleRate)),
        );
        return wavData.slice(0, keepLen);
      } finally {
        disposeOrtTensor(wavTensor);
      }
    } finally {
      disposeOrtTensor(durationTensor);
      disposeOrtTensor(textIdsTensor);
      disposeOrtTensor(textMaskTensor);
      disposeOrtTensor(textEmbTensor);
      disposeOrtTensor(latentMaskTensor);
      disposeOrtTensor(latentTensor);
    }
  }

  const synthesize = async (
    req: SupertonicSpeechRequest,
  ): Promise<Float32Array> => {
    const chunks = chunkSupertonicText(req.input, req.lang);
    if (chunks.length === 0) return new Float32Array(0);
    const parts: Float32Array[] = [];
    let totalSamples = 0;
    const silenceLen = Math.floor(CHUNK_SILENCE_SECONDS * sampleRate);
    for (let i = 0; i < chunks.length; i++) {
      const wav = await inferChunk(chunks[i], req.lang, req.voice, req.speed);
      if (wav.length === 0) continue;
      if (parts.length > 0) {
        parts.push(new Float32Array(silenceLen));
        totalSamples += silenceLen;
      }
      parts.push(applyEdgeFade(wav, sampleRate));
      totalSamples += wav.length;
    }
    if (parts.length === 0) return new Float32Array(0);
    if (parts.length === 1) return conditionSpeechAudio(parts[0], sampleRate);
    const merged = new Float32Array(totalSamples);
    let offset = 0;
    for (const part of parts) {
      merged.set(part, offset);
      offset += part.length;
    }
    return conditionSpeechAudio(merged, sampleRate);
  };

  let disposed = false;
  const dispose = async (): Promise<void> => {
    if (disposed) return;
    disposed = true;
    disposeOrtTensor(totalStepTensor);
    for (const tensor of stepTensors) disposeOrtTensor(tensor);
    for (const style of styleCache.values()) {
      disposeOrtTensor(style.ttl);
      disposeOrtTensor(style.dp);
    }
    styleCache.clear();
    await Promise.allSettled([
      sessions.dp.release?.(),
      sessions.textEnc.release?.(),
      sessions.vectorEst.release?.(),
      sessions.vocoder.release?.(),
    ]);
  };

  return {
    sampleRate,
    synthesize,
    warmup: async () => {
      await synthesize({
        input: "Hi.",
        voice: DEFAULT_SUPERTONIC_VOICE,
        lang: "en",
        speed: DEFAULT_TTS_SPEED,
      });
    },
    dispose,
  };
}
