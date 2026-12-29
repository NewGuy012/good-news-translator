import { describe, expect, test } from "bun:test";
import { ROOM_TTL_MS, hashHostToken } from "../src/shared/protocol.ts";
import {
  appendSegment,
  claimRoom,
  createRoomMeta,
  isRoomExpired,
  verifyHostToken,
} from "../src/worker/room-state.ts";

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

  test("appends segments monotonically with incremented seq", () => {
    let meta = createRoomMeta("sunday", 100);
    const first = appendSegment(
      meta,
      {
        id: "s-1",
        srcLang: "en",
        tgtLang: "ko",
        sourceText: "First",
        translatedText: "첫째",
      },
      101,
    );
    meta = first.meta;
    expect(first.segment.seq).toBe(1);
    expect(first.segment.ts).toBe(101);
    expect(meta.live).toBe(true);
    expect(meta.nextSeq).toBe(2);

    const second = appendSegment(
      meta,
      {
        id: "s-2",
        srcLang: "en",
        tgtLang: "ko",
        sourceText: "Second",
        translatedText: "둘째",
        ts: 999,
      },
      102,
    );
    expect(second.segment.seq).toBe(2);
    expect(second.segment.ts).toBe(999);
    expect(second.meta.nextSeq).toBe(3);
    expect(second.meta.lastActivityAt).toBe(102);
  });
});
