import {
  type CSSProperties,
  type ChangeEvent as ReactChangeEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  BIBLE_BOOKS_GLOSSARY,
  cleanTranscriptText,
  formatGlossaryFile,
  listGlossaryDisplayEntries,
  parseImportedGlossaryText,
} from "../../shared/ai.ts";
import {
  DEFAULT_DIRECTION,
  DEFAULT_ROOM_ID,
  type Direction,
  LANGUAGE_CODES,
  type Lang,
  MAX_GLOSSARY_LENGTH,
  MAX_PASSCODE_LENGTH,
  MAX_SEGMENTS,
  MAX_SERMON_NOTES_LENGTH,
  MAX_TEXT_LENGTH,
  MAX_TOPIC_LENGTH,
  PRESET_ROOMS,
  type RoomStatus,
  SUPPORTED_LANGUAGES,
  type TranscriptSegment,
  formatDirectionLabel,
  hashHostToken,
  isHexHash,
  isPresetRoomId,
  normalizeRoomId,
  resolveDirection,
} from "../../shared/protocol.ts";
import { sttClient, translateClient } from "../lib/ai-client.ts";
import {
  type AudioInputDevice,
  VadAudioCapture,
  listAudioInputs,
  preloadVad,
} from "../lib/audio-capture.ts";
import {
  type AiMode,
  BROWSER_PRESETS,
  type FallbackEvent,
  type HostAiSettings,
  HostSpeechPipeline,
  LOCAL_LLM_PRESETS,
  LOCAL_LLM_PRESET_IDS,
  type LocalEndpointProbe,
  type LocalLlmPreset,
  loadHostAiSettings,
  saveHostAiSettings,
  testLocalEndpoint,
} from "../lib/host-ai.ts";
import type { Strings } from "../lib/i18n.ts";
import { type ConnectionState, RoomClient } from "../lib/room-client.ts";
import type { WorkerProgressMessage } from "../workers/worker-utils.ts";
import { LinkIcon, ShareQrModal } from "./QrCode.tsx";
import {
  CloseIcon,
  type InterimCaption,
  MicIcon,
  TranscriptFeed,
  clampFontScale,
  downloadTextFile,
  formatLocalTime,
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
type GlossaryFilter =
  "all" | "custom" | "theology" | "worship" | "people" | "books";
const MAX_GLOSSARY_IMPORT_BYTES = 128_000;
const HOST_NAV_SECTIONS: readonly HostNavSection[] = [
  "rooms",
  "audio",
  "ai",
  "glossary",
];

const HOST_TOKENS_STORAGE_KEY = "gnt-host-tokens";
const HOST_FONT_SCALE_STORAGE_KEY = "gnt-host-font-scale";
const HOST_SIDEBAR_WIDTH_STORAGE_KEY = "gnt-host-sidebar-width";
const HOST_SIDEBAR_MIN_WIDTH = 220;
const HOST_SIDEBAR_MAX_WIDTH = 520;
const HOST_MAIN_MIN_WIDTH = 320;
const DEFAULT_HOST_FONT_SCALE = 1.1;
const DEFAULT_HOST_PASSCODE = "8491";

function clampSidebarWidth(
  width: number,
  maxWidth = HOST_SIDEBAR_MAX_WIDTH,
): number {
  return Math.max(
    HOST_SIDEBAR_MIN_WIDTH,
    Math.min(maxWidth, Math.round(width)),
  );
}

function getWindowMaxSidebarWidth(): number {
  return Math.max(HOST_SIDEBAR_MIN_WIDTH, window.innerWidth - 420);
}

function getDefaultSidebarWidth(): number {
  return Math.max(
    HOST_SIDEBAR_MIN_WIDTH,
    Math.round((window.innerWidth - 57) / 3),
  );
}

function getMaxSidebarWidth(sidebar: HTMLElement | null): number {
  const layout = sidebar?.parentElement;
  if (!sidebar || !layout) return HOST_SIDEBAR_MAX_WIDTH;
  const available =
    layout.getBoundingClientRect().right -
    sidebar.getBoundingClientRect().left -
    HOST_MAIN_MIN_WIDTH;
  return Math.max(HOST_SIDEBAR_MIN_WIDTH, Math.floor(available));
}

function loadHostSidebarWidth(): number | null {
  try {
    const raw = Number(localStorage.getItem(HOST_SIDEBAR_WIDTH_STORAGE_KEY));
    return Number.isFinite(raw) && raw > 0
      ? clampSidebarWidth(raw, getWindowMaxSidebarWidth())
      : null;
  } catch {
    return null;
  }
}

function saveHostSidebarWidth(width: number | null): void {
  try {
    if (width === null) {
      localStorage.removeItem(HOST_SIDEBAR_WIDTH_STORAGE_KEY);
    } else {
      localStorage.setItem(HOST_SIDEBAR_WIDTH_STORAGE_KEY, String(width));
    }
  } catch {
    // Ignore localStorage restrictions.
  }
}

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

function RefreshIcon() {
  return (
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
  );
}

function TrashIcon({ size = 14 }: { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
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
  );
}

function ChevronIcon() {
  return (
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
  );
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

  const [aiSettings, setAiSettings] =
    useState<HostAiSettings>(loadHostAiSettings);
  const [webgpuAvailable, setWebgpuAvailable] = useState<boolean | null>(null);
  const [localTestStatus, setLocalTestStatus] = useState<{
    target: "stt" | "translate";
    ok: boolean;
    message: string;
  } | null>(null);
  const [localProbe, setLocalProbe] = useState<{
    stt?: LocalEndpointProbe;
    translate?: LocalEndpointProbe;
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

  const [showQr, setShowQr] = useState(false);
  const [activeNav, setActiveNav] = useState<HostNavSection>("rooms");
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [sidebarWidth, setSidebarWidth] = useState<number | null>(
    loadHostSidebarWidth,
  );
  const [resizingSidebar, setResizingSidebar] = useState(false);
  const [activeRoomsOpen, setActiveRoomsOpen] = useState(true);
  const [roomSortDesc, setRoomSortDesc] = useState(true);
  const [editingGlossary, setEditingGlossary] = useState(false);
  const [glossarySearch, setGlossarySearch] = useState("");
  const [glossaryCategory, setGlossaryCategory] =
    useState<GlossaryFilter>("all");
  const [glossaryImportError, setGlossaryImportError] = useState<string | null>(
    null,
  );
  const [glossaryImportNote, setGlossaryImportNote] = useState<string | null>(
    null,
  );
  const [roomStatuses, setRoomStatuses] = useState<Record<string, RoomStatus>>(
    {},
  );
  const [loadingRooms, setLoadingRooms] = useState(false);
  const [deletingRoomIds, setDeletingRoomIds] = useState<readonly string[]>([]);

  const roomClientRef = useRef<RoomClient | null>(null);
  const vadRef = useRef<VadAudioCapture | null>(null);
  const meterFillRef = useRef<HTMLDivElement | null>(null);
  const directionRef = useRef<Direction>(direction);
  const aiSettingsRef = useRef<HostAiSettings>(aiSettings);
  const stringsRef = useRef(strings);
  stringsRef.current = strings;
  const storagePersistedRef = useRef(false);
  const pipelineRef = useRef<HostSpeechPipeline | null>(null);
  const pendingStartRef = useRef(false);
  const startingMicRef = useRef(false);
  const hasListeningInterimRef = useRef(false);
  const micGenRef = useRef(0);
  const sessionGenRef = useRef(0);
  const roomRefreshGenRef = useRef(0);
  const deletingRoomIdsRef = useRef<Set<string>>(new Set());
  const roomInputRef = useRef<HTMLInputElement | null>(null);
  const passcodeInputRef = useRef<HTMLInputElement | null>(null);
  const glossaryInputRef = useRef<HTMLTextAreaElement | null>(null);
  const glossaryFileInputRef = useRef<HTMLInputElement | null>(null);
  const sidebarRef = useRef<HTMLElement | null>(null);
  const sidebarDragRef = useRef<{
    pointerId: number;
    startX: number;
    startWidth: number;
    maxWidth: number;
    latestWidth: number;
    moved: boolean;
  } | null>(null);
  const preloadingRef = useRef(false);
  const preloadedKeyRef = useRef<string | null>(null);
  const localProbeGenRef = useRef(0);
  const preloadTimerRef = useRef<number | null>(null);
  const pendingPreloadStatusRef = useRef<{
    label: string;
    percent: number | null;
  } | null>(null);
  const lastPreloadAtRef = useRef(0);

  const onShowSetupChangeRef = useRef(onShowSetupChange);
  onShowSetupChangeRef.current = onShowSetupChange;

  directionRef.current = direction;
  aiSettingsRef.current = aiSettings;

  const emitListeningInterim = (
    srcLang: Lang,
    tgtLang: Lang,
    sourceText: string,
  ) => {
    hasListeningInterimRef.current = true;
    setInterim({
      srcLang,
      tgtLang,
      sourceText,
      translatedText: "",
      stage: "listening",
    });
    roomClientRef.current?.send({
      type: "interim",
      srcLang,
      tgtLang,
      sourceText,
      translatedText: "",
    });
  };

  if (!pipelineRef.current) {
    pipelineRef.current = new HostSpeechPipeline({
      getSettings: () => aiSettingsRef.current,
      onClauseBuffered: ({ srcLang, tgtLang, sourceText }) => {
        emitListeningInterim(srcLang, tgtLang, sourceText);
      },
      onTranslating: ({ srcLang, tgtLang, sourceText }) => {
        hasListeningInterimRef.current = false;
        setInterim({
          srcLang,
          tgtLang,
          sourceText,
          translatedText: "",
          stage: "translating",
        });
      },
      onTranslatingCancel: () => {
        hasListeningInterimRef.current = false;
        setInterim(null);
      },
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
      onFallback: (event) => setFallbackNotice(event),
      onError: (message) => {
        hasListeningInterimRef.current = false;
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
  }, [aiSettings]);

  const probeLocalEndpoints = useCallback(async (): Promise<void> => {
    const gen = ++localProbeGenRef.current;
    const { localSttUrl, localTranslateUrl } = aiSettingsRef.current;
    setProbingLocal(true);
    try {
      const [stt, translate] = await Promise.all([
        testLocalEndpoint(localSttUrl, { allowHealthFallback: true }),
        testLocalEndpoint(localTranslateUrl),
      ]);
      if (gen !== localProbeGenRef.current) return;
      setLocalProbe({ stt, translate });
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
            hasListeningInterimRef.current = false;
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
            hasListeningInterimRef.current = false;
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
      pipelineRef.current?.resetContext();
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
          : event.task === "vad"
            ? "Silero VAD"
            : "Translator");
      reportModelPhase(label, event.progress, event.status);
    };
    const u1 = sttClient.onProgress(onProgress);
    const u2 = translateClient.onProgress(onProgress);
    return () => {
      u1();
      u2();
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
    return key === settings.browserPreset;
  }

  const modelsReady = isPreloadedFor(aiSettings, preloadedKey);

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
      await translateClient.load(preset.translatorEngine);
      preloadedKeyRef.current = presetKey;
      setPreloadedKey(presetKey);
      if (aiSettingsRef.current.browserPreset === presetKey) {
        setActiveBackendLabel(preset.translatorLabel);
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

  async function handleTestLocal(target: "stt" | "translate"): Promise<void> {
    const url =
      target === "stt" ? aiSettings.localSttUrl : aiSettings.localTranslateUrl;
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
    if (probe.blocked) {
      return location.protocol === "https:"
        ? strings.localStatusBlocked
        : strings.localStatusOffline;
    }
    return probe.message || strings.localStatusOffline;
  }

  async function startMic(): Promise<void> {
    if (startingMicRef.current || micActive) return;
    startingMicRef.current = true;
    const gen = ++micGenRef.current;
    setError(null);

    let capture: VadAudioCapture | null = null;
    try {
      const sessionGen = sessionGenRef.current;
      capture = new VadAudioCapture();
      vadRef.current = capture;
      await capture.start({
        deviceId: selectedDeviceId || undefined,
        rawAudio: aiSettingsRef.current.rawAudio,
        enableInterim: true,
        onLevel: (level) => {
          if (meterFillRef.current) {
            meterFillRef.current.style.width = `${Math.round(level * 100)}%`;
          }
        },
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
              emitListeningInterim(srcLang, tgtLang, cleaned);
            },
          );
        },
        onUtterance: (audio, flushed) => {
          pipelineRef.current?.enqueueAudio(
            audio,
            directionRef.current,
            () => sessionGen === sessionGenRef.current,
            flushed,
          );
        },
      });
      if (gen !== micGenRef.current) return;
      void listAudioInputs()
        .then((list) => {
          if (gen === micGenRef.current) setDevices(list);
        })
        .catch(() => {
          // Ignore device enumeration errors in restricted contexts.
        });
      setMicActive(true);
    } catch {
      if (capture && vadRef.current === capture) {
        vadRef.current = null;
      }
      if (gen === micGenRef.current) {
        setError(stringsRef.current.hostErrorNoMic);
      }
    } finally {
      startingMicRef.current = false;
    }
  }

  function stopMic(flush = false): void {
    micGenRef.current += 1;
    vadRef.current?.stop({ flush });
    vadRef.current = null;
    if (flush) {
      const sessionGen = sessionGenRef.current;
      pipelineRef.current?.enqueueFlush(() => {
        if (
          sessionGen !== sessionGenRef.current ||
          !hasListeningInterimRef.current
        ) {
          return;
        }
        hasListeningInterimRef.current = false;
        setInterim((prev) => (prev?.stage === "listening" ? null : prev));
        const { srcLang, tgtLang } = resolveDirection(directionRef.current);
        roomClientRef.current?.send({
          type: "interim",
          srcLang,
          tgtLang,
          sourceText: "",
          translatedText: "",
        });
      });
    } else {
      hasListeningInterimRef.current = false;
    }
    setMicActive(false);
    if (meterFillRef.current) {
      meterFillRef.current.style.width = "0%";
    }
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

    if (!trimmedPasscode && roomStatuses[normalized]?.hosted) {
      setError(strings.passcodeRequiredError);
      passcodeInputRef.current?.focus();
      return;
    }

    const useDefaultPasscode = !trimmedPasscode;
    const effectivePasscode = trimmedPasscode || DEFAULT_HOST_PASSCODE;
    setClaiming(true);
    try {
      const res = await fetch("/api/rooms", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          roomId: normalized,
          passcode: effectivePasscode,
          ...(useDefaultPasscode ? { createOnly: true } : {}),
        }),
      });
      let data: {
        ok?: boolean;
        roomId?: string;
        tokenHash?: string;
        error?: string;
      } | null = null;
      try {
        data = (await res.json()) as {
          ok?: boolean;
          roomId?: string;
          tokenHash?: string;
          error?: string;
        };
      } catch {
        // Non-JSON error body (e.g., gateway error page).
      }
      if (!res.ok || !data?.roomId || !data?.tokenHash) {
        if (res.status === 409) {
          setError(strings.passcodeRequiredError);
          passcodeInputRef.current?.focus();
        } else {
          setError(
            data?.error ??
              (res.status >= 500
                ? strings.roomClaimNetworkError
                : strings.passcodeMismatch),
          );
        }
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
      setError(strings.roomClaimNetworkError);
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
    window.setTimeout(() => passcodeInputRef.current?.focus(), 0);
  }

  async function deleteRoomRequest(
    targetRoomId: string,
  ): Promise<string | null> {
    const storedToken =
      authSession?.roomId === targetRoomId
        ? authSession.tokenHash
        : readStoredToken(targetRoomId);
    const trimmedPasscode = passcode.trim();
    if (!storedToken && !trimmedPasscode) {
      return strings.roomPasscodeRequired;
    }
    const tokenHash =
      storedToken ?? (await hashHostToken(targetRoomId, trimmedPasscode));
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
    if (error === strings.passcodeRequiredError) {
      setError(null);
    }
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
    if (nextDir !== directionRef.current) {
      pipelineRef.current?.flushPendingClause();
    }
    setDirection(nextDir);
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
        <label className="sr-only" htmlFor="mic-select">
          {strings.micLabel}
        </label>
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

        <label className="switch-row" htmlFor="raw-audio-toggle">
          <span>{strings.rawAudioLabel}</span>
          <input
            id="raw-audio-toggle"
            type="checkbox"
            role="switch"
            aria-describedby="raw-audio-hint"
            checked={aiSettings.rawAudio}
            disabled={micActive}
            onChange={(event) =>
              updateAiSettings({ rawAudio: event.target.checked })
            }
          />
        </label>
        <p id="raw-audio-hint" className="hint-text">
          {strings.rawAudioHint}
        </p>
      </section>
    </>
  );

  const aiFields = (
    <section className="sheet-group">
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
      <div
        className="segmented mode-switch"
        role="group"
        aria-label={strings.aiModeLabel}
      >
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

      {aiSettings.mode === "browser" ? (
        <div className="mode-panel">
          <div className="field-inline">
            <span className="field-label">{strings.browserPresetLabel}</span>
            <span className="pill-meta">{strings.presetDefault}</span>
          </div>
          <p className="hint-text">{strings.presetDefaultHint}</p>
          {webgpuAvailable === false ? (
            <p className="error-text" role="alert">
              {strings.webGpuRequiredHint}
            </p>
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
                  aria-hidden="true"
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
                  aria-hidden="true"
                />
                LLM
              </span>
              <span className="local-status-value">
                {formatLocalStatus(localProbe.translate)}
              </span>
            </div>
          </div>
          {location.protocol === "https:" &&
          (localProbe.stt?.blocked || localProbe.translate?.blocked) ? (
            <p className="hint-text">{strings.localNetworkBlockedHint}</p>
          ) : null}
          <div className="field-row">
            <div className="field-inline">
              <label htmlFor="local-llm-preset">
                {strings.localLlmPresetLabel}
              </label>
              <button
                type="button"
                className="icon-btn"
                aria-label={strings.refreshRooms}
                title={strings.refreshRooms}
                disabled={probingLocal}
                onClick={() => void probeLocalEndpoints()}
              >
                <RefreshIcon />
              </button>
            </div>
            <select
              id="local-llm-preset"
              value={aiSettings.localLlmPreset}
              onChange={(event) =>
                updateAiSettings({
                  localLlmPreset: event.target.value as LocalLlmPreset,
                })
              }
            >
              {LOCAL_LLM_PRESET_IDS.map((presetId) => (
                <option key={presetId} value={presetId}>
                  {strings.localLlmPresetLabels[presetId] ??
                    LOCAL_LLM_PRESETS[presetId].label}
                </option>
              ))}
            </select>
          </div>
          <p className="hint-text">
            {strings.localSetupHint(aiSettings.localLlmPreset)}
          </p>
          <details className="local-advanced">
            <summary>{strings.localAdvancedToggle}</summary>
            <div className="local-advanced-fields">
              <div className="field-row">
                <label htmlFor="local-stt-url">{strings.localSttUrl}</label>
                <div className="input-with-btn">
                  <input
                    id="local-stt-url"
                    type="text"
                    inputMode="url"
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
                    inputMode="url"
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
              {localTestStatus ? (
                <p
                  className={localTestStatus.ok ? "hint-text" : "error-text"}
                  role={localTestStatus.ok ? "status" : "alert"}
                >
                  {localTestStatus.target === "stt" ? "STT: " : "LLM: "}
                  {localTestStatus.message}
                </p>
              ) : null}
            </div>
          </details>
        </div>
      )}
    </section>
  );

  const builtInTermCount = useMemo(
    () =>
      listGlossaryDisplayEntries("", dirSrc, dirTgt).filter(
        (entry) => entry.category !== "books",
      ).length,
    [dirSrc, dirTgt],
  );
  const glossaryEntries = useMemo(
    () =>
      listGlossaryDisplayEntries(
        aiSettings.glossary,
        dirSrc,
        dirTgt,
        aiSettings.weeklyGlossary,
      ),
    [aiSettings.glossary, aiSettings.weeklyGlossary, dirSrc, dirTgt],
  );
  const filteredGlossaryEntries = useMemo(() => {
    const query = glossarySearch.trim().toLowerCase();
    return glossaryEntries.filter((entry) => {
      if (glossaryCategory === "custom" && !entry.isCustom) return false;
      if (
        glossaryCategory !== "all" &&
        glossaryCategory !== "custom" &&
        entry.category !== glossaryCategory
      ) {
        return false;
      }
      if (!query) return true;
      return (
        entry.source.toLowerCase().includes(query) ||
        entry.target.toLowerCase().includes(query)
      );
    });
  }, [glossaryCategory, glossaryEntries, glossarySearch]);
  const hasWeeklyContext = Boolean(
    aiSettings.sermonTopic.trim() ||
    aiSettings.sermonNotes.trim() ||
    aiSettings.weeklyGlossary.trim(),
  );

  function handleClearWeekly(): void {
    if (!hasWeeklyContext) return;
    if (!window.confirm(strings.confirmClearWeekly)) return;
    updateAiSettings({ sermonTopic: "", sermonNotes: "", weeklyGlossary: "" });
  }

  function handleExportGlossary(): void {
    downloadTextFile(
      "church-glossary.txt",
      formatGlossaryFile(aiSettings.glossary),
    );
  }

  async function handleImportGlossary(
    event: ReactChangeEvent<HTMLInputElement>,
  ): Promise<void> {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    setGlossaryImportNote(null);
    if (file.size > MAX_GLOSSARY_IMPORT_BYTES) {
      setGlossaryImportError(strings.glossaryImportTooLargeError);
      return;
    }
    let raw: string;
    try {
      raw = await file.text();
    } catch {
      setGlossaryImportError(strings.glossaryImportEmptyError);
      return;
    }
    const parsed = parseImportedGlossaryText(raw);
    if (!parsed.ok) {
      setGlossaryImportError(strings.glossaryImportEmptyError);
      return;
    }
    if (
      aiSettings.glossary.trim() &&
      !window.confirm(strings.confirmImportGlossary)
    ) {
      return;
    }
    updateAiSettings({ glossary: parsed.text });
    setGlossaryImportError(null);
    setGlossaryImportNote(
      parsed.truncated ? strings.glossaryImportTruncatedNote : null,
    );
  }

  const glossaryFields = (
    <>
      <section className="sheet-group">
        <div className="field-inline">
          <h3>{strings.thisServiceHeading}</h3>
          <button
            type="button"
            className="btn-chip glossary-mode-btn"
            disabled={!hasWeeklyContext}
            onClick={handleClearWeekly}
          >
            {strings.clearWeekly}
          </button>
        </div>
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
            <label htmlFor="sermon-notes">{strings.sermonNotesLabel}</label>
            {aiSettings.sermonNotes ? (
              <span className="hint-text">
                {aiSettings.sermonNotes.length}/{MAX_SERMON_NOTES_LENGTH}
              </span>
            ) : null}
          </div>
          <textarea
            id="sermon-notes"
            rows={3}
            maxLength={MAX_SERMON_NOTES_LENGTH}
            value={aiSettings.sermonNotes}
            placeholder={strings.sermonNotesPlaceholder}
            onChange={(event) =>
              updateAiSettings({ sermonNotes: event.target.value })
            }
          />
        </div>
        <div className="field-row">
          <label htmlFor="weekly-glossary">{strings.weeklyGlossaryLabel}</label>
          <textarea
            id="weekly-glossary"
            rows={3}
            maxLength={MAX_GLOSSARY_LENGTH}
            value={aiSettings.weeklyGlossary}
            placeholder={strings.weeklyGlossaryPlaceholder}
            onChange={(event) =>
              updateAiSettings({ weeklyGlossary: event.target.value })
            }
          />
        </div>
      </section>

      <section className="sheet-group">
        <div className="field-inline">
          <h3>{strings.churchGlossaryHeading}</h3>
          <div className="glossary-actions">
            <input
              ref={glossaryFileInputRef}
              type="file"
              accept=".txt,text/plain"
              className="sr-only"
              tabIndex={-1}
              aria-hidden="true"
              onChange={(event) => void handleImportGlossary(event)}
            />
            <button
              type="button"
              className="btn-chip glossary-mode-btn"
              onClick={() => glossaryFileInputRef.current?.click()}
            >
              {strings.glossaryImport}
            </button>
            <button
              type="button"
              className="btn-chip glossary-mode-btn"
              onClick={handleExportGlossary}
            >
              {strings.glossaryExport}
            </button>
            <button
              type="button"
              className="btn-chip glossary-mode-btn"
              onClick={() => {
                const next = !editingGlossary;
                setEditingGlossary(next);
                setGlossaryImportError(null);
                setGlossaryImportNote(null);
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
        </div>
        {glossaryImportError ? (
          <p className="error-text" role="alert">
            {glossaryImportError}
          </p>
        ) : glossaryImportNote ? (
          <p className="hint-text" role="status">
            {glossaryImportNote}
          </p>
        ) : null}
        <div className="field-row">
          {editingGlossary ? (
            <>
              <label htmlFor="sermon-glossary">{strings.glossaryLabel}</label>
              <textarea
                ref={glossaryInputRef}
                id="sermon-glossary"
                rows={6}
                maxLength={MAX_GLOSSARY_LENGTH}
                value={aiSettings.glossary}
                placeholder={strings.glossaryPlaceholder}
                onChange={(event) => {
                  setGlossaryImportError(null);
                  setGlossaryImportNote(null);
                  updateAiSettings({ glossary: event.target.value });
                }}
              />
            </>
          ) : (
            <>
              <div className="glossary-toolbar">
                <input
                  type="text"
                  inputMode="search"
                  enterKeyHint="search"
                  value={glossarySearch}
                  aria-label={strings.glossarySearchPlaceholder}
                  placeholder={strings.glossarySearchPlaceholder}
                  autoCapitalize="none"
                  autoCorrect="off"
                  spellCheck={false}
                  onChange={(event) => setGlossarySearch(event.target.value)}
                />
                <select
                  aria-label={strings.glossaryCategoryLabel}
                  value={glossaryCategory}
                  onChange={(event) =>
                    setGlossaryCategory(event.target.value as GlossaryFilter)
                  }
                >
                  <option value="all">{strings.glossaryCategoryAll}</option>
                  <option value="custom">
                    {strings.glossaryCategoryCustom}
                  </option>
                  <option value="theology">
                    {strings.glossaryCategoryTheology}
                  </option>
                  <option value="worship">
                    {strings.glossaryCategoryWorship}
                  </option>
                  <option value="people">
                    {strings.glossaryCategoryPeople}
                  </option>
                  <option value="books">{strings.glossaryCategoryBooks}</option>
                </select>
              </div>
              <div
                className="glossary-table-wrap"
                tabIndex={0}
                role="region"
                aria-label={strings.churchGlossaryHeading}
              >
                {filteredGlossaryEntries.length === 0 ? (
                  <p className="hint-text glossary-empty">
                    {strings.glossaryNoMatches}
                  </p>
                ) : (
                  <table className="glossary-table">
                    <thead>
                      <tr>
                        <th scope="col">{strings.glossaryColTerm}</th>
                        <th scope="col">{strings.glossaryColTranslation}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {filteredGlossaryEntries.map((entry) => (
                        <tr
                          key={entry.source.toLowerCase()}
                          className={
                            entry.isCustom ? undefined : "glossary-row-builtin"
                          }
                        >
                          <td>
                            <span>{entry.source}</span>
                            {entry.category === "weekly" ? (
                              <span className="glossary-badge">
                                {strings.glossaryBadgeWeekly}
                              </span>
                            ) : entry.category === "church" ? (
                              <span className="glossary-badge glossary-badge-church">
                                {strings.glossaryBadgeChurch}
                              </span>
                            ) : null}
                          </td>
                          <td>{entry.target || "—"}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </div>
            </>
          )}
        </div>
        <p className="hint-text">
          {strings.glossaryStarterHint(
            builtInTermCount,
            BIBLE_BOOKS_GLOSSARY.length,
          )}
        </p>
      </section>
    </>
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

  const showingStudio = live && !showSetup;
  const showingSetup = !showingStudio;
  const navLabels: Record<HostNavSection, string> = {
    rooms: strings.navRooms,
    audio: strings.hostAudioShort,
    ai: strings.hostAiShort,
    glossary: strings.hostGlossaryShort,
  };
  const activeSidebarTitle = navLabels[activeNav];

  const navRail = (
    <nav className="host-rail no-print" aria-label={strings.hostConsoleTitle}>
      <button
        type="button"
        className="host-rail-btn host-rail-toggle"
        aria-expanded={sidebarOpen}
        aria-controls="host-sidebar"
        aria-label={sidebarOpen ? strings.collapsePanel : strings.expandPanel}
        title={sidebarOpen ? strings.collapsePanel : strings.expandPanel}
        onClick={() => setSidebarOpen((prev) => !prev)}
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
          <rect x="3" y="5" width="18" height="14" rx="3" />
          <line
            x1={sidebarOpen ? 9 : 15}
            y1="5"
            x2={sidebarOpen ? 9 : 15}
            y2="19"
          />
        </svg>
        <span className="host-rail-label">
          {sidebarOpen ? strings.collapseShort : strings.expandShort}
        </span>
      </button>
      <div className="host-rail-divider" aria-hidden="true" />
      {HOST_NAV_SECTIONS.map((section) => {
        const active = activeNav === section;
        const label = navLabels[section];
        return (
          <button
            key={section}
            type="button"
            className={
              active ? "host-rail-btn host-rail-btn-active" : "host-rail-btn"
            }
            aria-pressed={active}
            aria-label={label}
            title={label}
            onClick={() => {
              if (
                showingStudio &&
                section !== "rooms" &&
                activeNav === section &&
                window.matchMedia("(max-width: 768px)").matches
              ) {
                setActiveNav("rooms");
                return;
              }
              setActiveNav(section);
              setSidebarOpen(true);
            }}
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
            <span className="host-rail-label">{label}</span>
          </button>
        );
      })}
    </nav>
  );

  const hostedRoomsList = (
    <div className="hosted-rooms-list" role="list">
      {hostedRooms.map((room) => {
        const presetLabel = isPresetRoomId(room.roomId)
          ? strings.presetRoomLabels[room.roomId]
          : null;
        const isPreset = presetLabel !== null;
        const isCurrent = authSession?.roomId === room.roomId;
        const isSelected = showingStudio
          ? isCurrent
          : normalizedRoomInput === room.roomId;
        const activeTime = formatLocalTime(room.lastActivityAt);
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
                <TrashIcon size={15} />
              </button>
            ) : null}
          </div>
        );
      })}
    </div>
  );

  function handleSidebarResizeStart(
    event: ReactPointerEvent<HTMLDivElement>,
  ): void {
    if (event.pointerType === "mouse" && event.button !== 0) return;
    const sidebar = sidebarRef.current;
    if (!sidebar) return;
    event.preventDefault();
    const startWidth = sidebar.getBoundingClientRect().width;
    const maxWidth = getMaxSidebarWidth(sidebar);
    sidebarDragRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startWidth,
      maxWidth,
      latestWidth: clampSidebarWidth(startWidth, maxWidth),
      moved: false,
    };
    event.currentTarget.setPointerCapture(event.pointerId);
    setResizingSidebar(true);
  }

  function handleSidebarResizeMove(
    event: ReactPointerEvent<HTMLDivElement>,
  ): void {
    const drag = sidebarDragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    const next = clampSidebarWidth(
      drag.startWidth + (event.clientX - drag.startX),
      drag.maxWidth,
    );
    if (!drag.moved && Math.abs(event.clientX - drag.startX) < 2) return;
    drag.moved = true;
    drag.latestWidth = next;
    setSidebarWidth(next);
  }

  function handleSidebarResizeEnd(
    event: ReactPointerEvent<HTMLDivElement>,
  ): void {
    const drag = sidebarDragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    sidebarDragRef.current = null;
    setResizingSidebar(false);
    if (drag.moved) {
      saveHostSidebarWidth(drag.latestWidth);
    }
  }

  function handleSidebarResizeReset(): void {
    sidebarDragRef.current = null;
    setResizingSidebar(false);
    setSidebarWidth(null);
    saveHostSidebarWidth(null);
  }

  function handleSidebarResizeKeyDown(
    event: ReactKeyboardEvent<HTMLDivElement>,
  ): void {
    const sidebar = sidebarRef.current;
    const maxWidth = getMaxSidebarWidth(sidebar);
    const current = clampSidebarWidth(
      sidebarWidth ??
        sidebar?.getBoundingClientRect().width ??
        getDefaultSidebarWidth(),
      maxWidth,
    );
    const step = event.shiftKey ? 32 : 16;
    let next: number | null = null;
    if (event.key === "ArrowLeft") next = current - step;
    else if (event.key === "ArrowRight") next = current + step;
    else if (event.key === "Home") next = HOST_SIDEBAR_MIN_WIDTH;
    else if (event.key === "End") next = maxWidth;
    if (next === null) return;
    event.preventDefault();
    const clamped = clampSidebarWidth(next, maxWidth);
    setSidebarWidth(clamped);
    saveHostSidebarWidth(clamped);
  }

  const defaultSidebarWidth = getDefaultSidebarWidth();
  const maxSidebarWidth = getWindowMaxSidebarWidth();

  const sidePanel = (
    <aside
      ref={sidebarRef}
      id="host-sidebar"
      className="host-sidebar no-print"
      aria-label={activeSidebarTitle}
    >
      <div className="host-sidebar-header">
        <h2>{activeSidebarTitle}</h2>
        {activeNav === "rooms" ? (
          <div className="host-sidebar-actions">
            <button
              type="button"
              className="icon-btn"
              aria-label={strings.refreshRooms}
              title={strings.refreshRooms}
              disabled={loadingRooms}
              onClick={() => void refreshRoomStatuses()}
            >
              <RefreshIcon />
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
        ) : showingStudio ? (
          <div className="host-sidebar-actions host-sidebar-mobile-close">
            <button
              type="button"
              className="icon-btn"
              aria-label={strings.close}
              title={strings.close}
              onClick={() => setActiveNav("rooms")}
            >
              <CloseIcon />
            </button>
          </div>
        ) : null}
      </div>

      <div className="host-sidebar-scroll">
        {activeNav === "rooms" ? (
          <>
            <details open className="sidebar-section">
              <summary className="sidebar-section-summary">
                <ChevronIcon />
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
                    aria-pressed={
                      showingSetup && normalizedRoomInput === presetId
                    }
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
                  <ChevronIcon />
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
                    <TrashIcon />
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
          </>
        ) : (
          <div className="host-sidebar-panel">
            {activeNav === "audio"
              ? audioFields
              : activeNav === "ai"
                ? aiFields
                : glossaryFields}
          </div>
        )}
      </div>
      <div
        className="sidebar-resizer no-print"
        role="separator"
        aria-orientation="vertical"
        aria-label={strings.resizeSidePanel}
        aria-controls="host-sidebar"
        aria-valuemin={HOST_SIDEBAR_MIN_WIDTH}
        aria-valuemax={maxSidebarWidth}
        aria-valuenow={Math.min(
          sidebarWidth ?? defaultSidebarWidth,
          maxSidebarWidth,
        )}
        title={strings.resizeSidePanel}
        tabIndex={0}
        onPointerDown={handleSidebarResizeStart}
        onPointerMove={handleSidebarResizeMove}
        onPointerUp={handleSidebarResizeEnd}
        onPointerCancel={handleSidebarResizeEnd}
        onLostPointerCapture={handleSidebarResizeEnd}
        onDoubleClick={handleSidebarResizeReset}
        onKeyDown={handleSidebarResizeKeyDown}
      />
    </aside>
  );

  const banners = (
    <>
      {authSession && connState === "reconnecting" ? (
        <div className="banner-warn no-print" role="status">
          {strings.offlineError}
        </div>
      ) : null}
      {cacheWarning ? (
        <div className="banner-warn banner-with-actions no-print" role="status">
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
        <div className="banner-warn banner-with-actions no-print" role="alert">
          <span>
            {strings.fallbackNotice(
              fallbackNotice.stage,
              fallbackNotice.message,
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
        <div className="banner-error no-print" role="alert">
          {strings.webGpuRequiredHint}
        </div>
      ) : null}
      {error ? (
        <div className="banner-error no-print" role="alert">
          {error}
        </div>
      ) : null}
    </>
  );

  const preloadBanner = preloadStatus ? (
    <div className="banner-warn preload-banner no-print">
      <div className="preload-banner-label" role="status">
        <span className="preload-banner-text">{preloadStatus.label}</span>
        {preloadStatus.percent !== null ? (
          <span className="preload-banner-percent">
            {preloadStatus.percent}%
          </span>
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
  ) : null;

  const layoutClass = [
    "host-lobby-layout",
    showingStudio ? "host-is-studio" : "",
    activeNav !== "rooms" ? "host-sidebar-settings" : "",
    !sidebarOpen ? "host-sidebar-closed" : "",
    sidebarWidth !== null ? "host-sidebar-resized" : "",
    resizingSidebar ? "host-resizing" : "",
  ]
    .filter(Boolean)
    .join(" ");

  const layoutStyle =
    sidebarWidth !== null
      ? ({ "--sidebar-width": `${sidebarWidth}px` } as CSSProperties)
      : undefined;

  return (
    <>
      <div className={layoutClass} style={layoutStyle}>
        {navRail}
        {sidePanel}

        {showingStudio ? (
          <main id="main-content" className="host-main host-studio">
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
                  <h1 className="broadcast-room-code">/{activeRoomId}</h1>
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
                  <LinkIcon />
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
                      <MicIcon size={15} />
                    )}
                    <span>
                      {micActive ? strings.stopMic : strings.startMic}
                    </span>
                  </button>
                  {micActive ? (
                    <div className="meter-track" aria-hidden="true">
                      <div
                        ref={meterFillRef}
                        className="meter-fill"
                        style={{ width: "0%" }}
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

            {preloadBanner}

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
                enterKeyHint="send"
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
        ) : (
          <main id="main-content" className="host-main host-main-scroll">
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
                        enterKeyHint="next"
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
                        onChange={(event) => {
                          setPasscode(event.target.value);
                          if (error === strings.passcodeRequiredError) {
                            setError(null);
                          }
                        }}
                        placeholder={
                          isSelectedUnlocked
                            ? strings.passcodeUnlockedPlaceholder
                            : strings.hostPasscodePlaceholder
                        }
                        aria-required={isSelectedHostedOther || undefined}
                        aria-invalid={
                          error === strings.passcodeRequiredError || undefined
                        }
                        autoComplete="current-password"
                        enterKeyHint="go"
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

              {preloadBanner}
            </div>
          </main>
        )}
      </div>

      {showQr ? (
        <ShareQrModal
          roomId={activeRoomId}
          listenerUrl={listenerUrl}
          strings={strings}
          onClose={() => setShowQr(false)}
        />
      ) : null}
    </>
  );
}
