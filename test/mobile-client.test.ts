import { afterEach, describe, expect, test } from "bun:test";
import {
  LEGACY_LISTENER_PREFS_STORAGE_KEY,
  LISTENER_PREFS_STORAGE_KEY,
  loadListenerPrefs,
  saveListenerPrefs,
} from "../src/client/lib/storage.ts";
import {
  type ConnectionState,
  RoomClient,
} from "../src/client/lib/room-client.ts";
import {
  TtsPlayer,
  formatNativeVoiceLabels,
  listNativeVoicesByLang,
  splitSpeechChunks,
} from "../src/client/lib/tts.ts";
import { WakeLockController } from "../src/client/lib/wake-lock.ts";
import { PING_FRAME, type ServerMessage } from "../src/shared/protocol.ts";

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
  caches: globalThis.caches,
  localStorage: globalThis.localStorage,
  Audio: (globalThis as { Audio?: unknown }).Audio,
  SpeechSynthesisUtterance: globalThis.SpeechSynthesisUtterance,
  clearTimeout: globalThis.clearTimeout,
  clearInterval: globalThis.clearInterval,
};
const savedCreateObjectURLDesc = Object.getOwnPropertyDescriptor(
  URL,
  "createObjectURL",
);
const savedRevokeObjectURLDesc = Object.getOwnPropertyDescriptor(
  URL,
  "revokeObjectURL",
);

function setGlobal(key: string, value: unknown): void {
  Object.defineProperty(globalThis, key, {
    configurable: true,
    writable: true,
    value,
  });
}

function restoreGlobals(): void {
  for (const [key, value] of Object.entries(savedGlobals)) {
    setGlobal(key, value);
  }
  if (savedCreateObjectURLDesc) {
    Object.defineProperty(URL, "createObjectURL", savedCreateObjectURLDesc);
  }
  if (savedRevokeObjectURLDesc) {
    Object.defineProperty(URL, "revokeObjectURL", savedRevokeObjectURLDesc);
  }
}

afterEach(restoreGlobals);

async function flushMicrotasks(turns = 6): Promise<void> {
  for (let i = 0; i < turns; i++) await Promise.resolve();
}

function createFakeDoc(initial: "visible" | "hidden" = "visible") {
  const target = new FakeEventTarget();
  let visibilityState = initial;
  Object.defineProperty(target, "visibilityState", {
    configurable: true,
    get: () => visibilityState,
  });
  setGlobal("document", target);
  return {
    target,
    setVisibility: (next: "visible" | "hidden") => {
      visibilityState = next;
      target.emit("visibilitychange");
    },
  };
}

function createFakeTimers() {
  const timers = new Map<
    number,
    { fn: () => void; interval: boolean; ms: number }
  >();
  let nextId = 1;
  const api = {
    setTimeout: (fn: () => void, ms = 0) => {
      const id = nextId++;
      timers.set(id, { fn, interval: false, ms });
      return id;
    },
    clearTimeout: (id: number) => {
      timers.delete(id);
    },
    setInterval: (fn: () => void, ms = 0) => {
      const id = nextId++;
      timers.set(id, { fn, interval: true, ms });
      return id;
    },
    clearInterval: (id: number) => {
      timers.delete(id);
    },
  };
  setGlobal("clearTimeout", api.clearTimeout);
  setGlobal("clearInterval", api.clearInterval);
  return {
    api,
    timers,
    fireShortestTimeout: () => {
      let bestId: number | null = null;
      let bestMs = Number.POSITIVE_INFINITY;
      for (const [id, entry] of timers) {
        if (!entry.interval && entry.ms < bestMs) {
          bestMs = entry.ms;
          bestId = id;
        }
      }
      if (bestId === null) return null;
      const entry = timers.get(bestId)!;
      timers.delete(bestId);
      entry.fn();
      return entry.ms;
    },
    fireNext: (interval: boolean) => {
      for (const [id, entry] of timers) {
        if (entry.interval !== interval) continue;
        if (!interval) timers.delete(id);
        entry.fn();
        return true;
      }
      return false;
    },
    fireIntervals: () => {
      for (const entry of Array.from(timers.values())) {
        if (entry.interval) entry.fn();
      }
    },
  };
}

