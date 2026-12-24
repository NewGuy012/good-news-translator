import { useRef, useState } from "react";
import type { TranscriptSegment } from "../../shared/protocol.ts";
import type { Strings } from "../lib/i18n.ts";
import {
  FONT_SCALE_STEP,
  MAX_FONT_SCALE,
  MIN_FONT_SCALE,
  clampFontScale,
  copyTranscriptText,
  exportTranscriptFile,
  handleMenuKeyDown,
  useCopyFeedback,
  useDismissablePopover,
} from "./TranscriptFeed.tsx";

type OpenPanel = "display" | "audio" | "more" | null;

const SPEED_PRESETS = [0.75, 1, 1.25, 1.5] as const;

function formatSpeed(speed: number): string {
  return Number.isInteger(speed)
    ? `${speed.toFixed(1)}×`
    : `${Number(speed.toFixed(2))}×`;
}

interface ListenerDockProps {
  roomId: string;
  segments: readonly TranscriptSegment[];
  strings: Strings;
  audioEnabled: boolean;
  speechSupported: boolean;
  onToggleAudio: () => void;
  bilingual: boolean;
  onBilingualChange: (bilingual: boolean) => void;
  fontScale: number;
  onFontScaleChange: (fontScale: number) => void;
  nativeVoices: readonly SpeechSynthesisVoice[];
  nativeVoiceUri: string;
  onVoiceChange: (voiceUri: string) => void;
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
  speechSupported,
  onToggleAudio,
  bilingual,
  onBilingualChange,
  fontScale,
  onFontScaleChange,
  nativeVoices,
  nativeVoiceUri,
  onVoiceChange,
  speed,
  onSpeedChange,
  skippedCount,
  onShare,
}: ListenerDockProps) {
  const [openPanel, setOpenPanel] = useState<OpenPanel>(null);
  const { copied, triggerCopy } = useCopyFeedback();

  const dockRef = useRef<HTMLDivElement | null>(null);
  const displayBtnRef = useRef<HTMLButtonElement | null>(null);
  const audioBtnRef = useRef<HTMLButtonElement | null>(null);
  const moreBtnRef = useRef<HTMLButtonElement | null>(null);
  const panelRef = useRef<HTMLDivElement | null>(null);

  const activeTriggerRef =
    openPanel === "display"
      ? displayBtnRef
      : openPanel === "audio"
        ? audioBtnRef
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
    setOpenPanel((prev) => (prev === panel ? null : panel));
  }

  function handleCopy(): Promise<void> {
    return triggerCopy(() => copyTranscriptText(segments, roomId));
  }

  const hasSegments = segments.length > 0;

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
              ? "btn-primary listener-play-btn listener-play-active"
              : "btn-primary listener-play-btn"
          }
          aria-pressed={audioEnabled}
          disabled={!speechSupported}
          onClick={onToggleAudio}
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
          aria-controls="dock-panel-display"
          onClick={() => togglePanel("display")}
        >
          Aa
        </button>

        <button
          ref={audioBtnRef}
          type="button"
          className={
            openPanel === "audio"
              ? "dock-icon-btn dock-trigger dock-speed-trigger dock-trigger-active"
              : "dock-icon-btn dock-trigger dock-speed-trigger"
          }
          aria-label={strings.audioSettings}
          title={strings.audioSettings}
          aria-haspopup="dialog"
          aria-expanded={openPanel === "audio"}
          aria-controls="dock-panel-audio"
          onClick={() => togglePanel("audio")}
        >
          {formatSpeed(speed)}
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
            aria-controls="dock-panel-more"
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
              className="popover-menu popover-menu-up dock-more-menu"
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
              <button
                type="button"
                role="menuitem"
                className="popover-item"
                disabled={!hasSegments}
                onClick={() => void handleCopy()}
              >
                <span>{copied ? strings.copied : strings.copyTranscript}</span>
              </button>
              <button
                type="button"
                role="menuitem"
                className="popover-item"
                disabled={!hasSegments}
                onClick={() => {
                  exportTranscriptFile(segments, "txt", roomId);
                  setOpenPanel(null);
                }}
              >
                <span>{strings.downloadTxt}</span>
              </button>
              <button
                type="button"
                role="menuitem"
                className="popover-item"
                disabled={!hasSegments}
                onClick={() => {
                  exportTranscriptFile(segments, "md", roomId);
                  setOpenPanel(null);
                }}
              >
                <span>{strings.downloadMd}</span>
              </button>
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

        {openPanel === "audio" ? (
          <div
            ref={panelRef}
            id="dock-panel-audio"
            className="dock-panel"
            role="dialog"
            tabIndex={-1}
            aria-label={strings.audioSettings}
          >
            <div className="dock-panel-section">
              <label htmlFor="tts-voice" className="dock-panel-label">
                {strings.ttsVoice}
              </label>
              <select
                id="tts-voice"
                title={strings.ttsPlaybackHint}
                value={nativeVoiceUri}
                disabled={!speechSupported}
                onChange={(event) => onVoiceChange(event.target.value)}
              >
                <option value="">{strings.ttsVoiceAuto}</option>
                {nativeVoices.map((voice) => (
                  <option
                    key={`${voice.voiceURI}|${voice.lang}|${voice.name}`}
                    value={voice.voiceURI}
                  >
                    {voice.name} ({voice.lang})
                  </option>
                ))}
              </select>
            </div>

            <div className="dock-panel-section">
              <div className="dock-panel-row">
                <label htmlFor="tts-speed" className="dock-panel-label">
                  {strings.ttsSpeed}
                </label>
                <span className="range-value dock-panel-value">
                  {speed.toFixed(2)}×
                </span>
              </div>
              <input
                id="tts-speed"
                type="range"
                min={0.75}
                max={1.5}
                step={0.05}
                value={speed}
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
