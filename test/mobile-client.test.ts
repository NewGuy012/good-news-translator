import { afterEach, describe, expect, test } from "bun:test";
import {
  type ConnectionState,
  RoomClient,
} from "../src/client/lib/room-client.ts";
import { TtsPlayer, splitSpeechChunks } from "../src/client/lib/tts.ts";
import { PING_FRAME } from "../src/shared/protocol.ts";

class FakeEventTarget {
  private listeners = new Map<string, Set<(event: unknown) => void>>();

  addEventListener(type: string, fn: (event: unknown) => void): void {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(fn);
  }

  removeEventListener(type: string, fn: (event: unknown) => void): void {
    this.listeners.get(type)?.delete(fn);
  }

  emit(type: string, event: unknown = {}): void {
    for (const fn of this.listeners.get(type) ?? []) fn(event);
  }
}

interface FakeUtterance {
  text: string;
  lang: string;
  rate: number;
  volume: number;
  voice: unknown;
  onend: (() => void) | null;
  onerror: ((event?: { error?: string }) => void) | null;
}

const savedGlobals = {
  window: globalThis.window,
  document: globalThis.document,
  navigator: globalThis.navigator,
  location: globalThis.location,
  WebSocket: globalThis.WebSocket,
  fetch: globalThis.fetch,
  SpeechSynthesisUtterance: globalThis.SpeechSynthesisUtterance,
  clearTimeout: globalThis.clearTimeout,
  clearInterval: globalThis.clearInterval,
};

function restoreGlobals(): void {
  const keys = [
    "window",
    "document",
    "navigator",
    "location",
    "WebSocket",
    "fetch",
    "clearTimeout",
    "clearInterval",
    "SpeechSynthesisUtterance",
  ] as const;
  for (const key of keys) {
    Object.defineProperty(globalThis, key, {
      configurable: true,
      writable: true,
      value: savedGlobals[key],
    });
  }
}

afterEach(restoreGlobals);

function setupSpeechEnv() {
  const spoken: FakeUtterance[] = [];
  const events: string[] = [];
  const timers = new Map<
    number,
    { fn: () => void; interval: boolean; ms: number }
  >();
  let nextTimer = 1;

  const speechSynthesis = {
    paused: false,
    getVoices: () => [],
    resume: () => {
      events.push("resume");
      speechSynthesis.paused = false;
    },
    cancel: () => {
      events.push("cancel");
    },
    speak: (u: FakeUtterance) => {
      events.push(`speak:${u.text}`);
      spoken.push(u);
    },
  };

  const fakeWindow = {
    speechSynthesis,
    setTimeout: (fn: () => void, ms: number) => {
      const id = nextTimer++;
      timers.set(id, { fn, interval: false, ms });
      return id;
    },
    clearTimeout: (id: number) => {
      timers.delete(id);
    },
    setInterval: (fn: () => void, ms: number) => {
      const id = nextTimer++;
      timers.set(id, { fn, interval: true, ms });
      return id;
    },
    clearInterval: (id: number) => {
      timers.delete(id);
    },
  };

  Object.defineProperty(globalThis, "clearTimeout", {
    configurable: true,
    writable: true,
    value: fakeWindow.clearTimeout,
  });
  Object.defineProperty(globalThis, "clearInterval", {
    configurable: true,
    writable: true,
    value: fakeWindow.clearInterval,
  });
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    writable: true,
    value: fakeWindow,
  });
  Object.defineProperty(globalThis, "SpeechSynthesisUtterance", {
    configurable: true,
    writable: true,
    value: class implements FakeUtterance {
      text: string;
      lang = "";
      rate = 1;
      volume = 1;
      voice: unknown = null;
      onend: (() => void) | null = null;
      onerror: ((event?: { error?: string }) => void) | null = null;
      constructor(text: string) {
        this.text = text;
      }
    },
  });

  const fireNextTimeout = () => {
    for (const [id, entry] of timers) {
      if (entry.interval) continue;
      timers.delete(id);
      entry.fn();
      return entry.ms;
    }
    return null;
  };
  const fireIntervals = () => {
    for (const entry of Array.from(timers.values())) {
      if (entry.interval) entry.fn();
    }
  };
  const flushMicrotasks = async (turns = 6) => {
    for (let i = 0; i < turns; i++) await Promise.resolve();
  };

  return {
    spoken,
    events,
    speechSynthesis,
    fireNextTimeout,
    fireIntervals,
    flushMicrotasks,
  };
}

