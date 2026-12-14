"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";

/*
 * P05-M02: two small SVG charts for one athlete's history (single series each, so no palette:
 * the line uses the text ink; reference lines, bands and grid use secondary and border tokens).
 * Both have a hover layer; keyboard and screen-reader users get the same data as a table.
 */

export function useWidth<T extends HTMLElement>(initial = 720) {
  const ref = useRef<T>(null);
  const [w, setW] = useState(initial);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => setW(Math.max(280, Math.floor(e!.contentRect.width))));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, w] as const;
}

/** About `n` round tick values covering [lo, hi]. */
export function niceTicks(lo: number, hi: number, n = 4): number[] {
  if (!(hi > lo)) return [lo];
  const raw = (hi - lo) / n;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw) ?? raw;
  const out: number[] = [];
  for (let v = Math.ceil(lo / step) * step; v <= hi + step * 1e-9; v += step) out.push(Number(v.toFixed(10)));
  return out;
}

function Tooltip({ x, y, width, children }: { x: number; y: number; width: number; children: ReactNode }) {
  const left = Math.min(Math.max(0, x + 12), width - 220);
  return (
    <div
      role="presentation"
      className="pointer-events-none absolute z-10 rounded-xl px-3 py-2 text-xs shadow-md"
      style={{ left, top: Math.max(0, y - 10), width: 208, background: "var(--surface)", border: "var(--border-w) solid var(--border)", color: "var(--text)" }}
    >
      {children}
    </div>
  );
}

export interface TrendDatum {
  key: string;
  value: number;
  /** Display value with unit, e.g. "14.9 mph". */
  text: string;
  /** Axis label (date, or time of day when every point is on one day). */
  date: string;
  detail: string;
  flags: string[];
}

/** One metric over the athlete's comparable sessions, oldest left; evenly spaced, labelled by date. */
export function TrendChart(p: {
  data: TrendDatum[];
  /** Display transform (SI → display units) for the axis. */
  toDisplay: (v: number) => number;
  axisUnit: string;
  reference: { value: number; label: string } | null;
  selected: string | null;
  onSelect: (key: string) => void;
  label: string;
}) {
  const [ref, width] = useWidth<HTMLDivElement>();
  const [hover, setHover] = useState<number | null>(null);
  const H = 220;
  const M = { l: 52, r: 16, t: 14, b: 34 };
  const vals = p.data.map((d) => p.toDisplay(d.value));
  const ref0 = p.reference ? p.toDisplay(p.reference.value) : null;
  const all = ref0 === null ? vals : [...vals, ref0];
  let lo = Math.min(...all);
  let hi = Math.max(...all);
  if (!(hi > lo)) {
    lo -= 1;
    hi += 1;
  }
  const pad = (hi - lo) * 0.12;
  lo = Math.max(0, lo - pad);
  hi += pad;
  const ticks = niceTicks(lo, hi);
  const iw = width - M.l - M.r;
  const ih = H - M.t - M.b;
  const x = (i: number) => M.l + (p.data.length === 1 ? iw / 2 : (i * iw) / (p.data.length - 1));
  const y = (v: number) => M.t + ih - ((v - lo) / (hi - lo)) * ih;
  const every = Math.max(1, Math.ceil(p.data.length / Math.max(2, Math.floor(iw / 90))));
  const path = vals.map((v, i) => `${i === 0 ? "M" : "L"}${x(i).toFixed(1)},${y(v).toFixed(1)}`).join("");
  const pick = (clientX: number, rect: DOMRect) => {
    const px = clientX - rect.left;
    let best = 0;
    for (let i = 1; i < p.data.length; i++) if (Math.abs(x(i) - px) < Math.abs(x(best) - px)) best = i;
    return best;
  };
  const h = hover === null ? null : p.data[hover];
  return (
    <div ref={ref} className="relative w-full" data-testid="trend-chart">
      <svg
        width={width}
        height={H}
        role="img"
        aria-label={p.label}
        onMouseMove={(e) => setHover(pick(e.clientX, e.currentTarget.getBoundingClientRect()))}
        onMouseLeave={() => setHover(null)}
        onClick={(e) => p.onSelect(p.data[pick(e.clientX, e.currentTarget.getBoundingClientRect())]!.key)}
        style={{ cursor: "pointer", display: "block" }}
      >
        {ticks.map((t) => (
          <g key={t}>
            <line x1={M.l} x2={width - M.r} y1={y(t)} y2={y(t)} stroke="var(--border)" strokeWidth={1} />
            <text x={M.l - 8} y={y(t)} dy="0.32em" textAnchor="end" fontSize={12} fill="var(--text-2)" className="num">
              {t}
            </text>
          </g>
        ))}
        <text x={M.l - 8} y={M.t - 4} textAnchor="end" fontSize={12} fill="var(--text-2)">{p.axisUnit}</text>
        {p.data.map((d, i) =>
          i % every === 0 || i === p.data.length - 1 ? (
            <text key={d.key} x={x(i)} y={H - 10} textAnchor={p.data.length > 1 && i === p.data.length - 1 ? "end" : p.data.length > 1 && i === 0 ? "start" : "middle"} fontSize={12} fill="var(--text-2)">
              {d.date}
            </text>
          ) : null,
        )}
        {ref0 !== null && p.reference && (
          <g>
            <line x1={M.l} x2={width - M.r} y1={y(ref0)} y2={y(ref0)} stroke="var(--text-2)" strokeWidth={1.5} strokeDasharray="5 4" />
            <text x={width - M.r} y={y(ref0) - 6} textAnchor="end" fontSize={12} fill="var(--text-2)">{p.reference.label}</text>
          </g>
        )}
        <path d={path} fill="none" stroke="var(--text)" strokeWidth={2} strokeLinejoin="round" />
        {p.data.map((d, i) => (
          <circle
            key={d.key}
            cx={x(i)}
            cy={y(vals[i]!)}
            r={p.selected === d.key ? 7 : 4.5}
            fill={p.selected === d.key ? "var(--surface)" : "var(--text)"}
            stroke={p.selected === d.key ? "var(--text)" : "var(--surface)"}
            strokeWidth={2}
          />
        ))}
        {hover !== null && <line x1={x(hover)} x2={x(hover)} y1={M.t} y2={M.t + ih} stroke="var(--text-2)" strokeWidth={1} />}
      </svg>
      {h && (
        <Tooltip x={x(hover!)} y={y(vals[hover!]!)} width={width}>
          <div className="font-semibold">{h.date}</div>
          <div className="muted">{h.detail}</div>
          <div className="num text-sm font-bold mt-1">{h.text}</div>
          {h.flags.length > 0 && <div className="muted mt-1">{h.flags.join(" · ")}</div>}
          <div className="muted mt-1">Click to open its timeline</div>
        </Tooltip>
      )}
    </div>
  );
}

