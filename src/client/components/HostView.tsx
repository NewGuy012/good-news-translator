import { useEffect, useRef, useState } from "react";
import {
  CLOUD_PROVIDERS,
  type CloudProviderId,
  buildSermonSttPrompt,
  cleanTranscriptText,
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
  MAX_TEXT_LENGTH,
  PRESET_ROOMS,
  type RoomStatus,
  SUPPORTED_LANGUAGES,
  type TranscriptSegment,
  formatDirectionLabel,
  generateRoomId,
  hashHostToken,
  isHexHash,
  normalizeRoomId,
  resolveDirection,
} from "../../shared/protocol.ts";
import { aiClient } from "../lib/ai-client.ts";
import {
  type AudioInputDevice,
  VadAudioCapture,
  WebSpeechCapture,
  isWebSpeechSupported,
  listAudioInputs,
  preloadVad,
} from "../lib/audio-capture.ts";
import {
  type AiMode,
  type BrowserSttEngine,
  type BrowserTranslatorMode,
  type CloudServerConfig,
  type FallbackEvent,
  type HostAiSettings,
  HostSpeechPipeline,
  type StageOverride,
  WHISPER_LARGE_TURBO_MODEL,
  WHISPER_SMALL_MODEL,
  type WhisperModelChoice,
  fetchCloudConfig,
  loadCloudByokKey,
  loadHostAiSettings,
  resolveEffectiveEngines,
  resolveUseHyMt,
  resolveWhisperModel,
  saveCloudByokKey,
  saveHostAiSettings,
  shouldEnableInterim,
  testLocalEndpoint,
} from "../lib/host-ai.ts";
import type { Strings } from "../lib/i18n.ts";
import { type ConnectionState, RoomClient } from "../lib/room-client.ts";
import { translator } from "../lib/translator.ts";
import { QrCode } from "./QrCode.tsx";
import { type InterimCaption, TranscriptFeed } from "./TranscriptFeed.tsx";

interface HostViewProps {
  initialRoomId: string;
  strings: Strings;
  onRoomChange: (roomId: string) => void;
}

interface AuthSession {
  roomId: string;
  tokenHash: string;
}

const HOST_TOKENS_STORAGE_KEY = "gnt-host-tokens";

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

function whisperShortLabel(
  choice: WhisperModelChoice,
  hasWebGpu: boolean,
): string {
  const modelId = resolveWhisperModel(choice, hasWebGpu);
  if (modelId === WHISPER_LARGE_TURBO_MODEL) return "Whisper Turbo";
  if (modelId === WHISPER_SMALL_MODEL) return "Whisper Small";
  return modelId.endsWith("tiny") ? "Whisper Tiny" : "Whisper Base";
}

