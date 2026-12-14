"use client";

import { useMemo, useRef, useState, type PointerEvent } from "react";
import type { GroupSpacing, SpacingKey, SpatialResponse } from "@kinetics/metrics";
import { fmtElapsed } from "@/lib/replay";
import { nearestText, spacingMomentText, thinSeries, yardLineText, yd } from "@/lib/spatial-view";
import { niceTicks, useWidth } from "../athlete/charts";

/*
 * P06-M02: the group's spacing and spread over the window, one measure per panel (never two y-axes),
 * sharing one time axis and one moment line. Values are the per-second snapshots; a snapshot that did
 * not count (too few athletes on the field) breaks the line. Thinned by keeping each pixel's lowest
 * and highest value. The summary table under the charts gives the same numbers in text.
 *
 * #39: one moment is chosen for all four panels: by the time slider (arrow keys, Home, End), or by a
 * click or tap on a chart. The choice stays after the pointer or finger leaves; a mouse pointing at a
 * chart previews another moment until it leaves. The readout gives every value at the moment shown.
 */

const LEFT = 48;
const RIGHT = 16;
const TOP = 10;
const BOTTOM = 20;
const PANEL_H = 112;

const PANELS: { key: SpacingKey; title: string; unit: string; toUnit: (m: number) => number; fmt: (m: number) => string }[] = [
  { key: "widthM", title: "Width", unit: "yd", toUnit: yd, fmt: (m) => `${yd(m).toFixed(0)} yd` },
  { key: "depthM", title: "Depth", unit: "yd", toUnit: yd, fmt: (m) => `${yd(m).toFixed(0)} yd` },
  { key: "nearestM", title: "Nearest teammate (median)", unit: "yd", toUnit: yd, fmt: (m) => `${yd(m).toFixed(1)} yd` },
  { key: "centroidX", title: "Centre along the field", unit: "yd from the left goal line", toUnit: (m) => yd(m) - 10, fmt: yardLineText },
];

export function SpacingCharts({ data, spacing }: { data: SpatialResponse; spacing: GroupSpacing }) {
  const [ref, w] = useWidth<HTMLDivElement>();
  /** The chosen moment (persists); a mouse hovering a chart previews another one. */
  const [chosen, setChosen] = useState<number | null>(null);
  const [hover, setHover] = useState<number | null>(null);
  const from = Date.parse(data.window.from);
  const stepMs = data.params.stepS * 1000;
  const n = spacing.steps.length;
  const drills =
    data.window.kind === "session"
      ? data.windows.filter((x) => x.kind === "drill").map((x) => ({ id: x.id, a: (Date.parse(x.from) - from) / stepMs, b: (Date.parse(x.to) - from) / stepMs }))
      : [];
  const valid = (i: number | null) => (i !== null && i >= 0 && i < n ? i : null);
  const shown = valid(hover) ?? valid(chosen);
  const near = nearestText(spacing.nearestOf);
  // The nearest panel's wording follows who "nearest" is among (#40).
  const panels = PANELS.map((x) => (x.key === "nearestM" ? { ...x, title: `${near.label} (median)` } : x));
  const text = shown === null ? null : spacingMomentText(spacing.steps[shown] ?? null, shown, n, stepMs, spacing.nearestOf);
  const choose = (i: number) => {
    setChosen(i);
    setHover(null);
  };
  return (
    <div ref={ref} className="flex flex-col gap-1" data-testid="spacing-charts" data-moment={shown ?? ""}>
      {panels.map((p) => (
        <Panel key={p.key} panel={p} spacing={spacing} w={w} n={n} stepMs={stepMs} shown={shown} setHover={setHover} choose={choose} drills={drills} />
      ))}
      {n > 0 && (
        <label className="flex items-center gap-2 text-xs" style={{ paddingLeft: LEFT, paddingRight: RIGHT }}>
          <span className="muted shrink-0">Moment</span>
          <input
            type="range"
            min={0}
            max={Math.max(0, n - 1)}
            step={1}
            value={valid(chosen) ?? 0}
            disabled={n < 2}
            onChange={(e) => choose(Number(e.target.value))}
            // The slider shows the first second before anything is chosen: reaching it chooses that second.
            onFocus={() => valid(chosen) === null && choose(0)}
            className="flex-1 min-h-11"
            aria-label="Moment shown in the spacing charts"
            aria-valuetext={valid(chosen) === null ? "No moment chosen yet" : spacingMomentText(spacing.steps[chosen!] ?? null, chosen!, n, stepMs, spacing.nearestOf)}
            data-testid="spacing-time"
            data-tip="Moment: drag, or use the arrow keys (one snapshot per press; Home and End for the first and last), to read every chart at that second"
          />
        </label>
      )}
      <p className="text-xs min-h-5" data-testid="spacing-hover" data-state={shown === null ? "none" : spacing.steps[shown] ? "values" : "missing"}>
        {text ?? "Choose a moment to read the values: click or tap a chart, or use the Moment slider (arrow keys)."}
      </p>
    </div>
  );
}

