"use client";

import { useMemo, useRef, type PointerEvent, type ReactNode } from "react";
import { mpsToMph } from "@kinetics/field";
import { DASH } from "@/lib/format";
import type { HistoryPoint } from "@/lib/live-state";
import { cachedPeak, chartSeries, fmtElapsed, linePatterns, valueAt, type Marker, type Segment } from "@/lib/replay";
import { niceTicks, useWidth } from "../athlete/charts";

/*
 * P06-M01: speed and heart rate of up to three athletes over the shown part of
 * the recording, synchronized with the field: the same playhead, the same hover
 * time on both panels, drills shaded and coach marks as ▲. One measure per panel
 * (never two y-axes). Lines use the text ink; athletes differ by line pattern and
 * a direct label, never by colour alone. Values are stored samples (thinned by
 * keeping each step's lowest and highest value); gaps and unknown values break
 * the line. Keyboard and screen-reader users get the same values in the table.
 */

export interface ChartAthlete {
  deviceId: string;
  marker: string;
  label: string;
  points: HistoryPoint[];
  hasHr: boolean;
}

const DASHES = ["", "7 4", "2 3"];
const PATTERN_NAMES = ["solid", "dashed", "dotted"];
const LEFT = 44;
const RIGHT = 40;
const TOP = 14;
const BOTTOM = 22;
const PANEL_H = 150;
/** A value older than this at the hover time or playhead is not shown (no carrying values over gaps). */
const MAX_AGE_MS = 3000;

const speedPick = (p: HistoryPoint) => (p.speed === null ? null : mpsToMph(p.speed));
const hrPick = (p: HistoryPoint) => p.hr;

export function SyncCharts(p: {
  athletes: ChartAthlete[];
  /** Absolute device time (ms) of the recording start, and the shown part [from, to]. */
  start: number;
  from: number;
  to: number;
  pos: number;
  hover: number | null;
  setHover: (t: number | null) => void;
  onSeek: (abs: number) => void;
  segments: Segment[];
  markers: Marker[];
  simulatedHr: boolean;
}) {
  const [ref, w] = useWidth<HTMLDivElement>();
  // Depend on the charted athletes only (stable per selection), never on the playhead or hover (#29): the
  // heart-rate panel gets the same array on every frame, so its series are not recomputed.
  const { athletes } = p;
  const anyHr = useMemo(() => athletes.some((a) => a.hasHr && a.points.some((x) => x.hr !== null)), [athletes]);
  const hrAthletes = useMemo(() => athletes.filter((a) => a.hasHr), [athletes]);
  const rel = (abs: number) => fmtElapsed(abs - p.start);
  // One line pattern per athlete, assigned in the full comparison order and shared by the legend and every
  // panel, so a panel that leaves out an athlete (no heart-rate sensor) never shifts the others' patterns (#24).
  const patterns = linePatterns(p.athletes.map((a) => a.deviceId));
  const legend =
    p.athletes.length >= 2 ? (
      <ul className="flex flex-wrap gap-x-5 gap-y-1 text-xs" aria-label="Chart legend" data-testid="chart-legend">
        {p.athletes.map((a) => {
          const k = patterns.get(a.deviceId)!;
          return (
            <li key={a.deviceId} className="inline-flex items-center gap-2" data-testid="legend-item" data-device={a.deviceId} data-pattern={PATTERN_NAMES[k]}>
              <svg width={28} height={8} aria-hidden="true">
                <line x1={1} x2={27} y1={4} y2={4} stroke="var(--text)" strokeWidth={2} strokeDasharray={DASHES[k]} />
              </svg>
              <span className="num font-semibold">#{a.marker}</span> {a.label} <span className="muted">({PATTERN_NAMES[k]})</span>
            </li>
          );
        })}
      </ul>
    ) : null;

  return (
    <div ref={ref} className="flex flex-col gap-3" data-testid="sync-charts">
      {legend}
      <Panel
        title="Speed"
        unit="mph"
        pick={speedPick}
        floorZero
        w={w}
        {...p}
        patterns={patterns}
        rel={rel}
      />
      {anyHr ? (
        <Panel title={`Heart rate${p.simulatedHr ? " (simulated)" : ""}`} unit="bpm" pick={hrPick} w={w} {...p} athletes={hrAthletes} patterns={patterns} rel={rel} />
      ) : (
        <p className="text-sm muted" data-testid="chart-no-hr">Heart rate: {DASH} none of the charted athletes has a heart-rate reading in the recording.</p>
      )}
      <ValuesTable {...p} anyHr={anyHr} rel={rel} />
    </div>
  );
}

