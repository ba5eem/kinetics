"use client";

import { memo, useEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import type { ActionKind, ActionTiming, PlayDoc } from "@kinetics/playbook";
import { actionText, deleteAction, fmtPlayTime } from "@/lib/playbook-edit";
import { laneScale, laneShift, playMoments, sameTime, shiftAction, shiftedWait, type LaneScale, type LaneShift } from "@/lib/play-lanes";
import { PlaybackBar, btn, type PlayEditor, type Playback } from "./editor";
import type { Selection } from "./PlayDiagram";

/*
 * P06-M03: the playback panel under the field (from concept C, chosen by the owner).
 * One lane per moving player on a shared clock from the first motion to the end of
 * the play. A bar runs from when a movement starts to when it ends at its planned
 * speed; a dotted lead-in is its wait. Drag a bar sideways, or press ← → on it
 * (0.1 s, Shift 0.5 s), to change when it starts; Delete removes it. Moments jump
 * the drawing to the snap, +1 s and so on.
 *
 * P08-R01: a bar moves only where the timing allows it (#53): a route or block by its own wait; a motion
 * by the wait before the player's next motion; the last motion ends at the snap and is fixed. Bars are as
 * long as their movement; the lanes widen (and scroll sideways) until the shortest movement is a 44 px
 * target, and the ruler labels are spaced by the width available (#55). Moments exist only inside the
 * play (#54).
 */

const KIND_GLYPH: Record<ActionKind, string> = { route: "→", block: "⊥", motion: "∿" };
/** Width of the player names column, px. */
const NAME_PX = 72;

export function PlayLanes({ ed, pb, sel, setSel }: { ed: PlayEditor; pb: Playback; sel: Selection; setSel: (s: Selection) => void }) {
  const [allLanes, setAllLanes] = useState(false);
  const [said, setSaid] = useState("");
  const box = useRef<HTMLDivElement>(null);
  const [availPx, setAvailPx] = useState(0);
  useEffect(() => {
    const el = box.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => setAvailPx(el.clientWidth - NAME_PX));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const doc = ed.doc as PlayDoc;
  const timing = pb.timing;
  const scale = useMemo(() => laneScale(availPx > 0 ? availPx : 600, timing), [availPx, timing]);
  const px = (t: number) => (t - scale.t0) * scale.pxPerS;
  const moments = playMoments(timing);
  const still = doc.players.filter((p) => !doc.actions.some((a) => a.playerId === p.id)).length;

  return (
    <section className="card p-3 flex flex-col gap-2" aria-label="Playback and timing" data-testid="lanes-panel">
      <PlaybackBar pb={pb} />
      <div className="flex flex-wrap gap-1" role="group" aria-label="Key moments">
        {moments.map((m) => (
          <button
            key={m.id}
            type="button"
            className="min-h-11 px-3 rounded-full text-sm num"
            style={btn(sameTime(pb.t, m.t))}
            onClick={() => {
              pb.pause();
              pb.setT(m.t);
            }}
            data-tip={`Show everyone at ${m.id === "Snap" ? "the snap" : m.label.toLowerCase()} (${fmtPlayTime(m.t)})`}
            data-testid={`moment-${m.id}`}
          >
            {m.label}
          </button>
        ))}
      </div>
      <div ref={box} className="overflow-x-auto" data-testid="lanes-scroll" data-scrolls={scale.scrolls ? "1" : undefined}>
        <div className="relative flex flex-col" style={{ width: NAME_PX + scale.trackPx }} data-testid="lanes" data-px-per-s={scale.pxPerS.toFixed(2)}>
          <div className="flex items-end h-6" aria-hidden="true">
            <div className="shrink-0" style={{ width: NAME_PX }} />
            <div className="relative shrink-0 h-full" style={{ width: scale.trackPx }}>
              {scale.ticks.map((k) => (
                <span key={k.t} className="absolute bottom-0 text-[11px] num muted -translate-x-1/2" style={{ left: px(k.t) }} data-testid="lane-tick">
                  {k.label}
                </span>
              ))}
            </div>
          </div>
          {/* The lanes do not depend on the playback time: they are not drawn again on every animation frame (#55). */}
          <LaneRows doc={doc} timing={timing} scale={scale} allLanes={allLanes} selPlayerId={sel.playerId ?? null} selActionId={sel.actionId ?? null} change={ed.change} endGroup={ed.endGroup} setSel={setSel} setSaid={setSaid} />
          {pb.t !== null && <span className="absolute bottom-0 w-0.5 pointer-events-none" style={{ top: 24, left: NAME_PX + px(pb.t), background: "var(--sel)" }} data-testid="lane-playhead" aria-hidden="true" />}
        </div>
      </div>
      <p className="text-sm min-h-5" aria-live="polite" data-testid="lanes-said">
        {said}
      </p>
      {still > 0 && (
        <button
          type="button"
          className="min-h-11 px-3 rounded-full text-sm self-start"
          style={btn(allLanes)}
          onClick={() => setAllLanes(!allLanes)}
          aria-pressed={allLanes}
          data-tip={allLanes ? "Hide the lanes of players who do not move" : "Show a lane for every player"}
          data-testid="lanes-all"
        >
          {allLanes ? "Hide players without movement" : `Show the ${still} player${still === 1 ? "" : "s"} without movement`}
        </button>
      )}
      <p className="text-xs muted">
        Bars run from when a movement starts to when it ends at its planned speed; a dotted line is a wait. Motions end at the snap: the last one is fixed (marked at
        its end), and an earlier one moves by the wait before the next. {scale.scrolls ? "The lanes scroll sideways so short movements stay easy to tap. " : ""}Times and
        speeds are the plan you set, not measurements or predictions.
      </p>
    </section>
  );
}

interface LaneRowsProps {
  doc: PlayDoc;
  timing: Playback["timing"];
  scale: LaneScale;
  allLanes: boolean;
  selPlayerId: string | null;
  selActionId: string | null;
  change: PlayEditor["change"];
  endGroup: PlayEditor["endGroup"];
  setSel: (s: Selection) => void;
  setSaid: (s: string) => void;
}

const LaneRows = memo(function LaneRows({ doc, timing, scale, allLanes, selPlayerId, selActionId, change, endGroup, setSel, setSaid }: LaneRowsProps) {
  const drag = useRef<{ id: string; shift: LaneShift; x0: number; d0: number; pointer: number } | null>(null);
  const px = (t: number) => (t - scale.t0) * scale.pxPerS;
  const choose = (playerId: string, actionId?: string) => setSel(actionId ? { playerId, actionId } : { playerId });

  const nudge = (a: ActionTiming, dt: number) => {
    const r = shiftAction(doc, a.actionId, dt);
    if (!r.moved) return setSaid(r.why ?? "");
    change(() => r.doc, `nudge-${a.actionId}`);
    setSaid("");
  };
  const barKey = (a: ActionTiming, e: KeyboardEvent<HTMLButtonElement>) => {
    const step = e.shiftKey ? 0.5 : 0.1;
    if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
      e.preventDefault();
      nudge(a, e.key === "ArrowRight" ? step : -step);
    } else if (e.key === "Delete" || e.key === "Backspace") {
      e.preventDefault();
      change((d) => deleteAction(d, a.actionId));
      setSel({ playerId: a.playerId });
    }
  };
  const barDown = (a: ActionTiming, e: PointerEvent<HTMLButtonElement>) => {
    choose(a.playerId, a.actionId);
    const shift = laneShift(doc, a.actionId);
    if (!shift) return;
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // No active pointer (synthetic events): dragging still works without capture.
    }
    const target = doc.actions.find((x) => x.id === shift.targetId)!;
    drag.current = { id: a.actionId, shift, x0: e.clientX, d0: target.delayS, pointer: e.pointerId };
  };
  const barMove = (a: ActionTiming, e: PointerEvent<HTMLButtonElement>) => {
    const d = drag.current;
    if (!d || d.pointer !== e.pointerId || d.id !== a.actionId) return;
    const v = shiftedWait(d.shift, d.d0, (e.clientX - d.x0) / scale.pxPerS);
    change((x) => ({ ...x, actions: x.actions.map((q) => (q.id === d.shift.targetId ? { ...q, delayS: v } : q)) }), `bar-${d.id}-${d.x0}`);
  };
  const barUp = () => {
    drag.current = null;
    endGroup();
  };

  const sorted = [...doc.players].sort((a, b) => (a.side === b.side ? 0 : a.side === "offense" ? -1 : 1));
  const moving = new Set(doc.actions.map((a) => a.playerId));
  // Lanes of players who move, and of the chosen player; the others on request.
  const players = allLanes ? sorted : sorted.filter((p) => moving.has(p.id) || p.id === selPlayerId);
  return players.map((p) => {
    const mine = timing.actions.filter((a) => a.playerId === p.id);
    const on = selPlayerId === p.id;
    return (
      <div key={p.id} className="flex items-center min-h-11" style={{ borderTop: "var(--border-w) solid var(--border)", background: on ? "var(--subtle)" : undefined }} data-testid="lane" data-label={p.label}>
        <button
          type="button"
          className="sticky left-0 z-10 shrink-0 min-h-11 text-left px-2 text-sm font-semibold truncate"
          style={{ width: NAME_PX, background: on ? "var(--subtle)" : "var(--surface)" }}
          onClick={() => choose(p.id)}
          aria-pressed={on}
          data-tip={`${p.label}: choose this player`}
        >
          {p.side === "offense" ? "○" : "△"} {p.label}
        </button>
        <div className="relative shrink-0 h-12" style={{ width: scale.trackPx }}>
          <span className="absolute top-0 bottom-0 w-px" style={{ left: px(0), background: "var(--text-2)" }} aria-hidden="true" />
          {mine.length === 0 && <span className="absolute left-1 top-3.5 text-xs muted">no movement</span>}
          {mine.map((a) => {
            const chosen = selActionId === a.actionId;
            const wait = a.startS - a.waitS;
            const shift = laneShift(doc, a.actionId);
            const action = doc.actions.find((x) => x.id === a.actionId)!;
            const how = shift
              ? a.kind === "motion"
                ? "Arrow keys move it 0.1 s earlier or later (Shift 0.5 s) by changing the wait before the next motion"
                : "Arrow keys move it 0.1 s earlier or later (Shift 0.5 s) by changing its wait"
              : "Fixed: the last motion ends at the snap; change its planned speed to change when it starts";
            return (
              <span key={a.actionId}>
                {wait > 0 && (
                  <span
                    className="absolute top-[21px] h-1.5"
                    style={{ left: px(a.waitS), width: px(a.startS) - px(a.waitS), background: "repeating-linear-gradient(90deg, var(--text-2) 0 3px, transparent 3px 6px)" }}
                    data-testid="lane-wait"
                    aria-hidden="true"
                  />
                )}
                <button
                  type="button"
                  className="absolute top-0.5 h-11 rounded-md text-[11px] font-semibold px-1 overflow-hidden whitespace-nowrap text-left"
                  style={{
                    left: px(a.startS),
                    width: Math.max(2, px(a.endS) - px(a.startS)),
                    background: chosen ? "var(--accent)" : "var(--surface)",
                    color: chosen ? "var(--on-accent)" : "var(--text)",
                    border: `var(--border-w) ${a.kind === "motion" ? "dashed" : "solid"} ${chosen ? "var(--accent)" : "var(--text-2)"}`,
                    // A fixed bar is marked by a bar at its end (the snap) and an arrow cursor; a movable one can be dragged sideways.
                    borderRightWidth: shift ? undefined : 4,
                    borderRightStyle: shift ? undefined : "solid",
                    cursor: shift ? "ew-resize" : "default",
                    touchAction: shift ? "none" : "pan-x pan-y",
                  }}
                  onPointerDown={(e) => barDown(a, e)}
                  onPointerMove={(e) => barMove(a, e)}
                  onPointerUp={barUp}
                  onPointerCancel={barUp}
                  onKeyDown={(e) => barKey(a, e)}
                  onFocus={() => choose(a.playerId, a.actionId)}
                  aria-label={`${(a.endS - a.startS).toFixed(1)} s${shift ? "" : " · at snap"}. ${p.label}: ${actionText(doc, action)}, moves from ${fmtPlayTime(a.startS)} to ${fmtPlayTime(a.endS)}${wait > 0 ? ` after a wait from ${fmtPlayTime(a.waitS)}` : ""}. ${how}. Delete removes it.`}
                  data-tip={shift ? "Drag sideways, or press ← →, to change when it starts" : "Fixed: the last motion ends at the snap. Change its planned speed to change when it starts"}
                  data-testid="lane-bar"
                  data-start={a.startS.toFixed(2)}
                  data-end={a.endS.toFixed(2)}
                  data-fixed={shift ? undefined : "1"}
                data-chosen={chosen ? "1" : undefined}
                >
                  {/* The visible text starts the accessible name (WCAG 2.5.3, axe label-content-name-mismatch). */}
                  {KIND_GLYPH[a.kind]} {(a.endS - a.startS).toFixed(1)} s{shift ? "" : " · at snap"}
                </button>
              </span>
            );
          })}
        </div>
      </div>
    );
  });
});
