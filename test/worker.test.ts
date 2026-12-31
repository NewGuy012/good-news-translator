import { Database } from "bun:sqlite";
import { afterEach, describe, expect, mock, test } from "bun:test";
import {
  LOCAL_AI_PRESETS,
  type ServerPhase,
  TTS_GPU_WIRED_GB,
  buildLlamaServerArgs,
  buildSttServerArgs,
  createIdleMonitor,
  createStartupProgressRenderer,
  detectDownloadLogLine,
  evaluateWiredHeadroom,
  formatCalloutBox,
  formatPresetPicker,
  formatStartupBanner,
  formatStartupStatusRow,
  getUnavailableMessageForPhase,
  parseLocalAiCli,
  parseLocalTtsEnabled,
  parseMacVmStat,
  recordRestartAttempt,
  resolvePresetPickerKey,
  resolveTtsDevice,
  selectDefaultPresetForMemory,
  startCorsProxy,
  validateLocalAiPorts,
} from "../scripts/local-ai.ts";
import {
  MAX_SEGMENTS,
  PING_FRAME,
  PONG_FRAME,
  ROOM_TTL_MS,
  WS_PROTOCOL,
  encodeAudioFrame,
  hashHostToken,
} from "../src/shared/protocol.ts";
import type { WorkerEnv } from "../src/worker/room.ts";

await mock.module("cloudflare:workers", () => ({
  DurableObject: class {
    ctx: unknown;
    env: unknown;
    constructor(ctx: unknown, env: unknown) {
      this.ctx = ctx;
      this.env = env;
    }
  },
}));

const { default: worker, TranslationRoom } =
  await import("../src/worker/index.ts");

interface FakeSocket {
  sent: Array<string | ArrayBuffer>;
  closedWith: { code?: number; reason?: string } | null;
  tags: string[];
  attachment: unknown;
  send(data: string | ArrayBuffer): void;
  close(code?: number, reason?: string): void;
  serializeAttachment(value: unknown): void;
  deserializeAttachment(): unknown;
}

function createFakeSocket(): FakeSocket {
  const socket: FakeSocket = {
    sent: [],
    closedWith: null,
    tags: [],
    attachment: null,
    send(data) {
      socket.sent.push(data);
    },
    close(code, reason) {
      socket.closedWith = { code, reason };
    },
    serializeAttachment(value) {
      socket.attachment = value;
    },
    deserializeAttachment() {
      return socket.attachment;
    },
  };
  return socket;
}

function createRoomHarness() {
  const db = new Database(":memory:");
  const kv = new Map<string, unknown>();
  const sockets: FakeSocket[] = [];
  let alarmAt: number | null = null;
  let autoResponse: { req: string; resp: string } | null = null;

  const ctx = {
    blockConcurrencyWhile: <T>(fn: () => Promise<T>) => fn(),
    setWebSocketAutoResponse: (pair: { req: string; resp: string }) => {
      autoResponse = pair;
    },
    storage: {
      sql: {
        exec: (query: string, ...params: unknown[]) => {
          if (/\bPRAGMA\s+user_version\b/i.test(query)) {
            throw new Error("not authorized: SQLITE_AUTH");
          }
          if (params.length === 0 && query.includes(";")) {
            db.run(query);
            return { toArray: () => [] };
          }
          const rows = db.query(query).all(...(params as []));
          return { toArray: () => rows };
        },
      },
      transactionSync: <T>(fn: () => T): T => db.transaction(fn)(),
      get: <T>(key: string) => Promise.resolve(kv.get(key) as T | undefined),
      put: (key: string, value: unknown) => {
        kv.set(key, structuredClone(value));
        return Promise.resolve();
      },
      deleteAll: () => {
        kv.clear();
        db.run("DROP TABLE IF EXISTS segments; DROP TABLE IF EXISTS meta;");
        alarmAt = null;
        return Promise.resolve();
      },
      getAlarm: () => Promise.resolve(alarmAt),
      setAlarm: (ts: number) => {
        alarmAt = ts;
        return Promise.resolve();
      },
      deleteAlarm: () => {
        alarmAt = null;
        return Promise.resolve();
      },
    },
    acceptWebSocket: (ws: FakeSocket, tags: string[] = []) => {
      ws.tags = tags;
      sockets.push(ws);
    },
    getWebSockets: (tag?: string) =>
      sockets.filter(
        (ws) => ws.closedWith === null && (!tag || ws.tags.includes(tag)),
      ),
  };

  const originalPairDesc = Object.getOwnPropertyDescriptor(
    globalThis,
    "WebSocketPair",
  );
  const originalAutoPairDesc = Object.getOwnPropertyDescriptor(
    globalThis,
    "WebSocketRequestResponsePair",
  );
  let lastServer: FakeSocket | null = null;
  Object.defineProperty(globalThis, "WebSocketPair", {
    configurable: true,
    value: class {
      0: FakeSocket;
      1: FakeSocket;
      constructor() {
        this[0] = createFakeSocket();
        this[1] = createFakeSocket();
        lastServer = this[1];
      }
    },
  });
  Object.defineProperty(globalThis, "WebSocketRequestResponsePair", {
    configurable: true,
    value: class {
      req: string;
      resp: string;
      constructor(req: string, resp: string) {
        this.req = req;
        this.resp = resp;
      }
    },
  });

  const room = new TranslationRoom(
    ctx as unknown as DurableObjectState,
    {} as WorkerEnv,
  );

  async function connect(
    role: "host" | "listener",
    tokenHash?: string,
    query?: { since?: number; epoch?: number },
  ): Promise<{ res: Response; ws: FakeSocket | null }> {
    lastServer = null;
    const headers: Record<string, string> = {
      Upgrade: "websocket",
      "x-room-id": "sunday",
    };
    if (role === "host") {
      headers["Sec-WebSocket-Protocol"] = tokenHash
        ? `${WS_PROTOCOL}, auth.${tokenHash}`
        : WS_PROTOCOL;
    } else {
      headers["Sec-WebSocket-Protocol"] = WS_PROTOCOL;
    }
    const params = new URLSearchParams();
    if (role === "host") params.set("role", "host");
    if (query?.since !== undefined) params.set("since", String(query.since));
    if (query?.epoch !== undefined) params.set("epoch", String(query.epoch));
    const qs = params.size > 0 ? `?${params.toString()}` : "";
    const url = `https://room.internal/ws/sunday${qs}`;
    const res = await room.fetch(new Request(url, { headers }));
    return { res, ws: res.status === 101 ? lastServer : null };
  }

  const claim = (tokenHash: string, createOnly = false) =>
    room.fetch(
      new Request("https://room.internal/claim", {
        method: "POST",
        headers: { "x-room-id": "sunday", "content-type": "application/json" },
        body: JSON.stringify(
          createOnly ? { tokenHash, createOnly: true } : { tokenHash },
        ),
      }),
    );

  const status = (tokenHash?: string) =>
    room.fetch(
      new Request("https://room.internal/status", {
        headers: {
          "x-room-id": "sunday",
          ...(tokenHash ? { "x-host-token": tokenHash } : {}),
        },
      }),
    );

  const del = (tokenHash?: string) =>
    room.fetch(
      new Request("https://room.internal/delete", {
        method: "DELETE",
        headers: {
          "x-room-id": "sunday",
          ...(tokenHash ? { "x-host-token": tokenHash } : {}),
        },
      }),
    );

  const publish = (
    ws: FakeSocket,
    id: string,
    sourceText = "은혜",
    translatedText = "Grace",
  ) =>
    room.webSocketMessage(
      ws as unknown as WebSocket,
      JSON.stringify({
        type: "publish",
        id,
        srcLang: "ko",
        tgtLang: "en",
        sourceText,
        translatedText,
      }),
    );

  const tableCount = (table: "meta" | "segments") => {
    const exists = db
      .query("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?")
      .get(table);
    if (!exists) return 0;
    return (
      db.query(`SELECT COUNT(*) as count FROM ${table}`).get() as {
        count: number;
      }
    ).count;
  };

  const hasEvent = (ws: FakeSocket, needle: string) =>
    ws.sent.some((raw) => typeof raw === "string" && raw.includes(needle));

  const invalidateMetaCache = () => {
    (room as unknown as { metaCache: null }).metaCache = null;
  };

  return {
    room,
    db,
    kv,
    connect,
    claim,
    status,
    del,
    publish,
    tableCount,
    hasEvent,
    invalidateMetaCache,
    getAlarm: () => alarmAt,
    getAutoResponse: () => autoResponse,
    backdateActivity: (ts: number) => {
      db.query("UPDATE meta SET last_activity_at = ? WHERE id = 1").run(ts);
      invalidateMetaCache();
    },
    restore: () => {
      db.close();
      if (originalPairDesc) {
        Object.defineProperty(globalThis, "WebSocketPair", originalPairDesc);
      } else {
        Reflect.deleteProperty(globalThis, "WebSocketPair");
      }
      if (originalAutoPairDesc) {
        Object.defineProperty(
          globalThis,
          "WebSocketRequestResponsePair",
          originalAutoPairDesc,
        );
      } else {
        Reflect.deleteProperty(globalThis, "WebSocketRequestResponsePair");
      }
    },
  };
}

