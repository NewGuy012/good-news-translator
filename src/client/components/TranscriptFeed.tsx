import { useEffect, useRef, useState } from "react";
import {
  type Lang,
  type TranscriptSegment,
  formatDirectionLabel,
  formatTranscript,
} from "../../shared/protocol.ts";
import type { Strings } from "../lib/i18n.ts";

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
  URL.revokeObjectURL(url);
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
  const stickBottomRef = useRef(true);
  const copyTimerRef = useRef<number | null>(null);
  const [copied, setCopied] = useState(false);
  const [showJumpLive, setShowJumpLive] = useState(false);

  const lastSegmentId = segments[segments.length - 1]?.id;
  const hasContent =
    segments.length > 0 ||
    Boolean(interim?.translatedText || interim?.sourceText);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) clearTimeout(copyTimerRef.current);
    };
  }, []);

  useEffect(() => {
    if (!hasContent) {
      setShowJumpLive(false);
      return;
    }
    if (!stickBottomRef.current) {
      setShowJumpLive(true);
      return;
    }
    const el = scrollerRef.current;
    if (!el) return;
    el.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
  }, [
    hasContent,
    lastSegmentId,
    segments.length,
    interim?.translatedText,
    interim?.sourceText,
  ]);

  function handleScroll(): void {
    const el = scrollerRef.current;
    if (!el) return;
    const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    const atBottom = distanceFromBottom < 80;
    stickBottomRef.current = atBottom;
    setShowJumpLive(!atBottom && hasContent);
  }

  function handleJumpToLive(): void {
    stickBottomRef.current = true;
    setShowJumpLive(false);
    const el = scrollerRef.current;
    if (el) {
      el.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
    }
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
          <div className="toolbar-actions">
            <button
              type="button"
              className="btn-chip"
              onClick={() => void handleCopy()}
              disabled={segments.length === 0}
            >
              {copied ? strings.copied : strings.copyTranscript}
            </button>
            <button
              type="button"
              className="btn-chip"
              onClick={() => exportTranscriptFile(segments, "txt", roomId)}
              disabled={segments.length === 0}
            >
              .txt
            </button>
            <button
              type="button"
              className="btn-chip"
              onClick={() => exportTranscriptFile(segments, "md", roomId)}
              disabled={segments.length === 0}
            >
              .md
            </button>
            {onClear ? (
              <button
                type="button"
                className="btn-chip btn-chip-danger"
                onClick={onClear}
                disabled={segments.length === 0 && !interim}
              >
                {strings.clearTranscript}
              </button>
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
                  <p className="segment-translated" lang={seg.tgtLang}>
                    {seg.translatedText || seg.sourceText}
                  </p>
                  {bilingual && seg.sourceText ? (
                    <p className="segment-source" lang={seg.srcLang}>
                      {seg.sourceText}
                    </p>
                  ) : null}
                </article>
              );
            })}

            {interim && (interim.translatedText || interim.sourceText) ? (
              <article className="segment-row segment-interim">
                <div className="segment-meta">
                  <span className="interim-dot" aria-hidden="true" />
                  <span>{strings.translatingStatus}</span>
                </div>
                <p className="segment-translated" lang={interim.tgtLang}>
                  {interim.translatedText || interim.sourceText}
                </p>
                {bilingual && interim.sourceText && interim.translatedText ? (
                  <p className="segment-source" lang={interim.srcLang}>
                    {interim.sourceText}
                  </p>
                ) : null}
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