describe("TtsPlayer device voice hardening", () => {
  test("splits long lines into short sentence/clause chunks without breaking short lines", () => {
    expect(splitSpeechChunks("Grace and peace to you.")).toEqual([
      "Grace and peace to you.",
    ]);
    const longSentence =
      "We were most joyfully delighted when we saw the star, and when we entered the house we saw the child with his mother Mary, and we bowed down and worshiped him together.";
    const chunks = splitSpeechChunks(longSentence, 120);
    expect(chunks.length).toBeGreaterThan(1);
    for (const chunk of chunks) {
      expect(chunk.length).toBeLessThanOrEqual(120);
    }
    expect(chunks.join(" ")).toBe(longSentence);
  });

  test("unlocks speech, boosts catch-up speed, tracks backlog overflow past 6, and resets on stop", async () => {
    const env = setupSpeechEnv();
    const skipped: number[] = [];
    const player = new TtsPlayer({
      onSkipChange: (count) => skipped.push(count),
    });

    player.configure({ enabled: true, speed: 1.2, nativeVoiceUri: null });
    // Priming utterance unlocks iOS Safari inside gesture.
    expect(env.spoken).toHaveLength(1);
    expect(env.spoken[0].volume).toBe(0);
    env.spoken[0].onend?.();

    // Enqueue 8 lines: line 1 starts immediately at base rate, 7 remain -> line 2 dropped (MAX_BACKLOG=6).
    for (let i = 1; i <= 8; i++) player.enqueueText(`Line ${i}`, "en");
    expect(skipped).toEqual([1]);
    expect(env.spoken[1].text).toBe("Line 1");
    expect(env.spoken[1].rate).toBe(1.2);

    // Finish line 1 and verify line 3 plays at boosted catch-up rate (5 queued >= CATCH_UP_THRESHOLD).
    env.spoken[1].onend?.();
    await env.flushMicrotasks();
    expect(env.spoken[2].text).toBe("Line 3");
    expect(env.spoken[2].rate).toBeCloseTo(1.35, 5);

    player.stop();
    expect(skipped.at(-1)).toBe(0);
  });

  test("waits for cancel settle before speaking again, resumes paused synthesis, and surfaces not-allowed", async () => {
    const env = setupSpeechEnv();
    let blockedCount = 0;
    const player = new TtsPlayer({
      onPlaybackBlocked: () => {
        blockedCount += 1;
      },
    });
    player.configure({ enabled: true, speed: 1, nativeVoiceUri: null });
    env.spoken[0].onend?.();

    // Line 1 stalls mid-utterance: resume poll unpauses it.
    player.enqueueText("First line", "en");
    env.speechSynthesis.paused = true;
    env.fireIntervals();
    expect(env.events).toContain("resume");

    // Watchdog cancels stuck line 1 and queues line 2 only after settle delay.
    player.enqueueText("Second line", "en");
    const countBeforeWatchdog = env.spoken.length;
    env.fireNextTimeout();
    await env.flushMicrotasks();
    expect(env.events.at(-1)).toBe("cancel");
    expect(env.spoken).toHaveLength(countBeforeWatchdog);

    // Firing the settle timer now speaks line 2 cleanly.
    const settleMs = env.fireNextTimeout();
    expect(settleMs).toBeGreaterThan(0);
    await env.flushMicrotasks();
    expect(env.spoken.at(-1)?.text).toBe("Second line");

    // not-allowed error reports blocked and stops queue.
    env.spoken.at(-1)?.onerror?.({ error: "not-allowed" });
    await env.flushMicrotasks();
    expect(blockedCount).toBe(1);
  });

  test("speakNow replays even when disabled, supersedes prior replay, and preserves queued live lines", async () => {
    const env = setupSpeechEnv();
    const player = new TtsPlayer();
    player.configure({ enabled: false, speed: 1.25, nativeVoiceUri: null });

    const done: string[] = [];
    player.speakNow("First line", "en", () => done.push("first"));
    expect(env.spoken).toHaveLength(1);
    expect(env.spoken[0].lang).toBe("en-US");
    expect(env.spoken[0].rate).toBe(1.25);

    // Supersede first replay with Korean replay; settle timer gates immediate speak().
    player.speakNow("안녕하세요", "ko", () => done.push("second"));
    await env.flushMicrotasks();
    expect(done).toEqual(["first"]);
    env.fireNextTimeout();
    await env.flushMicrotasks();
    expect(env.spoken[1].text).toBe("안녕하세요");
    expect(env.spoken[1].lang).toBe("ko-KR");
    env.spoken[1].onend?.();
    await env.flushMicrotasks();
    expect(done).toEqual(["first", "second"]);

    // Replay during live playback interrupts active line and resumes queued live lines afterward.
    player.configure({ enabled: true, speed: 1, nativeVoiceUri: null });
    env.spoken.at(-1)?.onend?.();
    player.enqueueText("Live 1", "en");
    player.enqueueText("Live 2", "en");
    env.fireNextTimeout();
    await env.flushMicrotasks();
    const live1 = env.spoken.at(-1)!;
    expect(live1.text).toBe("Live 1");

    player.speakNow("Replay line", "en", () => done.push("replay"));
    env.fireNextTimeout();
    await env.flushMicrotasks();
    const replay = env.spoken.at(-1)!;
    expect(replay.text).toBe("Replay line");

    replay.onend?.();
    await env.flushMicrotasks();
    env.fireNextTimeout();
    await env.flushMicrotasks();
    expect(done).toEqual(["first", "second", "replay"]);
    expect(env.spoken.at(-1)?.text).toBe("Live 2");
  });
});

