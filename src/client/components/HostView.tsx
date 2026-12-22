import { useCallback, useEffect, useRef, useState } from "react";
import {
  BIBLE_BOOKS_GLOSSARY,
  cleanTranscriptText,
  parseGlossaryEntries,
} from "../../shared/ai.ts";
import { parseAudioFrame } from "../../shared/audio-codec.ts";
import {
  DEFAULT_DIRECTION,
  DEFAULT_ROOM_ID,
  type Direction,
  LANGUAGE_CODES,
  type Lang,
  MAX_GLOSSARY_LENGTH,
  MAX_PASSCODE_LENGTH,
  MAX_SEGMENTS,
  MAX_TEXT_LENGTH,
  MAX_TOPIC_LENGTH,
  PRESET_ROOMS,
  type RoomStatus,
  SUPPORTED_LANGUAGES,
  type TranscriptSegment,
  formatDirectionLabel,
  hashHostToken,
  isHexHash,
  normalizeRoomId,
  resolveDirection,
} from "../../shared/protocol.ts";
import { sttClient, translateClient, ttsClient } from "../lib/ai-client.ts";
import {
  type AudioInputDevice,
  VadAudioCapture,
  listAudioInputs,
  preloadVad,
} from "../lib/audio-capture.ts";
import {
  checkAnyChromeTranslatorPair,
  warmChromeTranslator,
} from "../lib/chrome-translator.ts";
import {
  type AiMode,
  BROWSER_PRESETS,
  type BrowserPreset,
  type FallbackEvent,
  type HostAiSettings,
  HostSpeechPipeline,
  type LocalEndpointProbe,
  type LocalLlmPreset,
  SUPERTONIC_VOICES,
  loadHostAiSettings,
  saveHostAiSettings,
  shouldEnableInterim,
  synthesizeBrowserAudioFrame,
  synthesizeLocalAudio,
  testLocalEndpoint,
} from "../lib/host-ai.ts";
import type { Strings } from "../lib/i18n.ts";
import { type ConnectionState, RoomClient } from "../lib/room-client.ts";
import { clipToAudioBlob } from "../lib/tts.ts";
import type { SupertonicVoiceId } from "../workers/tts.worker.ts";
import type { WorkerProgressMessage } from "../workers/worker-utils.ts";
import { QrCode } from "./QrCode.tsx";
import {
  CloseIcon,
  type InterimCaption,
  TranscriptFeed,
  clampFontScale,
} from "./TranscriptFeed.tsx";

interface HostViewProps {
  initialRoomId: string;
  strings: Strings;
  onRoomChange: (roomId: string) => void;
  showSetup: boolean;
  onShowSetupChange: (show: boolean) => void;
}

interface AuthSession {
  roomId: string;
  tokenHash: string;
}

type HostNavSection = "rooms" | "audio" | "ai" | "glossary";
const HOST_NAV_SECTIONS: readonly HostNavSection[] = [
  "rooms",
  "audio",
  "ai",
  "glossary",
];

const HOST_TOKENS_STORAGE_KEY = "gnt-host-tokens";
const HOST_FONT_SCALE_STORAGE_KEY = "gnt-host-font-scale";
const DEFAULT_HOST_FONT_SCALE = 1.1;
const DEFAULT_HOST_PASSCODE = "1234";

function loadHostFontScale(): number {
  try {
    const raw = Number(localStorage.getItem(HOST_FONT_SCALE_STORAGE_KEY));
    return Number.isFinite(raw) && raw > 0
      ? clampFontScale(raw)
      : DEFAULT_HOST_FONT_SCALE;
  } catch {
    return DEFAULT_HOST_FONT_SCALE;
  }
}

function readStoredTokens(): Record<string, string> {
  try {
    const raw = localStorage.getItem(HOST_TOKENS_STORAGE_KEY);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (
      typeof parsed !== "object" ||
      parsed === null ||
      Array.isArray(parsed)
    ) {
      return {};
    }
    const clean: Record<string, string> = {};
    for (const [roomId, tokenHash] of Object.entries(parsed)) {
      const normalized = normalizeRoomId(roomId);
      if (normalized && isHexHash(tokenHash)) {
        clean[normalized] = tokenHash;
      }
    }
    return clean;
  } catch {
    return {};
  }
}

function writeStoredTokens(tokens: Record<string, string>): void {
  try {
    if (Object.keys(tokens).length === 0) {
      localStorage.removeItem(HOST_TOKENS_STORAGE_KEY);
    } else {
      localStorage.setItem(HOST_TOKENS_STORAGE_KEY, JSON.stringify(tokens));
    }
  } catch {
    // Ignore localStorage restrictions.
  }
}

function readStoredToken(roomId: string): string | null {
  return readStoredTokens()[roomId] ?? null;
}

function saveStoredToken(roomId: string, tokenHash: string): void {
  const tokens = readStoredTokens();
  tokens[roomId] = tokenHash;
  writeStoredTokens(tokens);
}

function clearStoredToken(roomId: string): void {
  const tokens = readStoredTokens();
  if (!(roomId in tokens)) return;
  delete tokens[roomId];
  writeStoredTokens(tokens);
}

function formatActivityTime(ts: number): string {
  if (!Number.isFinite(ts) || ts <= 0) return "";
  return new Date(ts).toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit",
  });
}

async function fetchRoomStatus(
  roomId: string,
  tokenHash?: string,
): Promise<RoomStatus | null> {
  try {
    const headers: Record<string, string> = {};
    if (tokenHash && isHexHash(tokenHash)) {
      headers["x-host-token"] = tokenHash;
    }
    const res = await fetch(`/api/rooms/${encodeURIComponent(roomId)}`, {
      cache: "no-store",
      headers,
    });
    if (!res.ok) return null;
    return (await res.json()) as RoomStatus;
  } catch {
    return null;
  }
}

function playPreviewBlob(blob: Blob): Promise<void> {
  const url = URL.createObjectURL(blob);
  const audio = new Audio(url);
  return new Promise((resolve) => {
    const done = () => {
      URL.revokeObjectURL(url);
      resolve();
    };
    audio.onended = done;
    audio.onerror = done;
    void audio.play().catch(done);
  });
}

