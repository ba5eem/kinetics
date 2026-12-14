"use client";

import { END_ZONE_M, FIELD_LENGTH_M, FIELD_WIDTH_M, YARD_M } from "@kinetics/field";
import { HASH_Y_M, PLAY_LIMITS, actionStart, type PlayAction, type PlayDoc, type PlayPlayer, type PlayPoint } from "@kinetics/playbook";
import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode, type Ref } from "react";
import { cardGuides, cardYardLines } from "@/lib/play-card";
import { playerSummary, pointText } from "@/lib/playbook-edit";
import { ConceptField, PAD } from "../concepts/shared";

/*
 * P06-M03: one drawing of a play, used by the editor views and the thumbnails.
 * Conventions of paper play diagrams: offense as circles, defense as triangles,
 * a route ends in an arrow, a block in a T, a motion is a wavy line. Side and
 * action are told apart by shape and line, never by colour alone.
 */

/** Where the line of scrimmage is drawn on the field frame: the offense's own 40, attacking left to right. */
export const LOS_X = END_ZONE_M + 40 * YARD_M;

export type Orientation = "field" | "card";
export type Ink = "turf" | "quiet" | "card";

export interface Selection {
  playerId?: string | null;
  actionId?: string | null;
  noteId?: string | null;
}

const INK: Record<Ink, { ink: string; offFill: string; offText: string; defFill: string; defText: string; sel: string; los: string; faint: string }> = {
  turf: { ink: "var(--r-line)", offFill: "var(--r-mk2-fill)", offText: "var(--r-mk2-text)", defFill: "var(--r-mk-fill)", defText: "var(--r-mk-text)", sel: "var(--r-acc)", los: "var(--r-acc)", faint: "var(--r-line)" },
  quiet: { ink: "var(--text)", offFill: "var(--q-mk-fill)", offText: "var(--q-mk-text)", defFill: "var(--page)", defText: "var(--text)", sel: "var(--sel)", los: "var(--sel)", faint: "var(--text-2)" },
  card: { ink: "var(--text)", offFill: "var(--surface)", offText: "var(--text)", defFill: "var(--text)", defText: "var(--page)", sel: "var(--sel)", los: "var(--text)", faint: "var(--text-2)" },
};

/** Play frame → drawing coordinates (metres). Field: the field frame. Card: offense at the bottom attacking up. */
export function projector(o: Orientation, hash: PlayDoc["hash"]) {
  if (o === "field") {
    const hy = HASH_Y_M[hash];
    return {
      to: (p: PlayPoint) => ({ x: LOS_X + p.x, y: hy + p.y }),
      from: (q: PlayPoint) => ({ x: q.x - LOS_X, y: q.y - hy }),
    };
  }
  return { to: (p: PlayPoint) => ({ x: p.y, y: -p.x }), from: (q: PlayPoint) => ({ x: -q.y, y: q.x }) };
}

