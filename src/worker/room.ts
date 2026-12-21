import { DurableObject } from "cloudflare:workers";
import { isValidAudioFrame } from "../shared/audio-codec.ts";
import {
  MAX_SEGMENTS,
  PING_FRAME,
  PONG_FRAME,
  ROOM_TTL_MS,
  WS_PROTOCOL,
  type Lang,
  type Role,
  type RoomStatus,
  type ServerMessage,
  type TranscriptSegment,
  isHexHash,
  parseClientMessage,
} from "../shared/protocol.ts";
import {
  type RoomMeta,
  appendSegment,
  claimRoom,
  createRoomMeta,
  isRoomExpired,
  verifyHostToken,
} from "../shared/room-state.ts";

export interface WorkerEnv extends Env {
  HOST_PASSCODE?: string;
}

interface SocketAttachment {
  role: Role;
  audioSub?: boolean;
}

const AUTH_PROTOCOL_PREFIX = "auth.";
const ALARM_THROTTLE_MS = 5 * 60 * 1_000;

interface MetaRow {
  [key: string]: SqlStorageValue;
  room_id: string;
  host_token_hash: string | null;
  live: number;
  next_seq: number;
  last_activity_at: number;
}

interface SegmentRow {
  [key: string]: SqlStorageValue;
  seq: number;
  id: string;
  src_lang: string;
  tgt_lang: string;
  source_text: string;
  translated_text: string;
  ts: number;
}

function parseWsAuthToken(header: string | null): string | null {
  if (!header) return null;
  for (const part of header.split(",")) {
    const item = part.trim();
    if (item.startsWith(AUTH_PROTOCOL_PREFIX)) {
      const token = item.slice(AUTH_PROTOCOL_PREFIX.length);
      return isHexHash(token) ? token : null;
    }
  }
  return null;
}

function wantsProtocol(header: string | null): boolean {
  if (!header) return false;
  return header
    .split(",")
    .some((part) => part.trim().toLowerCase() === WS_PROTOCOL);
}

export class TranslationRoom extends DurableObject<WorkerEnv> {
  private lastAlarmAt = 0;

  constructor(ctx: DurableObjectState, env: WorkerEnv) {
    super(ctx, env);
    // Reply to keepalive pings at the edge without waking the DO from hibernation.
    this.ctx.setWebSocketAutoResponse(
      new WebSocketRequestResponsePair(PING_FRAME, PONG_FRAME),
    );
    void this.ctx.blockConcurrencyWhile(() => {
      this.ctx.storage.sql.exec(`
				CREATE TABLE IF NOT EXISTS meta (
					id INTEGER PRIMARY KEY CHECK (id = 1),
					room_id TEXT NOT NULL,
					host_token_hash TEXT,
					live INTEGER NOT NULL DEFAULT 0,
					next_seq INTEGER NOT NULL DEFAULT 1,
					last_activity_at INTEGER NOT NULL DEFAULT 0
				);
				CREATE TABLE IF NOT EXISTS segments (
					seq INTEGER PRIMARY KEY,
					id TEXT UNIQUE NOT NULL,
					src_lang TEXT NOT NULL,
					tgt_lang TEXT NOT NULL,
					source_text TEXT NOT NULL,
					translated_text TEXT NOT NULL,
					ts INTEGER NOT NULL
				);
			`);
      return Promise.resolve();
    });
  }

  private readMeta(fallbackRoomId = ""): RoomMeta {
    const row = this.ctx.storage.sql
      .exec<MetaRow>(
        "SELECT room_id, host_token_hash, live, next_seq, last_activity_at FROM meta WHERE id = 1",
      )
      .toArray()[0];
    if (!row) {
      return createRoomMeta(fallbackRoomId, Date.now());
    }
    return {
      roomId: row.room_id,
      hostTokenHash: row.host_token_hash,
      live: row.live === 1,
      nextSeq: row.next_seq,
      lastActivityAt: row.last_activity_at,
    };
  }

  private writeMeta(meta: RoomMeta): void {
    this.ctx.storage.sql.exec(
      `INSERT INTO meta (id, room_id, host_token_hash, live, next_seq, last_activity_at)
			 VALUES (1, ?, ?, ?, ?, ?)
			 ON CONFLICT(id) DO UPDATE SET
			   room_id = excluded.room_id,
			   host_token_hash = excluded.host_token_hash,
			   live = excluded.live,
			   next_seq = excluded.next_seq,
			   last_activity_at = excluded.last_activity_at`,
      meta.roomId,
      meta.hostTokenHash,
      meta.live ? 1 : 0,
      meta.nextSeq,
      meta.lastActivityAt,
    );
  }