export function HostView({
  initialRoomId,
  strings,
  onRoomChange,
  showSetup,
  onShowSetupChange,
}: HostViewProps) {
  const [roomInput, setRoomInput] = useState(initialRoomId);
  const [passcode, setPasscode] = useState("");
  const [claiming, setClaiming] = useState(false);
  const [authSession, setAuthSession] = useState<AuthSession | null>(() => {
    const token = readStoredToken(initialRoomId);
    return token ? { roomId: initialRoomId, tokenHash: token } : null;
  });
  const [live, setLive] = useState(false);
  const [connState, setConnState] = useState<ConnectionState>("closed");
  const [listenerCount, setListenerCount] = useState(0);
  const [segments, setSegments] = useState<TranscriptSegment[]>([]);
  const [interim, setInterim] = useState<InterimCaption | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [fallbackNotice, setFallbackNotice] = useState<FallbackEvent | null>(
    null,
  );

  const [devices, setDevices] = useState<AudioInputDevice[]>([]);
  const [selectedDeviceId, setSelectedDeviceId] = useState("");
  const [micActive, setMicActive] = useState(false);
  const [micLevel, setMicLevel] = useState(0);

  const [aiSettings, setAiSettings] =
    useState<HostAiSettings>(loadHostAiSettings);
  const [webgpuAvailable, setWebgpuAvailable] = useState<boolean | null>(null);
  const [chromeTranslatorAvailable, setChromeTranslatorAvailable] = useState<
    boolean | null
  >(null);
  const [localTestStatus, setLocalTestStatus] = useState<{
    target: "stt" | "translate" | "tts";
    ok: boolean;
    message: string;
  } | null>(null);
  const [localProbe, setLocalProbe] = useState<{
    stt?: LocalEndpointProbe;
    translate?: LocalEndpointProbe;
    tts?: LocalEndpointProbe;
  }>({});
  const [probingLocal, setProbingLocal] = useState(false);

  const [direction, setDirection] = useState<Direction>(DEFAULT_DIRECTION);
  const [fontScale, setFontScale] = useState<number>(loadHostFontScale);
  const [textInput, setTextInput] = useState("");
  const [sendingText, setSendingText] = useState(false);

  const [preloadedKey, setPreloadedKey] = useState<string | null>(null);
  const [preloadStatus, setPreloadStatus] = useState<{
    label: string;
    percent: number | null;
  } | null>(null);
  const [cacheWarning, setCacheWarning] = useState(false);
  const [activeBackendLabel, setActiveBackendLabel] = useState<string | null>(
    null,
  );
  const [testingVoice, setTestingVoice] = useState(false);

  const [showQr, setShowQr] = useState(false);
  const [activeNav, setActiveNav] = useState<HostNavSection>("rooms");
  const [navExpanded, setNavExpanded] = useState(false);
  const [activeRoomsOpen, setActiveRoomsOpen] = useState(true);
  const [roomSortDesc, setRoomSortDesc] = useState(true);
  const [editingGlossary, setEditingGlossary] = useState(false);
  const [copiedLink, setCopiedLink] = useState(false);
  const [roomStatuses, setRoomStatuses] = useState<Record<string, RoomStatus>>(
    {},
  );
  const [loadingRooms, setLoadingRooms] = useState(false);
  const [deletingRoomIds, setDeletingRoomIds] = useState<readonly string[]>([]);

  const roomClientRef = useRef<RoomClient | null>(null);
  const vadRef = useRef<VadAudioCapture | null>(null);
  const directionRef = useRef<Direction>(direction);
  const aiSettingsRef = useRef<HostAiSettings>(aiSettings);
  const stringsRef = useRef(strings);
  stringsRef.current = strings;
  const storagePersistedRef = useRef(false);
  const pipelineRef = useRef<HostSpeechPipeline | null>(null);
  const pendingStartRef = useRef(false);
  const startingMicRef = useRef(false);
  const micGenRef = useRef(0);
  const sessionGenRef = useRef(0);
  const roomRefreshGenRef = useRef(0);
  const deletingRoomIdsRef = useRef<Set<string>>(new Set());
  const roomInputRef = useRef<HTMLInputElement | null>(null);
  const passcodeInputRef = useRef<HTMLInputElement | null>(null);
  const glossaryInputRef = useRef<HTMLTextAreaElement | null>(null);
  const preloadingRef = useRef(false);
  const preloadedKeyRef = useRef<string | null>(null);
  const localProbeGenRef = useRef(0);
  const preloadTimerRef = useRef<number | null>(null);
  const pendingPreloadStatusRef = useRef<{
    label: string;
    percent: number | null;
  } | null>(null);
  const lastPreloadAtRef = useRef(0);
  const copyTimerRef = useRef<number | null>(null);

  const onShowSetupChangeRef = useRef(onShowSetupChange);
  onShowSetupChangeRef.current = onShowSetupChange;

  directionRef.current = direction;
  aiSettingsRef.current = aiSettings;

  if (!pipelineRef.current) {
    pipelineRef.current = new HostSpeechPipeline({
      getSettings: () => aiSettingsRef.current,
      onTranslating: ({ srcLang, tgtLang, sourceText }) => {
        setInterim({
          srcLang,
          tgtLang,
          sourceText,
          translatedText: "",
          stage: "translating",
        });
      },
      onTranslatingCancel: () => setInterim(null),
      onPublish: (result) => {
        setActiveBackendLabel(result.backendLabel);
        const sent =
          roomClientRef.current?.send({
            type: "publish",
            id: result.id,
            srcLang: result.srcLang,
            tgtLang: result.tgtLang,
            sourceText: result.sourceText,
            translatedText: result.translatedText,
            ts: Date.now(),
          }) ?? false;
        if (!sent) {
          setInterim(null);
          setError(stringsRef.current.offlineError);
        }
      },
      onPublishAudio: (frame) => {
        roomClientRef.current?.sendBinary(frame);
      },
      onFallback: (event) => setFallbackNotice(event),
      onError: (message) => {
        setInterim(null);
        setError(message);
      },
    });
  }

  const normalizedRoomInput = normalizeRoomId(roomInput);
  const activeRoomId =
    authSession?.roomId ?? normalizedRoomInput ?? DEFAULT_ROOM_ID;
  const listenerUrl = `${location.origin}/r/${activeRoomId}`;
  const selectedRoomStatus = normalizedRoomInput
    ? roomStatuses[normalizedRoomInput]
    : undefined;
  const isSelectedUnlocked = Boolean(
    normalizedRoomInput &&
    (authSession?.roomId === normalizedRoomInput ||
      (live &&
        selectedRoomStatus?.isHost &&
        readStoredToken(normalizedRoomInput))),
  );
  const isSelectedHostedOther = Boolean(
    selectedRoomStatus?.hosted && !isSelectedUnlocked,
  );

  async function refreshRoomStatuses(
    extraRoomIds: string[] = [],
  ): Promise<void> {
    const gen = ++roomRefreshGenRef.current;
    const stored = readStoredTokens();
    const candidates = new Set<string>([
      ...PRESET_ROOMS,
      ...Object.keys(stored),
      ...(normalizedRoomInput ? [normalizedRoomInput] : []),
      ...extraRoomIds,
    ]);
    setLoadingRooms(true);
    try {
      const results = await Promise.all(
        Array.from(candidates, async (roomId) => ({
          roomId,
          sentToken: stored[roomId],
          status: await fetchRoomStatus(roomId, stored[roomId]),
        })),
      );
      if (gen !== roomRefreshGenRef.current) return;
      const latestStored = readStoredTokens();
      const prunedIds = new Set<string>();
      const nextStatuses: Record<string, RoomStatus> = {};
      for (const { roomId, sentToken, status } of results) {
        if (!status) continue;
        nextStatuses[roomId] = status;
        // Skip pruning if a newer token was saved while this fetch was in flight.
        if (
          sentToken &&
          latestStored[roomId] === sentToken &&
          (!status.hosted || !status.isHost)
        ) {
          clearStoredToken(roomId);
          prunedIds.add(roomId);
        }
      }
      setRoomStatuses((prev) => ({ ...prev, ...nextStatuses }));
      if (prunedIds.size > 0) {
        setAuthSession((prev) =>
          prev && prunedIds.has(prev.roomId) ? null : prev,
        );
      }
    } finally {
      if (gen === roomRefreshGenRef.current) {
        setLoadingRooms(false);
      }
    }
  }

  const refreshRoomStatusesRef = useRef(refreshRoomStatuses);
  refreshRoomStatusesRef.current = refreshRoomStatuses;

  useEffect(() => {
    void refreshRoomStatusesRef.current();
  }, [initialRoomId, showSetup]);

  const hasSelectedStatus = Boolean(
    normalizedRoomInput && roomStatuses[normalizedRoomInput],
  );
  useEffect(() => {
    if (!normalizedRoomInput || hasSelectedStatus) return;
    let cancelled = false;
    const target = normalizedRoomInput;
    const timer = window.setTimeout(() => {
      const tokenHash = readStoredToken(target) ?? undefined;
      void fetchRoomStatus(target, tokenHash).then((status) => {
        if (cancelled || !status) return;
        setRoomStatuses((prev) => ({ ...prev, [target]: status }));
      });
    }, 300);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [normalizedRoomInput, hasSelectedStatus]);

  function updateAiSettings(patch: Partial<HostAiSettings>): void {
    setAiSettings((prev) => ({ ...prev, ...patch }));
  }

  function updateFontScale(next: number): void {
    const clamped = clampFontScale(next);
    setFontScale(clamped);
    try {
      localStorage.setItem(HOST_FONT_SCALE_STORAGE_KEY, String(clamped));
    } catch {
      // Ignore localStorage restrictions.
    }
  }

  useEffect(() => {
    saveHostAiSettings(aiSettings);
    vadRef.current?.setInterimEnabled(shouldEnableInterim(aiSettings));
  }, [aiSettings]);

  const probeLocalEndpoints = useCallback(async (): Promise<void> => {
    const gen = ++localProbeGenRef.current;
    const { localSttUrl, localTranslateUrl, localTtsUrl } =
      aiSettingsRef.current;
    setProbingLocal(true);
    try {
      const [stt, translate, tts] = await Promise.all([
        testLocalEndpoint(localSttUrl, { allowHealthFallback: true }),
        testLocalEndpoint(localTranslateUrl),
        localTtsUrl.trim()
          ? testLocalEndpoint(localTtsUrl)
          : Promise.resolve(undefined),
      ]);
      if (gen !== localProbeGenRef.current) return;
      setLocalProbe({ stt, translate, ...(tts ? { tts } : {}) });
    } finally {
      if (gen === localProbeGenRef.current) {
        setProbingLocal(false);
      }
    }
  }, []);

  const wasLocalModeRef = useRef(false);
  useEffect(() => {
    if (aiSettings.mode !== "local") {
      wasLocalModeRef.current = false;
      return;
    }
    if (!wasLocalModeRef.current) {
      wasLocalModeRef.current = true;
      void probeLocalEndpoints();
      return;
    }
    const timer = window.setTimeout(() => {
      void probeLocalEndpoints();
    }, 300);
    return () => clearTimeout(timer);
  }, [
    aiSettings.mode,
    aiSettings.localSttUrl,
    aiSettings.localTranslateUrl,
    aiSettings.localTtsUrl,
    probeLocalEndpoints,
  ]);

  useEffect(() => {
    pipelineRef.current?.clearFallback();
    setFallbackNotice((prev) => (prev ? null : prev));
  }, [
    aiSettings.mode,
    aiSettings.localSttUrl,
    aiSettings.localSttModel,
    aiSettings.localLlmPreset,
    aiSettings.localTranslateUrl,
    aiSettings.localTranslateModel,
    aiSettings.localTtsUrl,
    aiSettings.localTtsModel,
    aiSettings.localTtsVoice,
  ]);

  useEffect(() => {
    let cancelled = false;
    void sttClient
      .getCapabilities()
      .then((caps) => {
        if (!cancelled) setWebgpuAvailable(caps.webgpu);
      })
      .catch(() => {
        if (!cancelled) setWebgpuAvailable(false);
      });
    void checkAnyChromeTranslatorPair().then((available) => {
      if (!cancelled) setChromeTranslatorAvailable(available);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    const refreshDevices = () => {
      void listAudioInputs()
        .then((list) => {
          if (!cancelled) setDevices(list);
        })
        .catch(() => {
          // Ignore device enumeration errors in restricted contexts.
        });
    };
    refreshDevices();
    navigator.mediaDevices?.addEventListener("devicechange", refreshDevices);
    return () => {
      cancelled = true;
      navigator.mediaDevices?.removeEventListener(
        "devicechange",
        refreshDevices,
      );
    };
  }, []);

  useEffect(() => {
    setRoomInput(initialRoomId);
    setAuthSession((prev) => {
      if (prev?.roomId === initialRoomId) return prev;
      const token = readStoredToken(initialRoomId);
      return token ? { roomId: initialRoomId, tokenHash: token } : null;
    });
  }, [initialRoomId]);

  useEffect(() => {
    if (!showQr) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      setShowQr(false);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [showQr]);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) clearTimeout(copyTimerRef.current);
    };
  }, []);

  useEffect(() => {
    sessionGenRef.current += 1;
    pipelineRef.current?.resetContext();
    if (!authSession) {
      setConnState("closed");
      setLive(false);
      setListenerCount(0);
      setSegments([]);
      setInterim(null);
      return;
    }
    const client = new RoomClient({
      roomId: authSession.roomId,
      role: "host",
      hostTokenHash: authSession.tokenHash,
      onStateChange: (state) => {
        setConnState(state);
        if (state === "connected" && pendingStartRef.current) {
          pendingStartRef.current = false;
          client.send({ type: "start" });
        }
      },
      onAuthFailure: (reason) => {
        pendingStartRef.current = false;
        stopMic();
        clearStoredToken(authSession.roomId);
        setAuthSession(null);
        onShowSetupChangeRef.current(true);
        if (reason && !deletingRoomIdsRef.current.has(authSession.roomId)) {
          setError(reason);
        }
        void refreshRoomStatusesRef.current([authSession.roomId]);
      },
      onMessage: (msg) => {
        switch (msg.type) {
          case "snapshot":
            setLive(msg.live);
            setListenerCount(msg.listenerCount);
            setSegments(msg.segments);
            pipelineRef.current?.seedContext(msg.segments);
            break;
          case "status":
            setLive(msg.live);
            if (!msg.live) {
              sessionGenRef.current += 1;
              stopMic();
              setInterim(null);
              pipelineRef.current?.resetContext();
            }
            break;
          case "segment":
            setInterim(null);
            setLive(true);
            setSegments((prev) =>
              prev.some((seg) => seg.id === msg.segment.id)
                ? prev
                : [...prev, msg.segment].slice(-MAX_SEGMENTS),
            );
            break;
          case "presence":
            setListenerCount(msg.listenerCount);
            break;
          case "cleared":
            sessionGenRef.current += 1;
            setSegments([]);
            setInterim(null);
            pipelineRef.current?.resetContext();
            break;
          case "error":
            setError(msg.message);
            break;
        }
      },
    });
    roomClientRef.current = client;
    return () => {
      stopMic();
      client.close();
      roomClientRef.current = null;
    };
  }, [authSession]);

  const updatePreloadStatus = useCallback(
    (
      next: { label: string; percent: number | null } | null,
      immediate = false,
    ) => {
      const clearPending = () => {
        if (preloadTimerRef.current !== null) {
          window.clearTimeout(preloadTimerRef.current);
          preloadTimerRef.current = null;
        }
        pendingPreloadStatusRef.current = null;
      };
      if (next === null || immediate) {
        clearPending();
        lastPreloadAtRef.current = next === null ? 0 : Date.now();
        setPreloadStatus(next);
        return;
      }
      const elapsed = Date.now() - lastPreloadAtRef.current;
      if (elapsed >= 120) {
        clearPending();
        lastPreloadAtRef.current = Date.now();
        setPreloadStatus(next);
        return;
      }
      pendingPreloadStatusRef.current = next;
      if (preloadTimerRef.current === null) {
        preloadTimerRef.current = window.setTimeout(() => {
          preloadTimerRef.current = null;
          const pending = pendingPreloadStatusRef.current;
          pendingPreloadStatusRef.current = null;
          if (pending !== null) {
            lastPreloadAtRef.current = Date.now();
            setPreloadStatus(pending);
          }
        }, 120 - elapsed);
      }
    },
    [],
  );

  const ensurePersistentStorage = useCallback(() => {
    if (storagePersistedRef.current) return;
    storagePersistedRef.current = true;
    if (typeof window !== "undefined" && !("caches" in window)) {
      setCacheWarning(true);
    }
    if (typeof navigator !== "undefined" && navigator.storage?.persist) {
      void navigator.storage.persist().catch(() => {});
    }
  }, []);

  const reportModelPhase = useCallback(
    (label: string, progress: number, status: string) => {
      const s = stringsRef.current;
      if (status === "cache-warning") {
        setCacheWarning(true);
        return;
      }
      if (status === "ready") {
        if (!preloadingRef.current) updatePreloadStatus(null);
        return;
      }
      if (status === "initializing") {
        updatePreloadStatus(
          { label: s.initializingModel(label), percent: null },
          true,
        );
        return;
      }
      const percent = Math.min(100, Math.max(0, Math.round(progress)));
      updatePreloadStatus({
        label:
          status === "loading"
            ? s.loadingCachedModel(label)
            : s.downloadingModel(label),
        percent,
      });
    },
    [updatePreloadStatus],
  );

  useEffect(() => {
    const onProgress = (event: WorkerProgressMessage) => {
      const label =
        event.label ??
        (event.task === "stt"
          ? "Whisper"
          : event.task === "tts"
            ? "Supertonic 3"
            : event.task === "vad"
              ? "Silero VAD"
              : "Translator");
      reportModelPhase(label, event.progress, event.status);
    };
    const u1 = sttClient.onProgress(onProgress);
    const u2 = translateClient.onProgress(onProgress);
    const u3 = ttsClient.onProgress(onProgress);
    return () => {
      u1();
      u2();
      u3();
      if (preloadTimerRef.current !== null) {
        window.clearTimeout(preloadTimerRef.current);
        preloadTimerRef.current = null;
      }
      pendingPreloadStatusRef.current = null;
    };
  }, [reportModelPhase]);

  function isPreloadedFor(
    settings: HostAiSettings,
    key: string | null,
  ): boolean {
    const preset = settings.browserPreset;
    return (
      key === `${preset}:${settings.voiceEnabled ? "tts" : "no-tts"}` ||
      (!settings.voiceEnabled && key === `${preset}:tts`)
    );
  }

  const modelsReady = isPreloadedFor(aiSettings, preloadedKey);

  function disposeBrowserTranslator(): void {
    if (
      preloadedKeyRef.current &&
      !preloadedKeyRef.current.startsWith("light:")
    ) {
      preloadedKeyRef.current = null;
      setPreloadedKey(null);
    }
    setActiveBackendLabel(null);
    void translateClient.dispose();
  }

  async function preloadModels(): Promise<void> {
    const settings = aiSettingsRef.current;
    if (
      settings.mode !== "browser" ||
      webgpuAvailable === false ||
      preloadingRef.current ||
      isPreloadedFor(settings, preloadedKeyRef.current)
    ) {
      return;
    }
    const presetKey = settings.browserPreset;
    const preset = BROWSER_PRESETS[presetKey];
    const { srcLang, tgtLang } = resolveDirection(directionRef.current);
    // Kick off Chrome Translator synchronously before any await so user activation is preserved.
    const chromeWarm =
      preset.translatorEngine === "chrome" &&
      chromeTranslatorAvailable !== false
        ? warmChromeTranslator(srcLang, tgtLang, (percent) =>
            reportModelPhase(preset.translatorLabel, percent, "progress"),
          )
        : null;
    if (chromeWarm) {
      disposeBrowserTranslator();
    }
    ensurePersistentStorage();
    preloadingRef.current = true;
    updatePreloadStatus(
      { label: strings.preparingModels, percent: null },
      true,
    );
    try {
      await preloadVad((percent, status) =>
        reportModelPhase("Silero VAD", percent, status),
      );
      await sttClient.load(preset.whisperModel);
      let loadedLabel = preset.translatorLabel;
      if (preset.translatorEngine === "chrome") {
        let chromeReady = false;
        if (chromeWarm) {
          try {
            await chromeWarm;
            chromeReady = true;
          } catch (err) {
            setFallbackNotice({
              stage: "translate",
              source: "chrome",
              message: err instanceof Error ? err.message : String(err),
            });
          }
        } else {
          setFallbackNotice({
            stage: "translate",
            source: "chrome",
            message: strings.chromeTranslatorUnavailableHint,
          });
        }
        if (!chromeReady) {
          await translateClient.load("lfm2");
          loadedLabel = BROWSER_PRESETS.moderate.translatorLabel;
        }
      } else {
        await translateClient.load(preset.translatorEngine);
      }
      const includeTts = aiSettingsRef.current.voiceEnabled;
      if (includeTts) {
        await ttsClient.load(aiSettingsRef.current.voiceId);
      }
      const key = `${presetKey}:${includeTts ? "tts" : "no-tts"}`;
      preloadedKeyRef.current = key;
      setPreloadedKey(key);
      if (aiSettingsRef.current.browserPreset === presetKey) {
        setActiveBackendLabel(loadedLabel);
      }
    } catch (err) {
      // Workers may have disposed the previous preset before failing.
      preloadedKeyRef.current = null;
      setPreloadedKey(null);
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      preloadingRef.current = false;
      updatePreloadStatus(null);
    }
  }

  async function handleTestVoice(): Promise<void> {
    if (testingVoice) return;
    setError(null);
    setTestingVoice(true);
    try {
      const { tgtLang } = resolveDirection(directionRef.current);
      const sample =
        tgtLang === "ko"
          ? "안녕하세요. 하나님께서 주시는 은혜와 평강이 함께하시기를 축복합니다."
          : "Grace and peace to you from God our Father and the Lord Jesus Christ.";
      const settings = aiSettingsRef.current;
      if (settings.mode === "local" && settings.localTtsUrl.trim()) {
        const { codec, payload } = await synthesizeLocalAudio(sample, settings);
        const blob = clipToAudioBlob({
          header: { segmentId: "preview", lang: tgtLang, codec },
          payload,
        });
        if (blob) await playPreviewBlob(blob);
        return;
      }
      ensurePersistentStorage();
      const frame = await synthesizeBrowserAudioFrame(
        "preview",
        sample,
        tgtLang,
        settings.voiceId,
      );
      if (!frame) return;
      const clip = parseAudioFrame(frame);
      if (!clip) return;
      const blob = clipToAudioBlob(clip);
      if (blob) await playPreviewBlob(blob);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setTestingVoice(false);
    }
  }

  async function handleTestLocal(
    target: "stt" | "translate" | "tts",
  ): Promise<void> {
    const url =
      target === "stt"
        ? aiSettings.localSttUrl
        : target === "translate"
          ? aiSettings.localTranslateUrl
          : aiSettings.localTtsUrl;
    setLocalTestStatus({ target, ok: true, message: "…" });
    const result = await testLocalEndpoint(url, {
      allowHealthFallback: target === "stt",
    });
    setLocalTestStatus({ target, ...result });
    setLocalProbe((prev) => ({ ...prev, [target]: result }));
  }

  function formatLocalStatus(probe?: LocalEndpointProbe): string {
    if (!probe) {
      return probingLocal
        ? strings.localStatusChecking
        : strings.localStatusOffline;
    }
    if (probe.ok) {
      return probe.detectedModel
        ? `${strings.localStatusReady} · ${probe.detectedModel}`
        : strings.localStatusReady;
    }
    if (probe.message === "Loading model…") return probe.message;
    return strings.localStatusOffline;
  }

  async function startMic(): Promise<void> {
    if (startingMicRef.current || micActive) return;
    startingMicRef.current = true;
    const gen = ++micGenRef.current;
    setError(null);
    if (
      aiSettingsRef.current.mode === "browser" &&
      aiSettingsRef.current.browserPreset === "light" &&
      chromeTranslatorAvailable !== false
    ) {
      const { srcLang, tgtLang } = resolveDirection(directionRef.current);
      void warmChromeTranslator(srcLang, tgtLang).catch(() => {});
    }

    try {
      const sessionGen = sessionGenRef.current;
      const capture = new VadAudioCapture();
      vadRef.current = capture;
      await capture.start({
        deviceId: selectedDeviceId || undefined,
        rawAudio: aiSettingsRef.current.rawAudio,
        enableInterim: shouldEnableInterim(aiSettingsRef.current),
        onLevel: setMicLevel,
        onInterim: (audio) => {
          const activeDir = directionRef.current;
          const { srcLang, tgtLang } = resolveDirection(activeDir);
          pipelineRef.current?.enqueueInterim(
            audio,
            activeDir,
            () => gen === micGenRef.current,
            (text) => {
              const cleaned = cleanTranscriptText(text, srcLang);
              if (!cleaned) return;
              setInterim({
                srcLang,
                tgtLang,
                sourceText: cleaned,
                translatedText: "",
                stage: "listening",
              });
              roomClientRef.current?.send({
                type: "interim",
                srcLang,
                tgtLang,
                sourceText: cleaned,
                translatedText: "",
              });
            },
          );
        },
        onUtterance: (audio, flushed) => {
          pipelineRef.current?.enqueueAudio(audio, directionRef.current, () =>
            flushed
              ? sessionGen === sessionGenRef.current
              : gen === micGenRef.current,
          );
        },
      });
      if (gen !== micGenRef.current) return;
      void listAudioInputs().then(setDevices);
      setMicActive(true);
    } catch {
      if (gen === micGenRef.current) {
        setError(strings.hostErrorNoMic);
      }
    } finally {
      startingMicRef.current = false;
    }
  }

  function stopMic(flush = false): void {
    micGenRef.current += 1;
    vadRef.current?.stop({ flush });
    vadRef.current = null;
    setMicActive(false);
    setMicLevel(0);
  }

  async function handleSendText(event: React.FormEvent): Promise<void> {
    event.preventDefault();
    const text = textInput.trim();
    if (!text || sendingText || !pipelineRef.current) return;
    setSendingText(true);
    setError(null);
    try {
      const sessionGen = sessionGenRef.current;
      const sent = await pipelineRef.current.sendManualText(
        text,
        directionRef.current,
        () => sessionGen === sessionGenRef.current,
      );
      if (sent) {
        setTextInput("");
      }
    } catch (err: unknown) {
      setInterim(null);
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSendingText(false);
    }
  }

  function enterSession(roomId: string, tokenHash: string): void {
    pendingStartRef.current = true;
    setPasscode("");
    setRoomInput(roomId);
    setActiveNav("rooms");
    onShowSetupChange(false);
    setAuthSession({ roomId, tokenHash });
    onRoomChange(roomId);
    void preloadModels();
  }

  function resumeCurrentSession(): void {
    setActiveNav("rooms");
    onShowSetupChange(false);
    if (!live) {
      if (connState === "connected" && roomClientRef.current) {
        roomClientRef.current.send({ type: "start" });
      } else {
        pendingStartRef.current = true;
      }
      void preloadModels();
    }
  }

  async function handleStartService(event: React.FormEvent): Promise<void> {
    event.preventDefault();
    if (claiming || (live && !showSetup)) return;
    const normalized = normalizeRoomId(roomInput);
    if (!normalized) {
      setError(strings.invalidRoomError);
      return;
    }
    setError(null);

    const trimmedPasscode = passcode.trim();
    if (authSession && authSession.roomId === normalized && !trimmedPasscode) {
      resumeCurrentSession();
      return;
    }

    if (!trimmedPasscode && roomStatuses[normalized]?.isHost) {
      const storedToken = readStoredToken(normalized);
      if (storedToken) {
        enterSession(normalized, storedToken);
        return;
      }
    }

    const effectivePasscode = trimmedPasscode || DEFAULT_HOST_PASSCODE;
    setClaiming(true);
    try {
      const res = await fetch("/api/rooms", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          roomId: normalized,
          passcode: effectivePasscode,
        }),
      });
      const data = (await res.json()) as {
        ok?: boolean;
        roomId?: string;
        tokenHash?: string;
        error?: string;
      };
      if (!res.ok || !data.roomId || !data.tokenHash) {
        setError(data.error ?? strings.passcodeMismatch);
        void refreshRoomStatuses([normalized]);
        return;
      }
      const { roomId: claimedRoomId, tokenHash } = data;
      saveStoredToken(claimedRoomId, tokenHash);
      enterSession(claimedRoomId, tokenHash);
      const now = Date.now();
      setRoomStatuses((prev) => ({
        ...prev,
        [claimedRoomId]: {
          roomId: claimedRoomId,
          hosted: true,
          live: prev[claimedRoomId]?.live ?? false,
          listenerCount: prev[claimedRoomId]?.listenerCount ?? 0,
          segmentCount: prev[claimedRoomId]?.segmentCount ?? 0,
          createdAt: prev[claimedRoomId]?.hosted
            ? prev[claimedRoomId].createdAt
            : now,
          lastActivityAt: now,
          isHost: true,
        },
      }));
      void refreshRoomStatuses([claimedRoomId]);
    } catch {
      setError(strings.passcodeMismatch);
    } finally {
      setClaiming(false);
    }
  }

  function handleRejoinRoom(room: RoomStatus): void {
    setError(null);
    setActiveNav("rooms");
    if (authSession?.roomId === room.roomId && room.isHost) {
      setPasscode("");
      setRoomInput(room.roomId);
      resumeCurrentSession();
      return;
    }
    const storedToken = readStoredToken(room.roomId);
    if (room.isHost && storedToken) {
      enterSession(room.roomId, storedToken);
      return;
    }
    onShowSetupChange(true);
    handleRoomInputChange(room.roomId);
    passcodeInputRef.current?.focus();
  }

  async function deleteRoomRequest(
    targetRoomId: string,
  ): Promise<string | null> {
    const storedToken =
      authSession?.roomId === targetRoomId
        ? authSession.tokenHash
        : readStoredToken(targetRoomId);
    const tokenHash =
      storedToken ??
      (await hashHostToken(
        targetRoomId,
        passcode.trim() || DEFAULT_HOST_PASSCODE,
      ));
    try {
      const res = await fetch(
        `/api/rooms/${encodeURIComponent(targetRoomId)}`,
        {
          method: "DELETE",
          headers: { "x-host-token": tokenHash },
        },
      );
      if (res.ok || res.status === 404) {
        clearStoredToken(targetRoomId);
        if (authSession?.roomId === targetRoomId) {
          pendingStartRef.current = false;
          sessionGenRef.current += 1;
          stopMic();
          setInterim(null);
          setAuthSession(null);
          onShowSetupChange(true);
          setLive(false);
          setListenerCount(0);
          setSegments([]);
        }
        setRoomStatuses((prev) => ({
          ...prev,
          [targetRoomId]: {
            roomId: targetRoomId,
            hosted: false,
            live: false,
            listenerCount: 0,
            segmentCount: 0,
            createdAt: 0,
            lastActivityAt: 0,
            isHost: false,
          },
        }));
        return null;
      }
      let message: string | undefined;
      try {
        const data = (await res.json()) as { error?: string };
        message = data.error;
      } catch {
        // Ignore non-JSON error bodies.
      }
      void refreshRoomStatuses([targetRoomId]);
      return message ?? strings.passcodeMismatch;
    } catch {
      return strings.passcodeMismatch;
    }
  }

  async function handleDeleteRoom(targetRoomId: string): Promise<void> {
    if (deletingRoomIdsRef.current.size > 0) return;
    if (!window.confirm(strings.confirmDeleteRoom(targetRoomId))) return;
    setError(null);
    deletingRoomIdsRef.current = new Set([targetRoomId]);
    setDeletingRoomIds([targetRoomId]);
    try {
      const err = await deleteRoomRequest(targetRoomId);
      if (err) setError(err);
    } finally {
      deletingRoomIdsRef.current = new Set();
      setDeletingRoomIds([]);
    }
  }

  async function handleDeleteAllRooms(
    targetRoomIds: readonly string[],
  ): Promise<void> {
    if (deletingRoomIdsRef.current.size > 0 || targetRoomIds.length === 0) {
      return;
    }
    if (!window.confirm(strings.confirmDeleteAllRooms(targetRoomIds.length))) {
      return;
    }
    setError(null);
    deletingRoomIdsRef.current = new Set(targetRoomIds);
    setDeletingRoomIds(targetRoomIds);
    try {
      const results = await Promise.all(
        targetRoomIds.map((roomId) => deleteRoomRequest(roomId)),
      );
      const firstError = results.find((err) => err !== null);
      if (firstError) setError(firstError);
    } finally {
      deletingRoomIdsRef.current = new Set();
      setDeletingRoomIds([]);
    }
  }

  function handleEndService(): void {
    if (!window.confirm(strings.confirmEndService)) return;
    pendingStartRef.current = false;
    sessionGenRef.current += 1;
    stopMic();
    setInterim(null);
    pipelineRef.current?.resetContext();
    onShowSetupChange(true);
    roomClientRef.current?.send({ type: "end" });
  }

  function handleClearTranscript(): void {
    if (!window.confirm(strings.confirmClearTranscript)) return;
    roomClientRef.current?.send({ type: "clear" });
  }

  function handleRoomInputChange(value: string): void {
    setRoomInput(value);
    if (live) return;
    const normalized = normalizeRoomId(value);
    if (authSession && normalized !== authSession.roomId) {
      pendingStartRef.current = false;
      const storedToken = normalized ? readStoredToken(normalized) : null;
      setAuthSession(
        normalized && storedToken
          ? { roomId: normalized, tokenHash: storedToken }
          : null,
      );
    } else if (!authSession && normalized) {
      const storedToken = readStoredToken(normalized);
      if (storedToken) {
        setAuthSession({ roomId: normalized, tokenHash: storedToken });
      }
    }
  }

  async function handleCopyLink(): Promise<void> {
    try {
      await navigator.clipboard.writeText(listenerUrl);
      if (copyTimerRef.current !== null) clearTimeout(copyTimerRef.current);
      setCopiedLink(true);
      copyTimerRef.current = window.setTimeout(() => {
        copyTimerRef.current = null;
        setCopiedLink(false);
      }, 1800);
    } catch {
      // Ignore clipboard errors.
    }
  }

  const badgeText =
    connState === "reconnecting"
      ? strings.reconnectingBadge
      : connState === "connecting"
        ? strings.connectingBadge
        : live
          ? strings.liveBadge
          : strings.waitingBadge;

  const badgeClass =
    connState === "reconnecting" || connState === "connecting"
      ? "status-badge badge-warn"
      : live
        ? "status-badge badge-live"
        : "status-badge badge-idle";

  function changeDirection(nextDir: Direction): void {
    setDirection(nextDir);
    if (
      aiSettingsRef.current.mode === "browser" &&
      aiSettingsRef.current.browserPreset === "light" &&
      chromeTranslatorAvailable !== false
    ) {
      const { srcLang, tgtLang } = resolveDirection(nextDir);
      void warmChromeTranslator(srcLang, tgtLang).catch(() => {});
    }
  }

  const { srcLang: dirSrc, tgtLang: dirTgt } = resolveDirection(direction);
  const directionControl =
    LANGUAGE_CODES.length === 2 ? (
      <div
        className="segmented broadcast-dir"
        role="group"
        aria-label={strings.direction}
      >
        {(
          [
            [LANGUAGE_CODES[1], LANGUAGE_CODES[0]],
            [LANGUAGE_CODES[0], LANGUAGE_CODES[1]],
          ] as Array<[Lang, Lang]>
        ).map(([src, tgt]) => {
          const dir = `${src}-${tgt}` as Direction;
          return (
            <button
              key={dir}
              type="button"
              className={direction === dir ? "seg-btn seg-active" : "seg-btn"}
              aria-pressed={direction === dir}
              onClick={() => changeDirection(dir)}
            >
              {formatDirectionLabel(src, tgt)}
            </button>
          );
        })}
      </div>
    ) : (
      <div className="dir-select-row">
        <select
          aria-label={strings.sourceLangLabel}
          value={dirSrc}
          onChange={(event) => {
            const nextSrc = event.target.value as Lang;
            const nextTgt = nextSrc === dirTgt ? dirSrc : dirTgt;
            changeDirection(`${nextSrc}-${nextTgt}` as Direction);
          }}
        >
          {LANGUAGE_CODES.map((code) => (
            <option key={code} value={code}>
              {SUPPORTED_LANGUAGES[code].nativeName}
            </option>
          ))}
        </select>
        <button
          type="button"
          className="btn-chip"
          aria-label={strings.swapDirection}
          onClick={() => changeDirection(`${dirTgt}-${dirSrc}` as Direction)}
        >
          ⇄
        </button>
        <select
          aria-label={strings.targetLangLabel}
          value={dirTgt}
          onChange={(event) => {
            const nextTgt = event.target.value as Lang;
            const nextSrc = nextTgt === dirSrc ? dirTgt : dirSrc;
            changeDirection(`${nextSrc}-${nextTgt}` as Direction);
          }}
        >
          {LANGUAGE_CODES.map((code) => (
            <option key={code} value={code}>
              {SUPPORTED_LANGUAGES[code].nativeName}
            </option>
          ))}
        </select>
      </div>
    );

  const audioFields = (
    <>
      <section className="sheet-group">
        <h3>{strings.direction}</h3>
        {directionControl}
      </section>

      <section className="sheet-group">
        <h3>{strings.audioInputSection}</h3>
        <div className="field-row">
          <label htmlFor="mic-select">{strings.micLabel}</label>
          <select
            id="mic-select"
            value={selectedDeviceId}
            disabled={micActive}
            onChange={(event) => setSelectedDeviceId(event.target.value)}
          >
            <option value="">{strings.defaultMic}</option>
            {devices.map((device) => (
              <option key={device.deviceId} value={device.deviceId}>
                {device.label}
              </option>
            ))}
          </select>
        </div>

        <label className="switch-row" htmlFor="raw-audio-toggle">
          <span>{strings.rawAudioLabel}</span>
          <input
            id="raw-audio-toggle"
            type="checkbox"
            checked={aiSettings.rawAudio}
            disabled={micActive}
            onChange={(event) =>
              updateAiSettings({ rawAudio: event.target.checked })
            }
          />
        </label>
        <p className="hint-text">{strings.rawAudioHint}</p>
      </section>

      <section className="sheet-group">
        <h3>{strings.broadcastVoiceSection}</h3>
        <label className="switch-row" htmlFor="voice-enabled-toggle">
          <span>{strings.broadcastVoiceEnable}</span>
          <input
            id="voice-enabled-toggle"
            type="checkbox"
            checked={aiSettings.voiceEnabled}
            onChange={(event) =>
              updateAiSettings({ voiceEnabled: event.target.checked })
            }
          />
        </label>
        {aiSettings.voiceEnabled ? (
          <>
            <div className="field-row">
              <label htmlFor="voice-select">{strings.ttsVoice}</label>
              <div className="input-with-btn">
                <select
                  id="voice-select"
                  value={aiSettings.voiceId}
                  onChange={(event) =>
                    updateAiSettings({
                      voiceId: event.target.value as SupertonicVoiceId,
                    })
                  }
                >
                  {SUPERTONIC_VOICES.map((voice) => (
                    <option key={voice.id} value={voice.id}>
                      {voice.label}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  className="btn-chip"
                  disabled={testingVoice}
                  onClick={() => void handleTestVoice()}
                >
                  {testingVoice ? strings.testingVoice : strings.testVoice}
                </button>
              </div>
            </div>
            <p className="hint-text">{strings.broadcastVoiceHint}</p>
          </>
        ) : null}
      </section>
    </>
  );

  const aiFields = (
    <section className="sheet-group">
      <h3>{strings.aiEngineSection}</h3>
      {aiSettings.mode === "browser" &&
      (preloadStatus || modelsReady || activeBackendLabel) ? (
        <div className="preload-row">
          {preloadStatus ? (
            <span className="pill-meta" role="status">
              {preloadStatus.percent !== null
                ? `${preloadStatus.label}: ${preloadStatus.percent}%`
                : preloadStatus.label}
            </span>
          ) : modelsReady ? (
            <span className="pill-meta">✓ {strings.modelsReady}</span>
          ) : null}
          {activeBackendLabel ? (
            <span className="pill-meta">
              {strings.translatorEngine}: {activeBackendLabel}
            </span>
          ) : null}
        </div>
      ) : null}
      <div className="field-row">
        <span className="field-label">{strings.aiModeLabel}</span>
        <div className="segmented mode-switch">
          {(
            [
              ["browser", strings.aiModeBrowser],
              ["local", strings.aiModeLocal],
            ] as Array<[AiMode, string]>
          ).map(([mode, label]) => (
            <button
              key={mode}
              type="button"
              className={
                aiSettings.mode === mode ? "seg-btn seg-active" : "seg-btn"
              }
              aria-pressed={aiSettings.mode === mode}
              onClick={() => {
                setFallbackNotice(null);
                updateAiSettings({ mode });
              }}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      {aiSettings.mode === "browser" ? (
        <div className="mode-panel">
          <div className="field-row">
            <span className="field-label">{strings.browserPresetLabel}</span>
            <div className="segmented preset-grid">
              {(
                [
                  ["light", strings.presetLight],
                  ["moderate", strings.presetModerate],
                  ["heavy", strings.presetHeavy],
                  ["intensive", strings.presetIntensive],
                ] as Array<[BrowserPreset, string]>
              ).map(([preset, label]) => (
                <button
                  key={preset}
                  type="button"
                  className={
                    aiSettings.browserPreset === preset
                      ? "seg-btn seg-active"
                      : "seg-btn"
                  }
                  aria-pressed={aiSettings.browserPreset === preset}
                  disabled={
                    micActive ||
                    (preset === "light" && chromeTranslatorAvailable === false)
                  }
                  onClick={() => {
                    pipelineRef.current?.clearFallback("translate");
                    setFallbackNotice((prev) =>
                      prev?.source === "chrome" ? null : prev,
                    );
                    updateAiSettings({ browserPreset: preset });
                    if (preset === "light") {
                      // Invoke synchronously inside click handler to preserve Chrome user activation.
                      void warmChromeTranslator(dirSrc, dirTgt).catch(() => {});
                      disposeBrowserTranslator();
                    }
                  }}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>
          <p className="hint-text">
            {aiSettings.browserPreset === "light"
              ? strings.presetLightHint
              : aiSettings.browserPreset === "moderate"
                ? strings.presetModerateHint
                : aiSettings.browserPreset === "heavy"
                  ? strings.presetHeavyHint
                  : strings.presetIntensiveHint}
          </p>
          {chromeTranslatorAvailable === false ? (
            <p className="hint-text">
              {strings.chromeTranslatorUnavailableHint}
            </p>
          ) : null}
          {webgpuAvailable === false ? (
            <p className="error-text">{strings.webGpuRequiredHint}</p>
          ) : null}
        </div>
      ) : (
        <div className="mode-panel">
          <div className="local-status-list">
            <div className="local-status-row">
              <span className="local-status-label">
                <span
                  className={
                    localProbe.stt?.ok
                      ? "status-dot status-dot-live"
                      : "status-dot status-dot-idle"
                  }
                />
                STT
              </span>
              <span className="local-status-value">
                {formatLocalStatus(localProbe.stt)}
              </span>
            </div>
            <div className="local-status-row">
              <span className="local-status-label">
                <span
                  className={
                    localProbe.translate?.ok
                      ? "status-dot status-dot-live"
                      : "status-dot status-dot-idle"
                  }
                />
                LLM
              </span>
              <span className="local-status-value">
                {formatLocalStatus(localProbe.translate)}
              </span>
            </div>
            <div className="local-status-row">
              <span className="local-status-label">
                <span
                  className={
                    !aiSettings.localTtsUrl.trim() || localProbe.tts?.ok
                      ? "status-dot status-dot-live"
                      : "status-dot status-dot-idle"
                  }
                />
                TTS
              </span>
              <span className="local-status-value">
                {aiSettings.localTtsUrl.trim()
                  ? formatLocalStatus(localProbe.tts)
                  : strings.localTtsBrowserDefault}
              </span>
            </div>
          </div>
          <div className="field-row">
            <label htmlFor="local-llm-preset">
              {strings.localLlmPresetLabel}
            </label>
            <select
              id="local-llm-preset"
              value={aiSettings.localLlmPreset}
              onChange={(event) =>
                updateAiSettings({
                  localLlmPreset: event.target.value as LocalLlmPreset,
                })
              }
            >
              <option value="qwen3-4b">{strings.localLlmPresetQwen3}</option>
              <option value="translategemma-4b">
                {strings.localLlmPresetTranslateGemma}
              </option>
            </select>
          </div>
          <div className="local-actions-row">
            <p className="hint-text">
              {strings.localSetupHint(aiSettings.localLlmPreset)}
            </p>
            <button
              type="button"
              className="btn-chip"
              disabled={probingLocal}
              onClick={() => void probeLocalEndpoints()}
            >
              {strings.refreshRooms}
            </button>
          </div>
          <details className="local-advanced">
            <summary>{strings.localAdvancedToggle}</summary>
            <div className="local-advanced-fields">
              <div className="field-row">
                <label htmlFor="local-stt-url">{strings.localSttUrl}</label>
                <div className="input-with-btn">
                  <input
                    id="local-stt-url"
                    type="text"
                    value={aiSettings.localSttUrl}
                    onChange={(event) =>
                      updateAiSettings({ localSttUrl: event.target.value })
                    }
                    autoCapitalize="none"
                    autoCorrect="off"
                  />
                  <button
                    type="button"
                    className="btn-chip"
                    onClick={() => void handleTestLocal("stt")}
                  >
                    {strings.testConnection}
                  </button>
                </div>
              </div>
              <div className="field-row">
                <label htmlFor="local-stt-model">{strings.localSttModel}</label>
                <input
                  id="local-stt-model"
                  type="text"
                  value={aiSettings.localSttModel}
                  onChange={(event) =>
                    updateAiSettings({ localSttModel: event.target.value })
                  }
                  autoCapitalize="none"
                  autoCorrect="off"
                />
              </div>
              <div className="field-row">
                <label htmlFor="local-translate-url">
                  {strings.localTranslateUrl}
                </label>
                <div className="input-with-btn">
                  <input
                    id="local-translate-url"
                    type="text"
                    value={aiSettings.localTranslateUrl}
                    onChange={(event) =>
                      updateAiSettings({
                        localTranslateUrl: event.target.value,
                      })
                    }
                    autoCapitalize="none"
                    autoCorrect="off"
                  />
                  <button
                    type="button"
                    className="btn-chip"
                    onClick={() => void handleTestLocal("translate")}
                  >
                    {strings.testConnection}
                  </button>
                </div>
              </div>
              <div className="field-row">
                <label htmlFor="local-translate-model">
                  {strings.localTranslateModel}
                </label>
                <input
                  id="local-translate-model"
                  type="text"
                  value={aiSettings.localTranslateModel}
                  placeholder={strings.localTranslateModelPlaceholder}
                  onChange={(event) =>
                    updateAiSettings({
                      localTranslateModel: event.target.value,
                    })
                  }
                  autoCapitalize="none"
                  autoCorrect="off"
                />
              </div>
              <div className="field-row">
                <label htmlFor="local-tts-url">{strings.localTtsUrl}</label>
                <div className="input-with-btn">
                  <input
                    id="local-tts-url"
                    type="text"
                    value={aiSettings.localTtsUrl}
                    placeholder={strings.localTtsUrlPlaceholder}
                    onChange={(event) =>
                      updateAiSettings({ localTtsUrl: event.target.value })
                    }
                    autoCapitalize="none"
                    autoCorrect="off"
                  />
                  <button
                    type="button"
                    className="btn-chip"
                    disabled={!aiSettings.localTtsUrl.trim()}
                    onClick={() => void handleTestLocal("tts")}
                  >
                    {strings.testConnection}
                  </button>
                </div>
              </div>
              {aiSettings.localTtsUrl.trim() ? (
                <>
                  <div className="field-row">
                    <label htmlFor="local-tts-model">
                      {strings.localTtsModel}
                    </label>
                    <input
                      id="local-tts-model"
                      type="text"
                      value={aiSettings.localTtsModel}
                      onChange={(event) =>
                        updateAiSettings({ localTtsModel: event.target.value })
                      }
                      autoCapitalize="none"
                      autoCorrect="off"
                    />
                  </div>
                  <div className="field-row">
                    <label htmlFor="local-tts-voice">
                      {strings.localTtsVoice}
                    </label>
                    <input
                      id="local-tts-voice"
                      type="text"
                      value={aiSettings.localTtsVoice}
                      onChange={(event) =>
                        updateAiSettings({ localTtsVoice: event.target.value })
                      }
                      autoCapitalize="none"
                      autoCorrect="off"
                    />
                  </div>
                </>
              ) : null}
              {localTestStatus ? (
                <p className={localTestStatus.ok ? "hint-text" : "error-text"}>
                  {localTestStatus.target === "stt"
                    ? "STT: "
                    : localTestStatus.target === "tts"
                      ? "TTS: "
                      : "LLM: "}
                  {localTestStatus.message}
                </p>
              ) : null}
            </div>
          </details>
        </div>
      )}
    </section>
  );

  const mergedGlossary = parseGlossaryEntries(
    aiSettings.glossary,
    dirSrc,
    dirTgt,
  );
  const swapBuiltIn = dirSrc === "en" && dirTgt === "ko";
  const customWithTarget = new Set(
    mergedGlossary
      .filter((entry) => entry.isCustom && entry.target.length > 0)
      .map((entry) => entry.source.toLowerCase()),
  );
  const bibleBookRows = BIBLE_BOOKS_GLOSSARY.map(([ko, en]) => ({
    source: swapBuiltIn ? en : ko,
    target: swapBuiltIn ? ko : en,
    isCustom: false,
  })).filter((entry) => !customWithTarget.has(entry.source.toLowerCase()));
  const bibleBookKeys = new Set(
    bibleBookRows.map((entry) => entry.source.toLowerCase()),
  );
  const coreKeys = new Set(
    mergedGlossary
      .filter((entry) => !entry.isCustom)
      .map((entry) => entry.source.toLowerCase()),
  );
  const glossaryEntries = [
    ...mergedGlossary.filter(
      (entry) =>
        entry.isCustom &&
        (entry.target.length > 0 ||
          !bibleBookKeys.has(entry.source.toLowerCase())),
    ),
    ...mergedGlossary.filter((entry) => !entry.isCustom),
    ...bibleBookRows.filter(
      (entry) => !coreKeys.has(entry.source.toLowerCase()),
    ),
  ];
  const glossaryFields = (
    <section className="sheet-group">
      <div className="field-row">
        <label htmlFor="sermon-topic">{strings.sermonTopicLabel}</label>
        <input
          id="sermon-topic"
          type="text"
          maxLength={MAX_TOPIC_LENGTH}
          value={aiSettings.sermonTopic}
          placeholder={strings.sermonTopicPlaceholder}
          onChange={(event) =>
            updateAiSettings({ sermonTopic: event.target.value })
          }
        />
      </div>
      <div className="field-row">
        <div className="field-inline">
          {editingGlossary ? (
            <label htmlFor="sermon-glossary">{strings.glossaryLabel}</label>
          ) : (
            <span className="field-label">{strings.glossaryLabel}</span>
          )}
          <button
            type="button"
            className="btn-chip glossary-mode-btn"
            onClick={() => {
              const next = !editingGlossary;
              setEditingGlossary(next);
              if (next) {
                window.setTimeout(() => glossaryInputRef.current?.focus(), 0);
              }
            }}
          >
            <svg
              width="14"
              height="14"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              {editingGlossary ? (
                <>
                  <rect x="3" y="4" width="18" height="16" rx="2" />
                  <path d="M3 10h18M12 10v10" />
                </>
              ) : (
                <path d="M12 5v14M5 12h14" />
              )}
            </svg>
            {editingGlossary
              ? strings.glossaryViewTable
              : strings.glossaryAddText}
          </button>
        </div>
        {editingGlossary ? (
          <textarea
            ref={glossaryInputRef}
            id="sermon-glossary"
            rows={4}
            maxLength={MAX_GLOSSARY_LENGTH}
            value={aiSettings.glossary}
            placeholder={strings.glossaryPlaceholder}
            onChange={(event) =>
              updateAiSettings({ glossary: event.target.value })
            }
          />
        ) : (
          <div className="glossary-table-wrap">
            <table className="glossary-table">
              <thead>
                <tr>
                  <th scope="col">{strings.glossaryColTerm}</th>
                  <th scope="col">{strings.glossaryColTranslation}</th>
                </tr>
              </thead>
              <tbody>
                {glossaryEntries.map((entry) => (
                  <tr
                    key={entry.source.toLowerCase()}
                    className={
                      entry.isCustom ? undefined : "glossary-row-builtin"
                    }
                  >
                    <td>{entry.source}</td>
                    <td>{entry.target || "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
      <p className="hint-text">{strings.glossaryStarterHint}</p>
    </section>
  );

  const hostedRooms = Object.values(roomStatuses)
    .filter((room) => room.hosted)
    .map((room) =>
      authSession?.roomId === room.roomId
        ? {
            ...room,
            live,
            listenerCount,
            segmentCount: segments.length,
            isHost: true,
          }
        : room,
    )
    .sort((a, b) =>
      roomSortDesc
        ? b.createdAt - a.createdAt || a.roomId.localeCompare(b.roomId)
        : a.createdAt - b.createdAt || a.roomId.localeCompare(b.roomId),
    );

  const deletableRoomIds = hostedRooms
    .filter((room) => room.isHost)
    .map((room) => room.roomId);

  const showingStudio = activeNav === "rooms" && live && !showSetup;
  const showingSetup = activeNav === "rooms" && !showingStudio;

  const navRail = (
    <nav
      className={
        navExpanded
          ? "host-rail host-rail-expanded no-print"
          : "host-rail no-print"
      }
      aria-label={strings.hostConsoleTitle}
    >
      {HOST_NAV_SECTIONS.map((section) => {
        const active = activeNav === section;
        const label =
          section === "rooms"
            ? strings.navRooms
            : section === "audio"
              ? strings.hostAudioShort
              : section === "ai"
                ? strings.hostAiShort
                : strings.hostGlossaryShort;
        return (
          <button
            key={section}
            type="button"
            className={
              active ? "host-rail-btn host-rail-btn-active" : "host-rail-btn"
            }
            aria-pressed={active}
            aria-label={label}
            title={navExpanded ? undefined : label}
            onClick={() => setActiveNav(section)}
          >
            {section === "rooms" ? (
              <svg
                width="20"
                height="20"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.9"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
              </svg>
            ) : section === "audio" ? (
              <svg
                width="20"
                height="20"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.9"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <line x1="4" y1="21" x2="4" y2="14" />
                <line x1="4" y1="10" x2="4" y2="3" />
                <line x1="12" y1="21" x2="12" y2="12" />
                <line x1="12" y1="8" x2="12" y2="3" />
                <line x1="20" y1="21" x2="20" y2="16" />
                <line x1="20" y1="12" x2="20" y2="3" />
                <line x1="2" y1="14" x2="6" y2="14" />
                <line x1="10" y1="8" x2="14" y2="8" />
                <line x1="18" y1="16" x2="22" y2="16" />
              </svg>
            ) : section === "ai" ? (
              <svg
                width="20"
                height="20"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.9"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <rect x="4" y="4" width="16" height="16" rx="3" />
                <rect x="9" y="9" width="6" height="6" rx="1" />
                <path d="M9 1v3M15 1v3M9 20v3M15 20v3M20 9h3M20 14h3M1 9h3M1 14h3" />
              </svg>
            ) : (
              <svg
                width="20"
                height="20"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.9"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <path d="M2 3h6a4 4 0 0 1 4 4v14a3 3 0 0 0-3-3H2z" />
                <path d="M22 3h-6a4 4 0 0 0-4 4v14a3 3 0 0 1 3-3h7z" />
              </svg>
            )}
            {navExpanded ? (
              <span className="host-rail-label">{label}</span>
            ) : null}
          </button>
        );
      })}
      <button
        type="button"
        className="host-rail-btn host-rail-toggle"
        aria-expanded={navExpanded}
        aria-label={navExpanded ? strings.collapseNav : strings.expandNav}
        title={navExpanded ? strings.collapseNav : strings.expandNav}
        onClick={() => setNavExpanded((prev) => !prev)}
      >
        <svg
          width="18"
          height="18"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.9"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <rect x="3" y="3" width="18" height="18" rx="2" />
          <path d="M9 3v18" />
          <path d={navExpanded ? "m16 15-3-3 3-3" : "m14 9 3 3-3 3"} />
        </svg>
      </button>
    </nav>
  );

  const hostedRoomsList = (
    <div className="hosted-rooms-list" role="list">
      {hostedRooms.map((room) => {
        const isPreset = (PRESET_ROOMS as readonly string[]).includes(
          room.roomId,
        );
        const presetLabel = isPreset
          ? strings.presetRoomLabels[
              room.roomId as (typeof PRESET_ROOMS)[number]
            ]
          : null;
        const isCurrent = authSession?.roomId === room.roomId;
        const isSelected = showingStudio
          ? isCurrent
          : normalizedRoomInput === room.roomId;
        const activeTime = formatActivityTime(room.lastActivityAt);
        const labelWords = (presetLabel ?? room.roomId)
          .trim()
          .split(/[\s-]+/)
          .filter(Boolean);
        const monogram = (
          labelWords.length >= 2
            ? `${labelWords[0][0]}${labelWords[1][0]}`
            : (presetLabel ?? room.roomId).slice(0, 2)
        ).toUpperCase();
        return (
          <div
            key={room.roomId}
            role="listitem"
            className={[
              "sidebar-room-item",
              isSelected ? "sidebar-room-item-active" : "",
              room.isHost ? "sidebar-room-item-deletable" : "",
            ]
              .filter(Boolean)
              .join(" ")}
          >
            <button
              type="button"
              className="sidebar-room-trigger"
              disabled={deletingRoomIds.includes(room.roomId)}
              aria-current={isSelected ? "true" : undefined}
              onClick={() => handleRejoinRoom(room)}
            >
              <span className="sidebar-room-header">
                <span className="room-avatar" aria-hidden="true">
                  {monogram}
                  {room.live ? <span className="room-avatar-dot" /> : null}
                </span>
                {room.live ? (
                  <span className="sr-only">{strings.liveBadge}</span>
                ) : null}
                <span className="sidebar-room-heading">
                  <strong className="sidebar-room-name">
                    {presetLabel ?? `/${room.roomId}`}
                  </strong>
                  {isPreset || activeTime ? (
                    <span className="sidebar-room-id-time">
                      {isPreset ? (
                        <span className="sidebar-room-slug">
                          /{room.roomId}
                        </span>
                      ) : null}
                      {activeTime ? (
                        <span className="hosted-room-time">{activeTime}</span>
                      ) : null}
                    </span>
                  ) : null}
                </span>
              </span>
              {!room.live || !room.isHost ? (
                <span className="sidebar-room-meta">
                  {!room.live ? (
                    <span className="sidebar-room-pill">
                      {strings.waitingBadge}
                    </span>
                  ) : null}
                  {!room.isHost ? (
                    <span className="sidebar-room-pill">
                      {strings.roomPasscodeRequired}
                    </span>
                  ) : null}
                </span>
              ) : null}
              <span className="sidebar-room-stats">
                <span>{strings.listenersCount(room.listenerCount)}</span>
                {room.segmentCount > 0 ? (
                  <span>{strings.segmentsCount(room.segmentCount)}</span>
                ) : null}
              </span>
            </button>
            {room.isHost ? (
              <button
                type="button"
                className="icon-btn sidebar-room-delete"
                aria-label={`${strings.deleteShort} /${room.roomId}`}
                title={strings.deleteShort}
                disabled={deletingRoomIds.includes(room.roomId)}
                onClick={(event) => {
                  event.stopPropagation();
                  void handleDeleteRoom(room.roomId);
                }}
              >
                <svg
                  width="15"
                  height="15"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.9"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <path d="M3 6h18" />
                  <path d="M8 6V4a1 1 0 0 1 1-1h6a1 1 0 0 1 1 1v2" />
                  <path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6" />
                </svg>
              </button>
            ) : null}
          </div>
        );
      })}
    </div>
  );

  const roomsSidebar = (
    <aside
      id="host-rooms-sidebar"
      className="host-sidebar no-print"
      aria-label={strings.navRooms}
    >
      <div className="host-sidebar-header">
        <h2>{strings.navRooms}</h2>
        <div className="host-sidebar-actions">
          <button
            type="button"
            className="icon-btn"
            aria-label={strings.refreshRooms}
            title={strings.refreshRooms}
            disabled={loadingRooms}
            onClick={() => void refreshRoomStatuses()}
          >
            <svg
              width="16"
              height="16"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.9"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <path d="M21 12a9 9 0 1 1-2.64-6.36L21 8" />
              <polyline points="21 3 21 8 16 8" />
            </svg>
          </button>
          <button
            type="button"
            className="icon-btn"
            aria-label={strings.newRoom}
            title={strings.newRoom}
            onClick={() => {
              setActiveNav("rooms");
              onShowSetupChange(true);
              window.setTimeout(() => roomInputRef.current?.focus(), 0);
            }}
          >
            <svg
              width="17"
              height="17"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <path d="M12 5v14M5 12h14" />
            </svg>
          </button>
        </div>
      </div>

      <div className="host-sidebar-scroll">
        <details open className="sidebar-section">
          <summary className="sidebar-section-summary">
            <svg
              className="sidebar-section-chevron"
              width="14"
              height="14"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2.2"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <path d="m9 18 6-6-6-6" />
            </svg>
            <span>{strings.hostPresetsTitle}</span>
          </summary>
          <div
            className="sidebar-section-body sidebar-presets"
            role="group"
            aria-label={strings.hostPresetsTitle}
          >
            {PRESET_ROOMS.map((presetId) => (
              <button
                key={presetId}
                type="button"
                className={
                  showingSetup && normalizedRoomInput === presetId
                    ? "btn-chip sidebar-preset-chip preset-chip-active"
                    : "btn-chip sidebar-preset-chip"
                }
                aria-pressed={showingSetup && normalizedRoomInput === presetId}
                onClick={() => {
                  setActiveNav("rooms");
                  onShowSetupChange(true);
                  handleRoomInputChange(presetId);
                }}
              >
                {strings.presetRoomLabels[presetId]}
              </button>
            ))}
          </div>
        </details>

        <div className="sidebar-section">
          <div className="sidebar-section-header">
            <button
              type="button"
              className="sidebar-section-summary"
              aria-expanded={activeRoomsOpen}
              aria-controls="sidebar-active-rooms-body"
              onClick={() => setActiveRoomsOpen((open) => !open)}
            >
              <svg
                className="sidebar-section-chevron"
                width="14"
                height="14"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2.2"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <path d="m9 18 6-6-6-6" />
              </svg>
              <span>{strings.hostedRoomsTitle}</span>
              {hostedRooms.length > 0 ? (
                <span className="sidebar-count">{hostedRooms.length}</span>
              ) : null}
            </button>
            {hostedRooms.length > 1 ? (
              <button
                type="button"
                className="icon-btn sidebar-sort-btn"
                aria-label={
                  roomSortDesc
                    ? strings.sortRoomsNewest
                    : strings.sortRoomsOldest
                }
                title={
                  roomSortDesc
                    ? strings.sortRoomsNewest
                    : strings.sortRoomsOldest
                }
                onClick={() => setRoomSortDesc((desc) => !desc)}
              >
                <svg
                  width="14"
                  height="14"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.9"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  {roomSortDesc ? (
                    <path d="M3 6h12M3 12h8M3 18h4M18 6v12m-3-3 3 3 3-3" />
                  ) : (
                    <path d="M3 6h4M3 12h8M3 18h12M18 18V6m-3 3 3-3 3 3" />
                  )}
                </svg>
              </button>
            ) : null}
            {deletableRoomIds.length > 0 ? (
              <button
                type="button"
                className="icon-btn sidebar-delete-all"
                aria-label={strings.deleteAllRooms}
                title={strings.deleteAllRooms}
                disabled={deletingRoomIds.length > 0}
                onClick={() => void handleDeleteAllRooms(deletableRoomIds)}
              >
                <svg
                  width="14"
                  height="14"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.9"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <path d="M3 6h18" />
                  <path d="M8 6V4a1 1 0 0 1 1-1h6a1 1 0 0 1 1 1v2" />
                  <path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6" />
                </svg>
              </button>
            ) : null}
          </div>
          {activeRoomsOpen ? (
            <div
              id="sidebar-active-rooms-body"
              className="sidebar-section-body"
            >
              {hostedRooms.length > 0 ? (
                hostedRoomsList
              ) : (
                <p className="hint-text lobby-empty-state">
                  {strings.noActiveRooms}
                </p>
              )}
            </div>
          ) : null}
        </div>
      </div>
    </aside>
  );

  const banners = (
    <>
      {authSession && connState === "reconnecting" ? (
        <div className="banner-warn no-print">{strings.offlineError}</div>
      ) : null}
      {cacheWarning ? (
        <div className="banner-warn banner-with-actions no-print">
          <span>{strings.modelCacheWarning}</span>
          <div className="banner-actions">
            <button
              type="button"
              className="btn-chip"
              onClick={() => setCacheWarning(false)}
            >
              {strings.dismiss}
            </button>
          </div>
        </div>
      ) : null}
      {fallbackNotice ? (
        <div className="banner-warn banner-with-actions no-print">
          <span>
            {strings.fallbackNotice(
              fallbackNotice.stage,
              fallbackNotice.message,
              fallbackNotice.source,
            )}
          </span>
          <div className="banner-actions">
            <button
              type="button"
              className="btn-chip"
              onClick={() => {
                pipelineRef.current?.clearFallback(fallbackNotice.stage);
                setFallbackNotice(null);
              }}
            >
              {strings.retry}
            </button>
            <button
              type="button"
              className="btn-chip"
              onClick={() => setFallbackNotice(null)}
            >
              {strings.dismiss}
            </button>
          </div>
        </div>
      ) : null}
      {aiSettings.mode === "browser" && webgpuAvailable === false ? (
        <div className="banner-error no-print">
          {strings.webGpuRequiredHint}
        </div>
      ) : null}
      {error ? <div className="banner-error no-print">{error}</div> : null}
    </>
  );

  const layoutClass = [
    "host-lobby-layout",
    showingStudio
      ? "host-is-studio"
      : activeNav === "rooms"
        ? ""
        : "host-is-settings",
  ]
    .filter(Boolean)
    .join(" ");

  const activeSettingsTitle =
    activeNav === "audio"
      ? strings.hostAudioShort
      : activeNav === "ai"
        ? strings.hostAiShort
        : strings.hostGlossaryShort;

  return (
    <>
      <div className={layoutClass}>
        {navRail}
        {roomsSidebar}

        {showingStudio ? (
          <main className="host-main host-studio">
            {banners}

            <section className="broadcast-bar no-print">
              <div className="broadcast-row broadcast-row-top">
                <div className="broadcast-meta">
                  <button
                    type="button"
                    className="icon-btn broadcast-back-btn"
                    aria-label={strings.hostSetupBackLabel}
                    title={strings.hostSetupBackLabel}
                    onClick={() => onShowSetupChange(true)}
                  >
                    <svg
                      width="18"
                      height="18"
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="2"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      aria-hidden="true"
                    >
                      <path d="m15 18-6-6 6-6" />
                    </svg>
                  </button>
                  <span className="broadcast-room-code">/{activeRoomId}</span>
                  <span className={badgeClass}>{badgeText}</span>
                  <span className="pill-meta">
                    {strings.listenersCount(listenerCount)}
                  </span>
                </div>

                <button
                  type="button"
                  className="icon-btn"
                  aria-label={strings.shareRoom}
                  title={strings.shareRoom}
                  onClick={() => setShowQr(true)}
                >
                  <svg
                    width="18"
                    height="18"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.9"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    aria-hidden="true"
                  >
                    <path d="M4 12v8a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-8" />
                    <polyline points="16 6 12 2 8 6" />
                    <line x1="12" y1="2" x2="12" y2="15" />
                  </svg>
                </button>
              </div>

              <div className="broadcast-row-controls">
                <div className="broadcast-left">
                  <button
                    type="button"
                    className={
                      micActive
                        ? "btn-danger broadcast-action-btn"
                        : "btn-primary broadcast-action-btn"
                    }
                    onClick={() =>
                      micActive ? stopMic(true) : void startMic()
                    }
                  >
                    {micActive ? (
                      <svg
                        width="14"
                        height="14"
                        viewBox="0 0 24 24"
                        fill="currentColor"
                        aria-hidden="true"
                      >
                        <rect x="6" y="6" width="12" height="12" rx="2" />
                      </svg>
                    ) : (
                      <svg
                        width="15"
                        height="15"
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="2.1"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        aria-hidden="true"
                      >
                        <path d="M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3Z" />
                        <path d="M19 10v2a7 7 0 0 1-14 0v-2" />
                        <line x1="12" y1="19" x2="12" y2="22" />
                      </svg>
                    )}
                    <span>
                      {micActive ? strings.stopMic : strings.startMic}
                    </span>
                  </button>
                  {micActive ? (
                    <div className="meter-track" aria-label="Microphone level">
                      <div
                        className="meter-fill"
                        style={{ width: `${Math.round(micLevel * 100)}%` }}
                      />
                    </div>
                  ) : null}
                </div>

                <div className="broadcast-center">{directionControl}</div>

                <button
                  type="button"
                  className="btn-danger broadcast-action-btn broadcast-end-btn"
                  onClick={handleEndService}
                >
                  {strings.endService}
                </button>
              </div>
            </section>

            <TranscriptFeed
              roomId={activeRoomId}
              segments={segments}
              interim={interim}
              bilingual
              fontScale={fontScale}
              onFontScaleChange={updateFontScale}
              strings={strings}
              variant="host"
              onClear={handleClearTranscript}
            />

            <form
              className="composer-bar no-print"
              onSubmit={(e) => void handleSendText(e)}
            >
              <label htmlFor="host-manual-text" className="sr-only">
                {strings.hostComposerTitle}
              </label>
              <input
                id="host-manual-text"
                type="text"
                value={textInput}
                onChange={(event) => setTextInput(event.target.value)}
                placeholder={strings.textInputPlaceholder}
                maxLength={MAX_TEXT_LENGTH}
              />
              <button
                type="submit"
                className="btn-primary"
                disabled={!textInput.trim() || sendingText}
              >
                {strings.sendText}
              </button>
            </form>
          </main>
        ) : activeNav === "rooms" ? (
          <main className="host-main host-main-scroll">
            <div className="host-pane-inner no-print">
              <div className="room-header">
                <div className="room-header-top">
                  <div className="room-title-group">
                    <h1 className="room-title">{strings.hostConsoleTitle}</h1>
                  </div>
                  <div className="room-badges">
                    <span className={badgeClass}>{badgeText}</span>
                    {authSession ? (
                      <span className="pill-meta">
                        {strings.listenersCount(listenerCount)}
                      </span>
                    ) : null}
                  </div>
                </div>
              </div>

              {banners}

              <section className="card-surface section-card">
                <h2>{strings.hostRoomDetailsTitle}</h2>
                <form
                  className="host-session-form"
                  onSubmit={(event) => void handleStartService(event)}
                >
                  <div className="field-grid-2">
                    <div className="field-row">
                      <label htmlFor="host-room">{strings.hostRoomLabel}</label>
                      <input
                        ref={roomInputRef}
                        id="host-room"
                        type="text"
                        value={roomInput}
                        onChange={(event) =>
                          handleRoomInputChange(event.target.value)
                        }
                        placeholder={DEFAULT_ROOM_ID}
                        autoCapitalize="none"
                        autoCorrect="off"
                        spellCheck={false}
                      />
                    </div>

                    <div className="field-row">
                      <label htmlFor="host-passcode">
                        {strings.hostPasscodeLabel}
                      </label>
                      <input
                        ref={passcodeInputRef}
                        id="host-passcode"
                        type="password"
                        value={passcode}
                        maxLength={MAX_PASSCODE_LENGTH}
                        onChange={(event) => setPasscode(event.target.value)}
                        placeholder={
                          isSelectedUnlocked
                            ? strings.passcodeUnlockedPlaceholder
                            : strings.hostPasscodePlaceholder
                        }
                        autoComplete="current-password"
                      />
                    </div>
                  </div>

                  {isSelectedHostedOther && selectedRoomStatus ? (
                    <p className="hint-text">
                      {strings.roomHostedHint(
                        selectedRoomStatus.roomId,
                        selectedRoomStatus.live
                          ? strings.liveBadge
                          : strings.waitingBadge,
                        selectedRoomStatus.listenerCount,
                      )}
                    </p>
                  ) : isSelectedUnlocked && normalizedRoomInput ? (
                    <p className="hint-text">
                      {strings.roomUnlockedHint(normalizedRoomInput)}
                    </p>
                  ) : null}

                  <button
                    type="submit"
                    className="btn-primary host-start-btn"
                    disabled={
                      claiming ||
                      (normalizedRoomInput !== null &&
                        deletingRoomIds.includes(normalizedRoomInput))
                    }
                  >
                    {isSelectedHostedOther ||
                    (isSelectedUnlocked &&
                      (authSession?.roomId === normalizedRoomInput
                        ? live
                        : Boolean(selectedRoomStatus?.live)))
                      ? strings.rejoinRoomButton
                      : strings.startService}
                  </button>
                </form>
              </section>
            </div>
          </main>
        ) : (
          <main className="host-main host-main-scroll">
            <div className="host-pane-inner no-print">
              <div className="room-header">
                <h1 className="room-title">{activeSettingsTitle}</h1>
              </div>

              {banners}

              <section className="card-surface host-settings-card">
                {activeNav === "audio"
                  ? audioFields
                  : activeNav === "ai"
                    ? aiFields
                    : glossaryFields}
              </section>
            </div>
          </main>
        )}
      </div>

      {preloadStatus ? (
        <div
          className={
            showingStudio
              ? "banner-warn preload-banner preload-toast preload-toast-studio no-print"
              : "banner-warn preload-banner preload-toast no-print"
          }
        >
          <div className="preload-banner-label" role="status">
            <span>{preloadStatus.label}</span>
            {preloadStatus.percent !== null ? (
              <span>{preloadStatus.percent}%</span>
            ) : null}
          </div>
          <div
            className="preload-progress-track"
            role="progressbar"
            aria-label={preloadStatus.label}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={preloadStatus.percent ?? undefined}
          >
            <div
              key={preloadStatus.label}
              className={
                preloadStatus.percent === null
                  ? "preload-progress-fill preload-progress-indeterminate"
                  : "preload-progress-fill"
              }
              style={
                preloadStatus.percent !== null
                  ? { width: `${preloadStatus.percent}%` }
                  : undefined
              }
            />
          </div>
        </div>
      ) : null}

      {showQr ? (
        <div className="modal-backdrop" onClick={() => setShowQr(false)}>
          <div
            className="modal-card modal-qr printable-qr"
            role="dialog"
            aria-modal="true"
            aria-labelledby="qr-title"
            onClick={(event) => event.stopPropagation()}
          >
            <div className="modal-header">
              <h2 id="qr-title">{strings.shareTitle}</h2>
              <button
                type="button"
                className="icon-btn no-print"
                aria-label={strings.close}
                onClick={() => setShowQr(false)}
              >
                <CloseIcon />
              </button>
            </div>
            <div className="modal-body modal-qr-body">
              <p className="qr-room-label">/{activeRoomId}</p>
              <div className="qr-frame">
                <QrCode value={listenerUrl} size={200} label={listenerUrl} />
              </div>
              <p className="qr-caption">{strings.qrCaption}</p>
              <code className="qr-url">{listenerUrl}</code>
              <div className="modal-actions no-print">
                <button
                  type="button"
                  className="btn-primary"
                  onClick={() => void handleCopyLink()}
                >
                  {copiedLink ? strings.copied : strings.copyLink}
                </button>
                <button
                  type="button"
                  className="btn-secondary"
                  onClick={() => window.print()}
                >
                  {strings.printQr}
                </button>
              </div>
            </div>
          </div>
        </div>
      ) : null}
    </>
  );
}
