const AUDIO_SAMPLE_RATE = 16_000;
const VAD_FRAME_SAMPLES = 512;
const VAD_FRAME_MS = (VAD_FRAME_SAMPLES / AUDIO_SAMPLE_RATE) * 1_000; // 32 ms
const VAD_RMS_THRESHOLD = 0.012;
const INITIAL_NOISE_FLOOR_RMS = 0.002;
const ONSET_CONFIRM_FRAMES = 2; // 64 ms consecutive voiced frames ignore mic thumps
const SPEECH_START_PROB = 0.5;
const SPEECH_CONT_PROB = 0.35;
const PRE_ROLL_FRAMES = 12; // ~384 ms
const TRAILING_SILENCE_FRAMES = 5; // ~160 ms natural tail after last voiced frame
const MIN_UTTERANCE_SAMPLES = AUDIO_SAMPLE_RATE * 0.45;
const MIN_VOICED_FRAMES = 6; // ~192 ms actual speech
const MIN_VOICED_RATIO = 0.2;
const SILENCE_HANG_FRAMES = Math.round(700 / VAD_FRAME_MS); // ~704 ms
const SOFT_MAX_FRAMES = Math.round(8_000 / VAD_FRAME_MS); // ~8.0 s Korean clause completion
const SOFT_PAUSE_FRAMES = Math.round(350 / VAD_FRAME_MS); // ~352 ms breath pause
const HARD_MAX_FRAMES = Math.round(16_000 / VAD_FRAME_MS); // ~16 s safety cap
const SEARCH_TAIL_FRAMES = Math.round(1_500 / VAD_FRAME_MS); // final ~1.5 s dip search
const OVERLAP_FRAMES = Math.round(450 / VAD_FRAME_MS); // ~448 ms overlap on hard split
const INTERIM_INTERVAL_FRAMES = Math.round(2_000 / VAD_FRAME_MS); // ~2 s

function concatFrames(frames: readonly Float32Array[]): Float32Array {
  let total = 0;
  for (const frame of frames) total += frame.length;
  const out = new Float32Array(total);
  let offset = 0;
  for (const frame of frames) {
    out.set(frame, offset);
    offset += frame.length;
  }
  return out;
}

export type ChunkEvent =
  | { type: "interim"; audio: Float32Array }
  | { type: "utterance"; audio: Float32Array };

interface BufferedFrame {
  samples: Float32Array;
  rms: number;
  speechProb: number | null;
  voiced: boolean;
}

export const LOCAL_VAD_OPTIONS: VadChunkerOptions = {
  silenceHangMs: 550,
  softMaxMs: 5_500,
  softPauseMs: 250,
  hardMaxMs: 10_000,
  interimIntervalMs: 1_400,
};

export interface VadChunkerOptions {
  enableInterim?: boolean;
  speechStartProb?: number;
  speechContProb?: number;
  preRollFrames?: number;
  trailingSilenceFrames?: number;
  minVoicedFrames?: number;
  minVoicedRatio?: number;
  silenceHangMs?: number;
  softMaxMs?: number;
  softPauseMs?: number;
  hardMaxMs?: number;
  overlapMs?: number;
  interimIntervalMs?: number;
}

export class VadChunker {
  private preRoll: BufferedFrame[] = [];
  private utterance: BufferedFrame[] = [];
  private speaking = false;
  private silenceFrames = 0;
  private framesSinceInterim = 0;
  private onsetStreak = 0;
  private voicedInUtterance = 0;
  private carryoverOverlapFrames = 0;
  private hasNewVoicedAfterOverlap = false;
  private noiseFloorRms = INITIAL_NOISE_FLOOR_RMS;
  private enableInterim = true;
  private speechStartProb = SPEECH_START_PROB;
  private speechContProb = SPEECH_CONT_PROB;
  private preRollFrames = PRE_ROLL_FRAMES;
  private trailingSilenceFrames = TRAILING_SILENCE_FRAMES;
  private minVoicedFrames = MIN_VOICED_FRAMES;
  private minVoicedRatio = MIN_VOICED_RATIO;
  private silenceHangFrames = SILENCE_HANG_FRAMES;
  private softMaxFrames = SOFT_MAX_FRAMES;
  private softPauseFrames = SOFT_PAUSE_FRAMES;
  private hardMaxFrames = HARD_MAX_FRAMES;
  private overlapFrames = OVERLAP_FRAMES;
  private interimIntervalFrames = INTERIM_INTERVAL_FRAMES;

