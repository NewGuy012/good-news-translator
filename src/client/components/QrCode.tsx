import { useEffect, useMemo, useRef, useState } from "react";
import { encode } from "uqr";
import type { Strings } from "../lib/i18n.ts";
import { CloseIcon } from "./TranscriptFeed.tsx";

interface QrCodeProps {
  value: string;
  size?: number;
  label?: string;
}

function QrCode({ value, size = 220, label }: QrCodeProps) {
  const { viewSize, path } = useMemo(() => {
    const matrix = encode(value, { ecc: "M" });
    const q = 2;
    const cmds: string[] = [];
    for (let y = 0; y < matrix.size; y++) {
      const row = matrix.data[y];
      for (let x = 0; x < row.length;) {
        if (!row[x]) {
          x += 1;
          continue;
        }
        const start = x;
        while (x < row.length && row[x]) x += 1;
        cmds.push(`M${start + q} ${y + q}h${x - start}v1h-${x - start}z`);
      }
    }
    return { viewSize: matrix.size + q * 2, path: cmds.join("") };
  }, [value]);

  return (
    <svg
      width={size}
      height={size}
      viewBox={`0 0 ${viewSize} ${viewSize}`}
      role="img"
      aria-label={label ?? `QR code for ${value}`}
      className="qr-svg"
    >
      <rect x={0} y={0} width={viewSize} height={viewSize} fill="#FFFFFF" />
      <path d={path} fill="#0f172a" />
    </svg>
  );
}

export function LinkIcon() {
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
      <path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71" />
      <path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71" />
    </svg>
  );
}

interface ShareQrModalProps {
  roomId: string;
  listenerUrl: string;
  strings: Strings;
  onClose: () => void;
}

export function ShareQrModal({
  roomId,
  listenerUrl,
  strings,
  onClose,
}: ShareQrModalProps) {
  const [copiedLink, setCopiedLink] = useState(false);
  const copyTimerRef = useRef<number | null>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onCloseRef.current();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) clearTimeout(copyTimerRef.current);
    };
  }, []);

  async function handleCopyLink(): Promise<void> {
    try {
      await navigator.clipboard.writeText(listenerUrl);
      if (copyTimerRef.current !== null) clearTimeout(copyTimerRef.current);
      setCopiedLink(true);
      copyTimerRef.current = window.setTimeout(() => {
        copyTimerRef.current = null;
        setCopiedLink(false);
      }, 1800);
    } catch {
      // Ignore clipboard errors.
    }
  }

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        className="modal-card modal-qr printable-qr"
        role="dialog"
        aria-modal="true"
        aria-labelledby="qr-title"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="modal-header">
          <h2 id="qr-title">{strings.shareTitle}</h2>
          <button
            type="button"
            className="icon-btn no-print"
            aria-label={strings.close}
            onClick={onClose}
          >
            <CloseIcon />
          </button>
        </div>
        <div className="modal-body modal-qr-body">
          <p className="qr-room-label">/{roomId}</p>
          <div className="qr-frame">
            <QrCode value={listenerUrl} size={200} label={listenerUrl} />
          </div>
          <p className="qr-caption">{strings.qrCaption}</p>
          <code className="qr-url">{listenerUrl}</code>
          <div className="modal-actions no-print">
            <button
              type="button"
              className="btn-primary"
              onClick={() => void handleCopyLink()}
            >
              {copiedLink ? strings.copied : strings.copyLink}
            </button>
            <button
              type="button"
              className="btn-secondary"
              onClick={() => window.print()}
            >
              {strings.printQr}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
