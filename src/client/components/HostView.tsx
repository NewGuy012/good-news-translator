import {
  Fragment,
  type CSSProperties,
  type ChangeEvent as ReactChangeEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  BIBLE_BOOKS_GLOSSARY,
  LOCAL_VAD_OPTIONS,
  MAX_GLOSSARY_LENGTH,
  MAX_SERMON_NOTES_LENGTH,
  MAX_TOPIC_LENGTH,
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
  MAX_PASSCODE_LENGTH,
  MAX_SEGMENTS,
  PRESET_ROOMS,
  ROOM_TTL_MS,
  type RoomStatus,
  SUPPORTED_LANGUAGES,
  SUPERTONIC_VOICES,
  type SupertonicVoiceId,
  type TranscriptSegment,
  audioCodecToMime,
  encodeAudioFrame,
  formatDirectionLabel,
  hashHostToken,
  isHexHash,
  isPresetRoomId,
  normalizeRoomId,
  resolveDirection,
} from "../../shared/protocol.ts";
import { sttClient, translateClient, ttsClient } from "../lib/ai-client.ts";
import {
  type AudioInputDevice,
  VadAudioCapture,
  listAudioInputs,
  preloadVad,
  terminateVad,
} from "../lib/audio-capture.ts";
import {
  type AiMode,
  type HostAiSettings,
  HostSpeechPipeline,
  LOCAL_AI_PRESET_OPTIONS,
  type LocalAiPresetOption,
  type LocalEndpointProbe,
  type LocalFailureEvent,
  loadHostAiSettings,
  saveHostAiSettings,
  synthesizeLocalSpeech,
  testLocalEndpoint,
} from "../lib/host-ai.ts";
import { MODEL_CREDITS, type LocalTarget, type Strings } from "../lib/i18n.ts";
import {
  type ConnectionState,
  RoomClient,
  fetchRoomStatus,
} from "../lib/room-client.ts";
import { readStorage, writeStorage } from "../lib/storage.ts";
import { VOICE_SAMPLE_TEXT } from "../lib/tts.ts";
import {
  BROWSER_MODELS,
  type WorkerProgressMessage,
  detectWebGpuCapabilities,
  isHfModelCached,
} from "../workers/worker-utils.ts";
import { LinkIcon, ShareQrModal } from "./QrCode.tsx";
import {
  CloseIcon,
  type InterimCaption,
  MicIcon,
  TranscriptFeed,
  clampFontScale,
  copyTextToClipboard,
  downloadTextFile,
  formatLocalTime,
  useCopyFeedback,
} from "./TranscriptFeed.tsx";
import { HostComposer } from "./host/HostComposer.tsx";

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
const LOCAL_POLL_INTERVAL_MS = 2_000;
const LOCAL_START_COMMAND = "bun run local-ai";
const LOCAL_AUTO_TIERS = [
  {
    preset: "light",
    ram: "<20 GB",
    stt: "Cohere 2.0 Nano",
    llm: "Qwen3-4B",
  },
  {
    preset: "balanced",
    ram: "20–31 GB",
    stt: "Cohere 2.0",
    llm: "Gemma 4 26B UD-Q2_K_XL",
  },
  {
    preset: "best",
    ram: "32 GB+",
    stt: "Cohere 2.0",
    llm: "Gemma 4 26B UD-IQ4_XS",
  },
] as const;

function getOwn<T>(record: Record<string, T>, key: string): T | undefined {
  return Object.hasOwn(record, key) ? record[key] : undefined;
}

function pickLocalTarget(
  sttMatches: boolean,
  translateMatches: boolean,
): LocalTarget {
  if (sttMatches && translateMatches) return "both";
  return sttMatches ? "stt" : "translate";
}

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
  const raw = Number(readStorage(HOST_SIDEBAR_WIDTH_STORAGE_KEY));
  return Number.isFinite(raw) && raw > 0
    ? clampSidebarWidth(raw, getWindowMaxSidebarWidth())
    : null;
}

function saveHostSidebarWidth(width: number | null): void {
  writeStorage(
    HOST_SIDEBAR_WIDTH_STORAGE_KEY,
    width === null ? null : String(width),
  );
}

function loadHostFontScale(): number {
  const raw = Number(readStorage(HOST_FONT_SCALE_STORAGE_KEY));
  return Number.isFinite(raw) && raw > 0
    ? clampFontScale(raw)
    : DEFAULT_HOST_FONT_SCALE;
}

