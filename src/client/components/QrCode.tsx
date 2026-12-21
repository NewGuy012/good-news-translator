import { useMemo } from "react";
import { encode } from "uqr";

interface QrCodeProps {
  value: string;
  size?: number;
  label?: string;
}

export function QrCode({ value, size = 220, label }: QrCodeProps) {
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