export interface ViewBox {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** The part of the field a play is edited in: 15 yd behind the line to 35 yd beyond it. */
export function fieldView(behindYd = 15, aheadYd = 35): ViewBox {
  return { x: LOS_X - behindYd * YARD_M, y: -PAD, w: (behindYd + aheadYd) * YARD_M, h: FIELD_WIDTH_M + 2 * PAD };
}

/** Card view in card coordinates: 40 yd across centred on the ball, 9 yd behind to 22 yd beyond the line. */
export function cardView(halfWidthYd = 20, behindYd = 9, aheadYd = 22): ViewBox {
  return { x: -halfWidthYd * YARD_M, y: -aheadYd * YARD_M, w: 2 * halfWidthYd * YARD_M, h: (aheadYd + behindYd) * YARD_M };
}

/** Pointer → play frame coordinates, clamped to the play area. */
export function playPointOf(e: { clientX: number; clientY: number }, svg: SVGSVGElement | null, o: Orientation, hash: PlayDoc["hash"]): PlayPoint | null {
  const m = svg?.getScreenCTM();
  if (!svg || !m) return null;
  const pt = new DOMPoint(e.clientX, e.clientY).matrixTransform(m.inverse());
  const p = projector(o, hash).from({ x: pt.x, y: pt.y });
  const L = PLAY_LIMITS;
  return { x: Math.min(L.maxX, Math.max(L.minX, p.x)), y: Math.max(-L.maxAbsY, Math.min(L.maxAbsY, p.y)) };
}

const pathD = (pts: PlayPoint[]) => pts.map((p, i) => `${i ? "L" : "M"}${p.x.toFixed(3)} ${p.y.toFixed(3)}`).join(" ");

/** A wavy line along a polyline (the motion convention). */
function wavyD(pts: PlayPoint[], amp = 0.35, wave = 1.4): string {
  const out: PlayPoint[] = [];
  let s = 0;
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1]!;
    const b = pts[i]!;
    const d = Math.hypot(b.x - a.x, b.y - a.y);
    if (d === 0) continue;
    const ux = (b.x - a.x) / d;
    const uy = (b.y - a.y) / d;
    const n = Math.max(2, Math.ceil(d / 0.2));
    for (let k = 0; k <= n; k++) {
      const f = k / n;
      const w = Math.sin(((s + f * d) / wave) * 2 * Math.PI) * amp * (k === n && i === pts.length - 1 ? 0 : 1);
      out.push({ x: a.x + ux * f * d - uy * w, y: a.y + uy * f * d + ux * w });
    }
    s += d;
  }
  return pathD(out.length ? out : pts);
}

function endCap(kind: PlayAction["kind"], a: PlayPoint, b: PlayPoint, ink: string, w: number): ReactNode {
  const d = Math.hypot(b.x - a.x, b.y - a.y) || 1;
  const ux = (b.x - a.x) / d;
  const uy = (b.y - a.y) / d;
  if (kind === "block") {
    const h = 0.9;
    return <line x1={b.x - uy * h} y1={b.y + ux * h} x2={b.x + uy * h} y2={b.y - ux * h} stroke={ink} strokeWidth={w * 1.3} strokeLinecap="round" />;
  }
  const L = 1.1;
  const W = 0.6;
  return (
    <polygon
      points={`${b.x},${b.y} ${b.x - ux * L - uy * W},${b.y - uy * L + ux * W} ${b.x - ux * L + uy * W},${b.y - uy * L - ux * W}`}
      fill={ink}
    />
  );
}

export interface PlayDiagramProps {
  doc: PlayDoc;
  orientation: Orientation;
  ink: Ink;
  view: ViewBox;
  label: string;
  /** Positions to draw players at (animation); alignments when absent. */
  positions?: Map<string, PlayPoint> | null;
  selection?: Selection;
  /** A path being drawn: its points in the play frame, starting at the player. */
  draft?: PlayPoint[] | null;
  draftKind?: PlayAction["kind"];
  /** Where the keyboard would add the next point of the path being drawn (#58). */
  cursor?: PlayPoint | null;
  svgRef?: Ref<SVGSVGElement>;
  /** Players can be focused and chosen (buttons inside the drawing). */
  interactive?: boolean;
  onPlayerDown?: (id: string, e: PointerEvent<SVGGElement>) => void;
  onPlayerKey?: (id: string, e: KeyboardEvent<SVGGElement>) => void;
  onActionDown?: (id: string, e: PointerEvent<SVGGElement>) => void;
  onNoteDown?: (id: string, e: PointerEvent<SVGGElement>) => void;
  /** Notes take focus and keys (#58): Enter edits, arrows move, Delete removes. */
  onNoteKey?: (id: string, e: KeyboardEvent<SVGGElement>) => void;
  onBackgroundDown?: (e: PointerEvent<Element>) => void;
  onPointerMove?: (e: PointerEvent<Element>) => void;
  onPointerUp?: (e: PointerEvent<Element>) => void;
  className?: string;
  /** Dim the players not involved (C's focus on one lane). */
  dimOthers?: string | null;
  testid?: string;
  /** Largest height, in % of the viewport height; the width follows the view's shape. */
  maxVh?: number;
  /** The print-only copy of the card (#57): its test ids start with "print-" so they do not count twice. */
  print?: boolean;
}

/** Smallest touch target: a tap within 22 px of a player reaches them (a 44 px target, CLAUDE.md). */
const TARGET_HALF_PX = 22;
const HIT_M = 2.3;

