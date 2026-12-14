import { END_ZONE_M, FIELD_LENGTH_M, FIELD_WIDTH_M, YARD_M } from "@kinetics/field";
import type { ReactNode } from "react";

const PAD = 3; // metres of surround drawn outside the sidelines

/**
 * Deliberately basic American football field for the walking skeleton
 * (CLAUDE.md: not the product design). Drawn in field-frame metres, so
 * children can be placed directly at telemetry (x, y).
 */
export function Field({ label, children }: { label: string; children?: ReactNode }) {
  const lines: number[] = [];
  for (let yd = 10; yd <= 110; yd += 5) lines.push(yd * YARD_M);
  const numbers = [10, 20, 30, 40, 50, 40, 30, 20, 10];
  return (
    <svg
      viewBox={`${-PAD} ${-PAD} ${FIELD_LENGTH_M + 2 * PAD} ${FIELD_WIDTH_M + 2 * PAD}`}
      role="img"
      aria-label={label}
      className="w-full h-auto block rounded-2xl"
      style={{ background: "#16331F" }}
    >
      <rect x={0} y={0} width={FIELD_LENGTH_M} height={FIELD_WIDTH_M} fill="#2E6B3C" />
      <rect x={0} y={0} width={END_ZONE_M} height={FIELD_WIDTH_M} fill="#1E3A5F" />
      <rect x={FIELD_LENGTH_M - END_ZONE_M} y={0} width={END_ZONE_M} height={FIELD_WIDTH_M} fill="#1E3A5F" />
      <g stroke="#FEFEFE" strokeOpacity={0.85}>
        {lines.map((x) => (
          <line key={x} x1={x} y1={0} x2={x} y2={FIELD_WIDTH_M} strokeWidth={x === 10 * YARD_M || x === 110 * YARD_M ? 0.5 : 0.2} />
        ))}
      </g>
      <rect x={0} y={0} width={FIELD_LENGTH_M} height={FIELD_WIDTH_M} fill="none" stroke="#FEFEFE" strokeWidth={0.5} />
      <g fill="#FEFEFE" fillOpacity={0.9} fontSize={3.2} fontWeight={800} textAnchor="middle" fontFamily="Inter Variable, Inter, system-ui, sans-serif">
        {numbers.map((n, i) => (
          <text key={i} x={(20 + i * 10) * YARD_M} y={FIELD_WIDTH_M - 3}>
            {n}
          </text>
        ))}
      </g>
      {children}
    </svg>
  );
}
