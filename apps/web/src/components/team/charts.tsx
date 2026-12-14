"use client";

import type { Stat, ValuePoint } from "@kinetics/metrics";
import { niceTicks, useWidth } from "../athlete/charts";

/*
 * P05-M03: two SVG charts for team analytics. Each shows one metric measured one way (one
 * comparison group), so there is one series and no palette: marks use the text ink, spread uses the
 * subtle and border tokens. Every mark has a hover/focus/long-press explanation (data-tip), and the
 * page has a table with the same numbers. No mark is ranked or numbered by order.
 */

export interface StripRow {
  id: string;
  label: string;
  stat: Stat;
  values: ValuePoint[];
  /** Count without a value (shown in words beside the row). */
  missing: number;
}

/**
 * Distribution of one metric per group on one shared axis: each athlete a dot (stacked where they
 * overlap), the interquartile range as a band, the median as a bar, and the 95 % interval for the
 * median as a bracket below. Groups in a fixed order; dots in roster order within their column.
 */
export function DistributionStrip(p: { rows: StripRow[]; toDisplay: (v: number) => number; unit: string; fmt: (v: number) => string; label: string }) {
  const [ref, width] = useWidth<HTMLDivElement>();
  const M = { l: 132, r: 16, t: 22, b: 30 };
  const ROW = 56;
  const H = M.t + p.rows.length * ROW + M.b;
  const all = p.rows.flatMap((r) => r.values.map((v) => p.toDisplay(v.value)));
  let lo = all.length ? Math.min(...all) : 0;
  let hi = all.length ? Math.max(...all) : 1;
  if (!(hi > lo)) {
    lo -= 1;
    hi += 1;
  }
  const pad = (hi - lo) * 0.06;
  lo = Math.max(0, lo - pad);
  hi += pad;
  const ticks = niceTicks(lo, hi, Math.max(3, Math.floor((width - M.l - M.r) / 110)));
  const iw = width - M.l - M.r;
  const x = (v: number) => M.l + ((v - lo) / (hi - lo)) * iw;
  return (
    <div ref={ref} className="w-full" data-testid="distribution-chart">
      <svg width={width} height={H} role="img" aria-label={p.label} style={{ display: "block" }}>
        {ticks.map((t) => (
          <g key={t}>
            <line x1={x(t)} x2={x(t)} y1={M.t - 6} y2={H - M.b} stroke="var(--border)" strokeWidth={1} />
            <text x={x(t)} y={H - M.b + 16} textAnchor="middle" fontSize={12} fill="var(--text-2)" className="num">
              {t.toLocaleString("en-US")}
            </text>
          </g>
        ))}
        <text x={width - M.r} y={H - 4} textAnchor="end" fontSize={12} fill="var(--text-2)">{p.unit}</text>
        {p.rows.map((r, i) => {
          const cy = M.t + i * ROW + ROW / 2 - 6;
          const s = r.stat;
          // Stack dots that would overlap (within 9 px) upwards and downwards alternately.
          const placed: { x: number; dy: number; v: ValuePoint }[] = [];
          for (const v of r.values) {
            const px = x(p.toDisplay(v.value));
            let k = 0;
            while (placed.some((q) => Math.abs(q.x - px) < 9 && q.dy === (k % 2 ? 1 : -1) * Math.ceil(k / 2) * 9)) k++;
            placed.push({ x: px, dy: (k % 2 ? 1 : -1) * Math.ceil(k / 2) * 9, v });
          }
          return (
            <g key={r.id} data-testid="strip-row">
              <text x={M.l - 12} y={cy} dy="0.32em" textAnchor="end" fontSize={13} fill="var(--text)" fontWeight={600}>
                {r.label}
              </text>
              <text x={M.l - 12} y={cy + 16} dy="0.32em" textAnchor="end" fontSize={11} fill="var(--text-2)" className="num">
                n {s.n}{r.missing ? ` · ${r.missing} missing` : ""}
              </text>
              {s.q1 !== null && s.q3 !== null && s.n >= 4 && (
                <rect
                  x={x(p.toDisplay(s.q1))}
                  y={cy - 14}
                  width={Math.max(2, x(p.toDisplay(s.q3)) - x(p.toDisplay(s.q1)))}
                  height={28}
                  rx={3}
                  fill="var(--subtle)"
                  stroke="var(--border)"
                  data-tip={`${r.label}: middle half of the athletes (interquartile range) ${p.fmt(s.q1)}–${p.fmt(s.q3)} ${p.unit}`}
                />
              )}
              {s.ci && (
                <g stroke="var(--text-2)" strokeWidth={1.5} data-tip={`${r.label}: 95 % interval for the median ${p.fmt(s.ci.low)}–${p.fmt(s.ci.high)} ${p.unit} (coverage ${(s.ci.coverage * 100).toFixed(1)} %)`}>
                  <line x1={x(p.toDisplay(s.ci.low))} x2={x(p.toDisplay(s.ci.high))} y1={cy + 20} y2={cy + 20} />
                  <line x1={x(p.toDisplay(s.ci.low))} x2={x(p.toDisplay(s.ci.low))} y1={cy + 16} y2={cy + 24} />
                  <line x1={x(p.toDisplay(s.ci.high))} x2={x(p.toDisplay(s.ci.high))} y1={cy + 16} y2={cy + 24} />
                  <rect x={x(p.toDisplay(s.ci.low))} y={cy + 14} width={Math.max(4, x(p.toDisplay(s.ci.high)) - x(p.toDisplay(s.ci.low)))} height={12} fill="transparent" stroke="none" />
                </g>
              )}
              {placed.map(({ x: px, dy, v }) => (
                <circle
                  key={v.key}
                  cx={px}
                  cy={cy + dy * 0.6}
                  r={4.5}
                  fill="var(--text)"
                  fillOpacity={0.55}
                  stroke="var(--surface)"
                  strokeWidth={1.5}
                  data-tip={`${v.athleteLabel}: ${p.fmt(v.value)} ${p.unit}${v.flags.length ? ` (${v.flags.join(", ").replace(/_/g, " ")})` : ""}`}
                  data-testid="strip-dot"
                />
              ))}
              {s.median !== null && (
                <rect
                  x={x(p.toDisplay(s.median)) - 2}
                  y={cy - 17}
                  width={4}
                  height={34}
                  rx={2}
                  fill="var(--text)"
                  stroke="var(--surface)"
                  strokeWidth={1}
                  data-tip={`${r.label}: median ${p.fmt(s.median)} ${p.unit} of ${s.n} athlete${s.n === 1 ? "" : "s"}`}
                />
              )}
            </g>
          );
        })}
      </svg>
    </div>
  );
}

