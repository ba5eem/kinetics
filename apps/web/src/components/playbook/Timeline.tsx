"use client";

import { useRouter } from "next/navigation";
import { useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import { mpsToMph } from "@kinetics/field";
import { PLAY_LIMITS, type ActionKind, type ActionTiming, type PlayDoc, type PlayPoint } from "@kinetics/playbook";
import { actionText, addAction, assignmentOf, deleteAction, motionOf, drawStart, fmtPlayTime, routesFor, setAssignment, setMotion, snapPoint, updateAction } from "@/lib/playbook-edit";
import { useTheme } from "../concepts/shared";
import { selectStyle } from "../team/parts";
import { EditorMessage, PlaybackBar, PlaybookConceptNav, PlaybookHeader, btn, playHref, useEditorKeys, usePlayEditor, usePlayback } from "./editor";
import { NumberField } from "./Inspector";
import { PlayDiagram, fieldView, playPointOf } from "./PlayDiagram";

/*
 * P06-M03 concept C — Timeline. A play is also a matter of *when*: one lane per
 * player, with a bar for each motion, route and block from when it starts to when
 * it ends at the planned speed, the snap as a fixed line, and a playhead the coach
 * scrubs to see everyone at that moment. Timing is changed by dragging a bar or by
 * keys on it (← → 0.1 s, Shift 0.5 s), or by typing the wait.
 */

const mphToMps = (v: number) => (v * 1609.344) / 3600;
const KIND_GLYPH: Record<ActionKind, string> = { route: "→", block: "⊥", motion: "∿" };

export function Timeline({ playId }: { playId: string }) {
  const [theme, setTheme] = useTheme();
  const router = useRouter();
  const ed = usePlayEditor(playId);
  useEditorKeys(ed);
  const pb = usePlayback(ed.doc);
  const [playerId, setPlayerId] = useState<string | null>(null);
  const [actionId, setActionId] = useState<string | null>(null);
  const [draw, setDraw] = useState<{ kind: ActionKind; points: PlayPoint[] } | null>(null);
  const [allLanes, setAllLanes] = useState(false);
  const svg = useRef<SVGSVGElement>(null);
  const lanes = useRef<HTMLDivElement>(null);
  const drag = useRef<{ id: string; x0: number; d0: number; pxPerS: number; pointer: number } | null>(null);

  if (ed.loadError) return <p className="p-6" role="alert">{ed.loadError}</p>;
  if (!ed.doc) return <p className="p-6">Loading play…</p>;
  const doc: PlayDoc = ed.doc;
  const timing = pb.timing;
  // The ruler always shows at least 3 s before the snap and 5 s after it.
  const t0 = Math.min(-3, Math.floor(timing.startS));
  const t1 = Math.max(5, Math.ceil(timing.endS + 0.5));
  const pct = (t: number) => ((t - t0) / (t1 - t0)) * 100;
  const ticks = Array.from({ length: t1 - t0 + 1 }, (_, i) => t0 + i);
  const selAction = actionId ? doc.actions.find((a) => a.id === actionId) ?? null : null;
  const selTiming = actionId ? timing.actions.find((a) => a.actionId === actionId) ?? null : null;
  const selPlayer = playerId ? doc.players.find((p) => p.id === playerId) ?? null : null;
  const at = (e: { clientX: number; clientY: number }) => playPointOf(e, svg.current, "field", doc.hash);

  const choose = (pid: string | null, aid: string | null = null) => {
    setPlayerId(pid);
    setActionId(aid);
  };
  const finishDraw = () => {
    if (draw && playerId && draw.points.length > 1) {
      const r = addAction(doc, playerId, draw.kind, draw.points.slice(1));
      ed.change(() => r.doc);
      setActionId(r.id);
    }
    setDraw(null);
  };
  const nudge = (id: string, dt: number) => {
    const a = doc.actions.find((x) => x.id === id);
    if (!a) return;
    const v = Math.round(Math.min(PLAY_LIMITS.delayS[1], Math.max(0, a.delayS + dt)) * 10) / 10;
    ed.change((d) => updateAction(d, id, { delayS: v }), `nudge-${id}`);
  };
  const barKey = (a: ActionTiming, e: KeyboardEvent<HTMLButtonElement>) => {
    const step = e.shiftKey ? 0.5 : 0.1;
    // A motion's wait comes before it, so later = less wait would be confusing: for every bar, → moves it later.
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
      setActionId(null);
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
    drag.current = { id: a.actionId, x0: e.clientX, d0: action.delayS, pxPerS: (w * 0.78) / (t1 - t0), pointer: e.pointerId };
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
  const players = allLanes ? sorted : sorted.filter((p) => moving.has(p.id) || p.id === playerId);
  const still = sorted.length - sorted.filter((p) => moving.has(p.id)).length;

  return (
    <div className="concept min-h-full flex flex-col flex-1" data-theme={theme} data-testid="playbook-timeline">
      <PlaybookHeader ed={ed} concept="timeline" theme={theme} setTheme={setTheme} />
      <EditorMessage ed={ed} onCopy={(id) => router.push(playHref(id, "timeline", theme))} />
      <div className="flex flex-col xl:flex-row gap-3 px-4">
        <div className="flex-1 min-w-0 flex flex-col gap-2">
          <PlayDiagram
            doc={doc}
            orientation="field"
            ink="quiet"
            view={fieldView(12, 30)}
            label={`Play ${doc.name} at ${pb.t === null ? "the alignment" : `${fmtPlayTime(pb.t)} from the snap`}. The lanes below list every player's movements with their times.`}
            positions={pb.positions}
            selection={{ playerId, actionId }}
            draft={draw?.points ?? null}
            draftKind={draw?.kind}
            dimOthers={playerId}
            svgRef={svg}
            interactive
            onPlayerDown={(id, e) => {
              if (draw) return;
              e.stopPropagation();
              choose(id);
            }}
            onActionDown={(id, e) => {
              if (draw) return;
              e.stopPropagation();
              const a = doc.actions.find((x) => x.id === id)!;
              choose(a.playerId, id);
            }}
            onBackgroundDown={(e) => {
              if (!draw) return choose(null);
              const p = at(e);
              if (!p) return;
              const q = snapPoint(p);
              const last = draw.points[draw.points.length - 1]!;
              if (draw.points.length > 1 && Math.hypot(q.x - last.x, q.y - last.y) < 1.2) return finishDraw();
              setDraw({ ...draw, points: [...draw.points, q] });
            }}
            maxVh={52}
          />
          {draw && (
            <p className="text-sm" aria-live="polite" data-testid="draw-help">
              Tap the field for each point of the {draw.kind}; tap the last point again or Done to finish.{" "}
              <button type="button" className="min-h-11 px-3 rounded-full font-semibold" style={btn(true)} onClick={finishDraw} data-tip="Done: keep this path" data-testid="draft-done">
                Done
              </button>{" "}
              <button type="button" className="min-h-11 px-3 rounded-full" style={btn()} onClick={() => setDraw(null)} data-tip="Cancel this path">
                Cancel
              </button>
            </p>
          )}
        </div>
        <aside className="xl:w-80 card p-3 flex flex-col gap-3 self-start" aria-label="Details" data-testid="timeline-detail">
          {selPlayer ? (
            <>
              <h2 className="text-sm font-semibold">
                {selPlayer.side === "offense" ? "Offense" : "Defense"} {selPlayer.label}
              </h2>
              <label className="flex flex-col gap-1 text-xs">
                <span className="muted">Assignment from the list</span>
                <select
                  className="min-h-11 rounded-full px-3 text-sm font-semibold"
                  style={selectStyle}
                  value={assignmentOf(doc, selPlayer.id) ?? ""}
                  onChange={(e) => {
                    ed.change((d) => setAssignment(d, selPlayer.id, e.target.value || null));
                    setActionId(null);
                  }}
                  data-tip="Assignment: replace this player's route or block with one from the list"
                  data-testid="timeline-assign"
                >
                  <option value="">None</option>
                  {routesFor(selPlayer.side, "post").map((r) => (
                    <option key={r.id} value={r.id}>{r.name}</option>
                  ))}
                  {assignmentOf(doc, selPlayer.id) === "custom" && <option value="custom" disabled>Drawn by hand</option>}
                </select>
              </label>
              {selPlayer.side === "offense" && (
                <label className="flex flex-col gap-1 text-xs">
                  <span className="muted">Motion</span>
                  <select
                    className="min-h-11 rounded-full px-3 text-sm"
                    style={selectStyle}
                    value={motionOf(doc, selPlayer.id) ?? ""}
                    onChange={(e) => ed.change((d) => setMotion(d, selPlayer.id, e.target.value || null))}
                    data-tip="Motion before the snap"
                  >
                    <option value="">None</option>
                    {routesFor(selPlayer.side, "motion").map((r) => (
                      <option key={r.id} value={r.id}>{r.name}</option>
                    ))}
                    {motionOf(doc, selPlayer.id) === "custom" && <option value="custom" disabled>Drawn by hand</option>}
                  </select>
                </label>
              )}
              <span className="flex flex-wrap gap-2">
                {(["route", "block", "motion"] as ActionKind[]).map((k) => (
                  <button
                    key={k}
                    type="button"
                    className="min-h-11 px-3 rounded-full text-sm"
                    style={btn(draw?.kind === k)}
                    onClick={() => setDraw({ kind: k, points: [drawStart(doc, selPlayer.id, k)] })}
                    data-tip={`Draw a ${k} for ${selPlayer.label} by tapping points on the field`}
                    data-testid={`draw-${k}`}
                  >
                    Draw {k}
                  </button>
                ))}
              </span>
              {selAction && selTiming && (
                <div className="flex flex-col gap-2 pt-2" style={{ borderTop: "var(--border-w) solid var(--border)" }} data-testid="timeline-action">
                  <p className="text-sm font-semibold">{actionText(doc, selAction)}</p>
                  <p className="text-xs muted num">
                    {(selTiming.lengthM / 0.9144).toFixed(1)} yd · moves from {fmtPlayTime(selTiming.startS)} to {fmtPlayTime(selTiming.endS)}
                  </p>
                  <span className="flex flex-wrap items-end gap-2">
                    <NumberField label="Planned speed" value={mpsToMph(selAction.speedMps)} step={0.5} min={1.2} max={26} unit="mph" onChange={(v) => ed.change((d) => updateAction(d, selAction.id, { speedMps: mphToMps(v) }))} tip="Planned speed, set by you (not a measurement)" testid="action-speed" />
                    <NumberField label={selAction.kind === "motion" ? "Wait before it" : "Wait after the snap"} value={selAction.delayS} step={0.1} min={0} max={10} unit="s" onChange={(v) => ed.change((d) => updateAction(d, selAction.id, { delayS: v }))} tip="Seconds to wait before this movement starts" testid="action-delay" />
                  </span>
                  <button
                    type="button"
                    className="min-h-11 px-3 rounded-full text-sm self-start"
                    style={btn()}
                    onClick={() => {
                      ed.change((d) => deleteAction(d, selAction.id));
                      setActionId(null);
                    }}
                    data-tip="Delete this movement (Undo brings it back)"
                  >
                    Delete movement
                  </button>
                </div>
              )}
            </>
          ) : (
            <p className="text-sm muted">Choose a player in a lane or on the field. Then pick an assignment, draw a path, or set when it starts.</p>
          )}
        </aside>
      </div>

      <section className="card mx-4 mt-3 p-3 flex flex-col gap-2" aria-label="Timeline of the play" data-testid="timeline">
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
          {/* ruler */}
          <div className="flex items-end h-6">
            <div className="w-[22%] shrink-0" />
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
            const on = playerId === p.id;
            return (
              <div key={p.id} className="flex items-center min-h-11" style={{ borderTop: "var(--border-w) solid var(--border)", background: on ? "var(--subtle)" : undefined }} data-testid="lane" data-label={p.label}>
                <button
                  type="button"
                  className="w-[22%] shrink-0 min-h-11 text-left px-2 text-sm font-semibold truncate"
                  onClick={() => choose(p.id)}
                  aria-pressed={on}
                  data-tip={`${p.label}: choose this player`}
                >
                  {p.side === "offense" ? "○" : "△"} {p.label}
                </button>
                <div className="relative flex-1 h-11">
                  <span className="absolute top-0 bottom-0 w-px" style={{ left: `${pct(0)}%`, background: "var(--text-2)" }} aria-hidden="true" />
                  {pb.t !== null && <span className="absolute top-0 bottom-0 w-0.5" style={{ left: `${pct(pb.t)}%`, background: "var(--sel)" }} aria-hidden="true" />}
                  {mine.length === 0 && <span className="absolute left-1 top-3 text-xs muted">no movement</span>}
                  {mine.map((a) => {
                    const sel = actionId === a.actionId;
                    const wait = a.startS - a.waitS;
                    return (
                      <span key={a.actionId}>
                        {wait > 0 && (
                          <span
                            className="absolute top-[19px] h-1.5"
                            style={{ left: `${pct(a.waitS)}%`, width: `${pct(a.startS) - pct(a.waitS)}%`, background: "repeating-linear-gradient(90deg, var(--text-2) 0 3px, transparent 3px 6px)" }}
                            aria-hidden="true"
                          />
                        )}
                        <button
                          type="button"
                          className="absolute top-1 h-9 rounded-md text-[11px] font-semibold px-1 overflow-hidden whitespace-nowrap text-left"
                          style={{
                            left: `${pct(a.startS)}%`,
                            width: `max(44px, ${pct(a.endS) - pct(a.startS)}%)`,
                            background: sel ? "var(--accent)" : "var(--surface)",
                            color: sel ? "var(--on-accent)" : "var(--text)",
                            border: `var(--border-w) ${a.kind === "motion" ? "dashed" : "solid"} ${sel ? "var(--accent)" : "var(--text-2)"}`,
                            touchAction: "none",
                          }}
                          onPointerDown={(e) => barDown(a, e)}
                          onPointerMove={(e) => barMove(a, e)}
                          onPointerUp={() => (drag.current = null)}
                          onKeyDown={(e) => barKey(a, e)}
                          onFocus={() => choose(a.playerId, a.actionId)}
                          aria-label={`${p.label}: ${actionText(doc, doc.actions.find((x) => x.id === a.actionId)!)}, moves from ${fmtPlayTime(a.startS)} to ${fmtPlayTime(a.endS)}. Arrow keys move it 0.1 s, Shift 0.5 s.`}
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
            data-tip={allLanes ? "Hide the lanes of players who do not move" : "Show a lane for every player, to give one a movement"}
            data-testid="lanes-all"
          >
            {allLanes ? "Hide players without movement" : `Show the ${still} player${still === 1 ? "" : "s"} without movement`}
          </button>
        )}
        <p className="text-xs muted">
          Bars run from when a movement starts to when it ends at its planned speed; a dotted line is a wait. Motions end at the snap. Times and speeds are the
          plan you set, not measurements.
        </p>
      </section>
      <PlaybookConceptNav playId={playId} concept="timeline" theme={theme} />
    </div>
  );
}

