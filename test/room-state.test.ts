import { describe, expect, test } from "bun:test";
import { ROOM_TTL_MS, hashHostToken } from "../src/shared/protocol.ts";
import {
  appendSegment,
  claimRoom,
  createRoomMeta,
  isRoomExpired,
  verifyHostToken,
} from "../src/shared/room-state.ts";

describe("room state", () => {
  test("claims idle room, rejects wrong passcode, and allows reclaim after TTL", async () => {
    const now = 1_000_000;
    const tokenA = await hashHostToken("sunday", "booth-pass");
    const tokenB = await hashHostToken("sunday", "intruder");

    const initial = createRoomMeta("sunday", now);
    const firstClaim = claimRoom(initial, tokenA, now, ROOM_TTL_MS, true);
    expect(firstClaim.ok).toBe(true);
    if (!firstClaim.ok) return;
    expect(firstClaim.meta.live).toBe(false);

    expect(verifyHostToken(firstClaim.meta, tokenA)).toBe(true);
    expect(verifyHostToken(firstClaim.meta, tokenB)).toBe(false);
    expect(claimRoom(firstClaim.meta, tokenB, now + 1000)).toMatchObject({
      ok: false,
      reason: "passcode_mismatch",
    });
    // Default/create-only claims must not silently rejoin an already-hosted room even if the passcode matches.
    expect(
      claimRoom(firstClaim.meta, tokenA, now + 1000, ROOM_TTL_MS, true),
    ).toMatchObject({
      ok: false,
      reason: "already_hosted",
    });

    const sameHost = claimRoom(firstClaim.meta, tokenA, now + 1000);
    expect(sameHost.ok).toBe(true);
    if (sameHost.ok) {
      expect(sameHost.reset).toBe(false);
      expect(sameHost.meta.createdAt).toBe(now);
    }

    const later = now + ROOM_TTL_MS + 1;
    expect(isRoomExpired(firstClaim.meta, later)).toBe(true);
    const nextWeekClaim = claimRoom(
      firstClaim.meta,
      tokenB,
      later,
      ROOM_TTL_MS,
      true,
    );
    expect(nextWeekClaim.ok).toBe(true);
    if (nextWeekClaim.ok) {
      expect(nextWeekClaim.reset).toBe(true);
      expect(nextWeekClaim.meta.createdAt).toBe(later);
    }
  });

  test("appends segments monotonically, deduplicates IDs, and bounds buffer", () => {
    let meta = createRoomMeta("sunday", 100);
    let segments = appendSegment(
      meta,
      [],
      {
        id: "dup",
        srcLang: "en",
        tgtLang: "ko",
        sourceText: "First",
        translatedText: "첫째",
      },
      101,
      3,
    );
    meta = segments.meta;
    expect(segments.segment.seq).toBe(1);

    const dup = appendSegment(
      { ...meta, live: false },
      segments.segments,
      {
        id: "dup",
        srcLang: "en",
        tgtLang: "ko",
        sourceText: "First",
        translatedText: "첫째",
      },
      102,
      3,
    );
    expect(dup.duplicate).toBe(true);
    expect(dup.meta.live).toBe(false);
    expect(dup.segments).toHaveLength(1);

    for (let i = 2; i <= 5; i++) {
      segments = appendSegment(
        meta,
        segments.segments,
        {
          id: `s-${i}`,
          srcLang: "en",
          tgtLang: "ko",
          sourceText: `Line ${i}`,
          translatedText: `줄 ${i}`,
        },
        100 + i,
        3,
      );
      meta = segments.meta;
    }
    expect(segments.segments.map((seg) => seg.seq)).toEqual([3, 4, 5]);
  });
});
