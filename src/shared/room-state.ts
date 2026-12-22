import {
  MAX_SEGMENTS,
  ROOM_TTL_MS,
  type Lang,
  type TranscriptSegment,
  timingSafeEqual,
} from "./protocol.ts";

export interface RoomMeta {
  roomId: string;
  hostTokenHash: string | null;
  live: boolean;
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
): { ok: true; reset: boolean; meta: RoomMeta } | { ok: false; error: string } {
  const expired = isRoomExpired(meta, now, ttlMs);
  if (meta.hostTokenHash === null || expired) {
    return {
      ok: true,
      reset: expired,
      meta: {
        roomId: meta.roomId,
        hostTokenHash: tokenHash,
        live: false,
        nextSeq: expired ? 1 : meta.nextSeq,
        createdAt: now,
        lastActivityAt: now,
      },
    };
  }
  if (timingSafeEqual(meta.hostTokenHash, tokenHash)) {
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
    error: "Room is currently hosted with a different passcode.",
  };
}

export function appendSegment(
  meta: RoomMeta,
  segments: readonly TranscriptSegment[],
  input: AppendSegmentInput,
  now: number,
  maxSegments = MAX_SEGMENTS,
): {
  meta: RoomMeta;
  segments: TranscriptSegment[];
  segment: TranscriptSegment;
  duplicate: boolean;
} {
  const existing = segments.find((seg) => seg.id === input.id);
  if (existing) {
    return {
      meta: { ...meta, live: true, lastActivityAt: now },
      segments: [...segments],
      segment: existing,
      duplicate: true,
    };
  }
  const segment: TranscriptSegment = {
    id: input.id,
    seq: meta.nextSeq,
    srcLang: input.srcLang,
    tgtLang: input.tgtLang,
    sourceText: input.sourceText,
    translatedText: input.translatedText,
    ts: input.ts ?? now,
  };
  const nextSegments = [...segments, segment];
  const trimmed =
    nextSegments.length > maxSegments
      ? nextSegments.slice(nextSegments.length - maxSegments)
      : nextSegments;
  return {
    meta: {
      ...meta,
      live: true,
      nextSeq: meta.nextSeq + 1,
      lastActivityAt: now,
    },
    segments: trimmed,
    segment,
    duplicate: false,
  };
}
