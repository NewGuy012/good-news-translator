import { useEffect, useRef, useState } from "react";
import {
  type Lang,
  type TranscriptSegment,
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
  onClear?: () => void;
}

function downloadFile(filename: string, content: string, mime: string): void {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.click();
  URL.revokeObjectURL(url);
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
  onClear,
}: TranscriptFeedProps) {
  const scrollerRef = useRef<HTMLDivElement | null>(null);
  const stickBottomRef = useRef(true);
  const copyTimerRef = useRef<number | null>(null);
  const [copied, setCopied] = useState(false);

  const lastSegmentId = segments[segments.length - 1]?.id;

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) clearTimeout(copyTimerRef.current);
    };
  }, []);

  useEffect(() => {
    if (!stickBottomRef.current) return;
    if (
      segments.length === 0 &&
      !interim?.translatedText &&
      !interim?.sourceText
    ) {
      return;
    }
    const el = scrollerRef.current;
    if (!el) return;
    el.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
  }, [
    lastSegmentId,
    segments.length,
    interim?.translatedText,
    interim?.sourceText,
  ]);

  function handleScroll(): void {
    const el = scrollerRef.current;
    if (!el) return;
    const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    stickBottomRef.current = distanceFromBottom < 80;
  }

  async function handleCopy(): Promise<void> {
    if (segments.length === 0) return;
    const text = formatTranscript(segments, "txt", roomId);
    try {
      await navigator.clipboard.writeText(text);
      if (copyTimerRef.current !== null) clearTimeout(copyTimerRef.current);
      setCopied(true);
      copyTimerRef.current = window.setTimeout(() => {
        copyTimerRef.current = null;
        setCopied(false);
      }, 1800);
    } catch {
      // Clipboard API may be blocked in insecure contexts.
    }
  }

  function handleExport(format: "txt" | "md"): void {
    if (segments.length === 0) return;
    const content = formatTranscript(segments, format, roomId);
    const mime =
      format === "md"
        ? "text/markdown;charset=utf-8"
        : "text/plain;charset=utf-8";
    downloadFile(`good-news-${roomId}.${format}`, content, mime);
  }

  return (
    <section className="transcript-card">
      <div className="transcript-toolbar">
        <span className="muted-count">
          {strings.transcriptTitle}
          {segments.length > 0 ? ` (${segments.length})` : ""}
        </span>
        <div className="toolbar-actions">
          <button
            type="button"
            className="btn-chip"
            onClick={handleCopy}
            disabled={segments.length === 0}
          >
            {copied ? strings.copied : strings.copyTranscript}
          </button>
          <button
            type="button"
            className="btn-chip"
            onClick={() => handleExport("txt")}
            disabled={segments.length === 0}
          >
            {strings.downloadTxt}
          </button>
          <button
            type="button"
            className="btn-chip"
            onClick={() => handleExport("md")}
            disabled={segments.length === 0}
          >
            {strings.downloadMd}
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

      <div
        ref={scrollerRef}
        onScroll={handleScroll}
        className="transcript-scroll"
        style={{ fontSize: `${fontScale}rem` }}
      >
        {segments.length === 0 && !interim ? (
          <p className="empty-state">{strings.noTranscriptYet}</p>
        ) : null}

        {segments.map((seg) => (
          <article key={seg.id} className="segment-item">
            <div className="segment-meta">
              <span>
                {seg.srcLang.toUpperCase()} → {seg.tgtLang.toUpperCase()}
              </span>
              <span>{formatTime(seg.ts)}</span>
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
        ))}

        {interim && (interim.translatedText || interim.sourceText) ? (
          <article className="segment-item segment-interim">
            <div className="segment-meta">
              <span>
                {interim.srcLang.toUpperCase()} →{" "}
                {interim.tgtLang.toUpperCase()}
              </span>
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
    </section>
  );
}