let activeHarness: ReturnType<typeof createRoomHarness> | null = null;

afterEach(() => {
  activeHarness?.restore();
  activeHarness = null;
});

function createMockEnv(overrides: Partial<WorkerEnv> = {}): WorkerEnv {
  const stub = {
    fetch: () => Promise.resolve(Response.json({ ok: true })),
  };
  return {
    ROOM: {
      idFromName: (name: string) => name,
      get: () => stub,
    },
    ASSETS: {
      fetch: () => Promise.resolve(new Response("asset-ok", { status: 200 })),
    },
    ...overrides,
  } as unknown as WorkerEnv;
}

describe("cloudflare worker router", () => {
  test("serves health check with security headers, returns 404 on unknown /api/*, and falls back to static assets", async () => {
    const env = createMockEnv();
    const health = await worker.fetch(
      new Request("https://example.test/api/health"),
      env,
    );
    expect(health.status).toBe(200);
    expect(health.headers.get("cache-control")).toBe("no-store");
    expect(health.headers.get("x-content-type-options")).toBe("nosniff");
    expect(health.headers.get("referrer-policy")).toBe("no-referrer");
    expect(await health.json()).toEqual({ ok: true });

    const missingApi = await worker.fetch(
      new Request("https://example.test/api/unknown"),
      env,
    );
    expect(missingApi.status).toBe(404);
    expect(missingApi.headers.get("x-content-type-options")).toBe("nosniff");

    const asset = await worker.fetch(
      new Request("https://example.test/r/sunday"),
      env,
    );
    expect(await asset.text()).toBe("asset-ok");
  });

  test("validates room creation bounds, auto-generates roomId, and enforces trimmed HOST_PASSCODE", async () => {
    const env = createMockEnv({ HOST_PASSCODE: "booth-secret\n" });

    for (const body of [
      "not-json",
      "null",
      JSON.stringify({ roomId: "sunday", passcode: "" }),
      JSON.stringify({ roomId: "sunday", passcode: "a".repeat(129) }),
      JSON.stringify({ roomId: "X", passcode: "booth-secret" }),
      JSON.stringify({ roomId: 123, passcode: "booth-secret" }),
    ]) {
      const bad = await worker.fetch(
        new Request("https://example.test/api/rooms", { method: "POST", body }),
        env,
      );
      expect(bad.status).toBe(400);
    }

    const wrongPass = await worker.fetch(
      new Request("https://example.test/api/rooms", {
        method: "POST",
        body: JSON.stringify({ roomId: "sunday", passcode: "wrong" }),
      }),
      env,
    );
    expect(wrongPass.status).toBe(403);

    const autoRoom = await worker.fetch(
      new Request("https://example.test/api/rooms", {
        method: "POST",
        body: JSON.stringify({ passcode: "booth-secret" }),
      }),
      env,
    );
    expect(autoRoom.status).toBe(200);
    expect(autoRoom.headers.get("cache-control")).toBe("no-store");
    const body = await autoRoom.json<{
      roomId: string;
      tokenHash: string;
    }>();
    expect(body.roomId).toMatch(/^[a-z0-9]{6}$/);
    expect(body.tokenHash).toHaveLength(64);
  });

  test("allows createOnly with default passcode for new rooms, but requires explicit passcode to rejoin", async () => {
    activeHarness = createRoomHarness();
    const { room } = activeHarness;
    const env = createMockEnv({
      ROOM: {
        idFromName: (name: string) => name,
        get: () => ({
          fetch: (input: RequestInfo | URL, init?: RequestInit) =>
            room.fetch(
              input instanceof Request ? input : new Request(input, init),
            ),
        }),
      } as unknown as WorkerEnv["ROOM"],
    });

    const created = await worker.fetch(
      new Request("https://example.test/api/rooms", {
        method: "POST",
        body: JSON.stringify({
          roomId: "sunday",
          passcode: "8491",
          createOnly: true,
        }),
      }),
      env,
    );
    expect(created.status).toBe(200);

    // Rejoining an already-hosted room with createOnly (blank passcode fallback) must fail with 409.
    const blockedRejoin = await worker.fetch(
      new Request("https://example.test/api/rooms", {
        method: "POST",
        body: JSON.stringify({
          roomId: "sunday",
          passcode: "8491",
          createOnly: true,
        }),
      }),
      env,
    );
    expect(blockedRejoin.status).toBe(409);

    // Explicitly entering the passcode (without createOnly) succeeds.
    const explicitRejoin = await worker.fetch(
      new Request("https://example.test/api/rooms", {
        method: "POST",
        body: JSON.stringify({ roomId: "sunday", passcode: "8491" }),
      }),
      env,
    );
    expect(explicitRejoin.status).toBe(200);
  });

  test("validates GET and DELETE /api/rooms/:roomId and strips malformed host tokens", async () => {
    const token = await hashHostToken("sunday", "pass");
    const forwardedHeaders: Array<Headers> = [];
    const env = createMockEnv({
      ROOM: {
        idFromName: (name: string) => name,
        get: () => ({
          fetch: (_input: RequestInfo | URL, init?: RequestInit) => {
            forwardedHeaders.push(new Headers(init?.headers));
            return Promise.resolve(Response.json({ ok: true }));
          },
        }),
      } as unknown as WorkerEnv["ROOM"],
    });

    expect(
      (
        await worker.fetch(
          new Request("https://example.test/api/rooms/BAD/ROOM"),
          env,
        )
      ).status,
    ).toBe(400);

    const badTokenGet = await worker.fetch(
      new Request("https://example.test/api/rooms/sunday", {
        headers: { "x-host-token": "not-a-hex-hash" },
      }),
      env,
    );
    expect(badTokenGet.status).toBe(200);
    expect(forwardedHeaders.at(-1)?.get("x-host-token")).toBeNull();

    const okGet = await worker.fetch(
      new Request("https://example.test/api/rooms/sunday", {
        headers: { "x-host-token": token },
      }),
      env,
    );
    expect(okGet.status).toBe(200);
    expect(forwardedHeaders.at(-1)?.get("x-host-token")).toBe(token);

    expect(
      (
        await worker.fetch(
          new Request("https://example.test/api/rooms/X", {
            method: "DELETE",
            headers: { "x-host-token": token },
          }),
          env,
        )
      ).status,
    ).toBe(400);
    expect(
      (
        await worker.fetch(
          new Request("https://example.test/api/rooms/sunday", {
            method: "DELETE",
            headers: { "x-host-token": "not-hex" },
          }),
          env,
        )
      ).status,
    ).toBe(403);
    expect(
      (
        await worker.fetch(
          new Request("https://example.test/api/rooms/sunday", {
            method: "DELETE",
            headers: { "x-host-token": token },
          }),
          env,
        )
      ).status,
    ).toBe(200);
  });

  test("rejects invalid websocket room slugs and non-GET/non-upgrade /ws/* without waking DO", async () => {
    let doWakes = 0;
    const env = createMockEnv({
      ROOM: {
        idFromName: (name: string) => name,
        get: () => {
          doWakes += 1;
          return {
            fetch: () => Promise.resolve(new Response(null, { status: 200 })),
          };
        },
      } as unknown as WorkerEnv["ROOM"],
    });
    expect(
      (await worker.fetch(new Request("https://example.test/ws/BAD/ROOM"), env))
        .status,
    ).toBe(400);
    expect(
      (
        await worker.fetch(
          new Request("https://example.test/ws/sunday", {
            method: "POST",
            headers: { Upgrade: "websocket" },
          }),
          env,
        )
      ).status,
    ).toBe(405);
    expect(
      (await worker.fetch(new Request("https://example.test/ws/sunday"), env))
        .status,
    ).toBe(426);
    expect(
      (
        await worker.fetch(
          new Request("https://example.test/ws/sunday", {
            headers: {
              Upgrade: "websocket",
              Origin: "https://evil.example",
            },
          }),
          env,
        )
      ).status,
    ).toBe(403);
    expect(
      (await worker.fetch(new Request("https://example.test/api/rooms"), env))
        .status,
    ).toBe(405);
    expect(
      (
        await worker.fetch(
          new Request("https://example.test/api/rooms/sunday", {
            method: "POST",
          }),
          env,
        )
      ).status,
    ).toBe(405);
    expect(doWakes).toBe(0);
  });

  test("rejects oversized POST /api/rooms payloads with 413", async () => {
    const env = createMockEnv();
    const large = JSON.stringify({
      roomId: "sunday",
      passcode: "a".repeat(5_000),
    });
    const resWithLength = await worker.fetch(
      new Request("https://example.test/api/rooms", {
        method: "POST",
        headers: { "content-length": String(large.length) },
        body: large,
      }),
      env,
    );
    expect(resWithLength.status).toBe(413);

    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode("x".repeat(3_000)));
        controller.enqueue(new TextEncoder().encode("y".repeat(3_000)));
        controller.close();
      },
    });
    const resStreamed = await worker.fetch(
      new Request("https://example.test/api/rooms", {
        method: "POST",
        body: stream,
      }),
      env,
    );
    expect(resStreamed.status).toBe(413);
  });
});

