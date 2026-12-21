import { Database } from "bun:sqlite";
import { afterEach, describe, expect, mock, test } from "bun:test";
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

function createMockEnv(
  overrides: Partial<WorkerEnv> & { verifyOk?: boolean } = {},
): WorkerEnv {
  const { verifyOk = true, ...envOverrides } = overrides;
  const stub = {
    fetch: (input: string | Request) => {
      const url = typeof input === "string" ? input : input.url;
      if (url.endsWith("/verify-host") && !verifyOk) {
        return Promise.resolve(
          Response.json({ error: "Forbidden" }, { status: 403 }),
        );
      }
      return Promise.resolve(Response.json({ ok: true }));
    },
  };
  return {
    ROOM: {
      idFromName: (name: string) => name,
      get: () => stub,
    },
    ASSETS: {
      fetch: () => Promise.resolve(new Response("asset-ok", { status: 200 })),
    },
    ...envOverrides,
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
    const body: unknown = await ok.json();
    expect(body).toMatchObject({ roomId: "sunday" });
    expect((body as { tokenHash: string }).tokenHash).toHaveLength(64);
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

    room.webSocketError(listener.ws as unknown as WebSocket);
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

  test("registers ping auto-response, trims SQLite to MAX_SEGMENTS, and verifies host tokens", async () => {
    activeHarness = createRoomHarness();
    const { room, db, connect, getAutoResponse, backdateActivity } =
      activeHarness;
    expect(getAutoResponse()).toEqual({ req: PING_FRAME, resp: PONG_FRAME });

    const tokenA = await hashHostToken("sunday", "pass-a");
    await room.fetch(
      new Request("https://room.internal/claim", {
        method: "POST",
        headers: { "x-room-id": "sunday", "content-type": "application/json" },
        body: JSON.stringify({ tokenHash: tokenA }),
      }),
    );

    const validVerify = await room.fetch(
      new Request("https://room.internal/verify-host", {
        method: "POST",
        headers: { "x-room-id": "sunday", "content-type": "application/json" },
        body: JSON.stringify({ tokenHash: tokenA }),
      }),
    );
    expect(validVerify.status).toBe(200);

    const badVerify = await room.fetch(
      new Request("https://room.internal/verify-host", {
        method: "POST",
        headers: { "x-room-id": "sunday", "content-type": "application/json" },
        body: JSON.stringify({
          tokenHash: await hashHostToken("sunday", "wrong"),
        }),
      }),
    );
    expect(badVerify.status).toBe(403);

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

    // Close host and backdate past TTL; verify-host must reject expired room.
    host.ws.close(1000, "done");
    backdateActivity(Date.now() - ROOM_TTL_MS - 1_000);
    const expiredVerify = await room.fetch(
      new Request("https://room.internal/verify-host", {
        method: "POST",
        headers: { "x-room-id": "sunday", "content-type": "application/json" },
        body: JSON.stringify({ tokenHash: tokenA }),
      }),
    );
    expect(expiredVerify.status).toBe(403);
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
    expect(host.ws.closedWith).toEqual({
      code: 4001,
      reason: "Room deleted",
    });
    expect(getAlarm()).toBeNull();
    expect(
      listener.ws.sent.some(
        (raw) =>
          raw.includes('"type":"status"') && raw.includes('"live":false'),
      ),
    ).toBe(true);
    expect(
      listener.ws.sent.some((raw) => raw.includes('"type":"cleared"')),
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
  });
});

describe("Cloud AI proxy", () => {
  test("gates server Cloud key behind HOST_PASSCODE and omits private origin from /api/ai/config", async () => {
    const noPass = await worker.fetch(
      new Request("https://example.test/api/ai/config"),
      createMockEnv({ CLOUD_AI_API_KEY: "sk-secret" }),
    );
    const noPassJson: unknown = await noPass.json();
    expect(noPassJson).toMatchObject({ serverCloudEnabled: false });
    expect(JSON.stringify(noPassJson)).not.toContain("sk-secret");

    const withPass = await worker.fetch(
      new Request("https://example.test/api/ai/config"),
      createMockEnv({
        HOST_PASSCODE: "booth-pass",
        CLOUD_AI_API_KEY: "sk-secret",
        CLOUD_AI_BASE_URL: "https://custom.church-ai.example/v1",
      }),
    );
    const withPassJson: unknown = await withPass.json();
    expect(withPassJson).toMatchObject({ serverCloudEnabled: true });
    expect(
      typeof withPassJson === "object" &&
        withPassJson !== null &&
        "defaultBaseUrlOrigin" in withPassJson,
    ).toBe(false);
    expect(JSON.stringify(withPassJson)).not.toContain(
      "custom.church-ai.example",
    );
  });

  test("enforces auth, server-key isolation, SSRF allowlist, body bounds, and same-language short-circuit on /api/ai/translate", async () => {
    const token = await hashHostToken("sunday", "pass");
    const env = createMockEnv({
      HOST_PASSCODE: "pass",
      CLOUD_AI_API_KEY: "sk-server",
      CLOUD_AI_BASE_URL: "https://custom.church-ai.example/v1",
    });

    const unauth = await worker.fetch(
      new Request("https://example.test/api/ai/translate", {
        method: "POST",
        body: JSON.stringify({
          provider: "openai",
          srcLang: "ko",
          tgtLang: "en",
          text: "아멘",
        }),
      }),
      env,
    );
    expect(unauth.status).toBe(403);

    const thirdPartyWithoutByok = await worker.fetch(
      new Request("https://example.test/api/ai/translate", {
        method: "POST",
        headers: { "x-room-id": "sunday", "x-host-token": token },
        body: JSON.stringify({
          provider: "groq",
          srcLang: "ko",
          tgtLang: "en",
          text: "아멘",
        }),
      }),
      env,
    );
    expect(thirdPartyWithoutByok.status).toBe(403);

    const mismatchedBaseUrl = await worker.fetch(
      new Request("https://example.test/api/ai/translate", {
        method: "POST",
        headers: { "x-room-id": "sunday", "x-host-token": token },
        body: JSON.stringify({
          provider: "server",
          baseUrl: "https://api.groq.com/openai/v1",
          srcLang: "ko",
          tgtLang: "en",
          text: "아멘",
        }),
      }),
      env,
    );
    expect(mismatchedBaseUrl.status).toBe(400);

    const ssrf = await worker.fetch(
      new Request("https://example.test/api/ai/translate", {
        method: "POST",
        headers: {
          "x-room-id": "sunday",
          "x-host-token": token,
          "x-cloud-api-key": "sk-byok",
        },
        body: JSON.stringify({
          provider: "openai",
          baseUrl: "http://127.0.0.1:11434/v1",
          srcLang: "ko",
          tgtLang: "en",
          text: "아멘",
        }),
      }),
      env,
    );
    expect(ssrf.status).toBe(400);

    const oversized = await worker.fetch(
      new Request("https://example.test/api/ai/translate", {
        method: "POST",
        headers: { "x-room-id": "sunday", "x-host-token": token },
        body: "x".repeat(20_000),
      }),
      env,
    );
    expect(oversized.status).toBe(413);

    let fetchCalls = 0;
    let seenAuth = "";
    let seenUrl = "";
    globalThis.fetch = ((input: string | Request, init?: RequestInit) => {
      fetchCalls += 1;
      seenUrl = typeof input === "string" ? input : input.url;
      seenAuth = new Headers(init?.headers).get("authorization") ?? "";
      return Promise.resolve(
        Response.json({
          choices: [{ message: { content: "Grace and peace." } }],
        }),
      );
    }) as unknown as typeof fetch;

    const sameLang = await worker.fetch(
      new Request("https://example.test/api/ai/translate", {
        method: "POST",
        headers: { "x-room-id": "sunday", "x-host-token": token },
        body: JSON.stringify({
          provider: "server",
          srcLang: "ko",
          tgtLang: "ko",
          text: "아멘",
        }),
      }),
      env,
    );
    expect(sameLang.status).toBe(200);
    expect(await sameLang.json()).toEqual({ text: "아멘" });
    expect(fetchCalls).toBe(0);

    const okServer = await worker.fetch(
      new Request("https://example.test/api/ai/translate", {
        method: "POST",
        headers: { "x-room-id": "sunday", "x-host-token": token },
        body: JSON.stringify({
          provider: "server",
          srcLang: "ko",
          tgtLang: "en",
          text: "은혜와 평강",
        }),
      }),
      env,
    );
    expect(okServer.status).toBe(200);
    expect(seenUrl).toBe(
      "https://custom.church-ai.example/v1/chat/completions",
    );
    expect(seenAuth).toBe("Bearer sk-server");

    const okByok = await worker.fetch(
      new Request("https://example.test/api/ai/translate", {
        method: "POST",
        headers: {
          "x-room-id": "sunday",
          "x-host-token": token,
          "x-cloud-api-key": "sk-byok",
        },
        body: JSON.stringify({
          provider: "server",
          baseUrl: "https://custom.church-ai.example/v1",
          srcLang: "ko",
          tgtLang: "en",
          text: "은혜와 평강",
        }),
      }),
      env,
    );
    expect(okByok.status).toBe(200);
    expect(await okByok.json()).toEqual({ text: "Grace and peace." });
    expect(seenUrl).toBe(
      "https://custom.church-ai.example/v1/chat/completions",
    );
    expect(seenAuth).toBe("Bearer sk-byok");
  });

  test("requires BYOK for third-party STT, forwards multipart audio, and enforces 4 MB cap", async () => {
    const token = await hashHostToken("sunday", "pass");
    const env = createMockEnv({
      HOST_PASSCODE: "pass",
      CLOUD_AI_API_KEY: "sk-server",
    });

    const tooBig = await worker.fetch(
      new Request("https://example.test/api/ai/transcribe", {
        method: "POST",
        headers: {
          "x-room-id": "sunday",
          "x-host-token": token,
          "content-length": String(5 * 1024 * 1024),
        },
        body: new Uint8Array(10),
      }),
      env,
    );
    expect(tooBig.status).toBe(413);

    const noByokForm = new FormData();
    noByokForm.set(
      "file",
      new Blob([new Uint8Array(64)], { type: "audio/wav" }),
      "a.wav",
    );
    noByokForm.set("provider", "groq");
    const rejected = await worker.fetch(
      new Request("https://example.test/api/ai/transcribe", {
        method: "POST",
        headers: { "x-room-id": "sunday", "x-host-token": token },
        body: noByokForm,
      }),
      env,
    );
    expect(rejected.status).toBe(403);

    let seenUrl = "";
    let seenLang = "";
    let seenAuth = "";
    globalThis.fetch = ((input: string | Request, init?: RequestInit) => {
      seenUrl = typeof input === "string" ? input : input.url;
      seenAuth = new Headers(init?.headers).get("authorization") ?? "";
      const body = init?.body as FormData;
      const lang = body.get("language");
      seenLang = typeof lang === "string" ? lang : "";
      return Promise.resolve(Response.json({ text: "은혜와 평강" }));
    }) as unknown as typeof fetch;

    const form = new FormData();
    form.set(
      "file",
      new Blob([new Uint8Array(64)], { type: "audio/wav" }),
      "a.wav",
    );
    form.set("provider", "groq");
    form.set("language", "ko");
    const ok = await worker.fetch(
      new Request("https://example.test/api/ai/transcribe", {
        method: "POST",
        headers: {
          "x-room-id": "sunday",
          "x-host-token": token,
          "x-cloud-api-key": "sk-byok",
        },
        body: form,
      }),
      env,
    );
    expect(ok.status).toBe(200);
    expect(await ok.json()).toEqual({ text: "은혜와 평강" });
    expect(seenUrl).toBe("https://api.groq.com/openai/v1/audio/transcriptions");
    expect(seenLang).toBe("ko");
    expect(seenAuth).toBe("Bearer sk-byok");
  });

  test("routes Gemini STT through input_audio chat completions with reasoning disabled and strips think tags", async () => {
    const token = await hashHostToken("sunday", "pass");
    const env = createMockEnv({ HOST_PASSCODE: "pass" });

    let seenUrl = "";
    const seenPayloads: Array<Record<string, unknown>> = [];
    globalThis.fetch = ((input: string | Request, init?: RequestInit) => {
      seenUrl = typeof input === "string" ? input : input.url;
      seenPayloads.push(
        JSON.parse(typeof init?.body === "string" ? init.body : "{}") as Record<
          string,
          unknown
        >,
      );
      return Promise.resolve(
        Response.json({
          choices: [
            {
              message: {
                content:
                  "<think>audio check</think>\n하나님이 세상을 이처럼 사랑하사",
              },
            },
          ],
        }),
      );
    }) as unknown as typeof fetch;

    const form = new FormData();
    form.set(
      "file",
      new Blob([new Uint8Array([1, 2, 3, 4])], { type: "audio/wav" }),
      "chunk.wav",
    );
    form.set("provider", "gemini");
    form.set("language", "ko");
    form.set("prompt", "하나님, 독생자");

    const sttRes = await worker.fetch(
      new Request("https://example.test/api/ai/transcribe", {
        method: "POST",
        headers: {
          "x-room-id": "sunday",
          "x-host-token": token,
          "x-cloud-api-key": "gem-byok",
        },
        body: form,
      }),
      env,
    );
    expect(sttRes.status).toBe(200);
    expect(await sttRes.json()).toEqual({
      text: "하나님이 세상을 이처럼 사랑하사",
    });
    expect(seenUrl).toBe(
      "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions",
    );
    expect(seenPayloads[0]?.model).toBe("gemini-2.5-flash");
    expect(seenPayloads[0]?.reasoning_effort).toBe("none");
    const userContent = (
      seenPayloads[0]?.messages as Array<{ content: unknown[] }>
    )[0].content;
    expect(userContent[1]).toEqual({
      type: "input_audio",
      input_audio: { data: btoa("\x01\x02\x03\x04"), format: "wav" },
    });

    const trRes = await worker.fetch(
      new Request("https://example.test/api/ai/translate", {
        method: "POST",
        headers: {
          "x-room-id": "sunday",
          "x-host-token": token,
          "x-cloud-api-key": "gem-byok",
        },
        body: JSON.stringify({
          provider: "gemini",
          srcLang: "ko",
          tgtLang: "en",
          text: "하나님이 세상을 이처럼 사랑하사",
        }),
      }),
      env,
    );
    expect(trRes.status).toBe(200);
    expect(seenPayloads[1]?.reasoning_effort).toBe("none");
  });
});
