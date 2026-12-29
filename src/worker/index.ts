import {
  MAX_PASSCODE_LENGTH,
  generateRoomId,
  hashHostToken,
  isHexHash,
  normalizeRoomId,
  readBoundedBody,
  timingSafeEqual,
} from "../shared/protocol.ts";
import { TranslationRoom, type WorkerEnv } from "./room.ts";

export { TranslationRoom };

const MAX_CLAIM_BODY_BYTES = 4_096;
const PASSCODE_FAILURE_WINDOW_MS = 60_000;
const MAX_PASSCODE_FAILURES_PER_WINDOW = 10;
const passcodeFailureTimestamps: number[] = [];

function prunePasscodeFailures(now: number): void {
  const cutoff = now - PASSCODE_FAILURE_WINDOW_MS;
  while (
    passcodeFailureTimestamps.length > 0 &&
    passcodeFailureTimestamps[0] <= cutoff
  ) {
    passcodeFailureTimestamps.shift();
  }
}

function passcodeRateLimitResponse(now: number): Response {
  prunePasscodeFailures(now);
  const oldest = passcodeFailureTimestamps[0] ?? now;
  const retryAfter = Math.max(
    1,
    Math.ceil((oldest + PASSCODE_FAILURE_WINDOW_MS - now) / 1_000),
  );
  return Response.json(
    { error: "Too many failed passcode attempts. Try again shortly." },
    { status: 429, headers: { "retry-after": String(retryAfter) } },
  );
}

function withApiHeaders(response: Response): Response {
  const headers = new Headers(response.headers);
  headers.set("cache-control", "no-store");
  headers.set("x-content-type-options", "nosniff");
  headers.set("referrer-policy", "no-referrer");
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

async function handleCreateRoom(
  request: Request,
  env: WorkerEnv,
): Promise<Response> {
  const rawBody = await readBoundedBody(request, MAX_CLAIM_BODY_BYTES);
  if (rawBody === null) {
    return Response.json({ error: "Request body too large." }, { status: 413 });
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawBody);
  } catch {
    return Response.json({ error: "Invalid JSON body." }, { status: 400 });
  }
  if (typeof parsed !== "object" || parsed === null) {
    return Response.json(
      { error: "Invalid request payload." },
      { status: 400 },
    );
  }
  const body = parsed as Record<string, unknown>;
  const createOnly = body.createOnly === true;
  const rawPasscode =
    typeof body.passcode === "string" ? body.passcode.trim() : "";
  if (!rawPasscode || rawPasscode.length > MAX_PASSCODE_LENGTH) {
    return Response.json(
      {
        error: `Passcode is required (max ${MAX_PASSCODE_LENGTH} characters).`,
      },
      { status: 400 },
    );
  }
  const hostPasscode = env.HOST_PASSCODE?.trim();
  if (hostPasscode) {
    const now = Date.now();
    prunePasscodeFailures(now);
    if (passcodeFailureTimestamps.length >= MAX_PASSCODE_FAILURES_PER_WINDOW) {
      return passcodeRateLimitResponse(now);
    }
    if (!timingSafeEqual(rawPasscode, hostPasscode)) {
      passcodeFailureTimestamps.push(now);
      return Response.json(
        { error: "Invalid host passcode." },
        { status: 403 },
      );
    }
  }

  let roomId: string | null;
  if (
    body.roomId === undefined ||
    body.roomId === null ||
    (typeof body.roomId === "string" && body.roomId.trim().length === 0)
  ) {
    roomId = generateRoomId();
  } else if (typeof body.roomId !== "string") {
    return Response.json(
      {
        error: "Room ID must be 2–32 lowercase letters, numbers, or hyphens.",
      },
      { status: 400 },
    );
  } else {
    roomId = normalizeRoomId(body.roomId);
    if (!roomId) {
      return Response.json(
        {
          error: "Room ID must be 2–32 lowercase letters, numbers, or hyphens.",
        },
        { status: 400 },
      );
    }
  }

  const tokenHash = await hashHostToken(roomId, rawPasscode);
  const stub = env.ROOM.get(env.ROOM.idFromName(roomId));
  const claimRes = await stub.fetch("https://room.internal/claim", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-room-id": roomId,
    },
    body: JSON.stringify(
      createOnly ? { tokenHash, createOnly: true } : { tokenHash },
    ),
  });
  if (!claimRes.ok) {
    return claimRes;
  }
  await claimRes.body?.cancel();
  return Response.json({ ok: true, roomId, tokenHash });
}