function Panel(p: {
  title: string;
  unit: string;
  pick: (h: HistoryPoint) => number | null;
  floorZero?: boolean;
  w: number;
  athletes: ChartAthlete[];
  from: number;
  to: number;
  pos: number;
  start: number;
  hover: number | null;
  setHover: (t: number | null) => void;
  onSeek: (abs: number) => void;
  segments: Segment[];
  markers: Marker[];
  /** Pattern index (into DASHES) of each athlete, by device id, from the full comparison order. */
  patterns: Map<string, number>;
  rel: (abs: number) => string;
}) {
  const svgRef = useRef<SVGSVGElement>(null);
  const span = Math.max(1, p.to - p.from);
  const plotW = Math.max(1, p.w - LEFT - RIGHT);
  const plotH = PANEL_H - TOP - BOTTOM;
  const maxPoints = Math.max(60, Math.floor(plotW));
  // Recomputed when the athletes, the shown part or the width change; not on every playhead step.
  const { athletes, pick, from, to } = p;
  const series = useMemo(() => athletes.map((a) => chartSeries(a.points, pick, from, to, maxPoints)), [athletes, pick, from, to, maxPoints]);
  let lo = Infinity;
  let hi = -Infinity;
  for (const s of series)
    for (const v of s) {
      if (v.v === null) continue;
      lo = Math.min(lo, v.v);
      hi = Math.max(hi, v.v);
    }
  const empty = lo > hi;
  if (empty) {
    lo = 0;
    hi = 1;
  }
  if (p.floorZero) lo = 0;
  else {
    lo = Math.floor((lo - 5) / 10) * 10;
    hi = Math.ceil((hi + 5) / 10) * 10;
  }
  const yTicks = niceTicks(lo, hi, 3);
  const top = Math.max(hi, yTicks[yTicks.length - 1]!);
  const X = (t: number) => LEFT + ((t - p.from) / span) * plotW;
  const Y = (v: number) => TOP + plotH - ((v - lo) / (top - lo || 1)) * plotH;
  const xTicks = niceTicks(0, span / 1000, Math.max(2, Math.floor(plotW / 110))).map((s) => p.from + s * 1000);

  const at = (clientX: number) => {
    const r = svgRef.current!.getBoundingClientRect();
    return Math.max(p.from, Math.min(p.to, p.from + ((clientX - r.left - LEFT) / plotW) * span));
  };
  const onMove = (e: PointerEvent<SVGSVGElement>) => p.setHover(at(e.clientX));

  const hoverVals =
    p.hover === null ? [] : p.athletes.map((a) => ({ a, v: valueAt(a.points, p.pick, p.hover!, MAX_AGE_MS) }));
  const fmt = (v: number) => (p.unit === "mph" ? v.toFixed(1) : String(Math.round(v)));
  const label = `${p.title} of ${p.athletes.map((a) => `#${a.marker}`).join(", ")} from ${p.rel(p.from)} to ${p.rel(p.to)}, in ${p.unit}. The table below gives the values at the playhead.`;

  return (
    <figure className="relative m-0" data-testid="sync-chart" data-measure={p.unit}>
      <figcaption className="text-xs muted mb-0.5" style={{ fontFamily: "var(--font-label)" }}>
        {p.title} · {p.unit}
      </figcaption>
      <svg
        ref={svgRef}
        width={p.w}
        height={PANEL_H}
        role="img"
        aria-label={label}
        className="block touch-none cursor-crosshair"
        onPointerMove={onMove}
        onPointerLeave={() => p.setHover(null)}
        onPointerUp={(e) => e.button === 0 && p.onSeek(at(e.clientX))}
      >
        {p.segments.map((s) => {
          const a = Math.max(p.from, p.start + s.from);
          const b = Math.min(p.to, p.start + s.to);
          if (b <= a) return null;
          return <rect key={s.id} x={X(a)} y={TOP} width={Math.max(1, X(b) - X(a))} height={plotH} fill="var(--subtle)" />;
        })}
        {yTicks.map((v) => (
          <g key={v}>
            <line x1={LEFT} x2={LEFT + plotW} y1={Y(v)} y2={Y(v)} stroke="var(--border)" strokeWidth={1} />
            <text x={LEFT - 6} y={Y(v) + 4} fontSize={11} textAnchor="end" fill="var(--text-2)" className="num">
              {v}
            </text>
          </g>
        ))}
        {xTicks.map((t) => (
          <text key={t} x={X(t)} y={PANEL_H - 6} fontSize={11} textAnchor="middle" fill="var(--text-2)" className="num">
            {p.rel(t)}
          </text>
        ))}
        {p.markers
          .filter((m) => m.kind === "mark" && p.start + m.at >= p.from && p.start + m.at <= p.to)
          .map((m) => (
            <path key={m.id} d={`M ${X(p.start + m.at)} ${TOP - 1} l 4 -8 h -8 z`} fill="var(--text-2)" />
          ))}
        {series.map((s, i) => {
          const id = p.athletes[i]!.deviceId;
          const k = p.patterns.get(id) ?? 0;
          return (
            <path key={id} d={pathOf(s, X, Y)} fill="none" stroke="var(--text)" strokeWidth={2} strokeDasharray={DASHES[k]} strokeLinejoin="round" data-testid="chart-line" data-device={id} data-pattern={PATTERN_NAMES[k]} />
          );
        })}
        {endLabels(series, X, Y, LEFT + plotW, TOP, TOP + plotH).map((l, i) => (
          <text key={i} x={l.x} y={l.y + 4} fontSize={11} fill="var(--text)" className="num font-semibold">
            #{p.athletes[l.i]!.marker}
          </text>
        ))}
        {empty && (
          <text x={LEFT + plotW / 2} y={TOP + plotH / 2} textAnchor="middle" fontSize={12} fill="var(--text-2)">
            No {p.title.toLowerCase()} readings in this part of the recording
          </text>
        )}
        {p.hover !== null && <line x1={X(p.hover)} x2={X(p.hover)} y1={TOP} y2={TOP + plotH} stroke="var(--text-2)" strokeDasharray="3 3" />}
        <line x1={X(p.pos)} x2={X(p.pos)} y1={TOP - 4} y2={TOP + plotH} stroke="var(--accent)" strokeWidth={2} data-testid="chart-playhead" />
      </svg>
      {p.hover !== null && (
        <Tip x={X(p.hover)} w={p.w}>
          <div className="num font-semibold">{p.rel(p.hover)}</div>
          {hoverVals.map(({ a, v }) => (
            <div key={a.deviceId} className="num">
              #{a.marker}: {v === null ? `${DASH} no reading` : `${fmt(v.v)} ${p.unit}`}
            </div>
          ))}
        </Tip>
      )}
    </figure>
  );
}