  private toSegment(row: SegmentRow): TranscriptSegment {
    return {
      id: row.id,
      seq: row.seq,
      srcLang: row.src_lang as Lang,
      tgtLang: row.tgt_lang as Lang,
      sourceText: row.source_text,
      translatedText: row.translated_text,
      ts: row.ts,
    };
  }

  private readSegments(): TranscriptSegment[] {
    return this.ctx.storage.sql
      .exec<SegmentRow>(
        "SELECT seq, id, src_lang, tgt_lang, source_text, translated_text, ts FROM segments ORDER BY seq ASC",
      )
      .toArray()
      .map((row) => this.toSegment(row));
  }

  private resetStorage(meta: RoomMeta): void {
    this.ctx.storage.sql.exec("DELETE FROM segments");
    this.writeMeta(meta);
  }

  private countListeners(): number {
    return this.ctx.getWebSockets("listener").length;
  }

  private broadcast(msg: ServerMessage, exclude?: WebSocket): void {
    const payload = JSON.stringify(msg);
    for (const ws of this.ctx.getWebSockets()) {
      if (ws === exclude) continue;
      try {
        ws.send(payload);
      } catch {
        // Socket may already be closing during hibernation wake-up.
      }
    }
  }

  private async scheduleCleanup(fromMs: number, force = false): Promise<void> {
    if (
      !force &&
      this.lastAlarmAt > 0 &&
      fromMs - this.lastAlarmAt < ALARM_THROTTLE_MS
    ) {
      return;
    }
    this.lastAlarmAt = fromMs;
    await this.ctx.storage.setAlarm(fromMs + ROOM_TTL_MS);
  }

  private notifyListenerGone(ws: WebSocket): void {
    const attachment = ws.deserializeAttachment() as SocketAttachment | null;
    if (attachment?.role === "listener") {
      // Workerd removes the closed socket from getWebSockets after this hook.
      const remaining = this.ctx
        .getWebSockets("listener")
        .filter((socket) => socket !== ws).length;
      this.broadcast({ type: "presence", listenerCount: remaining }, ws);
    }
  }

  private ensureFresh(roomId: string, now: number): RoomMeta {
    const current = this.readMeta(roomId);
    if (
      isRoomExpired(current, now) &&
      this.ctx.getWebSockets("host").length === 0
    ) {
      const fresh = createRoomMeta(current.roomId || roomId, now);
      this.resetStorage(fresh);
      if (current.live) {
        this.broadcast({ type: "status", live: false });
      }
      this.broadcast({ type: "cleared" });
      return fresh;
    }
    if (!current.roomId && roomId) {
      return { ...current, roomId };
    }
    return current;
  }

  override async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const roomId = request.headers.get("x-room-id") ?? "";
    const now = Date.now();

    if (request.method === "GET" && url.pathname === "/status") {
      const tokenHash = request.headers.get("x-host-token");
      const current = this.readMeta(roomId);
      const expired =
        isRoomExpired(current, now) &&
        this.ctx.getWebSockets("host").length === 0;
      const meta = expired ? this.ensureFresh(roomId, now) : current;
      const hosted = meta.hostTokenHash !== null;
      const segmentCount = hosted
        ? (this.ctx.storage.sql
            .exec<{ count: number }>("SELECT COUNT(*) as count FROM segments")
            .toArray()[0]?.count ?? 0)
        : 0;
      const status: RoomStatus = {
        roomId: meta.roomId || roomId,
        hosted,
        live: hosted && meta.live,
        listenerCount: this.countListeners(),
        segmentCount,
        lastActivityAt: hosted ? meta.lastActivityAt : 0,
        isHost: verifyHostToken(meta, isHexHash(tokenHash) ? tokenHash : null),
      };
      return Response.json(status, {
        headers: { "cache-control": "no-store" },
      });
    }

