import { afterEach, describe, expect, test } from "bun:test";
import {
  type ConnectionState,
  RoomClient,
} from "../src/client/lib/room-client.ts";
import { TtsPlayer } from "../src/client/lib/tts.ts";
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

interface FakeAudioInstance {
  src: string;
  preload: string;
  defaultPlaybackRate: number;
  playbackRate: number;
  preservesPitch: boolean;
  webkitPreservesPitch: boolean;
  ended: boolean;
  paused: boolean;
  onended: (() => void) | null;
  onerror: (() => void) | null;
  onabort: (() => void) | null;
  onpause: (() => void) | null;
  playCount: number;
  pause(): void;
  removeAttribute(name: string): void;
  play(): Promise<void>;
}

const savedGlobals = {
  window: globalThis.window,
  document: globalThis.document,
  navigator: globalThis.navigator,
  location: globalThis.location,
  Audio: globalThis.Audio,
  MediaMetadata: globalThis.MediaMetadata,
  WebSocket: globalThis.WebSocket,
  fetch: globalThis.fetch,
  SpeechSynthesisUtterance: globalThis.SpeechSynthesisUtterance,
  createObjectURLDesc: Object.getOwnPropertyDescriptor(URL, "createObjectURL"),
  revokeObjectURLDesc: Object.getOwnPropertyDescriptor(URL, "revokeObjectURL"),
  clearTimeout: globalThis.clearTimeout,
  clearInterval: globalThis.clearInterval,
};