export function PlayDiagram({ svgRef, ...p }: PlayDiagramProps) {
  const pr = projector(p.orientation, p.doc.hash);
  // Drawing scale, for touch targets that stay 44 px wide on a phone.
  const box = useRef<HTMLDivElement | null>(null);
  const ownSvg = () => box.current?.querySelector("svg") ?? null;
  const [pxPerM, setPxPerM] = useState(0);
  const viewW = p.view.w;
  useEffect(() => {
    const el = box.current?.querySelector("svg");
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => setPxPerM(el.getBoundingClientRect().width / viewW));
    ro.observe(el);
    return () => ro.disconnect();
  }, [viewW]);
  const hitM = pxPerM > 0 ? Math.max(HIT_M, (TARGET_HALF_PX + 0.5) / pxPerM) : HIT_M;
  const c = INK[p.ink];
  const W = 0.28;
  const sel = p.selection ?? {};
  const losA = p.orientation === "field" ? { x: LOS_X, y: 0 } : { x: p.view.x, y: 0 };
  const losB = p.orientation === "field" ? { x: LOS_X, y: FIELD_WIDTH_M } : { x: p.view.x + p.view.w, y: 0 };
  const pos = (pl: PlayPlayer) => pr.to(p.positions?.get(pl.id) ?? pl);
  const animating = !!p.positions;
  const tid = (id: string) => (p.print ? `print-${id}` : id);

  const actions = p.doc.actions.map((a) => {
    const start = actionStart(p.doc, a.id);
    if (!start) return null;
    const pts = [start, ...a.points].map(pr.to);
    const on = sel.actionId === a.id || (!!sel.playerId && sel.playerId === a.playerId);
    const dim = p.dimOthers && p.dimOthers !== a.playerId;
    const ink = on ? c.sel : c.ink;
    const w = on ? W * 1.6 : W;
    const n = pts.length;
    return (
      <g
        key={a.id}
        data-testid={tid("play-action")}
        data-kind={a.kind}
        data-action={a.id}
        opacity={dim ? 0.3 : 1}
        onPointerDown={p.onActionDown ? (e) => p.onActionDown!(a.id, e) : undefined}
        style={p.onActionDown ? { cursor: "pointer" } : undefined}
      >
        {/* Wide invisible stroke: a 44 px target for touch. */}
        {p.onActionDown && <path d={pathD(pts)} stroke="transparent" strokeWidth={2.4} fill="none" />}
        <path
          d={a.kind === "motion" ? wavyD(pts) : pathD(pts)}
          stroke={ink}
          strokeWidth={w}
          fill="none"
          strokeLinejoin="round"
          strokeLinecap="round"
        />
        {endCap(a.kind, pts[n - 2]!, pts[n - 1]!, ink, w)}
      </g>
    );
  });

  const draft = p.draft && p.draft.length > 0 ? p.draft.map(pr.to) : null;

  const body = (
    <>
      {p.orientation === "card" && <CardBackground view={p.view} hash={p.doc.hash} tid={tid} />}
      {/* line of scrimmage */}
      <line x1={losA.x} y1={losA.y} x2={losB.x} y2={losB.y} stroke={c.los} strokeWidth={0.22} strokeDasharray="1.2 0.8" data-testid={tid("los")} />
      <g>{actions}</g>
      {draft && (
        <g data-testid={tid("play-draft")} data-points={draft.length - 1} style={{ pointerEvents: "none" }}>
          <path d={p.draftKind === "motion" ? wavyD(draft) : pathD(draft)} stroke={c.sel} strokeWidth={W * 1.6} fill="none" strokeDasharray="0.9 0.5" />
          {draft.slice(1).map((q, i) => (
            <circle key={i} cx={q.x} cy={q.y} r={0.45} fill={c.sel} />
          ))}
          {p.cursor &&
            (() => {
              // The keyboard cursor: a ring with a cross, and a thin line from the last point to it.
              const q = pr.to(p.cursor);
              const last = draft[draft.length - 1]!;
              return (
                <g data-testid={tid("draft-cursor")} data-x={p.cursor.x.toFixed(2)} data-y={p.cursor.y.toFixed(2)}>
                  <line x1={last.x} y1={last.y} x2={q.x} y2={q.y} stroke={c.sel} strokeWidth={0.12} strokeDasharray="0.4 0.4" />
                  <circle cx={q.x} cy={q.y} r={0.9} fill="none" stroke={c.sel} strokeWidth={0.18} />
                  <line x1={q.x - 1.3} x2={q.x + 1.3} y1={q.y} y2={q.y} stroke={c.sel} strokeWidth={0.12} />
                  <line x1={q.x} x2={q.x} y1={q.y - 1.3} y2={q.y + 1.3} stroke={c.sel} strokeWidth={0.12} />
                </g>
              );
            })()}
        </g>
      )}
      {p.doc.notesOnField.map((n, i) => {
        const q = pr.to(n);
        if (p.orientation === "card") {
          // #57: on the card a note is a numbered key; the legend under the drawing holds its full text.
          return (
            <g key={n.id} data-testid={tid("play-note")} data-note={n.id} data-key={i + 1} data-x={n.x.toFixed(2)} data-y={n.y.toFixed(2)}>
              <circle cx={q.x} cy={q.y} r={0.8} fill={c.offFill} stroke={c.ink} strokeWidth={0.12} />
              <text x={q.x} y={q.y + 0.32} fontSize={0.9} fontWeight={700} textAnchor="middle" fill={c.offText} fontFamily="var(--font-sans)">
                {i + 1}
              </text>
            </g>
          );
        }
        const on = sel.noteId === n.id;
        const w = Math.min(14, 0.62 * n.text.length + 1.2);
        return (
          <g
            key={n.id}
            data-testid={tid("play-note")}
            data-note={n.id}
            data-x={n.x.toFixed(2)}
            data-y={n.y.toFixed(2)}
            role={p.onNoteKey ? "button" : undefined}
            tabIndex={p.onNoteKey ? 0 : undefined}
            aria-pressed={p.onNoteKey ? on : undefined}
            aria-label={p.onNoteKey ? `Note: ${n.text}. ${pointText(n)}. Enter to edit, arrow keys move it, Delete removes it.` : undefined}
            className={p.onNoteKey ? "play-player" : undefined}
            onKeyDown={p.onNoteKey ? (e) => p.onNoteKey!(n.id, e) : undefined}
            onPointerDown={p.onNoteDown ? (e) => p.onNoteDown!(n.id, e) : undefined}
            style={p.onNoteDown ? { cursor: "pointer" } : undefined}
          >
            {p.onNoteKey &&
              (() => {
                // A note is a 44 px target too (CLAUDE.md): an invisible area at least that large around it.
                const minM = pxPerM > 0 ? (2 * TARGET_HALF_PX + 1) / pxPerM : 0;
                const hw = Math.max(w + 0.8, minM);
                const hh = Math.max(2.5, minM);
                const cx = q.x - 0.3 + w / 2;
                const cy = q.y - 0.4;
                return <rect x={cx - hw / 2} y={cy - hh / 2} width={hw} height={hh} fill="transparent" />;
              })()}
            {p.onNoteKey && <rect className="focus-ring" x={q.x - 0.7} y={q.y - 1.65} width={w + 0.8} height={2.5} rx={0.5} fill="none" strokeWidth={0.3} />}
            <rect x={q.x - 0.3} y={q.y - 1.25} width={w} height={1.7} rx={0.3} fill={c.offFill} stroke={on ? c.sel : c.ink} strokeWidth={on ? 0.25 : 0.12} />
            <text x={q.x + 0.3} y={q.y} fontSize={1} fill={c.offText} fontFamily="var(--font-sans)">
              {n.text.length > 22 ? `${n.text.slice(0, 21)}…` : n.text}
            </text>
          </g>
        );
      })}
      {/* ball */}
      <ellipse {...(() => { const b = pr.to({ x: 0, y: 0 }); return { cx: b.x, cy: b.y }; })()} rx={0.45} ry={0.3} fill="#8b4513" stroke={c.ink} strokeWidth={0.08} />
      {p.doc.players.map((pl) => {
        const q = pos(pl);
        const home = pr.to(pl);
        const on = sel.playerId === pl.id;
        const dim = p.dimOthers && p.dimOthers !== pl.id;
        const r = 0.85;
        const shape =
          pl.side === "offense" ? (
            <circle cx={q.x} cy={q.y} r={r} fill={c.offFill} stroke={on ? c.sel : c.ink} strokeWidth={on ? 0.35 : 0.16} />
          ) : (
            (() => {
              // Triangle pointing at the offense.
              const dir = p.orientation === "field" ? { x: -1, y: 0 } : { x: 0, y: 1 };
              const px = -dir.y;
              const py = dir.x;
              const R = 1.1;
              return (
                <polygon
                  points={`${q.x + dir.x * R},${q.y + dir.y * R} ${q.x - dir.x * R * 0.6 + px * R},${q.y - dir.y * R * 0.6 + py * R} ${q.x - dir.x * R * 0.6 - px * R},${q.y - dir.y * R * 0.6 - py * R}`}
                  fill={c.defFill}
                  stroke={on ? c.sel : c.ink}
                  strokeWidth={on ? 0.35 : 0.12}
                  strokeLinejoin="round"
                />
              );
            })()
          );
        return (
          <g
            key={pl.id}
            data-testid={tid("play-player")}
            data-player={pl.id}
            data-side={pl.side}
            data-label={pl.label}
            data-x={q.x.toFixed(2)}
            data-y={q.y.toFixed(2)}
            role={p.interactive ? "button" : undefined}
            tabIndex={p.interactive ? 0 : undefined}
            aria-pressed={p.interactive ? on : undefined}
            aria-label={p.interactive ? playerSummary(p.doc, pl) : undefined}
            data-tip={p.interactive ? `${pl.label}: choose this player${p.onPlayerKey ? "; arrow keys move them half a yard (Shift: 5 yd)" : ""}` : undefined}
            opacity={dim ? 0.35 : 1}
            onKeyDown={p.onPlayerKey ? (e) => p.onPlayerKey!(pl.id, e) : undefined}
            style={p.onPlayerDown ? { cursor: "pointer", touchAction: "none" } : undefined}
            className="play-player"
          >
            {animating && (Math.abs(home.x - q.x) > 0.05 || Math.abs(home.y - q.y) > 0.05) && (
              <circle cx={home.x} cy={home.y} r={r * 0.9} fill="none" stroke={c.faint} strokeWidth={0.1} strokeDasharray="0.3 0.3" opacity={0.7} />
            )}
            <circle cx={q.x} cy={q.y} r={hitM} fill="transparent" />
            {/* Keyboard focus: a ring drawn around the player (an outline would follow the wide touch target). */}
            {p.interactive && <circle className="focus-ring" cx={q.x} cy={q.y} r={r + 0.75} fill="none" strokeWidth={0.3} />}
            {shape}
            <text
              x={q.x}
              y={q.y + (pl.side === "defense" && p.orientation === "card" ? -0.1 : 0.3)}
              fontSize={pl.label.length > 2 ? 0.62 : 0.8}
              fontWeight={700}
              textAnchor="middle"
              fill={pl.side === "offense" ? c.offText : c.defText}
              fontFamily="var(--font-sans)"
              style={{ pointerEvents: "none" }}
            >
              {pl.label}
            </text>
          </g>
        );
      })}
    </>
  );

  const vb = `${p.view.x} ${p.view.y} ${p.view.w} ${p.view.h}`;
  // Pointer handlers sit on the wrapper: events from the drawing bubble to it.
  const ratio = p.view.w / p.view.h;
  const wrap = {
    className: p.className,
    // The drawing keeps the view's shape: limit the height through the width, so nothing outside the view shows.
    style: p.maxVh ? { maxWidth: `calc(${p.maxVh}vh * ${ratio.toFixed(4)})`, width: "100%", marginInline: "auto" } : undefined,
    "data-testid": p.testid ?? "play-diagram",
    // Players, notes and movements stop the events they handle; whatever reaches here is a tap on the field.
    onPointerDown: (e: PointerEvent<Element>) => p.onBackgroundDown?.(e),
    // A tap reaches the NEAREST player within reach, before anything drawn under them: players close together
    // (linemen a yard apart) overlap their targets, and the one on top is not always the one meant.
    onPointerDownCapture: (e: PointerEvent<Element>) => {
      const svg = ownSvg();
      const ctm = svg?.getScreenCTM();
      if (!p.onPlayerDown || !svg || !ctm) return;
      const at = new DOMPoint(e.clientX, e.clientY).matrixTransform(ctm.inverse());
      let best: string | null = null;
      let bestD = hitM;
      for (const pl of p.doc.players) {
        const q = pos(pl);
        const d = Math.hypot(q.x - at.x, q.y - at.y);
        if (d <= bestD) {
          bestD = d;
          best = pl.id;
        }
      }
      // The handler stops the event when it takes it; otherwise (drawing a path) the tap goes on to the field.
      if (best) p.onPlayerDown(best, e as unknown as PointerEvent<SVGGElement>);
    },
    onPointerMove: p.onPointerMove,
    onPointerUp: p.onPointerUp,
    onPointerCancel: p.onPointerUp,
  };
  if (p.orientation === "field") {
    return (
      <div ref={box} {...wrap}>
        <ConceptField tone={p.ink === "turf" ? "rich" : "quiet"} label={p.label} role={p.interactive ? "group" : "img"} viewBox={p.view} svgRef={svgRef} className="touch-none select-none">
          <rect x={-PAD} y={-PAD} width={FIELD_LENGTH_M + 2 * PAD} height={FIELD_WIDTH_M + 2 * PAD} fill="transparent" data-bg="1" />
          {body}
        </ConceptField>
      </div>
    );
  }
  return (
    <div ref={box} {...wrap}>
      <svg ref={svgRef} viewBox={vb} role={p.interactive ? "group" : "img"} aria-label={p.label} className="block w-full h-auto touch-none select-none" style={{ background: "var(--surface)", borderRadius: 14 }}>
        {body}
      </svg>
    </div>
  );
}