function setupSpeechEnv(opts?: {
  userAgent?: string;
  voices?: FakeVoice[];
  withAudioSession?: boolean;
}) {
  const spoken: FakeUtterance[] = [];
  const events: string[] = [];
  const doc = createFakeDoc();
  const clock = createFakeTimers();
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

  setGlobal("navigator", {
    userAgent:
      opts?.userAgent ??
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/138.0.0.0 Safari/537.36",
    maxTouchPoints: 0,
    ...(audioSession ? { audioSession } : {}),
  });
  setGlobal("window", { speechSynthesis, ...clock.api });
  setGlobal(
    "SpeechSynthesisUtterance",
    class implements FakeUtterance {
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
  );

  return {
    spoken,
    events,
    speechSynthesis,
    audioSession,
    timers: clock.timers,
    fireShortestTimeout: clock.fireShortestTimeout,
    fireIntervals: clock.fireIntervals,
    setVisibility: doc.setVisibility,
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
    // Unspaced strings longer than maxLen hard-slice safely without infinite loops.
    const unspaced = "a".repeat(25);
    expect(splitSpeechChunks(unspaced, 10)).toEqual([
      "a".repeat(10),
      "a".repeat(10),
      "a".repeat(5),
    ]);
  });

  test("skips empty priming on Chromium, boosts catch-up speed gradually up to 1.6x, tracks backlog overflow past 4, and resets on stop", async () => {
    const env = setupSpeechEnv();
    const skipped: number[] = [];
    const player = new TtsPlayer({
      onSkipChange: (count) => skipped.push(count),
    });

    player.configure({ enabled: true, speed: 1.2, nativeVoiceUris: {} });
    // Desktop Chromium must not emit an empty "" priming utterance that can wedge the queue.
    expect(env.spoken).toHaveLength(0);

    // Enqueue 6 lines: line 1 starts immediately at base rate, 5 remain -> line 2 dropped (MAX_BACKLOG=4).
    for (let i = 1; i <= 6; i++) player.enqueueText(`Line ${i}`, "en");
    expect(skipped).toEqual([1]);
    expect(env.spoken[0].text).toBe("Line 1");
    expect(env.spoken[0].rate).toBe(1.2);

    // Finish line 1 -> line 3 plays with 3 queued (>= 2): +0.20x boost (1.40x).
    env.spoken[0].onstart?.();
    env.spoken[0].onend?.();
    await flushMicrotasks();
    expect(env.spoken[1].text).toBe("Line 3");
    expect(env.spoken[1].rate).toBeCloseTo(1.4, 5);

    // Drain line 3 (2 left -> 1.40x) and line 4 (1 left -> +0.10x = 1.30x).
    env.spoken[1].onstart?.();
    env.spoken[1].onend?.();
    await flushMicrotasks();
    expect(env.spoken[2].rate).toBeCloseTo(1.4, 5);
    env.spoken[2].onstart?.();
    env.spoken[2].onend?.();
    await flushMicrotasks();
    expect(env.spoken[3].text).toBe("Line 5");
    expect(env.spoken[3].rate).toBeCloseTo(1.3, 5);

    // Verify catch-up rate caps at 1.6x even when user speed is 1.5x with 2+ lines waiting.
    player.configure({ enabled: true, speed: 1.5, nativeVoiceUris: {} });
    env.spoken[3].onstart?.();
    env.spoken[3].onend?.();
    await flushMicrotasks();
    player.enqueueText("Extra 1", "en");
    player.enqueueText("Extra 2", "en");
    player.enqueueText("Extra 3", "en");
    env.spoken[4].onstart?.();
    env.spoken[4].onend?.();
    await flushMicrotasks();
    expect(env.spoken[5].rate).toBeCloseTo(1.6, 5);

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

    player.configure({ enabled: true, speed: 1, nativeVoiceUris: {} });
    expect(env.audioSession?.type).toBe("playback");
    expect(env.spoken).toHaveLength(1);
    expect(env.spoken[0].text).toBe(" ");
    expect(env.spoken[0].volume).toBe(0);

    // Live line arrives while priming is still stuck (onend never fired): player cancels priming and settles before speaking.
    player.enqueueText("Live verse", "en");
    expect(env.events.at(-1)).toBe("cancel");
    expect(env.spoken).toHaveLength(1);
    env.fireShortestTimeout();
    await flushMicrotasks();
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
      nativeVoiceUris: { en: "broken-uk" },
    });

    // Explicit voice uses its own BCP-47 lang and falls back to Samantha on synthesis-failed.
    player.enqueueText("First verse", "en");
    expect(env.spoken[0].voice).toBe(voices[0]);
    expect(env.spoken[0].lang).toBe("en-GB");
    env.spoken[0].onerror?.({ error: "synthesis-failed" });
    await flushMicrotasks();
    env.fireShortestTimeout();
    await flushMicrotasks();
    expect(env.spoken[1].text).toBe("First verse");
    expect(env.spoken[1].voice).toBe(voices[1]);
    expect(env.spoken[1].lang).toBe("en-US");
    env.spoken[1].onstart?.();
    env.spoken[1].onend?.();
    await flushMicrotasks();

    // Next line skips blacklisted broken-uk immediately, then stalls without onstart -> falls back to default voice (null) -> silent drop triggers blocked.
    player.enqueueText("Second verse", "en");
    expect(env.spoken[2].voice).toBe(voices[1]);
    env.fireShortestTimeout(); // 3500 ms start timeout on Samantha -> blacklists & retries with default (null)
    await flushMicrotasks();
    env.fireShortestTimeout(); // 60 ms cancel settle
    await flushMicrotasks();
    expect(env.spoken[3].text).toBe("Second verse");
    expect(env.spoken[3].voice).toBeNull();
    // Default voice is neither speaking nor pending and never starts -> surfaced as playback blocked.
    env.fireShortestTimeout();
    await flushMicrotasks();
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
    player.configure({ enabled: true, speed: 1, nativeVoiceUris: {} });

    // Line 1 starts, then stalls mid-utterance: resume poll and visibilitychange unpause it.
    player.enqueueText("First line", "en");
    env.spoken[0].onstart?.();
    env.speechSynthesis.paused = true;
    env.fireIntervals();
    expect(env.events).toContain("resume");

    env.speechSynthesis.paused = true;
    env.speechSynthesis.speaking = true;
    env.setVisibility("visible");
    expect(env.speechSynthesis.paused).toBe(false);

    // Watchdog cancels stuck line 1 and queues line 2 only after settle delay.
    player.enqueueText("Second line", "en");
    const countBeforeWatchdog = env.spoken.length;
    env.fireShortestTimeout();
    await flushMicrotasks();
    expect(env.events.at(-1)).toBe("cancel");
    expect(env.spoken).toHaveLength(countBeforeWatchdog);

    // Firing the settle timer now speaks line 2 cleanly.
    const settleMs = env.fireShortestTimeout();
    expect(settleMs).toBeGreaterThan(0);
    await flushMicrotasks();
    expect(env.spoken.at(-1)?.text).toBe("Second line");

    // Visibility return cancels a zombie speechSynthesis lock left after idle playback.
    env.spoken.at(-1)?.onstart?.();
    env.spoken.at(-1)?.onend?.();
    await flushMicrotasks();
    env.speechSynthesis.speaking = true;
    const cancelsBefore = env.events.filter((e) => e === "cancel").length;
    env.setVisibility("visible");
    expect(env.events.filter((e) => e === "cancel")).toHaveLength(
      cancelsBefore + 1,
    );
    player.enqueueText("Third line", "en");
    env.fireShortestTimeout();
    await flushMicrotasks();
    expect(env.spoken.at(-1)?.text).toBe("Third line");

    // not-allowed error reports blocked and stops queue.
    env.spoken.at(-1)?.onerror?.({ error: "not-allowed" });
    await flushMicrotasks();
    expect(blockedCount).toBe(1);
    player.dispose();
  });

  test("speakNow replays even when disabled, supersedes prior replay, aborts multi-chunk replay on stop, and stopReplay preserves live lines", async () => {
    const env = setupSpeechEnv();
    const player = new TtsPlayer();
    player.configure({ enabled: false, speed: 1.25, nativeVoiceUris: {} });

    const done: string[] = [];
    player.speakNow("First line", "en", () => done.push("first"));
    expect(env.spoken).toHaveLength(1);
    expect(env.spoken[0].lang).toBe("en-US");
    expect(env.spoken[0].rate).toBe(1.25);

    // Supersede first replay with multi-chunk Korean replay; stopReplay between chunk 0 and 1 aborts chunk 1.
    player.speakNow("안녕하세요", "ko", () => done.push("second"));
    await flushMicrotasks();
    expect(done).toEqual(["first"]);
    env.fireShortestTimeout();
    await flushMicrotasks();
    expect(env.spoken[1].text).toBe("안녕하세요");
    expect(env.spoken[1].lang).toBe("ko-KR");
    env.spoken[1].onstart?.();
    env.spoken[1].onend?.();
    await flushMicrotasks();
    expect(done).toEqual(["first", "second"]);

    const twoChunk =
      "We were most joyfully delighted when we saw the star, and when we entered the house we saw the child with his mother Mary, and we bowed down and worshiped him together.";
    player.speakNow(twoChunk, "en", () => done.push("multi"));
    const chunk0 = env.spoken.at(-1)!;
    const countAfterChunk0 = env.spoken.length;
    chunk0.onstart?.();
    player.stopReplay();
    chunk0.onend?.();
    await flushMicrotasks();
    expect(env.spoken).toHaveLength(countAfterChunk0);
    expect(done).toEqual(["first", "second", "multi"]);

    // Replay during live playback interrupts active line; stopReplay resumes queued live lines.
    player.configure({ enabled: true, speed: 1, nativeVoiceUris: {} });
    player.enqueueText("Live 1", "en");
    player.enqueueText("Live 2", "en");
    env.fireShortestTimeout();
    await flushMicrotasks();
    const live1 = env.spoken.at(-1)!;
    expect(live1.text).toBe("Live 1");
    live1.onstart?.();

    player.speakNow("Replay line", "en", () => done.push("replay"));
    env.fireShortestTimeout();
    await flushMicrotasks();
    const replay = env.spoken.at(-1)!;
    expect(replay.text).toBe("Replay line");
    replay.onstart?.();

    player.stopReplay();
    await flushMicrotasks();
    env.fireShortestTimeout();
    await flushMicrotasks();
    expect(done).toEqual(["first", "second", "multi", "replay"]);
    expect(env.spoken.at(-1)?.text).toBe("Live 2");
    player.dispose();
  });

  test("defaults to US male voice, selects per-language configured voices independently, deduplicates voice lists, and disambiguates labels", async () => {
    const voices: FakeVoice[] = [
      {
        name: "Daniel (Enhanced)",
        lang: "en-GB",
        voiceURI: "daniel-gb",
        localService: true,
        default: true,
      },
      {
        name: "Samantha",
        lang: "en-US",
        voiceURI: "com.apple.voice.compact.en-US.Samantha",
        localService: true,
      },
      {
        name: "Samantha",
        lang: "en-US",
        voiceURI: "com.apple.voice.enhanced.en-US.Samantha",
        localService: true,
      },
      {
        name: "Samantha",
        lang: "en-US",
        voiceURI: "com.apple.voice.compact.en-US.Samantha",
        localService: true,
      },
      {
        name: "Aaron",
        lang: "en-US",
        voiceURI: "aaron-us",
        localService: true,
      },
      {
        name: "English United States",
        lang: "en-US",
        voiceURI: "en-us-x-iom-local",
        localService: true,
      },
      {
        name: "English United States",
        lang: "en-US",
        voiceURI: "en-us-x-iom-network",
        localService: false,
      },
      {
        name: "Yuna",
        lang: "ko-KR",
        voiceURI: "yuna-ko",
        localService: true,
      },
      {
        name: "Minsu",
        lang: "ko-KR",
        voiceURI: "minsu-ko",
        localService: true,
      },
    ];
    const env = setupSpeechEnv({ voices });
    const byLang = listNativeVoicesByLang();
    expect(byLang.en.map((v) => v.voiceURI)).toEqual([
      "aaron-us",
      "en-us-x-iom-local",
      "en-us-x-iom-network",
      "daniel-gb",
      "com.apple.voice.enhanced.en-US.Samantha",
      "com.apple.voice.compact.en-US.Samantha",
    ]);
    expect(byLang.ko.map((v) => v.voiceURI)).toEqual(["minsu-ko", "yuna-ko"]);

    expect(formatNativeVoiceLabels(byLang.en)).toEqual([
      "Aaron · en-US",
      "English United States · en-US (iom-local)",
      "English United States · en-US (iom-network)",
      "Daniel (Enhanced) · en-GB",
      "Samantha · en-US (enhanced)",
      "Samantha · en-US (compact)",
    ]);

    const player = new TtsPlayer();
    // Auto mode defaults to US male Aaron (beating Enhanced UK Daniel).
    player.configure({ enabled: false, speed: 1, nativeVoiceUris: {} });
    player.speakNow("Grace and peace.", "en");
    expect(env.spoken[0].voice).toBe(voices[4]);
    env.spoken[0].onstart?.();
    env.spoken[0].onend?.();
    await flushMicrotasks();

    // Per-language voice choices apply independently for English and Korean.
    player.configure({
      enabled: false,
      speed: 1,
      nativeVoiceUris: { en: "daniel-gb", ko: "yuna-ko" },
    });
    player.speakNow("Hello.", "en");
    expect(env.spoken[1].voice).toBe(voices[0]);
    env.spoken[1].onstart?.();
    env.spoken[1].onend?.();
    await flushMicrotasks();

    player.speakNow("안녕하세요.", "ko");
    expect(env.spoken[2].voice).toBe(voices[7]);
    player.dispose();
  });

  test("unlocks persistent Audio element, plays booth clips with catch-up pitch preservation, revokes URLs, replays without dropping queue, and handles NotAllowedError", async () => {
    const env = setupSpeechEnv();
    const createdUrls: string[] = [];
    const revokedUrls: string[] = [];
    let urlSeq = 0;
    URL.createObjectURL = () => {
      const url = `blob:clip-${++urlSeq}`;
      createdUrls.push(url);
      return url;
    };
    URL.revokeObjectURL = (url: string) => {
      revokedUrls.push(url);
    };

    const plays: Array<{ src: string; rate: number; muted: boolean }> = [];
    let removeAttrCalls = 0;
    let rejectNextPlay: Error | null = null;
    const instances: FakeAudio[] = [];
    class FakeAudio {
      src = "";
      muted = false;
      playsInline = false;
      preload = "";
      playbackRate = 1;
      defaultPlaybackRate = 1;
      preservesPitch = false;
      webkitPreservesPitch = false;
      currentTime = 0;
      style = { display: "" };
      onended: (() => void) | null = null;
      onerror: (() => void) | null = null;
      constructor() {
        instances.push(this);
      }
      setAttribute() {}
      removeAttribute() {
        removeAttrCalls += 1;
        this.src = "";
      }
      // Match HTMLMediaElement load algorithm reset of playbackRate.
      load() {
        this.playbackRate = this.defaultPlaybackRate;
      }
      pause() {}
      remove() {}
      play() {
        plays.push({
          src: this.src,
          rate: this.playbackRate,
          muted: this.muted,
        });
        if (rejectNextPlay) {
          const err = rejectNextPlay;
          rejectNextPlay = null;
          return Promise.reject(err);
        }
        return Promise.resolve();
      }
    }
    setGlobal("Audio", FakeAudio);

    let blocked = 0;
    const player = new TtsPlayer({
      onPlaybackBlocked: () => {
        blocked += 1;
      },
    });
    player.configure({ enabled: true, speed: 1, nativeVoiceUris: {} });
    // Silent WAV unlock fires synchronously inside enable gesture, unmuted so iOS/Android unlock real playback.
    expect(plays).toHaveLength(1);
    expect(plays[0].muted).toBe(false);
    expect(plays[0].src.startsWith("data:audio/wav;base64,")).toBe(true);

    // Enqueue 2 clips: clip 1 plays at 1.0x immediately (unmuted, preservesPitch=true).
    const blob = new Blob([new Uint8Array([1, 2, 3])], { type: "audio/mp4" });
    player.enqueueClip(blob);
    player.enqueueClip(blob);
    expect(plays[1]).toEqual({ src: "blob:clip-1", rate: 1, muted: false });
    expect(instances[0].preservesPitch).toBe(true);
    expect(instances[0].webkitPreservesPitch).toBe(true);

    // Replay interrupts c1 without dropping c2 and ignores catch-up boost; next live clip revokes replay URL.
    let replayDone = false;
    player.playClipNow(blob, () => {
      replayDone = true;
    });
    expect(revokedUrls).toEqual(["blob:clip-1"]);
    expect(plays[2].src).toBe("blob:clip-2");
    expect(plays[2].rate).toBe(1);
    instances[0].onended?.();
    await flushMicrotasks();
    expect(replayDone).toBe(true);
    expect(revokedUrls).toEqual(["blob:clip-1", "blob:clip-2"]);
    expect(plays[3].src).toBe("blob:clip-3");

    // Finish c2, enqueue 4 clips to verify catch-up rate boost (+0.20x at 2+ queued remaining).
    instances[0].onended?.();
    await flushMicrotasks();
    player.enqueueClip(blob);
    player.enqueueClip(blob);
    player.enqueueClip(blob);
    player.enqueueClip(blob);
    expect(plays[4].rate).toBe(1);
    const removesBeforeBackToBack = removeAttrCalls;
    instances[0].onended?.();
    await flushMicrotasks();
    expect(removeAttrCalls).toBe(removesBeforeBackToBack);
    expect(plays[5].rate).toBeCloseTo(1.2, 5);

    // NotAllowedError on play() triggers onPlaybackBlocked.
    const notAllowed = new Error("blocked");
    notAllowed.name = "NotAllowedError";
    rejectNextPlay = notAllowed;
    instances[0].onended?.();
    await flushMicrotasks();
    expect(blocked).toBe(1);
    expect(env.timers.size).toBe(0);

    // User speed > 1.0 survives load() and stalled clips advance via window watchdog timer.
    player.configure({ enabled: true, speed: 1.25, nativeVoiceUris: {} });
    player.enqueueClip(blob);
    expect(plays[plays.length - 1].rate).toBeCloseTo(1.25, 5);
    expect(env.timers.size).toBe(1);
    expect(env.fireShortestTimeout()).toBe(45_000);
    await flushMicrotasks();
    expect(env.timers.size).toBe(0);
    // CJK sentences split at the shorter ~65-char budget and honor CJK punctuation.
    const longKo = `${"주님의 은혜가 여러분 모두와 함께하시기를 간절히 축원합니다".repeat(3)}。아멘`;
    const koChunks = splitSpeechChunks(longKo);
    expect(koChunks.length).toBeGreaterThan(1);
    expect(koChunks.every((chunk) => chunk.length <= 65)).toBe(true);
    player.dispose();
  });
});