export interface Band {
  from: number;
  to: number;
  label: string;
}

/** Speed and heart rate through one session on one time axis: two panels, never a second y-scale. */
export function TimelineChart(p: {
  from: number;
  to: number;
  speed: { t: number; v: number | null }[];
  hr: { t: number; v: number | null }[];
  drills: Band[];
  sprints: { t: number; peak: number }[];
  speedToDisplay: (v: number) => number;
  speedUnit: string;
  fmtT: (ms: number) => string;
  label: string;
}) {
  const [ref, width] = useWidth<HTMLDivElement>();
  const [hover, setHover] = useState<number | null>(null);
  const hasHr = p.hr.some((d) => d.v !== null);
  const M = { l: 52, r: 16 };
  const SP = { top: 22, h: 150 };
  const HRp = { top: SP.top + SP.h + 26, h: 110 };
  const H = (hasHr ? HRp.top + HRp.h : SP.top + SP.h) + 30;
  const iw = width - M.l - M.r;
  const x = (t: number) => M.l + ((t - p.from) / Math.max(1, p.to - p.from)) * iw;
  const sVals = p.speed.filter((d) => d.v !== null).map((d) => p.speedToDisplay(d.v!));
  const sHi = Math.max(1, ...sVals, ...p.sprints.map((s) => p.speedToDisplay(s.peak))) * 1.1;
  const sTicks = niceTicks(0, sHi);
  // The scale reaches the highest value even when the last tick is below it (sprint peaks were drawn off the panel).
  const sTop = Math.max(sTicks[sTicks.length - 1]!, sHi);
  const ys = (v: number) => SP.top + SP.h - (v / sTop) * SP.h;
  const hVals = p.hr.filter((d) => d.v !== null).map((d) => d.v!);
  const hLo = hasHr ? Math.floor((Math.min(...hVals) - 10) / 10) * 10 : 0;
  const hHi = hasHr ? Math.ceil((Math.max(...hVals) + 10) / 10) * 10 : 1;
  const hTicks = niceTicks(hLo, hHi, 3);
  const yh = (v: number) => HRp.top + HRp.h - ((v - hLo) / Math.max(1, hHi - hLo)) * HRp.h;
  const line = (pts: { t: number; v: number | null }[], y: (v: number) => number, tr: (v: number) => number) => {
    let d = "";
    let pen = false;
    for (const pt of pts) {
      if (pt.v === null) {
        pen = false;
        continue;
      }
      d += `${pen ? "L" : "M"}${x(pt.t).toFixed(1)},${y(tr(pt.v)).toFixed(1)}`;
      pen = true;
    }
    return d;
  };
  const xTicks = niceTicks(0, (p.to - p.from) / 60_000, Math.max(2, Math.floor(iw / 110))).map((min) => p.from + min * 60_000);
  const nearest = (pts: { t: number; v: number | null }[], t: number) => {
    let best: { t: number; v: number | null } | null = null;
    for (const pt of pts) if (!best || Math.abs(pt.t - t) < Math.abs(best.t - t)) best = pt;
    return best && Math.abs(best.t - t) < (p.to - p.from) / 100 ? best.v : null;
  };
  const panel = (top: number, h: number) => <rect x={M.l} y={top} width={iw} height={h} fill="none" stroke="var(--border)" strokeWidth={1} />;
  const hs = hover === null ? null : nearest(p.speed, hover);
  const hh = hover === null ? null : nearest(p.hr, hover);
  const hd = hover === null ? null : p.drills.find((d) => hover >= d.from && hover < d.to);
  return (
    <div ref={ref} className="relative w-full" data-testid="timeline-chart">
      <svg
        width={width}
        height={H}
        role="img"
        aria-label={p.label}
        onMouseMove={(e) => {
          const r = e.currentTarget.getBoundingClientRect();
          const t = p.from + ((e.clientX - r.left - M.l) / iw) * (p.to - p.from);
          setHover(t >= p.from && t <= p.to ? t : null);
        }}
        onMouseLeave={() => setHover(null)}
        style={{ display: "block" }}
      >
        {p.drills.map((d) => (
          <g key={`${d.from}-${d.label}`}>
            <rect x={x(d.from)} y={SP.top} width={Math.max(1, x(d.to) - x(d.from))} height={(hasHr ? HRp.top + HRp.h : SP.top + SP.h) - SP.top} fill="var(--subtle)" />
            {x(d.to) - x(d.from) > 60 && (
              <text x={x(d.from) + 4} y={SP.top - 6} fontSize={12} fill="var(--text-2)">
                {d.label.length > 24 ? `${d.label.slice(0, 23)}…` : d.label}
              </text>
            )}
          </g>
        ))}
        {sTicks.map((t) => (
          <g key={`s${t}`}>
            <line x1={M.l} x2={width - M.r} y1={ys(t)} y2={ys(t)} stroke="var(--border)" strokeWidth={1} />
            <text x={M.l - 8} y={ys(t)} dy="0.32em" textAnchor="end" fontSize={12} fill="var(--text-2)" className="num">{t}</text>
          </g>
        ))}
        <text x={4} y={SP.top + 12} fontSize={12} fill="var(--text-2)">{p.speedUnit}</text>
        {panel(SP.top, SP.h)}
        <path d={line(p.speed, ys, p.speedToDisplay)} fill="none" stroke="var(--text)" strokeWidth={1.5} strokeLinejoin="round" />
        {p.sprints.map((s) => {
          const cx = x(s.t);
          const cy = ys(p.speedToDisplay(s.peak)) - 8;
          return <path key={s.t} d={`M${cx - 5},${cy + 4} L${cx + 5},${cy + 4} L${cx},${cy - 5} Z`} fill="var(--text)" stroke="var(--surface)" strokeWidth={1.5} />;
        })}
        {hasHr && (
          <>
            {hTicks.map((t) => (
              <g key={`h${t}`}>
                <line x1={M.l} x2={width - M.r} y1={yh(t)} y2={yh(t)} stroke="var(--border)" strokeWidth={1} />
                <text x={M.l - 8} y={yh(t)} dy="0.32em" textAnchor="end" fontSize={12} fill="var(--text-2)" className="num">{t}</text>
              </g>
            ))}
            <text x={4} y={HRp.top + 12} fontSize={12} fill="var(--text-2)">bpm</text>
            {panel(HRp.top, HRp.h)}
            <path d={line(p.hr, yh, (v) => v)} fill="none" stroke="var(--text)" strokeWidth={1.5} strokeLinejoin="round" />
          </>
        )}
        {xTicks.map((t) => (
          <text key={`x${t}`} x={x(t)} y={H - 10} textAnchor="middle" fontSize={12} fill="var(--text-2)" className="num">{p.fmtT(t)}</text>
        ))}
        {hover !== null && <line x1={x(hover)} x2={x(hover)} y1={SP.top} y2={hasHr ? HRp.top + HRp.h : SP.top + SP.h} stroke="var(--text-2)" strokeWidth={1} />}
      </svg>
      {hover !== null && (
        <Tooltip x={x(hover)} y={SP.top + 10} width={width}>
          <div className="font-semibold num">{p.fmtT(hover)}</div>
          {hd && <div className="muted">Drill: {hd.label}</div>}
          <div className="num">Speed {hs === null ? "— no data" : `${p.speedToDisplay(hs).toFixed(1)} ${p.speedUnit}`}</div>
          {hasHr && <div className="num">Heart rate {hh === null ? "— no data" : `${Math.round(hh)} bpm`}</div>}
        </Tooltip>
      )}
    </div>
  );
}
