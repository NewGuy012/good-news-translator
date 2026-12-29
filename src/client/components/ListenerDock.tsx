import { useMemo, useRef, useState } from "react";
import {
  LANGUAGE_CODES,
  type Lang,
  SUPPORTED_LANGUAGES,
  type SupertonicVoiceId,
  type TranscriptSegment,
} from "../../shared/protocol.ts";
import type { Strings } from "../lib/i18n.ts";
import { type NativeVoiceMap, formatNativeVoiceLabels } from "../lib/tts.ts";
import {
  FONT_SCALE_STEP,
  MAX_FONT_SCALE,
  MIN_FONT_SCALE,
  TranscriptExportItems,
  clampFontScale,
  copyTranscriptText,
  handleMenuKeyDown,
  useCopyFeedback,
  useDismissablePopover,
} from "./TranscriptFeed.tsx";

type OpenPanel = "display" | "voice" | "speed" | "more" | null;

const SPEED_PRESETS = [0.75, 1, 1.25, 1.5] as const;

interface ListenerDockProps {
  roomId: string;
  segments: readonly TranscriptSegment[];
  strings: Strings;
  audioEnabled: boolean;
  boothAudio: boolean;
  boothVoice: SupertonicVoiceId | null;
  speechSupported: boolean;
  onToggleAudio: () => void;
  bilingual: boolean;
  onBilingualChange: (bilingual: boolean) => void;
  fontScale: number;
  onFontScaleChange: (fontScale: number) => void;
  activeSpeechLang: Lang;
  nativeVoicesByLang: Record<Lang, readonly SpeechSynthesisVoice[]>;
  nativeVoiceUris: NativeVoiceMap;
  onVoiceChange: (lang: Lang, voiceUri: string) => void;
  onRefreshVoices: () => void;
  previewingVoice: boolean;
  onPreviewVoice: (lang: Lang) => void;
  onStopPreview: () => void;
  speed: number;
  onSpeedChange: (speed: number) => void;
  skippedCount: number;
  onShare: () => void;
}