async function handleGetRoom(
  request: Request,
  env: WorkerEnv,
  rawRoomId: string,
): Promise<Response> {
  const roomId = normalizeRoomId(rawRoomId);
  if (!roomId) {
    return Response.json({ error: "Invalid room ID." }, { status: 400 });
  }
  const tokenHash = request.headers.get("x-host-token")?.trim() ?? "";
  const headers: Record<string, string> = { "x-room-id": roomId };
  if (isHexHash(tokenHash)) {
    headers["x-host-token"] = tokenHash;
  }
  const stub = env.ROOM.get(env.ROOM.idFromName(roomId));
  return stub.fetch("https://room.internal/status", { headers });
}

async function handleDeleteRoom(
  request: Request,
  env: WorkerEnv,
  rawRoomId: string,
): Promise<Response> {
  const roomId = normalizeRoomId(rawRoomId);
  if (!roomId) {
    return Response.json({ error: "Invalid room ID." }, { status: 400 });
  }
  const tokenHash = request.headers.get("x-host-token")?.trim() ?? "";
  if (!isHexHash(tokenHash)) {
    return Response.json(
      { error: "Valid host authentication header is required." },
      { status: 403 },
    );
  }
  const stub = env.ROOM.get(env.ROOM.idFromName(roomId));
  return stub.fetch("https://room.internal/delete", {
    method: "DELETE",
    headers: { "x-room-id": roomId, "x-host-token": tokenHash },
  });
}

export default {
  async fetch(request: Request, env: WorkerEnv): Promise<Response> {
    const url = new URL(request.url);

    if (url.pathname === "/api/health" && request.method === "GET") {
      return withApiHeaders(Response.json({ ok: true }));
    }

    if (url.pathname === "/api/rooms") {
      if (request.method === "POST") {
        return withApiHeaders(await handleCreateRoom(request, env));
      }
      return withApiHeaders(
        new Response("Method Not Allowed", {
          status: 405,
          headers: { allow: "POST" },
        }),
      );
    }

    if (url.pathname.startsWith("/api/rooms/")) {
      const rawRoomId = url.pathname.slice("/api/rooms/".length);
      if (request.method === "GET") {
        return withApiHeaders(await handleGetRoom(request, env, rawRoomId));
      }
      if (request.method === "DELETE") {
        return withApiHeaders(await handleDeleteRoom(request, env, rawRoomId));
      }
      return withApiHeaders(
        new Response("Method Not Allowed", {
          status: 405,
          headers: { allow: "GET, DELETE" },
        }),
      );
    }

    if (url.pathname.startsWith("/ws/")) {
      const rawRoomId = url.pathname.slice("/ws/".length);
      const roomId = normalizeRoomId(rawRoomId);
      if (!roomId) {
        return withApiHeaders(
          Response.json({ error: "Invalid room ID." }, { status: 400 }),
        );
      }
      if (request.method !== "GET") {
        return withApiHeaders(
          new Response("Method Not Allowed", {
            status: 405,
            headers: { allow: "GET" },
          }),
        );
      }
      if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") {
        return withApiHeaders(
          new Response("Expected WebSocket upgrade", { status: 426 }),
        );
      }
      const origin = request.headers.get("Origin");
      if (origin !== null && origin !== url.origin) {
        return withApiHeaders(
          Response.json(
            { error: "Cross-origin WebSocket rejected." },
            { status: 403 },
          ),
        );
      }
      const headers = new Headers(request.headers);
      headers.set("x-room-id", roomId);
      const stub = env.ROOM.get(env.ROOM.idFromName(roomId));
      const res = await stub.fetch(
        new Request(request.url, { method: request.method, headers }),
      );
      return res.status === 101 ? res : withApiHeaders(res);
    }

    if (url.pathname.startsWith("/api/")) {
      return withApiHeaders(
        Response.json({ error: "Not found." }, { status: 404 }),
      );
    }

    return env.ASSETS.fetch(request);
  },
} satisfies ExportedHandler<WorkerEnv>;
