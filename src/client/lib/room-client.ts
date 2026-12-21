import type { ClientMessage, ServerMessage } from "../../shared/protocol.ts";

export type ConnectionState =
  "connecting" | "connected" | "reconnecting" | "closed";

export interface RoomClientOptions {
  roomId: string;
  role: "host" | "listener";
  hostTokenHash?: string;
  onMessage: (msg: ServerMessage) => void;
  onStateChange: (state: ConnectionState) => void;
}

const WS_PROTOCOL = "gnt-v1";
const PING_INTERVAL_MS = 25_000;

export class RoomClient {
  private ws: WebSocket | null = null;
  private disposed = false;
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
    this.ws = ws;

    ws.addEventListener("open", () => {
      if (this.disposed) return;
      this.retryCount = 0;
      this.options.onStateChange("connected");
      this.pingTimer = window.setInterval(() => {
        this.send({ type: "ping" });
      }, PING_INTERVAL_MS);
    });

    ws.addEventListener("message", (event) => {
      if (typeof event.data !== "string") return;
      try {
        const msg = JSON.parse(event.data) as ServerMessage;
        this.options.onMessage(msg);
      } catch {
        // Ignore malformed frames.
      }
    });

    ws.addEventListener("close", (event) => {
      this.clearTimers();
      if (this.ws === ws) this.ws = null;
      if (this.disposed || event.code === 1000) return;
      const delay = Math.min(10_000, 800 * 2 ** this.retryCount);
      this.retryCount += 1;
      this.options.onStateChange("reconnecting");
      this.reconnectTimer = window.setTimeout(() => this.connect(), delay);
    });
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
