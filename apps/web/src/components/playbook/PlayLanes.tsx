"use client";

import { useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import { PLAY_LIMITS, type ActionKind, type ActionTiming, type PlayDoc } from "@kinetics/playbook";
import { actionText, deleteAction, fmtPlayTime, updateAction } from "@/lib/playbook-edit";
import { PlaybackBar, btn, type PlayEditor, type Playback } from "./editor";
import type { Selection } from "./PlayDiagram";

/*
 * P06-M03: the playback panel under the field (from concept C, chosen by the owner).
 * One lane per moving player on a shared clock from the first motion to the end of
 * the play. A bar runs from when a movement starts to when it ends at its planned
 * speed; a dotted lead-in is its wait. Drag a bar sideways, or press ← → on it
 * (0.1 s, Shift 0.5 s), to change when it starts; Delete removes it. Moments jump
 * the drawing to the snap, +1 s and so on.
 */

const KIND_GLYPH: Record<ActionKind, string> = { route: "→", block: "⊥", motion: "∿" };

export function PlayLanes({ ed, pb, sel, setSel }: { ed: PlayEditor; pb: Playback; sel: Selection; setSel: (s: Selection) => void }) {
  const [allLanes, setAllLanes] = useState(false);
  const lanes = useRef<HTMLDivElement>(null);
  const drag = useRef<{ id: string; x0: number; d0: number; pxPerS: number; pointer: number } | null>(null);
  const doc = ed.doc as PlayDoc;
  const timing = pb.timing;
  // The ruler always shows at least 3 s before the snap and 5 s after it.
  const t0 = Math.min(-3, Math.floor(timing.startS));
  const t1 = Math.max(5, Math.ceil(timing.endS + 0.5));
  const pct = (t: number) => ((t - t0) / (t1 - t0)) * 100;
  const ticks = Array.from({ length: t1 - t0 + 1 }, (_, i) => t0 + i);
  const choose = (playerId: string, actionId?: string) => setSel(actionId ? { playerId, actionId } : { playerId });

  const nudge = (id: string, dt: number) => {
    const a = doc.actions.find((x) => x.id === id);
    if (!a) return;
    const v = Math.round(Math.min(PLAY_LIMITS.delayS[1], Math.max(0, a.delayS + dt)) * 10) / 10;
    ed.change((d) => updateAction(d, id, { delayS: v }), `nudge-${id}`);
  };
  const barKey = (a: ActionTiming, e: KeyboardEvent<HTMLButtonElement>) => {
    const step = e.shiftKey ? 0.5 : 0.1;
    // A motion's wait comes before it (it ends at the snap): for every bar, → moves it later.
    const later = a.kind === "motion" ? -step : step;
    if (e.key === "ArrowRight") {
      e.preventDefault();
      nudge(a.actionId, later);
    } else if (e.key === "ArrowLeft") {
      e.preventDefault();
      nudge(a.actionId, -later);
    } else if (e.key === "Delete" || e.key === "Backspace") {
      e.preventDefault();
      ed.change((d) => deleteAction(d, a.actionId));
      setSel({ playerId: a.playerId });
    }
  };
  const barDown = (a: ActionTiming, e: PointerEvent<HTMLButtonElement>) => {
    choose(a.playerId, a.actionId);
    const w = lanes.current?.getBoundingClientRect().width ?? 1;
    const action = doc.actions.find((x) => x.id === a.actionId)!;
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // No active pointer (synthetic events): dragging still works without capture.
    }
    drag.current = { id: a.actionId, x0: e.clientX, d0: action.delayS, pxPerS: (w * 0.82) / (t1 - t0), pointer: e.pointerId };
  };
  const barMove = (a: ActionTiming, e: PointerEvent<HTMLButtonElement>) => {
    const d = drag.current;
    if (!d || d.pointer !== e.pointerId || d.id !== a.actionId) return;
    const ds = (e.clientX - d.x0) / d.pxPerS;
    const raw = a.kind === "motion" ? d.d0 - ds : d.d0 + ds;
    const v = Math.round(Math.min(PLAY_LIMITS.delayS[1], Math.max(0, raw)) * 10) / 10;
    ed.change((x) => updateAction(x, d.id, { delayS: v }), `bar-${d.id}-${d.x0}`);
  };

  const moments = [
    ...(timing.startS < 0 ? [{ t: timing.startS, label: "First motion" }] : []),
    { t: 0, label: "Snap" },
    { t: 1, label: "+1 s" },
    { t: 2, label: "+2 s" },
    { t: 3, label: "+3 s" },
    { t: timing.endS, label: "End" },
  ];
  const sorted = [...doc.players].sort((a, b) => (a.side === b.side ? 0 : a.side === "offense" ? -1 : 1));
  const moving = new Set(doc.actions.map((a) => a.playerId));
  // Lanes of players who move, and of the chosen player; the others on request.
  const players = allLanes ? sorted : sorted.filter((p) => moving.has(p.id) || p.id === sel.playerId);
  const still = sorted.length - sorted.filter((p) => moving.has(p.id)).length;

  return (
    <section className="card p-3 flex flex-col gap-2" aria-label="Playback and timing" data-testid="lanes-panel">
      <PlaybackBar pb={pb} />
      <div className="flex flex-wrap gap-1" role="group" aria-label="Key moments">
        {moments.map((m) => (
          <button
            key={m.label}
            type="button"
            className="min-h-11 px-3 rounded-full text-sm num"
            style={btn(pb.t !== null && Math.abs(pb.t - m.t) < 0.05)}
            onClick={() => {
              pb.pause();
              pb.setT(m.t);
            }}
            data-tip={`Show everyone at ${m.label === "Snap" ? "the snap" : m.label.toLowerCase()} (${fmtPlayTime(m.t)})`}
            data-testid={`moment-${m.label}`}
          >
            {m.label}
          </button>
        ))}
      </div>
      <div ref={lanes} className="flex flex-col" data-testid="lanes">
        <div className="flex items-end h-6" aria-hidden="true">
          <div className="w-[18%] shrink-0" />
          <div className="relative flex-1 h-full">
            {ticks.map((t) => (
              <span key={t} className="absolute bottom-0 text-[11px] num muted -translate-x-1/2" style={{ left: `${pct(t)}%` }}>
                {t === 0 ? "snap" : t > 0 ? `+${t}` : `−${-t}`}
              </span>
            ))}
          </div>
        </div>
        {players.map((p) => {
          const mine = timing.actions.filter((a) => a.playerId === p.id);
          const on = sel.playerId === p.id;
          return (
            <div key={p.id} className="flex items-center min-h-11" style={{ borderTop: "var(--border-w) solid var(--border)", background: on ? "var(--subtle)" : undefined }} data-testid="lane" data-label={p.label}>
              <button
                type="button"
                className="w-[18%] shrink-0 min-h-11 text-left px-2 text-sm font-semibold truncate"
                onClick={() => choose(p.id)}
                aria-pressed={on}
                data-tip={`${p.label}: choose this player`}
              >
                {p.side === "offense" ? "○" : "△"} {p.label}
              </button>
              <div className="relative flex-1 h-12">
                <span className="absolute top-0 bottom-0 w-px" style={{ left: `${pct(0)}%`, background: "var(--text-2)" }} aria-hidden="true" />
                {pb.t !== null && <span className="absolute top-0 bottom-0 w-0.5" style={{ left: `${pct(pb.t)}%`, background: "var(--sel)" }} aria-hidden="true" />}
                {mine.length === 0 && <span className="absolute left-1 top-3.5 text-xs muted">no movement</span>}
                {mine.map((a) => {
                  const chosen = sel.actionId === a.actionId;
                  const wait = a.startS - a.waitS;
                  return (
                    <span key={a.actionId}>
                      {wait > 0 && (
                        <span
                          className="absolute top-[21px] h-1.5"
                          style={{ left: `${pct(a.waitS)}%`, width: `${pct(a.startS) - pct(a.waitS)}%`, background: "repeating-linear-gradient(90deg, var(--text-2) 0 3px, transparent 3px 6px)" }}
                          aria-hidden="true"
                        />
                      )}
                      <button
                        type="button"
                        className="absolute top-0.5 h-11 rounded-md text-[11px] font-semibold px-1 overflow-hidden whitespace-nowrap text-left"
                        style={{
                          left: `${pct(a.startS)}%`,
                          width: `max(44px, ${pct(a.endS) - pct(a.startS)}%)`,
                          background: chosen ? "var(--accent)" : "var(--surface)",
                          color: chosen ? "var(--on-accent)" : "var(--text)",
                          border: `var(--border-w) ${a.kind === "motion" ? "dashed" : "solid"} ${chosen ? "var(--accent)" : "var(--text-2)"}`,
                          touchAction: "none",
                        }}
                        onPointerDown={(e) => barDown(a, e)}
                        onPointerMove={(e) => barMove(a, e)}
                        onPointerUp={() => (drag.current = null)}
                        onKeyDown={(e) => barKey(a, e)}
                        onFocus={() => choose(a.playerId, a.actionId)}
                        aria-label={`${p.label}: ${actionText(doc, doc.actions.find((x) => x.id === a.actionId)!)}, moves from ${fmtPlayTime(a.startS)} to ${fmtPlayTime(a.endS)}. Arrow keys move it 0.1 s, Shift 0.5 s; Delete removes it.`}
                        data-tip="Drag sideways, or press ← →, to change when it starts"
                        data-testid="lane-bar"
                        data-start={a.startS.toFixed(2)}
                      >
                        {KIND_GLYPH[a.kind]} {(a.endS - a.startS).toFixed(1)} s
                      </button>
                    </span>
                  );
                })}
              </div>
            </div>
          );
        })}
      </div>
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
        Bars run from when a movement starts to when it ends at its planned speed; a dotted line is a wait. Motions end at the snap. Times and speeds are the plan
        you set, not measurements or predictions.
      </p>
    </section>
  );
}
