import {
  ROOM_TTL_MS,
  type Lang,
  type SupertonicVoiceId,
  type TranscriptSegment,
  timingSafeEqual,
} from "../shared/protocol.ts";

export interface RoomMeta {
  roomId: string;
  hostTokenHash: string | null;
  live: boolean;
  boothAudio: boolean;
  boothVoice: SupertonicVoiceId | null;
  nextSeq: number;
  createdAt: number;
  lastActivityAt: number;
}

interface AppendSegmentInput {
  id: string;
  srcLang: Lang;
  tgtLang: Lang;
  sourceText: string;
  translatedText: string;
  ts?: number;
}

export function createRoomMeta(roomId: string, now: number): RoomMeta {
  return {
    roomId,
    hostTokenHash: null,
    live: false,
    boothAudio: false,
    boothVoice: null,
    nextSeq: 1,
    createdAt: now,
    lastActivityAt: now,
  };
}

export function isRoomExpired(
  meta: RoomMeta,
  now: number,
  ttlMs = ROOM_TTL_MS,
): boolean {
  return meta.hostTokenHash !== null && now - meta.lastActivityAt >= ttlMs;
}

export function verifyHostToken(
  meta: RoomMeta,
  tokenHash: string | null,
): boolean {
  if (!meta.hostTokenHash || !tokenHash) return false;
  return timingSafeEqual(meta.hostTokenHash, tokenHash);
}

export function claimRoom(
  meta: RoomMeta,
  tokenHash: string,
  now: number,
  ttlMs = ROOM_TTL_MS,
  createOnly = false,
):
  | { ok: true; reset: boolean; meta: RoomMeta }
  | {
      ok: false;
      reason: "already_hosted" | "passcode_mismatch";
      error: string;
    } {
  const expired = isRoomExpired(meta, now, ttlMs);
  if (meta.hostTokenHash === null || expired) {
    return {
      ok: true,
      reset: expired,
      meta: {
        roomId: meta.roomId,
        hostTokenHash: tokenHash,
        live: false,
        boothAudio: false,
        boothVoice: null,
        nextSeq: expired ? 1 : meta.nextSeq,
        createdAt: now,
        lastActivityAt: now,
      },
    };
  }
  if (createOnly) {
    return {
      ok: false,
      reason: "already_hosted",
      error: "Room is already hosted. Enter its passcode to rejoin.",
    };
  }
  if (verifyHostToken(meta, tokenHash)) {
    return {
      ok: true,
      reset: false,
      meta: {
        ...meta,
        lastActivityAt: now,
      },
    };
  }
  return {
    ok: false,
    reason: "passcode_mismatch",
    error: "Room is currently hosted with a different passcode.",
  };
}

export function appendSegment(
  meta: RoomMeta,
  input: AppendSegmentInput,
  now: number,
): { meta: RoomMeta; segment: TranscriptSegment } {
  const segment: TranscriptSegment = {
    id: input.id,
    seq: meta.nextSeq,
    srcLang: input.srcLang,
    tgtLang: input.tgtLang,
    sourceText: input.sourceText,
    translatedText: input.translatedText,
    ts: input.ts ?? now,
  };
  return {
    meta: {
      ...meta,
      live: true,
      nextSeq: meta.nextSeq + 1,
      lastActivityAt: now,
    },
    segment,
  };
}

export function pruneWindowTimestamps(
  timestamps: number[],
  now: number,
  windowMs: number,
): void {
  const cutoff = now - windowMs;
  while (timestamps.length > 0 && timestamps[0] <= cutoff) {
    timestamps.shift();
  }
}

export function createRateLimitResponse(
  timestamps: number[],
  now: number,
  windowMs: number,
  message: string,
  extraHeaders?: Record<string, string>,
): Response {
  pruneWindowTimestamps(timestamps, now, windowMs);
  const oldest = timestamps[0] ?? now;
  const retryAfter = Math.max(1, Math.ceil((oldest + windowMs - now) / 1_000));
  return Response.json(
    { error: message },
    {
      status: 429,
      headers: {
        ...extraHeaders,
        "retry-after": String(retryAfter),
      },
    },
  );
}