function Panel(p: {
  panel: (typeof PANELS)[number];
  spacing: GroupSpacing;
  w: number;
  n: number;
  stepMs: number;
  shown: number | null;
  setHover: (i: number | null) => void;
  choose: (i: number) => void;
  drills: { id: string; a: number; b: number }[];
}) {
  const svgRef = useRef<SVGSVGElement>(null);
  const plotW = Math.max(1, p.w - LEFT - RIGHT);
  const plotH = PANEL_H - TOP - BOTTOM;
  const { key, toUnit } = p.panel;
  const values = useMemo(() => p.spacing.steps.map((s) => (s ? toUnit(s[key]) : null)), [p.spacing, key, toUnit]);
  const runs = useMemo(() => thinSeries(values, Math.floor(plotW)), [values, plotW]);
  let lo = Infinity;
  let hi = -Infinity;
  for (const v of values) {
    if (v === null) continue;
    lo = Math.min(lo, v);
    hi = Math.max(hi, v);
  }
  if (lo > hi) {
    lo = 0;
    hi = 1;
  }
  if (key !== "centroidX") lo = 0;
  const ticks = niceTicks(lo, hi === lo ? lo + 1 : hi, 2);
  const top = Math.max(hi, ticks[ticks.length - 1]!);
  const bottom = Math.min(lo, ticks[0]!);
  const span = Math.max(1, p.n - 1);
  const X = (i: number) => LEFT + (i / span) * plotW;
  const Y = (v: number) => TOP + plotH - ((v - bottom) / (top - bottom || 1)) * plotH;
  const xTicks = niceTicks(0, (span * p.stepMs) / 1000, Math.max(2, Math.floor(plotW / 110)));
  const indexAt = (e: PointerEvent<SVGSVGElement>) => {
    const r = svgRef.current!.getBoundingClientRect();
    return Math.max(0, Math.min(p.n - 1, Math.round(((e.clientX - r.left - LEFT) / plotW) * span)));
  };
  // A mouse previews by pointing and chooses by clicking; a touch or pen chooses where it touches (and
  // follows a sideways drag). Vertical swipes still scroll the page (touch-action: pan-y).
  const onDown = (e: PointerEvent<SVGSVGElement>) => {
    if (p.n > 0) p.choose(indexAt(e));
  };
  const onMove = (e: PointerEvent<SVGSVGElement>) => {
    if (p.n === 0) return;
    if (e.pointerType === "mouse") p.setHover(indexAt(e));
    else if (e.buttons) p.choose(indexAt(e));
  };
  const d = runs.map((run) => run.map((pt, j) => `${j ? "L" : "M"} ${X(pt.i).toFixed(1)} ${Y(pt.v).toFixed(1)}`).join(" ")).join(" ");
  const hv = p.shown === null ? null : values[p.shown];
  return (
    <figure className="m-0" data-testid="spacing-chart" data-key={key}>
      <figcaption className="text-xs muted" style={{ fontFamily: "var(--font-label)" }}>
        {p.panel.title} · {p.panel.unit}
      </figcaption>
      <svg
        ref={svgRef}
        width={p.w}
        height={PANEL_H}
        role="img"
        aria-label={`${p.panel.title} of the group over the window, in ${p.panel.unit}. The table below gives the median and range.`}
        className="block touch-pan-y cursor-crosshair"
        onPointerDown={onDown}
        onPointerMove={onMove}
        onPointerLeave={(e) => e.pointerType === "mouse" && p.setHover(null)}
      >
        {p.drills.map((dr) => {
          const a = Math.max(0, dr.a);
          const b = Math.min(span, dr.b);
          return b > a ? <rect key={dr.id} x={X(a)} y={TOP} width={Math.max(1, X(b) - X(a))} height={plotH} fill="var(--subtle)" /> : null;
        })}
        {ticks.map((v) => (
          <g key={v}>
            <line x1={LEFT} x2={LEFT + plotW} y1={Y(v)} y2={Y(v)} stroke="var(--border)" strokeWidth={1} />
            <text x={LEFT - 6} y={Y(v) + 4} fontSize={11} textAnchor="end" fill="var(--text-2)" className="num">
              {Math.round(v)}
            </text>
          </g>
        ))}
        {xTicks.map((s) => (
          <text key={s} x={X((s * 1000) / p.stepMs)} y={PANEL_H - 5} fontSize={11} textAnchor="middle" fill="var(--text-2)" className="num">
            {fmtElapsed(s * 1000)}
          </text>
        ))}
        <path d={d} fill="none" stroke="var(--text)" strokeWidth={2} strokeLinejoin="round" data-testid="spacing-line" />
        {p.shown !== null && (
          <g data-testid="spacing-moment" data-i={p.shown} data-missing={hv === null || hv === undefined ? "yes" : "no"}>
            <line x1={X(p.shown)} x2={X(p.shown)} y1={TOP} y2={TOP + plotH} stroke="var(--text-2)" strokeWidth={1} strokeDasharray={hv === null || hv === undefined ? "3 3" : undefined} />
            {hv !== null && hv !== undefined && <circle cx={X(p.shown)} cy={Y(hv)} r={4} fill="var(--surface)" stroke="var(--text)" strokeWidth={2} />}
          </g>
        )}
      </svg>
    </figure>
  );
}