describe("TranslationRoom Durable Object", () => {
  test("enforces host auth, read-only listeners, control lifecycle, close-code clamping, and duplicate-after-end safety", async () => {
    activeHarness = createRoomHarness();
    const { room, connect, claim, publish, tableCount, hasEvent } =
      activeHarness;
    const tokenA = await hashHostToken("sunday", "pass-a");

    expect((await claim(tokenA)).status).toBe(200);
    expect(
      (await room.fetch(new Request("https://room.internal/ws/sunday"))).status,
    ).toBe(426);
    expect(
      (
        await room.fetch(
          new Request("https://room.internal/ws/sunday?role=host", {
            headers: {
              Upgrade: "websocket",
              "x-room-id": "sunday",
              "Sec-WebSocket-Protocol": `${WS_PROTOCOL}, auth.not-hex`,
            },
          }),
        )
      ).status,
    ).toBe(403);
    expect(
      (await connect("host", await hashHostToken("sunday", "bad"))).res.status,
    ).toBe(403);

    const host = await connect("host", tokenA);
    const listener = await connect("listener");
    if (!host.ws || !listener.ws) return;

    await room.webSocketMessage(
      listener.ws as unknown as WebSocket,
      JSON.stringify({ type: "start" }),
    );
    expect(JSON.parse(listener.ws.sent.at(-1) as string)).toMatchObject({
      type: "error",
      code: "read_only",
    });

    // start -> interim (not echoed) -> publish -> end -> duplicate publish must NOT flip room live again.
    await room.webSocketMessage(
      host.ws as unknown as WebSocket,
      JSON.stringify({ type: "start" }),
    );
    expect(hasEvent(listener.ws, '"live":true')).toBe(true);

    const hostSentBeforeInterim = host.ws.sent.length;
    await room.webSocketMessage(
      host.ws as unknown as WebSocket,
      JSON.stringify({
        type: "interim",
        srcLang: "ko",
        tgtLang: "en",
        sourceText: "안녕하세요",
        translatedText: "",
      }),
    );
    expect(host.ws.sent).toHaveLength(hostSentBeforeInterim);
    expect(JSON.parse(listener.ws.sent.at(-1) as string)).toMatchObject({
      type: "interim",
      sourceText: "안녕하세요",
    });

    await publish(host.ws, "seg-1", "은혜와 평강", "Grace and peace");
    const afterFirst = listener.ws.sent.length;
    await publish(host.ws, "seg-1", "은혜와 평강", "Grace and peace");
    expect(listener.ws.sent.length).toBe(afterFirst);

    await room.webSocketMessage(
      host.ws as unknown as WebSocket,
      JSON.stringify({ type: "end" }),
    );
    expect(JSON.parse(listener.ws.sent.at(-1) as string)).toEqual({
      type: "status",
      live: false,
      boothAudio: false,
    });
    const sentAfterEnd = listener.ws.sent.length;
    await publish(host.ws, "seg-1", "은혜와 평강", "Grace and peace");
    expect(listener.ws.sent.length).toBe(sentAfterEnd);

    // clear deletes segments, resets seq to 1, and broadcasts cleared.
    await room.webSocketMessage(
      host.ws as unknown as WebSocket,
      JSON.stringify({ type: "clear" }),
    );
    expect(tableCount("segments")).toBe(0);
    expect(JSON.parse(listener.ws.sent.at(-1) as string)).toEqual({
      type: "cleared",
    });

    // Reserved close codes (1005/1006/1015) are clamped to 1000 and presence broadcasts 0.
    room.webSocketClose(listener.ws as unknown as WebSocket, 1006, "dropped");
    expect(listener.ws.closedWith).toEqual({ code: 1000, reason: "dropped" });
    expect(JSON.parse(host.ws.sent.at(-1) as string)).toEqual({
      type: "presence",
      listenerCount: 0,
    });
  });

  test("preserves active host past TTL on alarm, kicks stale host on reclaim, and caps WS snapshot bytes", async () => {
    activeHarness = createRoomHarness();
    const {
      room,
      connect,
      claim,
      publish,
      backdateActivity,
      getAlarm,
      hasEvent,
    } = activeHarness;
    const tokenA = await hashHostToken("sunday", "pass-a");
    const tokenB = await hashHostToken("sunday", "pass-b");

    await claim(tokenA);
    const hostA = await connect("host", tokenA);
    const listener = await connect("listener");
    if (!hostA.ws || !listener.ws) return;

    await publish(hostA.ws, "seg-keep", "아멘", "Amen");

    backdateActivity(Date.now() - ROOM_TTL_MS - 1_000);
    const beforeAlarm = Date.now();
    await room.alarm();
    expect(getAlarm()).toBeGreaterThanOrEqual(beforeAlarm + ROOM_TTL_MS);

    const listener2 = await connect("listener");
    const snap2 = JSON.parse(listener2.ws!.sent[0] as string) as {
      live: boolean;
      segments: unknown[];
    };
    expect(snap2.live).toBe(true);
    expect(snap2.segments).toHaveLength(1);

    // Active host past TTL cannot be hijacked; once disconnected past TTL, tokenB reclaims and clears.
    expect((await claim(tokenB)).status).toBe(403);
    hostA.ws.close(1000, "done");
    backdateActivity(Date.now() - ROOM_TTL_MS - 1_000);
    expect((await claim(tokenB)).status).toBe(200);
    expect(hasEvent(listener.ws, '"type":"cleared"')).toBe(true);
    expect(hasEvent(listener.ws, '"live":false')).toBe(true);

    // Oversized transcript snapshots stay safely below Cloudflare's 1 MiB WS frame limit and keep newest segments.
    const hostB = await connect("host", tokenB);
    if (!hostB.ws) return;
    const bigKo = "가".repeat(1_800);
    const bigEn = "A".repeat(1_800);
    for (let i = 1; i <= 140; i++) {
      await publish(hostB.ws, `big-${i}`, bigKo, bigEn);
    }
    const lateJoiner = await connect("listener");
    const rawSnap = lateJoiner.ws!.sent[0] as string;
    expect(new TextEncoder().encode(rawSnap).byteLength).toBeLessThanOrEqual(
      768 * 1024,
    );
    const parsedSnap = JSON.parse(rawSnap) as {
      segments: Array<{ id: string }>;
    };
    expect(parsedSnap.segments.length).toBeLessThan(140);
    expect(parsedSnap.segments.at(-1)?.id).toBe("big-140");
  });

  test("throttles repeated auth failures durably with 429 without letting /status spoof-lock hosts", async () => {
    activeHarness = createRoomHarness();
    const { claim, status, del, connect, kv } = activeHarness;
    const tokenA = await hashHostToken("sunday", "pass-a");
    const wrong = await hashHostToken("sunday", "wrong");

    await claim(tokenA);
    // Spoofed x-host-token on public GET /status never records auth failures.
    for (let i = 0; i < 12; i++) {
      expect((await status(wrong)).status).toBe(200);
    }
    expect(kv.has("authFailures")).toBe(false);

    for (let i = 0; i < 5; i++) expect((await claim(wrong)).status).toBe(403);
    for (let i = 0; i < 5; i++) expect((await del(wrong)).status).toBe(403);
    expect((kv.get("authFailures") as number[]).length).toBe(10);

    const limitedClaim = await claim(wrong);
    expect(limitedClaim.status).toBe(429);
    expect(
      Number(limitedClaim.headers.get("retry-after")),
    ).toBeGreaterThanOrEqual(1);
    expect((await connect("host", wrong)).res.status).toBe(429);
    // Public GET /status remains available during auth lockouts.
    expect((await status()).status).toBe(200);
    expect((await status(wrong)).status).toBe(200);
  });

  test("blocks reclaim hijack while host is connected and serves delta snapshots with audio ring replay", async () => {
    activeHarness = createRoomHarness();
    const { room, connect, claim, publish, backdateActivity } = activeHarness;
    const tokenA = await hashHostToken("sunday", "pass-a");
    const tokenB = await hashHostToken("sunday", "pass-b");

    await claim(tokenA);
    const host = await connect("host", tokenA);
    if (!host.ws) return;
    await room.webSocketMessage(
      host.ws as unknown as WebSocket,
      JSON.stringify({ type: "booth_audio", enabled: true, voice: "M2" }),
    );
    await publish(host.ws, "seg-1", "첫째", "First");
    await publish(host.ws, "seg-2", "둘째", "Second");
    const clip2 = encodeAudioFrame({
      segmentId: "seg-2",
      lang: "en",
      codec: "mp4",
      bytes: new Uint8Array([1, 2, 3, 4]),
    });
    await room.webSocketMessage(host.ws as unknown as WebSocket, clip2);

    // Active host past TTL cannot be hijacked with a different passcode.
    backdateActivity(Date.now() - ROOM_TTL_MS - 1_000);
    expect((await claim(tokenB)).status).toBe(403);

    // Listener reconnecting with matching epoch receives only seq > 1 plus missed clip from ring buffer.
    const full = await connect("listener");
    const epoch = (JSON.parse(full.ws!.sent[0] as string) as { epoch: number })
      .epoch;
    const delta = await connect("listener", undefined, { since: 1, epoch });
    const deltaSnap = JSON.parse(delta.ws!.sent[0] as string) as {
      delta?: boolean;
      epoch: number;
      segments: Array<{ id: string }>;
    };
    expect(deltaSnap.delta).toBe(true);
    expect(deltaSnap.epoch).toBe(epoch);
    expect(deltaSnap.segments.map((s) => s.id)).toEqual(["seg-2"]);
    expect(delta.ws!.sent[1]).toBeInstanceOf(ArrayBuffer);
    expect(new Uint8Array(delta.ws!.sent[1] as ArrayBuffer)).toEqual(
      new Uint8Array(clip2),
    );
  });

  test("registers ping auto-response and trims SQLite to MAX_SEGMENTS", async () => {
    activeHarness = createRoomHarness();
    const { db, connect, claim, publish, getAutoResponse } = activeHarness;
    expect(getAutoResponse()).toEqual({ req: PING_FRAME, resp: PONG_FRAME });

    const tokenA = await hashHostToken("sunday", "pass-a");
    await claim(tokenA);
    const host = await connect("host", tokenA);
    if (!host.ws) return;
    for (let i = 1; i <= MAX_SEGMENTS + 2; i++) {
      await publish(host.ws, `seg-${i}`, `문장 ${i}`, `Line ${i}`);
    }
    const row = db
      .query("SELECT COUNT(*) as count, MIN(seq) as minSeq FROM segments")
      .get() as { count: number; minSeq: number };
    expect(row.count).toBe(MAX_SEGMENTS);
    expect(row.minSeq).toBe(3);
  });

  test("reports room status without writing empty rows and deletes rooms safely", async () => {
    activeHarness = createRoomHarness();
    const {
      connect,
      claim,
      status,
      del,
      publish,
      tableCount,
      hasEvent,
      getAlarm,
      backdateActivity,
    } = activeHarness;
    const tokenA = await hashHostToken("sunday", "pass-a");
    const tokenB = await hashHostToken("sunday", "pass-b");

    const emptyStatus = await status();
    expect(emptyStatus.status).toBe(200);
    expect(emptyStatus.headers.get("cache-control")).toBe("no-store");
    expect(await emptyStatus.json()).toEqual({
      roomId: "sunday",
      hosted: false,
      live: false,
      listenerCount: 0,
      segmentCount: 0,
      createdAt: 0,
      lastActivityAt: 0,
      isHost: false,
    });
    expect(tableCount("meta")).toBe(0);

    await claim(tokenA);
    const host = await connect("host", tokenA);
    const listener = await connect("listener");
    if (!host.ws || !listener.ws) return;

    await publish(host.ws, "seg-del", "평강", "Peace");

    const hostStatus: unknown = await (await status(tokenA)).json();
    expect(hostStatus).toMatchObject({
      roomId: "sunday",
      hosted: true,
      live: true,
      listenerCount: 1,
      segmentCount: 1,
      isHost: true,
    });
    expect((hostStatus as { createdAt: number }).createdAt).toBeGreaterThan(0);

    expect(await (await status(tokenB)).json()).toMatchObject({
      hosted: true,
      isHost: false,
    });

    expect((await del(tokenB)).status).toBe(403);
    expect(host.ws.closedWith).toBeNull();

    const okDelete = await del(tokenA);
    expect(okDelete.status).toBe(200);
    expect(okDelete.headers.get("cache-control")).toBe("no-store");
    expect(host.ws.closedWith).toEqual({
      code: 4001,
      reason: "Room deleted",
    });
    expect(getAlarm()).toBeNull();
    expect(hasEvent(listener.ws, '"live":false')).toBe(true);
    expect(hasEvent(listener.ws, '"type":"cleared"')).toBe(true);
    expect((await del(tokenA)).status).toBe(404);

    // Reclaim, expire past TTL; status reflects expiry and wipes meta.
    await claim(tokenA);
    backdateActivity(Date.now() - ROOM_TTL_MS - 1_000);
    expect(await (await status(tokenA)).json()).toMatchObject({
      hosted: false,
      isHost: false,
    });
    expect(tableCount("meta")).toBe(0);
    expect(getAlarm()).toBeNull();
  });

  test("relays valid host binary audio frames to listeners only and manages boothAudio state", async () => {
    activeHarness = createRoomHarness();
    const { room, connect, claim, tableCount } = activeHarness;
    const tokenA = await hashHostToken("sunday", "pass-a");
    const tokenB = await hashHostToken("sunday", "pass-b");

    await claim(tokenA);
    const host = await connect("host", tokenA);
    const listener = await connect("listener");
    if (!host.ws || !listener.ws) return;

    // Enable booth audio with a Supertonic voice and verify snapshot/status updates and resets.
    await room.webSocketMessage(
      host.ws as unknown as WebSocket,
      JSON.stringify({ type: "booth_audio", enabled: true, voice: "M3" }),
    );
    expect(JSON.parse(listener.ws.sent.at(-1) as string)).toEqual({
      type: "status",
      live: false,
      boothAudio: true,
      boothVoice: "M3",
    });
    const lateListener = await connect("listener");
    expect(JSON.parse(lateListener.ws!.sent[0] as string)).toMatchObject({
      type: "snapshot",
      boothAudio: true,
      boothVoice: "M3",
    });
    await room.webSocketMessage(
      host.ws as unknown as WebSocket,
      JSON.stringify({ type: "booth_audio", enabled: true, voice: "F2" }),
    );
    expect(JSON.parse(listener.ws.sent.at(-1) as string)).toEqual({
      type: "status",
      live: false,
      boothAudio: true,
      boothVoice: "F2",
    });

    // Live publish carries hasAudio on broadcast only; SQLite snapshot omits it.
    await room.webSocketMessage(
      host.ws as unknown as WebSocket,
      JSON.stringify({
        type: "publish",
        id: "seg-audio-1",
        srcLang: "ko",
        tgtLang: "en",
        sourceText: "아멘",
        translatedText: "Amen",
        hasAudio: true,
      }),
    );
    expect(JSON.parse(listener.ws.sent.at(-2) as string)).toEqual({
      type: "status",
      live: true,
      boothAudio: true,
      boothVoice: "F2",
    });
    expect(JSON.parse(listener.ws.sent.at(-1) as string)).toMatchObject({
      type: "segment",
      segment: { id: "seg-audio-1", hasAudio: true },
    });
    const snapListener = await connect("listener");
    const snap = JSON.parse(snapListener.ws!.sent[0] as string) as {
      segments: Array<{ id: string; hasAudio?: boolean }>;
    };
    expect(snap.segments[0].hasAudio).toBeUndefined();

    // Valid binary audio frame fans out only to listeners and never writes to SQLite.
    const hostSentBefore = host.ws.sent.length;
    const audioFrame = encodeAudioFrame({
      segmentId: "seg-audio-1",
      lang: "en",
      codec: "mp4",
      bytes: new Uint8Array([0x00, 0x00, 0x00, 0x18]),
    });
    await room.webSocketMessage(host.ws as unknown as WebSocket, audioFrame);
    expect(host.ws.sent).toHaveLength(hostSentBefore);
    expect(listener.ws.sent.at(-1)).toBe(audioFrame);
    expect(lateListener.ws!.sent.at(-1)).toBe(audioFrame);
    expect(tableCount("segments")).toBe(1);

    // Malformed binary frame from host is rejected without fan-out.
    const listenerSentBefore = listener.ws.sent.length;
    await room.webSocketMessage(
      host.ws as unknown as WebSocket,
      new ArrayBuffer(12),
    );
    expect(JSON.parse(host.ws.sent.at(-1) as string)).toMatchObject({
      type: "error",
      code: "invalid_message",
    });
    expect(listener.ws.sent).toHaveLength(listenerSentBefore);

    // Listeners cannot send binary audio frames.
    await room.webSocketMessage(
      listener.ws as unknown as WebSocket,
      audioFrame,
    );
    expect(JSON.parse(listener.ws.sent.at(-1) as string)).toMatchObject({
      type: "error",
      code: "read_only",
    });

    // Disconnecting the last host resets boothAudio and clears boothVoice.
    room.webSocketClose(host.ws as unknown as WebSocket, 1000, "bye");
    expect(JSON.parse(listener.ws.sent.at(-1) as string)).toEqual({
      type: "status",
      live: true,
      boothAudio: false,
    });
    const afterDisconnect = await connect("listener");
    expect(
      (
        JSON.parse(afterDisconnect.ws!.sent[0] as string) as {
          boothVoice?: string;
        }
      ).boothVoice,
    ).toBeUndefined();

    // Stale host token binary frame is rejected with 4001 without fanning out.
    const staleHost = await connect("host", tokenA);
    activeHarness.db
      .query("UPDATE meta SET host_token_hash = ? WHERE id = 1")
      .run(tokenB);
    activeHarness.invalidateMetaCache();
    const listenerBeforeStale = listener.ws.sent.length;
    await room.webSocketMessage(
      staleHost.ws as unknown as WebSocket,
      audioFrame,
    );
    expect(staleHost.ws!.closedWith?.code).toBe(4001);
    expect(listener.ws.sent).toHaveLength(listenerBeforeStale);
  });

  test("does not write empty meta rows for unhosted listeners and expires rooms with lingering listeners on alarm", async () => {
    activeHarness = createRoomHarness();
    const {
      room,
      connect,
      claim,
      publish,
      tableCount,
      hasEvent,
      backdateActivity,
    } = activeHarness;

    const earlyListener = await connect("listener");
    expect(earlyListener.ws).not.toBeNull();
    expect(tableCount("meta")).toBe(0);

    const token = await hashHostToken("sunday", "pass-a");
    await claim(token);
    const host = await connect("host", token);
    if (!host.ws || !earlyListener.ws) return;
    await publish(host.ws, "seg-expire");

    // Non-expired alarm with no host connected reschedules from lastActivityAt (not now).
    const halfTtlAgo = Date.now() - Math.floor(ROOM_TTL_MS / 2);
    host.ws.close(1000, "done");
    backdateActivity(halfTtlAgo);
    await room.alarm();
    expect(activeHarness.getAlarm()).toBe(halfTtlAgo + ROOM_TTL_MS);

    backdateActivity(Date.now() - ROOM_TTL_MS - 1_000);
    await room.alarm();
    expect(tableCount("meta")).toBe(0);
    expect(tableCount("segments")).toBe(0);
    expect(hasEvent(earlyListener.ws, '"live":false')).toBe(true);
    expect(hasEvent(earlyListener.ws, '"type":"cleared"')).toBe(true);
  });

  test("rejects stale host WS frames after delete or reclaim without writing zombie rows", async () => {
    activeHarness = createRoomHarness();
    const {
      room,
      connect,
      claim,
      status,
      del,
      publish,
      tableCount,
      backdateActivity,
    } = activeHarness;
    const tokenA = await hashHostToken("sunday", "pass-a");
    const tokenB = await hashHostToken("sunday", "pass-b");

    await claim(tokenA);
    const hostA = await connect("host", tokenA);
    if (!hostA.ws) return;

    await del(tokenA);
    await publish(hostA.ws, "seg-zombie", "유령", "Ghost");
    expect(JSON.parse(hostA.ws.sent.at(-1) as string)).toMatchObject({
      type: "error",
      code: "unauthorized",
    });
    expect(tableCount("meta")).toBe(0);
    expect(tableCount("segments")).toBe(0);

    // Reclaim by host B after host A disconnects past TTL; stale host A socket must not write into host B's room.
    await claim(tokenA);
    const staleHostA = await connect("host", tokenA);
    if (!staleHostA.ws) return;
    staleHostA.ws.close(1000, "dropped");
    backdateActivity(Date.now() - ROOM_TTL_MS - 1_000);
    expect((await claim(tokenB)).status).toBe(200);
    await room.webSocketMessage(
      staleHostA.ws as unknown as WebSocket,
      JSON.stringify({ type: "start" }),
    );
    expect(JSON.parse(staleHostA.ws.sent.at(-1) as string)).toMatchObject({
      type: "error",
      code: "unauthorized",
    });
    expect(await (await status(tokenB)).json()).toMatchObject({
      live: false,
      isHost: true,
    });

    // Host attachment without tokenHash must never bypass verification.
    const hostB = await connect("host", tokenB);
    if (!hostB.ws) return;
    hostB.ws.serializeAttachment({ role: "host" });
    await room.webSocketMessage(
      hostB.ws as unknown as WebSocket,
      JSON.stringify({ type: "start" }),
    );
    expect(JSON.parse(hostB.ws.sent.at(-1) as string)).toMatchObject({
      type: "error",
      code: "unauthorized",
    });
  });

  test("broadcasts accurate listenerCount on join, immediate 0 <-> 1 transitions, and workerd close exclusion", async () => {
    activeHarness = createRoomHarness();
    const { room, connect, claim } = activeHarness;
    const token = await hashHostToken("sunday", "pass-a");

    await claim(token);
    const host = await connect("host", token);
    if (!host.ws) return;

    const realNow = Date.now;
    let fakeNow = realNow();
    Date.now = () => fakeNow;
    try {
      // First listener join notifies host with 1 (not 0) without echoing presence to the joining listener.
      const listener1 = await connect("listener");
      if (!listener1.ws) return;
      expect(listener1.ws.sent).toHaveLength(1);
      expect(JSON.parse(listener1.ws.sent[0] as string)).toMatchObject({
        type: "snapshot",
        listenerCount: 1,
      });
      expect(JSON.parse(host.ws.sent.at(-1) as string)).toEqual({
        type: "presence",
        listenerCount: 1,
      });

      // Workerd keeps the closing socket in getWebSockets() during webSocketClose; count must still drop to 0.
      const sentToClosingBefore = listener1.ws.sent.length;
      listener1.ws.close = () => {
        throw new Error("already closing");
      };
      room.webSocketClose(listener1.ws as unknown as WebSocket, 1000, "bye");
      expect(JSON.parse(host.ws.sent.at(-1) as string)).toEqual({
        type: "presence",
        listenerCount: 0,
      });
      expect(listener1.ws.sent).toHaveLength(sentToClosingBefore);
      listener1.ws.closedWith = { code: 1000, reason: "bye" };

      // Rejoining within the 500 ms coalesce window still flushes 0 -> 1 immediately.
      fakeNow += 100;
      const listener2 = await connect("listener");
      if (!listener2.ws) return;
      expect(JSON.parse(host.ws.sent.at(-1) as string)).toEqual({
        type: "presence",
        listenerCount: 1,
      });

      // Second concurrent listener past the coalesce window reports 2 (not 1).
      fakeNow += 600;
      const listener3 = await connect("listener");
      if (!listener3.ws) return;
      expect(listener3.ws.sent).toHaveLength(1);
      expect(JSON.parse(host.ws.sent.at(-1) as string)).toEqual({
        type: "presence",
        listenerCount: 2,
      });
    } finally {
      Date.now = realNow;
    }
  });
});

