"use client";

import { useRef, useState, type PointerEvent } from "react";
import { fmtElapsed, MIN_RANGE_MS, type Marker, type Range, type Segment } from "@/lib/replay";
import { niceTicks, useWidth } from "../athlete/charts";

/*
 * P06-M01: the whole recording as one strip (docs/design/replay.md): drills as
 * labelled bands, coach marks as ▲, drill starts and ends as ticks, the selected
 * range and the playhead. A click moves the playhead; a drag selects a range.
 * The strip is a pointer shortcut only: everything it does is also a button,
 * a list entry or the Timeline slider, which keyboard and screen-reader users use.
 */

const H = 64;
const PAD = 8;
const DRAG_PX = 6;

export function ReplayTimeline(p: {
  durationMs: number;
  posMs: number;
  range: Range | null;
  segments: Segment[];
  markers: Marker[];
  markerOf: (deviceId: string) => string | null;
  onSeek: (ms: number) => void;
  onRange: (r: Range) => void;
}) {
  const [ref, w] = useWidth<HTMLDivElement>();
  const svgRef = useRef<SVGSVGElement>(null);
  const drag = useRef<{ x0: number; ms0: number; moved: boolean } | null>(null);
  const [draft, setDraft] = useState<Range | null>(null);
  const [hover, setHover] = useState<number | null>(null);
  const inner = Math.max(1, w - 2 * PAD);
  const dur = Math.max(1, p.durationMs);
  const X = (ms: number) => PAD + (Math.max(0, Math.min(dur, ms)) / dur) * inner;
  const msAt = (clientX: number) => {
    const r = svgRef.current!.getBoundingClientRect();
    return Math.max(0, Math.min(dur, ((clientX - r.left - PAD) / inner) * dur));
  };
  const down = (e: PointerEvent<SVGSVGElement>) => {
    if (e.button !== 0) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = { x0: e.clientX, ms0: msAt(e.clientX), moved: false };
  };
  const move = (e: PointerEvent<SVGSVGElement>) => {
    const ms = msAt(e.clientX);
    setHover(ms);
    const d = drag.current;
    if (!d) return;
    if (!d.moved && Math.abs(e.clientX - d.x0) >= DRAG_PX) d.moved = true;
    if (d.moved) setDraft({ from: Math.min(d.ms0, ms), to: Math.max(d.ms0, ms) });
  };
  const up = (e: PointerEvent<SVGSVGElement>) => {
    const d = drag.current;
    drag.current = null;
    setDraft(null);
    if (!d) return;
    const ms = msAt(e.clientX);
    if (d.moved && Math.abs(ms - d.ms0) >= MIN_RANGE_MS) p.onRange({ from: Math.min(d.ms0, ms), to: Math.max(d.ms0, ms) });
    else p.onSeek(ms);
  };

  const ticks = niceTicks(0, dur / 60_000, Math.max(2, Math.floor(inner / 110))).map((m) => m * 60_000).filter((t) => t <= dur);
  const shownRange = draft ?? p.range;
  const marks = p.markers.filter((m) => m.inside && m.kind === "mark");
  const bounds = p.markers.filter((m) => m.inside && m.kind !== "mark");

  return (
    <div ref={ref} className="relative w-full select-none" data-testid="replay-strip">
      <svg
        ref={svgRef}
        width={w}
        height={H}
        role="img"
        aria-label={`Recording ${fmtElapsed(dur)} long: ${p.segments.length} drill${p.segments.length === 1 ? "" : "s"}, ${marks.length} coach mark${marks.length === 1 ? "" : "s"}. Use the Timeline slider, the drill and mark lists and the range buttons to move.`}
        className="block touch-none cursor-pointer"
        onPointerDown={down}
        onPointerMove={move}
        onPointerUp={up}
        onPointerLeave={() => setHover(null)}
        onPointerCancel={() => {
          drag.current = null;
          setDraft(null);
        }}
      >
        <rect x={PAD} y={2} width={inner} height={24} rx={3} fill="var(--subtle)" />
        {p.segments.map((s) => {
          const x0 = X(s.from);
          const x1 = X(s.to);
          return (
            <g key={s.id} data-testid="strip-drill">
              <rect x={x0} y={2} width={Math.max(2, x1 - x0)} height={24} rx={3} fill="var(--surface)" stroke="var(--text-2)" strokeWidth={1} strokeDasharray={s.openEnd ? "4 3" : undefined} />
              {x1 - x0 > 40 && (
                <text x={x0 + 5} y={18} fontSize={11} fill="var(--text)" style={{ fontFamily: "var(--font-label)" }}>
                  {fit(s.label, x1 - x0 - 10)}
                </text>
              )}
            </g>
          );
        })}
        {bounds.map((m) => (
          <line key={m.id} x1={X(m.at)} x2={X(m.at)} y1={28} y2={40} stroke="var(--text-2)" strokeWidth={1} />
        ))}
        {marks.map((m) => (
          <g key={m.id} data-testid="strip-mark">
            <path d={`M ${X(m.at)} 29 l 5 9 h -10 z`} fill="var(--text)" />
            <title>{`Mark ${fmtElapsed(m.at)}${m.label ? `: ${m.label}` : ""}${m.deviceId ? ` (#${p.markerOf(m.deviceId) ?? "?"})` : ""}`}</title>
          </g>
        ))}
        <line x1={PAD} x2={PAD + inner} y1={44} y2={44} stroke="var(--border)" />
        {ticks.map((t) => (
          <g key={t}>
            <line x1={X(t)} x2={X(t)} y1={44} y2={48} stroke="var(--text-2)" />
            <text x={X(t)} y={60} fontSize={11} textAnchor={t === 0 ? "start" : "middle"} fill="var(--text-2)" className="num">
              {fmtElapsed(t)}
            </text>
          </g>
        ))}
        {shownRange && (
          <rect
            data-testid="strip-range"
            x={X(shownRange.from)}
            y={1}
            width={Math.max(2, X(shownRange.to) - X(shownRange.from))}
            height={44}
            fill="var(--accent)"
            fillOpacity={0.16}
            stroke="var(--accent)"
            strokeWidth={2}
          />
        )}
        {hover !== null && <line x1={X(hover)} x2={X(hover)} y1={0} y2={46} stroke="var(--text-2)" strokeDasharray="2 2" />}
        <line x1={X(p.posMs)} x2={X(p.posMs)} y1={0} y2={48} stroke="var(--text)" strokeWidth={2} />
        <path d={`M ${X(p.posMs) - 5} 0 h 10 l -5 6 z`} fill="var(--text)" />
      </svg>
      {hover !== null && (
        <div className="pointer-events-none absolute -top-7 num text-xs rounded px-1.5 py-0.5" style={{ left: Math.min(w - 60, Math.max(0, X(hover) - 24)), background: "var(--surface)", border: "1px solid var(--border)" }}>
          {fmtElapsed(hover)}
        </div>
      )}
    </div>
  );
}

/** Cuts a label to fit about `px` pixels at 11 px type. */
function fit(s: string, px: number) {
  const n = Math.max(1, Math.floor(px / 6.4));
  return s.length <= n ? s : `${s.slice(0, Math.max(1, n - 1))}…`;
}
