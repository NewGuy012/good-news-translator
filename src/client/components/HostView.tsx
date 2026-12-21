import { useEffect, useRef, useState } from "react";
import {
  DEFAULT_DIRECTION,
  DEFAULT_ROOM_ID,
  MAX_PASSCODE_LENGTH,
  MAX_SEGMENTS,
  MAX_TEXT_LENGTH,
  PRESET_ROOMS,
  type Direction,
  type TranscriptSegment,
  generateRoomId,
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
} from "../lib/audio-capture.ts";
import type { Strings } from "../lib/i18n.ts";
import { type ConnectionState, RoomClient } from "../lib/room-client.ts";
import { type TranslatorBackend, translator } from "../lib/translator.ts";
import type { WhisperModelId } from "../workers/ai.worker.ts";
import { QrCode } from "./QrCode.tsx";
import { type InterimCaption, TranscriptFeed } from "./TranscriptFeed.tsx";

type SttEngine = "whisper" | "webspeech";

interface HostViewProps {
  initialRoomId: string;
  strings: Strings;
  onRoomChange: (roomId: string) => void;
}

interface AuthSession {
  roomId: string;
  tokenHash: string;
}

function tokenStorageKey(roomId: string): string {
  return `gnt-host-token:${roomId}`;
}

function readStoredToken(roomId: string): string | null {
  try {
    return sessionStorage.getItem(tokenStorageKey(roomId));
  } catch {
    return null;
  }
}

