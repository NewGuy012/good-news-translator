import { type ReactNode, useEffect, useRef, useState } from "react";
import {
  type Lang,
  MAX_SEGMENTS,
  type SupertonicVoiceId,
  type TranscriptSegment,
  audioCodecToMime,
  decodeAudioFrame,
  isPresetRoomId,
  isSupertonicVoice,
} from "../../shared/protocol.ts";
import type { Strings } from "../lib/i18n.ts";
import { type ConnectionState, RoomClient } from "../lib/room-client.ts";
import { loadListenerPrefs, saveListenerPrefs } from "../lib/storage.ts";
import {
  type NativeVoiceMap,
  TtsPlayer,
  VOICE_SAMPLE_TEXT,
  listNativeVoicesByLang,
} from "../lib/tts.ts";
import { WakeLockController } from "../lib/wake-lock.ts";
import { ListenerDock } from "./ListenerDock.tsx";
import { ShareQrModal } from "./QrCode.tsx";
import { type InterimCaption, TranscriptFeed } from "./TranscriptFeed.tsx";

interface ListenerViewProps {
  roomId: string;
  strings: Strings;
  onGoHome: () => void;
  headerActions: ReactNode;
}

const MAX_CACHED_CLIPS = 60;
const MAX_CACHED_CLIP_BYTES = 12 * 1024 * 1024;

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

  const [initialState] = useState(loadListenerPrefs);
  const initialPrefs = initialState.prefs;
  const [audioEnabled, setAudioEnabled] = useState(false);
  const [audioBlocked, setAudioBlocked] = useState(false);
  const [boothAudio, setBoothAudio] = useState(false);
  const [boothVoice, setBoothVoice] = useState<SupertonicVoiceId | null>(null);
  const [bilingual, setBilingual] = useState(initialPrefs.bilingual);
  const [fontScale, setFontScale] = useState(initialPrefs.fontScale);
  const [nativeVoicesByLang, setNativeVoicesByLang] = useState<
    Record<Lang, SpeechSynthesisVoice[]>
  >(listNativeVoicesByLang);
  const [nativeVoiceUris, setNativeVoiceUris] = useState<NativeVoiceMap>(
    initialPrefs.nativeVoiceUris,
  );
  const [speed, setSpeed] = useState(initialPrefs.speed);
  const [customSpeed, setCustomSpeed] = useState(initialPrefs.customSpeed);
  const [skippedCount, setSkippedCount] = useState(0);
  const [, setClipVersion] = useState(0);
  const [replayingId, setReplayingId] = useState<string | null>(null);
  const [previewingVoice, setPreviewingVoice] = useState(false);
  const [showQr, setShowQr] = useState(false);

  const speechSupported =
    typeof window !== "undefined" && "speechSynthesis" in window;
  const audioSupported = speechSupported || boothAudio;
  const audioActive = audioEnabled && audioSupported;

  const ttsRef = useRef<TtsPlayer | null>(null);
  const wakeLockRef = useRef<WakeLockController | null>(null);
  const boothAudioRef = useRef(false);
  const prefsDirtyRef = useRef(initialState.migrated);
  const seenIdsRef = useRef(new Set<string>());
  const audioClipsRef = useRef(new Map<string, Blob>());
  const audioClipBytesRef = useRef(0);
  const enqueuedClipIdsRef = useRef(new Set<string>());
  const hasSnapshotRef = useRef(false);
  const previewTokenRef = useRef(0);
  const roomDisplayName = isPresetRoomId(roomId)
    ? strings.presetRoomLabels[roomId]
    : `/${roomId}`;

  function refreshNativeVoices(): void {
    setNativeVoicesByLang(listNativeVoicesByLang());
  }

  useEffect(() => {
    if (!prefsDirtyRef.current) return;
    saveListenerPrefs({
      bilingual,
      fontScale,
      speed,
      customSpeed,
      nativeVoiceUris,
    });
  }, [bilingual, fontScale, speed, customSpeed, nativeVoiceUris]);

  useEffect(() => {
    const refresh = () => setNativeVoicesByLang(listNativeVoicesByLang());
    if (typeof window === "undefined" || !("speechSynthesis" in window)) {
      return undefined;
    }
    const synth = window.speechSynthesis;
    synth.addEventListener?.("voiceschanged", refresh);
    // Some WebKit builds populate getVoices() shortly after mount without emitting voiceschanged.
    const retryTimer =
      synth.getVoices().length === 0 ? window.setTimeout(refresh, 350) : null;
    return () => {
      synth.removeEventListener?.("voiceschanged", refresh);
      if (retryTimer !== null) clearTimeout(retryTimer);
    };
  }, []);

  const audioSupportedRef = useRef(audioSupported);
  audioSupportedRef.current = audioSupported;

  const roomDisplayNameRef = useRef(roomDisplayName);
  roomDisplayNameRef.current = roomDisplayName;

  useEffect(() => {
    const tts = new TtsPlayer({
      mediaTitle: roomDisplayNameRef.current,
      onSkipChange: (count) => setSkippedCount(count),
      onPlaybackBlocked: () => {
        setAudioBlocked(true);
        setAudioEnabled(false);
      },
      onMediaPlay: () => {
        if (!audioSupportedRef.current) return;
        setAudioBlocked(false);
        setAudioEnabled(true);
      },
      onMediaPause: () => {
        setAudioEnabled(false);
      },
    });
    const wakeLock = new WakeLockController();
    ttsRef.current = tts;
    wakeLockRef.current = wakeLock;
    return () => {
      tts.dispose();
      void wakeLock.setActive(false);
    };
  }, []);

  useEffect(() => {
    void wakeLockRef.current?.setActive(audioActive || live);
  }, [audioActive, live]);

  useEffect(() => {
    if (!audioSupported && audioBlocked) {
      setAudioBlocked(false);
    }
  }, [audioSupported, audioBlocked]);

  useEffect(() => {
    seenIdsRef.current.clear();
    audioClipsRef.current.clear();
    audioClipBytesRef.current = 0;
    enqueuedClipIdsRef.current.clear();
    hasSnapshotRef.current = false;
    previewTokenRef.current += 1;
    setLive(false);
    boothAudioRef.current = false;
    setBoothAudio(false);
    setBoothVoice(null);
    setListenerCount(0);
    setSegments([]);
    setInterim(null);
    setSkippedCount(0);
    setReplayingId(null);
    setPreviewingVoice(false);
    ttsRef.current?.stop();
    const client = new RoomClient({
      roomId,
      role: "listener",
      onStateChange: (state) => {
        setConnState(state);
        if (state === "reconnecting" || state === "closed") {
          setInterim(null);
        }
      },
      onBinary: (data) => {
        const frame = decodeAudioFrame(data);
        if (!frame) return;
        const blob = new Blob([frame.bytes.slice()], {
          type: audioCodecToMime(frame.codec),
        });
        const cache = audioClipsRef.current;
        const existing = cache.get(frame.segmentId);
        if (existing) {
          audioClipBytesRef.current -= existing.size;
          cache.delete(frame.segmentId);
        }
        cache.set(frame.segmentId, blob);
        audioClipBytesRef.current += blob.size;
        while (
          cache.size > MAX_CACHED_CLIPS ||
          audioClipBytesRef.current > MAX_CACHED_CLIP_BYTES
        ) {
          const oldest = cache.entries().next().value;
          if (!oldest) break;
          cache.delete(oldest[0]);
          audioClipBytesRef.current -= oldest[1].size;
        }
        if (!speechSupported) setClipVersion((v) => v + 1);
        if (!enqueuedClipIdsRef.current.has(frame.segmentId)) {
          enqueuedClipIdsRef.current.add(frame.segmentId);
          if (enqueuedClipIdsRef.current.size > MAX_SEGMENTS * 2) {
            const oldest = enqueuedClipIdsRef.current.values().next().value;
            if (oldest !== undefined) enqueuedClipIdsRef.current.delete(oldest);
          }
          ttsRef.current?.enqueueClip(blob);
        }
      },
      onMessage: (msg) => {
        switch (msg.type) {
          case "snapshot": {
            const missed = hasSnapshotRef.current
              ? msg.segments.filter((seg) => !seenIdsRef.current.has(seg.id))
              : [];
            hasSnapshotRef.current = true;
            setInterim(null);
            setLive(msg.live);
            const nextBoothAudio = Boolean(msg.boothAudio);
            boothAudioRef.current = nextBoothAudio;
            setBoothAudio(nextBoothAudio);
            setBoothVoice(
              msg.boothAudio && isSupertonicVoice(msg.boothVoice)
                ? msg.boothVoice
                : null,
            );
            setListenerCount(msg.listenerCount);
            if (msg.delta) {
              if (missed.length > 0) {
                for (const seg of missed) {
                  seenIdsRef.current.add(seg.id);
                }
                setSegments((prev) => {
                  const byId = new Map<string, TranscriptSegment>();
                  for (const seg of prev) byId.set(seg.id, seg);
                  for (const seg of missed) byId.set(seg.id, seg);
                  return Array.from(byId.values())
                    .sort((a, b) => a.seq - b.seq)
                    .slice(-MAX_SEGMENTS);
                });
              }
            } else {
              setSegments(msg.segments);
              seenIdsRef.current = new Set(msg.segments.map((seg) => seg.id));
            }
            // Speak only recent lines missed across a reconnect, never initial room history or when booth voice is on.
            if (!msg.boothAudio) {
              for (const seg of missed.slice(-2)) {
                ttsRef.current?.enqueueText(
                  seg.translatedText || seg.sourceText,
                  seg.translatedText ? seg.tgtLang : seg.srcLang,
                );
              }
            }
            break;
          }
          case "segment":
            setInterim(null);
            setLive(true);
            if (!seenIdsRef.current.has(msg.segment.id)) {
              seenIdsRef.current.add(msg.segment.id);
              if (seenIdsRef.current.size > MAX_SEGMENTS * 2) {
                const oldest = seenIdsRef.current.values().next().value;
                if (oldest !== undefined) seenIdsRef.current.delete(oldest);
              }
              setSegments((prev) =>
                [...prev, msg.segment].slice(-MAX_SEGMENTS),
              );
              const lang = msg.segment.translatedText
                ? msg.segment.tgtLang
                : msg.segment.srcLang;
              if (!msg.segment.hasAudio && !boothAudioRef.current) {
                ttsRef.current?.enqueueText(
                  msg.segment.translatedText || msg.segment.sourceText,
                  lang,
                );
              }
            }
            break;
          case "interim":
            setInterim(
              msg.sourceText || msg.translatedText
                ? {
                    srcLang: msg.srcLang,
                    tgtLang: msg.tgtLang,
                    sourceText: msg.sourceText,
                    translatedText: msg.translatedText,
                  }
                : null,
            );
            break;
          case "presence":
            setListenerCount(msg.listenerCount);
            break;
          case "status":
            setLive(msg.live);
            if (typeof msg.boothAudio === "boolean") {
              boothAudioRef.current = msg.boothAudio;
              setBoothAudio(msg.boothAudio);
              setBoothVoice(
                msg.boothAudio && isSupertonicVoice(msg.boothVoice)
                  ? msg.boothVoice
                  : null,
              );
            }
            if (!msg.live) setInterim(null);
            break;
          case "cleared":
            seenIdsRef.current.clear();
            audioClipsRef.current.clear();
            audioClipBytesRef.current = 0;
            enqueuedClipIdsRef.current.clear();
            setSegments([]);
            setInterim(null);
            setReplayingId(null);
            ttsRef.current?.stop();
            break;
        }
      },
    });
    return () => {
      client.close();
    };
  }, [roomId, speechSupported]);

  // Run after room reset so mount-time stop() does not cancel unlockAudio().
  useEffect(() => {
    ttsRef.current?.configure({
      enabled: audioActive,
      speed,
      nativeVoiceUris,
    });
  }, [audioActive, speed, nativeVoiceUris]);

  function setAudioActive(next: boolean): void {
    if (next && !audioSupported) return;
    setAudioBlocked(false);
    // Synchronous call keeps unmuted unlockAudio() inside the user tap gesture on iOS Safari.
    ttsRef.current?.configure({
      enabled: next,
      speed,
      nativeVoiceUris,
    });
    setAudioEnabled(next);
  }

  function stopPreviewVoice(): void {
    previewTokenRef.current += 1;
    setPreviewingVoice(false);
    ttsRef.current?.stopReplay();
  }

  function handleBilingualChange(next: boolean): void {
    prefsDirtyRef.current = true;
    setBilingual(next);
  }

  function handleFontScaleChange(next: number): void {
    prefsDirtyRef.current = true;
    setFontScale(next);
  }

  function handleSpeedChange(next: number): void {
    prefsDirtyRef.current = true;
    setCustomSpeed(true);
    setSpeed(next);
  }

  function handleVoiceChange(lang: Lang, voiceUri: string): void {
    if (previewingVoice) stopPreviewVoice();
    prefsDirtyRef.current = true;
    const next: NativeVoiceMap = { ...nativeVoiceUris };
    if (voiceUri) {
      next[lang] = voiceUri;
    } else {
      delete next[lang];
    }
    setNativeVoiceUris(next);
  }

  function handlePreviewVoice(lang: Lang): void {
    if (!speechSupported) return;
    if (previewingVoice) {
      stopPreviewVoice();
      return;
    }
    const token = ++previewTokenRef.current;
    setPreviewingVoice(true);
    ttsRef.current?.speakNow(VOICE_SAMPLE_TEXT[lang], lang, () => {
      if (previewTokenRef.current === token) {
        setPreviewingVoice(false);
      }
    });
  }

  function handleReplay(seg: TranscriptSegment): void {
    if (replayingId === seg.id) {
      ttsRef.current?.stopReplay();
      setReplayingId(null);
      return;
    }
    const cachedClip = audioClipsRef.current.get(seg.id);
    if (cachedClip) {
      setReplayingId(seg.id);
      ttsRef.current?.playClipNow(cachedClip, () => {
        setReplayingId((curr) => (curr === seg.id ? null : curr));
      });
      return;
    }
    const text = seg.translatedText || seg.sourceText;
    if (!text.trim() || !speechSupported) return;
    const lang = seg.translatedText ? seg.tgtLang : seg.srcLang;
    setReplayingId(seg.id);
    ttsRef.current?.speakNow(text, lang, () => {
      setReplayingId((curr) => (curr === seg.id ? null : curr));
    });
  }

  const badgeText =
    connState === "connecting"
      ? strings.connectingBadge
      : connState === "reconnecting"
        ? strings.reconnectingBadge
        : connState === "closed"
          ? strings.disconnectedBadge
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

  const latestSegment = segments[segments.length - 1];
  const activeSpeechLang: Lang = interim
    ? interim.tgtLang
    : latestSegment
      ? latestSegment.translatedText
        ? latestSegment.tgtLang
        : latestSegment.srcLang
      : "en";

  const listenerUrl = `${location.origin}/r/${roomId}`;

  return (
    <div className="listener-root">
      <header className="top-bar listener-top-bar no-print">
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
          <span className="brand-name">{strings.appName}</span>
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

        <div className="header-actions">{headerActions}</div>
      </header>

      {connState === "reconnecting" ||
      connState === "closed" ||
      audioBlocked ||
      !audioSupported ? (
        <div className="listener-banner-wrap no-print">
          {connState === "reconnecting" || connState === "closed" ? (
            <div className="banner-warn" role="status">
              {strings.offlineError}
            </div>
          ) : null}
          {!audioSupported ? (
            <div className="banner-warn" role="status">
              {strings.speechUnsupportedBanner}
            </div>
          ) : null}
          {audioBlocked ? (
            <div className="banner-warn banner-with-actions" role="alert">
              <span>{strings.audioBlockedBanner}</span>
              <button
                type="button"
                className="btn-chip"
                onClick={() => setAudioActive(true)}
              >
                {strings.tapToResume}
              </button>
            </div>
          ) : null}
        </div>
      ) : null}

      <main id="main-content" className="listener-stage">
        {!live && segments.length === 0 ? (
          <section className="waiting-state no-print">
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
            replayingId={replayingId}
            onReplay={audioSupported ? handleReplay : undefined}
            canReplay={
              speechSupported
                ? undefined
                : (seg) => audioClipsRef.current.has(seg.id)
            }
            announceLive={!audioActive}
          />
        )}
      </main>

      <ListenerDock
        roomId={roomId}
        segments={segments}
        strings={strings}
        audioEnabled={audioActive}
        boothAudio={boothAudio}
        boothVoice={boothVoice}
        speechSupported={audioSupported}
        onToggleAudio={() => setAudioActive(!audioActive)}
        bilingual={bilingual}
        onBilingualChange={handleBilingualChange}
        fontScale={fontScale}
        onFontScaleChange={handleFontScaleChange}
        activeSpeechLang={activeSpeechLang}
        nativeVoicesByLang={nativeVoicesByLang}
        nativeVoiceUris={nativeVoiceUris}
        onVoiceChange={handleVoiceChange}
        onRefreshVoices={refreshNativeVoices}
        previewingVoice={previewingVoice}
        onPreviewVoice={handlePreviewVoice}
        onStopPreview={stopPreviewVoice}
        speed={speed}
        onSpeedChange={handleSpeedChange}
        skippedCount={skippedCount}
        onShare={() => setShowQr(true)}
      />

      {showQr ? (
        <ShareQrModal
          roomId={roomId}
          listenerUrl={listenerUrl}
          strings={strings}
          onClose={() => setShowQr(false)}
        />
      ) : null}
    </div>
  );
}
