"use client";

import { useMemo } from "react";
import QRCode from "qrcode";

/**
 * A QR code drawn as one SVG path (P07-M04): dark modules on white with the 4-module quiet zone the standard asks
 * for, so phone cameras read it in either theme. The text it holds is also shown beside it for people who type it.
 */
export function QrCode({ text, size = 240, label }: { text: string; size?: number; label: string }) {
  const { d, n } = useMemo(() => {
    const q = QRCode.create(text, { errorCorrectionLevel: "M" });
    const count = q.modules.size;
    let path = "";
    for (let r = 0; r < count; r++) {
      for (let c = 0; c < count; c++) if (q.modules.get(r, c)) path += `M${c + 4} ${r + 4}h1v1h-1z`;
    }
    return { d: path, n: count + 8 };
  }, [text]);
  return (
    <svg width={size} height={size} viewBox={`0 0 ${n} ${n}`} role="img" aria-label={label} shapeRendering="crispEdges" data-testid="enroll-qr">
      <rect width={n} height={n} fill="#fff" />
      <path d={d} fill="#000" />
    </svg>
  );
}