  constructor(options?: VadChunkerOptions) {
    this.updateOptions(options);
  }

  updateOptions(options?: VadChunkerOptions): void {
    if (options?.enableInterim !== undefined) {
      this.enableInterim = options.enableInterim;
    }
    this.speechStartProb = options?.speechStartProb ?? SPEECH_START_PROB;
    this.speechContProb = options?.speechContProb ?? SPEECH_CONT_PROB;
    this.preRollFrames = options?.preRollFrames ?? PRE_ROLL_FRAMES;
    this.trailingSilenceFrames =
      options?.trailingSilenceFrames ?? TRAILING_SILENCE_FRAMES;
    this.minVoicedFrames = options?.minVoicedFrames ?? MIN_VOICED_FRAMES;
    this.minVoicedRatio = options?.minVoicedRatio ?? MIN_VOICED_RATIO;
    this.silenceHangFrames =
      options?.silenceHangMs !== undefined
        ? Math.max(1, Math.round(options.silenceHangMs / VAD_FRAME_MS))
        : SILENCE_HANG_FRAMES;
    this.softMaxFrames =
      options?.softMaxMs !== undefined
        ? Math.max(1, Math.round(options.softMaxMs / VAD_FRAME_MS))
        : SOFT_MAX_FRAMES;
    this.softPauseFrames =
      options?.softPauseMs !== undefined
        ? Math.max(1, Math.round(options.softPauseMs / VAD_FRAME_MS))
        : SOFT_PAUSE_FRAMES;
    this.hardMaxFrames =
      options?.hardMaxMs !== undefined
        ? Math.max(1, Math.round(options.hardMaxMs / VAD_FRAME_MS))
        : HARD_MAX_FRAMES;
    const rawOverlap =
      options?.overlapMs !== undefined
        ? Math.max(0, Math.round(options.overlapMs / VAD_FRAME_MS))
        : OVERLAP_FRAMES;
    this.overlapFrames = Math.min(
      Math.max(0, this.hardMaxFrames - 1),
      rawOverlap,
    );
    this.interimIntervalFrames =
      options?.interimIntervalMs !== undefined
        ? Math.max(1, Math.round(options.interimIntervalMs / VAD_FRAME_MS))
        : INTERIM_INTERVAL_FRAMES;
  }

  reset(): void {
    this.preRoll = [];
    this.utterance = [];
    this.speaking = false;
    this.silenceFrames = 0;
    this.framesSinceInterim = 0;
    this.onsetStreak = 0;
    this.voicedInUtterance = 0;
    this.carryoverOverlapFrames = 0;
    this.hasNewVoicedAfterOverlap = false;
    this.noiseFloorRms = INITIAL_NOISE_FLOOR_RMS;
  }

  private trimIfValid(frames: readonly BufferedFrame[]): Float32Array | null {
    let firstVoiced = -1;
    let lastVoiced = -1;
    let voicedCount = 0;
    for (let i = 0; i < frames.length; i++) {
      if (frames[i].voiced) {
        if (firstVoiced === -1) firstVoiced = i;
        lastVoiced = i;
        voicedCount += 1;
      }
    }
    if (voicedCount < this.minVoicedFrames) return null;
    const activeSpan = lastVoiced - firstVoiced + 1;
    if (voicedCount / activeSpan < this.minVoicedRatio) return null;

    // Trim excess leading silence beyond preRoll (e.g. after a hard split).
    const startIdx = Math.max(0, firstVoiced - this.preRollFrames);
    const endIdx = Math.min(
      frames.length,
      lastVoiced + 1 + this.trailingSilenceFrames,
    );
    let trimmedSamples = 0;
    for (let i = startIdx; i < endIdx; i++) {
      trimmedSamples += frames[i].samples.length;
    }
    if (trimmedSamples < MIN_UTTERANCE_SAMPLES) return null;
    return concatFrames(
      frames.slice(startIdx, endIdx).map((frame) => frame.samples),
    );
  }

