import { useEffect, useRef, useState } from "react";
import {
  type Direction,
  type TranscriptSegment,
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
  roomId: string;
  hostTokenHash: string;
  strings: Strings;
  onBackHome: () => void;
}

export function HostView({
  roomId,
  hostTokenHash,
  strings,
  onBackHome,
}: HostViewProps) {
  const [connState, setConnState] = useState<ConnectionState>("connecting");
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
  const [direction, setDirection] = useState<Direction>("en-ko");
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

  directionRef.current = direction;
  whisperModelRef.current = whisperModel;

  const listenerUrl = `${location.origin}/r/${roomId}`;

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
    const client = new RoomClient({
      roomId,
      role: "host",
      hostTokenHash,
      onStateChange: setConnState,
      onMessage: (msg) => {
        switch (msg.type) {
          case "snapshot":
            setListenerCount(msg.listenerCount);
            setSegments(msg.segments);
            break;
          case "segment":
            setInterim(null);
            setSegments((prev) =>
              prev.some((seg) => seg.id === msg.segment.id)
                ? prev
                : [...prev, msg.segment].slice(-200),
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
      vadRef.current?.stop();
      webSpeechRef.current?.stop();
      client.close();
      roomClientRef.current = null;
    };
  }, [roomId, hostTokenHash]);

  useEffect(() => {
    return aiClient.onProgress((event) => {
      const label = event.task === "stt" ? "Whisper" : "NLLB-200";
      setPreloadStatus(`${label}: ${Math.round(event.progress)}%`);
    });
  }, []);

  function enqueueFinalText(rawText: string): void {
    const text = rawText.trim();
    if (!text) return;
    queueRef.current = queueRef.current
      .then(async () => {
        const { srcLang, tgtLang } = resolveDirection(
          directionRef.current,
          text,
        );
        const { text: translatedText, backend } = await translator.translate(
          text,
          srcLang,
          tgtLang,
        );
        setTranslatorBackend(backend);
        roomClientRef.current?.send({
          type: "publish",
          id: crypto.randomUUID(),
          srcLang,
          tgtLang,
          sourceText: text,
          translatedText,
          ts: Date.now(),
        });
      })
      .catch((err: unknown) => {
        setError(err instanceof Error ? err.message : String(err));
      });
  }

  async function handlePreloadModels(): Promise<void> {
    setError(null);
    setPreloadStatus(strings.downloading);
    try {
      await aiClient.loadStt(whisperModel);
      const backend = await translator.preload((percent) => {
        setPreloadStatus(`Translator: ${percent}%`);
      });
      setTranslatorBackend(backend);
      setModelsReady(true);
      setPreloadStatus(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setPreloadStatus(null);
    }
  }

  async function startMic(): Promise<void> {
    setError(null);
    if (sttEngine === "webspeech") {
      if (!isWebSpeechSupported()) {
        setError(strings.hostErrorWebSpeech);
        return;
      }
      const speech = new WebSpeechCapture();
      webSpeechRef.current = speech;
      speech.start({
        direction: directionRef.current,
        onInterim: (text) => {
          const { srcLang, tgtLang } = resolveDirection(
            directionRef.current,
            text,
          );
          const caption: InterimCaption = {
            srcLang,
            tgtLang,
            sourceText: text,
            translatedText: "",
          };
          setInterim(caption);
          roomClientRef.current?.send({ type: "interim", ...caption });
        },
        onFinal: (text) => enqueueFinalText(text),
        onError: (message) => setError(`Speech: ${message}`),
      });
      setMicActive(true);
      return;
    }

    try {
      const capture = new VadAudioCapture();
      vadRef.current = capture;
      await capture.start({
        deviceId: selectedDeviceId || undefined,
        onLevel: setMicLevel,
        onInterim: (audio) => {
          if (interimBusyRef.current) return;
          interimBusyRef.current = true;
          void aiClient
            .transcribe(whisperModelRef.current, audio, directionRef.current)
            .then(({ text }) => {
              if (!text) return;
              const { srcLang, tgtLang } = resolveDirection(
                directionRef.current,
                text,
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
              const { text } = await aiClient.transcribe(
                whisperModelRef.current,
                audio,
                directionRef.current,
              );
              if (!text) return;
              const { srcLang, tgtLang } = resolveDirection(
                directionRef.current,
                text,
              );
              const { text: translatedText, backend } =
                await translator.translate(text, srcLang, tgtLang);
              setTranslatorBackend(backend);
              roomClientRef.current?.send({
                type: "publish",
                id: crypto.randomUUID(),
                srcLang,
                tgtLang,
                sourceText: text,
                translatedText,
                ts: Date.now(),
              });
            })
            .catch((err: unknown) => {
              setError(err instanceof Error ? err.message : String(err));
            });
        },
      });
      // Re-enumerate devices after permission grant so USB mixer labels appear.
      void listAudioInputs().then(setDevices);
      setMicActive(true);
    } catch {
      setError(strings.hostErrorNoMic);
    }
  }

  function stopMic(): void {
    vadRef.current?.stop();
    vadRef.current = null;
    webSpeechRef.current?.stop();
    webSpeechRef.current = null;
    setMicActive(false);
    setMicLevel(0);
  }

  function flipDirection(): void {
    setDirection((prev) => (prev === "ko-en" ? "en-ko" : "ko-en"));
  }

  async function handleSendText(event: React.FormEvent): Promise<void> {
    event.preventDefault();
    const text = textInput.trim();
    if (!text || sendingText) return;
    setSendingText(true);
    setTextInput("");
    setError(null);
    try {
      enqueueFinalText(text);
      await queueRef.current;
    } finally {
      setSendingText(false);
    }
  }

  async function handleCopyLink(): Promise<void> {
    try {
      await navigator.clipboard.writeText(listenerUrl);
      setCopiedLink(true);
      window.setTimeout(() => setCopiedLink(false), 1800);
    } catch {
      // Ignore clipboard errors.
    }
  }

  return (
    <main className="page-shell host-shell">
      <div className="room-header">
        <div className="room-title-group">
          <button type="button" className="btn-link" onClick={onBackHome}>
            ← {strings.backHome}
          </button>
          <div>
            <span className="eyebrow">{strings.hostConsoleTitle}</span>
            <h1 className="room-code-title">/{roomId}</h1>
          </div>
        </div>
        <div className="room-badges">
          <span
            className={
              connState === "connected"
                ? "status-badge badge-live"
                : "status-badge badge-warn"
            }
          >
            {connState === "connected"
              ? strings.liveBadge
              : strings.reconnectingBadge}
          </span>
          <span className="pill-meta">
            {strings.listenersCount(listenerCount)}
          </span>
          <button
            type="button"
            className="btn-secondary"
            onClick={() => setShowQr(true)}
          >
            {strings.shareRoom}
          </button>
        </div>
      </div>

      {error ? <div className="banner-error">{error}</div> : null}

      <section className="host-panel">
        <div className="host-row">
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

          <div className="segmented">
            <button
              type="button"
              className={
                direction === "en-ko" ? "seg-btn seg-active" : "seg-btn"
              }
              onClick={() => setDirection("en-ko")}
            >
              {strings.dirEnKo}
            </button>
            <button
              type="button"
              className={
                direction === "ko-en" ? "seg-btn seg-active" : "seg-btn"
              }
              onClick={() => setDirection("ko-en")}
            >
              {strings.dirKoEn}
            </button>
            <button
              type="button"
              className={
                direction === "auto" ? "seg-btn seg-active" : "seg-btn"
              }
              onClick={() => setDirection("auto")}
            >
              {strings.dirAuto}
            </button>
          </div>

          <button type="button" className="btn-chip" onClick={flipDirection}>
            ⇄ {strings.flipDirection}
          </button>
        </div>

        <div className="host-grid">
          <div className="field-row">
            <label htmlFor="mic-select">{strings.micLabel}</label>
            <select
              id="mic-select"
              value={selectedDeviceId}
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
              onChange={(event) =>
                setSttEngine(event.target.value as SttEngine)
              }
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
                onChange={(event) =>
                  setWhisperModel(event.target.value as WhisperModelId)
                }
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
        </div>

        <div className="host-row host-actions-bar">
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
          {translatorBackend ? (
            <span className="pill-meta">
              {strings.translatorEngine}:{" "}
              {translatorBackend === "chrome-builtin"
                ? "Chrome Built-in"
                : "NLLB-200"}
            </span>
          ) : null}
          <div className="spacer" />
          <button
            type="button"
            className="btn-chip"
            onClick={() => roomClientRef.current?.send({ type: "clear" })}
          >
            {strings.clearTranscript}
          </button>
          <button
            type="button"
            className="btn-chip"
            onClick={() => {
              stopMic();
              roomClientRef.current?.send({ type: "end" });
            }}
          >
            {strings.endService}
          </button>
        </div>

        <form
          className="text-composer"
          onSubmit={(e) => void handleSendText(e)}
        >
          <input
            type="text"
            value={textInput}
            onChange={(event) => setTextInput(event.target.value)}
            placeholder={strings.textInputPlaceholder}
            maxLength={2000}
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

      <TranscriptFeed
        roomId={roomId}
        segments={segments}
        interim={interim}
        bilingual
        fontScale={1.05}
        strings={strings}
      />

      {showQr ? (
        <div className="modal-backdrop" onClick={() => setShowQr(false)}>
          <div
            className="modal-card printable-qr"
            onClick={(event) => event.stopPropagation()}
          >
            <h2>{strings.appName}</h2>
            <p className="qr-room-label">/{roomId}</p>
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
              <button
                type="button"
                className="btn-chip"
                onClick={() => setShowQr(false)}
              >
                {strings.close}
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </main>
  );
}