/** Direct labels at each line's last value, pushed apart vertically so they never overlap. */
function endLabels(series: { t: number; v: number | null }[][], X: (t: number) => number, Y: (v: number) => number, right: number, top: number, bottom: number) {
  const out: { i: number; x: number; y: number }[] = [];
  series.forEach((s, i) => {
    const last = [...s].reverse().find((v) => v.v !== null);
    if (last) out.push({ i, x: Math.min(right + 4, X(last.t) + 4), y: Y(last.v!) });
  });
  out.sort((a, b) => a.y - b.y);
  for (let k = 1; k < out.length; k++) if (out[k]!.y - out[k - 1]!.y < 12) out[k]!.y = out[k - 1]!.y + 12;
  const over = out.length ? out[out.length - 1]!.y - bottom : 0;
  if (over > 0) for (const l of out) l.y = Math.max(top, l.y - over);
  return out;
}

function pathOf(s: { t: number; v: number | null }[], X: (t: number) => number, Y: (v: number) => number) {
  let d = "";
  let pen = false;
  for (const p of s) {
    if (p.v === null) {
      pen = false;
      continue;
    }
    d += `${pen ? "L" : "M"}${X(p.t).toFixed(1)} ${Y(p.v).toFixed(1)} `;
    pen = true;
  }
  return d;
}

