import {
  PING_FRAME,
  WS_PROTOCOL,
  type ClientMessage,
  type RoomStatus,
  type ServerMessage,
  isHexHash,
} from "../../shared/protocol.ts";

interface RoomStatusResult {
  status: RoomStatus | null;
  httpStatus: number | null;
}

async function fetchRoomStatusResult(
  roomId: string,
  options?: { tokenHash?: string; signal?: AbortSignal },
): Promise<RoomStatusResult> {
  try {
    const headers: Record<string, string> = {};
    if (options?.tokenHash && isHexHash(options.tokenHash)) {
      headers["x-host-token"] = options.tokenHash;
    }
    const res = await fetch(`/api/rooms/${encodeURIComponent(roomId)}`, {
      cache: "no-store",
      headers,
      signal: options?.signal,
    });
    if (!res.ok) return { status: null, httpStatus: res.status };
    const status = (await res.json()) as RoomStatus;
    return { status, httpStatus: res.status };
  } catch {
    return { status: null, httpStatus: null };
  }
}

export async function fetchRoomStatus(
  roomId: string,
  options?: { tokenHash?: string; signal?: AbortSignal },
): Promise<RoomStatus | null> {
  return (await fetchRoomStatusResult(roomId, options)).status;
}

export type ConnectionState =
  "connecting" | "connected" | "reconnecting" | "closed";

interface RoomClientOptions {
  roomId: string;
  role: "host" | "listener";
  hostTokenHash?: string;
  onMessage: (msg: ServerMessage) => void;
  onBinary?: (data: ArrayBuffer) => void;
  onStateChange: (state: ConnectionState) => void;
  onAuthFailure?: (reason: string) => void;
}

const PING_INTERVAL_MS = 25_000;
const PONG_TIMEOUT_MS = 8_000;
const WAKE_PING_TIMEOUT_MS = 4_000;
const HEALTH_PROBE_TIMEOUT_MS = 5_000;
const INTERIM_MAX_BUFFERED_BYTES = 64_000;

export class RoomClient {
  private ws: WebSocket | null = null;
  private disposed = false;
  private probing = false;
  private openedOnce = false;
  private retryCount = 0;
  private lastSeq = 0;
  private roomEpoch: number | null = null;
  private reconnectTimer: number | null = null;
  private pingTimer: number | null = null;
  private pongTimer: number | null = null;
  private readonly options: RoomClientOptions;

  private readonly handleWake = (): void => {
    if (this.disposed || this.probing) return;
    if (
      typeof document !== "undefined" &&
      document.visibilityState === "hidden"
    ) {
      return;
    }
    if (this.ws?.readyState === WebSocket.OPEN) {
      this.sendPing(WAKE_PING_TIMEOUT_MS);
      return;
    }
    if (this.ws?.readyState === WebSocket.CONNECTING) return;
    this.clearTimers();
    this.retryCount = 0;
    this.connect();
  };

  private readonly handlePageShow = (event: PageTransitionEvent): void => {
    if (event.persisted) {
      this.handleWake();
    }
  };

