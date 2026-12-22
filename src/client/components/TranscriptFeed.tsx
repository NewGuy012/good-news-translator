import { useEffect, useRef, useState } from "react";
import {
  type Lang,
  type TranscriptSegment,
  formatDirectionLabel,
  formatTranscript,
} from "../../shared/protocol.ts";
import type { Strings } from "../lib/i18n.ts";

export function CloseIcon() {
  return (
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
  );
}

function DownloadIcon() {
  return (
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
  );
}

function DropdownArrowIcon() {
  return (
    <svg
      width="12"
      height="12"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="m6 9 6 6 6-6" />
    </svg>
  );
}

export interface InterimCaption {
  srcLang: Lang;
  tgtLang: Lang;
  sourceText: string;
  translatedText: string;
  stage?: "listening" | "translating";
}

export const MIN_FONT_SCALE = 0.9;
export const MAX_FONT_SCALE = 2.0;
export const FONT_SCALE_STEP = 0.1;

export function clampFontScale(value: number): number {
  return Math.min(MAX_FONT_SCALE, Math.max(MIN_FONT_SCALE, +value.toFixed(1)));
}

interface TranscriptFeedProps {
  roomId: string;
  segments: TranscriptSegment[];
  interim: InterimCaption | null;
  bilingual: boolean;
  fontScale: number;
  onFontScaleChange?: (fontScale: number) => void;
  strings: Strings;
  variant?: "listener" | "host";
  onClear?: () => void;
  replayingId?: string | null;
  onReplay?: (segment: TranscriptSegment) => void;
}

export function exportTranscriptFile(
  segments: readonly TranscriptSegment[],
  format: "txt" | "md",
  roomId: string,
): void {
  if (segments.length === 0) return;
  const content = formatTranscript(segments, format, roomId);
  const mime =
    format === "md"
      ? "text/markdown;charset=utf-8"
      : "text/plain;charset=utf-8";
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = `good-news-${roomId}.${format}`;
  link.click();
  // Defer revoke so iOS Safari finishes reading the Blob URL before it is freed.
  window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

export async function copyTranscriptText(
  segments: readonly TranscriptSegment[],
  roomId: string,
): Promise<boolean> {
  if (segments.length === 0) return false;
  const text = formatTranscript(segments, "txt", roomId);
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    // Clipboard API may be blocked in insecure contexts.
    return false;
  }
}

export function useCopyFeedback(): {
  copied: boolean;
  triggerCopy: (action: () => Promise<boolean>) => Promise<void>;
} {
  const [copied, setCopied] = useState(false);
  const timerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) clearTimeout(timerRef.current);
    };
  }, []);

  async function triggerCopy(action: () => Promise<boolean>): Promise<void> {
    if (!(await action())) return;
    if (timerRef.current !== null) clearTimeout(timerRef.current);
    setCopied(true);
    timerRef.current = window.setTimeout(() => {
      timerRef.current = null;
      setCopied(false);
    }, 1800);
  }

  return { copied, triggerCopy };
}

interface TranscriptExportMenuProps {
  roomId: string;
  segments: readonly TranscriptSegment[];
  strings: Strings;
  buttonClassName: string;
  disabled?: boolean;
  onClear?: () => void;
  clearDisabled?: boolean;
}

