import { Database } from "bun:sqlite";
import { afterEach, describe, expect, mock, test } from "bun:test";
import {
  type ServerPhase,
  buildLlamaServerArgs,
  buildSttServerArgs,
  detectDownloadLogLine,
  getUnavailableMessageForPhase,
  recordRestartAttempt,
  startCorsProxy,
} from "../scripts/local-ai.ts";
import {
  MAX_SEGMENTS,
  PING_FRAME,
  PONG_FRAME,
  ROOM_TTL_MS,
  WS_PROTOCOL,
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
          if (params.length === 0 && query.includes(";")) {
            db.run(query);
            return { toArray: () => [] };
          }
          const rows = db.query(query).all(...(params as []));
          return { toArray: () => rows };
        },
      },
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
    const url = `https://room.internal/ws/sunday${role === "host" ? "?role=host" : ""}`;
    const res = await room.fetch(new Request(url, { headers }));
    return { res, ws: res.status === 101 ? lastServer : null };
  }

  return {
    room,
    db,
    connect,
    getAlarm: () => alarmAt,
    getAutoResponse: () => autoResponse,
    backdateActivity: (ts: number) => {
      db.query("UPDATE meta SET last_activity_at = ? WHERE id = 1").run(ts);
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
const originalFetch = globalThis.fetch;

afterEach(() => {
  activeHarness?.restore();
  activeHarness = null;
  globalThis.fetch = originalFetch;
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
  test("serves health check and falls back to static assets", async () => {
    const env = createMockEnv();
    const health = await worker.fetch(
      new Request("https://example.test/api/health"),
      env,
    );
    expect(health.status).toBe(200);
    expect(await health.json()).toEqual({ ok: true });

    const asset = await worker.fetch(
      new Request("https://example.test/r/sunday"),
      env,
    );
    expect(await asset.text()).toBe("asset-ok");
  });

  test("validates room creation and enforces optional HOST_PASSCODE", async () => {
    const env = createMockEnv({ HOST_PASSCODE: "booth-secret" });

    const badRoom = await worker.fetch(
      new Request("https://example.test/api/rooms", {
        method: "POST",
        body: JSON.stringify({ roomId: "X", passcode: "booth-secret" }),
      }),
      env,
    );
    expect(badRoom.status).toBe(400);

    const wrongPass = await worker.fetch(
      new Request("https://example.test/api/rooms", {
        method: "POST",
        body: JSON.stringify({ roomId: "sunday", passcode: "wrong" }),
      }),
      env,
    );
    expect(wrongPass.status).toBe(403);

    const ok = await worker.fetch(
      new Request("https://example.test/api/rooms", {
        method: "POST",
        body: JSON.stringify({ roomId: "sunday", passcode: "booth-secret" }),
      }),
      env,
    );
    expect(ok.status).toBe(200);
    expect(ok.headers.get("cache-control")).toBe("no-store");
    const body: unknown = await ok.json();
    expect(body).toMatchObject({ roomId: "sunday" });
    expect((body as { tokenHash: string }).tokenHash).toHaveLength(64);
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

  test("validates GET and DELETE /api/rooms/:roomId", async () => {
    const token = await hashHostToken("sunday", "pass");
    const env = createMockEnv();

    const badGet = await worker.fetch(
      new Request("https://example.test/api/rooms/BAD/ROOM"),
      env,
    );
    expect(badGet.status).toBe(400);

    const okGet = await worker.fetch(
      new Request("https://example.test/api/rooms/sunday", {
        headers: { "x-host-token": token },
      }),
      env,
    );
    expect(okGet.status).toBe(200);

    const badDeleteRoom = await worker.fetch(
      new Request("https://example.test/api/rooms/X", {
        method: "DELETE",
        headers: { "x-host-token": token },
      }),
      env,
    );
    expect(badDeleteRoom.status).toBe(400);

    const unauthDelete = await worker.fetch(
      new Request("https://example.test/api/rooms/sunday", {
        method: "DELETE",
      }),
      env,
    );
    expect(unauthDelete.status).toBe(403);

    const okDelete = await worker.fetch(
      new Request("https://example.test/api/rooms/sunday", {
        method: "DELETE",
        headers: { "x-host-token": token },
      }),
      env,
    );
    expect(okDelete.status).toBe(200);
  });

  test("rejects invalid websocket room slugs", async () => {
    const env = createMockEnv();
    const res = await worker.fetch(
      new Request("https://example.test/ws/BAD/ROOM"),
      env,
    );
    expect(res.status).toBe(400);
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
  test("enforces host auth, read-only listeners, and deduplicates published segments", async () => {
    activeHarness = createRoomHarness();
    const { room, connect } = activeHarness;
    const tokenA = await hashHostToken("sunday", "pass-a");

    const claim = await room.fetch(
      new Request("https://room.internal/claim", {
        method: "POST",
        headers: { "x-room-id": "sunday", "content-type": "application/json" },
        body: JSON.stringify({ tokenHash: tokenA }),
      }),
    );
    expect(claim.status).toBe(200);

    const badHost = await connect("host", await hashHostToken("sunday", "bad"));
    expect(badHost.res.status).toBe(403);

    const host = await connect("host", tokenA);
    const listener = await connect("listener");
    expect(host.ws).not.toBeNull();
    expect(listener.ws).not.toBeNull();
    if (!host.ws || !listener.ws) return;

    await room.webSocketMessage(
      listener.ws as unknown as WebSocket,
      JSON.stringify({ type: "start" }),
    );
    expect(JSON.parse(listener.ws.sent.at(-1) as string)).toMatchObject({
      type: "error",
      code: "read_only",
    });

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
    expect(host.ws.sent).toHaveLength(hostSentBeforeInterim); // not echoed back
    expect(JSON.parse(listener.ws.sent.at(-1) as string)).toMatchObject({
      type: "interim",
      sourceText: "안녕하세요",
    });

    const publishFrame = JSON.stringify({
      type: "publish",
      id: "seg-1",
      srcLang: "ko",
      tgtLang: "en",
      sourceText: "은혜와 평강",
      translatedText: "Grace and peace",
    });
    const sentBeforeDup = listener.ws.sent.length;
    await room.webSocketMessage(host.ws as unknown as WebSocket, publishFrame);
    const afterFirst = listener.ws.sent.length;
    expect(afterFirst).toBe(sentBeforeDup + 2); // status:true + segment

    await room.webSocketMessage(host.ws as unknown as WebSocket, publishFrame);
    expect(listener.ws.sent.length).toBe(afterFirst); // duplicate not rebroadcast

    room.webSocketError(listener.ws as unknown as WebSocket);
    expect(JSON.parse(host.ws.sent.at(-1) as string)).toEqual({
      type: "presence",
      listenerCount: 0,
    });
    listener.ws.close(1006, "dropped");
  });

  test("preserves active host past TTL, kicks stale host on reclaim, and cleans up on alarm", async () => {
    activeHarness = createRoomHarness();
    const { room, connect, backdateActivity, getAlarm } = activeHarness;
    const tokenA = await hashHostToken("sunday", "pass-a");
    const tokenB = await hashHostToken("sunday", "pass-b");

    await room.fetch(
      new Request("https://room.internal/claim", {
        method: "POST",
        headers: { "x-room-id": "sunday", "content-type": "application/json" },
        body: JSON.stringify({ tokenHash: tokenA }),
      }),
    );
    const hostA = await connect("host", tokenA);
    const listener = await connect("listener");
    if (!hostA.ws || !listener.ws) return;

    await room.webSocketMessage(
      hostA.ws as unknown as WebSocket,
      JSON.stringify({
        type: "publish",
        id: "seg-keep",
        srcLang: "ko",
        tgtLang: "en",
        sourceText: "아멘",
        translatedText: "Amen",
      }),
    );

    backdateActivity(Date.now() - ROOM_TTL_MS - 1_000);
    const listener2 = await connect("listener");
    expect(listener2.ws).not.toBeNull();
    const snap2 = JSON.parse(listener2.ws!.sent[0] as string) as {
      live: boolean;
      segments: unknown[];
    };
    expect(snap2.live).toBe(true);
    expect(snap2.segments).toHaveLength(1);

    const reclaim = await room.fetch(
      new Request("https://room.internal/claim", {
        method: "POST",
        headers: { "x-room-id": "sunday", "content-type": "application/json" },
        body: JSON.stringify({ tokenHash: tokenB }),
      }),
    );
    expect(reclaim.status).toBe(200);
    expect(hostA.ws.closedWith).toEqual({
      code: 4001,
      reason: "Room reclaimed",
    });
    expect(
      listener.ws.sent.some(
        (raw) => typeof raw === "string" && raw.includes('"type":"cleared"'),
      ),
    ).toBe(true);
    expect(
      listener.ws.sent.some(
        (raw) =>
          typeof raw === "string" &&
          raw.includes('"type":"status"') &&
          raw.includes('"live":false'),
      ),
    ).toBe(true);

    // Close remaining listeners and verify alarm clears room state once expired.
    listener.ws.close(1000, "bye");
    listener2.ws!.close(1000, "bye");
    backdateActivity(Date.now() - ROOM_TTL_MS - 1_000);
    expect(getAlarm()).not.toBeNull();
    await room.alarm();
    const postAlarm = await connect("listener");
    const postSnap = JSON.parse(postAlarm.ws!.sent[0] as string) as {
      live: boolean;
      segments: unknown[];
    };
    expect(postSnap.live).toBe(false);
    expect(postSnap.segments).toHaveLength(0);
  });

  test("registers ping auto-response and trims SQLite to MAX_SEGMENTS", async () => {
    activeHarness = createRoomHarness();
    const { room, db, connect, getAutoResponse } = activeHarness;
    expect(getAutoResponse()).toEqual({ req: PING_FRAME, resp: PONG_FRAME });

    const tokenA = await hashHostToken("sunday", "pass-a");
    await room.fetch(
      new Request("https://room.internal/claim", {
        method: "POST",
        headers: { "x-room-id": "sunday", "content-type": "application/json" },
        body: JSON.stringify({ tokenHash: tokenA }),
      }),
    );

    const host = await connect("host", tokenA);
    if (!host.ws) return;
    for (let i = 1; i <= MAX_SEGMENTS + 2; i++) {
      await room.webSocketMessage(
        host.ws as unknown as WebSocket,
        JSON.stringify({
          type: "publish",
          id: `seg-${i}`,
          srcLang: "ko",
          tgtLang: "en",
          sourceText: `문장 ${i}`,
          translatedText: `Line ${i}`,
        }),
      );
    }
    const row = db
      .query("SELECT COUNT(*) as count, MIN(seq) as minSeq FROM segments")
      .get() as { count: number; minSeq: number };
    expect(row.count).toBe(MAX_SEGMENTS);
    expect(row.minSeq).toBe(3);
  });

  test("reports room status without writing empty rows and deletes rooms safely", async () => {
    activeHarness = createRoomHarness();
    const { room, db, connect, getAlarm, backdateActivity } = activeHarness;
    const tokenA = await hashHostToken("sunday", "pass-a");
    const tokenB = await hashHostToken("sunday", "pass-b");

    const emptyStatus = await room.fetch(
      new Request("https://room.internal/status", {
        headers: { "x-room-id": "sunday" },
      }),
    );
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
    const metaCount = db.query("SELECT COUNT(*) as count FROM meta").get() as {
      count: number;
    };
    expect(metaCount.count).toBe(0);

    await room.fetch(
      new Request("https://room.internal/claim", {
        method: "POST",
        headers: { "x-room-id": "sunday", "content-type": "application/json" },
        body: JSON.stringify({ tokenHash: tokenA }),
      }),
    );
    const host = await connect("host", tokenA);
    const listener = await connect("listener");
    if (!host.ws || !listener.ws) return;

    await room.webSocketMessage(
      host.ws as unknown as WebSocket,
      JSON.stringify({
        type: "publish",
        id: "seg-del",
        srcLang: "ko",
        tgtLang: "en",
        sourceText: "평강",
        translatedText: "Peace",
      }),
    );

    const hostStatus: unknown = await (
      await room.fetch(
        new Request("https://room.internal/status", {
          headers: { "x-room-id": "sunday", "x-host-token": tokenA },
        }),
      )
    ).json();
    expect(hostStatus).toMatchObject({
      roomId: "sunday",
      hosted: true,
      live: true,
      listenerCount: 1,
      segmentCount: 1,
      isHost: true,
    });
    expect((hostStatus as { createdAt: number }).createdAt).toBeGreaterThan(0);

    const otherStatus: unknown = await (
      await room.fetch(
        new Request("https://room.internal/status", {
          headers: { "x-room-id": "sunday", "x-host-token": tokenB },
        }),
      )
    ).json();
    expect(otherStatus).toMatchObject({ hosted: true, isHost: false });

    const wrongDelete = await room.fetch(
      new Request("https://room.internal/delete", {
        method: "DELETE",
        headers: { "x-room-id": "sunday", "x-host-token": tokenB },
      }),
    );
    expect(wrongDelete.status).toBe(403);
    expect(host.ws.closedWith).toBeNull();

    const okDelete = await room.fetch(
      new Request("https://room.internal/delete", {
        method: "DELETE",
        headers: { "x-room-id": "sunday", "x-host-token": tokenA },
      }),
    );
    expect(okDelete.status).toBe(200);
    expect(okDelete.headers.get("cache-control")).toBe("no-store");
    expect(host.ws.closedWith).toEqual({
      code: 4001,
      reason: "Room deleted",
    });
    expect(getAlarm()).toBeNull();
    expect(
      listener.ws.sent.some(
        (raw) =>
          typeof raw === "string" &&
          raw.includes('"type":"status"') &&
          raw.includes('"live":false'),
      ),
    ).toBe(true);
    expect(
      listener.ws.sent.some(
        (raw) => typeof raw === "string" && raw.includes('"type":"cleared"'),
      ),
    ).toBe(true);

    const repeatDelete = await room.fetch(
      new Request("https://room.internal/delete", {
        method: "DELETE",
        headers: { "x-room-id": "sunday", "x-host-token": tokenA },
      }),
    );
    expect(repeatDelete.status).toBe(404);

    // Reclaim, close host, and expire past TTL; status and delete reflect expiry.
    await room.fetch(
      new Request("https://room.internal/claim", {
        method: "POST",
        headers: { "x-room-id": "sunday", "content-type": "application/json" },
        body: JSON.stringify({ tokenHash: tokenA }),
      }),
    );
    backdateActivity(Date.now() - ROOM_TTL_MS - 1_000);
    const expiredStatus: unknown = await (
      await room.fetch(
        new Request("https://room.internal/status", {
          headers: { "x-room-id": "sunday", "x-host-token": tokenA },
        }),
      )
    ).json();
    expect(expiredStatus).toMatchObject({ hosted: false, isHost: false });
    const afterExpiryMeta = db
      .query("SELECT COUNT(*) as count FROM meta")
      .get() as { count: number };
    expect(afterExpiryMeta.count).toBe(0);
    expect(getAlarm()).toBeNull();
  });
  test("rejects binary WebSocket frames without persisting to SQLite", async () => {
    activeHarness = createRoomHarness();
    const { room, db, connect } = activeHarness;
    const tokenA = await hashHostToken("sunday", "pass-a");

    await room.fetch(
      new Request("https://room.internal/claim", {
        method: "POST",
        headers: { "x-room-id": "sunday", "content-type": "application/json" },
        body: JSON.stringify({ tokenHash: tokenA }),
      }),
    );
    const host = await connect("host", tokenA);
    const listener = await connect("listener");
    if (!host.ws || !listener.ws) return;

    await room.webSocketMessage(
      host.ws as unknown as WebSocket,
      new ArrayBuffer(12),
    );
    expect(JSON.parse(host.ws.sent.at(-1) as string)).toMatchObject({
      type: "error",
      code: "invalid_message",
    });

    await room.webSocketMessage(
      listener.ws as unknown as WebSocket,
      new ArrayBuffer(12),
    );
    expect(JSON.parse(listener.ws.sent.at(-1) as string)).toMatchObject({
      type: "error",
      code: "invalid_message",
    });

    const segCount = db
      .query("SELECT COUNT(*) as count FROM segments")
      .get() as { count: number };
    expect(segCount.count).toBe(0);
  });

  test("does not write empty meta rows for unhosted listeners and expires rooms with lingering listeners on alarm", async () => {
    activeHarness = createRoomHarness();
    const { room, db, connect, backdateActivity } = activeHarness;

    const earlyListener = await connect("listener");
    expect(earlyListener.ws).not.toBeNull();
    const metaCount = db.query("SELECT COUNT(*) as count FROM meta").get() as {
      count: number;
    };
    expect(metaCount.count).toBe(0);

    const token = await hashHostToken("sunday", "pass-a");
    await room.fetch(
      new Request("https://room.internal/claim", {
        method: "POST",
        headers: { "x-room-id": "sunday", "content-type": "application/json" },
        body: JSON.stringify({ tokenHash: token }),
      }),
    );
    const host = await connect("host", token);
    if (!host.ws || !earlyListener.ws) return;
    await room.webSocketMessage(
      host.ws as unknown as WebSocket,
      JSON.stringify({
        type: "publish",
        id: "seg-expire",
        srcLang: "ko",
        tgtLang: "en",
        sourceText: "은혜",
        translatedText: "Grace",
      }),
    );
    // Non-expired alarm with no host connected reschedules from lastActivityAt (not now).
    const halfTtlAgo = Date.now() - Math.floor(ROOM_TTL_MS / 2);
    host.ws.close(1000, "done");
    backdateActivity(halfTtlAgo);
    await room.alarm();
    expect(activeHarness.getAlarm()).toBe(halfTtlAgo + ROOM_TTL_MS);

    backdateActivity(Date.now() - ROOM_TTL_MS - 1_000);
    await room.alarm();
    const afterMeta = db.query("SELECT COUNT(*) as count FROM meta").get() as {
      count: number;
    };
    const afterSegs = db
      .query("SELECT COUNT(*) as count FROM segments")
      .get() as { count: number };
    expect(afterMeta.count).toBe(0);
    expect(afterSegs.count).toBe(0);
    expect(
      earlyListener.ws.sent.some(
        (raw) =>
          typeof raw === "string" &&
          raw.includes('"type":"status"') &&
          raw.includes('"live":false'),
      ),
    ).toBe(true);
    expect(
      earlyListener.ws.sent.some(
        (raw) => typeof raw === "string" && raw.includes('"type":"cleared"'),
      ),
    ).toBe(true);
  });

  test("rejects stale host WS frames after delete or reclaim without writing zombie rows", async () => {
    activeHarness = createRoomHarness();
    const { room, db, connect, backdateActivity } = activeHarness;
    const tokenA = await hashHostToken("sunday", "pass-a");
    const tokenB = await hashHostToken("sunday", "pass-b");

    await room.fetch(
      new Request("https://room.internal/claim", {
        method: "POST",
        headers: { "x-room-id": "sunday", "content-type": "application/json" },
        body: JSON.stringify({ tokenHash: tokenA }),
      }),
    );
    const hostA = await connect("host", tokenA);
    if (!hostA.ws) return;

    await room.fetch(
      new Request("https://room.internal/delete", {
        method: "DELETE",
        headers: { "x-room-id": "sunday", "x-host-token": tokenA },
      }),
    );

    // Late in-flight frame from deleted host must not resurrect meta or segments.
    await room.webSocketMessage(
      hostA.ws as unknown as WebSocket,
      JSON.stringify({
        type: "publish",
        id: "seg-zombie",
        srcLang: "ko",
        tgtLang: "en",
        sourceText: "유령",
        translatedText: "Ghost",
      }),
    );
    expect(JSON.parse(hostA.ws.sent.at(-1) as string)).toMatchObject({
      type: "error",
      code: "unauthorized",
    });
    expect(
      (
        db.query("SELECT COUNT(*) as count FROM meta").get() as {
          count: number;
        }
      ).count,
    ).toBe(0);
    expect(
      (
        db.query("SELECT COUNT(*) as count FROM segments").get() as {
          count: number;
        }
      ).count,
    ).toBe(0);

    // Reclaim by host B after TTL; stale host A socket must not write into host B's room.
    await room.fetch(
      new Request("https://room.internal/claim", {
        method: "POST",
        headers: { "x-room-id": "sunday", "content-type": "application/json" },
        body: JSON.stringify({ tokenHash: tokenA }),
      }),
    );
    const staleHostA = await connect("host", tokenA);
    if (!staleHostA.ws) return;
    backdateActivity(Date.now() - ROOM_TTL_MS - 1_000);
    await room.fetch(
      new Request("https://room.internal/claim", {
        method: "POST",
        headers: { "x-room-id": "sunday", "content-type": "application/json" },
        body: JSON.stringify({ tokenHash: tokenB }),
      }),
    );
    await room.webSocketMessage(
      staleHostA.ws as unknown as WebSocket,
      JSON.stringify({ type: "start" }),
    );
    expect(JSON.parse(staleHostA.ws.sent.at(-1) as string)).toMatchObject({
      type: "error",
      code: "unauthorized",
    });
    const statusRes = await room.fetch(
      new Request("https://room.internal/status", {
        headers: { "x-room-id": "sunday", "x-host-token": tokenB },
      }),
    );
    const status = await statusRes.json<{ live: boolean; isHost: boolean }>();
    expect(status.live).toBe(false);
    expect(status.isHost).toBe(true);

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
});

describe("local-ai launcher and CORS proxy", () => {
  test("enforces Origin/Sec-Fetch-Site allowlist, PNA preflight Max-Age, method limits, header stripping, and dynamic 503 phase", async () => {
    const upstream = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch(req) {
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
    const proxy = startCorsProxy(
      0,
      upstream.port!,
      new Set(["https://app.example"]),
      () => getUnavailableMessageForPhase(phase),
    );
    const base = `http://127.0.0.1:${proxy.port}`;
    try {
      const preflight = await fetch(`${base}/v1/models`, {
        method: "OPTIONS",
        headers: { Origin: "https://app.example" },
      });
      expect(preflight.status).toBe(204);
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

      const allowed = await fetch(`${base}/v1/models`, {
        headers: {
          Origin: "https://app.example",
          "Sec-Fetch-Site": "cross-site",
          "Sec-Fetch-Mode": "cors",
          "Keep-Alive": "timeout=5",
        },
      });
      expect(allowed.status).toBe(200);
      expect(allowed.headers.get("access-control-allow-origin")).toBe(
        "https://app.example",
      );
      expect(await allowed.json()).toEqual({
        origin: null,
        secFetchSite: null,
        secFetchMode: null,
        keepAlive: null,
      });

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

      await upstream.stop(true);
      const downloading = await fetch(`${base}/v1/models`, {
        headers: { Origin: "https://app.example" },
      });
      expect(downloading.status).toBe(503);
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

    const cohereArgs = buildSttServerArgs({
      engine: "llama",
      port: 18081,
      ctxSize: "2048",
      modelPath: "/models/cohere.gguf",
      offline: true,
    });
    expect(cohereArgs).toContain("-m");
    expect(cohereArgs).toContain("/models/cohere.gguf");
    expect(cohereArgs).toContain("--no-webui");
    expect(cohereArgs).toContain("--offline");
    expect(cohereArgs[cohereArgs.indexOf("--cache-type-k") + 1]).toBe("q8_0");
    expect(cohereArgs[cohereArgs.indexOf("--cache-ram") + 1]).toBe("0");
    expect(cohereArgs[cohereArgs.indexOf("-ngl") + 1]).toBe("all");
    expect(cohereArgs[cohereArgs.indexOf("--temp") + 1]).toBe("0");

    const whisperArgs = buildSttServerArgs({
      engine: "whisper",
      port: 18081,
      modelPath: "/cache/whisper.bin",
      vadModelPath: "/cache/vad.bin",
    });
    expect(whisperArgs).toContain("--vad");
    expect(whisperArgs[whisperArgs.indexOf("--vad-model") + 1]).toBe(
      "/cache/vad.bin",
    );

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
  });
});