  private emitIfValid(
    frames: readonly BufferedFrame[],
    events: ChunkEvent[],
  ): void {
    const audio = this.trimIfValid(frames);
    if (!audio) return;
    events.push({ type: "utterance", audio });
  }

  private trailingUnvoicedPreRoll(
    frames: readonly BufferedFrame[],
  ): BufferedFrame[] {
    let i = frames.length;
    while (
      i > 0 &&
      !frames[i - 1].voiced &&
      frames.length - i < this.preRollFrames
    ) {
      i -= 1;
    }
    return frames.slice(i);
  }

  flush(): ChunkEvent[] {
    const events: ChunkEvent[] = [];
    if (this.utterance.length > 0) {
      this.emitIfValid(this.utterance, events);
    }
    this.reset();
    return events;
  }

  push(
    samples: Float32Array,
    rms: number,
    speechProb: number | null,
  ): ChunkEvent[] {
    const events: ChunkEvent[] = [];
    const rmsThreshold = Math.max(
      VAD_RMS_THRESHOLD,
      Math.min(0.03, this.noiseFloorRms * 3.5),
    );
    const voiced =
      speechProb !== null
        ? speechProb >=
          (this.speaking ? this.speechContProb : this.speechStartProb)
        : rms >= rmsThreshold;
    const entry: BufferedFrame = { samples, rms, speechProb, voiced };

    if (!this.speaking) {
      if (speechProb === null && !voiced) {
        const nextFloor = this.noiseFloorRms * 0.98 + rms * 0.02;
        this.noiseFloorRms = Math.min(0.015, Math.max(0.0005, nextFloor));
      }
      this.preRoll.push(entry);
      if (voiced) {
        this.onsetStreak += 1;
        if (this.onsetStreak >= ONSET_CONFIRM_FRAMES) {
          this.speaking = true;
          this.silenceFrames = 0;
          this.framesSinceInterim = 0;
          this.voicedInUtterance = this.onsetStreak;
          this.carryoverOverlapFrames = 0;
          this.hasNewVoicedAfterOverlap = false;
          this.onsetStreak = 0;
          this.utterance = this.preRoll;
          this.preRoll = [];
        }
      } else {
        this.onsetStreak = 0;
        if (this.preRoll.length > this.preRollFrames) this.preRoll.shift();
      }
      return events;
    }

    this.utterance.push(entry);
    this.framesSinceInterim += 1;
    if (voiced) {
      this.silenceFrames = 0;
      this.voicedInUtterance += 1;
      if (
        this.carryoverOverlapFrames > 0 &&
        this.utterance.length > this.carryoverOverlapFrames
      ) {
        this.hasNewVoicedAfterOverlap = true;
      }
    } else {
      this.silenceFrames += 1;
    }

    const hangExpired = this.silenceFrames >= this.silenceHangFrames;
    const softSplit =
      this.utterance.length >= this.softMaxFrames &&
      this.silenceFrames >= this.softPauseFrames;

    if (hangExpired || softSplit) {
      const toEmit = this.utterance;
      const suppressGhost =
        this.carryoverOverlapFrames > 0 && !this.hasNewVoicedAfterOverlap;
      this.utterance = [];
      this.preRoll = this.trailingUnvoicedPreRoll(toEmit);
      this.speaking = false;
      this.silenceFrames = 0;
      this.framesSinceInterim = 0;
      this.voicedInUtterance = 0;
      this.carryoverOverlapFrames = 0;
      this.hasNewVoicedAfterOverlap = false;
      if (!suppressGhost) {
        this.emitIfValid(toEmit, events);
      }
      return events;
    }

    if (this.utterance.length >= this.hardMaxFrames) {
      const searchStart = Math.max(
        0,
        this.utterance.length - SEARCH_TAIL_FRAMES,
      );
      let splitIdx = this.utterance.length - 1;
      let lowestProb = Number.POSITIVE_INFINITY;
      let lowestRms = Number.POSITIVE_INFINITY;
      for (let i = searchStart; i < this.utterance.length; i++) {
        const frame = this.utterance[i];
        const prob = frame.speechProb ?? (frame.voiced ? 1 : 0);
        if (
          prob < lowestProb - 1e-4 ||
          (Math.abs(prob - lowestProb) <= 1e-4 && frame.rms < lowestRms)
        ) {
          lowestProb = prob;
          lowestRms = frame.rms;
          splitIdx = i;
        }
      }
      const head = this.utterance.slice(0, splitIdx + 1);
      const overlapStart = Math.max(0, splitIdx + 1 - this.overlapFrames);
      const overlapShared = splitIdx + 1 - overlapStart;
      this.utterance = this.utterance.slice(overlapStart);
      this.carryoverOverlapFrames = overlapShared;
      this.hasNewVoicedAfterOverlap = this.utterance
        .slice(overlapShared)
        .some((frame) => frame.voiced);
      this.voicedInUtterance = this.utterance.reduce(
        (acc, frame) => acc + (frame.voiced ? 1 : 0),
        0,
      );
      this.silenceFrames = 0;
      this.framesSinceInterim = 0;
      this.emitIfValid(head, events);
      return events;
    }

    if (
      this.enableInterim &&
      this.silenceFrames === 0 &&
      this.voicedInUtterance >= this.minVoicedFrames &&
      this.framesSinceInterim >= this.interimIntervalFrames
    ) {
      this.framesSinceInterim = 0;
      events.push({
        type: "interim",
        audio: concatFrames(this.utterance.map((frame) => frame.samples)),
      });
    }
    return events;
  }
}

