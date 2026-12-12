/** Marker states: "live" is a current measured position; every other state is a last-known position. */
export type MarkerState = "live" | "no-fix" | "stale" | "offline";

/**
 * One athlete on the walking-skeleton field (field-frame metres). A last-known
 * position is never drawn as live: it is hollow and dashed, with a tag saying why.
 */
export function AthleteMarker(p: {
  deviceId: string;
  marker: string;
  x: number;
  y: number;
  seq: number | null;
  state: MarkerState;
  tag: string | null;
}) {
  const current = p.state === "live";
  return (
    <g
      data-testid="athlete-dot"
      data-device={p.deviceId}
      data-x={p.x.toFixed(2)}
      data-y={p.y.toFixed(2)}
      data-seq={p.seq ?? ""}
      data-state={p.state}
      opacity={current ? 1 : 0.75}
    >
      <circle
        cx={p.x}
        cy={p.y}
        r={1.5}
        fill={current ? "#0A0A0A" : "#16331F"}
        stroke="#FEFEFE"
        strokeWidth={0.3}
        strokeDasharray={current ? undefined : "0.5 0.4"}
      />
      <text x={p.x} y={p.y + 0.6} fontSize={1.6} fontWeight={800} textAnchor="middle" fill="#FEFEFE" fontFamily="Inter Variable, Inter, system-ui, sans-serif">
        {p.marker}
      </text>
      {p.tag && (
        <text x={p.x} y={p.y - 2.1} fontSize={1.2} fontWeight={700} textAnchor="middle" fill="#FEFEFE" fontFamily="Inter Variable, Inter, system-ui, sans-serif">
          {p.tag}
        </text>
      )}
    </g>
  );
}
