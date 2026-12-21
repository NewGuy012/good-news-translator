import {
  MAX_PASSCODE_LENGTH,
  generateRoomId,
  hashHostToken,
  isHexHash,
  normalizeRoomId,
  timingSafeEqual,
} from "../shared/protocol.ts";
import {
  handleAiConfig,
  handleAiTranscribe,
  handleAiTranslate,
} from "./ai-proxy.ts";
import { TranslationRoom, type WorkerEnv } from "./room.ts";

export { TranslationRoom };

const MAX_CLAIM_BODY_BYTES = 4_096;
const textDecoder = new TextDecoder();

export async function readBoundedBytes(
  request: Request,
  maxBytes: number,
): Promise<Uint8Array<ArrayBuffer> | null> {
  const contentLength = request.headers.get("content-length");
  if (contentLength !== null) {
    const declared = Number(contentLength);
    if (Number.isFinite(declared) && declared > maxBytes) {
      return null;
    }
  }
  if (!request.body) return new Uint8Array(0);

  const reader =
    request.body.getReader() as ReadableStreamDefaultReader<Uint8Array>;
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => {});
        return null;
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return merged;
}

export async function readBoundedBody(
  request: Request,
  maxBytes: number,
): Promise<string | null> {
  const bytes = await readBoundedBytes(request, maxBytes);
  return bytes === null ? null : textDecoder.decode(bytes);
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
  if (env.HOST_PASSCODE && !timingSafeEqual(rawPasscode, env.HOST_PASSCODE)) {
    return Response.json({ error: "Invalid host passcode." }, { status: 403 });
  }

  let roomId: string | null;
  if (typeof body.roomId === "string" && body.roomId.trim().length > 0) {
    roomId = normalizeRoomId(body.roomId);
    if (!roomId) {
      return Response.json(
        {
          error: "Room ID must be 2–32 lowercase letters, numbers, or hyphens.",
        },
        { status: 400 },
      );
    }
  } else {
    roomId = generateRoomId();
  }

  const tokenHash = await hashHostToken(roomId, rawPasscode);
  const stub = env.ROOM.get(env.ROOM.idFromName(roomId));
  const claimRes = await stub.fetch("https://room.internal/claim", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-room-id": roomId,
    },
    body: JSON.stringify({ tokenHash }),
  });
  if (!claimRes.ok) {
    return claimRes;
  }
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
      return Response.json({ ok: true });
    }

    if (url.pathname === "/api/rooms" && request.method === "POST") {
      return handleCreateRoom(request, env);
    }

    if (url.pathname.startsWith("/api/rooms/")) {
      const rawRoomId = url.pathname.slice("/api/rooms/".length);
      if (request.method === "GET") {
        return handleGetRoom(request, env, rawRoomId);
      }
      if (request.method === "DELETE") {
        return handleDeleteRoom(request, env, rawRoomId);
      }
    }

    if (url.pathname === "/api/ai/config" && request.method === "GET") {
      return handleAiConfig(env);
    }

    if (url.pathname === "/api/ai/transcribe" && request.method === "POST") {
      return handleAiTranscribe(request, env);
    }

    if (url.pathname === "/api/ai/translate" && request.method === "POST") {
      return handleAiTranslate(request, env);
    }

    if (url.pathname.startsWith("/ws/")) {
      const rawRoomId = url.pathname.slice("/ws/".length);
      const roomId = normalizeRoomId(rawRoomId);
      if (!roomId) {
        return Response.json({ error: "Invalid room ID." }, { status: 400 });
      }
      const headers = new Headers(request.headers);
      headers.set("x-room-id", roomId);
      const stub = env.ROOM.get(env.ROOM.idFromName(roomId));
      return stub.fetch(
        new Request(request.url, { method: request.method, headers }),
      );
    }

    if (url.pathname.startsWith("/api/")) {
      return Response.json({ error: "Not found." }, { status: 404 });
    }

    return env.ASSETS.fetch(request);
  },
} satisfies ExportedHandler<WorkerEnv>;