export interface TrendPointView {
  key: string;
  date: string;
  detail: string;
  stat: Stat;
  care: string[];
  /** For a session without values: "3 missing". */
  missingText?: string;
}

/**
 * One group's median per session, oldest left, evenly spaced: the interquartile range as a bar,
 * the 95 % interval for the median as whiskers, n under each session. No line is fitted, and points
 * are not joined: sessions are separate occasions with different athletes and conditions.
 */
export function SessionTrendChart(p: { data: TrendPointView[]; toDisplay: (v: number) => number; unit: string; fmt: (v: number) => string; label: string }) {
  const [ref, width] = useWidth<HTMLDivElement>();
  const H = 260;
  const M = { l: 56, r: 16, t: 16, b: 46 };
  const vals = p.data.flatMap((d) => [d.stat.q1, d.stat.q3, d.stat.median, d.stat.ci?.low ?? null, d.stat.ci?.high ?? null].filter((v): v is number => v !== null).map(p.toDisplay));
  let lo = vals.length ? Math.min(...vals) : 0;
  let hi = vals.length ? Math.max(...vals) : 1;
  if (!(hi > lo)) {
    lo -= 1;
    hi += 1;
  }
  const pad = (hi - lo) * 0.1;
  lo = Math.max(0, lo - pad);
  hi += pad;
  const ticks = niceTicks(lo, hi);
  const iw = width - M.l - M.r;
  const ih = H - M.t - M.b;
  const step = iw / Math.max(1, p.data.length);
  const x = (i: number) => M.l + step * (i + 0.5);
  const y = (v: number) => M.t + ih - ((p.toDisplay(v) - lo) / (hi - lo)) * ih;
  const every = Math.max(1, Math.ceil(p.data.length / Math.max(2, Math.floor(iw / 80))));
  return (
    <div ref={ref} className="w-full" data-testid="session-trend-chart">
      <svg width={width} height={H} role="img" aria-label={p.label} style={{ display: "block" }}>
        {ticks.map((t) => (
          <g key={t}>
            <line x1={M.l} x2={width - M.r} y1={M.t + ih - ((t - lo) / (hi - lo)) * ih} y2={M.t + ih - ((t - lo) / (hi - lo)) * ih} stroke="var(--border)" strokeWidth={1} />
            <text x={M.l - 8} y={M.t + ih - ((t - lo) / (hi - lo)) * ih} dy="0.32em" textAnchor="end" fontSize={12} fill="var(--text-2)" className="num">
              {t.toLocaleString("en-US")}
            </text>
          </g>
        ))}
        <text x={M.l - 8} y={M.t - 4} textAnchor="end" fontSize={12} fill="var(--text-2)">{p.unit}</text>
        {p.data.map((d, i) => {
          const s = d.stat;
          const bw = Math.min(28, step * 0.5);
          if (s.n === 0 || s.median === null) {
            // A session where nobody has a value: its slot stays, with no dot (never a median of nothing).
            const none = `${d.date} · ${d.detail}: no athlete has a value, n 0${d.missingText ? ` (${d.missingText})` : ""}`;
            return (
              <g key={d.key} data-tip={none} data-testid="trend-point-missing" tabIndex={0} role="img" aria-label={none} style={{ outline: "none" }}>
                <rect x={x(i) - step / 2} y={M.t} width={step} height={ih} fill="transparent" />
                <text x={x(i)} y={M.t + ih / 2} textAnchor="middle" fontSize={11} fill="var(--text-2)">no values</text>
                {(i % every === 0 || i === p.data.length - 1) && (
                  <text x={x(i)} y={H - M.b + 18} textAnchor="middle" fontSize={12} fill="var(--text-2)">{d.date}</text>
                )}
                <text x={x(i)} y={H - M.b + 34} textAnchor="middle" fontSize={11} fill="var(--text-2)" className="num">n 0</text>
              </g>
            );
          }
          const tip =
            `${d.date} · ${d.detail}: median ${p.fmt(s.median!)} ${p.unit}, n ${s.n}` +
            (s.n >= 4 && s.q1 !== null ? `, IQR ${p.fmt(s.q1)}–${p.fmt(s.q3!)}` : "") +
            (s.ci ? `, 95 % interval ${p.fmt(s.ci.low)}–${p.fmt(s.ci.high)}` : ", too few athletes for an interval") +
            (d.care.length ? `. Compare with care: ${d.care.join("; ")}` : "");
          return (
            <g key={d.key} data-tip={tip} data-testid="trend-point" tabIndex={0} role="img" aria-label={tip} style={{ outline: "none" }}>
              <rect x={x(i) - step / 2} y={M.t} width={step} height={ih} fill="transparent" />
              {s.n >= 4 && s.q1 !== null && s.q3 !== null && (
                <rect x={x(i) - bw / 2} y={y(s.q3)} width={bw} height={Math.max(2, y(s.q1) - y(s.q3))} rx={3} fill="var(--subtle)" stroke="var(--border)" />
              )}
              {s.ci && (
                <g stroke="var(--text-2)" strokeWidth={1.5}>
                  <line x1={x(i)} x2={x(i)} y1={y(s.ci.high)} y2={y(s.ci.low)} />
                  <line x1={x(i) - 6} x2={x(i) + 6} y1={y(s.ci.high)} y2={y(s.ci.high)} />
                  <line x1={x(i) - 6} x2={x(i) + 6} y1={y(s.ci.low)} y2={y(s.ci.low)} />
                </g>
              )}
              <circle cx={x(i)} cy={y(s.median!)} r={5.5} fill={d.care.length ? "var(--surface)" : "var(--text)"} stroke="var(--text)" strokeWidth={2} />
              {d.care.length > 0 && (
                <text x={x(i) + 9} y={y(s.median!) - 7} fontSize={12} fontWeight={700} fill="var(--text)">!</text>
              )}
              {(i % every === 0 || i === p.data.length - 1) && (
                <text x={x(i)} y={H - M.b + 18} textAnchor="middle" fontSize={12} fill="var(--text-2)">{d.date}</text>
              )}
              <text x={x(i)} y={H - M.b + 34} textAnchor="middle" fontSize={11} fill="var(--text-2)" className="num">n {s.n}</text>
            </g>
          );
        })}
      </svg>
    </div>
  );
}