export interface VadFrameEntry {
  samples: Float32Array;
  rms: number;
}

const DEFAULT_BUSY_THRESHOLD = 2;

export class VadFrameQueue {
  private pending: VadFrameEntry[] = [];
  private drainPromise: Promise<void> | null = null;
  private epoch = 0;
  private wasBusy = false;
  private readonly busyThreshold: number;
  private readonly onFrame: (
    frame: VadFrameEntry,
    busy: boolean,
    isCurrent: () => boolean,
  ) => Promise<void>;
  private readonly onBusySkip?: () => void;

  constructor(options: {
    busyThreshold?: number;
    onFrame: (
      frame: VadFrameEntry,
      busy: boolean,
      isCurrent: () => boolean,
    ) => Promise<void>;
    onBusySkip?: () => void;
  }) {
    this.busyThreshold = Math.max(
      1,
      options.busyThreshold ?? DEFAULT_BUSY_THRESHOLD,
    );
    this.onFrame = options.onFrame;
    this.onBusySkip = options.onBusySkip;
  }

  push(frame: VadFrameEntry): void {
    this.pending.push(frame);
    if (this.drainPromise) return;
    const runEpoch = this.epoch;
    const isCurrent = () => runEpoch === this.epoch;
    const next = this.loop(isCurrent).finally(() => {
      if (this.drainPromise === next) this.drainPromise = null;
    });
    this.drainPromise = next;
  }

  reset(): void {
    this.epoch += 1;
    this.pending.length = 0;
    this.wasBusy = false;
  }

  async drain(): Promise<void> {
    while (this.drainPromise) {
      await this.drainPromise;
    }
  }

  private async loop(isCurrent: () => boolean): Promise<void> {
    while (isCurrent() && this.pending.length > 0) {
      // Shed neural scoring to RMS fallback once newer frames back up behind the current frame.
      const busy = this.pending.length >= this.busyThreshold;
      const frame = this.pending.shift();
      if (!frame) break;
      if (busy) {
        if (!this.wasBusy) {
          this.wasBusy = true;
          this.onBusySkip?.();
        }
      } else {
        this.wasBusy = false;
      }
      try {
        await this.onFrame(frame, busy, isCurrent);
      } catch {
        // Keep draining subsequent frames if a single frame handler throws.
      }
    }
  }
}