function readStoredTokens(): Record<string, string> {
  const raw = readStorage(HOST_TOKENS_STORAGE_KEY);
  if (!raw) return {};
  try {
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
  writeStorage(
    HOST_TOKENS_STORAGE_KEY,
    Object.keys(tokens).length === 0 ? null : JSON.stringify(tokens),
  );
}

function readStoredToken(roomId: string): string | null {
  return getOwn(readStoredTokens(), roomId) ?? null;
}

function saveStoredToken(roomId: string, tokenHash: string): void {
  const tokens = readStoredTokens();
  tokens[roomId] = tokenHash;
  writeStoredTokens(tokens);
}

function clearStoredToken(roomId: string): void {
  const tokens = readStoredTokens();
  if (!Object.hasOwn(tokens, roomId)) return;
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
  const [pendingMode, setPendingMode] = useState<AiMode | null>(null);
  const [handoffError, setHandoffError] = useState<string | null>(null);
  const [localFailure, setLocalFailure] = useState<LocalFailureEvent | null>(
    null,
  );
  const [localNotice, setLocalNotice] = useState<LocalFailureEvent | null>(
    null,
  );

  const [devices, setDevices] = useState<AudioInputDevice[]>([]);
  const [selectedDeviceId, setSelectedDeviceId] = useState("");
  const [micActive, setMicActive] = useState(false);

  const [aiSettings, setAiSettings] =
    useState<HostAiSettings>(loadHostAiSettings);
  const [webgpuAvailable, setWebgpuAvailable] = useState<boolean | null>(null);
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
  const [previewingTts, setPreviewingTts] = useState(false);
  const { copied: copiedLocalCmd, triggerCopy: triggerCopyLocalCmd } =
    useCopyFeedback();
  const [probingLocal, setProbingLocal] = useState(false);

  const [direction, setDirection] = useState<Direction>(DEFAULT_DIRECTION);
  const [fontScale, setFontScale] = useState<number>(loadHostFontScale);
  const [ttsWarning, setTtsWarning] = useState<string | null>(null);

  const [browserReady, setBrowserReady] = useState<{
    stt: boolean;
    translate: boolean;
    tts: boolean;
  }>({ stt: false, translate: false, tts: false });
  const [browserTtsStatus, setBrowserTtsStatus] = useState<{
    label: string;
    percent: number | null;
  } | null>(null);
  const [browserTtsError, setBrowserTtsError] = useState<string | null>(null);
  const [browserModelsCached, setBrowserModelsCached] = useState(false);
  const [preloadError, setPreloadError] = useState<string | null>(null);
  const [preloadStatus, setPreloadStatus] = useState<{
    label: string;
    percent: number | null;
  } | null>(null);
  const [cacheWarning, setCacheWarning] = useState(false);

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
  const previewAudioRef = useRef<HTMLAudioElement | null>(null);
  const previewUrlRef = useRef<string | null>(null);
  const previewAbortRef = useRef<AbortController | null>(null);
  const ttsQueueRef = useRef<
    Array<{
      id: string;
      mode: AiMode;
      text: string;
      lang: Lang;
      voice: SupertonicVoiceId;
      baseUrl: string;
      gen: number;
    }>
  >([]);
  const ttsDrainingRef = useRef(false);
  const ttsQueueGenRef = useRef(0);
  const ttsAbortRef = useRef<AbortController | null>(null);
  const boothAudioActiveRef = useRef(false);
  const listenerCountRef = useRef(listenerCount);
  listenerCountRef.current = listenerCount;
  const browserTtsGenRef = useRef(0);
  const browserTtsLoadingRef = useRef(false);
  const probeLocalSilentRef = useRef<() => void>(() => {});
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
  const hasTranslationInterimRef = useRef(false);
  const isTranslatingRef = useRef(false);
  const pendingListeningRef = useRef<{
    srcLang: Lang;
    tgtLang: Lang;
    sourceText: string;
  } | null>(null);
  const restoreListeningForIdRef = useRef<string | null>(null);
  const micGenRef = useRef(0);
  const sessionGenRef = useRef(0);
  const roomRefreshGenRef = useRef(0);
  const deletingRoomIdsRef = useRef<Set<string>>(new Set());
  const roomInputRef = useRef<HTMLInputElement | null>(null);
  const passcodeInputRef = useRef<HTMLInputElement | null>(null);
  const glossaryInputRef = useRef<HTMLTextAreaElement | null>(null);
  const glossaryFileInputRef = useRef<HTMLInputElement | null>(null);
  const sidebarRef = useRef<HTMLElement | null>(null);
  const hostShellRef = useRef<HTMLDivElement | null>(null);
  const mountedRef = useRef(true);
  const prevLocalUrlsRef = useRef<{
    stt: string;
    translate: string;
    tts: string;
  } | null>(null);
  const ttsFailureStreakRef = useRef(0);
  const sidebarDragRef = useRef<{
    pointerId: number;
    startX: number;
    startWidth: number;
    maxWidth: number;
    latestWidth: number;
    moved: boolean;
  } | null>(null);
  const preloadingRef = useRef(false);
  const preloadGenRef = useRef(0);
  const browserReadyRef = useRef(browserReady);
  const pendingModeRef = useRef<AiMode | null>(null);
  const localProbeRef = useRef(localProbe);
  const localFailureRef = useRef<LocalFailureEvent | null>(null);
  const micPipelineReadyRef = useRef(false);
  const translateReadyRef = useRef(false);
  const commitModeRef = useRef<
    (nextMode: AiMode, releaseBrowser: "idle" | "now" | "none") => void
  >(() => {});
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
  browserReadyRef.current = browserReady;
  pendingModeRef.current = pendingMode;
  localProbeRef.current = localProbe;
  localFailureRef.current = localFailure;

  const showingStudio = live && !showSetup;
  const showingSetup = !showingStudio;
  const localSttReady =
    Boolean(localProbe.stt?.ok) && localFailure?.stage !== "stt";
  const localTranslateReady =
    Boolean(localProbe.translate?.ok) && localFailure?.stage !== "translate";
  const localAllReady = localSttReady && localTranslateReady;
  const boothAudioActive =
    aiSettings.localTtsEnabled &&
    (aiSettings.mode === "local"
      ? Boolean(localProbe.tts?.ok)
      : browserReady.tts);
  const roomBoothAudio = live && boothAudioActive;
  const browserAllReady = browserReady.stt && browserReady.translate;
  const sttReady =
    aiSettings.mode === "local" ? localSttReady : browserReady.stt;
  const translateReady =
    aiSettings.mode === "local" ? localTranslateReady : browserReady.translate;
  const micPipelineReady = sttReady && translateReady;
  const micPaused = micActive && !micPipelineReady;
  const displayedAiMode = pendingMode ?? aiSettings.mode;

  micPipelineReadyRef.current = micPipelineReady;
  translateReadyRef.current = translateReady;
  boothAudioActiveRef.current = roomBoothAudio;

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

  const clearTtsQueue = useCallback((): void => {
    ttsQueueGenRef.current += 1;
    ttsQueueRef.current = [];
    ttsAbortRef.current?.abort();
    ttsAbortRef.current = null;
  }, []);

  const sendEmptyInterim = useCallback((): void => {
    const { srcLang, tgtLang } = resolveDirection(directionRef.current);
    roomClientRef.current?.send({
      type: "interim",
      srcLang,
      tgtLang,
      sourceText: "",
      translatedText: "",
    });
  }, []);

  const resetInterimRefs = useCallback((): void => {
    hasListeningInterimRef.current = false;
    hasTranslationInterimRef.current = false;
    isTranslatingRef.current = false;
    pendingListeningRef.current = null;
    restoreListeningForIdRef.current = null;
  }, []);

  const clearListeningInterim = useCallback(
    (clearLocal = false): void => {
      if (!hasListeningInterimRef.current) return;
      hasListeningInterimRef.current = false;
      if (clearLocal) {
        setInterim((prev) => (prev?.stage === "listening" ? null : prev));
      }
      sendEmptyInterim();
    },
    [sendEmptyInterim],
  );

  const clearTranslationInterim = useCallback((): void => {
    if (!hasTranslationInterimRef.current) return;
    hasTranslationInterimRef.current = false;
    sendEmptyInterim();
  }, [sendEmptyInterim]);

  const stopMic = useCallback(
    (flush = false): void => {
      micGenRef.current += 1;
      pendingListeningRef.current = null;
      restoreListeningForIdRef.current = null;
      const capture = vadRef.current;
      vadRef.current = null;
      if (flush) {
        const sessionGen = sessionGenRef.current;
        const scheduleFlush = () => {
          if (sessionGen !== sessionGenRef.current) return;
          pipelineRef.current?.enqueueFlush(() => {
            if (sessionGen !== sessionGenRef.current) return;
            if (!isTranslatingRef.current) clearListeningInterim(true);
          });
        };
        if (capture) capture.stop({ flush: true, onFlushed: scheduleFlush });
        else scheduleFlush();
      } else {
        capture?.stop({ flush: false });
        resetInterimRefs();
      }
      setMicActive(false);
      if (meterFillRef.current) {
        meterFillRef.current.style.width = "0%";
      }
    },
    [clearListeningInterim, resetInterimRefs],
  );

  const resetSessionWork = useCallback(
    (stopMicrophone = true): void => {
      sessionGenRef.current += 1;
      clearTtsQueue();
      resetInterimRefs();
      if (stopMicrophone) stopMic();
      pipelineRef.current?.clearPendingWork();
      pipelineRef.current?.resetContext();
    },
    [clearTtsQueue, resetInterimRefs, stopMic],
  );

  if (!pipelineRef.current) {
    pipelineRef.current = new HostSpeechPipeline({
      getSettings: () => aiSettingsRef.current,
      onClauseBuffered: ({ srcLang, tgtLang, sourceText }) => {
        if (isTranslatingRef.current) {
          pendingListeningRef.current = { srcLang, tgtLang, sourceText };
          return;
        }
        pendingListeningRef.current = null;
        emitListeningInterim(srcLang, tgtLang, sourceText);
      },
      onTranslating: ({ srcLang, tgtLang, sourceText }) => {
        hasListeningInterimRef.current = false;
        isTranslatingRef.current = true;
        pendingListeningRef.current = null;
        restoreListeningForIdRef.current = null;
        setInterim({
          srcLang,
          tgtLang,
          sourceText,
          translatedText: "",
          stage: "translating",
        });
      },
      onTranslationDelta: ({
        srcLang,
        tgtLang,
        sourceText,
        translatedText,
      }) => {
        if (!isTranslatingRef.current) return;
        hasListeningInterimRef.current = false;
        hasTranslationInterimRef.current = true;
        setInterim({
          srcLang,
          tgtLang,
          sourceText,
          translatedText,
          stage: "translating",
        });
        roomClientRef.current?.send({
          type: "interim",
          srcLang,
          tgtLang,
          sourceText,
          translatedText,
        });
      },
      onTranslatingCancel: () => {
        clearTranslationInterim();
        resetInterimRefs();
        setInterim(null);
      },
      onPublish: (result) => {
        setLocalNotice(null);
        isTranslatingRef.current = false;
        hasTranslationInterimRef.current = false;
        const shouldSynth =
          boothAudioActiveRef.current && listenerCountRef.current > 0;
        const sent =
          roomClientRef.current?.send({
            type: "publish",
            id: result.id,
            srcLang: result.srcLang,
            tgtLang: result.tgtLang,
            sourceText: result.sourceText,
            translatedText: result.translatedText,
            ts: Date.now(),
            ...(shouldSynth ? { hasAudio: true } : {}),
          }) ?? false;
        if (!sent) {
          pendingListeningRef.current = null;
          restoreListeningForIdRef.current = null;
          setInterim(null);
          setError(stringsRef.current.offlineError);
          return;
        }
        const spokenText = (result.translatedText || result.sourceText).trim();
        if (shouldSynth && spokenText) {
          const queue = ttsQueueRef.current;
          queue.push({
            id: result.id,
            mode: aiSettingsRef.current.mode,
            text: spokenText,
            lang: result.translatedText ? result.tgtLang : result.srcLang,
            voice: aiSettingsRef.current.localTtsVoice,
            baseUrl: aiSettingsRef.current.localTtsUrl,
            gen: ttsQueueGenRef.current,
          });
          if (queue.length > 4) {
            queue.splice(0, queue.length - 4);
            setTtsWarning("Booth Voice fell behind and skipped an older line.");
          }
          if (!ttsDrainingRef.current) {
            ttsDrainingRef.current = true;
            void (async () => {
              try {
                while (ttsQueueRef.current.length > 0) {
                  const job = ttsQueueRef.current.shift();
                  if (
                    !job ||
                    job.gen !== ttsQueueGenRef.current ||
                    !boothAudioActiveRef.current ||
                    listenerCountRef.current <= 0
                  ) {
                    continue;
                  }
                  const controller = new AbortController();
                  ttsAbortRef.current = controller;
                  try {
                    const clip =
                      job.mode === "browser"
                        ? await ttsClient.synthesize(
                            job.text,
                            job.lang,
                            job.voice,
                          )
                        : await synthesizeLocalSpeech({
                            text: job.text,
                            lang: job.lang,
                            voice: job.voice,
                            baseUrl: job.baseUrl,
                            signal: controller.signal,
                          });
                    if (
                      job.gen !== ttsQueueGenRef.current ||
                      !boothAudioActiveRef.current
                    ) {
                      continue;
                    }
                    const frame = encodeAudioFrame({
                      segmentId: job.id,
                      lang: job.lang,
                      codec: clip.codec,
                      bytes: clip.bytes,
                    });
                    const delivered =
                      roomClientRef.current?.sendBinary(frame) ?? false;
                    if (!delivered) {
                      setTtsWarning("Booth Voice clip could not be sent.");
                    } else if (ttsFailureStreakRef.current > 0) {
                      ttsFailureStreakRef.current = 0;
                      setTtsWarning(null);
                    }
                  } catch (err) {
                    if (controller.signal.aborted) continue;
                    // Drop failed clip without falling back to phone device voices or pausing captions.
                    ttsFailureStreakRef.current += 1;
                    const reason =
                      err instanceof Error ? err.message : String(err);
                    setTtsWarning(`Booth Voice clip skipped: ${reason}`);
                    if (job.mode === "local") {
                      probeLocalSilentRef.current();
                    }
                  } finally {
                    if (ttsAbortRef.current === controller) {
                      ttsAbortRef.current = null;
                    }
                  }
                }
              } finally {
                ttsDrainingRef.current = false;
              }
            })();
          }
        }
        const pending = pendingListeningRef.current;
        if (pending) {
          restoreListeningForIdRef.current = result.id;
          hasListeningInterimRef.current = true;
          roomClientRef.current?.send({
            type: "interim",
            srcLang: pending.srcLang,
            tgtLang: pending.tgtLang,
            sourceText: pending.sourceText,
            translatedText: "",
          });
        } else {
          restoreListeningForIdRef.current = null;
        }
      },
      onLocalFailure: (event) => {
        if (event.kind === "timeout" || event.kind === "empty") {
          setLocalNotice(event);
          return;
        }
        pipelineRef.current?.clearPendingWork();
        if (
          hasListeningInterimRef.current ||
          hasTranslationInterimRef.current
        ) {
          sendEmptyInterim();
        }
        resetInterimRefs();
        setInterim(null);

        // If switching to Browser already started, commit immediately so we pause cleanly until Browser loads.
        if (pendingModeRef.current === "browser") {
          commitModeRef.current("browser", "none");
          return;
        }

        micPipelineReadyRef.current = false;
        if (event.stage === "translate") {
          translateReadyRef.current = false;
        }
        if (event.kind === "loading" || event.kind === "unreachable") {
          const failedProbe: LocalEndpointProbe = {
            ok: false,
            status: event.kind,
            ...(event.loadingPhase ? { loadingPhase: event.loadingPhase } : {}),
            message: event.detail,
          };
          const nextProbe = {
            ...localProbeRef.current,
            [event.stage]: failedProbe,
          };
          localProbeRef.current = nextProbe;
          setLocalProbe(nextProbe);
          localFailureRef.current = null;
          setLocalFailure(null);
          return;
        }
        localFailureRef.current = event;
        setLocalFailure(event);
      },
      onError: (message) => {
        clearTranslationInterim();
        resetInterimRefs();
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
    ? getOwn(roomStatuses, normalizedRoomInput)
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
        Array.from(candidates, async (roomId) => {
          const sentToken = getOwn(stored, roomId);
          return {
            roomId,
            sentToken,
            status: await fetchRoomStatus(roomId, { tokenHash: sentToken }),
          };
        }),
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
          getOwn(latestStored, roomId) === sentToken &&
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
    normalizedRoomInput && getOwn(roomStatuses, normalizedRoomInput),
  );
  useEffect(() => {
    if (!normalizedRoomInput || hasSelectedStatus) return;
    let cancelled = false;
    const target = normalizedRoomInput;
    const timer = window.setTimeout(() => {
      const tokenHash = readStoredToken(target) ?? undefined;
      void fetchRoomStatus(target, { tokenHash }).then((status) => {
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
    writeStorage(HOST_FONT_SCALE_STORAGE_KEY, String(clamped));
  }

  useEffect(() => {
    saveHostAiSettings(aiSettings);
  }, [aiSettings]);

  const probeLocalEndpoints = useCallback(
    async (options?: {
      silent?: boolean;
      forceTts?: boolean;
    }): Promise<void> => {
      const gen = ++localProbeGenRef.current;
      const { localSttUrl, localTranslateUrl, localTtsUrl, localTtsEnabled } =
        aiSettingsRef.current;
      if (!options?.silent) setProbingLocal(true);
      try {
        const [stt, translate, tts] = await Promise.all([
          testLocalEndpoint(localSttUrl),
          testLocalEndpoint(localTranslateUrl),
          options?.forceTts || localTtsEnabled
            ? testLocalEndpoint(localTtsUrl)
            : Promise.resolve(undefined),
        ]);
        if (gen !== localProbeGenRef.current) return;
        const next = {
          stt,
          translate,
          ...(tts && aiSettingsRef.current.localTtsEnabled ? { tts } : {}),
        };
        localProbeRef.current = next;
        setLocalProbe(next);
        if (
          !options?.silent &&
          localFailureRef.current &&
          next[localFailureRef.current.stage]?.ok
        ) {
          localFailureRef.current = null;
          setLocalFailure(null);
        }
      } finally {
        if (!options?.silent && gen === localProbeGenRef.current) {
          setProbingLocal(false);
        }
      }
    },
    [],
  );
  probeLocalSilentRef.current = () => {
    void probeLocalEndpoints({ silent: true });
  };

  const localActiveOrPending =
    aiSettings.mode === "local" || pendingMode === "local";
  const wasLocalActiveRef = useRef(false);
  useEffect(() => {
    if (!localActiveOrPending) {
      wasLocalActiveRef.current = false;
      prevLocalUrlsRef.current = null;
      // Clear stale probes on exit so a later Browser -> Local switch always verifies live endpoints.
      localProbeRef.current = {};
      setLocalProbe((prev) =>
        prev.stt || prev.translate || prev.tts ? {} : prev,
      );
      return;
    }
    const nextUrls = {
      stt: aiSettings.localSttUrl,
      translate: aiSettings.localTranslateUrl,
      tts: aiSettings.localTtsUrl,
    };
    const prevUrls = prevLocalUrlsRef.current;
    prevLocalUrlsRef.current = nextUrls;
    if (!wasLocalActiveRef.current || !prevUrls) {
      wasLocalActiveRef.current = true;
      void probeLocalEndpoints();
      return;
    }
    // Invalidate only the edited endpoint so editing localTtsUrl never stalls live STT/LLM captions.
    const nextProbe = { ...localProbeRef.current };
    if (prevUrls.stt !== nextUrls.stt) delete nextProbe.stt;
    if (prevUrls.translate !== nextUrls.translate) delete nextProbe.translate;
    if (prevUrls.tts !== nextUrls.tts) delete nextProbe.tts;
    localProbeRef.current = nextProbe;
    setLocalProbe(nextProbe);
    const timer = window.setTimeout(() => {
      void probeLocalEndpoints();
    }, 300);
    return () => clearTimeout(timer);
  }, [
    localActiveOrPending,
    aiSettings.localSttUrl,
    aiSettings.localTranslateUrl,
    aiSettings.localTtsUrl,
    probeLocalEndpoints,
  ]);

  const needsLocalPoll =
    localActiveOrPending &&
    (!localProbe.stt ||
      !localProbe.translate ||
      localProbe.stt.status === "loading" ||
      localProbe.stt.status === "unreachable" ||
      localProbe.translate.status === "loading" ||
      localProbe.translate.status === "unreachable" ||
      (aiSettings.localTtsEnabled &&
        (!localProbe.tts ||
          localProbe.tts.status === "loading" ||
          localProbe.tts.status === "unreachable")));

  useEffect(() => {
    if (!needsLocalPoll) return;
    let cancelled = false;
    let inFlight = false;
    let timer: number | null = null;

    const clearTimer = () => {
      if (timer !== null) {
        window.clearTimeout(timer);
        timer = null;
      }
    };

    const runProbe = () => {
      if (cancelled || document.hidden || inFlight) return;
      inFlight = true;
      void probeLocalEndpoints({ silent: true }).finally(() => {
        inFlight = false;
        if (!cancelled && !document.hidden) schedule();
      });
    };

    const schedule = () => {
      clearTimer();
      if (cancelled || document.hidden || inFlight) return;
      timer = window.setTimeout(() => {
        timer = null;
        runProbe();
      }, LOCAL_POLL_INTERVAL_MS);
    };

    const onVisibility = () => {
      clearTimer();
      if (!document.hidden) runProbe();
    };

    schedule();
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      cancelled = true;
      clearTimer();
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [needsLocalPoll, probeLocalEndpoints]);

  useEffect(() => {
    localFailureRef.current = null;
    setLocalFailure((prev) => (prev ? null : prev));
    setLocalNotice((prev) => (prev ? null : prev));
    setLocalTestStatus((prev) => (prev ? null : prev));
  }, [
    aiSettings.mode,
    aiSettings.localSttUrl,
    aiSettings.localSttModel,
    aiSettings.localTranslateUrl,
    aiSettings.localTranslateModel,
    aiSettings.localTtsUrl,
  ]);

  useEffect(() => {
    if (!roomBoothAudio) {
      clearTtsQueue();
    }
    if (connState === "connected") {
      roomClientRef.current?.send({
        type: "booth_audio",
        enabled: roomBoothAudio,
        ...(roomBoothAudio ? { voice: aiSettings.localTtsVoice } : {}),
      });
    }
  }, [
    authSession,
    connState,
    roomBoothAudio,
    aiSettings.localTtsVoice,
    clearTtsQueue,
  ]);

  const stopTtsPreview = useCallback((): void => {
    previewAbortRef.current?.abort();
    previewAbortRef.current = null;
    if (previewAudioRef.current) {
      previewAudioRef.current.pause();
      previewAudioRef.current.onended = null;
      previewAudioRef.current.onerror = null;
      previewAudioRef.current.removeAttribute("src");
      previewAudioRef.current.load();
    }
    if (previewUrlRef.current) {
      URL.revokeObjectURL(previewUrlRef.current);
      previewUrlRef.current = null;
    }
    setPreviewingTts(false);
  }, []);

  useEffect(() => stopTtsPreview, [stopTtsPreview]);

  useEffect(() => {
    if (browserAllReady) {
      setBrowserModelsCached(true);
      return;
    }
    let cancelled = false;
    void Promise.all([
      isHfModelCached(BROWSER_MODELS.sttModel),
      isHfModelCached(BROWSER_MODELS.translatorModel),
    ]).then(([sttCached, translateCached]) => {
      if (!cancelled) setBrowserModelsCached(sttCached && translateCached);
    });
    return () => {
      cancelled = true;
    };
  }, [browserAllReady]);

  useEffect(() => {
    let cancelled = false;
    void detectWebGpuCapabilities()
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
          if (cancelled) return;
          setDevices(list);
          setSelectedDeviceId((prev) =>
            prev && !list.some((d) => d.deviceId === prev) ? "" : prev,
          );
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
    resetSessionWork(false);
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
        resetSessionWork();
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
            resetInterimRefs();
            setInterim(null);
            setLive(msg.live);
            setListenerCount(msg.listenerCount);
            setSegments(msg.segments);
            if (!msg.live) {
              resetSessionWork();
            } else {
              pipelineRef.current?.seedContext(msg.segments);
            }
            break;
          case "status":
            setLive(msg.live);
            if (!msg.live) {
              resetSessionWork();
              setInterim(null);
            }
            break;
          case "segment":
            setLive(true);
            setSegments((prev) =>
              prev.some((seg) => seg.id === msg.segment.id)
                ? prev
                : [...prev, msg.segment].slice(-MAX_SEGMENTS),
            );
            if (
              restoreListeningForIdRef.current === msg.segment.id &&
              pendingListeningRef.current
            ) {
              const pending = pendingListeningRef.current;
              restoreListeningForIdRef.current = null;
              hasListeningInterimRef.current = true;
              setInterim({
                srcLang: pending.srcLang,
                tgtLang: pending.tgtLang,
                sourceText: pending.sourceText,
                translatedText: "",
                stage: "listening",
              });
            } else if (!isTranslatingRef.current) {
              hasListeningInterimRef.current = false;
              setInterim(null);
            }
            break;
          case "presence":
            setListenerCount(msg.listenerCount);
            break;
          case "cleared":
            resetSessionWork(false);
            setSegments([]);
            setInterim(null);
            break;
          case "error":
            setError(msg.message);
            break;
        }
      },
    });
    roomClientRef.current = client;
    return () => {
      resetSessionWork();
      client.close();
      roomClientRef.current = null;
    };
  }, [authSession, resetInterimRefs, resetSessionWork]);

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
      if (
        aiSettingsRef.current.mode !== "browser" &&
        pendingModeRef.current !== "browser"
      ) {
        return;
      }
      const label =
        event.label ?? (event.task === "stt" ? "STT" : "Translator");
      reportModelPhase(label, event.progress, event.status);
    };
    const handleWorkerCrash = (stage: "stt" | "translate") => {
      if (!browserReadyRef.current[stage]) return;
      const next = { ...browserReadyRef.current, [stage]: false };
      browserReadyRef.current = next;
      setBrowserReady(next);
      preloadingRef.current = false;
      if (aiSettingsRef.current.mode === "browser") {
        micPipelineReadyRef.current = false;
        if (stage === "translate") {
          translateReadyRef.current = false;
        }
        pipelineRef.current?.clearPendingWork();
        clearListeningInterim();
        setInterim(null);
        // Set error so shouldPreloadBrowser pauses instead of crash-respawning in a tight loop.
        setPreloadError(
          `${stage === "stt" ? "STT" : "Translation"} worker crashed. Click Retry to reload.`,
        );
      }
    };
    const handleTtsProgress = (event: WorkerProgressMessage) => {
      if (
        aiSettingsRef.current.mode !== "browser" ||
        !aiSettingsRef.current.localTtsEnabled
      ) {
        return;
      }
      const s = stringsRef.current;
      const label = event.label ?? "Supertonic 3";
      if (event.status === "ready") {
        setBrowserTtsStatus(null);
        return;
      }
      if (event.status === "initializing") {
        setBrowserTtsStatus({
          label: s.initializingModel(label),
          percent: null,
        });
        return;
      }
      const percent = Math.min(100, Math.max(0, Math.round(event.progress)));
      setBrowserTtsStatus({
        label:
          event.status === "loading"
            ? s.loadingCachedModel(label)
            : s.downloadingModel(label),
        percent,
      });
    };
    const handleTtsCrash = () => {
      browserTtsGenRef.current += 1;
      browserTtsLoadingRef.current = false;
      setBrowserTtsStatus(null);
      setBrowserTtsError("Booth Voice worker crashed. Click Retry to reload.");
      if (!browserReadyRef.current.tts) return;
      const next = { ...browserReadyRef.current, tts: false };
      browserReadyRef.current = next;
      setBrowserReady(next);
      clearTtsQueue();
    };
    const u1 = sttClient.onProgress(onProgress);
    const u2 = translateClient.onProgress(onProgress);
    const u3 = sttClient.onCrash(() => handleWorkerCrash("stt"));
    const u4 = translateClient.onCrash(() => handleWorkerCrash("translate"));
    const u5 = ttsClient.onProgress(handleTtsProgress);
    const u6 = ttsClient.onCrash(handleTtsCrash);
    return () => {
      u1();
      u2();
      u3();
      u4();
      u5();
      u6();
      if (preloadTimerRef.current !== null) {
        window.clearTimeout(preloadTimerRef.current);
        preloadTimerRef.current = null;
      }
      pendingPreloadStatusRef.current = null;
    };
  }, [clearListeningInterim, clearTtsQueue, reportModelPhase]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      preloadGenRef.current += 1;
      browserTtsGenRef.current += 1;
      preloadingRef.current = false;
      browserTtsLoadingRef.current = false;
      sttClient.terminateNow("Host view unmounted.");
      translateClient.terminateNow("Host view unmounted.");
      ttsClient.terminateNow("Host view unmounted.");
      terminateVad();
    };
  }, []);

  const releaseBrowserTts = useCallback((kind: "idle" | "now") => {
    browserTtsGenRef.current += 1;
    browserTtsLoadingRef.current = false;
    setBrowserTtsStatus(null);
    setBrowserTtsError(null);
    if (browserReadyRef.current.tts) {
      const next = { ...browserReadyRef.current, tts: false };
      browserReadyRef.current = next;
      setBrowserReady(next);
    }
    if (kind === "idle") {
      ttsClient.terminateWhenIdle();
    } else {
      ttsClient.terminateNow("Booth Voice disabled.");
    }
  }, []);

  const releaseBrowserWorkers = useCallback(
    (kind: "idle" | "now") => {
      preloadGenRef.current += 1;
      preloadingRef.current = false;
      const cleared = { stt: false, translate: false, tts: false };
      browserReadyRef.current = cleared;
      setBrowserReady(cleared);
      setPreloadError(null);
      updatePreloadStatus(null, true);
      releaseBrowserTts(kind);
      if (kind === "idle") {
        sttClient.terminateWhenIdle();
        translateClient.terminateWhenIdle();
      } else {
        sttClient.terminateNow("Cancelled model preload.");
        translateClient.terminateNow("Cancelled model preload.");
      }
    },
    [releaseBrowserTts, updatePreloadStatus],
  );

  const commitMode = useCallback(
    (nextMode: AiMode, releaseBrowser: "idle" | "now" | "none") => {
      const nextSettings: HostAiSettings = {
        ...aiSettingsRef.current,
        mode: nextMode,
      };
      // Sync refs before worker termination so no new utterance queues onto a terminating Browser worker.
      aiSettingsRef.current = nextSettings;
      vadRef.current?.updateChunkerOptions(
        nextMode === "local" ? LOCAL_VAD_OPTIONS : undefined,
      );
      pendingModeRef.current = null;
      localFailureRef.current = null;
      if (nextMode === "browser") {
        micPipelineReadyRef.current =
          browserReadyRef.current.stt && browserReadyRef.current.translate;
        translateReadyRef.current = browserReadyRef.current.translate;
      } else {
        const probe = localProbeRef.current;
        micPipelineReadyRef.current = Boolean(
          probe.stt?.ok && probe.translate?.ok,
        );
        translateReadyRef.current = Boolean(probe.translate?.ok);
      }

      setPendingMode(null);
      setHandoffError(null);
      setLocalFailure(null);
      setLocalNotice(null);
      setPreloadError(null);
      setTtsWarning(null);
      ttsFailureStreakRef.current = 0;
      clearTtsQueue();
      setAiSettings(nextSettings);

      if (nextMode === "local" && releaseBrowser !== "none") {
        releaseBrowserWorkers(releaseBrowser);
      }
    },
    [clearTtsQueue, releaseBrowserWorkers],
  );
  commitModeRef.current = commitMode;

  const cancelPendingMode = useCallback(() => {
    const wasPending = pendingModeRef.current;
    pendingModeRef.current = null;
    setPendingMode(null);
    setHandoffError(null);
    if (wasPending === "browser" && aiSettingsRef.current.mode !== "browser") {
      releaseBrowserWorkers("now");
    }
  }, [releaseBrowserWorkers]);

  const requestModeSwitch = useCallback(
    (targetMode: AiMode) => {
      if (targetMode === aiSettingsRef.current.mode) {
        cancelPendingMode();
        return;
      }
      if (targetMode === "browser" && webgpuAvailable === false) {
        commitMode("browser", "none");
        return;
      }
      const probe = localProbeRef.current;
      const localNowReady =
        Boolean(probe.stt?.ok) &&
        Boolean(probe.translate?.ok) &&
        localFailureRef.current === null;
      const browserNowReady =
        browserReadyRef.current.stt && browserReadyRef.current.translate;
      const activeUsable =
        aiSettingsRef.current.mode === "local"
          ? localNowReady
          : browserNowReady;
      const targetReady =
        targetMode === "local" ? localNowReady : browserNowReady;

      if (targetReady) {
        commitMode(targetMode, targetMode === "local" ? "idle" : "none");
        return;
      }
      if (showingStudio && activeUsable) {
        pendingModeRef.current = targetMode;
        setPendingMode(targetMode);
        setHandoffError(null);
        setPreloadError(null);
        return;
      }
      commitMode(targetMode, targetMode === "local" ? "now" : "none");
    },
    [cancelPendingMode, commitMode, showingStudio, webgpuAvailable],
  );

  const loadBrowserTts = useCallback(
    async (options?: { force?: boolean }): Promise<void> => {
      const settings = aiSettingsRef.current;
      if (
        settings.mode !== "browser" ||
        (!options?.force && !settings.localTtsEnabled) ||
        browserReadyRef.current.tts ||
        browserTtsLoadingRef.current
      ) {
        return;
      }
      const gen = ++browserTtsGenRef.current;
      browserTtsLoadingRef.current = true;
      setBrowserTtsError(null);
      setBrowserTtsStatus({
        label: stringsRef.current.loadingCachedModel("Supertonic 3"),
        percent: null,
      });
      try {
        await ttsClient.load();
        if (gen !== browserTtsGenRef.current) return;
        const next = { ...browserReadyRef.current, tts: true };
        browserReadyRef.current = next;
        setBrowserReady(next);
      } catch (err) {
        if (gen !== browserTtsGenRef.current) return;
        setBrowserTtsError(err instanceof Error ? err.message : String(err));
      } finally {
        if (gen === browserTtsGenRef.current) {
          browserTtsLoadingRef.current = false;
          setBrowserTtsStatus(null);
        }
      }
    },
    [],
  );

  const preloadModels = useCallback(async (): Promise<void> => {
    const settings = aiSettingsRef.current;
    const wantBrowser =
      settings.mode === "browser" || pendingModeRef.current === "browser";
    if (
      !wantBrowser ||
      webgpuAvailable !== true ||
      preloadingRef.current ||
      (browserReadyRef.current.stt && browserReadyRef.current.translate)
    ) {
      return;
    }
    const gen = ++preloadGenRef.current;
    ensurePersistentStorage();
    preloadingRef.current = true;
    setPreloadError(null);
    updatePreloadStatus(
      { label: stringsRef.current.preparingModels, percent: null },
      true,
    );
    try {
      await preloadVad((percent, status) => {
        if (gen === preloadGenRef.current) {
          reportModelPhase("Silero VAD", percent, status);
        }
      });
      if (gen !== preloadGenRef.current) return;
      if (!browserReadyRef.current.stt) {
        await sttClient.load();
        if (gen !== preloadGenRef.current) return;
        const nextReady = { ...browserReadyRef.current, stt: true };
        browserReadyRef.current = nextReady;
        setBrowserReady(nextReady);
      }
      if (!browserReadyRef.current.translate) {
        await translateClient.load();
        if (gen !== preloadGenRef.current) return;
        const nextReady = { ...browserReadyRef.current, translate: true };
        browserReadyRef.current = nextReady;
        setBrowserReady(nextReady);
      }
      setBrowserModelsCached(true);
      // Lazy-load Supertonic 3 after STT + LLM finish so captions never wait on TTS download/init.
      if (
        aiSettingsRef.current.mode === "browser" &&
        aiSettingsRef.current.localTtsEnabled
      ) {
        void loadBrowserTts();
      }
    } catch (err) {
      if (gen !== preloadGenRef.current) return;
      const reason = err instanceof Error ? err.message : String(err);
      if (
        pendingModeRef.current === "browser" &&
        aiSettingsRef.current.mode === "local"
      ) {
        pendingModeRef.current = null;
        setPendingMode(null);
        releaseBrowserWorkers("now");
        setHandoffError(reason);
      } else {
        setPreloadError(reason);
      }
    } finally {
      if (gen === preloadGenRef.current) {
        preloadingRef.current = false;
        updatePreloadStatus(null);
      }
    }
  }, [
    ensurePersistentStorage,
    loadBrowserTts,
    releaseBrowserWorkers,
    reportModelPhase,
    updatePreloadStatus,
    webgpuAvailable,
  ]);

  const shouldLoadBrowserTts =
    showingStudio &&
    aiSettings.mode === "browser" &&
    browserAllReady &&
    aiSettings.localTtsEnabled &&
    !browserReady.tts &&
    !browserTtsError;

  useEffect(() => {
    if (!shouldLoadBrowserTts) return;
    void loadBrowserTts();
  }, [shouldLoadBrowserTts, loadBrowserTts]);

  // Preload Silero VAD in Local mode too so neural speech detection is ready from the first sentence.
  useEffect(() => {
    if (!showingStudio || aiSettings.mode !== "local") return;
    void preloadVad();
  }, [showingStudio, aiSettings.mode]);

  const shouldPreloadBrowser =
    ((showingStudio && aiSettings.mode === "browser") ||
      pendingMode === "browser") &&
    webgpuAvailable === true &&
    !browserAllReady &&
    !preloadError;

  useEffect(() => {
    if (!shouldPreloadBrowser) return;
    void preloadModels();
  }, [shouldPreloadBrowser, preloadModels]);

  useEffect(() => {
    if (pendingMode === "browser" && webgpuAvailable === false) {
      pendingModeRef.current = null;
      setPendingMode(null);
    }
  }, [pendingMode, webgpuAvailable]);

  useEffect(() => {
    if (pendingMode === "browser" && browserAllReady) {
      commitMode("browser", "none");
    }
  }, [pendingMode, browserAllReady, commitMode]);

  useEffect(() => {
    if (pendingMode === "local" && localAllReady) {
      commitMode("local", "idle");
    }
  }, [pendingMode, localAllReady, commitMode]);

  function handleRetryLocal(): void {
    localFailureRef.current = null;
    setLocalFailure(null);
    setLocalNotice(null);
    void probeLocalEndpoints();
  }

  const localTestGenRef = useRef(0);

  async function handleTestLocal(
    target: "stt" | "translate" | "tts",
  ): Promise<void> {
    const gen = ++localTestGenRef.current;
    const url =
      target === "stt"
        ? aiSettings.localSttUrl
        : target === "tts"
          ? aiSettings.localTtsUrl
          : aiSettings.localTranslateUrl;
    setLocalTestStatus({ target, ok: true, message: "…" });
    const result = await testLocalEndpoint(url);
    const current = aiSettingsRef.current;
    const currentUrl =
      target === "stt"
        ? current.localSttUrl
        : target === "tts"
          ? current.localTtsUrl
          : current.localTranslateUrl;
    const localRelevant =
      current.mode === "local" || pendingModeRef.current === "local";
    if (
      gen !== localTestGenRef.current ||
      currentUrl !== url ||
      !localRelevant
    ) {
      return;
    }
    setLocalTestStatus({ target, ...result });
    const next = { ...localProbeRef.current, [target]: result };
    localProbeRef.current = next;
    setLocalProbe(next);
    if (result.ok && localFailureRef.current?.stage === target) {
      localFailureRef.current = null;
      setLocalFailure(null);
    }
  }

  async function handlePreviewTtsVoice(): Promise<void> {
    if (previewAbortRef.current) {
      stopTtsPreview();
      return;
    }
    const mode = displayedAiMode;
    const previewLang = dirTgt;
    const controller = new AbortController();
    previewAbortRef.current = controller;
    setPreviewingTts(true);
    try {
      const clip =
        mode === "browser"
          ? await ttsClient.synthesize(
              VOICE_SAMPLE_TEXT[previewLang],
              previewLang,
              aiSettings.localTtsVoice,
            )
          : await synthesizeLocalSpeech({
              text: VOICE_SAMPLE_TEXT[previewLang],
              lang: previewLang,
              voice: aiSettings.localTtsVoice,
              baseUrl: aiSettings.localTtsUrl,
              signal: controller.signal,
            });
      if (previewAbortRef.current !== controller) return;
      const audio = previewAudioRef.current ?? new Audio();
      previewAudioRef.current = audio;
      const url = URL.createObjectURL(
        new Blob([clip.bytes.slice()], {
          type: audioCodecToMime(clip.codec),
        }),
      );
      previewUrlRef.current = url;
      audio.src = url;
      audio.onended = stopTtsPreview;
      audio.onerror = stopTtsPreview;
      await audio.play();
    } catch {
      if (previewAbortRef.current === controller) {
        stopTtsPreview();
        if (!controller.signal.aborted && mode === "local") {
          probeLocalSilentRef.current();
        }
      }
    }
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
    if (probe.status === "loading") {
      return probe.loadingPhase === "downloading"
        ? strings.localStatusDownloading
        : strings.localStatusLoading;
    }
    if (probe.status === "unreachable") {
      return location.protocol === "https:"
        ? strings.localStatusBlocked
        : strings.localStatusOffline;
    }
    if (probe.status === "invalid-url") {
      return strings.localStatusInvalidUrl;
    }
    return probe.message || strings.localStatusOffline;
  }

  async function startMic(): Promise<void> {
    if (startingMicRef.current || micActive) return;
    startingMicRef.current = true;
    const gen = ++micGenRef.current;
    setError(null);
    setSidebarOpen(false);
    if (window.matchMedia("(max-width: 768px)").matches) {
      setActiveNav("rooms");
    }

    if (aiSettingsRef.current.mode === "browser" && preloadError) {
      setPreloadError(null);
      void preloadModels();
    } else if (aiSettingsRef.current.mode === "local") {
      // Proactively probe/wake local endpoints when starting the mic after worship idle.
      void probeLocalEndpoints({ silent: true });
    }

    let capture: VadAudioCapture | null = null;
    try {
      const sessionGen = sessionGenRef.current;
      capture = new VadAudioCapture();
      vadRef.current = capture;
      await capture.start({
        deviceId: selectedDeviceId || undefined,
        rawAudio: aiSettingsRef.current.rawAudio,
        enableInterim: true,
        chunkerOptions:
          aiSettingsRef.current.mode === "local"
            ? LOCAL_VAD_OPTIONS
            : undefined,
        onLevel: (level, clipped) => {
          if (meterFillRef.current) {
            meterFillRef.current.style.width = `${Math.round(level * 100)}%`;
            meterFillRef.current.dataset.clipped = clipped ? "true" : "false";
          }
        },
        onIssue: (issue) => {
          if (gen !== micGenRef.current) return;
          if (issue === "mic-disconnected") {
            setError(stringsRef.current.hostErrorNoMic);
            stopMic(false);
          } else if (issue === "mic-fallback") {
            setSelectedDeviceId("");
          }
        },
        onInterim: (audio) => {
          if (!micPipelineReadyRef.current) return;
          const activeDir = directionRef.current;
          const { srcLang, tgtLang } = resolveDirection(activeDir);
          pipelineRef.current?.enqueueInterim(
            audio,
            activeDir,
            () => gen === micGenRef.current && micPipelineReadyRef.current,
            (text) => {
              if (!text) {
                pendingListeningRef.current = null;
                if (!isTranslatingRef.current) clearListeningInterim(true);
                return;
              }
              if (isTranslatingRef.current) {
                pendingListeningRef.current = {
                  srcLang,
                  tgtLang,
                  sourceText: text,
                };
                return;
              }
              pendingListeningRef.current = null;
              emitListeningInterim(srcLang, tgtLang, text);
            },
            () => sessionGen === sessionGenRef.current,
          );
        },
        onUtterance: (audio, flushed) => {
          if (!micPipelineReadyRef.current) return;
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

  const handleSendManualText = useCallback(
    async (text: string): Promise<boolean> => {
      if (!pipelineRef.current || !translateReadyRef.current) return false;
      setError(null);
      try {
        const sessionGen = sessionGenRef.current;
        return await pipelineRef.current.sendManualText(
          text,
          directionRef.current,
          () => sessionGen === sessionGenRef.current,
        );
      } catch (err: unknown) {
        setInterim(null);
        setError(err instanceof Error ? err.message : String(err));
        return false;
      }
    },
    [],
  );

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

    const currentStatus = getOwn(roomStatuses, normalized);
    if (!trimmedPasscode && currentStatus?.isHost) {
      const storedToken = readStoredToken(normalized);
      if (storedToken) {
        enterSession(normalized, storedToken);
        return;
      }
    }

    if (!trimmedPasscode && currentStatus?.hosted) {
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
      if (!mountedRef.current) return;
      const { roomId: claimedRoomId, tokenHash } = data;
      saveStoredToken(claimedRoomId, tokenHash);
      enterSession(claimedRoomId, tokenHash);
      const now = Date.now();
      setRoomStatuses((prev) => {
        const existing = getOwn(prev, claimedRoomId);
        return {
          ...prev,
          [claimedRoomId]: {
            roomId: claimedRoomId,
            hosted: true,
            live: existing?.live ?? false,
            listenerCount: existing?.listenerCount ?? 0,
            segmentCount: existing?.segmentCount ?? 0,
            createdAt: existing?.hosted ? existing.createdAt : now,
            lastActivityAt: now,
            isHost: true,
          },
        };
      });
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
          resetSessionWork();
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
      return strings.roomClaimNetworkError;
    }
  }

  async function deleteRooms(
    targetRoomIds: readonly string[],
    confirmMessage: string,
  ): Promise<void> {
    if (deletingRoomIdsRef.current.size > 0 || targetRoomIds.length === 0) {
      return;
    }
    if (!window.confirm(confirmMessage)) return;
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

  function handleDeleteRoom(targetRoomId: string): Promise<void> {
    return deleteRooms([targetRoomId], strings.confirmDeleteRoom(targetRoomId));
  }

  function handleDeleteAllRooms(
    targetRoomIds: readonly string[],
  ): Promise<void> {
    return deleteRooms(
      targetRoomIds,
      strings.confirmDeleteAllRooms(targetRoomIds.length),
    );
  }

  function handleEndService(): void {
    if (!window.confirm(strings.confirmEndService)) return;
    pendingStartRef.current = false;
    stopTtsPreview();
    setTtsWarning(null);
    resetSessionWork();
    setInterim(null);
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

  const audioFields =
    activeNav === "audio" ? (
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
    ) : null;

  const formatModelStatus = (status: {
    label: string;
    percent: number | null;
  }) =>
    status.percent !== null
      ? `${status.label}: ${status.percent}%`
      : status.label;
  const preloadStatusText = preloadStatus
    ? formatModelStatus(preloadStatus)
    : strings.preparingModels;

  const browserBackendLabel =
    aiSettings.mode === "browser" && browserReady.translate
      ? BROWSER_MODELS.translatorLabel
      : null;

  const localStartCommand =
    aiSettings.localPreset === "auto"
      ? LOCAL_START_COMMAND
      : `${LOCAL_START_COMMAND} ${aiSettings.localPreset}`;

  const localEndpoints = [
    {
      target: "stt" as const,
      shortLabel: "STT",
      probe: localProbe.stt,
      urlId: "local-stt-url",
      urlLabel: strings.localSttUrl,
      urlValue: aiSettings.localSttUrl,
      onUrlChange: (value: string) => updateAiSettings({ localSttUrl: value }),
      modelId: "local-stt-model",
      modelLabel: strings.localSttModel,
      modelValue: aiSettings.localSttModel,
      modelPlaceholder: undefined,
      onModelChange: (value: string) =>
        updateAiSettings({ localSttModel: value }),
    },
    {
      target: "translate" as const,
      shortLabel: "LLM",
      probe: localProbe.translate,
      urlId: "local-translate-url",
      urlLabel: strings.localTranslateUrl,
      urlValue: aiSettings.localTranslateUrl,
      onUrlChange: (value: string) =>
        updateAiSettings({ localTranslateUrl: value }),
      modelId: "local-translate-model",
      modelLabel: strings.localTranslateModel,
      modelValue: aiSettings.localTranslateModel,
      modelPlaceholder: strings.localTranslateModelPlaceholder,
      onModelChange: (value: string) =>
        updateAiSettings({ localTranslateModel: value }),
    },
    {
      target: "tts" as const,
      shortLabel: "TTS",
      probe: aiSettings.localTtsEnabled ? localProbe.tts : undefined,
      urlId: "local-tts-url",
      urlLabel: strings.localTtsUrl,
      urlValue: aiSettings.localTtsUrl,
      onUrlChange: (value: string) => updateAiSettings({ localTtsUrl: value }),
      modelId: undefined,
      modelLabel: undefined,
      modelValue: undefined,
      modelPlaceholder: undefined,
      onModelChange: undefined,
    },
  ];

  const aiFields =
    activeNav === "ai" ? (
      <>
        <section className="sheet-group">
          {displayedAiMode === "browser" &&
          (preloadStatus || browserAllReady || browserBackendLabel) ? (
            <div className="preload-row">
              {preloadStatus ? (
                <span className="pill-meta" role="status">
                  {preloadStatusText}
                </span>
              ) : browserAllReady ? (
                <span className="pill-meta">✓ {strings.modelsReady}</span>
              ) : null}
              {browserBackendLabel ? (
                <span className="pill-meta">
                  {strings.translatorEngine}: {browserBackendLabel}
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
                  displayedAiMode === mode ? "seg-btn seg-active" : "seg-btn"
                }
                aria-pressed={displayedAiMode === mode}
                onClick={() => requestModeSwitch(mode)}
              >
                {label}
              </button>
            ))}
          </div>

          {displayedAiMode === "browser" ? (
            <div className="mode-panel">
              <div className="field-inline">
                <span className="field-label">
                  {strings.browserPresetLabel}
                </span>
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
                {localEndpoints.map((ep) => (
                  <div key={ep.target} className="local-status-row">
                    <span className="local-status-label">
                      <span
                        className={
                          ep.probe?.ok
                            ? "status-dot status-dot-live"
                            : "status-dot status-dot-idle"
                        }
                        aria-hidden="true"
                      />
                      {ep.shortLabel}
                    </span>
                    <span className="local-status-value">
                      {ep.target === "tts" && !aiSettings.localTtsEnabled
                        ? strings.boothVoiceOff
                        : formatLocalStatus(ep.probe)}
                    </span>
                  </div>
                ))}
              </div>
              {location.protocol === "https:" &&
              (localProbe.stt?.status === "unreachable" ||
                localProbe.translate?.status === "unreachable" ||
                (aiSettings.localTtsEnabled &&
                  localProbe.tts?.status === "unreachable")) ? (
                <p className="hint-text">{strings.localNetworkBlockedHint}</p>
              ) : null}
              <div className="field-row">
                <div className="field-inline">
                  <span className="field-label">
                    {strings.localStartHeading}
                  </span>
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
                <label className="sr-only" htmlFor="local-preset">
                  {strings.localPresetLabel}
                </label>
                <select
                  id="local-preset"
                  value={aiSettings.localPreset}
                  onChange={(event) =>
                    updateAiSettings({
                      localPreset: event.target.value as LocalAiPresetOption,
                    })
                  }
                >
                  {LOCAL_AI_PRESET_OPTIONS.map((preset) => (
                    <option key={preset} value={preset}>
                      {strings.localPresetLabels[preset]}
                    </option>
                  ))}
                </select>
                <div className="local-cmd-box">
                  <code className="local-cmd-code">{localStartCommand}</code>
                  <button
                    type="button"
                    className="btn-chip"
                    onClick={() =>
                      void triggerCopyLocalCmd(() =>
                        copyTextToClipboard(localStartCommand),
                      )
                    }
                  >
                    {copiedLocalCmd ? strings.copied : strings.copyTranscript}
                  </button>
                </div>
                <p className="hint-text">
                  {strings.localStartHint(aiSettings.localPreset)}
                </p>
                {aiSettings.localPreset === "auto" ? (
                  <div className="licenses-table-wrap">
                    <table className="local-tiers-table">
                      <thead>
                        <tr>
                          <th scope="col">
                            {strings.localAutoTierColumns.ram}
                          </th>
                          <th scope="col">
                            {strings.localAutoTierColumns.preset}
                          </th>
                          <th scope="col">
                            {strings.localAutoTierColumns.stt}
                          </th>
                          <th scope="col">
                            {strings.localAutoTierColumns.llm}
                          </th>
                        </tr>
                      </thead>
                      <tbody>
                        {LOCAL_AUTO_TIERS.map((tier) => (
                          <tr key={tier.preset}>
                            <td>{tier.ram}</td>
                            <td>{strings.localAutoTierPresets[tier.preset]}</td>
                            <td>{tier.stt}</td>
                            <td>{tier.llm}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                ) : null}
              </div>
            </div>
          )}
          <div className="field-row">
            <div className="dock-panel-row">
              <label htmlFor="local-tts-voice">{strings.boothVoiceLabel}</label>
              <button
                type="button"
                className={
                  previewingTts ? "btn-chip preset-chip-active" : "btn-chip"
                }
                disabled={
                  !aiSettings.localTtsEnabled ||
                  !(displayedAiMode === "local"
                    ? Boolean(localProbe.tts?.ok)
                    : browserReady.tts)
                }
                aria-pressed={previewingTts}
                onClick={() => void handlePreviewTtsVoice()}
              >
                {previewingTts
                  ? strings.ttsVoiceStopPreview
                  : strings.ttsVoicePreview}
              </button>
            </div>
            <div
              className="segmented segmented-2"
              role="group"
              aria-label={strings.boothVoiceLabel}
            >
              <button
                type="button"
                className={
                  aiSettings.localTtsEnabled ? "seg-btn seg-active" : "seg-btn"
                }
                aria-pressed={aiSettings.localTtsEnabled}
                onClick={() => {
                  const enabling = !aiSettings.localTtsEnabled;
                  updateAiSettings({ localTtsEnabled: true });
                  if (enabling && localActiveOrPending) {
                    void probeLocalEndpoints({
                      silent: true,
                      forceTts: true,
                    });
                  } else if (
                    enabling &&
                    aiSettingsRef.current.mode === "browser" &&
                    browserReadyRef.current.stt &&
                    browserReadyRef.current.translate
                  ) {
                    setBrowserTtsError(null);
                    void loadBrowserTts({ force: true });
                  }
                }}
              >
                {strings.boothVoiceOn}
              </button>
              <button
                type="button"
                className={
                  !aiSettings.localTtsEnabled ? "seg-btn seg-active" : "seg-btn"
                }
                aria-pressed={!aiSettings.localTtsEnabled}
                onClick={() => {
                  stopTtsPreview();
                  clearTtsQueue();
                  if (aiSettingsRef.current.mode === "browser") {
                    releaseBrowserTts("now");
                  }
                  updateAiSettings({ localTtsEnabled: false });
                }}
              >
                {strings.boothVoiceOff}
              </button>
            </div>
            <select
              id="local-tts-voice"
              value={aiSettings.localTtsVoice}
              disabled={!aiSettings.localTtsEnabled}
              onChange={(event) => {
                stopTtsPreview();
                updateAiSettings({
                  localTtsVoice: event.target.value as SupertonicVoiceId,
                });
              }}
            >
              {SUPERTONIC_VOICES.map((voiceId) => (
                <option key={voiceId} value={voiceId}>
                  {strings.supertonicVoiceLabels[voiceId]}
                </option>
              ))}
            </select>
            <p className="hint-text">{strings.boothVoiceHint}</p>
          </div>
          <details className="local-advanced">
            <summary>
              <ChevronIcon />
              <span>{strings.aiModelsInfoHeading}</span>
            </summary>
            <ul
              className="model-credits-list"
              aria-label={strings.licensesModelsHeading}
            >
              {MODEL_CREDITS.map((item) => (
                <li key={item.name} className="model-credit-item">
                  <div className="model-credit-head">
                    <a
                      href={item.href}
                      target="_blank"
                      rel="noopener noreferrer"
                    >
                      {item.name}
                    </a>
                    <span className="model-credit-license">{item.license}</span>
                  </div>
                  <div className="model-credit-meta">{item.creator}</div>
                  <div className="model-credit-meta">
                    {strings.modelRole[item.hardwareKey]}
                  </div>
                  <div className="model-credit-meta">
                    {strings.modelHardware[item.hardwareKey]}
                  </div>
                </li>
              ))}
            </ul>
          </details>
          {displayedAiMode === "local" ? (
            <details className="local-advanced">
              <summary>
                <ChevronIcon />
                <span>{strings.localAdvancedToggle}</span>
              </summary>
              <div className="local-advanced-fields">
                {localEndpoints.map((ep) => (
                  <Fragment key={ep.target}>
                    <div className="field-row">
                      <label htmlFor={ep.urlId}>{ep.urlLabel}</label>
                      <div className="input-with-btn">
                        <input
                          id={ep.urlId}
                          type="text"
                          inputMode="url"
                          value={ep.urlValue}
                          onChange={(event) =>
                            ep.onUrlChange(event.target.value)
                          }
                          autoCapitalize="none"
                          autoCorrect="off"
                        />
                        <button
                          type="button"
                          className="btn-chip"
                          onClick={() => void handleTestLocal(ep.target)}
                        >
                          {strings.testConnection}
                        </button>
                      </div>
                    </div>
                    {ep.modelId && ep.onModelChange ? (
                      <div className="field-row">
                        <label htmlFor={ep.modelId}>{ep.modelLabel}</label>
                        <input
                          id={ep.modelId}
                          type="text"
                          value={ep.modelValue}
                          placeholder={ep.modelPlaceholder}
                          onChange={(event) =>
                            ep.onModelChange(event.target.value)
                          }
                          autoCapitalize="none"
                          autoCorrect="off"
                        />
                      </div>
                    ) : null}
                  </Fragment>
                ))}
                {localTestStatus ? (
                  <p
                    className={localTestStatus.ok ? "hint-text" : "error-text"}
                    role={localTestStatus.ok ? "status" : "alert"}
                  >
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
          ) : null}
        </section>
      </>
    ) : null;

  const builtInTermCount = useMemo(
    () =>
      activeNav === "glossary"
        ? listGlossaryDisplayEntries("", dirSrc, dirTgt).filter(
            (entry) => entry.category !== "books",
          ).length
        : 0,
    [activeNav, dirSrc, dirTgt],
  );
  const glossaryEntries = useMemo(
    () =>
      activeNav === "glossary"
        ? listGlossaryDisplayEntries(
            aiSettings.glossary,
            dirSrc,
            dirTgt,
            aiSettings.weeklyGlossary,
          )
        : [],
    [activeNav, aiSettings.glossary, aiSettings.weeklyGlossary, dirSrc, dirTgt],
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

  const glossaryFields =
    activeNav === "glossary" ? (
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
            <label htmlFor="weekly-glossary">
              {strings.weeklyGlossaryLabel}
            </label>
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
                    window.setTimeout(
                      () => glossaryInputRef.current?.focus(),
                      0,
                    );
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
                    <option value="books">
                      {strings.glossaryCategoryBooks}
                    </option>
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
                              entry.isCustom
                                ? undefined
                                : "glossary-row-builtin"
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
    ) : null;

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
          {sidebarOpen ? (
            <>
              <path d="m11 18-6-6 6-6" />
              <path d="m19 18-6-6 6-6" />
            </>
          ) : (
            <>
              <path d="m5 18 6-6-6-6" />
              <path d="m13 18 6-6-6-6" />
            </>
          )}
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
    hostShellRef.current?.style.setProperty("--sidebar-width", `${next}px`);
  }

  function handleSidebarResizeEnd(
    event: ReactPointerEvent<HTMLDivElement>,
  ): void {
    const drag = sidebarDragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    sidebarDragRef.current = null;
    setResizingSidebar(false);
    if (drag.moved) {
      setSidebarWidth(drag.latestWidth);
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
                    <span>{strings.deleteAllShort}</span>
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
                  <p className="hint-text rooms-expiry-note">
                    {strings.roomsExpireNote(ROOM_TTL_MS / 3_600_000)}
                  </p>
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

  const isHttps = location.protocol === "https:";
  const switchToBrowserLabel =
    browserAllReady || browserModelsCached
      ? strings.switchToBrowser
      : strings.switchToBrowserDownload;
  const switchToBrowserBtn =
    webgpuAvailable !== false ? (
      <button
        type="button"
        className="btn-chip"
        onClick={() => requestModeSwitch("browser")}
      >
        {switchToBrowserLabel}
      </button>
    ) : null;
  const switchToLocalBtn = (
    <button
      type="button"
      className="btn-chip"
      onClick={() => requestModeSwitch("local")}
    >
      {strings.switchToLocal}
    </button>
  );
  const renderProgressTrack = (status: {
    label: string;
    percent: number | null;
  }) => (
    <div
      className="preload-progress-track"
      role="progressbar"
      aria-label={status.label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={status.percent ?? undefined}
    >
      <div
        key={status.label}
        className={
          status.percent === null
            ? "preload-progress-fill preload-progress-indeterminate"
            : "preload-progress-fill"
        }
        style={
          status.percent !== null ? { width: `${status.percent}%` } : undefined
        }
      />
    </div>
  );
  const preloadProgressTrack = preloadStatus
    ? renderProgressTrack(preloadStatus)
    : null;

  const studioReadinessBanner = (() => {
    if (!showingStudio) return null;

    const renderBanner = (
      tone: "info" | "warn" | "error",
      role: "alert" | "status",
      text: string,
      actions?: ReactNode,
      extra?: ReactNode,
    ) => {
      const inner = (
        <>
          <span>{text}</span>
          {actions ? <div className="banner-actions">{actions}</div> : null}
        </>
      );
      if (extra) {
        return (
          <div className={`banner-${tone} banner-stack no-print`} role={role}>
            <div className="banner-with-actions">{inner}</div>
            {extra}
          </div>
        );
      }
      return (
        <div
          className={`banner-${tone} banner-with-actions no-print`}
          role={role}
        >
          {inner}
        </div>
      );
    };

    const classifyLocalProbe = () => {
      const sttP = localProbe.stt;
      const trP = localProbe.translate;
      if (!sttP && !trP) return { kind: "checking" as const };
      const sttInvalid = sttP?.status === "invalid-url";
      const trInvalid = trP?.status === "invalid-url";
      if (sttInvalid || trInvalid) {
        return {
          kind: "invalid-url" as const,
          target: pickLocalTarget(Boolean(sttInvalid), Boolean(trInvalid)),
          message: (sttInvalid ? sttP?.message : trP?.message) ?? "",
        };
      }
      if (sttP?.status === "error" || trP?.status === "error") {
        const stage =
          sttP?.status === "error" ? ("stt" as const) : ("translate" as const);
        return {
          kind: "error" as const,
          stage,
          message:
            (stage === "stt" ? sttP?.message : trP?.message) ?? "HTTP error",
        };
      }
      const sttUnreach = sttP?.status === "unreachable";
      const trUnreach = trP?.status === "unreachable";
      if (sttUnreach || trUnreach) {
        return {
          kind: "unreachable" as const,
          target: pickLocalTarget(Boolean(sttUnreach), Boolean(trUnreach)),
        };
      }
      const sttLoad = sttP?.status === "loading" || !sttP?.ok;
      const trLoad = trP?.status === "loading" || !trP?.ok;
      const phase =
        sttP?.loadingPhase === "downloading" ||
        trP?.loadingPhase === "downloading"
          ? ("downloading" as const)
          : ("loading" as const);
      return {
        kind: "loading" as const,
        target: pickLocalTarget(sttLoad, trLoad),
        phase,
      };
    };

    if (pendingMode === "browser") {
      return renderBanner(
        "info",
        "status",
        strings.handoffToBrowserBanner(preloadStatusText),
        <button type="button" className="btn-chip" onClick={cancelPendingMode}>
          {strings.cancel}
        </button>,
        preloadProgressTrack,
      );
    }

    if (pendingMode === "local") {
      const state = classifyLocalProbe();
      let text = strings.handoffToLocalCheckingBanner;
      let tone: "info" | "warn" = "info";
      let checkLabel = strings.checkNow;
      if (state.kind === "invalid-url" || state.kind === "error") {
        tone = "warn";
        checkLabel = strings.retry;
        text = strings.handoffToLocalErrorBanner(state.message);
      } else if (state.kind === "unreachable") {
        tone = "warn";
        checkLabel = strings.retry;
        text = strings.handoffToLocalUnreachableBanner(state.target, isHttps);
      } else if (state.kind === "loading") {
        text = strings.handoffToLocalLoadingBanner(state.target, state.phase);
      }
      return renderBanner(
        tone,
        "status",
        text,
        <>
          <button
            type="button"
            className="btn-chip"
            disabled={probingLocal}
            onClick={() => void probeLocalEndpoints()}
          >
            {checkLabel}
          </button>
          <button
            type="button"
            className="btn-chip"
            onClick={cancelPendingMode}
          >
            {strings.cancel}
          </button>
        </>,
      );
    }

    if (aiSettings.mode === "local") {
      const renderLocalBanner = (
        tone: "error" | "warn",
        role: "alert" | "status",
        text: string,
        actionLabel?: string,
      ) =>
        renderBanner(
          tone,
          role,
          text,
          actionLabel || switchToBrowserBtn ? (
            <>
              {actionLabel ? (
                <button
                  type="button"
                  className="btn-chip"
                  disabled={probingLocal}
                  onClick={handleRetryLocal}
                >
                  {actionLabel}
                </button>
              ) : null}
              {switchToBrowserBtn}
            </>
          ) : undefined,
        );

      if (localFailure) {
        const text =
          localFailure.kind === "invalid-url"
            ? strings.localInvalidUrlBanner(localFailure.stage, micActive)
            : strings.localHardErrorBanner(
                localFailure.stage,
                localFailure.detail,
                micActive,
              );
        return renderLocalBanner("error", "alert", text, strings.retry);
      }

      if (!localAllReady) {
        const state = classifyLocalProbe();
        switch (state.kind) {
          case "checking":
            return renderLocalBanner(
              "warn",
              "status",
              strings.localCheckingBanner(micActive),
            );
          case "invalid-url":
            return renderLocalBanner(
              "error",
              "alert",
              strings.localInvalidUrlBanner(state.target, micActive),
              strings.retry,
            );
          case "error":
            return renderLocalBanner(
              "error",
              "alert",
              strings.localHardErrorBanner(
                state.stage,
                state.message,
                micActive,
              ),
              strings.retry,
            );
          case "unreachable":
            return renderLocalBanner(
              "warn",
              "alert",
              strings.localUnreachableBanner(state.target, isHttps, micActive),
              strings.retry,
            );
          case "loading":
            return renderLocalBanner(
              "warn",
              "status",
              strings.localLoadingBanner(state.target, state.phase, micActive),
              strings.checkNow,
            );
        }
      }

      if (handoffError) {
        return renderBanner(
          "warn",
          "alert",
          strings.handoffToBrowserFailedBanner(handoffError),
          <>
            <button
              type="button"
              className="btn-chip"
              onClick={() => requestModeSwitch("browser")}
            >
              {strings.retry}
            </button>
            <button
              type="button"
              className="btn-chip"
              onClick={() => setHandoffError(null)}
            >
              {strings.dismiss}
            </button>
          </>,
        );
      }

      if (
        localNotice &&
        (localNotice.kind === "timeout" || localNotice.kind === "empty")
      ) {
        return renderBanner(
          "warn",
          "alert",
          strings.localLineSkippedNotice(localNotice.stage, localNotice.kind),
          <button
            type="button"
            className="btn-chip"
            onClick={() => setLocalNotice(null)}
          >
            {strings.dismiss}
          </button>,
        );
      }

      return null;
    }

    // Active mode === "browser"
    if (webgpuAvailable === false) {
      return renderBanner(
        "error",
        "alert",
        strings.webGpuRequiredHint,
        switchToLocalBtn,
      );
    }

    if (preloadError) {
      return renderBanner(
        "error",
        "alert",
        strings.browserPreloadErrorBanner(preloadError, micActive),
        <>
          <button
            type="button"
            className="btn-chip"
            onClick={() => {
              setPreloadError(null);
              void preloadModels();
            }}
          >
            {strings.retry}
          </button>
          {switchToLocalBtn}
        </>,
      );
    }

    if (!browserAllReady) {
      return renderBanner(
        "warn",
        "status",
        micActive
          ? strings.browserMicPausedBanner(preloadStatusText)
          : preloadStatusText,
        switchToLocalBtn,
        preloadProgressTrack,
      );
    }

    if (aiSettings.localTtsEnabled && browserTtsError) {
      return renderBanner(
        "error",
        "alert",
        strings.browserTtsErrorBanner(browserTtsError),
        <>
          <button
            type="button"
            className="btn-chip"
            onClick={() => void loadBrowserTts()}
          >
            {strings.retry}
          </button>
          {switchToLocalBtn}
        </>,
      );
    }

    if (aiSettings.localTtsEnabled && browserTtsStatus) {
      return renderBanner(
        "warn",
        "status",
        formatModelStatus(browserTtsStatus),
        switchToLocalBtn,
        renderProgressTrack(browserTtsStatus),
      );
    }

    return null;
  })();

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
      {!showingStudio &&
      aiSettings.mode === "browser" &&
      webgpuAvailable === false ? (
        <div className="banner-error no-print" role="alert">
          {strings.webGpuRequiredHint}
        </div>
      ) : null}
      {ttsWarning ? (
        <div className="banner-warn banner-with-actions no-print" role="status">
          <span>{ttsWarning}</span>
          <div className="banner-actions">
            <button
              type="button"
              className="btn-chip"
              onClick={() => setTtsWarning(null)}
            >
              {strings.dismiss}
            </button>
          </div>
        </div>
      ) : null}
      {error ? (
        <div className="banner-error no-print" role="alert">
          {error}
        </div>
      ) : null}
    </>
  );

  const activePreloadStatus =
    preloadStatus ??
    (aiSettings.mode === "browser" && aiSettings.localTtsEnabled
      ? browserTtsStatus
      : null);
  const preloadBanner = activePreloadStatus ? (
    <div className="banner-warn preload-banner no-print">
      <div className="preload-banner-label" role="status">
        <span className="preload-banner-text">{activePreloadStatus.label}</span>
        {activePreloadStatus.percent !== null ? (
          <span className="preload-banner-percent">
            {activePreloadStatus.percent}%
          </span>
        ) : null}
      </div>
      {renderProgressTrack(activePreloadStatus)}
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
      <div ref={hostShellRef} className={layoutClass} style={layoutStyle}>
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
                    <>
                      <div className="meter-track" aria-hidden="true">
                        <div
                          ref={meterFillRef}
                          className={
                            micPaused
                              ? "meter-fill meter-fill-paused"
                              : "meter-fill"
                          }
                          style={{ width: "0%" }}
                        />
                      </div>
                      {micPaused ? (
                        <span className="status-badge badge-warn" role="status">
                          {strings.micPausedBadge}
                        </span>
                      ) : null}
                    </>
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

            {studioReadinessBanner}

            <HostComposer
              translateReady={translateReady}
              strings={strings}
              onSend={handleSendManualText}
            />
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
