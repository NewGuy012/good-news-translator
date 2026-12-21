import { useEffect, useRef, useState } from "react";
import {
  MAX_SEGMENTS,
  PRESET_ROOMS,
  type PresetRoomId,
  type TranscriptSegment,
} from "../../shared/protocol.ts";
import { aiClient } from "../lib/ai-client.ts";
import type { Strings } from "../lib/i18n.ts";
import { type ConnectionState, RoomClient } from "../lib/room-client.ts";
import { TtsPlayer, type TtsEngine, listNativeVoices } from "../lib/tts.ts";
import { WakeLockController } from "../lib/wake-lock.ts";
import type { NeuralVoiceId } from "../workers/ai.worker.ts";
import { type InterimCaption, TranscriptFeed } from "./TranscriptFeed.tsx";

interface ListenerViewProps {
  roomId: string;
  strings: Strings;
}

export function ListenerView({ roomId, strings }: ListenerViewProps) {
  const [connState, setConnState] = useState<ConnectionState>("connecting");
  const [live, setLive] = useState(false);
  const [listenerCount, setListenerCount] = useState(0);
  const [segments, setSegments] = useState<TranscriptSegment[]>([]);
  const [interim, setInterim] = useState<InterimCaption | null>(null);

  const [audioEnabled, setAudioEnabled] = useState(false);
  const [wakeLocked, setWakeLocked] = useState(false);
  const [bilingual, setBilingual] = useState(true);
  const [fontScale, setFontScale] = useState(1.1);

  const [ttsEngine, setTtsEngine] = useState<TtsEngine>("native");
  const [nativeVoices, setNativeVoices] = useState<SpeechSynthesisVoice[]>([]);
  const [nativeVoiceUri, setNativeVoiceUri] = useState<string>("");
  const [neuralVoice, setNeuralVoice] = useState<NeuralVoiceId>("F1");
  const [neuralReady, setNeuralReady] = useState(false);
  const [neuralProgress, setNeuralProgress] = useState<number | null>(null);
  const [neuralError, setNeuralError] = useState<string | null>(null);
  const [speed, setSpeed] = useState(1);
  const [skippedCount, setSkippedCount] = useState(0);

  const ttsRef = useRef<TtsPlayer | null>(null);
  const wakeLockRef = useRef<WakeLockController | null>(null);
  const seenIdsRef = useRef(new Set<string>());

  useEffect(() => {
    const refreshVoices = () => setNativeVoices(listNativeVoices());
    refreshVoices();
    if ("speechSynthesis" in window) {
      window.speechSynthesis.addEventListener("voiceschanged", refreshVoices);
      return () => {
        window.speechSynthesis.removeEventListener(
          "voiceschanged",
          refreshVoices,
        );
      };
    }
    return undefined;
  }, []);

  useEffect(() => {
    const tts = new TtsPlayer((count) => setSkippedCount(count));
    const wakeLock = new WakeLockController(setWakeLocked);
    ttsRef.current = tts;
    wakeLockRef.current = wakeLock;
    return () => {
      tts.dispose();
      void wakeLock.setActive(false);
    };
  }, []);

  useEffect(() => {
    ttsRef.current?.configure({
      enabled: audioEnabled,
      engine: ttsEngine,
      speed,
      nativeVoiceUri: nativeVoiceUri || null,
      neuralVoice,
    });
  }, [audioEnabled, ttsEngine, speed, nativeVoiceUri, neuralVoice]);

  useEffect(() => {
    seenIdsRef.current.clear();
    setLive(false);
    setListenerCount(0);
    setSegments([]);
    setInterim(null);
    setSkippedCount(0);
    ttsRef.current?.stop();
    const client = new RoomClient({
      roomId,
      role: "listener",
      onStateChange: setConnState,
      onMessage: (msg) => {
        switch (msg.type) {
          case "snapshot":
            setLive(msg.live);
            setListenerCount(msg.listenerCount);
            setSegments(msg.segments);
            seenIdsRef.current = new Set(msg.segments.map((seg) => seg.id));
            break;
          case "segment":
            setInterim(null);
            setLive(true);
            if (!seenIdsRef.current.has(msg.segment.id)) {
              seenIdsRef.current.add(msg.segment.id);
              setSegments((prev) =>
                [...prev, msg.segment].slice(-MAX_SEGMENTS),
              );
              ttsRef.current?.enqueue({
                text: msg.segment.translatedText || msg.segment.sourceText,
                lang: msg.segment.tgtLang,
              });
            }
            break;
          case "interim":
            setInterim({
              srcLang: msg.srcLang,
              tgtLang: msg.tgtLang,
              sourceText: msg.sourceText,
              translatedText: msg.translatedText,
            });
            break;
          case "presence":
            setListenerCount(msg.listenerCount);
            break;
          case "status":
            setLive(msg.live);
            if (!msg.live) setInterim(null);
            break;
          case "cleared":
            seenIdsRef.current.clear();
            setSegments([]);
            setInterim(null);
            break;
        }
      },
    });
    return () => client.close();
  }, [roomId]);

  useEffect(() => {
    return aiClient.onProgress((event) => {
      if (event.task !== "tts") return;
      setNeuralProgress(
        event.status === "ready" ? null : Math.round(event.progress),
      );
    });
  }, []);

  async function toggleAudio(): Promise<void> {
    const next = !audioEnabled;
    setAudioEnabled(next);
    if (next) {
      ttsRef.current?.unlockAudio();
    }
    await wakeLockRef.current?.setActive(next);
  }

  async function handleDownloadNeural(): Promise<void> {
    if (neuralProgress !== null) return;
    setNeuralError(null);
    setNeuralProgress(1);
    try {
      await aiClient.loadTts();
      setNeuralReady(true);
      setNeuralProgress(null);
      setTtsEngine("neural");
    } catch (error) {
      setNeuralError(
        error instanceof Error ? error.message : "Download failed.",
      );
      setNeuralProgress(null);
    }
  }

  const badgeText =
    connState === "connecting"
      ? strings.connectingBadge
      : connState === "reconnecting"
        ? strings.reconnectingBadge
        : live
          ? strings.liveBadge
          : strings.waitingBadge;

  const badgeClass =
    connState === "connecting" || connState === "reconnecting"
      ? "status-badge badge-warn"
      : live
        ? "status-badge badge-live"
        : "status-badge badge-idle";

  const roomEyebrow = (PRESET_ROOMS as readonly string[]).includes(roomId)
    ? strings.presetRoomLabels[roomId as PresetRoomId]
    : strings.listenerEyebrow;
  const settingsSummary = [
    bilingual ? strings.viewBilingual : strings.viewTranslatedOnly,
    `${Math.round(fontScale * 100)}%`,
    ttsEngine === "neural"
      ? strings.neuralVoiceShort
      : strings.deviceVoiceShort,
  ].join(" · ");

  return (
    <main className="page-shell listener-shell">
      <div className="room-header">
        <div className="room-title-group">
          <div>
            <span className="eyebrow">{roomEyebrow}</span>
            <h1 className="room-code-title">/{roomId}</h1>
          </div>
        </div>
        <div className="room-badges">
          <span className={badgeClass}>{badgeText}</span>
          {listenerCount > 0 ? (
            <span className="pill-meta">
              {strings.listenersCount(listenerCount)}
            </span>
          ) : null}
        </div>
      </div>

      {connState === "reconnecting" ? (
        <div className="banner-warn">{strings.offlineError}</div>
      ) : null}

      <section className="card-surface listener-audio-bar">
        <button
          type="button"
          className={audioEnabled ? "btn-primary btn-audio-on" : "btn-primary"}
          onClick={() => void toggleAudio()}
        >
          {audioEnabled
            ? `🔊 ${strings.listeningActive}`
            : `▶ ${strings.startListening}`}
        </button>

        <div className="listener-audio-meta">
          {!audioEnabled ? (
            <span className="hint-text">{strings.audioOffHint}</span>
          ) : null}
          {wakeLocked ? (
            <span className="pill-meta">● {strings.wakeLockActive}</span>
          ) : null}
          {skippedCount > 0 ? (
            <span className="pill-meta">
              {strings.catchUpSkipped(skippedCount)}
            </span>
          ) : null}
        </div>
      </section>

      <details className="card-surface section-drawer">
        <summary>
          <span className="drawer-summary-title">{strings.audioSettings}</span>
          <span className="drawer-summary-meta">{settingsSummary}</span>
        </summary>
        <div className="drawer-body">
          <div className="drawer-group">
            <h3>{strings.displaySectionTitle}</h3>

            <div className="field-row">
              <span className="field-label">{strings.readingModeLabel}</span>
              <div className="segmented dir-switch">
                <button
                  type="button"
                  className={bilingual ? "seg-btn seg-active" : "seg-btn"}
                  aria-pressed={bilingual}
                  onClick={() => setBilingual(true)}
                >
                  {strings.viewBilingual}
                </button>
                <button
                  type="button"
                  className={!bilingual ? "seg-btn seg-active" : "seg-btn"}
                  aria-pressed={!bilingual}
                  onClick={() => setBilingual(false)}
                >
                  {strings.viewTranslatedOnly}
                </button>
              </div>
            </div>

            <div className="field-row">
              <span className="field-label">{strings.textSizeLabel}</span>
              <div className="font-stepper">
                <button
                  type="button"
                  className="btn-chip"
                  aria-label="Decrease font size"
                  onClick={() =>
                    setFontScale((s) => Math.max(0.9, +(s - 0.1).toFixed(1)))
                  }
                >
                  A-
                </button>
                <span className="font-scale-value">
                  {Math.round(fontScale * 100)}%
                </span>
                <button
                  type="button"
                  className="btn-chip"
                  aria-label="Increase font size"
                  onClick={() =>
                    setFontScale((s) => Math.min(2.0, +(s + 0.1).toFixed(1)))
                  }
                >
                  A+
                </button>
              </div>
            </div>
          </div>

          <div className="drawer-group">
            <h3>{strings.voiceSectionTitle}</h3>

            <div className="field-row">
              <label htmlFor="tts-engine">{strings.ttsEngine}</label>
              <select
                id="tts-engine"
                value={ttsEngine}
                disabled={neuralProgress !== null}
                onChange={(event) => {
                  const value = event.target.value as TtsEngine;
                  if (value === "neural" && !neuralReady) {
                    void handleDownloadNeural();
                  } else {
                    setTtsEngine(value);
                  }
                }}
              >
                <option value="native">{strings.ttsNative}</option>
                <option value="neural">{strings.ttsNeural}</option>
              </select>
            </div>

            {ttsEngine === "native" ? (
              <div className="field-row">
                <label htmlFor="tts-voice">{strings.ttsVoice}</label>
                <select
                  id="tts-voice"
                  value={nativeVoiceUri}
                  onChange={(event) => setNativeVoiceUri(event.target.value)}
                >
                  <option value="">Auto</option>
                  {nativeVoices.map((voice) => (
                    <option key={voice.voiceURI} value={voice.voiceURI}>
                      {voice.name} ({voice.lang})
                    </option>
                  ))}
                </select>
              </div>
            ) : (
              <div className="field-row">
                <label htmlFor="neural-voice">{strings.ttsVoice}</label>
                <select
                  id="neural-voice"
                  value={neuralVoice}
                  onChange={(event) =>
                    setNeuralVoice(event.target.value as NeuralVoiceId)
                  }
                >
                  <option value="F1">Female (F1)</option>
                  <option value="M1">Male (M1)</option>
                </select>
              </div>
            )}

            <div className="field-row">
              <label htmlFor="tts-speed">
                {strings.ttsSpeed}: {speed.toFixed(2)}×
              </label>
              <input
                id="tts-speed"
                type="range"
                min={0.75}
                max={1.5}
                step={0.05}
                value={speed}
                onChange={(event) => setSpeed(Number(event.target.value))}
              />
            </div>

            {!neuralReady ? (
              <div className="preload-row">
                <button
                  type="button"
                  className="btn-secondary"
                  onClick={() => void handleDownloadNeural()}
                  disabled={neuralProgress !== null}
                >
                  {neuralProgress !== null
                    ? `${strings.downloading} ${neuralProgress}%`
                    : strings.downloadNeural}
                </button>
                {neuralError ? (
                  <span className="error-text">{neuralError}</span>
                ) : null}
              </div>
            ) : null}
          </div>
        </div>
      </details>

      {!live && segments.length === 0 ? (
        <section className="waiting-card">
          <div className="waiting-pulse" aria-hidden="true" />
          <h2>{strings.waitingTitle}</h2>
          <p>{strings.waitingSubtitle}</p>
        </section>
      ) : (
        <TranscriptFeed
          roomId={roomId}
          segments={segments}
          interim={interim}
          bilingual={bilingual}
          fontScale={fontScale}
          strings={strings}
        />
      )}
    </main>
  );
}