interface FakeWs extends FakeEventTarget {
  readyState: number;
  binaryType: string;
  sent: Array<string | ArrayBuffer | Uint8Array>;
  closeCalls: Array<{ code?: number; reason?: string }>;
  throwOnSend: boolean;
  send(data: string | ArrayBuffer | Uint8Array): void;
  close(code?: number, reason?: string): void;
}

function setupWsEnv() {
  const sockets: FakeWs[] = [];
  const winTarget = new FakeEventTarget();
  const doc = createFakeDoc();
  const clock = createFakeTimers();

  setGlobal("window", {
    addEventListener: (t: string, f: (e: unknown) => void) =>
      winTarget.addEventListener(t, f),
    removeEventListener: (t: string, f: (e: unknown) => void) =>
      winTarget.removeEventListener(t, f),
    ...clock.api,
  });
  setGlobal("location", { protocol: "https:", host: "example.test" });

  class MockWebSocket extends FakeEventTarget implements FakeWs {
    static readonly CONNECTING = 0;
    static readonly OPEN = 1;
    static readonly CLOSING = 2;
    static readonly CLOSED = 3;
    readyState = 0;
    binaryType = "";
    sent: Array<string | ArrayBuffer | Uint8Array> = [];
    closeCalls: Array<{ code?: number; reason?: string }> = [];
    throwOnSend = false;
    constructor() {
      super();
      sockets.push(this);
    }
    send(data: string | ArrayBuffer | Uint8Array): void {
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
  setGlobal("WebSocket", MockWebSocket);

  return {
    sockets: sockets as unknown as MockWebSocket[],
    timers: clock.timers,
    fireNext: clock.fireNext,
    setVisibility: doc.setVisibility,
    emitOnline: () => winTarget.emit("online"),
    emitPageShow: (persisted: boolean) =>
      winTarget.emit("pageshow", { persisted }),
  };
}

describe("RoomClient mobile reconnect and liveness", () => {
  test("handles messages, ping/pong timeouts, wake events, CLOSING wake without timer leaks, and 4001 stop", () => {
    const env = setupWsEnv();
    const states: ConnectionState[] = [];
    const received: ServerMessage[] = [];
    const binaryReceived: ArrayBuffer[] = [];
    let authFailed = 0;
    const client = new RoomClient({
      roomId: "sunday",
      role: "listener",
      onMessage: (msg) => received.push(msg),
      onBinary: (data) => binaryReceived.push(data),
      onStateChange: (state) => states.push(state),
      onAuthFailure: () => {
        authFailed += 1;
      },
    });

    expect(env.sockets).toHaveLength(1);
    expect(env.sockets[0].binaryType).toBe("arraybuffer");
    env.sockets[0].open();
    expect(states.at(-1)).toBe("connected");

    // Binary frames dispatch to onBinary and clear pongTimer; sendBinary forwards raw bytes.
    const binPayload = new Uint8Array([0x47, 0x4e, 0x54, 0x41]).buffer;
    expect(client.sendBinary(binPayload)).toBe(true);
    expect(env.sockets[0].sent.at(-1)).toBe(binPayload);
    expect(env.fireNext(true)).toBe(true);
    env.sockets[0].emit("message", { data: binPayload });
    expect(binaryReceived).toEqual([binPayload]);
    expect(env.fireNext(false)).toBe(false);

    // Valid JSON messages dispatch onMessage and clear pongTimer; bad JSON/typeless objects are ignored.
    expect(env.fireNext(true)).toBe(true);
    env.sockets[0].emit("message", { data: "not-json" });
    env.sockets[0].emit("message", { data: JSON.stringify({ hello: 1 }) });
    env.sockets[0].emit("message", {
      data: JSON.stringify({ type: "presence", listenerCount: 3 }),
    });
    expect(received).toEqual([{ type: "presence", listenerCount: 3 }]);
    // Pong timer was cleared by the message, so no timeout fires.
    expect(env.fireNext(false)).toBe(false);

    // sendPing throw forces immediate reconnect.
    env.sockets[0].throwOnSend = true;
    expect(env.fireNext(true)).toBe(true);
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

    // online event reconnects immediately; wake during CLOSING clears old pingTimer (never leaks intervals).
    env.emitOnline();
    expect(env.sockets).toHaveLength(3);
    env.sockets[2].open();
    env.sockets[2].readyState = 2; // WebSocket.CLOSING
    env.setVisibility("visible");
    expect(env.sockets).toHaveLength(4);
    env.sockets[3].open();
    const activeIntervals = Array.from(env.timers.values()).filter(
      (t) => t.interval,
    );
    expect(activeIntervals).toHaveLength(1);

    // Non-persisted pageshow is ignored; persisted bfcache restore triggers immediate wake ping.
    const pingsBefore = env.sockets[3].sent.length;
    env.emitPageShow(false);
    expect(env.sockets[3].sent).toHaveLength(pingsBefore);
    env.emitPageShow(true);
    expect(env.sockets[3].sent).toHaveLength(pingsBefore + 1);
    expect(env.sockets[3].sent.at(-1)).toBe(PING_FRAME);

    // Auth close code 4001 stops reconnecting permanently.
    env.sockets[3].readyState = 3;
    env.sockets[3].emit("close", { code: 4001, reason: "deleted" });
    expect(authFailed).toBe(1);
    expect(states.at(-1)).toBe("closed");
    env.emitOnline();
    env.emitPageShow(true);
    expect(env.sockets).toHaveLength(4);

    client.close();
  });

  test("guards host auth probe against concurrent wake/close races, network errors, and send throws", async () => {
    const env = setupWsEnv();
    let resolveStatus!: (res: Response) => void;
    const statusRequests: Array<{ url: string; token: string | null }> = [];
    setGlobal("fetch", (input: RequestInfo | URL, init?: RequestInit) => {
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
    });

    const states: ConnectionState[] = [];
    let authFailures = 0;
    const validHexToken = "a".repeat(64);
    const makeHost = () =>
      new RoomClient({
        roomId: "sunday",
        role: "host",
        hostTokenHash: validHexToken,
        onMessage: () => {},
        onStateChange: (state) => states.push(state),
        onAuthFailure: () => {
          authFailures += 1;
        },
      });

    const hostClient = makeHost();
    env.sockets[0].readyState = 3;
    env.sockets[0].emit("close", { code: 1006, reason: "" });
    expect(statusRequests).toEqual([
      { url: "/api/rooms/sunday", token: validHexToken },
    ]);

    // Concurrent wake events during active probe must not open a parallel socket.
    env.setVisibility("visible");
    env.emitOnline();
    expect(env.sockets).toHaveLength(1);

    resolveStatus(Response.json({ isHost: false }, { status: 200 }));
    await flushMicrotasks();
    expect(authFailures).toBe(1);
    expect(states.at(-1)).toBe("closed");
    env.emitOnline();
    expect(env.sockets).toHaveLength(1);

    // close() while probe res.json() is pending must not emit post-close authFailure or reconnect.
    let resolveJson!: (v: { isHost: boolean }) => void;
    setGlobal("fetch", () =>
      Promise.resolve({
        ok: true,
        status: 200,
        json: () => new Promise((r) => (resolveJson = r)),
      }),
    );
    const racingHost = makeHost();
    const baseIdx = env.sockets.length - 1;
    env.sockets[baseIdx].readyState = 3;
    env.sockets[baseIdx].emit("close", { code: 1006, reason: "" });
    await flushMicrotasks(2);
    racingHost.close();
    const statesAfterClose = states.length;
    resolveJson({ isHost: false });
    await flushMicrotasks();
    expect(authFailures).toBe(1);
    expect(states.length).toBe(statesAfterClose);
    expect(env.timers.size).toBe(0);

    // send() returns false without throwing when ws.send throws.
    const listener = new RoomClient({
      roomId: "sunday",
      role: "listener",
      onMessage: () => {},
      onStateChange: () => {},
    });
    const ws = env.sockets.at(-1)!;
    ws.open();
    ws.throwOnSend = true;
    expect(listener.send({ type: "start" })).toBe(false);
    listener.close();
    hostClient.close();
  });

  test("verifies host credentials after prior open: continues on isHost=true or network error, stops on isHost=false", async () => {
    const env = setupWsEnv();
    const responses: Array<() => Promise<Response>> = [
      () => Promise.reject(new TypeError("offline")),
      () => Promise.resolve(Response.json({ isHost: true }, { status: 200 })),
      () => Promise.resolve(Response.json({ isHost: false }, { status: 200 })),
    ];
    let probeIndex = 0;
    const states: ConnectionState[] = [];
    let authFailures = 0;
    setGlobal("fetch", () => (responses[probeIndex++] ?? responses[2])());

    const hostClient = new RoomClient({
      roomId: "sunday",
      role: "host",
      hostTokenHash: "b".repeat(64),
      onMessage: () => {},
      onStateChange: (state) => states.push(state),
      onAuthFailure: () => {
        authFailures += 1;
      },
    });

    env.sockets[0].open();
    expect(states.at(-1)).toBe("connected");
    env.sockets[0].readyState = 3;
    env.sockets[0].emit("close", { code: 1006, reason: "" });
    expect(env.fireNext(false)).toBe(true);

    // Network error during probe continues reconnecting without firing auth failure.
    env.sockets[1].readyState = 3;
    env.sockets[1].emit("close", { code: 1006, reason: "" });
    await flushMicrotasks();
    expect(authFailures).toBe(0);
    expect(states.at(-1)).toBe("reconnecting");
    expect(env.fireNext(false)).toBe(true);

    // Transient outage with isHost=true continues reconnecting.
    env.sockets[2].readyState = 3;
    env.sockets[2].emit("close", { code: 1006, reason: "" });
    await flushMicrotasks();
    expect(authFailures).toBe(0);
    expect(env.fireNext(false)).toBe(true);

    // Room expired/reclaimed: isHost=false exits cleanly.
    env.sockets[3].readyState = 3;
    env.sockets[3].emit("close", { code: 1006, reason: "" });
    await flushMicrotasks();
    expect(authFailures).toBe(1);
    expect(states.at(-1)).toBe("closed");
    hostClient.close();
  });
});

describe("WakeLockController concurrency", () => {
  test("deduplicates acquires, re-acquires after browser release, and releases late sentinels", async () => {
    const doc = createFakeDoc("visible");
    const sentinels: Array<{
      released: boolean;
      release(): Promise<void>;
      emitRelease(): void;
    }> = [];
    const pendingResolvers: Array<
      (s: { released: boolean; release(): Promise<void> }) => void
    > = [];
    setGlobal("navigator", {
      wakeLock: {
        request: () =>
          new Promise((resolve) => {
            pendingResolvers.push(resolve);
          }),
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
        emitRelease: () => {
          s.released = true;
          target.emit("release");
        },
      };
      sentinels.push(s);
      return s;
    };

    const ctrl = new WakeLockController();
    const first = ctrl.setActive(true);
    const second = ctrl.setActive(true);
    doc.target.emit("visibilitychange");
    expect(pendingResolvers).toHaveLength(1);

    pendingResolvers[0](makeSentinel());
    await Promise.all([first, second]);
    expect(sentinels[0].released).toBe(false);

    // Browser releases sentinel (e.g. tab backgrounded); visibility return re-acquires cleanly.
    sentinels[0].emitRelease();
    doc.setVisibility("visible");
    expect(pendingResolvers).toHaveLength(2);
    pendingResolvers[1](makeSentinel());
    await flushMicrotasks();

    await ctrl.setActive(false);
    expect(sentinels[1].released).toBe(true);

    // Deactivating while request is in-flight releases the sentinel as soon as it resolves.
    const third = ctrl.setActive(true);
    expect(pendingResolvers).toHaveLength(3);
    await ctrl.setActive(false);
    pendingResolvers[2](makeSentinel());
    await third;
    expect(sentinels[2].released).toBe(true);
  });
});

describe("Service worker caching & bypass invariants", () => {
  test("preserves transformers-cache on activate, bypasses API/WS/sw.js, and routes hashed vs navigation fetches", async () => {
    const cacheStore = new Map<string, Map<string, Response>>();
    cacheStore.set("gnt-shell-old", new Map([["/", new Response("old")]]));
    cacheStore.set(
      "transformers-cache",
      new Map([["https://huggingface.co/model.onnx", new Response("weights")]]),
    );

    const openCache = (name: string) => {
      let map = cacheStore.get(name);
      if (!map) {
        map = new Map();
        cacheStore.set(name, map);
      }
      return Promise.resolve({
        addAll: (urls: string[]) => {
          for (const u of urls) map.set(u, new Response(`shell:${u}`));
          return Promise.resolve();
        },
        put: (key: RequestInfo | URL, res: Response) => {
          const k =
            typeof key === "string"
              ? key
              : key instanceof URL
                ? key.pathname
                : new URL(key.url).pathname;
          map.set(k, res);
          return Promise.resolve();
        },
      });
    };

    setGlobal("caches", {
      open: openCache,
      keys: () => Promise.resolve(Array.from(cacheStore.keys())),
      delete: (key: string) => Promise.resolve(cacheStore.delete(key)),
      match: (req: RequestInfo | URL) => {
        const k =
          typeof req === "string"
            ? req
            : req instanceof URL
              ? req.pathname
              : new URL(req.url).pathname;
        for (const map of cacheStore.values()) {
          const hit = map.get(k);
          if (hit) return Promise.resolve(hit);
        }
        return Promise.resolve(undefined);
      },
    });

    const swListeners = new Map<string, (e: unknown) => void>();
    const prevSelfProps = {
      addEventListener: (self as unknown as Record<string, unknown>)
        .addEventListener,
      skipWaiting: (self as unknown as Record<string, unknown>).skipWaiting,
      clients: (self as unknown as Record<string, unknown>).clients,
      __SW_CACHE_NAME__: (globalThis as Record<string, unknown>)
        .__SW_CACHE_NAME__,
      __SW_SHELL_ASSETS__: (globalThis as Record<string, unknown>)
        .__SW_SHELL_ASSETS__,
    };
    let claimed = false;
    let skipped = false;
    setGlobal("__SW_CACHE_NAME__", "gnt-shell-new");
    setGlobal("__SW_SHELL_ASSETS__", [
      "/assets/shell-000.js",
      "/theme-init.js",
    ]);
    setGlobal("location", new URL("https://app.example/sw.js"));
    setGlobal("addEventListener", (type: string, fn: (e: unknown) => void) => {
      swListeners.set(type, fn);
    });
    setGlobal("skipWaiting", () => {
      skipped = true;
      return Promise.resolve();
    });
    setGlobal("clients", {
      claim: () => {
        claimed = true;
        return Promise.resolve();
      },
    });

    try {
      await import("../src/client/sw.ts");

      const runLifecycle = async (name: string) => {
        const waits: Promise<unknown>[] = [];
        swListeners.get(name)?.({
          waitUntil: (p: Promise<unknown>) => waits.push(p),
        });
        await Promise.all(waits);
      };

      await runLifecycle("install");
      expect(skipped).toBe(true);
      expect(cacheStore.has("gnt-shell-new")).toBe(true);

      await runLifecycle("activate");
      expect(claimed).toBe(true);
      expect(cacheStore.has("gnt-shell-old")).toBe(false);
      // Must never delete transformers-cache holding ~3.3 GB of ONNX model weights.
      expect(cacheStore.has("transformers-cache")).toBe(true);

      const dispatchFetch = async (
        url: string,
        opts?: { method?: string; mode?: string },
      ): Promise<Response | null> => {
        const pending: { promise: Promise<Response> | null } = {
          promise: null,
        };
        const waits: Promise<unknown>[] = [];
        swListeners.get("fetch")?.({
          request: {
            url,
            method: opts?.method ?? "GET",
            mode: opts?.mode ?? "cors",
          },
          respondWith: (p: Promise<Response>) => {
            pending.promise = p;
          },
          waitUntil: (p: Promise<unknown>) => waits.push(p),
        });
        if (!pending.promise) return null;
        const res = await pending.promise;
        await Promise.all(waits);
        return res;
      };

      // Bypass non-GET, cross-origin, /sw.js, /api/*, and /ws/*.
      for (const [url, method] of [
        ["https://app.example/r/sunday", "POST"],
        ["https://other.example/app-abc123.js", "GET"],
        ["https://app.example/sw.js", "GET"],
        ["https://app.example/api/rooms/sunday", "GET"],
        ["https://app.example/ws/sunday", "GET"],
      ] as const) {
        expect(await dispatchFetch(url, { method })).toBeNull();
      }

      // Hashed assets: cache-first, and non-basic/non-ok/text-html responses are never cached.
      const opaqueAsset = new Response("x", { status: 200 });
      Object.defineProperty(opaqueAsset, "type", { value: "cors" });
      setGlobal("fetch", () => Promise.resolve(opaqueAsset));
      await dispatchFetch("https://app.example/assets/app-abc123.js");
      expect(
        cacheStore.get("gnt-shell-new")?.has("/assets/app-abc123.js"),
      ).toBe(false);

      // SPA HTML fallback for a missing static asset must not poison the cache.
      const htmlFallback = new Response("<html></html>", {
        status: 200,
        headers: { "content-type": "text/html" },
      });
      Object.defineProperty(htmlFallback, "type", { value: "basic" });
      setGlobal("fetch", () => Promise.resolve(htmlFallback));
      await dispatchFetch("https://app.example/assets/missing-deadbeef.js");
      expect(
        cacheStore.get("gnt-shell-new")?.has("/assets/missing-deadbeef.js"),
      ).toBe(false);

      let fetchCalls = 0;
      setGlobal("fetch", () => {
        fetchCalls += 1;
        const asset = new Response("bundle-v1", { status: 200 });
        Object.defineProperty(asset, "type", { value: "basic" });
        return Promise.resolve(asset);
      });
      expect(
        await (await dispatchFetch(
          "https://app.example/assets/app-abc123.js",
        ))!.text(),
      ).toBe("bundle-v1");
      expect(
        cacheStore.get("gnt-shell-new")?.has("/assets/app-abc123.js"),
      ).toBe(true);
      expect(
        await (await dispatchFetch(
          "https://app.example/assets/app-abc123.js",
        ))!.text(),
      ).toBe("bundle-v1");
      expect(fetchCalls).toBe(1);
      expect(
        await (
          await dispatchFetch("https://app.example/assets/tts.worker-xyz789.js")
        )?.text(),
      ).toBe("bundle-v1");
      expect(
        cacheStore.get("gnt-shell-new")?.has("/assets/tts.worker-xyz789.js"),
      ).toBe(true);

      // Navigation falls back to cached "/" when offline.
      setGlobal("fetch", () => Promise.reject(new TypeError("offline")));
      const offlineNav = await dispatchFetch("https://app.example/r/sunday", {
        mode: "navigate",
      });
      expect(await offlineNav!.text()).toBe("shell:/");
    } finally {
      setGlobal("addEventListener", prevSelfProps.addEventListener);
      setGlobal("skipWaiting", prevSelfProps.skipWaiting);
      setGlobal("clients", prevSelfProps.clients);
      setGlobal("__SW_CACHE_NAME__", prevSelfProps.__SW_CACHE_NAME__);
      setGlobal("__SW_SHELL_ASSETS__", prevSelfProps.__SW_SHELL_ASSETS__);
    }
  });
});

describe("Listener preferences migration", () => {
  test("drops legacy auto-saved 1.0x default speed on v1->v2 migration while preserving custom speeds and explicit v2 edits", () => {
    const store = new Map<string, string>();
    setGlobal("localStorage", {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => {
        store.set(key, value);
      },
      removeItem: (key: string) => {
        store.delete(key);
      },
    });

    // Fresh device uses 1.1x default with customSpeed=false and writes nothing on load.
    expect(loadListenerPrefs()).toEqual({
      prefs: {
        bilingual: true,
        fontScale: 1.1,
        speed: 1.1,
        customSpeed: false,
        nativeVoiceUris: {},
      },
      migrated: false,
    });
    expect(store.size).toBe(0);

    // Returning v1 device with old 1.0x default adopts 1.1x while preserving other settings; save omits speed and clears v1.
    store.set(
      LEGACY_LISTENER_PREFS_STORAGE_KEY,
      JSON.stringify({
        bilingual: false,
        fontScale: 1.3,
        speed: 1,
        nativeVoiceUris: { en: "voice-en" },
      }),
    );
    const migratedDefault = loadListenerPrefs();
    expect(migratedDefault).toEqual({
      prefs: {
        bilingual: false,
        fontScale: 1.3,
        speed: 1.1,
        customSpeed: false,
        nativeVoiceUris: { en: "voice-en" },
      },
      migrated: true,
    });
    saveListenerPrefs(migratedDefault.prefs);
    expect(store.has(LEGACY_LISTENER_PREFS_STORAGE_KEY)).toBe(false);
    expect(JSON.parse(store.get(LISTENER_PREFS_STORAGE_KEY) ?? "{}")).toEqual({
      bilingual: false,
      fontScale: 1.3,
      nativeVoiceUris: { en: "voice-en" },
    });

    // Returning v1 device with a non-1.0 custom speed keeps that speed across migration.
    store.clear();
    store.set(
      LEGACY_LISTENER_PREFS_STORAGE_KEY,
      JSON.stringify({ bilingual: true, fontScale: 1.1, speed: 1.25 }),
    );
    const migratedCustom = loadListenerPrefs();
    expect(migratedCustom.migrated).toBe(true);
    expect(migratedCustom.prefs.speed).toBe(1.25);
    expect(migratedCustom.prefs.customSpeed).toBe(true);

    // Explicit v2 speed=1.0 is persisted and reloaded as 1.0.
    saveListenerPrefs({
      ...migratedCustom.prefs,
      speed: 1,
      customSpeed: true,
    });
    expect(loadListenerPrefs()).toEqual({
      prefs: {
        bilingual: true,
        fontScale: 1.1,
        speed: 1,
        customSpeed: true,
        nativeVoiceUris: {},
      },
      migrated: false,
    });
  });
});