function CardBackground({ view, hash, tid }: { view: ViewBox; hash: PlayDoc["hash"]; tid: (id: string) => string }) {
  const lines: ReactNode[] = [];
  // Every 5 yd from the line, both ways, over the whole (fitted) view.
  for (const yd of cardYardLines(view)) {
    const y = -yd * YARD_M;
    lines.push(<line key={`l${yd}`} x1={view.x} x2={view.x + view.w} y1={y} y2={y} stroke="var(--border)" strokeWidth={0.08} />);
    lines.push(
      <text key={`t${yd}`} x={view.x + 0.5} y={y - 0.3} fontSize={0.9} fill="var(--text-2)" fontFamily="var(--font-sans)">
        {yd > 0 ? `+${yd}` : yd}
      </text>,
    );
  }
  // Hash marks where the chosen ball placement puts them (#56): 1 yd ticks each yard; the sidelines when in view.
  const g = cardGuides(hash);
  const hashes: ReactNode[] = [];
  for (let yd = Math.ceil(-(view.y + view.h) / YARD_M); -yd * YARD_M >= view.y; yd++) {
    const y = -yd * YARD_M;
    for (const x of g.hashes) if (x >= view.x && x <= view.x + view.w) hashes.push(<line key={`h${yd}${x}`} x1={x - 0.3} x2={x + 0.3} y1={y} y2={y} stroke="var(--border)" strokeWidth={0.1} />);
  }
  const sidelines = g.sidelines.filter((x) => x >= view.x && x <= view.x + view.w);
  return (
    <g data-testid={tid("card-guides")} data-hash-left={g.hashes[0].toFixed(2)} data-hash-right={g.hashes[1].toFixed(2)} data-sidelines={sidelines.map((x) => x.toFixed(2)).join(" ")}>
      <rect x={view.x} y={view.y} width={view.w} height={view.h} fill="var(--surface)" data-bg="1" />
      {lines}
      {hashes}
      {sidelines.map((x) => (
        <line key={`s${x}`} x1={x} x2={x} y1={view.y} y2={view.y + view.h} stroke="var(--text-2)" strokeWidth={0.2} />
      ))}
    </g>
  );
}
