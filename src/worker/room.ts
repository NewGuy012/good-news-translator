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
} from "./room-state.ts";

export interface WorkerEnv extends Env {
  HOST_PASSCODE?: string;
}

interface SocketAttachment {
  role: Role;
  tokenHash?: string;
}

const AUTH_PROTOCOL_PREFIX = "auth.";
const SCHEMA_VERSION = 1;
const ALARM_THROTTLE_MS = 5 * 60 * 1_000;
const PRESENCE_COALESCE_MS = 500;
const MAX_SNAPSHOT_BYTES = 768 * 1024;
const MAX_AUDIO_RING_CLIPS = 5;
const MAX_AUDIO_RING_BYTES = 1024 * 1024;
const AUTH_FAILURE_KEY = "authFailures";
const AUTH_FAILURE_WINDOW_MS = 60_000;
const MAX_AUTH_FAILURES_PER_WINDOW = 10;
const CLOSE_REASON_MAX_BYTES = 123;
const textEncoder = new TextEncoder();

interface CachedSegment {
  seq: number;
  id: string;
  json: string;
  segment: TranscriptSegment;
}

interface BufferedAudioClip {
  segmentId: string;
  frame: ArrayBuffer;
  bytes: number;
}

function safeCloseCode(code: number): number {
  if (code === 1004 || code === 1005 || code === 1006 || code === 1015) {
    return 1000;
  }
  return code >= 1000 && code < 5000 ? code : 1000;
}