    if (request.method === "DELETE" && url.pathname === "/delete") {
      const tokenHash = request.headers.get("x-host-token");
      if (!isHexHash(tokenHash)) {
        return Response.json(
          { error: "Invalid host credentials." },
          { status: 403 },
        );
      }
      const current = this.readMeta(roomId);
      if (
        isRoomExpired(current, now) &&
        this.ctx.getWebSockets("host").length === 0
      ) {
        this.ensureFresh(roomId, now);
        return Response.json(
          { error: "Room is not currently hosted." },
          { status: 404 },
        );
      }
      if (!current.hostTokenHash) {
        return Response.json(
          { error: "Room is not currently hosted." },
          { status: 404 },
        );
      }
      if (!verifyHostToken(current, tokenHash)) {
        return Response.json(
          { error: "Invalid host credentials." },
          { status: 403 },
        );
      }
      for (const hostWs of this.ctx.getWebSockets("host")) {
        try {
          hostWs.close(4001, "Room deleted");
        } catch {
          // Lingering host socket may already be closing.
        }
      }
      this.ctx.storage.sql.exec("DELETE FROM segments");
      this.ctx.storage.sql.exec("DELETE FROM meta");
      if (current.live) {
        this.broadcast({ type: "status", live: false });
      }
      this.broadcast({ type: "cleared" });
      this.lastAlarmAt = 0;
      await this.ctx.storage.deleteAlarm();
      return Response.json({ ok: true, roomId: current.roomId || roomId });
    }

    if (request.method === "POST" && url.pathname === "/claim") {
      let body: unknown;
      try {
        body = await request.json();
      } catch {
        return Response.json({ error: "Invalid JSON body." }, { status: 400 });
      }
      const tokenHash =
        typeof body === "object" && body !== null && "tokenHash" in body
          ? (body as Record<string, unknown>).tokenHash
          : null;
      if (!isHexHash(tokenHash)) {
        return Response.json({ error: "Invalid host token." }, { status: 400 });
      }
      const current = this.readMeta(roomId);
      const result = claimRoom(
        current.roomId ? current : { ...current, roomId },
        tokenHash,
        now,
      );
      if (!result.ok) {
        return Response.json({ error: result.error }, { status: 403 });
      }
      if (result.reset) {
        for (const hostWs of this.ctx.getWebSockets("host")) {
          try {
            hostWs.close(4001, "Room reclaimed");
          } catch {
            // Lingering host socket may already be closing.
          }
        }
        this.resetStorage(result.meta);
        if (current.live) {
          this.broadcast({ type: "status", live: false });
        }
        this.broadcast({ type: "cleared" });
      } else {
        this.writeMeta(result.meta);
      }
      await this.scheduleCleanup(now, true);
      return Response.json({
        ok: true,
        roomId: result.meta.roomId,
        live: result.meta.live,
      });
    }

