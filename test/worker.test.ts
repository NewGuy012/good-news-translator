import { describe, expect, mock, test } from "bun:test";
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

const { default: worker } = await import("../src/worker/index.ts");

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
});