function TranscriptExportMenu({
  roomId,
  segments,
  strings,
  buttonClassName,
  disabled,
  onClear,
  clearDisabled,
}: TranscriptExportMenuProps) {
  const menuRef = useRef<HTMLDivElement | null>(null);
  const [open, setOpen] = useState(false);
  const { copied, triggerCopy } = useCopyFeedback();

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    const onPointerDown = (event: PointerEvent) => {
      if (!menuRef.current?.contains(event.target as Node)) {
        setOpen(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    document.addEventListener("pointerdown", onPointerDown);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      document.removeEventListener("pointerdown", onPointerDown);
    };
  }, [open]);

  function handleCopy(): Promise<void> {
    return triggerCopy(() => copyTranscriptText(segments, roomId));
  }

  return (
    <div className="popover-anchor" ref={menuRef}>
      <button
        type="button"
        className={buttonClassName}
        aria-label={strings.exportTranscript}
        title={strings.exportTranscript}
        aria-haspopup="menu"
        aria-expanded={open}
        disabled={disabled ?? segments.length === 0}
        onClick={() => setOpen((prev) => !prev)}
      >
        <DownloadIcon />
        <DropdownArrowIcon />
      </button>
      {open ? (
        <div
          className="popover-menu"
          role="menu"
          aria-label={strings.exportTranscript}
        >
          <button
            type="button"
            role="menuitem"
            className="popover-item"
            disabled={segments.length === 0}
            onClick={() => void handleCopy()}
          >
            <span>{copied ? strings.copied : strings.copyTranscript}</span>
          </button>
          <button
            type="button"
            role="menuitem"
            className="popover-item"
            disabled={segments.length === 0}
            onClick={() => {
              exportTranscriptFile(segments, "txt", roomId);
              setOpen(false);
            }}
          >
            <span>{strings.downloadTxt}</span>
          </button>
          <button
            type="button"
            role="menuitem"
            className="popover-item"
            disabled={segments.length === 0}
            onClick={() => {
              exportTranscriptFile(segments, "md", roomId);
              setOpen(false);
            }}
          >
            <span>{strings.downloadMd}</span>
          </button>
          {onClear ? (
            <>
              <div className="popover-divider" role="separator" />
              <button
                type="button"
                role="menuitem"
                className="popover-item popover-item-danger"
                disabled={clearDisabled}
                onClick={() => {
                  setOpen(false);
                  onClear();
                }}
              >
                <span>{strings.clearTranscript}</span>
              </button>
            </>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

export function formatLocalTime(ts: number): string {
  if (!Number.isFinite(ts) || ts <= 0) return "";
  return new Date(ts).toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function TranscriptFeed({
  roomId,
  segments,
  interim,
  bilingual,
  fontScale,
  onFontScaleChange,
  strings,
  variant = "listener",
  onClear,
  replayingId = null,
  onReplay,
}: TranscriptFeedProps) {
  const scrollerRef = useRef<HTMLDivElement | null>(null);
  const stickBottomRef = useRef(true);
  const initialScrolledRef = useRef(false);
  const lastScrollTopRef = useRef(0);
  const programmaticScrollRef = useRef(false);
  const scrollEndTimerRef = useRef<number | null>(null);
  const [showJumpLive, setShowJumpLive] = useState(false);

  const lastSegmentId = segments[segments.length - 1]?.id;
  const hasContent =
    segments.length > 0 ||
    Boolean(interim?.translatedText || interim?.sourceText);

  useEffect(() => {
    return () => {
      if (scrollEndTimerRef.current !== null) {
        clearTimeout(scrollEndTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (scrollEndTimerRef.current !== null) {
      clearTimeout(scrollEndTimerRef.current);
      scrollEndTimerRef.current = null;
    }
    initialScrolledRef.current = false;
    stickBottomRef.current = true;
    lastScrollTopRef.current = 0;
    programmaticScrollRef.current = false;
    setShowJumpLive(false);
  }, [roomId]);

  function scrollToBottom(behavior: ScrollBehavior): void {
    const el = scrollerRef.current;
    if (!el) return;
    programmaticScrollRef.current = true;
    if (scrollEndTimerRef.current !== null) {
      clearTimeout(scrollEndTimerRef.current);
    }
    el.scrollTo({ top: el.scrollHeight, behavior });
    lastScrollTopRef.current = el.scrollTop;
    scrollEndTimerRef.current = window.setTimeout(
      () => {
        scrollEndTimerRef.current = null;
        programmaticScrollRef.current = false;
        if (scrollerRef.current) {
          lastScrollTopRef.current = scrollerRef.current.scrollTop;
        }
      },
      behavior === "smooth" ? 1_000 : 60,
    );
  }

  useEffect(() => {
    if (!hasContent) {
      setShowJumpLive(false);
      return;
    }
    if (!initialScrolledRef.current) {
      initialScrolledRef.current = true;
      stickBottomRef.current = true;
      scrollToBottom("instant");
      return;
    }
    if (!stickBottomRef.current) {
      setShowJumpLive(true);
      return;
    }
    scrollToBottom("smooth");
  }, [
    hasContent,
    lastSegmentId,
    segments.length,
    interim?.translatedText,
    interim?.sourceText,
  ]);

  useEffect(() => {
    if (!hasContent || !stickBottomRef.current) return;
    scrollToBottom("instant");
  }, [fontScale, bilingual, hasContent]);

  function handleScroll(): void {
    const el = scrollerRef.current;
    if (!el) return;
    const currentTop = el.scrollTop;
    const scrollingUp = currentTop < lastScrollTopRef.current - 2;
    lastScrollTopRef.current = currentTop;
    const distanceFromBottom = el.scrollHeight - currentTop - el.clientHeight;
    const atBottom = distanceFromBottom < 80;
    if (atBottom) {
      programmaticScrollRef.current = false;
      stickBottomRef.current = true;
      setShowJumpLive(false);
      return;
    }
    if (scrollingUp) {
      programmaticScrollRef.current = false;
      stickBottomRef.current = false;
      setShowJumpLive(hasContent);
      return;
    }
    if (!programmaticScrollRef.current) {
      stickBottomRef.current = false;
      setShowJumpLive(hasContent);
    }
  }

  function handleJumpToLive(): void {
    stickBottomRef.current = true;
    setShowJumpLive(false);
    scrollToBottom("smooth");
  }

  return (
    <section
      className={
        variant === "host"
          ? "transcript-stream transcript-stream-host"
          : "transcript-stream transcript-stream-listener"
      }
    >
      {variant === "host" ? (
        <div className="transcript-toolbar">
          <span className="muted-count">
            {strings.transcriptTitle}
            {segments.length > 0 ? ` (${segments.length})` : ""}
          </span>
          <div className="transcript-toolbar-actions no-print">
            {onFontScaleChange ? (
              <div
                className="dock-font-group"
                role="group"
                aria-label={strings.textSizeLabel}
              >
                <button
                  type="button"
                  className="dock-icon-btn"
                  aria-label={strings.decreaseTextSize}
                  title={strings.decreaseTextSize}
                  disabled={fontScale <= MIN_FONT_SCALE}
                  onClick={() =>
                    onFontScaleChange(
                      clampFontScale(fontScale - FONT_SCALE_STEP),
                    )
                  }
                >
                  A-
                </button>
                <button
                  type="button"
                  className="dock-icon-btn"
                  aria-label={strings.increaseTextSize}
                  title={strings.increaseTextSize}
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
            ) : null}
            <TranscriptExportMenu
              roomId={roomId}
              segments={segments}
              strings={strings}
              buttonClassName="icon-btn export-menu-btn"
              disabled={segments.length === 0 && !(onClear && interim)}
              onClear={onClear}
              clearDisabled={segments.length === 0 && !interim}
            />
          </div>
        </div>
      ) : null}

      <div className="transcript-viewport">
        <div
          ref={scrollerRef}
          onScroll={handleScroll}
          className="transcript-scroll"
          style={{ fontSize: `${fontScale}rem` }}
        >
          <div className="transcript-column">
            {!hasContent ? (
              <p className="empty-state">{strings.noTranscriptYet}</p>
            ) : null}

            {segments.map((seg, idx) => {
              const prev = idx > 0 ? segments[idx - 1] : null;
              const showDir =
                !prev ||
                prev.srcLang !== seg.srcLang ||
                prev.tgtLang !== seg.tgtLang;
              const isLatest = idx === segments.length - 1 && !interim;
              return (
                <article
                  key={seg.id}
                  className={
                    isLatest ? "segment-row segment-latest" : "segment-row"
                  }
                >
                  <div className="segment-meta">
                    <time>{formatLocalTime(seg.ts)}</time>
                    {showDir ? (
                      <span className="segment-dir">
                        {formatDirectionLabel(seg.srcLang, seg.tgtLang)}
                      </span>
                    ) : null}
                  </div>
                  {bilingual && seg.sourceText && seg.translatedText ? (
                    <p className="segment-source" lang={seg.srcLang}>
                      {seg.sourceText}
                    </p>
                  ) : null}
                  {(() => {
                    const text = seg.translatedText || seg.sourceText;
                    const translatedEl = (
                      <p
                        className="segment-translated"
                        lang={seg.translatedText ? seg.tgtLang : seg.srcLang}
                      >
                        {text}
                      </p>
                    );
                    if (!onReplay || !text) return translatedEl;
                    const isReplaying = replayingId === seg.id;
                    const label = isReplaying
                      ? strings.stopReplaySegment
                      : strings.replaySegment;
                    return (
                      <div className="segment-translated-row">
                        <button
                          type="button"
                          className={
                            isReplaying
                              ? "segment-replay-btn segment-replay-active no-print"
                              : "segment-replay-btn no-print"
                          }
                          aria-label={label}
                          title={label}
                          aria-pressed={isReplaying}
                          onClick={() => onReplay(seg)}
                        >
                          {isReplaying ? (
                            <svg
                              width="13"
                              height="13"
                              viewBox="0 0 24 24"
                              fill="currentColor"
                              aria-hidden="true"
                            >
                              <rect x="6" y="6" width="12" height="12" rx="2" />
                            </svg>
                          ) : (
                            <svg
                              width="15"
                              height="15"
                              viewBox="0 0 24 24"
                              fill="none"
                              stroke="currentColor"
                              strokeWidth="2"
                              strokeLinecap="round"
                              strokeLinejoin="round"
                              aria-hidden="true"
                            >
                              <polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5" />
                              <path d="M15.54 8.46a5 5 0 0 1 0 7.07" />
                            </svg>
                          )}
                        </button>
                        {translatedEl}
                      </div>
                    );
                  })()}
                </article>
              );
            })}

            {interim && (interim.translatedText || interim.sourceText) ? (
              <article className="segment-row segment-interim">
                <div className="segment-meta">
                  <span className="interim-dot" aria-hidden="true" />
                  <span>
                    {interim.stage === "translating" || interim.translatedText
                      ? strings.translatingStatus
                      : strings.listeningStatus}
                  </span>
                </div>
                {bilingual && interim.sourceText && interim.translatedText ? (
                  <p className="segment-source" lang={interim.srcLang}>
                    {interim.sourceText}
                  </p>
                ) : null}
                <p
                  className="segment-translated"
                  lang={
                    interim.translatedText ? interim.tgtLang : interim.srcLang
                  }
                >
                  {interim.translatedText || interim.sourceText}
                </p>
              </article>
            ) : null}
          </div>
        </div>

        {showJumpLive ? (
          <button
            type="button"
            className="jump-live-btn"
            onClick={handleJumpToLive}
          >
            <svg
              width="14"
              height="14"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2.4"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <path d="M12 5v14M5 12l7 7 7-7" />
            </svg>
            <span>{strings.jumpToLive}</span>
          </button>
        ) : null}
      </div>
    </section>
  );
}