describe("local-ai launcher and CORS proxy", () => {
  test("enforces Origin/Sec-Fetch-Site allowlist, PNA preflight Max-Age, method limits, header stripping, abort propagation, and dynamic 503 phase", async () => {
    let markHangReached!: () => void;
    const hangReached = new Promise<void>((r) => {
      markHangReached = r;
    });
    let markUpstreamAborted!: () => void;
    const upstreamAborted = new Promise<void>((r) => {
      markUpstreamAborted = r;
    });
    const upstream = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch(req) {
        if (new URL(req.url).pathname === "/hang") {
          markHangReached();
          return new Promise<Response>((resolve) => {
            req.signal.addEventListener("abort", () => {
              markUpstreamAborted();
              resolve(new Response(null, { status: 499 }));
            });
          });
        }
        return Response.json(
          {
            origin: req.headers.get("origin"),
            secFetchSite: req.headers.get("sec-fetch-site"),
            secFetchMode: req.headers.get("sec-fetch-mode"),
            keepAlive: req.headers.get("keep-alive"),
          },
          { headers: { "access-control-allow-origin": "*" } },
        );
      },
    });
    let phase: ServerPhase = "downloading";
    let trackedRequests = 0;
    let finishedRequests = 0;
    const proxy = startCorsProxy(
      0,
      upstream.port!,
      new Set(["https://app.example"]),
      () => getUnavailableMessageForPhase(phase),
      {
        tag: "LLM",
        onRequest: () => {
          trackedRequests += 1;
          return () => {
            finishedRequests += 1;
          };
        },
      },
    );
    const base = `http://127.0.0.1:${proxy.port}`;
    try {
      const preflight = await fetch(`${base}/v1/models`, {
        method: "OPTIONS",
        headers: { Origin: "https://app.example" },
      });
      expect(preflight.status).toBe(204);
      expect(preflight.headers.get("x-gnt-local-ai")).toBe("LLM");
      expect(preflight.headers.get("access-control-allow-origin")).toBe(
        "https://app.example",
      );
      expect(
        preflight.headers.get("access-control-allow-private-network"),
      ).toBe("true");
      expect(preflight.headers.get("access-control-max-age")).toBe("600");
      expect(preflight.headers.get("cross-origin-resource-policy")).toBe(
        "cross-origin",
      );

      const health = await fetch(`${base}/health`);
      expect(health.status).toBe(200);
      expect(health.headers.get("x-gnt-local-ai")).toBe("LLM");
      expect(trackedRequests).toBe(0);

      const allowed = await fetch(`${base}/v1/models`, {
        headers: {
          Origin: "https://app.example",
          "Sec-Fetch-Site": "cross-site",
          "Sec-Fetch-Mode": "cors",
          "Keep-Alive": "timeout=5",
        },
      });
      expect(allowed.status).toBe(200);
      expect(allowed.headers.get("x-gnt-local-ai")).toBe("LLM");
      expect(allowed.headers.get("access-control-allow-origin")).toBe(
        "https://app.example",
      );
      expect(await allowed.json()).toEqual({
        origin: null,
        secFetchSite: null,
        secFetchMode: null,
        keepAlive: null,
      });
      expect(trackedRequests).toBe(0);
      expect(finishedRequests).toBe(0);

      const postAllowed = await fetch(`${base}/v1/chat/completions`, {
        method: "POST",
        headers: {
          Origin: "https://app.example",
          "content-type": "application/json",
        },
        body: "{}",
      });
      expect(postAllowed.status).toBe(200);
      await postAllowed.text();
      expect(trackedRequests).toBe(1);
      expect(finishedRequests).toBe(1);

      const noOrigin = await fetch(`${base}/v1/models`);
      expect(noOrigin.status).toBe(200);
      expect(noOrigin.headers.get("access-control-allow-origin")).toBeNull();

      const badOrigin = await fetch(`${base}/v1/models`, {
        headers: { Origin: "https://evil.example" },
      });
      expect(badOrigin.status).toBe(403);

      const crossSiteNoOrigin = await fetch(`${base}/v1/models`, {
        headers: { "Sec-Fetch-Site": "cross-site" },
      });
      expect(crossSiteNoOrigin.status).toBe(403);

      const badMethod = await fetch(`${base}/v1/models`, {
        method: "DELETE",
        headers: { Origin: "https://app.example" },
      });
      expect(badMethod.status).toBe(405);

      const ac = new AbortController();
      const hanging = fetch(`${base}/hang`, {
        headers: { Origin: "https://app.example" },
        signal: ac.signal,
      }).catch(() => null);
      await hangReached;
      ac.abort();
      await Promise.all([hanging, upstreamAborted]);

      await upstream.stop(true);
      const downloading = await fetch(`${base}/v1/models`, {
        headers: { Origin: "https://app.example" },
      });
      expect(downloading.status).toBe(503);
      expect(downloading.headers.get("x-gnt-local-ai")).toBe("LLM");
      expect(downloading.headers.get("access-control-allow-origin")).toBe(
        "https://app.example",
      );
      expect(await downloading.json()).toEqual({
        error: { message: "Downloading models…" },
      });

      phase = "restarting";
      const restarting = await fetch(`${base}/v1/models`, {
        headers: { Origin: "https://app.example" },
      });
      expect(restarting.status).toBe(503);
      expect(await restarting.json()).toEqual({
        error: { message: "Loading model…" },
      });
    } finally {
      await upstream.stop(true);
      await proxy.stop(true);
    }
  });

  test("builds tuned LLM/STT server args and enforces restart backoff and log detection", () => {
    const llmArgs = buildLlamaServerArgs({
      modelPath: "/models/gemma.gguf",
      port: 18080,
      ctxSize: "2048",
      disableThinking: true,
      swaFull: true,
      kvType: "f16",
      sleepIdleSeconds: 900,
      offline: true,
    });
    expect(llmArgs).toContain("-m");
    expect(llmArgs).toContain("/models/gemma.gguf");
    expect(llmArgs).not.toContain("-hf");
    expect(llmArgs).toContain("--no-webui");
    expect(llmArgs).toContain("--offline");
    expect(llmArgs).toContain("--swa-full");
    expect(llmArgs).toContain("--cache-ram");
    expect(llmArgs[llmArgs.indexOf("--cache-ram") + 1]).toBe("256");
    expect(llmArgs[llmArgs.indexOf("--cache-type-k") + 1]).toBe("f16");
    expect(llmArgs[llmArgs.indexOf("-ngl") + 1]).toBe("all");
    expect(llmArgs[llmArgs.indexOf("--sleep-idle-seconds") + 1]).toBe("900");
    const llmNoSleep = buildLlamaServerArgs({
      hfRepo: "org/model",
      port: 18080,
      ctxSize: "2048",
      sleepIdleSeconds: 0,
    });
    expect(llmNoSleep).not.toContain("--sleep-idle-seconds");

    const cohereArgs = buildSttServerArgs({
      port: 18081,
      ctxSize: "2048",
      modelPath: "/models/cohere.gguf",
      sleepIdleSeconds: 900,
      offline: true,
    });
    expect(cohereArgs).toContain("-m");
    expect(cohereArgs).toContain("/models/cohere.gguf");
    expect(cohereArgs).toContain("--no-webui");
    expect(cohereArgs).toContain("--offline");
    expect(cohereArgs[cohereArgs.indexOf("--cache-type-k") + 1]).toBe("q8_0");
    expect(cohereArgs[cohereArgs.indexOf("--cache-ram") + 1]).toBe("0");
    expect(cohereArgs[cohereArgs.indexOf("-ngl") + 1]).toBe("all");
    expect(cohereArgs[cohereArgs.indexOf("--sleep-idle-seconds") + 1]).toBe(
      "900",
    );
    expect(cohereArgs[cohereArgs.indexOf("--temp") + 1]).toBe("0");
    const cohereNoSleep = buildSttServerArgs({
      port: 18081,
      ctxSize: "2048",
      hfRepo: "ggml-org/cohere-transcribe-2.0-GGUF:Q8_0",
      sleepIdleSeconds: -1,
    });
    expect(cohereNoSleep).not.toContain("--sleep-idle-seconds");

    const gib = 1024 ** 3;
    expect(selectDefaultPresetForMemory(16 * gib)).toBe("light");
    expect(selectDefaultPresetForMemory(24 * gib)).toBe("balanced");
    expect(selectDefaultPresetForMemory(32 * gib)).toBe("best");
    expect(selectDefaultPresetForMemory(64 * gib)).toBe("best");
    expect(LOCAL_AI_PRESETS.balanced).toEqual({
      llmPreset: "gemma4-26b-a4b-q2",
      sttPreset: "cohere-transcribe-2.0",
    });

    const wiredBytes = parseMacVmStat(
      "Mach Virtual Memory Statistics: (page size of 16384 bytes)\nPages wired down:   180000.\n",
    );
    expect(wiredBytes).toBe(180_000 * 16_384);
    expect(parseMacVmStat("unparseable output")).toBeNull();
    expect(
      evaluateWiredHeadroom({
        wireLimitBytes: 19_585_050_869,
        currentWiredBytes: 3_200_000_000,
        estimatedAiGb: 11.4,
      }).level,
    ).toBe("ok");
    expect(
      evaluateWiredHeadroom({
        wireLimitBytes: 19_585_050_869,
        currentWiredBytes: 3_200_000_000,
        estimatedAiGb: 13.5,
      }).level,
    ).toBe("warn");
    expect(
      evaluateWiredHeadroom({
        wireLimitBytes: 19_585_050_869,
        currentWiredBytes: 3_200_000_000,
        estimatedAiGb: 16.7,
      }).level,
    ).toBe("critical");

    expect(
      detectDownloadLogLine(
        "common_download_file_single_online: downloading from https://huggingface.co/... to ...",
      ),
    ).toBe(true);
    expect(detectDownloadLogLine("main: model loaded")).toBe(false);
    expect(getUnavailableMessageForPhase("ready")).toBe(
      "Local server unavailable",
    );

    const history: number[] = [];
    expect(recordRestartAttempt(history, 1_000)).toEqual({
      allow: true,
      delayMs: 1_000,
    });
    expect(recordRestartAttempt(history, 5_000)).toEqual({
      allow: true,
      delayMs: 2_000,
    });
    expect(recordRestartAttempt(history, 10_000)).toEqual({
      allow: true,
      delayMs: 4_000,
    });
    expect(recordRestartAttempt(history, 20_000)).toEqual({
      allow: false,
      delayMs: 0,
    });
    // Once the first crash falls outside the 60 s window, recovery is allowed again.
    expect(recordRestartAttempt(history, 62_000)).toEqual({
      allow: true,
      delayMs: 4_000,
    });

    expect(parseLocalTtsEnabled(undefined)).toBe(true);
    expect(parseLocalTtsEnabled("1")).toBe(true);
    expect(parseLocalTtsEnabled("0")).toBe(false);
    expect(parseLocalTtsEnabled("false")).toBe(false);
    expect(validateLocalAiPorts(8080, 8081, 8082)).toBeNull();
    expect(validateLocalAiPorts(8080, 8081, null)).toBeNull();
    expect(validateLocalAiPorts(8080, 8080, 8082)).toContain("LLM_PORT");
    expect(validateLocalAiPorts(8080, 8081, 8081)).toContain("TTS_PORT");
    expect(TTS_GPU_WIRED_GB).toBe(0.45);
    expect(
      resolveTtsDevice({
        raw: "auto",
        macWired: {
          wireLimitBytes: 19_585_050_869,
          currentWiredBytes: 3_250_000_000,
        },
        baseAiGb: 13.7,
        hasKnownWeights: true,
      }),
    ).toBe("gpu");
    expect(
      resolveTtsDevice({
        raw: "auto",
        macWired: {
          wireLimitBytes: 19_585_050_869,
          currentWiredBytes: 3_700_000_000,
        },
        baseAiGb: 13.7,
        hasKnownWeights: true,
      }),
    ).toBe("cpu");
    expect(
      resolveTtsDevice({
        raw: "cpu",
        macWired: null,
        baseAiGb: 3.6,
        hasKnownWeights: true,
      }),
    ).toBe("cpu");
    expect(
      resolveTtsDevice({
        raw: "gpu",
        macWired: {
          wireLimitBytes: 19_585_050_869,
          currentWiredBytes: 5_000_000_000,
        },
        baseAiGb: 13.7,
        hasKnownWeights: true,
      }),
    ).toBe("gpu");
    expect(
      resolveTtsDevice({
        raw: "auto",
        macWired: null,
        baseAiGb: 3.6,
        hasKnownWeights: true,
      }),
    ).toBe("gpu");
  });

  test("parses local-ai CLI flags and enforces idle auto-exit monitor", async () => {
    expect(parseLocalAiCli([])).toEqual({ ok: true, options: {} });
    expect(parseLocalAiCli(["light"])).toEqual({
      ok: true,
      options: { preset: "light" },
    });
    expect(
      parseLocalAiCli([
        "--preset",
        "best",
        "--offline",
        "--no-tts",
        "--tts-cpu",
        "--idle-sleep",
        "10",
        "--idle-exit",
        "0",
        "-v",
      ]),
    ).toEqual({
      ok: true,
      options: {
        preset: "best",
        offline: true,
        noTts: true,
        ttsCpu: true,
        idleSleepSeconds: 600,
        idleExitSeconds: 0,
        verbose: true,
      },
    });
    expect(parseLocalAiCli(["--help"])).toEqual({
      ok: true,
      options: { help: true },
    });
    for (const badArgs of [
      ["unknown"],
      ["light", "best"],
      ["light", "--preset", "best"],
      ["--idle-exit", "-1"],
      ["--idle-sleep", "1.5"],
      ["--bogus"],
    ]) {
      expect(parseLocalAiCli(badArgs).ok).toBe(false);
    }

    let fired = 0;
    const monitor = createIdleMonitor({
      timeoutMs: 25,
      onIdle: () => {
        fired += 1;
      },
    });
    await Bun.sleep(40);
    expect(fired).toBe(0);
    monitor.arm();
    const endReq = monitor.beginRequest();
    await Bun.sleep(40);
    expect(fired).toBe(0);
    endReq();
    await Bun.sleep(45);
    expect(fired).toBe(1);

    let stoppedFired = 0;
    const cancelled = createIdleMonitor({
      timeoutMs: 25,
      onIdle: () => {
        stoppedFired += 1;
      },
    });
    cancelled.arm();
    cancelled.stop();
    await Bun.sleep(40);
    expect(stoppedFired).toBe(0);
  });

  test("formats per-server startup rows and manages TTY cursor/log lifecycle", () => {
    expect(
      formatStartupStatusRow(
        { tag: "LLM", port: 8080, phase: "loading", elapsedMs: 3_420 },
        0,
        80,
      ),
    ).toBe("[LLM] Loading…     ⠋ 3.4s");
    expect(
      formatStartupStatusRow(
        { tag: "STT", port: 8081, phase: "downloading", elapsedMs: 1_200 },
        1,
        80,
      ),
    ).toBe("[STT] Downloading… ⠙ 1.2s");
    expect(
      formatStartupStatusRow(
        {
          tag: "TTS",
          port: 8082,
          phase: "ready",
          elapsedMs: 900,
          readyMs: 740,
        },
        2,
        80,
      ),
    ).toBe("[TTS] Ready (:8082, 0.7s)");
    expect(
      formatStartupStatusRow(
        {
          tag: "TTS",
          port: 8082,
          phase: "stopped",
          elapsedMs: 500,
          failed: true,
        },
        0,
        80,
      ),
    ).toBe("[TTS] Failed");
    expect(
      formatStartupStatusRow(
        { tag: "LLM", port: 8080, phase: "downloading", elapsedMs: 12_340 },
        0,
        14,
      ).length,
    ).toBe(14);

    const events: string[] = [];
    let clock = 1_000;
    const renderer = createStartupProgressRenderer(
      [
        { tag: "LLM", port: 8080 },
        { tag: "TTS", port: 8082 },
      ],
      {
        write: (chunk) => {
          events.push(chunk);
        },
        getColumns: () => 80,
        now: () => clock,
        intervalMs: 60_000,
      },
    );
    expect(renderer.isActive()).toBe(false);
    renderer.start();
    expect(renderer.isActive()).toBe(true);
    expect(events[0]).toBe("\x1b[?25l");

    clock = 1_700;
    renderer.logAbove(() => {
      events.push("WARN");
    });
    const warnIdx = events.indexOf("WARN");
    expect(events[warnIdx - 1]).toBe("\x1b[2A\r\x1b[J");
    expect(events[warnIdx + 1]).toContain("[LLM] Loading…");

    renderer.setFailed("TTS");
    expect(renderer.isActive()).toBe(true);
    renderer.setPhase("LLM", "downloading");
    clock = 3_500;
    renderer.setReady("LLM", 2_500);
    expect(renderer.isActive()).toBe(false);

    const out = events.join("");
    expect(out).toContain("[LLM] Downloading…");
    expect(out).toContain("[LLM] Ready (:8080, 2.5s)");
    expect(out).toContain("[TTS] Failed");
    expect(out.split("\x1b[?25h").length - 1).toBe(1);

    renderer.finish();
    expect(events.join("").split("\x1b[?25h").length - 1).toBe(1);
  });

  test("formats callout boxes, startup banner sections, and indented colorized rows", () => {
    const box = formatCalloutBox(
      "Warning",
      [
        "Low macOS wired headroom (2.9 / 19.6 GB used). ~14.1 GB AI leaves ~2.5 GB.",
        "https://example.com/very-long-unbroken-token-that-must-wrap-cleanly",
      ],
      { tone: "warn", maxWidth: 44 },
    );
    const boxLines = box.split("\n");
    expect(boxLines[0]).toContain("╭─ Warning ");
    expect(boxLines[0].endsWith("╮")).toBe(true);
    expect(boxLines[boxLines.length - 1].startsWith("╰")).toBe(true);
    expect(boxLines[boxLines.length - 1].endsWith("╯")).toBe(true);
    expect(boxLines.every((line) => Bun.stringWidth(line) === 44)).toBe(true);

    const narrowBox = formatCalloutBox("CRITICAL", ["Stop"], {
      tone: "critical",
      maxWidth: 10,
    });
    const narrowLines = narrowBox.split("\n");
    expect(narrowLines.every((line) => Bun.stringWidth(line) === 24)).toBe(
      true,
    );

    const banner = formatStartupBanner({
      profileLabel: "balanced (auto)",
      idleLabel: "sleep 45m · auto-exit 90m",
      modeTags: ["offline"],
      llm: {
        port: 8080,
        preset: "gemma4-26b-a4b-q2",
        model: "unsloth/gemma-4-26B-A4B-it-GGUF:UD-Q2_K_XL",
        ctxSize: "2048",
        kvType: "q8_0",
      },
      stt: {
        port: 8081,
        preset: "cohere-transcribe-2.0",
        model: "ggml-org/cohere-transcribe-2.0-GGUF:Q8_0",
      },
      tts: { enabled: true, port: 8082, deviceLabel: "hybrid WebGPU" },
      wired: {
        summary: "16.6 GB free / 19.6 GB limit (~14.1 GB AI",
        projectedLabel: "~2.5 GB left",
        level: "warn",
      },
      allowedOrigins: [
        "https://good-news-translator.juyoung-m-yoo.workers.dev",
        "http://localhost:8787",
      ],
    });
    expect(banner.header).toContain(
      "Local AI  balanced (auto) · sleep 45m · auto-exit 90m · offline",
    );
    const servicesIdx = banner.details.indexOf("Services\n");
    const memoryIdx = banner.details.indexOf("\n\nMemory & Access\n");
    expect(servicesIdx).toBe(0);
    expect(memoryIdx).toBeGreaterThan(servicesIdx);
    expect(banner.details).toContain(
      "  LLM  http://localhost:8080/v1  (gemma4-26b-a4b-q2)\n       unsloth/gemma-4-26B-A4B-it-GGUF:UD-Q2_K_XL · ctx 2048 · kv q8_0",
    );
    expect(banner.details).toContain(
      "  Allowed origins  https://good-news-translator.juyoung-m-yoo.workers.dev\n                   http://localhost:8787",
    );

    const noTtsBanner = formatStartupBanner({
      profileLabel: "light",
      idleLabel: "no idle timeout",
      modeTags: [],
      llm: {
        port: 8080,
        preset: "qwen3-4b",
        model: "unsloth/Qwen3-4B-Instruct-2507-GGUF:Q4_K_M",
        ctxSize: "2048",
        kvType: "q8_0",
      },
      stt: {
        port: 8081,
        preset: "cohere-transcribe-2.0-nano",
        model: "ggml-org/cohere-transcribe-2.0-nano-GGUF:Q8_0",
      },
      tts: { enabled: false },
      wired: null,
      allowedOrigins: ["http://localhost:8787"],
    });
    expect(noTtsBanner.details).toContain("  TTS  disabled (--no-tts)");
    expect(noTtsBanner.details).toContain("\n\nAccess\n");
    expect(noTtsBanner.details).not.toContain("Memory & Access");

    const seenPlain: string[] = [];
    const chunks: string[] = [];
    const styledRenderer = createStartupProgressRenderer(
      [{ tag: "LLM", port: 8080 }],
      {
        write: (chunk) => {
          chunks.push(chunk);
        },
        getColumns: () => 23,
        intervalMs: 60_000,
        indent: "  ",
        colorize: (_row, line) => {
          seenPlain.push(line);
          return `<${line}>`;
        },
      },
    );
    styledRenderer.start();
    styledRenderer.finish();
    // 23 - 1 - indent(2) = 20 plain chars passed to colorize before ANSI wrapping.
    expect(seenPlain[0].length).toBe(20);
    expect(chunks.join("")).toContain(`  <${seenPlain[0]}>`);
  });

  test("parses --interactive flag, formats preset picker, and resolves picker keys", () => {
    expect(parseLocalAiCli(["-i"])).toEqual({
      ok: true,
      options: { interactive: true },
    });
    expect(parseLocalAiCli(["--interactive", "--no-tts"])).toEqual({
      ok: true,
      options: { interactive: true, noTts: true },
    });
    expect(parseLocalAiCli(["light", "--interactive"]).ok).toBe(false);
    expect(parseLocalAiCli(["--preset", "balanced", "-i"]).ok).toBe(false);

    const picker = formatPresetPicker(1, "balanced", 24 * 1024 ** 3);
    expect(picker).toContain("Select preset");
    expect(picker).toContain("24 GiB");
    expect(picker).toContain("❯ 2. balanced  24 GB    (recommended)");
    expect(picker).toContain("qwen3-4b + cohere-transcribe-2.0-nano (~3.6 GB)");
    expect(picker).toContain(
      "gemma4-26b-a4b-q2 + cohere-transcribe-2.0 (~13.7 GB)",
    );
    expect(picker).toContain(
      "gemma4-26b-a4b + cohere-transcribe-2.0 (~16.7 GB)",
    );

    expect(resolvePresetPickerKey("\x1b[A", 0, 3)).toEqual({
      type: "move",
      index: 2,
    });
    expect(resolvePresetPickerKey("\x1b[B", 2, 3)).toEqual({
      type: "move",
      index: 0,
    });
    expect(resolvePresetPickerKey("j", 0, 3)).toEqual({
      type: "move",
      index: 1,
    });
    expect(resolvePresetPickerKey("3", 0, 3)).toEqual({
      type: "move",
      index: 2,
    });
    expect(resolvePresetPickerKey("9", 0, 3)).toBeNull();
    expect(resolvePresetPickerKey("\r", 1, 3)).toEqual({
      type: "confirm",
      index: 1,
    });
    expect(resolvePresetPickerKey("\x1b", 1, 3)).toEqual({
      type: "cancel",
      exitCode: 0,
    });
    expect(resolvePresetPickerKey("\x03", 1, 3)).toEqual({
      type: "cancel",
      exitCode: 130,
    });
  });
});
