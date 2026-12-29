import {
  MAX_VALID_TS_MS,
  type TranscriptSegment,
  formatDirectionLabel,
} from "../../shared/protocol.ts";

function formatClock(ts: number): string {
  if (!Number.isFinite(ts) || Math.abs(ts) > MAX_VALID_TS_MS) {
    return "--:--:--";
  }
  return new Date(ts).toISOString().slice(11, 19);
}

export function formatTranscript(
  segments: readonly TranscriptSegment[],
  format: "txt" | "md",
  roomId?: string,
): string {
  if (format === "md") {
    const title = roomId
      ? `# Good News Translator — ${roomId}`
      : "# Good News Translator";
    const lines = segments.map((seg) => {
      const header = `**[${formatClock(seg.ts)}] ${formatDirectionLabel(seg.srcLang, seg.tgtLang)}**`;
      const quotedSource = seg.sourceText
        ? `\n> ${seg.sourceText.replace(/\r?\n/g, "\n> ")}`
        : "";
      return `${header}\n${seg.translatedText}${quotedSource}`;
    });
    return [title, ...lines].join("\n\n").trim() + "\n";
  }
  return (
    segments
      .map((seg) => {
        const header = `[${formatClock(seg.ts)}] (${formatDirectionLabel(seg.srcLang, seg.tgtLang)})`;
        return seg.sourceText
          ? `${header}\n${seg.translatedText}\n(${seg.sourceText})`
          : `${header}\n${seg.translatedText}`;
      })
      .join("\n\n") + (segments.length > 0 ? "\n" : "")
  );
}