export function HostView({
  initialRoomId,
  strings,
  onRoomChange,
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
  const [byokKey, setByokKey] = useState<string>(loadCloudByokKey);
  const [webgpuAvailable, setWebgpuAvailable] = useState<boolean | null>(null);
  const [highMemoryGpu, setHighMemoryGpu] = useState<boolean | null>(null);
  const [cloudConfig, setCloudConfig] = useState<CloudServerConfig | null>(
    null,
  );
  const [localTestStatus, setLocalTestStatus] = useState<{
    target: "stt" | "translate";
    ok: boolean;
    message: string;
  } | null>(null);

  const [direction, setDirection] = useState<Direction>(DEFAULT_DIRECTION);
  const [textInput, setTextInput] = useState("");
  const [sendingText, setSendingText] = useState(false);

  const [modelsReady, setModelsReady] = useState(false);
  const [preloadStatus, setPreloadStatus] = useState<string | null>(null);
  const [activeBackendLabel, setActiveBackendLabel] = useState<string | null>(
    null,
  );

  const [showQr, setShowQr] = useState(false);
  const [copiedLink, setCopiedLink] = useState(false);
  const [roomStatuses, setRoomStatuses] = useState<Record<string, RoomStatus>>(
    {},
  );
  const [loadingRooms, setLoadingRooms] = useState(false);
  const [deletingRoomId, setDeletingRoomId] = useState<string | null>(null);

  const roomClientRef = useRef<RoomClient | null>(null);
  const vadRef = useRef<VadAudioCapture | null>(null);
  const webSpeechRef = useRef<WebSpeechCapture | null>(null);
  const directionRef = useRef<Direction>(direction);
  const aiSettingsRef = useRef<HostAiSettings>(aiSettings);
  const authSessionRef = useRef<AuthSession | null>(authSession);
  const byokKeyRef = useRef<string>(byokKey);
  const webgpuRef = useRef<boolean>(false);
  const highMemoryGpuRef = useRef<boolean>(false);
  const offlineErrorRef = useRef(strings.offlineError);
  const pipelineRef = useRef<HostSpeechPipeline | null>(null);
  const pendingStartRef = useRef(false);
  const startingMicRef = useRef(false);
  const micGenRef = useRef(0);
  const sessionGenRef = useRef(0);
  const roomRefreshGenRef = useRef(0);
  const deletingRoomRef = useRef<string | null>(null);
  const passcodeInputRef = useRef<HTMLInputElement | null>(null);
  const copyTimerRef = useRef<number | null>(null);

  directionRef.current = direction;
  aiSettingsRef.current = aiSettings;
  authSessionRef.current = authSession;
  byokKeyRef.current = byokKey;
  webgpuRef.current = webgpuAvailable === true;
  highMemoryGpuRef.current = highMemoryGpu === true;
  offlineErrorRef.current = strings.offlineError;

  if (!pipelineRef.current) {
    pipelineRef.current = new HostSpeechPipeline({
      getSettings: () => aiSettingsRef.current,
      getAuth: () => authSessionRef.current,
      getByokKey: () => byokKeyRef.current,
      hasWebGpu: () => webgpuRef.current,
      hasHighMemoryGpu: () => highMemoryGpuRef.current,
      onPublish: (result) => {
        setActiveBackendLabel(result.backendLabel);
        const sent =
          roomClientRef.current?.send({
            type: "publish",
            id: crypto.randomUUID(),
            srcLang: result.srcLang,
            tgtLang: result.tgtLang,
            sourceText: result.sourceText,
            translatedText: result.translatedText,
            ts: Date.now(),
          }) ?? false;
        if (!sent) {
          setError(offlineErrorRef.current);
        }
      },
      onFallback: (event) => setFallbackNotice(event),
      onError: (message) => setError(message),
    });
  }

  const normalizedRoomInput = normalizeRoomId(roomInput);
  const activeRoomId =
    authSession?.roomId ?? normalizedRoomInput ?? DEFAULT_ROOM_ID;
  const listenerUrl = `${location.origin}/r/${activeRoomId}`;
  const effective = resolveEffectiveEngines(aiSettings);
  const selectedRoomStatus = normalizedRoomInput
    ? roomStatuses[normalizedRoomInput]
    : undefined;
  const isSelectedUnlocked = Boolean(
    authSession && authSession.roomId === normalizedRoomInput,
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
  }, [initialRoomId]);

  useEffect(() => {
    if (!normalizedRoomInput || roomStatuses[normalizedRoomInput]) return;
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
  }, [normalizedRoomInput, roomStatuses]);

  function updateAiSettings(patch: Partial<HostAiSettings>): void {
    setAiSettings((prev) => ({ ...prev, ...patch }));
  }

  useEffect(() => {
    saveHostAiSettings(aiSettings);
    vadRef.current?.setInterimEnabled(
      shouldEnableInterim(aiSettings, webgpuAvailable === true),
    );
  }, [aiSettings, webgpuAvailable]);

  useEffect(() => {
    translator.clearHyMtFallback();
  }, [aiSettings.browserTranslator]);

  useEffect(() => {
    saveCloudByokKey(byokKey);
  }, [byokKey]);

  useEffect(() => {
    pipelineRef.current?.clearFallback();
    setFallbackNotice((prev) => (prev ? null : prev));
  }, [
    aiSettings.mode,
    aiSettings.sttOverride,
    aiSettings.translateOverride,
    aiSettings.localSttUrl,
    aiSettings.localSttModel,
    aiSettings.localTranslateUrl,
    aiSettings.localTranslateModel,
    aiSettings.cloudProvider,
    aiSettings.cloudSttModel,
    aiSettings.cloudTranslateModel,
    byokKey,
  ]);

  useEffect(() => {
    let cancelled = false;
    void aiClient
      .getCapabilities()
      .then((caps) => {
        if (!cancelled) {
          setWebgpuAvailable(caps.webgpu);
          setHighMemoryGpu(caps.highMemoryGpu);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setWebgpuAvailable(false);
          setHighMemoryGpu(false);
        }
      });
    void fetchCloudConfig().then((cfg) => {
      if (cancelled) return;
      setCloudConfig(cfg);
      if (!cfg.serverCloudEnabled) {
        setAiSettings((prev) =>
          prev.cloudProvider === "server"
            ? {
                ...prev,
                cloudProvider: "openai",
                cloudSttModel: CLOUD_PROVIDERS.openai.sttModel,
                cloudTranslateModel: CLOUD_PROVIDERS.openai.translateModel,
              }
            : prev,
        );
      }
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
    webSpeechRef.current?.setDirection(direction);
  }, [direction]);

  useEffect(() => {
    if (!showQr) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setShowQr(false);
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
        if (reason && deletingRoomRef.current !== authSession.roomId) {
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

  useEffect(() => {
    return aiClient.onProgress((event) => {
      if (event.task === "tts") return;
      if (event.status === "ready") {
        setPreloadStatus(null);
        return;
      }
      const label =
        event.label ?? (event.task === "stt" ? "Whisper" : "NLLB-200");
      setPreloadStatus(`${label}: ${Math.round(event.progress)}%`);
    });
  }, []);

  async function handlePreloadModels(): Promise<void> {
    setError(null);
    setPreloadStatus(strings.downloading);
    try {
      await preloadVad((percent) =>
        setPreloadStatus(`Silero VAD: ${percent}%`),
      );
      const hasWebGpu = webgpuAvailable === true;
      if (aiSettings.browserSttEngine === "whisper") {
        const modelToLoad = resolveWhisperModel(
          aiSettings.whisperModel,
          hasWebGpu,
        );
        await aiClient.loadStt(modelToLoad);
      }
      const preferHyMt = resolveUseHyMt(aiSettings.browserTranslator, {
        hasWebGpu,
        highMemoryGpu: highMemoryGpu === true,
      });
      const backend = await translator.preload(
        (percent) => {
          setPreloadStatus(`Translator: ${percent}%`);
        },
        directionRef.current,
        { preferHyMt, hasWebGpu },
      );
      setActiveBackendLabel(
        backend === "hymt-webgpu"
          ? "HY-MT1.5"
          : backend === "chrome-builtin"
            ? "Chrome Built-in"
            : "NLLB-200",
      );
      setModelsReady(true);
      setPreloadStatus(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setPreloadStatus(null);
    }
  }

  async function handleTestLocal(target: "stt" | "translate"): Promise<void> {
    const url =
      target === "stt" ? aiSettings.localSttUrl : aiSettings.localTranslateUrl;
    setLocalTestStatus({ target, ok: true, message: "…" });
    const result = await testLocalEndpoint(url);
    setLocalTestStatus({ target, ...result });
  }

  async function startMic(): Promise<void> {
    if (startingMicRef.current || micActive) return;
    startingMicRef.current = true;
    const gen = ++micGenRef.current;
    setError(null);

    const { stt } = resolveEffectiveEngines(aiSettingsRef.current);
    if (
      stt === "browser" &&
      aiSettingsRef.current.browserSttEngine === "webspeech"
    ) {
      try {
        if (!isWebSpeechSupported()) {
          setError(strings.hostErrorWebSpeech);
          return;
        }
        const speech = new WebSpeechCapture();
        webSpeechRef.current = speech;
        speech.start({
          direction: directionRef.current,
          onInterim: (text) => {
            if (gen !== micGenRef.current) return;
            const { srcLang, tgtLang } = resolveDirection(directionRef.current);
            const cleaned = cleanTranscriptText(text, srcLang);
            if (!cleaned) return;
            const caption: InterimCaption = {
              srcLang,
              tgtLang,
              sourceText: cleaned,
              translatedText: "",
            };
            setInterim(caption);
            roomClientRef.current?.send({ type: "interim", ...caption });
          },
          onFinal: (text) => {
            pipelineRef.current?.enqueueText(
              text,
              directionRef.current,
              () => gen === micGenRef.current,
            );
          },
          onError: (message) => setError(`Speech: ${message}`),
          onStop: () => {
            if (gen === micGenRef.current) stopMic();
          },
        });
        setMicActive(true);
      } catch (err) {
        setError(err instanceof Error ? err.message : strings.hostErrorNoMic);
      } finally {
        startingMicRef.current = false;
      }
      return;
    }

    try {
      const sessionGen = sessionGenRef.current;
      const capture = new VadAudioCapture();
      vadRef.current = capture;
      await capture.start({
        deviceId: selectedDeviceId || undefined,
        rawAudio: aiSettingsRef.current.rawAudio,
        enableInterim: shouldEnableInterim(
          aiSettingsRef.current,
          webgpuRef.current,
        ),
        onLevel: setMicLevel,
        onInterim: (audio) => {
          if (
            gen !== micGenRef.current ||
            !shouldEnableInterim(aiSettingsRef.current, webgpuRef.current)
          ) {
            return;
          }
          const modelId = resolveWhisperModel(
            aiSettingsRef.current.whisperModel,
            webgpuRef.current,
          );
          const activeDir = directionRef.current;
          const { srcLang, tgtLang } = resolveDirection(activeDir);
          const prompt = buildSermonSttPrompt(
            srcLang,
            aiSettingsRef.current.glossary,
          );
          void aiClient
            .transcribeInterim(modelId, audio, activeDir, prompt)
            .then(({ text }) => {
              if (!text || gen !== micGenRef.current) return;
              const cleaned = cleanTranscriptText(text, srcLang);
              if (!cleaned) return;
              const caption: InterimCaption = {
                srcLang,
                tgtLang,
                sourceText: cleaned,
                translatedText: "",
              };
              setInterim(caption);
              roomClientRef.current?.send({ type: "interim", ...caption });
            })
            .catch(() => {
              // Skip transient interim errors without interrupting live speech.
            });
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
    webSpeechRef.current?.stop();
    webSpeechRef.current = null;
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
      const sent = await pipelineRef.current.sendManualText(
        text,
        directionRef.current,
      );
      if (sent) {
        setTextInput("");
      }
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSendingText(false);
    }
  }

  async function handleStartService(event: React.FormEvent): Promise<void> {
    event.preventDefault();
    if (live) return;
    const normalized = normalizeRoomId(roomInput);
    if (!normalized) {
      setError(strings.invalidRoomError);
      return;
    }
    setError(null);

    const trimmedPasscode = passcode.trim();
    if (authSession && authSession.roomId === normalized && !trimmedPasscode) {
      if (connState === "connected" && roomClientRef.current) {
        roomClientRef.current.send({ type: "start" });
      } else {
        pendingStartRef.current = true;
      }
      return;
    }

    if (!trimmedPasscode) {
      setError(strings.passcodeRequiredError);
      return;
    }
    setClaiming(true);
    try {
      const res = await fetch("/api/rooms", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ roomId: normalized, passcode: trimmedPasscode }),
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
      saveStoredToken(data.roomId, data.tokenHash);
      setRoomInput(data.roomId);
      setPasscode("");
      pendingStartRef.current = !isSelectedHostedOther;
      setAuthSession({ roomId: data.roomId, tokenHash: data.tokenHash });
      setRoomStatuses((prev) => ({
        ...prev,
        [data.roomId!]: {
          roomId: data.roomId!,
          hosted: true,
          live: prev[data.roomId!]?.live ?? false,
          listenerCount: prev[data.roomId!]?.listenerCount ?? 0,
          segmentCount: prev[data.roomId!]?.segmentCount ?? 0,
          lastActivityAt: Date.now(),
          isHost: true,
        },
      }));
      onRoomChange(data.roomId);
      void refreshRoomStatuses([data.roomId]);
    } catch {
      setError(strings.passcodeMismatch);
    } finally {
      setClaiming(false);
    }
  }

  function handleRejoinRoom(room: RoomStatus): void {
    setError(null);
    const storedToken = readStoredToken(room.roomId);
    if (room.isHost && storedToken) {
      pendingStartRef.current = false;
      setPasscode("");
      setRoomInput(room.roomId);
      setAuthSession({ roomId: room.roomId, tokenHash: storedToken });
      onRoomChange(room.roomId);
      return;
    }
    handleRoomInputChange(room.roomId);
    window.setTimeout(() => passcodeInputRef.current?.focus(), 0);
  }

  async function handleDeleteRoom(
    targetRoomId: string,
    useFormPasscode = false,
  ): Promise<void> {
    if (deletingRoomId) return;
    const storedToken =
      authSession?.roomId === targetRoomId
        ? authSession.tokenHash
        : readStoredToken(targetRoomId);
    let tokenHash = storedToken;
    if (!tokenHash || useFormPasscode) {
      const trimmedPasscode = passcode.trim();
      if (!trimmedPasscode) {
        setError(strings.passcodeRequiredError);
        passcodeInputRef.current?.focus();
        return;
      }
      tokenHash = await hashHostToken(targetRoomId, trimmedPasscode);
    }
    if (!window.confirm(strings.confirmDeleteRoom(targetRoomId))) return;
    setError(null);
    setDeletingRoomId(targetRoomId);
    deletingRoomRef.current = targetRoomId;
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
          setLive(false);
          setListenerCount(0);
          setSegments([]);
        }
        if (useFormPasscode) setPasscode("");
        setRoomStatuses((prev) => ({
          ...prev,
          [targetRoomId]: {
            roomId: targetRoomId,
            hosted: false,
            live: false,
            listenerCount: 0,
            segmentCount: 0,
            lastActivityAt: 0,
            isHost: false,
          },
        }));
        return;
      }
      let message: string | undefined;
      try {
        const data = (await res.json()) as { error?: string };
        message = data.error;
      } catch {
        // Ignore non-JSON error bodies.
      }
      setError(message ?? strings.passcodeMismatch);
      void refreshRoomStatuses([targetRoomId]);
    } catch {
      setError(strings.passcodeMismatch);
    } finally {
      deletingRoomRef.current = null;
      setDeletingRoomId(null);
    }
  }

  function handleEndService(): void {
    if (!window.confirm(strings.confirmEndService)) return;
    pendingStartRef.current = false;
    sessionGenRef.current += 1;
    stopMic();
    setInterim(null);
    pipelineRef.current?.resetContext();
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

  function handleCloudProviderChange(next: CloudProviderId): void {
    if (next === "server") {
      updateAiSettings({
        cloudProvider: "server",
        cloudSttModel:
          cloudConfig?.defaultSttModel ?? CLOUD_PROVIDERS.openai.sttModel,
        cloudTranslateModel:
          cloudConfig?.defaultTranslateModel ??
          CLOUD_PROVIDERS.openai.translateModel,
      });
      return;
    }
    const preset = CLOUD_PROVIDERS[next];
    updateAiSettings({
      cloudProvider: next,
      cloudSttModel: preset.sttModel,
      cloudTranslateModel: preset.translateModel,
    });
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

  const activeMicLabel =
    devices.find((device) => device.deviceId === selectedDeviceId)?.label ||
    strings.defaultMic;
  const modeSummaryLabel =
    aiSettings.mode === "local"
      ? strings.aiModeLocal
      : aiSettings.mode === "cloud"
        ? strings.aiModeCloud
        : aiSettings.browserSttEngine === "whisper"
          ? whisperShortLabel(aiSettings.whisperModel, webgpuAvailable === true)
          : "Web Speech";
  const audioAiSummary = [
    activeMicLabel,
    modeSummaryLabel,
    activeBackendLabel ?? (modelsReady ? strings.modelsReady : null),
  ]
    .filter(Boolean)
    .join(" · ");

  const modeSwitchLocked =
    micActive &&
    aiSettings.browserSttEngine === "webspeech" &&
    aiSettings.sttOverride === "inherit";
  const usesBrowserControls =
    effective.stt === "browser" || effective.translate === "browser";
  const usesLocalControls =
    effective.stt === "local" || effective.translate === "local";
  const usesCloudControls =
    effective.stt === "cloud" || effective.translate === "cloud";

  const { srcLang: dirSrc, tgtLang: dirTgt } = resolveDirection(direction);
  const directionControl =
    LANGUAGE_CODES.length === 2 ? (
      <div className="segmented dir-switch">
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
              onClick={() => setDirection(dir)}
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
            setDirection(`${nextSrc}-${nextTgt}` as Direction);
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
          onClick={() => setDirection(`${dirTgt}-${dirSrc}` as Direction)}
        >
          ⇄
        </button>
        <select
          aria-label={strings.targetLangLabel}
          value={dirTgt}
          onChange={(event) => {
            const nextTgt = event.target.value as Lang;
            const nextSrc = nextTgt === dirSrc ? dirTgt : dirSrc;
            setDirection(`${nextSrc}-${nextTgt}` as Direction);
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

  const audioAiFields = (
    <div className="audio-ai-fields">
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

      <label className="checkbox-row" htmlFor="raw-audio-toggle">
        <input
          id="raw-audio-toggle"
          type="checkbox"
          checked={aiSettings.rawAudio}
          disabled={micActive}
          onChange={(event) =>
            updateAiSettings({ rawAudio: event.target.checked })
          }
        />
        <span>{strings.rawAudioLabel}</span>
      </label>
      <p className="hint-text">{strings.rawAudioHint}</p>

      <div className="field-row">
        <span className="field-label">{strings.aiModeLabel}</span>
        <div className="segmented mode-switch">
          {(
            [
              ["browser", strings.aiModeBrowser],
              ["local", strings.aiModeLocal],
              ["cloud", strings.aiModeCloud],
            ] as Array<[AiMode, string]>
          ).map(([mode, label]) => (
            <button
              key={mode}
              type="button"
              className={
                aiSettings.mode === mode ? "seg-btn seg-active" : "seg-btn"
              }
              aria-pressed={aiSettings.mode === mode}
              disabled={modeSwitchLocked}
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

      {usesBrowserControls ? (
        <div className="mode-panel">
          <div className="field-row">
            <label htmlFor="stt-select">{strings.sttEngine}</label>
            <select
              id="stt-select"
              value={aiSettings.browserSttEngine}
              disabled={micActive}
              onChange={(event) =>
                updateAiSettings({
                  browserSttEngine: event.target.value as BrowserSttEngine,
                })
              }
            >
              <option value="whisper">{strings.sttWhisper}</option>
              <option value="webspeech">{strings.sttWebSpeech}</option>
            </select>
          </div>

          {aiSettings.browserSttEngine === "whisper" ? (
            <>
              <div className="field-row">
                <label htmlFor="model-select">{strings.whisperModel}</label>
                <select
                  id="model-select"
                  value={aiSettings.whisperModel}
                  disabled={micActive}
                  onChange={(event) => {
                    updateAiSettings({
                      whisperModel: event.target.value as WhisperModelChoice,
                    });
                    setModelsReady(false);
                  }}
                >
                  <option value="auto">{strings.whisperAutoOption}</option>
                  <option
                    value={WHISPER_LARGE_TURBO_MODEL}
                    disabled={webgpuAvailable === false}
                  >
                    Whisper Large-v3 Turbo (~714 MB · Best Korean · WebGPU)
                  </option>
                  <option value={WHISPER_SMALL_MODEL}>
                    Whisper Small (~249 MB · Better Korean · CPU/WASM)
                  </option>
                  <option value="onnx-community/whisper-base">
                    Whisper Base (~150 MB)
                  </option>
                  <option value="onnx-community/whisper-tiny">
                    Whisper Tiny (~75 MB)
                  </option>
                </select>
              </div>
              {webgpuAvailable === false ? (
                <p className="hint-text">{strings.webGpuRequiredHint}</p>
              ) : null}
            </>
          ) : null}

          <div className="field-row">
            <label htmlFor="browser-translator-select">
              {strings.browserTranslatorLabel}
            </label>
            <select
              id="browser-translator-select"
              value={aiSettings.browserTranslator}
              onChange={(event) => {
                updateAiSettings({
                  browserTranslator: event.target
                    .value as BrowserTranslatorMode,
                });
                setModelsReady(false);
              }}
            >
              <option value="auto">{strings.browserTranslatorAuto}</option>
              <option value="hymt" disabled={webgpuAvailable === false}>
                {strings.browserTranslatorHyMt}
              </option>
              <option value="fast">{strings.browserTranslatorFast}</option>
            </select>
          </div>

          <div className="preload-row">
            <button
              type="button"
              className="btn-secondary"
              onClick={() => void handlePreloadModels()}
              disabled={preloadStatus !== null}
            >
              {preloadStatus ??
                (modelsReady
                  ? `✓ ${strings.modelsReady}`
                  : strings.preloadModels)}
            </button>
            {activeBackendLabel ? (
              <span className="pill-meta">
                {strings.translatorEngine}: {activeBackendLabel}
              </span>
            ) : null}
          </div>
        </div>
      ) : null}

      {usesLocalControls ? (
        <div className="mode-panel">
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
                  updateAiSettings({ localTranslateUrl: event.target.value })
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
                updateAiSettings({ localTranslateModel: event.target.value })
              }
              autoCapitalize="none"
              autoCorrect="off"
            />
          </div>
          {localTestStatus ? (
            <p className={localTestStatus.ok ? "hint-text" : "error-text"}>
              {localTestStatus.target === "stt" ? "STT: " : "LLM: "}
              {localTestStatus.message}
            </p>
          ) : null}
          <p className="hint-text">{strings.localSetupHint}</p>
        </div>
      ) : null}

      {usesCloudControls ? (
        <div className="mode-panel">
          <div className="field-row">
            <label htmlFor="cloud-provider">{strings.cloudProvider}</label>
            <select
              id="cloud-provider"
              value={aiSettings.cloudProvider}
              onChange={(event) =>
                handleCloudProviderChange(event.target.value as CloudProviderId)
              }
            >
              {cloudConfig?.serverCloudEnabled ? (
                <option value="server">{strings.cloudServerOption}</option>
              ) : null}
              {Object.entries(CLOUD_PROVIDERS).map(([id, preset]) => (
                <option key={id} value={id}>
                  {preset.label}
                </option>
              ))}
            </select>
          </div>
          <div className="field-row">
            <label htmlFor="cloud-api-key">{strings.cloudApiKey}</label>
            <input
              id="cloud-api-key"
              type="password"
              value={byokKey}
              onChange={(event) => setByokKey(event.target.value)}
              placeholder={
                aiSettings.cloudProvider === "server"
                  ? strings.cloudServerKeyHint
                  : strings.cloudApiKeyPlaceholder
              }
              autoComplete="off"
            />
          </div>
          <div className="field-row">
            <label htmlFor="cloud-stt-model">{strings.cloudSttModel}</label>
            <input
              id="cloud-stt-model"
              type="text"
              value={aiSettings.cloudSttModel}
              onChange={(event) =>
                updateAiSettings({ cloudSttModel: event.target.value })
              }
              autoCapitalize="none"
              autoCorrect="off"
            />
          </div>
          <div className="field-row">
            <label htmlFor="cloud-translate-model">
              {strings.cloudTranslateModel}
            </label>
            <input
              id="cloud-translate-model"
              type="text"
              value={aiSettings.cloudTranslateModel}
              onChange={(event) =>
                updateAiSettings({ cloudTranslateModel: event.target.value })
              }
              autoCapitalize="none"
              autoCorrect="off"
            />
          </div>
          {!aiSettings.cloudSttModel.trim() &&
          aiSettings.cloudProvider !== "server" ? (
            <p className="hint-text">{strings.cloudSttFallbackHint}</p>
          ) : null}
          {!authSession ? (
            <p className="hint-text">{strings.cloudStartHint}</p>
          ) : null}
        </div>
      ) : null}

      <details className="nested-drawer">
        <summary>
          <span className="drawer-summary-title">
            {strings.glossaryAndOverrides}
          </span>
        </summary>
        <div className="drawer-body">
          <div className="field-row">
            <label htmlFor="sermon-glossary">{strings.glossaryLabel}</label>
            <textarea
              id="sermon-glossary"
              rows={3}
              maxLength={MAX_GLOSSARY_LENGTH}
              value={aiSettings.glossary}
              placeholder={strings.glossaryPlaceholder}
              onChange={(event) =>
                updateAiSettings({ glossary: event.target.value })
              }
            />
          </div>
          <p className="hint-text">{strings.glossaryStarterHint}</p>
          <div className="field-row">
            <label htmlFor="stt-override">{strings.sttOverride}</label>
            <select
              id="stt-override"
              value={aiSettings.sttOverride}
              disabled={micActive}
              onChange={(event) =>
                updateAiSettings({
                  sttOverride: event.target.value as StageOverride,
                })
              }
            >
              <option value="inherit">{strings.overrideInherit}</option>
              <option value="browser">{strings.aiModeBrowser}</option>
              <option value="local">{strings.aiModeLocal}</option>
              <option value="cloud">{strings.aiModeCloud}</option>
            </select>
          </div>
          <div className="field-row">
            <label htmlFor="translate-override">
              {strings.translateOverride}
            </label>
            <select
              id="translate-override"
              value={aiSettings.translateOverride}
              onChange={(event) =>
                updateAiSettings({
                  translateOverride: event.target.value as StageOverride,
                })
              }
            >
              <option value="inherit">{strings.overrideInherit}</option>
              <option value="browser">{strings.aiModeBrowser}</option>
              <option value="local">{strings.aiModeLocal}</option>
              <option value="cloud">{strings.aiModeCloud}</option>
            </select>
          </div>
        </div>
      </details>
    </div>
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
    .sort((a, b) => {
      if (a.live !== b.live) return a.live ? -1 : 1;
      if (a.isHost !== b.isHost) return a.isHost ? -1 : 1;
      return b.lastActivityAt - a.lastActivityAt;
    });

  const hostedRoomsList = (
    <div className="hosted-rooms-list">
      {hostedRooms.map((room) => {
        const isPreset = (PRESET_ROOMS as readonly string[]).includes(
          room.roomId,
        );
        const isCurrent = authSession?.roomId === room.roomId;
        const activeTime = formatActivityTime(room.lastActivityAt);
        return (
          <div key={room.roomId} className="hosted-room-row">
            <div className="hosted-room-info">
              <div className="hosted-room-title">
                <strong>/{room.roomId}</strong>
                {isPreset ? (
                  <span className="hosted-room-label">
                    {
                      strings.presetRoomLabels[
                        room.roomId as (typeof PRESET_ROOMS)[number]
                      ]
                    }
                  </span>
                ) : null}
                {isCurrent ? (
                  <span className="pill-meta">{strings.roomCurrent}</span>
                ) : null}
              </div>
              <div className="hosted-room-meta">
                <span
                  className={
                    room.live
                      ? "status-badge badge-live"
                      : "status-badge badge-idle"
                  }
                >
                  {room.live ? strings.liveBadge : strings.waitingBadge}
                </span>
                <span>{strings.listenersCount(room.listenerCount)}</span>
                {room.segmentCount > 0 ? (
                  <span>{strings.segmentsCount(room.segmentCount)}</span>
                ) : null}
                {activeTime ? <span>{activeTime}</span> : null}
                <span>
                  {room.isHost
                    ? strings.roomUnlocked
                    : strings.roomPasscodeRequired}
                </span>
              </div>
            </div>
            <div className="hosted-room-actions">
              {!isCurrent ? (
                <button
                  type="button"
                  className="btn-chip"
                  disabled={deletingRoomId === room.roomId}
                  onClick={() => handleRejoinRoom(room)}
                >
                  {strings.rejoinRoom}
                </button>
              ) : null}
              {room.isHost ? (
                <button
                  type="button"
                  className="btn-chip btn-chip-danger"
                  disabled={deletingRoomId === room.roomId}
                  onClick={() => void handleDeleteRoom(room.roomId)}
                >
                  {strings.deleteShort}
                </button>
              ) : null}
            </div>
          </div>
        );
      })}
    </div>
  );

  return (
    <main
      className={
        live ? "page-shell host-shell-live" : "page-shell host-shell-setup"
      }
    >
      <div className="room-header no-print">
        <div className="room-title-group">
          <div>
            <span className="eyebrow">{strings.hostConsoleTitle}</span>
            <h1 className="room-code-title">/{activeRoomId}</h1>
          </div>
        </div>
        <div className="room-badges">
          <span className={badgeClass}>{badgeText}</span>
          {authSession ? (
            <span className="pill-meta">
              {strings.listenersCount(listenerCount)}
            </span>
          ) : null}
          <button
            type="button"
            className="btn-secondary"
            onClick={() => setShowQr(true)}
          >
            {strings.shareRoom}
          </button>
          {live ? (
            <button
              type="button"
              className="btn-danger"
              onClick={handleEndService}
            >
              {strings.endService}
            </button>
          ) : null}
        </div>
      </div>

      {authSession && connState === "reconnecting" ? (
        <div className="banner-warn no-print">{strings.offlineError}</div>
      ) : null}
      {fallbackNotice ? (
        <div className="banner-warn banner-with-actions no-print">
          <span>
            {strings.fallbackNotice(
              fallbackNotice.stage,
              fallbackNotice.from,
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
      {error ? <div className="banner-error no-print">{error}</div> : null}

      {!live ? (
        <div className="host-setup-stack no-print">
          {hostedRooms.length > 0 ? (
            <section className="card-surface section-card">
              <div className="section-header-row">
                <h2>{strings.hostedRoomsTitle}</h2>
                <button
                  type="button"
                  className="btn-chip"
                  disabled={loadingRooms}
                  onClick={() => void refreshRoomStatuses()}
                >
                  {strings.refreshRooms}
                </button>
              </div>
              {hostedRoomsList}
            </section>
          ) : null}

          <section className="card-surface section-card">
            <h2>{strings.hostSessionTitle}</h2>
            <form
              className="host-session-form"
              onSubmit={(event) => void handleStartService(event)}
            >
              <div className="preset-chips">
                {PRESET_ROOMS.map((presetId) => (
                  <button
                    key={presetId}
                    type="button"
                    className={
                      normalizedRoomInput === presetId
                        ? "btn-chip preset-chip-active"
                        : "btn-chip"
                    }
                    aria-pressed={normalizedRoomInput === presetId}
                    onClick={() => handleRoomInputChange(presetId)}
                  >
                    {strings.presetRoomLabels[presetId]}
                  </button>
                ))}
              </div>

              <div className="field-row">
                <label htmlFor="host-room">{strings.hostRoomLabel}</label>
                <div className="input-with-btn">
                  <input
                    id="host-room"
                    type="text"
                    value={roomInput}
                    onChange={(event) =>
                      handleRoomInputChange(event.target.value)
                    }
                    placeholder={DEFAULT_ROOM_ID}
                    autoCapitalize="none"
                    autoCorrect="off"
                  />
                  <button
                    type="button"
                    className="btn-chip"
                    onClick={() => handleRoomInputChange(generateRoomId())}
                  >
                    {strings.randomRoomButton}
                  </button>
                </div>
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

              <div className="host-session-actions">
                <button
                  type="submit"
                  className="btn-primary host-start-btn"
                  disabled={claiming || deletingRoomId === normalizedRoomInput}
                >
                  {isSelectedHostedOther
                    ? strings.rejoinRoomButton
                    : strings.startService}
                </button>
                {normalizedRoomInput &&
                (isSelectedUnlocked || isSelectedHostedOther) ? (
                  <button
                    type="button"
                    className="btn-secondary btn-chip-danger"
                    disabled={
                      claiming || deletingRoomId === normalizedRoomInput
                    }
                    onClick={() =>
                      void handleDeleteRoom(
                        normalizedRoomInput,
                        isSelectedHostedOther,
                      )
                    }
                  >
                    {strings.deleteRoom}
                  </button>
                ) : null}
              </div>
            </form>
          </section>

          <section className="card-surface section-card">
            <h2>{strings.hostAudioAiTitle}</h2>
            {audioAiFields}
          </section>
        </div>
      ) : (
        <div className="host-live-grid no-print">
          <div className="host-live-controls">
            <section className="card-surface section-card">
              <h2>{strings.hostBroadcastTitle}</h2>
              <div className="mic-control-row">
                <button
                  type="button"
                  className={micActive ? "btn-danger" : "btn-primary"}
                  onClick={() => (micActive ? stopMic(true) : void startMic())}
                >
                  {micActive ? `⏹ ${strings.stopMic}` : `● ${strings.startMic}`}
                </button>
                <div className="meter-track" aria-label="Microphone level">
                  <div
                    className="meter-fill"
                    style={{ width: `${Math.round(micLevel * 100)}%` }}
                  />
                </div>
              </div>

              <div className="field-row">
                <span className="field-label">{strings.direction}</span>
                {directionControl}
              </div>
            </section>

            <section className="card-surface section-card">
              <h2>{strings.hostComposerTitle}</h2>
              <form
                className="text-composer-stack"
                onSubmit={(e) => void handleSendText(e)}
              >
                <input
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
            </section>

            <details className="card-surface section-drawer">
              <summary>
                <span className="drawer-summary-title">
                  {strings.hostAudioAiTitle}
                </span>
                <span className="drawer-summary-meta">{audioAiSummary}</span>
              </summary>
              <div className="drawer-body">{audioAiFields}</div>
            </details>

            {hostedRooms.length > 0 ? (
              <details className="card-surface section-drawer">
                <summary>
                  <span className="drawer-summary-title">
                    {strings.hostedRoomsTitle}
                  </span>
                  <span className="drawer-summary-meta">
                    {hostedRooms.length}
                  </span>
                </summary>
                <div className="drawer-body">
                  {hostedRoomsList}
                  <button
                    type="button"
                    className="btn-chip"
                    disabled={loadingRooms}
                    onClick={() => void refreshRoomStatuses()}
                  >
                    {strings.refreshRooms}
                  </button>
                </div>
              </details>
            ) : null}
          </div>

          <div className="host-live-feed">
            <TranscriptFeed
              roomId={activeRoomId}
              segments={segments}
              interim={interim}
              bilingual
              fontScale={1.05}
              strings={strings}
              onClear={handleClearTranscript}
            />
          </div>
        </div>
      )}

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
              <h2 id="qr-title">{strings.appName}</h2>
              <button
                type="button"
                className="icon-btn no-print"
                aria-label={strings.close}
                onClick={() => setShowQr(false)}
              >
                <svg
                  width="18"
                  height="18"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.8"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <path d="M18 6 6 18M6 6l12 12" />
                </svg>
              </button>
            </div>
            <div className="modal-body modal-qr-body">
              <p className="qr-room-label">/{activeRoomId}</p>
              <div className="qr-frame">
                <QrCode value={listenerUrl} size={240} label={listenerUrl} />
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
    </main>
  );
}
