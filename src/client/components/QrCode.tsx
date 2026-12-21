import { useMemo } from "react";
import { encode } from "uqr";

interface QrCodeProps {
  value: string;
  size?: number;
  label?: string;
}

export function QrCode({ value, size = 220, label }: QrCodeProps) {
  const matrix = useMemo(() => encode(value, { ecc: "M" }), [value]);
  const quietZone = 2;
  const viewSize = matrix.size + quietZone * 2;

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
      {matrix.data.map((row, y) =>
        row.map((cell, x) =>
          cell ? (
            <rect
              key={`${x}-${y}`}
              x={x + quietZone}
              y={y + quietZone}
              width={1}
              height={1}
              fill="#0f172a"
            />
          ) : null,
        ),
      )}
    </svg>
  );
}
