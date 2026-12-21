import { type ReactNode, useEffect, useRef, useState } from "react";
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
import {
  type InterimCaption,
  TranscriptFeed,
  copyTranscriptText,
  exportTranscriptFile,
} from "./TranscriptFeed.tsx";

interface ListenerViewProps {
  roomId: string;
  strings: Strings;
  onGoHome: () => void;
  headerActions: ReactNode;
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

export function ListenerView({
  roomId,
  strings,
  onGoHome,
  headerActions,
}: ListenerViewProps) {
  const [connState, setConnState] = useState<ConnectionState>("connecting");
  const [live, setLive] = useState(false);
  const [listenerCount, setListenerCount] = useState(0);
  const [segments, setSegments] = useState<TranscriptSegment[]>([]);
  const [interim, setInterim] = useState<InterimCaption | null>(null);

  const [initialPrefs] = useState<ListenerPrefs>(loadListenerPrefs);
  const [audioEnabled, setAudioEnabled] = useState(false);
  const [audioBlocked, setAudioBlocked] = useState(false);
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

  const [showSheet, setShowSheet] = useState(false);
  const [showExport, setShowExport] = useState(false);
  const [copied, setCopied] = useState(false);

  const roomClientRef = useRef<RoomClient | null>(null);
  const ttsRef = useRef<TtsPlayer | null>(null);
  const wakeLockRef = useRef<WakeLockController | null>(null);
  const seenIdsRef = useRef(new Set<string>());
  const exportMenuRef = useRef<HTMLDivElement | null>(null);
  const copyTimerRef = useRef<number | null>(null);
  const audioEnabledRef = useRef(audioEnabled);
  const ttsModeRef = useRef(ttsMode);
  const speedRef = useRef(speed);
  const nativeVoiceUriRef = useRef(nativeVoiceUri);
  audioEnabledRef.current = audioEnabled;
  ttsModeRef.current = ttsMode;
  speedRef.current = speed;
  nativeVoiceUriRef.current = nativeVoiceUri;

  useEffect(() => {
    saveListenerPrefs({ bilingual, fontScale, speed, ttsMode, nativeVoiceUri });
  }, [bilingual, fontScale, speed, ttsMode, nativeVoiceUri]);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) clearTimeout(copyTimerRef.current);
    };
  }, []);

  useEffect(() => {
    if (!showSheet && !showExport) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      setShowSheet(false);
      setShowExport(false);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [showSheet, showExport]);

  useEffect(() => {
    if (!showExport) return;
    const onPointerDown = (event: PointerEvent) => {
      if (!exportMenuRef.current?.contains(event.target as Node)) {
        setShowExport(false);
      }
    };
    document.addEventListener("pointerdown", onPointerDown);
    return () => document.removeEventListener("pointerdown", onPointerDown);
  }, [showExport]);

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
    const tts = new TtsPlayer({
      onSkipChange: (count) => setSkippedCount(count),
      onPlaybackBlocked: () => {
        setAudioBlocked(true);
        setAudioEnabled(false);
        void wakeLockRef.current?.setActive(false);
      },
      onMediaAction: (action) => {
        if (action === "play") {
          setAudioBlocked(false);
          tts.configure({
            enabled: true,
            mode: ttsModeRef.current,
            speed: speedRef.current,
            nativeVoiceUri: nativeVoiceUriRef.current || null,
          });
          setAudioEnabled(true);
          void wakeLockRef.current?.setActive(true);
          return;
        }
        setAudioBlocked(false);
        setAudioEnabled(false);
        void wakeLockRef.current?.setActive(false);
      },
    });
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

  async function setAudioActive(next: boolean): Promise<void> {
    setAudioBlocked(false);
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

  function switchTtsMode(nextMode: TtsMode): void {
    setTtsMode(nextMode);
    if (!audioEnabled) return;
    // Unlock synchronously within the click gesture for iOS Safari.
    ttsRef.current?.configure({
      enabled: true,
      mode: nextMode,
      speed,
      nativeVoiceUri: nativeVoiceUri || null,
    });
  }

  async function handleCopy(): Promise<void> {
    const ok = await copyTranscriptText(segments, roomId);
    if (!ok) return;
    if (copyTimerRef.current !== null) clearTimeout(copyTimerRef.current);
    setCopied(true);
    copyTimerRef.current = window.setTimeout(() => {
      copyTimerRef.current = null;
      setCopied(false);
    }, 1800);
  }

  const badgeText =
    connState === "connecting"
      ? strings.connectingBadge
      : connState === "reconnecting" || connState === "closed"
        ? strings.reconnectingBadge
        : live
          ? strings.liveBadge
          : strings.waitingBadge;

  const statusTone =
    connState === "connecting" ||
    connState === "reconnecting" ||
    connState === "closed"
      ? "warn"
      : live
        ? "live"
        : "idle";

  const roomDisplayName = (PRESET_ROOMS as readonly string[]).includes(roomId)
    ? strings.presetRoomLabels[roomId as PresetRoomId]
    : `/${roomId}`;

  return (
    <div className="listener-root">
      <header className="top-bar listener-top-bar no-print">
        <div className="listener-header-left">
          <button
            type="button"
            className="brand-link"
            aria-label={strings.homeBackLabel}
            onClick={onGoHome}
          >
            <img
              src="/icon.svg"
              alt=""
              width={28}
              height={28}
              className="brand-icon"
            />
          </button>

          <div className="listener-room-identity">
            <h1 className="listener-room-title">{roomDisplayName}</h1>
            <div className="listener-room-status">
              <span className={`status-inline status-inline-${statusTone}`}>
                <span className="status-dot" aria-hidden="true" />
                {badgeText}
              </span>
              {listenerCount > 0 ? (
                <span className="listener-count-inline">
                  · {strings.listenersCount(listenerCount)}
                </span>
              ) : null}
            </div>
          </div>
        </div>

        <div className="header-actions">
          <div className="popover-anchor" ref={exportMenuRef}>
            <button
              type="button"
              className="icon-btn"
              aria-label={strings.exportTranscript}
              aria-haspopup="menu"
              aria-expanded={showExport}
              disabled={segments.length === 0}
              onClick={() => setShowExport((open) => !open)}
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
                <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
                <polyline points="7 10 12 15 17 10" />
                <line x1="12" y1="15" x2="12" y2="3" />
              </svg>
            </button>

            {showExport ? (
              <div
                className="popover-menu"
                role="menu"
                aria-label={strings.exportTranscript}
              >
                <button
                  type="button"
                  role="menuitem"
                  className="popover-item"
                  onClick={() => void handleCopy()}
                >
                  <span>
                    {copied ? strings.copied : strings.copyTranscript}
                  </span>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  className="popover-item"
                  onClick={() => {
                    exportTranscriptFile(segments, "txt", roomId);
                    setShowExport(false);
                  }}
                >
                  <span>{strings.downloadTxt}</span>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  className="popover-item"
                  onClick={() => {
                    exportTranscriptFile(segments, "md", roomId);
                    setShowExport(false);
                  }}
                >
                  <span>{strings.downloadMd}</span>
                </button>
              </div>
            ) : null}
          </div>

          {headerActions}
        </div>
      </header>

      {connState === "reconnecting" ||
      connState === "closed" ||
      audioBlocked ? (
        <div className="listener-banner-wrap">
          {connState === "reconnecting" || connState === "closed" ? (
            <div className="banner-warn">{strings.offlineError}</div>
          ) : null}
          {audioBlocked ? (
            <div className="banner-warn banner-with-actions">
              <span>{strings.audioBlockedBanner}</span>
              <button
                type="button"
                className="btn-chip"
                onClick={() => void setAudioActive(true)}
              >
                {strings.tapToResume}
              </button>
            </div>
          ) : null}
        </div>
      ) : null}

      <main className="listener-stage">
        {!live && segments.length === 0 ? (
          <section className="waiting-state">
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
            variant="listener"
          />
        )}
      </main>

      <div className="listener-dock-wrap no-print">
        {wakeLocked || skippedCount > 0 ? (
          <div className="dock-status-pills">
            {wakeLocked ? (
              <span className="pill-meta">{strings.wakeLockActive}</span>
            ) : null}
            {skippedCount > 0 ? (
              <span className="pill-meta">
                {strings.catchUpSkipped(skippedCount)}
              </span>
            ) : null}
          </div>
        ) : null}

        <div className="listener-dock">
          <div
            className="dock-font-group"
            role="group"
            aria-label={strings.textSizeLabel}
          >
            <button
              type="button"
              className="dock-icon-btn"
              aria-label={strings.decreaseTextSize}
              disabled={fontScale <= 0.9}
              onClick={() =>
                setFontScale((s) => Math.max(0.9, +(s - 0.1).toFixed(1)))
              }
            >
              A-
            </button>
            <button
              type="button"
              className="dock-icon-btn"
              aria-label={strings.increaseTextSize}
              disabled={fontScale >= 2.0}
              onClick={() =>
                setFontScale((s) => Math.min(2.0, +(s + 0.1).toFixed(1)))
              }
            >
              A+
            </button>
          </div>

          <button
            type="button"
            className={
              audioEnabled
                ? "btn-primary listener-play-btn listener-play-active"
                : "btn-primary listener-play-btn"
            }
            aria-pressed={audioEnabled}
            onClick={() => void setAudioActive(!audioEnabled)}
          >
            {audioEnabled ? (
              <svg
                width="18"
                height="18"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2.1"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5" />
                <path d="M15.54 8.46a5 5 0 0 1 0 7.07" />
                <path d="M19.07 4.93a10 10 0 0 1 0 14.14" />
              </svg>
            ) : (
              <svg
                width="17"
                height="17"
                viewBox="0 0 24 24"
                fill="currentColor"
                aria-hidden="true"
              >
                <path d="M8 5.14v13.72a1 1 0 0 0 1.53.85l11-6.86a1 1 0 0 0 0-1.7l-11-6.86A1 1 0 0 0 8 5.14Z" />
              </svg>
            )}
            <span>
              {audioEnabled ? strings.listeningActive : strings.startListening}
            </span>
          </button>

          <button
            type="button"
            className="dock-settings-btn"
            aria-label={strings.audioSettings}
            aria-haspopup="dialog"
            aria-expanded={showSheet}
            onClick={() => setShowSheet(true)}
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
            <span className="dock-settings-label">{strings.audioSettings}</span>
          </button>
        </div>
      </div>

      {showSheet ? (
        <div
          className="sheet-backdrop no-print"
          onClick={() => setShowSheet(false)}
        >
          <div
            className="bottom-sheet"
            role="dialog"
            aria-modal="true"
            aria-labelledby="voice-display-title"
            onClick={(event) => event.stopPropagation()}
          >
            <div className="sheet-handle" aria-hidden="true" />
            <div className="modal-header">
              <h2 id="voice-display-title">{strings.audioSettings}</h2>
              <button
                type="button"
                className="icon-btn"
                aria-label={strings.close}
                onClick={() => setShowSheet(false)}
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
                  <path d="M18 6 6 18M6 6l12 12" />
                </svg>
              </button>
            </div>

            <div className="modal-body">
              <div className="sheet-group">
                <h3>{strings.displaySectionTitle}</h3>

                <div className="field-row">
                  <span className="field-label">
                    {strings.readingModeLabel}
                  </span>
                  <div className="segmented segmented-2">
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

                <div className="field-inline">
                  <span className="field-label">{strings.textSizeLabel}</span>
                  <div className="font-stepper">
                    <button
                      type="button"
                      className="btn-chip"
                      aria-label={strings.decreaseTextSize}
                      disabled={fontScale <= 0.9}
                      onClick={() =>
                        setFontScale((s) =>
                          Math.max(0.9, +(s - 0.1).toFixed(1)),
                        )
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
                      aria-label={strings.increaseTextSize}
                      disabled={fontScale >= 2.0}
                      onClick={() =>
                        setFontScale((s) =>
                          Math.min(2.0, +(s + 0.1).toFixed(1)),
                        )
                      }
                    >
                      A+
                    </button>
                  </div>
                </div>
              </div>

              <div className="sheet-group">
                <h3>{strings.voiceSectionTitle}</h3>

                <div className="field-row">
                  <span className="field-label">{strings.ttsEngine}</span>
                  <div className="segmented segmented-2">
                    <button
                      type="button"
                      className={
                        ttsMode === "broadcast"
                          ? "seg-btn seg-active"
                          : "seg-btn"
                      }
                      aria-pressed={ttsMode === "broadcast"}
                      onClick={() => switchTtsMode("broadcast")}
                    >
                      {strings.ttsBroadcastShort}
                    </button>
                    <button
                      type="button"
                      className={
                        ttsMode === "device" ? "seg-btn seg-active" : "seg-btn"
                      }
                      aria-pressed={ttsMode === "device"}
                      onClick={() => switchTtsMode("device")}
                    >
                      {strings.ttsDeviceShort}
                    </button>
                  </div>
                </div>

                {ttsMode === "broadcast" ? (
                  <p className="hint-text">{strings.ttsBroadcastHint}</p>
                ) : (
                  <div className="field-row">
                    <label htmlFor="tts-voice">{strings.ttsVoice}</label>
                    <select
                      id="tts-voice"
                      value={nativeVoiceUri}
                      onChange={(event) =>
                        setNativeVoiceUri(event.target.value)
                      }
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
                  <div className="field-inline">
                    <label htmlFor="tts-speed">{strings.ttsSpeed}</label>
                    <span className="range-value">{speed.toFixed(2)}×</span>
                  </div>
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
          </div>
        </div>
      ) : null}
    </div>
  );
}