interface FakeWs extends FakeEventTarget {
  readyState: number;
  sent: string[];
  closeCalls: Array<{ code?: number; reason?: string }>;
  throwOnSend: boolean;
  send(data: string): void;
  close(code?: number, reason?: string): void;
}

function setupWsEnv() {
  const sockets: FakeWs[] = [];
  const winTarget = new FakeEventTarget();
  const docTarget = new FakeEventTarget();
  const timers = new Map<number, { fn: () => void; interval: boolean }>();
  let nextTimer = 1;
  let visibilityState: "visible" | "hidden" = "visible";

  const fakeWindow = {
    addEventListener: (t: string, f: (e: unknown) => void) =>
      winTarget.addEventListener(t, f),
    removeEventListener: (t: string, f: (e: unknown) => void) =>
      winTarget.removeEventListener(t, f),
    setTimeout: (fn: () => void) => {
      const id = nextTimer++;
      timers.set(id, { fn, interval: false });
      return id;
    },
    clearTimeout: (id: number) => timers.delete(id),
    setInterval: (fn: () => void) => {
      const id = nextTimer++;
      timers.set(id, { fn, interval: true });
      return id;
    },
    clearInterval: (id: number) => timers.delete(id),
  };

  Object.defineProperty(globalThis, "clearTimeout", {
    configurable: true,
    writable: true,
    value: fakeWindow.clearTimeout,
  });
  Object.defineProperty(globalThis, "clearInterval", {
    configurable: true,
    writable: true,
    value: fakeWindow.clearInterval,
  });
  Object.defineProperty(docTarget, "visibilityState", {
    configurable: true,
    get: () => visibilityState,
  });
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    writable: true,
    value: fakeWindow,
  });
  Object.defineProperty(globalThis, "document", {
    configurable: true,
    writable: true,
    value: docTarget,
  });
  Object.defineProperty(globalThis, "location", {
    configurable: true,
    writable: true,
    value: { protocol: "https:", host: "example.test" },
  });

  class MockWebSocket extends FakeEventTarget implements FakeWs {
    static readonly CONNECTING = 0;
    static readonly OPEN = 1;
    static readonly CLOSING = 2;
    static readonly CLOSED = 3;
    readyState = 0;
    sent: string[] = [];
    closeCalls: Array<{ code?: number; reason?: string }> = [];
    throwOnSend = false;
    constructor() {
      super();
      sockets.push(this);
    }
    send(data: string): void {
      if (this.throwOnSend) throw new Error("socket send failed");
      this.sent.push(data);
    }
    close(code?: number, reason?: string): void {
      this.closeCalls.push({ code, reason });
      this.readyState = 3;
      this.emit("close", { code: code ?? 1000, reason: reason ?? "" });
    }
    open(): void {
      this.readyState = 1;
      this.emit("open");
    }
  }
  Object.defineProperty(globalThis, "WebSocket", {
    configurable: true,
    writable: true,
    value: MockWebSocket,
  });

  return {
    sockets: sockets as unknown as MockWebSocket[],
    timers,
    fireNext: (interval: boolean) => {
      for (const [id, entry] of timers) {
        if (entry.interval !== interval) continue;
        if (!interval) timers.delete(id);
        entry.fn();
        return true;
      }
      return false;
    },
    setVisibility: (next: "visible" | "hidden") => {
      visibilityState = next;
      docTarget.emit("visibilitychange");
    },
    emitOnline: () => winTarget.emit("online"),
  };
}

