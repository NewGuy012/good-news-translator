import { Database } from "bun:sqlite";
import { afterEach, describe, expect, mock, test } from "bun:test";
import {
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
  sent: string[];
  closedWith: { code?: number; reason?: string } | null;
  tags: string[];
  attachment: unknown;
  send(data: string): void;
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

  const ctx = {
    blockConcurrencyWhile: <T>(fn: () => Promise<T>) => fn(),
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
      setAlarm: async (ts: number) => {
        alarmAt = ts;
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
    },
  };
}

let activeHarness: ReturnType<typeof createRoomHarness> | null = null;

afterEach(() => {
  activeHarness?.restore();
  activeHarness = null;
});

function createMockEnv(hostPasscode?: string): WorkerEnv {
  const stub = {
    fetch: async () => Response.json({ ok: true }),
  };
  return {
    HOST_PASSCODE: hostPasscode,
    ROOM: {
      idFromName: (name: string) => name,
      get: () => stub,
    },
    ASSETS: {
      fetch: async () => new Response("asset-ok", { status: 200 }),
    },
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
    const env = createMockEnv("booth-secret");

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
    const body = (await ok.json()) as { roomId: string; tokenHash: string };
    expect(body.roomId).toBe("sunday");
    expect(body.tokenHash).toHaveLength(64);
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
    expect(JSON.parse(listener.ws.sent.at(-1)!)).toMatchObject({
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
    expect(JSON.parse(listener.ws.sent.at(-1)!)).toMatchObject({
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

    await room.webSocketError(listener.ws as unknown as WebSocket);
    expect(JSON.parse(host.ws.sent.at(-1)!)).toEqual({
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
    const snap2 = JSON.parse(listener2.ws!.sent[0]) as {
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
      listener.ws.sent.some((raw) => raw.includes('"type":"cleared"')),
    ).toBe(true);
    expect(
      listener.ws.sent.some(
        (raw) =>
          raw.includes('"type":"status"') && raw.includes('"live":false'),
      ),
    ).toBe(true);

    // Close remaining listeners and verify alarm clears room state once expired.
    listener.ws.close(1000, "bye");
    listener2.ws!.close(1000, "bye");
    backdateActivity(Date.now() - ROOM_TTL_MS - 1_000);
    expect(getAlarm()).not.toBeNull();
    await room.alarm();
    const postAlarm = await connect("listener");
    const postSnap = JSON.parse(postAlarm.ws!.sent[0]) as {
      live: boolean;
      segments: unknown[];
    };
    expect(postSnap.live).toBe(false);
    expect(postSnap.segments).toHaveLength(0);
  });
});
