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
const PONG_TIMEOUT_MS = 8_000;
const WAKE_PING_TIMEOUT_MS = 4_000;

export class RoomClient {
  private ws: WebSocket | null = null;
  private disposed = false;
  private everOpened = false;
  private probing = false;
  private retryCount = 0;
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
    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.retryCount = 0;
    this.connect();
  };

  constructor(options: RoomClientOptions) {
    this.options = options;
    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", this.handleWake);
    }
    if (typeof window !== "undefined") {
      window.addEventListener("online", this.handleWake);
    }
    this.connect();
  }

  send(msg: ClientMessage): boolean {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return false;
    try {
      this.ws.send(JSON.stringify(msg));
      return true;
    } catch {
      return false;
    }
  }

  sendBinary(data: ArrayBuffer): boolean {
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
      if (this.disposed || this.ws !== ws) return;
      this.everOpened = true;
      this.retryCount = 0;
      this.options.onStateChange("connected");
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
      let msg: ServerMessage;
      try {
        msg = JSON.parse(event.data) as ServerMessage;
      } catch {
        return;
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
    if (this.probing) return;
    this.probing = true;
    try {
      const res = await fetch("/api/health", { cache: "no-store" });
      if (this.disposed || this.ws) return;
      if (res.ok) {
        this.disposed = true;
        this.detachWindowListeners();
        this.options.onStateChange("closed");
        this.options.onAuthFailure?.("");
        return;
      }
    } catch {
      if (this.disposed || this.ws) return;
    } finally {
      this.probing = false;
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