describe("RoomClient mobile reconnect and liveness", () => {
  test("reconnects on server close 1000, pong timeout, and wake/online events, but stops on 4001 and close()", () => {
    const env = setupWsEnv();
    const states: ConnectionState[] = [];
    let authFailed = 0;
    const client = new RoomClient({
      roomId: "sunday",
      role: "listener",
      onMessage: () => {},
      onStateChange: (state) => states.push(state),
      onAuthFailure: () => {
        authFailed += 1;
      },
    });

    expect(env.sockets).toHaveLength(1);
    env.sockets[0].open();
    expect(states.at(-1)).toBe("connected");

    // Server-initiated clean close (e.g. DO eviction / deploy) must reconnect.
    env.sockets[0].readyState = 3;
    env.sockets[0].emit("close", { code: 1000, reason: "evicted" });
    expect(states.at(-1)).toBe("reconnecting");

    // visibilitychange to visible bypasses backoff immediately.
    env.setVisibility("visible");
    expect(env.sockets).toHaveLength(2);
    env.sockets[1].open();

    // Missing pong closes half-open socket and schedules reconnect.
    expect(env.fireNext(true)).toBe(true);
    expect(env.sockets[1].sent).toContain(PING_FRAME);
    expect(env.fireNext(false)).toBe(true);
    expect(env.sockets[1].closeCalls).toHaveLength(1);
    expect(states.at(-1)).toBe("reconnecting");

    // online event reconnects immediately.
    env.emitOnline();
    expect(env.sockets).toHaveLength(3);
    env.sockets[2].open();

    // Auth close code 4001 stops reconnecting permanently.
    env.sockets[2].readyState = 3;
    env.sockets[2].emit("close", { code: 4001, reason: "deleted" });
    expect(authFailed).toBe(1);
    expect(states.at(-1)).toBe("closed");
    env.emitOnline();
    expect(env.sockets).toHaveLength(3);

    client.close();
  });

  test("guards host auth probe against concurrent wake races and handles send errors safely", async () => {
    const env = setupWsEnv();
    let resolveHealth!: (res: Response) => void;
    let healthCalls = 0;
    globalThis.fetch = (() => {
      healthCalls += 1;
      return new Promise<Response>((resolve) => {
        resolveHealth = resolve;
      });
    }) as unknown as typeof fetch;

    const states: ConnectionState[] = [];
    let authFailures = 0;
    const hostClient = new RoomClient({
      roomId: "sunday",
      role: "host",
      hostTokenHash: "token-hash",
      onMessage: () => {},
      onStateChange: (state) => states.push(state),
      onAuthFailure: () => {
        authFailures += 1;
      },
    });

    // First failed handshake schedules retry; second triggers /api/health probe.
    env.sockets[0].readyState = 3;
    env.sockets[0].emit("close", { code: 1006, reason: "" });
    expect(env.fireNext(false)).toBe(true);
    expect(env.sockets).toHaveLength(2);

    env.sockets[1].readyState = 3;
    env.sockets[1].emit("close", { code: 1006, reason: "" });
    expect(healthCalls).toBe(1);

    // Concurrent wake events during active probe must not open a parallel socket.
    env.setVisibility("visible");
    env.emitOnline();
    expect(env.sockets).toHaveLength(2);

    resolveHealth(new Response("ok", { status: 200 }));
    await Promise.resolve();
    await Promise.resolve();
    expect(authFailures).toBe(1);
    expect(states.at(-1)).toBe("closed");

    // Listeners were detached on auth failure; subsequent wake does nothing.
    env.emitOnline();
    expect(env.sockets).toHaveLength(2);

    // send() returns false without throwing when ws.send throws.
    const listener = new RoomClient({
      roomId: "sunday",
      role: "listener",
      onMessage: () => {},
      onStateChange: () => {},
    });
    const ws = env.sockets[2];
    ws.open();
    ws.throwOnSend = true;
    expect(listener.send({ type: "start" })).toBe(false);
    listener.close();
    hostClient.close();
  });
});