function Tip({ x, w, children }: { x: number; w: number; children: ReactNode }) {
  return (
    <div
      role="presentation"
      data-testid="chart-tip"
      className="pointer-events-none absolute z-10 top-4 rounded-lg px-2.5 py-1.5 text-xs shadow-md"
      style={{ left: Math.min(Math.max(0, x + 10), w - 150), background: "var(--surface)", border: "var(--border-w) solid var(--border)", color: "var(--text)" }}
    >
      {children}
    </div>
  );
}

function ValuesTable(p: {
  athletes: ChartAthlete[];
  from: number;
  to: number;
  pos: number;
  anyHr: boolean;
  rel: (abs: number) => string;
}) {
  const th = "text-left font-semibold px-3 py-1.5 whitespace-nowrap";
  const td = "px-3 py-1 whitespace-nowrap num";
  // Peaks are cached per track, measure and range (#29): playhead and hover frames never rescan the tracks.
  const peak = (a: ChartAthlete, measure: "speed" | "hr", pick: (h: HistoryPoint) => number | null) => cachedPeak(a.points, measure, pick, p.from, p.to);
  return (
    <details className="text-sm" data-testid="chart-table">
      <summary className="min-h-11 inline-flex items-center cursor-pointer font-semibold" data-tip="Chart values: the same values as a table, at the playhead and the highest in the shown part">
        Chart values as a table
      </summary>
      <div tabIndex={0} role="region" aria-label="Chart values" className="relative overflow-x-auto">
        <table className="w-full">
          <caption className="text-left text-xs muted pb-1">
            At the playhead ({p.rel(p.pos)}) and highest from {p.rel(p.from)} to {p.rel(p.to)}. Stored values only; “—” means no reading in the last 3 s.
          </caption>
          <thead className="muted">
            <tr>
              <th scope="col" className={th}>Athlete</th>
              <th scope="col" className={th}>Speed now</th>
              <th scope="col" className={th}>Highest speed</th>
              {p.anyHr && <th scope="col" className={th}>Heart rate now</th>}
              {p.anyHr && <th scope="col" className={th}>Highest heart rate</th>}
            </tr>
          </thead>
          <tbody>
            {p.athletes.map((a) => {
              const s = valueAt(a.points, speedPick, p.pos, MAX_AGE_MS);
              const sp = peak(a, "speed", speedPick);
              const h = a.hasHr ? valueAt(a.points, hrPick, p.pos, MAX_AGE_MS) : null;
              const hp = a.hasHr ? peak(a, "hr", hrPick) : null;
              return (
                <tr key={a.deviceId} data-testid="chart-row">
                  <td className={td}>#{a.marker} {a.label}</td>
                  <td className={td}>{s ? `${s.v.toFixed(1)} mph` : DASH}</td>
                  <td className={td}>{sp ? `${sp.v.toFixed(1)} mph at ${p.rel(sp.t)}` : DASH}</td>
                  {p.anyHr && <td className={td}>{!a.hasHr ? `${DASH} no sensor` : h ? `${Math.round(h.v)} bpm` : DASH}</td>}
                  {p.anyHr && <td className={td}>{!a.hasHr ? `${DASH} no sensor` : hp ? `${Math.round(hp.v)} bpm at ${p.rel(hp.t)}` : DASH}</td>}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </details>
  );
}