function saveStoredToken(roomId: string, tokenHash: string): void {
  try {
    sessionStorage.setItem(tokenStorageKey(roomId), tokenHash);
  } catch {
    // Ignore sessionStorage restrictions.
  }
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

  const [devices, setDevices] = useState<AudioInputDevice[]>([]);
  const [selectedDeviceId, setSelectedDeviceId] = useState("");
  const [micActive, setMicActive] = useState(false);
  const [micLevel, setMicLevel] = useState(0);

  const [sttEngine, setSttEngine] = useState<SttEngine>("whisper");
  const [whisperModel, setWhisperModel] = useState<WhisperModelId>(
    "onnx-community/whisper-base",
  );
  const [direction, setDirection] = useState<Direction>(DEFAULT_DIRECTION);
  const [textInput, setTextInput] = useState("");
  const [sendingText, setSendingText] = useState(false);

  const [modelsReady, setModelsReady] = useState(false);
  const [preloadStatus, setPreloadStatus] = useState<string | null>(null);
  const [translatorBackend, setTranslatorBackend] =
    useState<TranslatorBackend | null>(null);

  const [showQr, setShowQr] = useState(false);
  const [copiedLink, setCopiedLink] = useState(false);

  const roomClientRef = useRef<RoomClient | null>(null);
  const vadRef = useRef<VadAudioCapture | null>(null);
  const webSpeechRef = useRef<WebSpeechCapture | null>(null);
  const directionRef = useRef<Direction>(direction);
  const whisperModelRef = useRef<WhisperModelId>(whisperModel);
  const queueRef = useRef<Promise<void>>(Promise.resolve());
  const interimBusyRef = useRef(false);
  const pendingStartRef = useRef(false);
  const startingMicRef = useRef(false);
  const micGenRef = useRef(0);
  const copyTimerRef = useRef<number | null>(null);

  directionRef.current = direction;
  whisperModelRef.current = whisperModel;

  const normalizedRoomInput = normalizeRoomId(roomInput);
  const activeRoomId =
    authSession?.roomId ?? normalizedRoomInput ?? DEFAULT_ROOM_ID;
  const listenerUrl = `${location.origin}/r/${activeRoomId}`;

  useEffect(() => {
    const refreshDevices = () => {
      void listAudioInputs().then(setDevices);
    };
    refreshDevices();
    navigator.mediaDevices?.addEventListener("devicechange", refreshDevices);
    return () => {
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
      onMessage: (msg) => {
        switch (msg.type) {
          case "snapshot":
            setLive(msg.live);
            setListenerCount(msg.listenerCount);
            setSegments(msg.segments);
            break;
          case "status":
            setLive(msg.live);
            if (!msg.live) {
              stopMic();
              setInterim(null);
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
      const label = event.task === "stt" ? "Whisper" : "NLLB-200";
      setPreloadStatus(`${label}: ${Math.round(event.progress)}%`);
    });
  }, []);

  async function translateAndPublish(
    rawText: string,
    expectedMicGen?: number,
  ): Promise<boolean> {
    const text = rawText.trim().slice(0, MAX_TEXT_LENGTH);
    if (!text) return false;
    const { srcLang, tgtLang } = resolveDirection(directionRef.current);
    const { text: translatedText, backend } = await translator.translate(
      text,
      srcLang,
      tgtLang,
    );
    if (expectedMicGen !== undefined && expectedMicGen !== micGenRef.current) {
      return false;
    }
    setTranslatorBackend(backend);
    const sent =
      roomClientRef.current?.send({
        type: "publish",
        id: crypto.randomUUID(),
        srcLang,
        tgtLang,
        sourceText: text,
        translatedText: translatedText.slice(0, MAX_TEXT_LENGTH),
        ts: Date.now(),
      }) ?? false;
    if (!sent) {
      setError(strings.offlineError);
    }
    return sent;
  }

  async function handlePreloadModels(): Promise<void> {
    setError(null);
    setPreloadStatus(strings.downloading);
    try {
      await aiClient.loadStt(whisperModel);
      const backend = await translator.preload((percent) => {
        setPreloadStatus(`Translator: ${percent}%`);
      }, directionRef.current);
      setTranslatorBackend(backend);
      setModelsReady(true);
      setPreloadStatus(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setPreloadStatus(null);
    }
  }

  async function startMic(): Promise<void> {
    if (startingMicRef.current || micActive) return;
    startingMicRef.current = true;
    const gen = ++micGenRef.current;
    setError(null);
    if (sttEngine === "webspeech") {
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
            const caption: InterimCaption = {
              srcLang,
              tgtLang,
              sourceText: text,
              translatedText: "",
            };
            setInterim(caption);
            roomClientRef.current?.send({ type: "interim", ...caption });
          },
          onFinal: (text) => {
            queueRef.current = queueRef.current
              .then(async () => {
                if (gen !== micGenRef.current) return;
                await translateAndPublish(text, gen);
              })
              .catch((err: unknown) => {
                setError(err instanceof Error ? err.message : String(err));
              });
          },
          onError: (message) => setError(`Speech: ${message}`),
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
      const capture = new VadAudioCapture();
      vadRef.current = capture;
      await capture.start({
        deviceId: selectedDeviceId || undefined,
        onLevel: setMicLevel,
        onInterim: (audio) => {
          if (interimBusyRef.current || gen !== micGenRef.current) return;
          interimBusyRef.current = true;
          void aiClient
            .transcribe(whisperModelRef.current, audio, directionRef.current)
            .then(({ text }) => {
              if (!text || gen !== micGenRef.current) return;
              const { srcLang, tgtLang } = resolveDirection(
                directionRef.current,
              );
              const caption: InterimCaption = {
                srcLang,
                tgtLang,
                sourceText: text,
                translatedText: "",
              };
              setInterim(caption);
              roomClientRef.current?.send({ type: "interim", ...caption });
            })
            .catch(() => {
              // Skip transient interim errors without interrupting live speech.
            })
            .finally(() => {
              interimBusyRef.current = false;
            });
        },
        onUtterance: (audio) => {
          queueRef.current = queueRef.current
            .then(async () => {
              if (gen !== micGenRef.current) return;
              const { text } = await aiClient.transcribe(
                whisperModelRef.current,
                audio,
                directionRef.current,
              );
              if (!text || gen !== micGenRef.current) return;
              await translateAndPublish(text, gen);
            })
            .catch((err: unknown) => {
              setError(err instanceof Error ? err.message : String(err));
            });
        },
      });
      if (gen !== micGenRef.current) return;
      // Re-enumerate devices after permission grant so USB mixer labels appear.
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

  function stopMic(): void {
    micGenRef.current += 1;
    vadRef.current?.stop();
    vadRef.current = null;
    webSpeechRef.current?.stop();
    webSpeechRef.current = null;
    setMicActive(false);
    setMicLevel(0);
  }

  async function handleSendText(event: React.FormEvent): Promise<void> {
    event.preventDefault();
    const text = textInput.trim();
    if (!text || sendingText) return;
    setSendingText(true);
    setError(null);
    try {
      let sent = false;
      const task = queueRef.current.then(async () => {
        sent = await translateAndPublish(text);
      });
      queueRef.current = task.catch((err: unknown) => {
        setError(err instanceof Error ? err.message : String(err));
      });
      await task;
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
        return;
      }
      saveStoredToken(data.roomId, data.tokenHash);
      setRoomInput(data.roomId);
      setPasscode("");
      pendingStartRef.current = true;
      setAuthSession({ roomId: data.roomId, tokenHash: data.tokenHash });
      onRoomChange(data.roomId);
    } catch {
      setError(strings.passcodeMismatch);
    } finally {
      setClaiming(false);
    }
  }

  function handleEndService(): void {
    if (!window.confirm(strings.confirmEndService)) return;
    pendingStartRef.current = false;
    stopMic();
    setInterim(null);
    roomClientRef.current?.send({ type: "end" });
  }

  function handleClearTranscript(): void {
    if (!window.confirm(strings.confirmClearTranscript)) return;
    roomClientRef.current?.send({ type: "clear" });
  }

  function handleRoomInputChange(value: string): void {
    setRoomInput(value);
    const normalized = normalizeRoomId(value);
    if (authSession && normalized !== authSession.roomId && !live) {
      pendingStartRef.current = false;
      setAuthSession(null);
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

  const activeMicLabel =
    devices.find((device) => device.deviceId === selectedDeviceId)?.label ||
    strings.defaultMic;
  const sttShortLabel =
    sttEngine === "whisper"
      ? whisperModel.endsWith("tiny")
        ? "Whisper Tiny"
        : "Whisper Base"
      : "Web Speech";
  const backendEngineName = translatorBackend
    ? translatorBackend === "chrome-builtin"
      ? "Chrome Built-in"
      : "NLLB-200"
    : null;
  const backendLabel =
    backendEngineName ?? (modelsReady ? strings.modelsReady : null);
  const audioAiSummary = [activeMicLabel, sttShortLabel, backendLabel]
    .filter(Boolean)
    .join(" · ");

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

      <div className="field-row">
        <label htmlFor="stt-select">{strings.sttEngine}</label>
        <select
          id="stt-select"
          value={sttEngine}
          disabled={micActive}
          onChange={(event) => setSttEngine(event.target.value as SttEngine)}
        >
          <option value="whisper">{strings.sttWhisper}</option>
          <option value="webspeech">{strings.sttWebSpeech}</option>
        </select>
      </div>

      {sttEngine === "whisper" ? (
        <div className="field-row">
          <label htmlFor="model-select">{strings.whisperModel}</label>
          <select
            id="model-select"
            value={whisperModel}
            disabled={micActive}
            onChange={(event) => {
              const next = event.target.value as WhisperModelId;
              setWhisperModel(next);
              setModelsReady(false);
            }}
          >
            <option value="onnx-community/whisper-base">
              Whisper Base (~150 MB)
            </option>
            <option value="onnx-community/whisper-tiny">
              Whisper Tiny (~75 MB)
            </option>
          </select>
        </div>
      ) : null}

      <div className="preload-row">
        <button
          type="button"
          className="btn-secondary"
          onClick={() => void handlePreloadModels()}
          disabled={preloadStatus !== null}
        >
          {preloadStatus ??
            (modelsReady ? `✓ ${strings.modelsReady}` : strings.preloadModels)}
        </button>
        {backendEngineName ? (
          <span className="pill-meta">
            {strings.translatorEngine}: {backendEngineName}
          </span>
        ) : null}
      </div>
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
      {error ? <div className="banner-error no-print">{error}</div> : null}

      {!live ? (
        <div className="host-setup-stack no-print">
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
                  id="host-passcode"
                  type="password"
                  value={passcode}
                  maxLength={MAX_PASSCODE_LENGTH}
                  onChange={(event) => setPasscode(event.target.value)}
                  placeholder={
                    authSession && authSession.roomId === normalizedRoomInput
                      ? strings.passcodeUnlockedPlaceholder
                      : strings.hostPasscodePlaceholder
                  }
                  autoComplete="current-password"
                />
              </div>

              <button
                type="submit"
                className="btn-primary host-start-btn"
                disabled={claiming}
              >
                {strings.startService}
              </button>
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
                  onClick={() => (micActive ? stopMic() : void startMic())}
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
                <div className="segmented dir-switch">
                  <button
                    type="button"
                    className={
                      direction === "ko-en" ? "seg-btn seg-active" : "seg-btn"
                    }
                    aria-pressed={direction === "ko-en"}
                    onClick={() => setDirection("ko-en")}
                  >
                    {strings.dirKoEn}
                  </button>
                  <button
                    type="button"
                    className={
                      direction === "en-ko" ? "seg-btn seg-active" : "seg-btn"
                    }
                    aria-pressed={direction === "en-ko"}
                    onClick={() => setDirection("en-ko")}
                  >
                    {strings.dirEnKo}
                  </button>
                </div>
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
