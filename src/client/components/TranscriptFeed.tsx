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

export interface InterimCaption {
  srcLang: Lang;
  tgtLang: Lang;
  sourceText: string;
  translatedText: string;
}

interface TranscriptFeedProps {
  roomId: string;
  segments: TranscriptSegment[];
  interim: InterimCaption | null;
  bilingual: boolean;
  fontScale: number;
  strings: Strings;
  variant?: "listener" | "host";
  onClear?: () => void;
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

function formatTime(ts: number): string {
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
  strings,
  variant = "listener",
  onClear,
}: TranscriptFeedProps) {
  const scrollerRef = useRef<HTMLDivElement | null>(null);
  const exportMenuRef = useRef<HTMLDivElement | null>(null);
  const stickBottomRef = useRef(true);
  const initialScrolledRef = useRef(false);
  const lastScrollTopRef = useRef(0);
  const programmaticScrollRef = useRef(false);
  const scrollEndTimerRef = useRef<number | null>(null);
  const copyTimerRef = useRef<number | null>(null);
  const [copied, setCopied] = useState(false);
  const [showExport, setShowExport] = useState(false);
  const [showJumpLive, setShowJumpLive] = useState(false);

  const lastSegmentId = segments[segments.length - 1]?.id;
  const hasContent =
    segments.length > 0 ||
    Boolean(interim?.translatedText || interim?.sourceText);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) clearTimeout(copyTimerRef.current);
      if (scrollEndTimerRef.current !== null) {
        clearTimeout(scrollEndTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (!showExport) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setShowExport(false);
    };
    const onPointerDown = (event: PointerEvent) => {
      if (!exportMenuRef.current?.contains(event.target as Node)) {
        setShowExport(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    document.addEventListener("pointerdown", onPointerDown);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      document.removeEventListener("pointerdown", onPointerDown);
    };
  }, [showExport]);

  useEffect(() => {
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
          <div className="popover-anchor" ref={exportMenuRef}>
            <button
              type="button"
              className="btn-chip"
              aria-label={strings.exportTranscript}
              aria-haspopup="menu"
              aria-expanded={showExport}
              disabled={segments.length === 0 && !(onClear && interim)}
              onClick={() => setShowExport((open) => !open)}
            >
              <span>{strings.exportShort}</span>
              <svg
                width="14"
                height="14"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2.1"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <path d="m6 9 6 6 6-6" />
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
                  disabled={segments.length === 0}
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
                  disabled={segments.length === 0}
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
                  disabled={segments.length === 0}
                  onClick={() => {
                    exportTranscriptFile(segments, "md", roomId);
                    setShowExport(false);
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
                      disabled={segments.length === 0 && !interim}
                      onClick={() => {
                        setShowExport(false);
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
                    <time>{formatTime(seg.ts)}</time>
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
                  <p className="segment-translated" lang={seg.tgtLang}>
                    {seg.translatedText || seg.sourceText}
                  </p>
                </article>
              );
            })}

            {interim && (interim.translatedText || interim.sourceText) ? (
              <article className="segment-row segment-interim">
                <div className="segment-meta">
                  <span className="interim-dot" aria-hidden="true" />
                  <span>{strings.translatingStatus}</span>
                </div>
                {bilingual && interim.sourceText && interim.translatedText ? (
                  <p className="segment-source" lang={interim.srcLang}>
                    {interim.sourceText}
                  </p>
                ) : null}
                <p className="segment-translated" lang={interim.tgtLang}>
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
