"use client";

import { END_ZONE_M, FIELD_LENGTH_M, FIELD_WIDTH_M, YARD_M, mpsToMph } from "@kinetics/field";
import Link from "next/link";
import { useEffect, useState, type ReactNode, type Ref } from "react";
import { SyntheticChip } from "../SyntheticChip";
import { DASH, fmtTime } from "@/lib/format";
import { attentionOf, type Attention, type Counts, type DeviceView, type HistoryPoint } from "@/lib/live-state";
import type { Socket } from "@/lib/use-live-session";
import type { SessionSummary } from "@kinetics/telemetry";
import { CONCEPTS, type ConceptId } from "./catalog";

/* P02-M02 design concepts: shared pieces. Previews, not the final interface. */

export type Theme = "light" | "dark" | "outdoor";
export const THEMES: { id: Theme; label: string; tip: string }[] = [
  { id: "light", label: "Light", tip: "Light: switch to the default dark green theme (remembered in this browser)" },
  { id: "dark", label: "Dark", tip: "Dark: switch to the dark theme (remembered in this browser)" },
  { id: "outdoor", label: "Outdoor", tip: "Outdoor: switch to the high-contrast theme for bright sunlight (remembered in this browser)" },
];
const THEME_KEY = "kinetics.theme";

/** Theme from ?theme=, then the saved choice, then the system (prefers-contrast: more → Outdoor). */
export function useTheme(): [Theme, (t: Theme) => void] {
  const [theme, setThemeState] = useState<Theme>("light");
  useEffect(() => {
    const t = setTimeout(() => {
      const q = new URLSearchParams(window.location.search).get("theme");
      const saved = localStorage.getItem(THEME_KEY);
      const pick = (v: string | null): Theme | null => (v === "light" || v === "dark" || v === "outdoor" ? v : null);
      setThemeState(
        pick(q) ??
          pick(saved) ??
          (matchMedia("(prefers-contrast: more)").matches ? "outdoor" : matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light"),
      );
    }, 0);
    return () => clearTimeout(t);
  }, []);
  const setTheme = (t: Theme) => {
    setThemeState(t);
    localStorage.setItem(THEME_KEY, t);
    const u = new URL(window.location.href);
    u.searchParams.set("theme", t);
    history.replaceState(null, "", u);
  };
  return [theme, setTheme];
}

export function Segmented<T extends string>(p: {
  label: string;
  /** `unavailable`: why the option cannot be chosen now (P04-M02). It stays focusable, and its accessible name says why. */
  /** `tip`: what choosing the option does, shown on hover, focus and long press (D-034). */
  options: { id: T; label: string; unavailable?: string | null; tip?: string }[];
  value: T;
  onChange: (v: T) => void;
}) {
  return (
    <div
      role="radiogroup"
      aria-label={p.label}
      className="inline-flex flex-wrap rounded-full p-1 gap-1"
      style={{ background: "var(--subtle)", border: "var(--border-w) solid var(--border)" }}
      onKeyDown={(e) => {
        // ARIA radio group: one tab stop; arrow keys move to the next available option and choose it (P04-M03).
        const dir = e.key === "ArrowRight" || e.key === "ArrowDown" ? 1 : e.key === "ArrowLeft" || e.key === "ArrowUp" ? -1 : 0;
        const ends = e.key === "Home" ? 0 : e.key === "End" ? p.options.length - 1 : null;
        if (!dir && ends === null) return;
        e.preventDefault();
        const open = p.options.map((o, i) => (o.unavailable ? -1 : i)).filter((i) => i >= 0);
        if (open.length === 0) return;
        const cur = p.options.findIndex((o) => o.id === p.value);
        const at = open.indexOf(cur);
        const next =
          ends === 0 ? open[0]! : ends !== null ? open[open.length - 1]! : open[at === -1 ? 0 : (at + dir + open.length) % open.length]!;
        p.onChange(p.options[next]!.id);
        e.currentTarget.querySelectorAll<HTMLButtonElement>('[role="radio"]')[next]?.focus();
      }}
    >
      {p.options.map((o) => {
        const on = o.id === p.value;
        const off = !!o.unavailable;
        return (
          <button
            key={o.id}
            type="button"
            role="radio"
            aria-checked={on}
            tabIndex={on || (!p.options.some((x) => x.id === p.value) && o === p.options[0]) ? 0 : -1}
            aria-disabled={off || undefined}
            aria-label={off ? `${o.label} (not available: ${o.unavailable})` : undefined}
            data-tip={off ? `${o.label}: not available now. ${o.unavailable}` : o.tip}
            data-unavailable={off ? "true" : undefined}
            onClick={() => !off && p.onChange(o.id)}
            className="min-h-11 min-w-11 px-3 rounded-full text-sm font-semibold"
            style={on ? { background: "var(--accent)", color: "var(--on-accent)" } : off ? { color: "var(--text-2)", textDecoration: "line-through", cursor: "not-allowed" } : { color: "var(--text)" }}
          >
            {o.label}
          </button>
        );
      })}
    </div>
  );
}


export function ConceptHeader(p: {
  concept: ConceptId;
  session: SessionSummary | null;
  counts: Counts;
  socket: Socket;
  endedAt: string | null;
  now: number;
  theme: Theme;
  setTheme: (t: Theme) => void;
}) {
  const c = CONCEPTS.find((x) => x.id === p.concept)!;
  const started = p.session ? Date.parse(p.session.startedAt) : null;
  return (
    <header className="flex flex-wrap items-center gap-x-3 gap-y-2 px-4 pt-2.5 pb-2">
      <Link href="/" className="min-h-11 inline-flex items-center font-bold text-[17px] no-underline" style={{ color: "var(--text)" }} data-tip="Kinetics: go to the start page (sessions and teams)">Kinetics</Link>
      <h1 className="text-[17px] font-semibold">{p.session?.name ?? "Loading session…"}</h1>
      {p.session?.synthetic && <SyntheticChip label="SYNTHETIC DATA" />}
      {p.session && !p.session.synthetic && <SyntheticChip label="DEVELOPER TEST · REAL LOCATION" />}
      <span className="text-xs font-bold tracking-wider rounded-full px-2.5 py-1" style={{ border: "var(--border-w) solid var(--border)" }} data-testid="concept-label">
        {c.label}
      </span>
      <span className="flex-1" />
      <span className="num text-sm font-semibold" data-testid="session-clock">
        {p.endedAt ? (
          <span className="muted">ENDED {fmtTime(p.endedAt)}</span>
        ) : started !== null && p.now > 0 ? (
          <><span style={{ color: "var(--up)" }}>● LIVE</span> {fmtClock(p.now - started)}</>
        ) : null}
      </span>
      <span className="num text-sm muted" aria-live="polite" data-testid="socket-state">
        {p.concept !== "live" && (
          <>
            <span style={{ color: "var(--up)" }}>● {p.counts.live}</span>
            {" · "}
            <span style={{ color: "var(--attn)" }}>◌ {p.counts.stale}</span>
            {" · "}
            <span style={{ color: "var(--attn)" }}>✕ {p.counts.offline}</span>
            {" · "}
          </>
        )}
        {p.endedAt ? "ended" : p.socket === "open" ? "connected" : p.socket === "connecting" ? "connecting…" : "disconnected, retrying"}
      </span>
      <Segmented label="Theme" options={THEMES} value={p.theme} onChange={p.setTheme} />
    </header>
  );
}

/** Elapsed time as m:ss or h:mm:ss. */
export function fmtClock(ms: number) {
  const s = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const ss = String(s % 60).padStart(2, "0");
  return h > 0 ? `${h}:${String(m).padStart(2, "0")}:${ss}` : `${m}:${ss}`;
}

/** Links between the design previews. Not part of any design: it sits in the page footer. */
export function PreviewNav(p: { sessionId: string; concept: ConceptId; theme: Theme }) {
  const q = `?theme=${p.theme}`;
  return (
    <nav aria-label="Design previews" className="flex flex-wrap items-center gap-1 text-sm px-4 pb-4">
      <span className="muted text-xs mr-1">Design previews:</span>
      {CONCEPTS.map((x) => (
        <Link
          key={x.id}
          href={`/concepts/${p.sessionId}/${x.id}${q}`}
          aria-current={x.id === p.concept ? "page" : undefined}
          data-tip={x.id === p.concept ? `${x.letter} ${x.name}: the design preview you are viewing now` : `${x.letter} ${x.name}: show this session in the ${x.name} design preview`}
          className="min-h-11 inline-flex items-center px-3 rounded-full no-underline font-semibold"
          style={x.id === p.concept ? { background: "var(--accent)", color: "var(--on-accent)" } : { color: "var(--text)", border: "var(--border-w) solid var(--border)" }}
        >
          {x.letter} {x.name}
        </Link>
      ))}
      <Link href={`/sessions/${p.sessionId}`} className="min-h-11 inline-flex items-center px-3 rounded-full no-underline" style={{ color: "var(--text-2)" }} data-tip="Live view: go back to the working live field for this session">
        Live view
      </Link>
    </nav>
  );
}

export const PAD = 3;

/** Field drawing in field-frame metres. "quiet" recedes behind the athletes; "rich" is the full turf look. */
export function ConceptField({ svgRef, ...p }: {
  tone: "quiet" | "rich";
  label: string;
  children?: ReactNode;
  className?: string;
  numbers?: boolean;
  /** Visible part of the field (P04-M02 pan and zoom); the whole field when absent. */
  viewBox?: { x: number; y: number; w: number; h: number };
  svgRef?: Ref<SVGSVGElement>;
  /** "group" when the drawing holds controls (an image may not contain buttons). */
  role?: "img" | "group";
}) {
  const v = p.tone === "quiet" ? "q" : "r";
  const lines: number[] = [];
  for (let yd = 10; yd <= 110; yd += 5) lines.push(yd * YARD_M);
  const numbers = [10, 20, 30, 40, 50, 40, 30, 20, 10];
  return (
    <svg
      ref={svgRef}
      viewBox={p.viewBox ? `${p.viewBox.x} ${p.viewBox.y} ${p.viewBox.w} ${p.viewBox.h}` : `${-PAD} ${-PAD} ${FIELD_LENGTH_M + 2 * PAD} ${FIELD_WIDTH_M + 2 * PAD}`}
      role={p.role ?? "img"}
      aria-label={p.label}
      className={`block w-full h-auto ${p.className ?? ""}`}
      style={{ background: `var(--${v}-surround)`, borderRadius: 14 }}
    >
      <rect x={0} y={0} width={FIELD_LENGTH_M} height={FIELD_WIDTH_M} fill={`var(--${v}-turf)`} />
      <rect x={0} y={0} width={END_ZONE_M} height={FIELD_WIDTH_M} fill={`var(--${v}-endzone)`} />
      <rect x={FIELD_LENGTH_M - END_ZONE_M} y={0} width={END_ZONE_M} height={FIELD_WIDTH_M} fill={`var(--${v}-endzone)`} />
      <g stroke={`var(--${v}-line)`}>
        {lines.map((x) => (
          <line key={x} x1={x} y1={0} x2={x} y2={FIELD_WIDTH_M} strokeWidth={x % (10 * YARD_M) < 0.01 || x === 110 * YARD_M ? 0.35 : 0.18} />
        ))}
        {/* hash marks (high school: 53 ft 4 in from each sideline) */}
        {Array.from({ length: 99 }, (_, i) => (11 + i) * YARD_M).map((x) => (
          <g key={x} strokeWidth={0.15}>
            <line x1={x} y1={16.26 - 0.6} x2={x} y2={16.26} />
            <line x1={x} y1={FIELD_WIDTH_M - 16.26} x2={x} y2={FIELD_WIDTH_M - 16.26 + 0.6} />
          </g>
        ))}
      </g>
      <rect x={0} y={0} width={FIELD_LENGTH_M} height={FIELD_WIDTH_M} fill="none" stroke={`var(--${v}-line)`} strokeWidth={0.5} />
      {p.numbers !== false && (
        <g fill={`var(--${v}-num)`} fontSize={3} fontWeight={800} textAnchor="middle" fontFamily="Inter Variable, Inter, system-ui, sans-serif">
          {numbers.map((n, i) => (
            <text key={i} x={(20 + i * 10) * YARD_M} y={FIELD_WIDTH_M - 3.2}>{n}</text>
          ))}
        </g>
      )}
      {p.children}
    </svg>
  );
}

export const ATTENTION: Record<Attention, { glyph: string; text: string }> = {
  offline: { glyph: "✕", text: "offline" },
  stale: { glyph: "◌", text: "stale" },
  "no-fix": { glyph: "?", text: "no position fix" },
  waiting: { glyph: "…", text: "no data yet" },
};

export const ageOf = (d: DeviceView, now: number) => (d.lastReceivedAt ? Math.max(0, (now - Date.parse(d.lastReceivedAt)) / 1000) : null);

export function attentionText(d: DeviceView, now: number): string | null {
  const a = attentionOf(d);
  if (!a) return null;
  const age = ageOf(d, now);
  return a === "stale" && age !== null ? `stale ${Math.round(age)} s` : ATTENTION[a].text;
}

/**
 * One athlete on a concept field. Shape, not only colour, carries state:
 * filled = live position; hollow dashed = last known (stale / offline / no fix).
 */
export function ConceptMarker(p: {
  d: DeviceView;
  tone: "quiet" | "rich";
  r: number;
  selected: boolean;
  dim?: boolean;
  label?: string | null;
  tag?: string | null;
  onSelect?: () => void;
}) {
  const fix = p.d.lastFix;
  if (!fix) return null;
  const v = p.tone === "quiet" ? "q" : "r";
  const a = attentionOf(p.d);
  const current = a === null;
  const name = `#${p.d.marker} ${p.d.athleteLabel}${a ? `, ${ATTENTION[a].text}, last known position` : ""}`;
  return (
    <g
      className="mk"
      data-testid="athlete-dot"
      data-device={p.d.deviceId}
      data-state={a ?? "live"}
      opacity={p.dim ? 0.25 : 1}
      role={p.onSelect ? "button" : undefined}
      tabIndex={p.onSelect ? 0 : undefined}
      aria-label={p.onSelect ? name : undefined}
      aria-pressed={p.onSelect ? p.selected : undefined}
      onClick={p.onSelect}
      onKeyDown={(e) => { if (p.onSelect && (e.key === "Enter" || e.key === " ")) { e.preventDefault(); p.onSelect(); } }}
      style={{ cursor: p.onSelect ? "pointer" : undefined, outline: "none" }}
    >
      {p.selected && <circle cx={fix.x} cy={fix.y} r={p.r + 0.9} fill="none" stroke="var(--sel)" strokeWidth={0.5} />}
      <circle
        cx={fix.x}
        cy={fix.y}
        r={p.r}
        fill={current ? `var(--${v}-mk-fill)` : `var(--${v}-surround)`}
        fillOpacity={current ? 1 : 0.7}
        stroke={current ? `var(--${v}-mk-ring)` : "var(--attn)"}
        strokeWidth={current ? 0.25 : 0.35}
        strokeDasharray={current ? undefined : "0.55 0.4"}
      />
      <text
        x={fix.x}
        y={fix.y + p.r * 0.38}
        fontSize={p.r * 1.05}
        fontWeight={800}
        textAnchor="middle"
        fill={current ? `var(--${v}-mk-text)` : `var(--${v}-mk-fill)`}
        fontFamily="Inter Variable, Inter, system-ui, sans-serif"
      >
        {p.d.marker}
      </text>
      {p.label && (
        <text
          x={fix.x}
          y={fix.y + p.r + 1.6}
          fontSize={1.3}
          fontWeight={700}
          textAnchor="middle"
          fill={`var(--${v}-num)`}
          stroke={`var(--${v}-surround)`}
          strokeWidth={0.45}
          paintOrder="stroke"
          fontFamily="IBM Plex Mono, ui-monospace, monospace"
        >
          {p.label}
        </text>
      )}
      {p.tag && (
        <g>
          <rect x={fix.x - p.tag.length * 0.36 - 0.5} y={fix.y - p.r - 2.3} width={p.tag.length * 0.72 + 1} height={1.8} rx={0.9} fill="var(--warn-bg)" />
          <text x={fix.x} y={fix.y - p.r - 1.0} fontSize={1.15} fontWeight={700} textAnchor="middle" fill="var(--warn-fg)" fontFamily="Inter Variable, Inter, system-ui, sans-serif">
            {p.tag}
          </text>
        </g>
      )}
    </g>
  );
}

export const speedText = (mps: number | null | undefined) => (mps === null || mps === undefined ? DASH : mpsToMph(mps).toFixed(1));

/** Latest device time across all histories: the right edge of every sparkline (device clocks, not the wall clock). */
export function historyEnd(history: Record<string, HistoryPoint[]>): number | null {
  let end: number | null = null;
  for (const h of Object.values(history)) {
    const t = h[h.length - 1]?.t;
    if (t !== undefined && (end === null || t > end)) end = t;
  }
  return end;
}

/**
 * Word-sized line of one measured value over time. Gaps (no sample for > gapMs, or a
 * null value) break the line instead of being bridged. Shared y range across athletes.
 */
export function Sparkline(p: {
  points: HistoryPoint[];
  pick: (h: HistoryPoint) => number | null;
  end: number | null;
  windowMs: number;
  min: number;
  max: number;
  width: number;
  height: number;
  gapMs?: number;
  color?: string;
  label: string;
  /** Stretch to the container width (the line keeps its stroke width). */
  fluid?: boolean;
}) {
  const gap = p.gapMs ?? 3000;
  const start = (p.end ?? 0) - p.windowMs;
  const segs: string[] = [];
  let cur: string[] = [];
  let prevT: number | null = null;
  let lastX = -Infinity;
  for (const h of p.points) {
    if (p.end === null || h.t < start) continue;
    const v = p.pick(h);
    if (v === null || (prevT !== null && h.t - prevT > gap)) {
      if (cur.length) segs.push(cur.join(" "));
      cur = [];
    }
    if (v !== null) {
      const x = ((h.t - start) / p.windowMs) * p.width;
      const y = p.height - ((Math.min(p.max, Math.max(p.min, v)) - p.min) / (p.max - p.min)) * p.height;
      // At most about one point per unit of width: a 10 Hz device would otherwise draw
      // thousands of points into a 110-unit line. The segment's last point is always kept.
      if (cur.length > 0 && x - lastX < 0.75) cur[cur.length - 1] = `${x.toFixed(1)},${y.toFixed(1)}`;
      else {
        cur.push(`${x.toFixed(1)},${y.toFixed(1)}`);
        lastX = x;
      }
    }
    prevT = h.t;
  }
  if (cur.length) segs.push(cur.join(" "));
  return (
    <svg
      width={p.fluid ? "100%" : p.width}
      height={p.height}
      viewBox={`0 0 ${p.width} ${p.height}`}
      preserveAspectRatio={p.fluid ? "none" : undefined}
      role="img"
      aria-label={p.label}
      className="block overflow-visible"
    >
      <line x1={0} y1={p.height} x2={p.width} y2={p.height} stroke="var(--border)" strokeWidth={1} vectorEffect="non-scaling-stroke" />
      {segs.map((s, i) =>
        s.includes(" ") ? (
          <polyline key={i} points={s} fill="none" stroke={p.color ?? "var(--text)"} strokeWidth={1.5} strokeLinejoin="round" strokeLinecap="round" vectorEffect="non-scaling-stroke" />
        ) : (
          <circle key={i} cx={Number(s.split(",")[0])} cy={Number(s.split(",")[1])} r={1.3} fill={p.color ?? "var(--text)"} />
        ),
      )}
    </svg>
  );
}

export function ConceptNote({ children }: { children: ReactNode }) {
  return <p className="text-xs muted px-4 pb-4">{children}</p>;
}
