import { useEffect, useRef, useState } from "react";
import { parseAudioFrame } from "../../shared/audio-codec.ts";
import {
  MAX_SEGMENTS,
  PRESET_ROOMS,
  type PresetRoomId,
  type TranscriptSegment,
} from "../../shared/protocol.ts";
import type { Strings } from "../lib/i18n.ts";
import { type ConnectionState, RoomClient } from "../lib/room-client.ts";
import { TtsPlayer, type TtsMode, listNativeVoices } from "../lib/tts.ts";
import { WakeLockController } from "../lib/wake-lock.ts";
import { type InterimCaption, TranscriptFeed } from "./TranscriptFeed.tsx";

interface ListenerViewProps {
  roomId: string;
  strings: Strings;
}

interface ListenerPrefs {
  bilingual: boolean;
  fontScale: number;
  speed: number;
  ttsMode: TtsMode;
  nativeVoiceUri: string;
}

const PREFS_STORAGE_KEY = "gnt-listener-prefs-v1";
const DEFAULT_PREFS: ListenerPrefs = {
  bilingual: true,
  fontScale: 1.1,
  speed: 1,
  ttsMode: "broadcast",
  nativeVoiceUri: "",
};

function loadListenerPrefs(): ListenerPrefs {
  try {
    const raw = localStorage.getItem(PREFS_STORAGE_KEY);
    if (!raw) return DEFAULT_PREFS;
    const parsed = JSON.parse(raw) as Partial<ListenerPrefs>;
    return {
      bilingual: parsed.bilingual !== false,
      fontScale:
        typeof parsed.fontScale === "number" &&
        Number.isFinite(parsed.fontScale)
          ? Math.min(2.0, Math.max(0.9, parsed.fontScale))
          : DEFAULT_PREFS.fontScale,
      speed:
        typeof parsed.speed === "number" && Number.isFinite(parsed.speed)
          ? Math.min(1.5, Math.max(0.75, parsed.speed))
          : DEFAULT_PREFS.speed,
      ttsMode: parsed.ttsMode === "device" ? "device" : "broadcast",
      nativeVoiceUri:
        typeof parsed.nativeVoiceUri === "string" ? parsed.nativeVoiceUri : "",
    };
  } catch {
    return DEFAULT_PREFS;
  }
}

function saveListenerPrefs(prefs: ListenerPrefs): void {
  try {
    localStorage.setItem(PREFS_STORAGE_KEY, JSON.stringify(prefs));
  } catch {
    // Ignore storage write errors.
  }
}

export function ListenerView({ roomId, strings }: ListenerViewProps) {
  const [connState, setConnState] = useState<ConnectionState>("connecting");
  const [live, setLive] = useState(false);
  const [listenerCount, setListenerCount] = useState(0);
  const [segments, setSegments] = useState<TranscriptSegment[]>([]);
  const [interim, setInterim] = useState<InterimCaption | null>(null);

  const [initialPrefs] = useState<ListenerPrefs>(loadListenerPrefs);
  const [audioEnabled, setAudioEnabled] = useState(false);
  const [wakeLocked, setWakeLocked] = useState(false);
  const [bilingual, setBilingual] = useState(initialPrefs.bilingual);
  const [fontScale, setFontScale] = useState(initialPrefs.fontScale);
  const [ttsMode, setTtsMode] = useState<TtsMode>(initialPrefs.ttsMode);
  const [nativeVoices, setNativeVoices] = useState<SpeechSynthesisVoice[]>([]);
  const [nativeVoiceUri, setNativeVoiceUri] = useState(
    initialPrefs.nativeVoiceUri,
  );
  const [speed, setSpeed] = useState(initialPrefs.speed);
  const [skippedCount, setSkippedCount] = useState(0);

  const roomClientRef = useRef<RoomClient | null>(null);
  const ttsRef = useRef<TtsPlayer | null>(null);
  const wakeLockRef = useRef<WakeLockController | null>(null);
  const seenIdsRef = useRef(new Set<string>());
  const audioEnabledRef = useRef(audioEnabled);
  const ttsModeRef = useRef(ttsMode);
  audioEnabledRef.current = audioEnabled;
  ttsModeRef.current = ttsMode;

  useEffect(() => {
    saveListenerPrefs({ bilingual, fontScale, speed, ttsMode, nativeVoiceUri });
  }, [bilingual, fontScale, speed, ttsMode, nativeVoiceUri]);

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
      mode: ttsMode,
      speed,
      nativeVoiceUri: nativeVoiceUri || null,
    });
    roomClientRef.current?.send({
      type: "audio_sub",
      enabled: audioEnabled && ttsMode === "broadcast",
    });
  }, [audioEnabled, ttsMode, speed, nativeVoiceUri]);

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
      onStateChange: (state) => {
        setConnState(state);
        if (state === "connected") {
          client.send({
            type: "audio_sub",
            enabled:
              audioEnabledRef.current && ttsModeRef.current === "broadcast",
          });
        }
      },
      onBinary: (data) => {
        const clip = parseAudioFrame(data);
        if (!clip) return;
        ttsRef.current?.enqueueBroadcast(clip);
      },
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
              if (ttsModeRef.current === "device") {
                ttsRef.current?.enqueueText(
                  msg.segment.translatedText || msg.segment.sourceText,
                  msg.segment.tgtLang,
                );
              }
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
    roomClientRef.current = client;
    return () => {
      client.close();
      roomClientRef.current = null;
    };
  }, [roomId]);

  async function toggleAudio(): Promise<void> {
    const next = !audioEnabled;
    if (next) {
      ttsRef.current?.configure({
        enabled: true,
        mode: ttsMode,
        speed,
        nativeVoiceUri: nativeVoiceUri || null,
      });
    }
    setAudioEnabled(next);
    await wakeLockRef.current?.setActive(next);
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
    ttsMode === "broadcast"
      ? strings.ttsBroadcastShort
      : strings.ttsDeviceShort,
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
              <label htmlFor="tts-mode">{strings.ttsEngine}</label>
              <select
                id="tts-mode"
                value={ttsMode}
                onChange={(event) => setTtsMode(event.target.value as TtsMode)}
              >
                <option value="broadcast">{strings.ttsBroadcast}</option>
                <option value="device">{strings.ttsDevice}</option>
              </select>
            </div>

            {ttsMode === "broadcast" ? (
              <p className="hint-text">{strings.ttsBroadcastHint}</p>
            ) : (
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
