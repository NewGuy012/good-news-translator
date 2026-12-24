import { afterEach, describe, expect, test } from "bun:test";
import {
  type ConnectionState,
  RoomClient,
} from "../src/client/lib/room-client.ts";
import { TtsPlayer, splitSpeechChunks } from "../src/client/lib/tts.ts";
import { WakeLockController } from "../src/client/lib/wake-lock.ts";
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
  onstart: (() => void) | null;
  onend: (() => void) | null;
  onerror: ((event?: { error?: string }) => void) | null;
}

interface FakeVoice {
  name: string;
  lang: string;
  voiceURI: string;
  localService: boolean;
  default?: boolean;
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

function setupSpeechEnv(opts?: {
  userAgent?: string;
  voices?: FakeVoice[];
  withAudioSession?: boolean;
}) {
  const spoken: FakeUtterance[] = [];
  const events: string[] = [];
  const docTarget = new FakeEventTarget();
  let visibilityState: "visible" | "hidden" = "visible";
  const timers = new Map<
    number,
    { fn: () => void; interval: boolean; ms: number }
  >();
  let nextTimer = 1;
  const voices: FakeVoice[] = opts?.voices ?? [];
  const audioSession = opts?.withAudioSession ? { type: "auto" } : undefined;

  const speechSynthesis = {
    paused: false,
    speaking: false,
    pending: false,
    getVoices: () => voices,
    resume: () => {
      events.push("resume");
      speechSynthesis.paused = false;
    },
    cancel: () => {
      events.push("cancel");
      speechSynthesis.speaking = false;
      speechSynthesis.pending = false;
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

  Object.defineProperty(docTarget, "visibilityState", {
    configurable: true,
    get: () => visibilityState,
  });
  Object.defineProperty(globalThis, "document", {
    configurable: true,
    writable: true,
    value: docTarget,
  });
  Object.defineProperty(globalThis, "navigator", {
    configurable: true,
    writable: true,
    value: {
      userAgent:
        opts?.userAgent ??
        "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/138.0.0.0 Safari/537.36",
      maxTouchPoints: 0,
      ...(audioSession ? { audioSession } : {}),
    },
  });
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
      onstart: (() => void) | null = null;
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
  const fireShortestTimeout = () => {
    let bestId: number | null = null;
    let bestMs = Number.POSITIVE_INFINITY;
    for (const [id, entry] of timers) {
      if (entry.interval) continue;
      if (entry.ms < bestMs) {
        bestMs = entry.ms;
        bestId = id;
      }
    }
    if (bestId === null) return null;
    const entry = timers.get(bestId)!;
    timers.delete(bestId);
    entry.fn();
    return entry.ms;
  };
  const fireIntervals = () => {
    for (const entry of Array.from(timers.values())) {
      if (entry.interval) entry.fn();
    }
  };
  const flushMicrotasks = async (turns = 6) => {
    for (let i = 0; i < turns; i++) await Promise.resolve();
  };
  const setVisibility = (next: "visible" | "hidden") => {
    visibilityState = next;
    docTarget.emit("visibilitychange");
  };

  return {
    spoken,
    events,
    speechSynthesis,
    audioSession,
    fireNextTimeout,
    fireShortestTimeout,
    fireIntervals,
    flushMicrotasks,
    setVisibility,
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

  test("skips empty priming on Chromium, boosts catch-up speed, tracks backlog overflow past 6, and resets on stop", async () => {
    const env = setupSpeechEnv();
    const skipped: number[] = [];
    const player = new TtsPlayer({
      onSkipChange: (count) => skipped.push(count),
    });

    player.configure({ enabled: true, speed: 1.2, nativeVoiceUri: null });
    // Desktop Chromium must not emit an empty "" priming utterance that can wedge the queue.
    expect(env.spoken).toHaveLength(0);

    // Enqueue 8 lines: line 1 starts immediately at base rate, 7 remain -> line 2 dropped (MAX_BACKLOG=6).
    for (let i = 1; i <= 8; i++) player.enqueueText(`Line ${i}`, "en");
    expect(skipped).toEqual([1]);
    expect(env.spoken[0].text).toBe("Line 1");
    expect(env.spoken[0].rate).toBe(1.2);

    // Finish line 1 and verify line 3 plays at boosted catch-up rate (5 queued >= CATCH_UP_THRESHOLD).
    env.spoken[0].onstart?.();
    env.spoken[0].onend?.();
    await env.flushMicrotasks();
    expect(env.spoken[1].text).toBe("Line 3");
    expect(env.spoken[1].rate).toBeCloseTo(1.35, 5);

    player.stop();
    expect(skipped.at(-1)).toBe(0);
    player.dispose();
  });

  test("primes WebKit with space utterance, configures playback audioSession, and flushes stuck priming before live lines", async () => {
    const env = setupSpeechEnv({
      userAgent:
        "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1",
      withAudioSession: true,
    });
    const player = new TtsPlayer();

    player.configure({ enabled: true, speed: 1, nativeVoiceUri: null });
    expect(env.audioSession?.type).toBe("playback");
    expect(env.spoken).toHaveLength(1);
    expect(env.spoken[0].text).toBe(" ");
    expect(env.spoken[0].volume).toBe(0);

    // Live line arrives while priming is still stuck (onend never fired): player cancels priming and settles before speaking.
    player.enqueueText("Live verse", "en");
    expect(env.events.at(-1)).toBe("cancel");
    expect(env.spoken).toHaveLength(1);
    env.fireShortestTimeout();
    await env.flushMicrotasks();
    expect(env.spoken[1].text).toBe("Live verse");
    player.dispose();
  });

  test("syncs utterance.lang to voice.lang, falls back on synthesis-failed or start stall, and surfaces silent drops", async () => {
    const voices: FakeVoice[] = [
      {
        name: "Broken UK",
        lang: "en-GB",
        voiceURI: "broken-uk",
        localService: true,
      },
      {
        name: "Samantha",
        lang: "en-US",
        voiceURI: "samantha",
        localService: true,
        default: true,
      },
    ];
    const env = setupSpeechEnv({ voices });
    let blockedCount = 0;
    const player = new TtsPlayer({
      onPlaybackBlocked: () => {
        blockedCount += 1;
      },
    });
    player.configure({
      enabled: true,
      speed: 1,
      nativeVoiceUri: "broken-uk",
    });

    // Explicit voice uses its own BCP-47 lang and falls back to Samantha on synthesis-failed.
    player.enqueueText("First verse", "en");
    expect(env.spoken[0].voice).toBe(voices[0]);
    expect(env.spoken[0].lang).toBe("en-GB");
    env.spoken[0].onerror?.({ error: "synthesis-failed" });
    await env.flushMicrotasks();
    env.fireShortestTimeout();
    await env.flushMicrotasks();
    expect(env.spoken[1].text).toBe("First verse");
    expect(env.spoken[1].voice).toBe(voices[1]);
    expect(env.spoken[1].lang).toBe("en-US");
    env.spoken[1].onstart?.();
    env.spoken[1].onend?.();
    await env.flushMicrotasks();

    // Next line skips blacklisted broken-uk immediately, then stalls without onstart -> falls back to default voice (null) -> silent drop triggers blocked.
    player.enqueueText("Second verse", "en");
    expect(env.spoken[2].voice).toBe(voices[1]);
    env.fireShortestTimeout(); // 3500 ms start timeout on Samantha -> blacklists & retries with default (null)
    await env.flushMicrotasks();
    env.fireShortestTimeout(); // 60 ms cancel settle
    await env.flushMicrotasks();
    expect(env.spoken[3].text).toBe("Second verse");
    expect(env.spoken[3].voice).toBeNull();
    // Default voice is neither speaking nor pending and never starts -> surfaced as playback blocked.
    env.fireShortestTimeout();
    await env.flushMicrotasks();
    expect(blockedCount).toBe(1);
    player.dispose();
  });

  test("waits for cancel settle before speaking again, resumes paused synthesis on poll/visibility, and surfaces not-allowed", async () => {
    const env = setupSpeechEnv();
    let blockedCount = 0;
    const player = new TtsPlayer({
      onPlaybackBlocked: () => {
        blockedCount += 1;
      },
    });
    player.configure({ enabled: true, speed: 1, nativeVoiceUri: null });

    // Line 1 starts, then stalls mid-utterance: resume poll and visibilitychange unpause it.
    player.enqueueText("First line", "en");
    env.spoken[0].onstart?.();
    env.speechSynthesis.paused = true;
    env.fireIntervals();
    expect(env.events).toContain("resume");

    env.speechSynthesis.paused = true;
    env.setVisibility("visible");
    expect(env.speechSynthesis.paused).toBe(false);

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
    player.dispose();
  });

  test("speakNow replays even when disabled, supersedes prior replay, and stopReplay preserves queued live lines", async () => {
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
    env.fireShortestTimeout();
    await env.flushMicrotasks();
    expect(env.spoken[1].text).toBe("안녕하세요");
    expect(env.spoken[1].lang).toBe("ko-KR");
    env.spoken[1].onstart?.();
    env.spoken[1].onend?.();
    await env.flushMicrotasks();
    expect(done).toEqual(["first", "second"]);

    // Replay during live playback interrupts active line; stopReplay resumes queued live lines.
    player.configure({ enabled: true, speed: 1, nativeVoiceUri: null });
    player.enqueueText("Live 1", "en");
    player.enqueueText("Live 2", "en");
    const live1 = env.spoken.at(-1)!;
    expect(live1.text).toBe("Live 1");
    live1.onstart?.();

    player.speakNow("Replay line", "en", () => done.push("replay"));
    env.fireShortestTimeout();
    await env.flushMicrotasks();
    const replay = env.spoken.at(-1)!;
    expect(replay.text).toBe("Replay line");
    replay.onstart?.();

    player.stopReplay();
    await env.flushMicrotasks();
    env.fireShortestTimeout();
    await env.flushMicrotasks();
    expect(done).toEqual(["first", "second", "replay"]);
    expect(env.spoken.at(-1)?.text).toBe("Live 2");
    player.dispose();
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
    emitPageShow: (persisted: boolean) =>
      winTarget.emit("pageshow", { persisted }),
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

    // Non-persisted pageshow is ignored; persisted bfcache restore triggers immediate wake ping.
    const pingsBefore = env.sockets[2].sent.length;
    env.emitPageShow(false);
    expect(env.sockets[2].sent).toHaveLength(pingsBefore);
    env.emitPageShow(true);
    expect(env.sockets[2].sent).toHaveLength(pingsBefore + 1);
    expect(env.sockets[2].sent.at(-1)).toBe(PING_FRAME);

    // Auth close code 4001 stops reconnecting permanently.
    env.sockets[2].readyState = 3;
    env.sockets[2].emit("close", { code: 4001, reason: "deleted" });
    expect(authFailed).toBe(1);
    expect(states.at(-1)).toBe("closed");
    env.emitOnline();
    env.emitPageShow(true);
    expect(env.sockets).toHaveLength(3);

    client.close();
  });

  test("guards host auth probe against concurrent wake races and handles send errors safely", async () => {
    const env = setupWsEnv();
    let resolveStatus!: (res: Response) => void;
    const statusRequests: Array<{ url: string; token: string | null }> = [];
    const prevFetch = globalThis.fetch;
    try {
      globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
        const headers = new Headers(init?.headers);
        statusRequests.push({
          url:
            typeof input === "string"
              ? input
              : input instanceof URL
                ? input.toString()
                : input.url,
          token: headers.get("x-host-token"),
        });
        return new Promise<Response>((resolve) => {
          resolveStatus = resolve;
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

      // First failed handshake schedules retry; second triggers /api/rooms/:roomId auth probe.
      env.sockets[0].readyState = 3;
      env.sockets[0].emit("close", { code: 1006, reason: "" });
      expect(env.fireNext(false)).toBe(true);
      expect(env.sockets).toHaveLength(2);

      env.sockets[1].readyState = 3;
      env.sockets[1].emit("close", { code: 1006, reason: "" });
      expect(statusRequests).toEqual([
        { url: "/api/rooms/sunday", token: "token-hash" },
      ]);

      // Concurrent wake events during active probe must not open a parallel socket.
      env.setVisibility("visible");
      env.emitOnline();
      expect(env.sockets).toHaveLength(2);

      resolveStatus(Response.json({ isHost: false }, { status: 200 }));
      await Promise.resolve();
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
    } finally {
      globalThis.fetch = prevFetch;
    }
  });

  test("verifies host credentials after prior open: keeps reconnecting when still host, stops when expired or reclaimed", async () => {
    const env = setupWsEnv();
    const prevFetch = globalThis.fetch;
    const probeResponses = [{ isHost: true }, { isHost: false }];
    let probeIndex = 0;
    const states: ConnectionState[] = [];
    let authFailures = 0;

    try {
      globalThis.fetch = (() =>
        Promise.resolve(
          Response.json(probeResponses[probeIndex++] ?? { isHost: false }, {
            status: 200,
          }),
        )) as unknown as typeof fetch;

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

      // Establish connection first, then drop after room activity.
      env.sockets[0].open();
      expect(states.at(-1)).toBe("connected");
      env.sockets[0].readyState = 3;
      env.sockets[0].emit("close", { code: 1006, reason: "" });
      expect(env.fireNext(false)).toBe(true);
      expect(env.sockets).toHaveLength(2);

      // Transient outage: probe says isHost=true, so reconnect continues.
      env.sockets[1].readyState = 3;
      env.sockets[1].emit("close", { code: 1006, reason: "" });
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
      expect(authFailures).toBe(0);
      expect(states.at(-1)).toBe("reconnecting");
      expect(env.fireNext(false)).toBe(true);
      expect(env.sockets).toHaveLength(3);

      // Room expired/reclaimed: probe says isHost=false, so host exits cleanly.
      env.sockets[2].readyState = 3;
      env.sockets[2].emit("close", { code: 1006, reason: "" });
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
      expect(authFailures).toBe(1);
      expect(states.at(-1)).toBe("closed");
      env.emitOnline();
      expect(env.sockets).toHaveLength(3);

      hostClient.close();
    } finally {
      globalThis.fetch = prevFetch;
    }
  });
});

describe("WakeLockController concurrency", () => {
  test("deduplicates overlapping acquires and releases late sentinels after deactivation", async () => {
    const docTarget = new FakeEventTarget();
    Object.defineProperty(docTarget, "visibilityState", {
      configurable: true,
      get: () => "visible",
    });
    Object.defineProperty(globalThis, "document", {
      configurable: true,
      writable: true,
      value: docTarget,
    });

    const sentinels: Array<{ released: boolean; release(): Promise<void> }> =
      [];
    const pendingResolvers: Array<
      (s: { released: boolean; release(): Promise<void> }) => void
    > = [];
    Object.defineProperty(globalThis, "navigator", {
      configurable: true,
      writable: true,
      value: {
        wakeLock: {
          request: () =>
            new Promise((resolve) => {
              pendingResolvers.push(resolve);
            }),
        },
      },
    });

    const makeSentinel = () => {
      const target = new FakeEventTarget();
      const s = {
        released: false,
        addEventListener: (t: string, f: (e: unknown) => void) =>
          target.addEventListener(t, f),
        release: () => {
          s.released = true;
          return Promise.resolve();
        },
      };
      sentinels.push(s);
      return s;
    };

    const ctrl = new WakeLockController();
    const first = ctrl.setActive(true);
    // Concurrent setActive(true) and visibilitychange while request is pending must not open a second lock.
    const second = ctrl.setActive(true);
    docTarget.emit("visibilitychange");
    expect(pendingResolvers).toHaveLength(1);

    pendingResolvers[0](makeSentinel());
    await Promise.all([first, second]);
    expect(sentinels[0].released).toBe(false);

    await ctrl.setActive(false);
    expect(sentinels[0].released).toBe(true);

    // Deactivating while request is still in-flight releases the sentinel as soon as it resolves.
    const third = ctrl.setActive(true);
    expect(pendingResolvers).toHaveLength(2);
    await ctrl.setActive(false);
    pendingResolvers[1](makeSentinel());
    await third;
    expect(sentinels[1].released).toBe(true);
  });
});