export function ListenerDock({
  roomId,
  segments,
  strings,
  audioEnabled,
  boothAudio,
  boothVoice,
  speechSupported,
  onToggleAudio,
  bilingual,
  onBilingualChange,
  fontScale,
  onFontScaleChange,
  activeSpeechLang,
  nativeVoicesByLang,
  nativeVoiceUris,
  onVoiceChange,
  onRefreshVoices,
  previewingVoice,
  onPreviewVoice,
  onStopPreview,
  speed,
  onSpeedChange,
  skippedCount,
  onShare,
}: ListenerDockProps) {
  const [openPanel, setOpenPanel] = useState<OpenPanel>(null);
  const [voiceLang, setVoiceLang] = useState<Lang>("en");
  const { copied, triggerCopy } = useCopyFeedback();

  const dockRef = useRef<HTMLDivElement | null>(null);
  const displayBtnRef = useRef<HTMLButtonElement | null>(null);
  const voiceBtnRef = useRef<HTMLButtonElement | null>(null);
  const speedBtnRef = useRef<HTMLButtonElement | null>(null);
  const moreBtnRef = useRef<HTMLButtonElement | null>(null);
  const panelRef = useRef<HTMLDivElement | null>(null);

  const activeTriggerRef =
    openPanel === "display"
      ? displayBtnRef
      : openPanel === "voice"
        ? voiceBtnRef
        : openPanel === "speed"
          ? speedBtnRef
          : moreBtnRef;

  useDismissablePopover(
    openPanel,
    dockRef,
    activeTriggerRef,
    () => setOpenPanel(null),
    {
      panelRef,
      focusFirstItem: openPanel === "more",
    },
  );

  function togglePanel(panel: Exclude<OpenPanel, null>): void {
    const opening = openPanel !== panel;
    if (opening && panel === "voice") {
      setVoiceLang(activeSpeechLang);
      onRefreshVoices();
    }
    setOpenPanel(opening ? panel : null);
  }

  function handleCopy(): Promise<void> {
    return triggerCopy(() => copyTranscriptText(segments, roomId));
  }

  const activeVoices = nativeVoicesByLang[activeSpeechLang];
  const activeVoiceLabels = useMemo(
    () => formatNativeVoiceLabels(activeVoices),
    [activeVoices],
  );
  const activeConfiguredUri = nativeVoiceUris[activeSpeechLang] ?? "";
  const activeVoiceIdx = activeConfiguredUri
    ? activeVoices.findIndex((voice) => voice.voiceURI === activeConfiguredUri)
    : -1;
  const activeVoiceSummary =
    activeVoiceIdx >= 0
      ? activeVoiceLabels[activeVoiceIdx]
      : activeVoiceLabels[0];
  const boothVoiceLabel = boothVoice
    ? strings.supertonicVoiceLabels[boothVoice]
    : null;
  const boothStatusTitle = audioEnabled
    ? strings.boothVoiceActiveTitle
    : strings.boothVoiceReadyTitle;
  const boothStatusNote = audioEnabled
    ? strings.boothVoiceActiveNote
    : strings.boothVoiceReadyNote;
  const voiceButtonTitle = boothAudio
    ? boothVoiceLabel
      ? `${strings.ttsVoice}: ${boothStatusTitle} (${boothVoiceLabel})`
      : `${strings.ttsVoice}: ${boothStatusTitle}`
    : activeVoiceSummary
      ? `${strings.ttsVoice}: ${activeVoiceSummary}`
      : strings.ttsVoice;

  const voicesForLang = nativeVoicesByLang[voiceLang];
  const voiceLabels = useMemo(
    () => formatNativeVoiceLabels(voicesForLang),
    [voicesForLang],
  );
  const configuredUri = nativeVoiceUris[voiceLang] ?? "";
  const selectedVoiceUri = voicesForLang.some(
    (voice) => voice.voiceURI === configuredUri,
  )
    ? configuredUri
    : "";
  const autoVoiceOptionLabel = voiceLabels[0]
    ? `${strings.ttsVoiceAuto} — ${voiceLabels[0]}`
    : strings.ttsVoiceAuto;

  return (
    <div className="listener-dock-wrap no-print">
      {skippedCount > 0 ? (
        <div className="dock-status-pills">
          <span className="pill-meta" role="status">
            {strings.catchUpSkipped(skippedCount)}
          </span>
        </div>
      ) : null}

      <div className="listener-dock" ref={dockRef}>
        <button
          type="button"
          className={
            audioEnabled
              ? "btn-danger listener-play-btn"
              : "btn-secondary listener-play-btn listener-play-resume"
          }
          disabled={!speechSupported}
          onClick={onToggleAudio}
        >
          {audioEnabled ? (
            <svg
              width="16"
              height="16"
              viewBox="0 0 24 24"
              fill="currentColor"
              aria-hidden="true"
            >
              <rect x="6" y="4.5" width="4.5" height="15" rx="1.4" />
              <rect x="13.5" y="4.5" width="4.5" height="15" rx="1.4" />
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

        <span className="dock-divider" aria-hidden="true" />

        <button
          ref={displayBtnRef}
          type="button"
          className={
            openPanel === "display"
              ? "dock-icon-btn dock-trigger dock-trigger-active"
              : "dock-icon-btn dock-trigger"
          }
          aria-label={strings.displaySettings}
          title={strings.displaySettings}
          aria-haspopup="dialog"
          aria-expanded={openPanel === "display"}
          aria-controls={
            openPanel === "display" ? "dock-panel-display" : undefined
          }
          onClick={() => togglePanel("display")}
        >
          Aa
        </button>

        <button
          ref={voiceBtnRef}
          type="button"
          className={
            openPanel === "voice"
              ? "dock-icon-btn dock-trigger dock-voice-trigger dock-trigger-active"
              : "dock-icon-btn dock-trigger dock-voice-trigger"
          }
          aria-label={boothAudio ? voiceButtonTitle : strings.ttsVoice}
          title={voiceButtonTitle}
          aria-haspopup="dialog"
          aria-expanded={openPanel === "voice"}
          aria-controls={openPanel === "voice" ? "dock-panel-voice" : undefined}
          onClick={() => togglePanel("voice")}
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
            <circle cx="9" cy="8" r="3.5" />
            <path d="M3 19a6 6 0 0 1 12 0" />
            <path d="M16.5 8.5a4 4 0 0 1 0 5" />
            <path d="M19.5 6a7.5 7.5 0 0 1 0 10" />
          </svg>
          {boothAudio ? (
            <span className="dock-voice-dot" aria-hidden="true" />
          ) : null}
        </button>

        <button
          ref={speedBtnRef}
          type="button"
          className={
            openPanel === "speed"
              ? "dock-icon-btn dock-trigger dock-speed-trigger dock-trigger-active"
              : "dock-icon-btn dock-trigger dock-speed-trigger"
          }
          aria-label={strings.ttsSpeed}
          title={strings.ttsSpeed}
          aria-haspopup="dialog"
          aria-expanded={openPanel === "speed"}
          aria-controls={openPanel === "speed" ? "dock-panel-speed" : undefined}
          onClick={() => togglePanel("speed")}
        >
          {speed.toFixed(2)}×
        </button>

        <div className="popover-anchor">
          <button
            ref={moreBtnRef}
            type="button"
            className={
              openPanel === "more"
                ? "dock-icon-btn dock-trigger dock-trigger-active"
                : "dock-icon-btn dock-trigger"
            }
            aria-label={strings.moreActions}
            title={strings.moreActions}
            aria-haspopup="menu"
            aria-expanded={openPanel === "more"}
            aria-controls={openPanel === "more" ? "dock-panel-more" : undefined}
            onClick={() => togglePanel("more")}
          >
            <svg
              width="18"
              height="18"
              viewBox="0 0 24 24"
              fill="currentColor"
              aria-hidden="true"
            >
              <circle cx="5" cy="12" r="1.8" />
              <circle cx="12" cy="12" r="1.8" />
              <circle cx="19" cy="12" r="1.8" />
            </svg>
          </button>

          <span className="sr-only" role="status">
            {copied ? strings.copied : ""}
          </span>

          {openPanel === "more" ? (
            <div
              ref={panelRef}
              id="dock-panel-more"
              className="popover-menu dock-more-menu"
              role="menu"
              tabIndex={-1}
              aria-label={strings.moreActions}
              onKeyDown={handleMenuKeyDown}
            >
              <button
                type="button"
                role="menuitem"
                className="popover-item"
                onClick={() => {
                  setOpenPanel(null);
                  onShare();
                }}
              >
                <span>{strings.shareRoom}</span>
              </button>
              <div className="popover-divider" role="separator" />
              <TranscriptExportItems
                roomId={roomId}
                segments={segments}
                strings={strings}
                copied={copied}
                onCopy={() => void handleCopy()}
                onClose={() => setOpenPanel(null)}
              />
            </div>
          ) : null}
        </div>

        {openPanel === "display" ? (
          <div
            ref={panelRef}
            id="dock-panel-display"
            className="dock-panel"
            role="dialog"
            tabIndex={-1}
            aria-label={strings.displaySettings}
          >
            <div className="dock-panel-section">
              <span className="dock-panel-label">{strings.textSizeLabel}</span>
              <div
                className="dock-size-stepper"
                role="group"
                aria-label={strings.textSizeLabel}
              >
                <button
                  type="button"
                  className="dock-stepper-btn"
                  aria-label={strings.decreaseTextSize}
                  disabled={fontScale <= MIN_FONT_SCALE}
                  onClick={() =>
                    onFontScaleChange(
                      clampFontScale(fontScale - FONT_SCALE_STEP),
                    )
                  }
                >
                  A-
                </button>
                <span className="dock-size-value" aria-live="polite">
                  {Math.round(fontScale * 100)}%
                </span>
                <button
                  type="button"
                  className="dock-stepper-btn"
                  aria-label={strings.increaseTextSize}
                  disabled={fontScale >= MAX_FONT_SCALE}
                  onClick={() =>
                    onFontScaleChange(
                      clampFontScale(fontScale + FONT_SCALE_STEP),
                    )
                  }
                >
                  A+
                </button>
              </div>
            </div>

            <div className="dock-panel-section">
              <span className="dock-panel-label">
                {strings.readingModeLabel}
              </span>
              <div
                className="segmented segmented-2"
                role="group"
                aria-label={strings.readingModeLabel}
              >
                <button
                  type="button"
                  className={bilingual ? "seg-btn seg-active" : "seg-btn"}
                  aria-pressed={bilingual}
                  onClick={() => onBilingualChange(true)}
                >
                  {strings.viewBilingual}
                </button>
                <button
                  type="button"
                  className={!bilingual ? "seg-btn seg-active" : "seg-btn"}
                  aria-pressed={!bilingual}
                  onClick={() => onBilingualChange(false)}
                >
                  {strings.viewTranslatedOnly}
                </button>
              </div>
            </div>
          </div>
        ) : null}

        {openPanel === "voice" ? (
          <div
            ref={panelRef}
            id="dock-panel-voice"
            className="dock-panel"
            role="dialog"
            tabIndex={-1}
            aria-label={strings.ttsVoice}
          >
            {boothAudio ? (
              <div className="dock-panel-section booth-voice-card">
                <div className="booth-voice-title">
                  <span
                    className="status-dot status-dot-live"
                    aria-hidden="true"
                  />
                  <span>{boothStatusTitle}</span>
                </div>
                {boothVoiceLabel ? (
                  <div className="booth-voice-name">{boothVoiceLabel}</div>
                ) : null}
                <p className="hint-text">{boothStatusNote}</p>
              </div>
            ) : (
              <>
                <div className="dock-panel-section">
                  <div
                    className="segmented segmented-2"
                    role="group"
                    aria-label={strings.ttsVoiceLanguage}
                  >
                    {LANGUAGE_CODES.map((code) => (
                      <button
                        key={code}
                        type="button"
                        className={
                          voiceLang === code ? "seg-btn seg-active" : "seg-btn"
                        }
                        aria-pressed={voiceLang === code}
                        onClick={() => {
                          if (voiceLang !== code && previewingVoice) {
                            onStopPreview();
                          }
                          setVoiceLang(code);
                        }}
                      >
                        {SUPPORTED_LANGUAGES[code].nativeName}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="dock-panel-section">
                  <div className="dock-panel-row">
                    <label htmlFor="tts-voice" className="dock-panel-label">
                      {strings.ttsVoice}
                    </label>
                    <button
                      type="button"
                      className={
                        previewingVoice
                          ? "btn-chip dock-preview-btn preset-chip-active"
                          : "btn-chip dock-preview-btn"
                      }
                      disabled={!speechSupported}
                      aria-pressed={previewingVoice}
                      onClick={() => onPreviewVoice(voiceLang)}
                    >
                      {previewingVoice ? (
                        <svg
                          width="12"
                          height="12"
                          viewBox="0 0 24 24"
                          fill="currentColor"
                          aria-hidden="true"
                        >
                          <rect x="6" y="6" width="12" height="12" rx="2" />
                        </svg>
                      ) : (
                        <svg
                          width="13"
                          height="13"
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
                        </svg>
                      )}
                      <span>
                        {previewingVoice
                          ? strings.ttsVoiceStopPreview
                          : strings.ttsVoicePreview}
                      </span>
                    </button>
                  </div>
                  <select
                    id="tts-voice"
                    title={strings.ttsPlaybackHint}
                    value={selectedVoiceUri}
                    disabled={!speechSupported}
                    onChange={(event) =>
                      onVoiceChange(voiceLang, event.target.value)
                    }
                  >
                    <option value="">{autoVoiceOptionLabel}</option>
                    {voicesForLang.map((voice, idx) => (
                      <option
                        key={`${voice.voiceURI}|${voice.lang}|${voice.name}`}
                        value={voice.voiceURI}
                      >
                        {voiceLabels[idx]}
                      </option>
                    ))}
                  </select>
                </div>
              </>
            )}
          </div>
        ) : null}

        {openPanel === "speed" ? (
          <div
            ref={panelRef}
            id="dock-panel-speed"
            className="dock-panel"
            role="dialog"
            tabIndex={-1}
            aria-label={strings.ttsSpeed}
          >
            <div className="dock-panel-section">
              <div className="dock-panel-row">
                <label htmlFor="tts-speed" className="dock-panel-label">
                  {strings.ttsSpeed}
                </label>
                <span className="dock-panel-value">{speed.toFixed(2)}×</span>
              </div>
              <input
                id="tts-speed"
                type="range"
                min={0.75}
                max={1.5}
                step={0.05}
                value={speed}
                disabled={!speechSupported}
                aria-valuetext={`${speed.toFixed(2)}×`}
                onChange={(event) => onSpeedChange(Number(event.target.value))}
              />
              <div
                className="dock-speed-chips"
                role="group"
                aria-label={strings.ttsSpeed}
              >
                {SPEED_PRESETS.map((preset) => {
                  const active = Math.abs(speed - preset) < 0.001;
                  return (
                    <button
                      key={preset}
                      type="button"
                      className={
                        active
                          ? "dock-speed-chip dock-speed-chip-active"
                          : "dock-speed-chip"
                      }
                      disabled={!speechSupported}
                      aria-pressed={active}
                      onClick={() => onSpeedChange(preset)}
                    >
                      {preset}×
                    </button>
                  );
                })}
              </div>
            </div>
          </div>
        ) : null}
      </div>
    </div>
  );
}