  constructor(options: RoomClientOptions) {
    this.options = options;
    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", this.handleWake);
    }
    if (typeof window !== "undefined") {
      window.addEventListener("online", this.handleWake);
      window.addEventListener("pageshow", this.handlePageShow);
    }
    this.connect();
  }

  send(msg: ClientMessage): boolean {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return false;
    if (
      msg.type === "interim" &&
      this.ws.bufferedAmount > INTERIM_MAX_BUFFERED_BYTES
    ) {
      return false;
    }
    try {
      this.ws.send(JSON.stringify(msg));
      return true;
    } catch {
      return false;
    }
  }

  sendBinary(data: ArrayBuffer | Uint8Array<ArrayBuffer>): boolean {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return false;
    try {
      this.ws.send(data);
      return true;
    } catch {
      return false;
    }
  }

  close(): void {
    this.disposed = true;
    this.clearTimers();
    this.detachWindowListeners();
    if (this.ws) {
      const ws = this.ws;
      this.ws = null;
      try {
        ws.close(1000, "Client closed");
      } catch {
        // Socket may already be closed.
      }
    }
    this.options.onStateChange("closed");
  }

  private detachWindowListeners(): void {
    if (typeof document !== "undefined") {
      document.removeEventListener("visibilitychange", this.handleWake);
    }
    if (typeof window !== "undefined") {
      window.removeEventListener("online", this.handleWake);
      window.removeEventListener("pageshow", this.handlePageShow);
    }
  }

  private sendPing(timeoutMs: number): void {
    const ws = this.ws;
    if (!ws || ws.readyState !== WebSocket.OPEN) return;
    try {
      ws.send(PING_FRAME);
    } catch {
      this.forceReconnect(ws);
      return;
    }
    if (this.pongTimer !== null) clearTimeout(this.pongTimer);
    this.pongTimer = window.setTimeout(() => {
      this.pongTimer = null;
      if (this.disposed || this.ws !== ws) return;
      this.forceReconnect(ws);
    }, timeoutMs);
  }

  private forceReconnect(ws: WebSocket): void {
    this.clearTimers();
    if (this.ws === ws) this.ws = null;
    try {
      ws.close();
    } catch {
      // Socket may already be dead.
    }
    if (!this.disposed) {
      this.scheduleReconnect();
    }
  }

  private connect(): void {
    if (this.disposed) return;
    const scheme = location.protocol === "https:" ? "wss:" : "ws:";
    const params = new URLSearchParams();
    if (this.options.role === "host") {
      params.set("role", "host");
    } else if (this.roomEpoch !== null && this.lastSeq > 0) {
      params.set("since", String(this.lastSeq));
      params.set("epoch", String(this.roomEpoch));
    }
    const query = params.size > 0 ? `?${params.toString()}` : "";
    const url = `${scheme}//${location.host}/ws/${encodeURIComponent(this.options.roomId)}${query}`;
    const protocols =
      this.options.role === "host" && this.options.hostTokenHash
        ? [WS_PROTOCOL, `auth.${this.options.hostTokenHash}`]
        : [WS_PROTOCOL];

    this.options.onStateChange(
      this.retryCount === 0 ? "connecting" : "reconnecting",
    );
    let ws: WebSocket;
    try {
      ws = new WebSocket(url, protocols);
    } catch {
      this.scheduleReconnect();
      return;
    }
    ws.binaryType = "arraybuffer";
    this.ws = ws;

    ws.addEventListener("open", () => {
      if (this.disposed || this.ws !== ws) return;
      this.openedOnce = true;
      this.retryCount = 0;
      this.options.onStateChange("connected");
      if (this.pingTimer !== null) clearInterval(this.pingTimer);
      this.pingTimer = window.setInterval(() => {
        this.sendPing(PONG_TIMEOUT_MS);
      }, PING_INTERVAL_MS);
    });

    ws.addEventListener("message", (event) => {
      if (this.disposed || this.ws !== ws) return;
      if (this.pongTimer !== null) {
        clearTimeout(this.pongTimer);
        this.pongTimer = null;
      }
      if (event.data instanceof ArrayBuffer) {
        this.options.onBinary?.(event.data);
        return;
      }
      if (typeof event.data !== "string") return;
      let parsed: unknown;
      try {
        parsed = JSON.parse(event.data);
      } catch {
        return;
      }
      if (
        typeof parsed !== "object" ||
        parsed === null ||
        !("type" in parsed)
      ) {
        return;
      }
      const msg = parsed as ServerMessage;
      if (msg.type === "snapshot") {
        if (typeof msg.epoch === "number") {
          this.roomEpoch = msg.epoch;
        }
        if (!msg.delta) {
          this.lastSeq = 0;
        }
        for (const seg of msg.segments) {
          if (seg.seq > this.lastSeq) this.lastSeq = seg.seq;
        }
      } else if (msg.type === "segment") {
        if (msg.segment.seq > this.lastSeq) this.lastSeq = msg.segment.seq;
      } else if (msg.type === "cleared") {
        this.lastSeq = 0;
      }
      this.options.onMessage(msg);
    });

    ws.addEventListener("close", (event) => {
      if (this.disposed || this.ws !== ws) return;
      this.clearTimers();
      this.ws = null;
      if (event.code >= 4000 && event.code < 5000) {
        this.disposed = true;
        this.detachWindowListeners();
        this.options.onStateChange("closed");
        this.options.onAuthFailure?.(event.reason);
        return;
      }
      if (
        this.options.role === "host" &&
        (this.retryCount >= 1 || (!this.openedOnce && event.code === 1006))
      ) {
        void this.probeAndReconnect();
        return;
      }
      this.scheduleReconnect();
    });
  }

  private async probeAndReconnect(): Promise<void> {
    if (this.probing) return;
    this.probing = true;
    try {
      const { status, httpStatus } = await fetchRoomStatusResult(
        this.options.roomId,
        {
          tokenHash: this.options.hostTokenHash,
          signal: AbortSignal.timeout(HEALTH_PROBE_TIMEOUT_MS),
        },
      );
      if (this.disposed || this.ws) return;
      if (
        httpStatus === 403 ||
        httpStatus === 429 ||
        status?.isHost === false
      ) {
        this.disposed = true;
        this.detachWindowListeners();
        this.options.onStateChange("closed");
        this.options.onAuthFailure?.(
          httpStatus === 429
            ? "Too many authentication attempts. Try again shortly."
            : "",
        );
        return;
      }
    } catch {
      if (this.disposed || this.ws) return;
    } finally {
      this.probing = false;
    }
    if (this.disposed || this.ws) return;
    this.scheduleReconnect();
  }

  private scheduleReconnect(): void {
    if (this.disposed) return;
    const base = Math.min(10_000, 800 * 2 ** this.retryCount);
    const delay = Math.round(base * (0.7 + Math.random() * 0.6));
    this.retryCount += 1;
    this.options.onStateChange("reconnecting");
    this.reconnectTimer = window.setTimeout(() => this.connect(), delay);
  }

  private clearTimers(): void {
    if (this.pingTimer !== null) {
      clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
    if (this.pongTimer !== null) {
      clearTimeout(this.pongTimer);
      this.pongTimer = null;
    }
    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }
}
