import { DurableObject } from "cloudflare:workers";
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
  type SupertonicVoiceId,
  type TranscriptSegment,
  isHexHash,
  isSupertonicVoice,
  decodeAudioFrame,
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
  tokenHash?: string;
}

const AUTH_PROTOCOL_PREFIX = "auth.";
const ALARM_THROTTLE_MS = 5 * 60 * 1_000;
const MAX_SNAPSHOT_BYTES = 768 * 1024;
const AUTH_FAILURE_WINDOW_MS = 60_000;
const MAX_AUTH_FAILURES_PER_WINDOW = 10;
const textEncoder = new TextEncoder();

interface MetaRow {
  [key: string]: SqlStorageValue;
  room_id: string;
  host_token_hash: string | null;
  live: number;
  booth_audio: number;
  booth_voice: string | null;
  next_seq: number;
  created_at: number;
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
  private authFailureTimestamps: number[] = [];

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
					booth_audio INTEGER NOT NULL DEFAULT 0,
					booth_voice TEXT,
					next_seq INTEGER NOT NULL DEFAULT 1,
					created_at INTEGER NOT NULL DEFAULT 0,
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
      const metaCols = this.ctx.storage.sql
        .exec<{ name: string }>("PRAGMA table_info(meta)")
        .toArray();
      if (!metaCols.some((col) => col.name === "created_at")) {
        this.ctx.storage.sql.exec(
          "ALTER TABLE meta ADD COLUMN created_at INTEGER NOT NULL DEFAULT 0",
        );
      }
      if (!metaCols.some((col) => col.name === "booth_audio")) {
        this.ctx.storage.sql.exec(
          "ALTER TABLE meta ADD COLUMN booth_audio INTEGER NOT NULL DEFAULT 0",
        );
      }
      if (!metaCols.some((col) => col.name === "booth_voice")) {
        this.ctx.storage.sql.exec(
          "ALTER TABLE meta ADD COLUMN booth_voice TEXT",
        );
      }
      return Promise.resolve();
    });
  }

  private readMeta(fallbackRoomId = ""): RoomMeta {
    const row = this.ctx.storage.sql
      .exec<MetaRow>(
        "SELECT room_id, host_token_hash, live, booth_audio, booth_voice, next_seq, created_at, last_activity_at FROM meta WHERE id = 1",
      )
      .toArray()[0];
    if (!row) {
      return createRoomMeta(fallbackRoomId, Date.now());
    }
    return {
      roomId: row.room_id,
      hostTokenHash: row.host_token_hash,
      live: row.live === 1,
      boothAudio: row.booth_audio === 1,
      boothVoice: isSupertonicVoice(row.booth_voice) ? row.booth_voice : null,
      nextSeq: row.next_seq,
      createdAt: row.created_at || row.last_activity_at,
      lastActivityAt: row.last_activity_at,
    };
  }

  private writeMeta(meta: RoomMeta): void {
    this.ctx.storage.sql.exec(
      `INSERT INTO meta (id, room_id, host_token_hash, live, booth_audio, booth_voice, next_seq, created_at, last_activity_at)
			 VALUES (1, ?, ?, ?, ?, ?, ?, ?, ?)
			 ON CONFLICT(id) DO UPDATE SET
			   room_id = excluded.room_id,
			   host_token_hash = excluded.host_token_hash,
			   live = excluded.live,
			   booth_audio = excluded.booth_audio,
			   booth_voice = excluded.booth_voice,
			   next_seq = excluded.next_seq,
			   created_at = excluded.created_at,
			   last_activity_at = excluded.last_activity_at`,
      meta.roomId,
      meta.hostTokenHash,
      meta.live ? 1 : 0,
      meta.boothAudio ? 1 : 0,
      meta.boothVoice,
      meta.nextSeq,
      meta.createdAt,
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

  private broadcastBinaryToListeners(payload: ArrayBuffer): void {
    for (const ws of this.ctx.getWebSockets("listener")) {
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

  private notifySocketGone(ws: WebSocket): void {
    const attachment = ws.deserializeAttachment() as SocketAttachment | null;
    if (attachment?.role === "listener") {
      // Workerd removes the closed socket from getWebSockets after this hook.
      const remaining = this.ctx
        .getWebSockets("listener")
        .filter((socket) => socket !== ws).length;
      this.broadcast({ type: "presence", listenerCount: remaining }, ws);
      return;
    }
    if (attachment?.role === "host") {
      const remainingHosts = this.ctx
        .getWebSockets("host")
        .filter((socket) => socket !== ws).length;
      if (remainingHosts === 0) {
        const meta = this.readMeta();
        if (meta.boothAudio || meta.boothVoice !== null) {
          this.writeMeta({ ...meta, boothAudio: false, boothVoice: null });
          this.broadcast(
            { type: "status", live: meta.live, boothAudio: false },
            ws,
          );
        }
      }
    }
  }

  private sendError(ws: WebSocket, code: string, message: string): void {
    try {
      ws.send(
        JSON.stringify({
          type: "error",
          code,
          message,
        } satisfies ServerMessage),
      );
    } catch {
      // Socket may already be closing.
    }
  }

  private pruneAuthFailures(now: number): void {
    const cutoff = now - AUTH_FAILURE_WINDOW_MS;
    while (
      this.authFailureTimestamps.length > 0 &&
      this.authFailureTimestamps[0] <= cutoff
    ) {
      this.authFailureTimestamps.shift();
    }
  }

  private isAuthRateLimited(now: number): boolean {
    this.pruneAuthFailures(now);
    return this.authFailureTimestamps.length >= MAX_AUTH_FAILURES_PER_WINDOW;
  }

  private recordAuthFailure(now: number): void {
    this.pruneAuthFailures(now);
    this.authFailureTimestamps.push(now);
  }

  private authRateLimitResponse(now: number): Response {
    this.pruneAuthFailures(now);
    const oldest = this.authFailureTimestamps[0] ?? now;
    const retryAfter = Math.max(
      1,
      Math.ceil((oldest + AUTH_FAILURE_WINDOW_MS - now) / 1_000),
    );
    return Response.json(
      { error: "Too many failed authentication attempts. Try again shortly." },
      {
        status: 429,
        headers: {
          "cache-control": "no-store",
          "retry-after": String(retryAfter),
        },
      },
    );
  }

  private closeHostSockets(reason: string): void {
    for (const hostWs of this.ctx.getWebSockets("host")) {
      try {
        hostWs.close(4001, reason);
      } catch {
        // Lingering host socket may already be closing.
      }
    }
  }

  private broadcastCleared(wasLive: boolean, hadBoothAudio = false): void {
    if (wasLive || hadBoothAudio) {
      this.broadcast({ type: "status", live: false, boothAudio: false });
    }
    this.broadcast({ type: "cleared" });
  }

  private serializeBoundedSnapshot(
    roomId: string,
    live: boolean,
    boothAudio: boolean,
    boothVoice: SupertonicVoiceId | null,
    listenerCount: number,
    segments: TranscriptSegment[],
  ): string {
    const baseBytes = textEncoder.encode(
      JSON.stringify({
        type: "snapshot",
        roomId,
        live,
        boothAudio,
        ...(boothVoice ? { boothVoice } : {}),
        listenerCount,
        segments: [],
      } satisfies ServerMessage),
    ).byteLength;
    let totalBytes = baseBytes;
    let startIdx = segments.length;
    for (let i = segments.length - 1; i >= 0; i--) {
      const segBytes =
        textEncoder.encode(JSON.stringify(segments[i])).byteLength + 1;
      if (totalBytes + segBytes > MAX_SNAPSHOT_BYTES) break;
      totalBytes += segBytes;
      startIdx = i;
    }
    return JSON.stringify({
      type: "snapshot",
      roomId,
      live,
      boothAudio,
      ...(boothVoice ? { boothVoice } : {}),
      listenerCount,
      segments: startIdx === 0 ? segments : segments.slice(startIdx),
    } satisfies ServerMessage);
  }

  private async clearRoomStorage(
    wasLive: boolean,
    hadBoothAudio = false,
  ): Promise<void> {
    this.ctx.storage.sql.exec("DELETE FROM segments");
    this.ctx.storage.sql.exec("DELETE FROM meta");
    this.broadcastCleared(wasLive, hadBoothAudio);
    this.lastAlarmAt = 0;
    await this.ctx.storage.deleteAlarm();
  }

  private async ensureFresh(roomId: string, now: number): Promise<RoomMeta> {
    const current = this.readMeta(roomId);
    if (
      isRoomExpired(current, now) &&
      this.ctx.getWebSockets("host").length === 0
    ) {
      await this.clearRoomStorage(current.live, current.boothAudio);
      return createRoomMeta(current.roomId || roomId, now);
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
      const meta = await this.ensureFresh(roomId, now);
      const hosted = meta.hostTokenHash !== null;
      const validTokenFormat = isHexHash(tokenHash);
      if (hosted && validTokenFormat && this.isAuthRateLimited(now)) {
        return this.authRateLimitResponse(now);
      }
      const isHost = verifyHostToken(meta, validTokenFormat ? tokenHash : null);
      if (hosted && validTokenFormat && !isHost) {
        this.recordAuthFailure(now);
      }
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
        createdAt: hosted ? meta.createdAt : 0,
        lastActivityAt: hosted ? meta.lastActivityAt : 0,
        isHost,
      };
      return Response.json(status, {
        headers: { "cache-control": "no-store" },
      });
    }

    if (request.method === "DELETE" && url.pathname === "/delete") {
      if (this.isAuthRateLimited(now)) {
        return this.authRateLimitResponse(now);
      }
      const tokenHash = request.headers.get("x-host-token");
      if (!isHexHash(tokenHash)) {
        this.recordAuthFailure(now);
        return Response.json(
          { error: "Invalid host credentials." },
          { status: 403 },
        );
      }
      const current = await this.ensureFresh(roomId, now);
      if (!current.hostTokenHash) {
        return Response.json(
          { error: "Room is not currently hosted." },
          { status: 404 },
        );
      }
      if (!verifyHostToken(current, tokenHash)) {
        this.recordAuthFailure(now);
        return Response.json(
          { error: "Invalid host credentials." },
          { status: 403 },
        );
      }
      this.closeHostSockets("Room deleted");
      await this.clearRoomStorage(current.live, current.boothAudio);
      return Response.json(
        { ok: true, roomId: current.roomId || roomId },
        { headers: { "cache-control": "no-store" } },
      );
    }

    if (request.method === "POST" && url.pathname === "/claim") {
      if (this.isAuthRateLimited(now)) {
        return this.authRateLimitResponse(now);
      }
      let body: unknown;
      try {
        body = await request.json();
      } catch {
        return Response.json({ error: "Invalid JSON body." }, { status: 400 });
      }
      const payload =
        typeof body === "object" && body !== null
          ? (body as Record<string, unknown>)
          : null;
      const tokenHash = payload?.tokenHash ?? null;
      const createOnly = payload?.createOnly === true;
      if (!isHexHash(tokenHash)) {
        return Response.json({ error: "Invalid host token." }, { status: 400 });
      }
      const current = this.readMeta(roomId);
      const result = claimRoom(
        current.roomId ? current : { ...current, roomId },
        tokenHash,
        now,
        ROOM_TTL_MS,
        createOnly,
      );
      if (!result.ok) {
        if (result.reason === "passcode_mismatch") {
          this.recordAuthFailure(now);
        }
        return Response.json(
          { error: result.error },
          { status: result.reason === "already_hosted" ? 409 : 403 },
        );
      }
      if (result.reset) {
        this.closeHostSockets("Room reclaimed");
        this.resetStorage(result.meta);
        this.broadcastCleared(current.live, current.boothAudio);
      } else {
        this.writeMeta(result.meta);
      }
      await this.scheduleCleanup(now, true);
      return new Response(null, { status: 200 });
    }

    if (request.method !== "GET") {
      return new Response("Method Not Allowed", {
        status: 405,
        headers: { allow: "GET" },
      });
    }
    if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") {
      return new Response("Expected WebSocket upgrade", { status: 426 });
    }

    const meta = await this.ensureFresh(roomId, now);
    const isHostRequested = url.searchParams.get("role") === "host";
    const protocolHeader = request.headers.get("Sec-WebSocket-Protocol");
    let role: Role = "listener";
    let hostTokenHash: string | undefined;

    if (isHostRequested) {
      if (this.isAuthRateLimited(now)) {
        return this.authRateLimitResponse(now);
      }
      const tokenHash = parseWsAuthToken(protocolHeader);
      if (!verifyHostToken(meta, tokenHash)) {
        this.recordAuthFailure(now);
        return Response.json(
          { error: "Invalid or expired host credentials." },
          { status: 403 },
        );
      }
      role = "host";
      hostTokenHash = tokenHash ?? undefined;
    }

    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);
    this.ctx.acceptWebSocket(server, [role]);
    server.serializeAttachment({
      role,
      ...(hostTokenHash ? { tokenHash: hostTokenHash } : {}),
    } satisfies SocketAttachment);

    const listenerCount = this.countListeners();
    server.send(
      this.serializeBoundedSnapshot(
        meta.roomId,
        meta.live,
        meta.boothAudio,
        meta.boothVoice,
        listenerCount,
        this.readSegments(),
      ),
    );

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

  private verifyActiveHost(
    ws: WebSocket,
    attachment: SocketAttachment | null,
  ): RoomMeta | null {
    if (attachment?.role !== "host") {
      this.sendError(
        ws,
        "read_only",
        "Only the host may broadcast to this room.",
      );
      return null;
    }
    const meta = this.readMeta();
    if (!verifyHostToken(meta, attachment.tokenHash ?? null)) {
      this.sendError(ws, "unauthorized", "Host session is no longer active.");
      try {
        ws.close(4001, "Host session expired");
      } catch {
        // Socket may already be closing.
      }
      return null;
    }
    return meta;
  }

  override async webSocketMessage(
    ws: WebSocket,
    message: string | ArrayBuffer,
  ): Promise<void> {
    const attachment = ws.deserializeAttachment() as SocketAttachment | null;

    if (typeof message !== "string") {
      if (!this.verifyActiveHost(ws, attachment)) return;
      if (!decodeAudioFrame(message)) {
        this.sendError(
          ws,
          "invalid_message",
          "Malformed or oversized audio frame.",
        );
        return;
      }
      this.broadcastBinaryToListeners(message);
      return;
    }
    const msg = parseClientMessage(message);
    if (!msg) {
      this.sendError(ws, "invalid_message", "Malformed or oversized message.");
      return;
    }
    if (msg.type === "ping") {
      try {
        ws.send(PONG_FRAME);
      } catch {
        // Socket may already be closing.
      }
      return;
    }

    const meta = this.verifyActiveHost(ws, attachment);
    if (!meta) return;
    const now = Date.now();

    if (msg.type === "booth_audio") {
      const nextVoice = msg.enabled ? (msg.voice ?? null) : null;
      if (meta.boothAudio !== msg.enabled || meta.boothVoice !== nextVoice) {
        this.writeMeta({
          ...meta,
          boothAudio: msg.enabled,
          boothVoice: nextVoice,
          lastActivityAt: now,
        });
        this.broadcast({
          type: "status",
          live: meta.live,
          boothAudio: msg.enabled,
          ...(nextVoice ? { boothVoice: nextVoice } : {}),
        });
      }
      await this.scheduleCleanup(now);
      return;
    }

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
        this.broadcast({
          type: "status",
          live: true,
          boothAudio: meta.boothAudio,
          ...(meta.boothVoice ? { boothVoice: meta.boothVoice } : {}),
        });
      }
      return;
    }

    if (msg.type === "clear") {
      const cleared: RoomMeta = {
        ...meta,
        nextSeq: 1,
        lastActivityAt: now,
      };
      this.resetStorage(cleared);
      await this.scheduleCleanup(now);
      this.broadcast({ type: "cleared" });
      return;
    }

    if (msg.type === "end") {
      this.writeMeta({
        ...meta,
        live: false,
        boothAudio: false,
        boothVoice: null,
        lastActivityAt: now,
      });
      await this.scheduleCleanup(now, true);
      this.broadcast({ type: "status", live: false, boothAudio: false });
      return;
    }

    const existing = this.ctx.storage.sql
      .exec<{ found: number }>(
        "SELECT 1 as found FROM segments WHERE id = ?",
        msg.id,
      )
      .toArray()[0];
    if (existing) return;

    const wasLive = meta.live;
    const updated = appendSegment(meta, [], msg, now);
    this.writeMeta(updated.meta);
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
    await this.scheduleCleanup(now);
    if (!wasLive) {
      this.broadcast({
        type: "status",
        live: true,
        boothAudio: updated.meta.boothAudio,
        ...(updated.meta.boothVoice
          ? { boothVoice: updated.meta.boothVoice }
          : {}),
      });
    }
    this.broadcast({
      type: "segment",
      segment: msg.hasAudio
        ? { ...updated.segment, hasAudio: true }
        : updated.segment,
    });
  }

  override webSocketClose(ws: WebSocket, code: number, reason: string): void {
    const safeCode =
      code === 1005 || code === 1006 || code === 1015 ? 1000 : code;
    try {
      ws.close(safeCode, reason);
    } catch {
      // Socket may already be closed.
    }
    this.notifySocketGone(ws);
  }

  override webSocketError(ws: WebSocket): void {
    this.notifySocketGone(ws);
  }

  override async alarm(): Promise<void> {
    const now = Date.now();
    const meta = this.readMeta();
    const hostCount = this.ctx.getWebSockets("host").length;
    if (hostCount === 0 && isRoomExpired(meta, now)) {
      await this.clearRoomStorage(meta.live, meta.boothAudio);
      return;
    }
    if (meta.hostTokenHash !== null) {
      const baseMs =
        hostCount > 0
          ? Math.max(meta.lastActivityAt, now)
          : meta.lastActivityAt;
      await this.scheduleCleanup(baseMs, true);
    }
  }
}