function restoreGlobals(): void {
  const keys = [
    "window",
    "document",
    "navigator",
    "location",
    "Audio",
    "MediaMetadata",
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
  if (savedGlobals.createObjectURLDesc) {
    Object.defineProperty(
      URL,
      "createObjectURL",
      savedGlobals.createObjectURLDesc,
    );
  }
  if (savedGlobals.revokeObjectURLDesc) {
    Object.defineProperty(
      URL,
      "revokeObjectURL",
      savedGlobals.revokeObjectURLDesc,
    );
  }
}

afterEach(restoreGlobals);

function makeClip(segmentId: string) {
  return {
    header: {
      segmentId,
      lang: "en" as const,
      codec: "mp3" as const,
    },
    payload: new Uint8Array([1, 2, 3, 4]),
  };
}

function setupAudioEnv(
  playImpl: (el: FakeAudioInstance) => Promise<void> = () => Promise.resolve(),
) {
  const audios: FakeAudioInstance[] = [];
  const handlers = new Map<string, (() => void) | null>();
  const mediaSession = {
    metadata: null as unknown,
    playbackState: "none",
    setActionHandler: (action: string, handler: (() => void) | null) => {
      handlers.set(action, handler);
    },
  };
  let nextTimer = 1;
  const fakeWindow = {
    setTimeout: (fn: () => void, ms: number) => {
      void fn;
      void ms;
      return nextTimer++;
    },
    clearTimeout: () => {},
  };

  Object.defineProperty(globalThis, "window", {
    configurable: true,
    writable: true,
    value: fakeWindow,
  });
  Object.defineProperty(globalThis, "navigator", {
    configurable: true,
    writable: true,
    value: { mediaSession },
  });
  Object.defineProperty(globalThis, "MediaMetadata", {
    configurable: true,
    writable: true,
    value: class {
      title: string;
      artist: string;
      constructor(init: { title: string; artist: string }) {
        this.title = init.title;
        this.artist = init.artist;
      }
    },
  });
  Object.defineProperty(globalThis, "Audio", {
    configurable: true,
    writable: true,
    value: class implements FakeAudioInstance {
      src = "";
      preload = "";
      defaultPlaybackRate = 1;
      playbackRate = 1;
      preservesPitch = false;
      webkitPreservesPitch = false;
      ended = false;
      paused = false;
      onended: (() => void) | null = null;
      onerror: (() => void) | null = null;
      onabort: (() => void) | null = null;
      onpause: (() => void) | null = null;
      playCount = 0;
      constructor() {
        audios.push(this);
      }
      pause(): void {
        this.paused = true;
      }
      removeAttribute(name: string): void {
        if (name === "src") this.src = "";
      }
      play(): Promise<void> {
        this.playCount += 1;
        return playImpl(this);
      }
    },
  });
  URL.createObjectURL = () => `blob:test-${audios.length}`;
  URL.revokeObjectURL = () => {};

  return { audios, mediaSession, handlers };
}

describe("TtsPlayer mobile hardening", () => {
  test("sets defaultPlaybackRate and playbackRate with catch-up boost, tracks skipped backlog, and resets on stop", async () => {
    const { audios, mediaSession, handlers } = setupAudioEnv();
    const skipped: number[] = [];
    const actions: string[] = [];
    const player = new TtsPlayer({
      onSkipChange: (count) => skipped.push(count),
      onMediaAction: (action) => actions.push(action),
    });

    player.configure({
      enabled: true,
      mode: "broadcast",
      speed: 1.2,
      nativeVoiceUri: null,
    });
    const el = audios[0];
    expect(el.defaultPlaybackRate).toBe(1.2);
    expect(el.playbackRate).toBe(1.2);
    expect(el.preservesPitch).toBe(true);
    expect(el.webkitPreservesPitch).toBe(true);

    // Enqueue 5 clips: first starts playing immediately, 4 remain -> 1 dropped (MAX_BACKLOG=3).
    for (let i = 1; i <= 5; i++) player.enqueueBroadcast(makeClip(`s-${i}`));
    expect(skipped).toEqual([1]);
    expect(mediaSession.playbackState).toBe("playing");

    // Advance to clip 2 while 2 clips remain queued (>= CATCH_UP_THRESHOLD) -> +0.15x boost.
    el.ended = true;
    el.onended?.();
    await Promise.resolve();
    expect(el.defaultPlaybackRate).toBeCloseTo(1.35, 5);
    expect(el.playbackRate).toBeCloseTo(1.35, 5);

    handlers.get("pause")?.();
    expect(actions).toEqual(["pause"]);

    player.stop();
    expect(skipped.at(-1)).toBe(0);
    expect(mediaSession.playbackState).toBe("none");
    expect(handlers.get("play")).toBeNull();
  });

  test("un-wedges playback and reports blocked on unexpected pause and NotAllowedError", async () => {
    let failNotAllowed = false;
    const { audios, mediaSession } = setupAudioEnv((el) => {
      if (failNotAllowed && !el.src.startsWith("data:")) {
        return Promise.reject(
          Object.assign(new Error("blocked"), { name: "NotAllowedError" }),
        );
      }
      return Promise.resolve();
    });
    let blockedCount = 0;
    const player = new TtsPlayer({
      onPlaybackBlocked: () => {
        blockedCount += 1;
      },
    });
    player.configure({
      enabled: true,
      mode: "broadcast",
      speed: 1,
      nativeVoiceUri: null,
    });
    const el = audios[0];
    player.enqueueBroadcast(makeClip("s-1"));
    player.enqueueBroadcast(makeClip("s-2"));
    const playsBeforePause = el.playCount;

    // Simulate OS interruption (AirPods disconnect / incoming call).
    el.ended = false;
    el.onpause?.();
    await Promise.resolve();
    expect(blockedCount).toBe(1);
    expect(mediaSession.playbackState).toBe("paused");
    expect(el.playCount).toBe(playsBeforePause);

    // Resume and hit NotAllowedError from autoplay policy.
    failNotAllowed = true;
    player.configure({
      enabled: true,
      mode: "broadcast",
      speed: 1,
      nativeVoiceUri: null,
    });
    player.enqueueBroadcast(makeClip("s-3"));
    await Promise.resolve();
    await Promise.resolve();
    expect(blockedCount).toBe(2);
    expect(mediaSession.playbackState).toBe("paused");
  });

  test("speakNow replays with speechSynthesis even when disabled, supersedes prior replay, and pauses live audio without firing blocked", async () => {
    const { audios } = setupAudioEnv();
    const spoken: Array<{
      text: string;
      lang: string;
      rate: number;
      onend: (() => void) | null;
      onerror: (() => void) | null;
    }> = [];
    const speechSynthesis = {
      paused: false,
      getVoices: () => [],
      resume: () => {},
      cancel: () => {},
      speak: (u: {
        text: string;
        lang: string;
        rate: number;
        onend: (() => void) | null;
        onerror: (() => void) | null;
      }) => {
        spoken.push(u);
      },
    };
    Object.defineProperty(globalThis, "window", {
      configurable: true,
      writable: true,
      value: { ...globalThis.window, speechSynthesis },
    });
    Object.defineProperty(globalThis, "SpeechSynthesisUtterance", {
      configurable: true,
      writable: true,
      value: class {
        text: string;
        lang = "";
        rate = 1;
        voice: unknown = null;
        onend: (() => void) | null = null;
        onerror: (() => void) | null = null;
        constructor(text: string) {
          this.text = text;
        }
      },
    });

    let blockedCount = 0;
    const player = new TtsPlayer({
      onPlaybackBlocked: () => {
        blockedCount += 1;
      },
    });
    player.configure({
      enabled: false,
      mode: "broadcast",
      speed: 1.25,
      nativeVoiceUri: null,
    });

    const done: string[] = [];
    player.speakNow("First line", "en", () => done.push("first"));
    expect(spoken).toHaveLength(1);
    expect(spoken[0].lang).toBe("en-US");
    expect(spoken[0].rate).toBe(1.25);

    // Supersede first replay with second replay.
    player.speakNow("안녕하세요", "ko", () => done.push("second"));
    await Promise.resolve();
    expect(spoken).toHaveLength(2);
    expect(spoken[1].lang).toBe("ko-KR");
    expect(done).toEqual(["first"]);

    spoken[1].onend?.();
    await Promise.resolve();
    expect(done).toEqual(["first", "second"]);

    // Replay during live broadcast pauses audio element without firing blocked, then resumes queued clip.
    player.configure({
      enabled: true,
      mode: "broadcast",
      speed: 1,
      nativeVoiceUri: null,
    });
    player.enqueueBroadcast(makeClip("live-1"));
    const el = audios[0];
    const playsBeforeReplay = el.playCount;

    player.speakNow("Replay line", "en", () => done.push("replay"));
    expect(el.paused).toBe(true);
    expect(blockedCount).toBe(0);

    player.enqueueBroadcast(makeClip("live-2"));
    expect(el.playCount).toBe(playsBeforeReplay);

    spoken[2].onend?.();
    await Promise.resolve();
    expect(done).toEqual(["first", "second", "replay"]);
    expect(el.playCount).toBe(playsBeforeReplay + 1);
  });
});

interface FakeWs extends FakeEventTarget {
  readyState: number;
  sent: Array<string | ArrayBuffer>;
  closeCalls: Array<{ code?: number; reason?: string }>;
  binaryType: string;
  throwOnSend: boolean;
  send(data: string | ArrayBuffer): void;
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
    sent: Array<string | ArrayBuffer> = [];
    closeCalls: Array<{ code?: number; reason?: string }> = [];
    binaryType = "blob";
    throwOnSend = false;
    constructor() {
      super();
      sockets.push(this);
    }
    send(data: string | ArrayBuffer): void {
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

    // send() and sendBinary() return false without throwing when ws.send throws.
    const listener = new RoomClient({
      roomId: "sunday",
      role: "listener",
      onMessage: () => {},
      onStateChange: () => {},
    });
    const ws = env.sockets[2];
    ws.open();
    ws.throwOnSend = true;
    expect(listener.send({ type: "audio_sub", enabled: true })).toBe(false);
    expect(listener.sendBinary(new ArrayBuffer(4))).toBe(false);
    listener.close();
    hostClient.close();
  });
});