function truncateUtf8(input: string, maxBytes: number): string {
  if (textEncoder.encode(input).byteLength <= maxBytes) return input;
  let out = "";
  let used = 0;
  for (const ch of input) {
    const len = textEncoder.encode(ch).byteLength;
    if (used + len > maxBytes) break;
    out += ch;
    used += len;
  }
  return out;
}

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
  private schemaReady = false;
  private metaCache: RoomMeta | null = null;
  private segmentCache: CachedSegment[] | null = null;
  private audioRing: BufferedAudioClip[] = [];
  private audioRingBytes = 0;
  private lastAlarmAt = 0;
  private lastPresenceAt = 0;
  private presenceTimer: ReturnType<typeof setTimeout> | null = null;
  private goneSockets = new WeakSet<WebSocket>();
  private authFailureTimestamps: number[] = [];
  private authFailuresLoaded = false;

  constructor(ctx: DurableObjectState, env: WorkerEnv) {
    super(ctx, env);
    // Reply to keepalive pings at the edge without waking the DO from hibernation.
    this.ctx.setWebSocketAutoResponse(
      new WebSocketRequestResponsePair(PING_FRAME, PONG_FRAME),
    );
  }

  private hasTable(name: string): boolean {
    return (
      this.ctx.storage.sql
        .exec<{ name: string }>(
          "SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?",
          name,
        )
        .toArray().length > 0
    );
  }

  private ensureSchema(): void {
    if (this.schemaReady) return;
    const version =
      this.ctx.storage.sql
        .exec<{ user_version: number }>("PRAGMA user_version")
        .toArray()[0]?.user_version ?? 0;
    if (version < SCHEMA_VERSION) {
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
      this.ctx.storage.sql.exec(`PRAGMA user_version = ${SCHEMA_VERSION}`);
    }
    this.schemaReady = true;
  }

  private readMeta(fallbackRoomId = ""): RoomMeta {
    if (this.metaCache) {
      return !this.metaCache.roomId && fallbackRoomId
        ? { ...this.metaCache, roomId: fallbackRoomId }
        : this.metaCache;
    }
    if (!this.schemaReady && !this.hasTable("meta")) {
      return createRoomMeta(fallbackRoomId, Date.now());
    }
    this.ensureSchema();
    const row = this.ctx.storage.sql
      .exec<MetaRow>(
        "SELECT room_id, host_token_hash, live, booth_audio, booth_voice, next_seq, created_at, last_activity_at FROM meta WHERE id = 1",
      )
      .toArray()[0];
    if (!row) {
      return createRoomMeta(fallbackRoomId, Date.now());
    }
    const meta: RoomMeta = {
      roomId: row.room_id,
      hostTokenHash: row.host_token_hash,
      live: row.live === 1,
      boothAudio: row.booth_audio === 1,
      boothVoice: isSupertonicVoice(row.booth_voice) ? row.booth_voice : null,
      nextSeq: row.next_seq,
      createdAt: row.created_at || row.last_activity_at,
      lastActivityAt: row.last_activity_at,
    };
    this.metaCache = meta;
    return meta;
  }

  private writeMeta(meta: RoomMeta): void {
    this.ensureSchema();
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
    this.metaCache = meta;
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

  private readCachedSegments(): CachedSegment[] {
    if (this.segmentCache) return this.segmentCache;
    if (!this.schemaReady && !this.hasTable("segments")) {
      return [];
    }
    this.ensureSchema();
    const cached = this.ctx.storage.sql
      .exec<SegmentRow>(
        "SELECT seq, id, src_lang, tgt_lang, source_text, translated_text, ts FROM segments ORDER BY seq ASC",
      )
      .toArray()
      .map((row) => {
        const segment = this.toSegment(row);
        return {
          seq: segment.seq,
          id: segment.id,
          json: JSON.stringify(segment),
          segment,
        };
      });
    this.segmentCache = cached;
    return cached;
  }

  private resetStorage(meta: RoomMeta): void {
    this.ensureSchema();
    this.ctx.storage.transactionSync(() => {
      this.ctx.storage.sql.exec("DELETE FROM segments");
      this.writeMeta(meta);
    });
    this.segmentCache = [];
    this.clearAudioRing();
  }

  private pushAudioRing(segmentId: string, frame: ArrayBuffer): void {
    if (frame.byteLength > MAX_AUDIO_RING_BYTES) return;
    const copy = frame.slice(0);
    this.audioRing.push({ segmentId, frame: copy, bytes: copy.byteLength });
    this.audioRingBytes += copy.byteLength;
    while (
      this.audioRing.length > MAX_AUDIO_RING_CLIPS ||
      this.audioRingBytes > MAX_AUDIO_RING_BYTES
    ) {
      const evicted = this.audioRing.shift();
      if (evicted) this.audioRingBytes -= evicted.bytes;
    }
  }

  private clearAudioRing(): void {
    this.audioRing = [];
    this.audioRingBytes = 0;
  }

  private countListeners(exclude?: WebSocket): number {
    const sockets = this.ctx.getWebSockets("listener");
    return exclude
      ? sockets.filter((ws) => ws !== exclude).length
      : sockets.length;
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

  private broadcastStatus(meta: RoomMeta, exclude?: WebSocket): void {
    this.broadcast(
      {
        type: "status",
        live: meta.live,
        boothAudio: meta.boothAudio,
        ...(meta.boothAudio && meta.boothVoice
          ? { boothVoice: meta.boothVoice }
          : {}),
      },
      exclude,
    );
  }

  private broadcastPresence(exclude?: WebSocket): void {
    const listenerCount = this.countListeners(exclude);
    const now = Date.now();
    if (
      listenerCount === 0 ||
      now - this.lastPresenceAt >= PRESENCE_COALESCE_MS
    ) {
      if (this.presenceTimer !== null) {
        clearTimeout(this.presenceTimer);
        this.presenceTimer = null;
      }
      this.lastPresenceAt = now;
      this.broadcast({ type: "presence", listenerCount }, exclude);
      return;
    }
    if (this.presenceTimer !== null) return;
    const waitMs = Math.max(
      1,
      PRESENCE_COALESCE_MS - (now - this.lastPresenceAt),
    );
    this.presenceTimer = setTimeout(() => {
      this.presenceTimer = null;
      this.lastPresenceAt = Date.now();
      this.broadcast({
        type: "presence",
        listenerCount: this.countListeners(),
      });
    }, waitMs);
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
    const target = fromMs + ROOM_TTL_MS;
    if (!force) {
      if (
        this.lastAlarmAt > 0 &&
        fromMs - this.lastAlarmAt < ALARM_THROTTLE_MS
      ) {
        return;
      }
      const existing = await this.ctx.storage.getAlarm();
      if (existing !== null && target - existing < ALARM_THROTTLE_MS) {
        this.lastAlarmAt = existing - ROOM_TTL_MS;
        return;
      }
    }
    this.lastAlarmAt = fromMs;
    await this.ctx.storage.setAlarm(target);
  }

  private notifySocketGone(ws: WebSocket): void {
    if (this.goneSockets.has(ws)) return;
    this.goneSockets.add(ws);
    const attachment = ws.deserializeAttachment() as SocketAttachment | null;
    if (attachment?.role === "listener") {
      // Workerd removes the closed socket from getWebSockets after this hook.
      this.broadcastPresence(ws);
      return;
    }
    if (attachment?.role === "host") {
      const remainingHosts = this.ctx
        .getWebSockets("host")
        .filter((socket) => socket !== ws).length;
      if (remainingHosts === 0) {
        this.clearAudioRing();
        const meta = this.readMeta();
        if (meta.boothAudio || meta.boothVoice !== null) {
          const updated: RoomMeta = {
            ...meta,
            boothAudio: false,
            boothVoice: null,
          };
          this.writeMeta(updated);
          this.broadcastStatus(updated, ws);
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

  private async loadAuthFailures(): Promise<void> {
    if (this.authFailuresLoaded) return;
    const stored = await this.ctx.storage.get<number[]>(AUTH_FAILURE_KEY);
    this.authFailureTimestamps = Array.isArray(stored)
      ? stored.filter((ts) => typeof ts === "number" && Number.isFinite(ts))
      : [];
    this.authFailuresLoaded = true;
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

  private async isAuthRateLimited(now: number): Promise<boolean> {
    await this.loadAuthFailures();
    this.pruneAuthFailures(now);
    return this.authFailureTimestamps.length >= MAX_AUTH_FAILURES_PER_WINDOW;
  }

  private async recordAuthFailure(now: number): Promise<void> {
    await this.loadAuthFailures();
    this.pruneAuthFailures(now);
    this.authFailureTimestamps.push(now);
    await this.ctx.storage.put(AUTH_FAILURE_KEY, this.authFailureTimestamps);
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
    const safeReason = truncateUtf8(reason, CLOSE_REASON_MAX_BYTES);
    for (const hostWs of this.ctx.getWebSockets("host")) {
      try {
        hostWs.close(4001, safeReason);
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
    meta: RoomMeta,
    listenerCount: number,
    segments: CachedSegment[],
    delta = false,
  ): { json: string; includedIds: Set<string> } {
    const headerFields = {
      type: "snapshot" as const,
      roomId: meta.roomId,
      live: meta.live,
      boothAudio: meta.boothAudio,
      ...(meta.boothAudio && meta.boothVoice
        ? { boothVoice: meta.boothVoice }
        : {}),
      epoch: meta.createdAt,
      ...(delta ? { delta: true } : {}),
      listenerCount,
    };
    const emptyJson = JSON.stringify({ ...headerFields, segments: [] });
    let totalBytes = textEncoder.encode(emptyJson).byteLength;
    let startIdx = segments.length;
    for (let i = segments.length - 1; i >= 0; i--) {
      const segBytes = textEncoder.encode(segments[i].json).byteLength + 1;
      if (totalBytes + segBytes > MAX_SNAPSHOT_BYTES) break;
      totalBytes += segBytes;
      startIdx = i;
    }
    const slice = startIdx === 0 ? segments : segments.slice(startIdx);
    const effectiveHeader =
      delta && startIdx > 0
        ? {
            type: "snapshot" as const,
            roomId: meta.roomId,
            live: meta.live,
            boothAudio: meta.boothAudio,
            ...(meta.boothAudio && meta.boothVoice
              ? { boothVoice: meta.boothVoice }
              : {}),
            epoch: meta.createdAt,
            listenerCount,
          }
        : headerFields;
    const prefix = JSON.stringify(effectiveHeader).slice(0, -1);
    const json = `${prefix},"segments":[${slice.map((s) => s.json).join(",")}]}`;
    const includedIds = new Set<string>();
    for (const item of slice) includedIds.add(item.id);
    return { json, includedIds };
  }

  private async clearRoomStorage(
    wasLive: boolean,
    hadBoothAudio = false,
    deleteAllWhenEmpty = false,
  ): Promise<void> {
    if (this.presenceTimer !== null) {
      clearTimeout(this.presenceTimer);
      this.presenceTimer = null;
    }
    this.clearAudioRing();
    this.segmentCache = [];
    this.metaCache = null;
    this.lastAlarmAt = 0;

    if (deleteAllWhenEmpty && this.ctx.getWebSockets().length === 0) {
      await this.ctx.storage.deleteAll();
      this.schemaReady = false;
      this.authFailureTimestamps = [];
      this.authFailuresLoaded = false;
      return;
    }
    if (this.schemaReady || this.hasTable("meta")) {
      this.ensureSchema();
      this.ctx.storage.transactionSync(() => {
        this.ctx.storage.sql.exec("DELETE FROM segments");
        this.ctx.storage.sql.exec("DELETE FROM meta");
      });
    }
    this.broadcastCleared(wasLive, hadBoothAudio);
    await this.ctx.storage.deleteAlarm();
  }

  private async ensureFresh(roomId: string, now: number): Promise<RoomMeta> {
    const current = this.readMeta(roomId);
    if (
      isRoomExpired(current, now) &&
      this.ctx.getWebSockets("host").length === 0
    ) {
      await this.clearRoomStorage(current.live, current.boothAudio, true);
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
      const isHost = verifyHostToken(
        meta,
        isHexHash(tokenHash) ? tokenHash : null,
      );
      const segmentCount = hosted ? this.readCachedSegments().length : 0;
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
      if (await this.isAuthRateLimited(now)) {
        return this.authRateLimitResponse(now);
      }
      const tokenHash = request.headers.get("x-host-token");
      if (!isHexHash(tokenHash)) {
        await this.recordAuthFailure(now);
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
        await this.recordAuthFailure(now);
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
      if (await this.isAuthRateLimited(now)) {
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
      const hasActiveHost = this.ctx.getWebSockets("host").length > 0;
      const effectiveMeta =
        hasActiveHost && isRoomExpired(current, now)
          ? { ...current, lastActivityAt: now }
          : current;
      const result = claimRoom(
        effectiveMeta.roomId ? effectiveMeta : { ...effectiveMeta, roomId },
        tokenHash,
        now,
        ROOM_TTL_MS,
        createOnly,
      );
      if (!result.ok) {
        if (result.reason === "passcode_mismatch") {
          await this.recordAuthFailure(now);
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
      if (await this.isAuthRateLimited(now)) {
        return this.authRateLimitResponse(now);
      }
      const tokenHash = parseWsAuthToken(protocolHeader);
      if (!verifyHostToken(meta, tokenHash)) {
        await this.recordAuthFailure(now);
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

    const activeMeta =
      role === "host" && meta.hostTokenHash !== null
        ? { ...meta, lastActivityAt: now }
        : meta;
    if (role === "host" && meta.hostTokenHash !== null) {
      this.writeMeta(activeMeta);
      await this.scheduleCleanup(now);
    }

    const sinceParam = url.searchParams.get("since");
    const epochParam = url.searchParams.get("epoch");
    const useDelta =
      role === "listener" &&
      sinceParam !== null &&
      epochParam !== null &&
      /^\d+$/.test(sinceParam) &&
      /^\d+$/.test(epochParam) &&
      activeMeta.createdAt > 0 &&
      Number(epochParam) === activeMeta.createdAt &&
      Number(sinceParam) < activeMeta.nextSeq;
    const allSegments = this.readCachedSegments();
    const snapshotSegments = useDelta
      ? allSegments.filter((item) => item.seq > Number(sinceParam))
      : allSegments;
    const listenerCount = this.countListeners();
    const { json, includedIds } = this.serializeBoundedSnapshot(
      activeMeta,
      listenerCount,
      snapshotSegments,
      useDelta,
    );
    try {
      server.send(json);
      if (useDelta && activeMeta.boothAudio && includedIds.size > 0) {
        for (const clip of this.audioRing) {
          if (includedIds.has(clip.segmentId)) {
            server.send(clip.frame);
          }
        }
      }
    } catch {
      // Client may have disconnected immediately after upgrade.
    }

    if (role === "listener") {
      this.broadcastPresence(server);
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
      const meta = this.verifyActiveHost(ws, attachment);
      if (!meta) return;
      const frame = decodeAudioFrame(message);
      if (!frame) {
        this.sendError(
          ws,
          "invalid_message",
          "Malformed or oversized audio frame.",
        );
        return;
      }
      if (!meta.live || !meta.boothAudio) {
        this.sendError(
          ws,
          "invalid_state",
          "Booth audio is not active for this room.",
        );
        return;
      }
      this.pushAudioRing(frame.segmentId, message);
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
      if (!msg.enabled) this.clearAudioRing();
      if (meta.boothAudio !== msg.enabled || meta.boothVoice !== nextVoice) {
        const updated: RoomMeta = {
          ...meta,
          boothAudio: msg.enabled,
          boothVoice: nextVoice,
          lastActivityAt: now,
        };
        this.writeMeta(updated);
        this.broadcastStatus(updated);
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
      const updated: RoomMeta = { ...meta, live: true, lastActivityAt: now };
      this.writeMeta(updated);
      await this.scheduleCleanup(now);
      if (!meta.live) {
        this.broadcastStatus(updated);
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
      this.clearAudioRing();
      const updated: RoomMeta = {
        ...meta,
        live: false,
        boothAudio: false,
        boothVoice: null,
        lastActivityAt: now,
      };
      this.writeMeta(updated);
      await this.scheduleCleanup(now, true);
      this.broadcastStatus(updated);
      return;
    }

    const segments = this.readCachedSegments();
    if (segments.some((item) => item.id === msg.id)) return;

    const wasLive = meta.live;
    const updated = appendSegment(meta, msg, now);
    this.ctx.storage.transactionSync(() => {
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
    });
    const minKeepSeq = updated.segment.seq - MAX_SEGMENTS;
    this.segmentCache = [
      ...segments.filter((item) => item.seq > minKeepSeq),
      {
        seq: updated.segment.seq,
        id: updated.segment.id,
        json: JSON.stringify(updated.segment),
        segment: updated.segment,
      },
    ];
    await this.scheduleCleanup(now);
    if (!wasLive) {
      this.broadcastStatus(updated.meta);
    }
    this.broadcast({
      type: "segment",
      segment: msg.hasAudio
        ? { ...updated.segment, hasAudio: true }
        : updated.segment,
    });
  }

  override webSocketClose(ws: WebSocket, code: number, reason: string): void {
    try {
      ws.close(
        safeCloseCode(code),
        truncateUtf8(reason, CLOSE_REASON_MAX_BYTES),
      );
    } catch {
      // Socket may already be closed.
    }
    this.notifySocketGone(ws);
  }

  override webSocketError(ws: WebSocket): void {
    try {
      ws.close(1011, "WebSocket error");
    } catch {
      // Socket may already be closed.
    }
    this.notifySocketGone(ws);
  }

  override async alarm(): Promise<void> {
    const now = Date.now();
    const meta = this.readMeta();
    const hostCount = this.ctx.getWebSockets("host").length;
    if (hostCount === 0 && isRoomExpired(meta, now)) {
      await this.clearRoomStorage(meta.live, meta.boothAudio, true);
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
