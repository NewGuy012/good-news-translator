import {
  PING_FRAME,
  WS_PROTOCOL,
  type ClientMessage,
  type ServerMessage,
} from "../../shared/protocol.ts";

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

export class RoomClient {
  private ws: WebSocket | null = null;
  private disposed = false;
  private everOpened = false;
  private retryCount = 0;
  private reconnectTimer: number | null = null;
  private pingTimer: number | null = null;
  private readonly options: RoomClientOptions;

  constructor(options: RoomClientOptions) {
    this.options = options;
    this.connect();
  }

  send(msg: ClientMessage): boolean {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return false;
    this.ws.send(JSON.stringify(msg));
    return true;
  }

  sendBinary(data: ArrayBuffer): boolean {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return false;
    this.ws.send(data);
    return true;
  }

  close(): void {
    this.disposed = true;
    this.clearTimers();
    if (this.ws) {
      this.ws.close(1000, "Client closed");
      this.ws = null;
    }
    this.options.onStateChange("closed");
  }

  private connect(): void {
    if (this.disposed) return;
    const scheme = location.protocol === "https:" ? "wss:" : "ws:";
    const query = this.options.role === "host" ? "?role=host" : "";
    const url = `${scheme}//${location.host}/ws/${encodeURIComponent(this.options.roomId)}${query}`;
    const protocols =
      this.options.role === "host" && this.options.hostTokenHash
        ? [WS_PROTOCOL, `auth.${this.options.hostTokenHash}`]
        : [WS_PROTOCOL];

    this.options.onStateChange(
      this.retryCount === 0 ? "connecting" : "reconnecting",
    );
    const ws = new WebSocket(url, protocols);
    ws.binaryType = "arraybuffer";
    this.ws = ws;

    ws.addEventListener("open", () => {
      if (this.disposed) return;
      this.everOpened = true;
      this.retryCount = 0;
      this.options.onStateChange("connected");
      this.pingTimer = window.setInterval(() => {
        if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
        this.ws.send(PING_FRAME);
      }, PING_INTERVAL_MS);
    });

    ws.addEventListener("message", (event) => {
      if (this.disposed) return;
      if (event.data instanceof ArrayBuffer) {
        this.options.onBinary?.(event.data);
        return;
      }
      if (typeof event.data !== "string") return;
      let msg: ServerMessage;
      try {
        msg = JSON.parse(event.data) as ServerMessage;
      } catch {
        return;
      }
      this.options.onMessage(msg);
    });

    ws.addEventListener("close", (event) => {
      this.clearTimers();
      if (this.ws === ws) this.ws = null;
      if (this.disposed) return;
      if (event.code >= 4000 && event.code < 5000) {
        this.options.onStateChange("closed");
        this.options.onAuthFailure?.(event.reason);
        return;
      }
      if (event.code === 1000) {
        this.options.onStateChange("closed");
        return;
      }
      if (
        this.options.role === "host" &&
        !this.everOpened &&
        this.retryCount >= 1
      ) {
        void this.probeAndReconnect();
        return;
      }
      this.scheduleReconnect();
    });
  }

  private async probeAndReconnect(): Promise<void> {
    try {
      const res = await fetch("/api/health", { cache: "no-store" });
      if (this.disposed) return;
      if (res.ok) {
        this.options.onStateChange("closed");
        this.options.onAuthFailure?.("");
        return;
      }
    } catch {
      if (this.disposed) return;
    }
    this.scheduleReconnect();
  }

  private scheduleReconnect(): void {
    const delay = Math.min(10_000, 800 * 2 ** this.retryCount);
    this.retryCount += 1;
    this.options.onStateChange("reconnecting");
    this.reconnectTimer = window.setTimeout(() => this.connect(), delay);
  }

  private clearTimers(): void {
    if (this.pingTimer !== null) {
      clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }
}