    if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") {
      return new Response("Expected WebSocket upgrade", { status: 426 });
    }

    const meta = this.ensureFresh(roomId, now);
    const isHostRequested = url.searchParams.get("role") === "host";
    const protocolHeader = request.headers.get("Sec-WebSocket-Protocol");
    let role: Role = "listener";

    if (isHostRequested) {
      const tokenHash = parseWsAuthToken(protocolHeader);
      if (!verifyHostToken(meta, tokenHash)) {
        return Response.json(
          { error: "Invalid or expired host credentials." },
          { status: 403 },
        );
      }
      role = "host";
    }

    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);
    this.ctx.acceptWebSocket(server, [role]);
    const attachment: SocketAttachment =
      role === "listener" ? { role, audioSub: false } : { role };
    server.serializeAttachment(attachment);

    const listenerCount = this.countListeners();
    const snapshot: ServerMessage = {
      type: "snapshot",
      roomId: meta.roomId,
      live: meta.live,
      listenerCount,
      segments: this.readSegments(),
    };
    server.send(JSON.stringify(snapshot));

    if (role === "listener") {
      this.broadcast({ type: "presence", listenerCount }, server);
    }
    if (role === "host") {
      await this.scheduleCleanup(now);
    }

    const headers = wantsProtocol(protocolHeader)
      ? { "Sec-WebSocket-Protocol": WS_PROTOCOL }
      : undefined;
    return new Response(null, { status: 101, webSocket: client, headers });
  }

  override async webSocketMessage(
    ws: WebSocket,
    message: string | ArrayBuffer,
  ): Promise<void> {
    const attachment = ws.deserializeAttachment() as SocketAttachment | null;

    if (typeof message !== "string") {
      if (attachment?.role !== "host") {
        ws.send(
          JSON.stringify({
            type: "error",
            code: "read_only",
            message: "Only the host may broadcast audio to this room.",
          } satisfies ServerMessage),
        );
        return;
      }
      if (!isValidAudioFrame(message)) {
        ws.send(
          JSON.stringify({
            type: "error",
            code: "invalid_audio",
            message: "Malformed or oversized audio frame.",
          } satisfies ServerMessage),
        );
        return;
      }
      // Transient relay: never persist audio to SQLite; send only to subscribed listeners.
      for (const listener of this.ctx.getWebSockets("listener")) {
        const meta =
          listener.deserializeAttachment() as SocketAttachment | null;
        if (!meta?.audioSub) continue;
        try {
          listener.send(message);
        } catch {
          // Socket may already be closing during hibernation wake-up.
        }
      }
      return;
    }
    const msg = parseClientMessage(message);
    if (!msg) {
      ws.send(
        JSON.stringify({
          type: "error",
          code: "invalid_message",
          message: "Malformed or oversized message.",
        } satisfies ServerMessage),
      );
      return;
    }
    if (msg.type === "ping") {
      ws.send(JSON.stringify({ type: "pong" } satisfies ServerMessage));
      return;
    }
    if (msg.type === "audio_sub") {
      if (attachment?.role === "listener") {
        ws.serializeAttachment({
          role: "listener",
          audioSub: msg.enabled,
        } satisfies SocketAttachment);
      }
      return;
    }

    if (attachment?.role !== "host") {
      ws.send(
        JSON.stringify({
          type: "error",
          code: "read_only",
          message: "Only the host may broadcast to this room.",
        } satisfies ServerMessage),
      );
      return;
    }

    const now = Date.now();
    const meta = this.readMeta();

    if (msg.type === "interim") {
      this.broadcast(
        {
          type: "interim",
          srcLang: msg.srcLang,
          tgtLang: msg.tgtLang,
          sourceText: msg.sourceText,
          translatedText: msg.translatedText,
        },
        ws,
      );
      return;
    }

    if (msg.type === "start") {
      this.writeMeta({ ...meta, live: true, lastActivityAt: now });
      await this.scheduleCleanup(now);
      if (!meta.live) {
        this.broadcast({ type: "status", live: true });
      }
      return;
    }

    if (msg.type === "clear") {
      const cleared: RoomMeta = { ...meta, nextSeq: 1, lastActivityAt: now };
      this.resetStorage(cleared);
      await this.scheduleCleanup(now);
      this.broadcast({ type: "cleared" });
      return;
    }

    if (msg.type === "end") {
      this.writeMeta({ ...meta, live: false, lastActivityAt: now });
      await this.scheduleCleanup(now, true);
      this.broadcast({ type: "status", live: false });
      return;
    }

    const existingRow = this.ctx.storage.sql
      .exec<SegmentRow>(
        "SELECT seq, id, src_lang, tgt_lang, source_text, translated_text, ts FROM segments WHERE id = ?",
        msg.id,
      )
      .toArray()[0];
    const wasLive = meta.live;
    const updated = appendSegment(
      meta,
      existingRow ? [this.toSegment(existingRow)] : [],
      msg,
      now,
    );
    this.writeMeta(updated.meta);

    if (!updated.duplicate) {
      this.ctx.storage.sql.exec(
        `INSERT INTO segments (seq, id, src_lang, tgt_lang, source_text, translated_text, ts)
				 VALUES (?, ?, ?, ?, ?, ?, ?)`,
        updated.segment.seq,
        updated.segment.id,
        updated.segment.srcLang,
        updated.segment.tgtLang,
        updated.segment.sourceText,
        updated.segment.translatedText,
        updated.segment.ts,
      );
      this.ctx.storage.sql.exec(
        "DELETE FROM segments WHERE seq <= ?",
        updated.segment.seq - MAX_SEGMENTS,
      );
    }
    await this.scheduleCleanup(now);
    if (!wasLive) {
      this.broadcast({ type: "status", live: true });
    }
    if (!updated.duplicate) {
      this.broadcast({ type: "segment", segment: updated.segment });
    }
  }

  override webSocketClose(ws: WebSocket, code: number, reason: string): void {
    const safeCode =
      code === 1005 || code === 1006 || code === 1015 ? 1000 : code;
    try {
      ws.close(safeCode, reason);
    } catch {
      // Socket may already be closed.
    }
    this.notifyListenerGone(ws);
  }

  override webSocketError(ws: WebSocket): void {
    this.notifyListenerGone(ws);
  }

  override async alarm(): Promise<void> {
    const now = Date.now();
    const meta = this.readMeta();
    const hostCount = this.ctx.getWebSockets("host").length;
    if (hostCount === 0 && isRoomExpired(meta, now)) {
      this.ctx.storage.sql.exec("DELETE FROM segments");
      this.ctx.storage.sql.exec("DELETE FROM meta");
      if (meta.live) {
        this.broadcast({ type: "status", live: false });
      }
      this.broadcast({ type: "cleared" });
      this.lastAlarmAt = 0;
      return;
    }
    if (meta.hostTokenHash !== null) {
      await this.scheduleCleanup(Math.max(meta.lastActivityAt, now), true);
    }
  }
}
