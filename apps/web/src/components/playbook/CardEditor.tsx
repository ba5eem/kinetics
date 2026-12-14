"use client";

import { useState } from "react";
import { YARD_M, mpsToMph } from "@kinetics/field";
import { FORMATIONS, PLAY_LIMITS, ROUTES, mirrorPlay, newPlay, type PlayDoc, type PlayPlayer } from "@kinetics/playbook";
import { actionsOf, assignmentOf, motionOf, movePlayer, playerSummary, routesFor, setAssignment, setMotion, updateAction, updatePlayer } from "@/lib/playbook-edit";
import { Segmented } from "../concepts/shared";
import { selectStyle } from "../team/parts";
import { PlaybackBar, btn, type PlayEditor, type Playback } from "./editor";
import { NumberField } from "./Inspector";
import { PlayDiagram, type Selection } from "./PlayDiagram";
import { cardViewFor, printLayout, printTip } from "@/lib/play-card";
import { pendingWorkText, type FieldWork } from "./FieldEditor";

/*
 * P06-M03 — the playbook's Card view (concept B, chosen by the owner as the second view of the same play). The play is built from a table of assignments:
 * each player's alignment as numbers, a route from the route list, a motion, a
 * planned speed. The drawing is a printable card, offense at the bottom attacking
 * up, black on white, as on a paper play card. No drawing is needed at all: the
 * whole play can be made by keyboard and read by a screen reader.
 */

const mphToMps = (v: number) => (v * 1609.344) / 3600;
const HASHES = [
  { id: "left", label: "Left hash", tip: "Ball on the left hash" },
  { id: "middle", label: "Middle", tip: "Ball in the middle of the field" },
  { id: "right", label: "Right hash", tip: "Ball on the right hash" },
] as const;

export function CardEditor({ ed, pb, sel, setSel, work }: { ed: PlayEditor; pb: Playback; sel: Selection; setSel: (s: Selection) => void; work: FieldWork }) {
  const [offense, setOffense] = useState("");
  const [defense, setDefense] = useState("");

  const doc = ed.doc as PlayDoc;
  // #56: the card holds the whole plan; #57: what the printout holds and where.
  const view = cardViewFor(doc);
  const layout = printLayout(doc);
  const label = `Play card of ${doc.name}: offense at the bottom attacking up. The table lists every player's alignment and assignment.`;
  const sides: PlayPlayer["side"][] = ["offense", "defense"];
  const applyFormation = () => {
    const fresh = newPlay(doc.name, offense || null, defense || null);
    // Keep the side that is not replaced.
    const keep = doc.players.filter((p) => (offense ? p.side !== "offense" : true) && (defense ? p.side !== "defense" : true));
    const keepIds = new Set(keep.map((p) => p.id));
    ed.change((d) => {
      const players = [...keep];
      const actions = d.actions.filter((a) => keepIds.has(a.playerId));
      for (const p of fresh.players) {
        let id = p.id;
        for (let i = 1; players.some((x) => x.id === id) || actions.some((x) => x.id === id); i++) id = `${p.side === "offense" ? "o" : "d"}${i}`;
        players.push({ ...p, id });
      }
      return { ...d, players, actions, formation: [offense, defense].filter(Boolean).map((f) => FORMATIONS.find((x) => x.id === f)!.name).join(" vs ") || d.formation };
    });
    setOffense("");
    setDefense("");
    setSel({});
  };

  return (
    // #62: leaving a field ends that edit gesture; the next change is a new undo step.
    <div className="flex flex-col" data-testid="playbook-card" onBlur={ed.endGroup}>
      <div className="print-hide">
        {pendingWorkText(doc, work) && (
          <p className="mx-4 mb-2 px-3 py-2 rounded-lg text-sm flex flex-wrap items-center gap-2" style={{ background: "var(--subtle)" }} role="status" data-testid="pending-work">
            <span>{pendingWorkText(doc, work)}</span>
            <button
              type="button"
              className="min-h-11 px-3 rounded-full font-semibold"
              style={btn()}
              onClick={() => {
                work.setDraft(null);
                work.setNoteAt(null);
              }}
              data-tip="Discard: drop the path or note started in the Field view"
              data-testid="pending-discard"
            >
              Discard it
            </button>
          </p>
        )}
        <div className="flex flex-wrap items-end gap-2 px-4 pb-3">
          <label className="flex flex-col gap-1 text-sm">
            <span className="label text-xs muted">Offense formation</span>
            <select className="min-h-11 rounded-full px-3 text-sm font-semibold" style={selectStyle} value={offense} onChange={(e) => setOffense(e.target.value)} data-tip="Offense formation: a starting alignment for the 11 offensive players" data-testid="formation-offense">
              <option value="">Keep</option>
              {FORMATIONS.filter((f) => f.side === "offense").map((f) => (
                <option key={f.id} value={f.id}>{f.name}</option>
              ))}
            </select>
          </label>
          <label className="flex flex-col gap-1 text-sm">
            <span className="label text-xs muted">Defense front</span>
            <select className="min-h-11 rounded-full px-3 text-sm font-semibold" style={selectStyle} value={defense} onChange={(e) => setDefense(e.target.value)} data-tip="Defense front: a starting alignment for 11 defenders, to draw the play against" data-testid="formation-defense">
              <option value="">Keep</option>
              {FORMATIONS.filter((f) => f.side === "defense").map((f) => (
                <option key={f.id} value={f.id}>{f.name}</option>
              ))}
            </select>
          </label>
          <button type="button" className="min-h-11 px-4 rounded-full text-sm font-semibold" style={btn(!!(offense || defense))} aria-disabled={!(offense || defense) || undefined} onClick={() => (offense || defense) && applyFormation()} data-tip="Apply: replace that side's players with the formation (their routes go too; Undo brings them back)" data-testid="formation-apply">
            Apply
          </button>
          <button type="button" className="min-h-11 px-3 rounded-full text-sm font-semibold" style={btn()} onClick={() => ed.change(mirrorPlay)} data-tip="Flip: the same play run to the other side (left ↔ right)" data-testid="mirror">
            Flip
          </button>
          <Segmented label="Ball on" options={HASHES.map((h) => ({ ...h }))} value={doc.hash} onChange={(h) => ed.change((d) => ({ ...d, hash: h }))} />
          <button type="button" className="min-h-11 px-3 rounded-full text-sm font-semibold" style={btn()} onClick={() => window.print()} data-tip={printTip(doc)} data-testid="print">
            Print card
          </button>
        </div>
      </div>
      <div className="flex flex-col lg:flex-row gap-4 px-4 items-start">
        <section className="play-card card p-3 flex flex-col gap-2 w-full lg:w-[500px] shrink-0" aria-label="Play card">
          <div className="flex items-baseline justify-between gap-2">
            <h2 className="text-lg font-bold" data-testid="card-name">{doc.name}</h2>
            <span className="text-xs muted">{doc.formation ?? "No formation"} · ball {doc.hash === "middle" ? "in the middle" : `on the ${doc.hash} hash`}</span>
          </div>
          <div className="print-hide">
            <PlayDiagram
              doc={doc}
              orientation="card"
              ink="card"
              view={view}
              label={label}
              positions={pb.positions}
              selection={sel}
              onPlayerDown={(id, e) => {
                e.stopPropagation();
                setSel({ playerId: id });
                document.getElementById(`assign-${id}`)?.focus();
              }}
              onPlayerKey={undefined}
            />
          </div>
          {/* #57: paper shows the play as planned: alignments and paths, whatever the playback time or selection on screen. */}
          <div className="hidden print:block" aria-hidden="true">
            <PlayDiagram doc={doc} orientation="card" ink="card" view={view} label={label} positions={null} print testid="print-diagram" />
          </div>
          {doc.notesOnField.length > 0 && (
            <ol className="text-sm flex flex-col gap-0.5" aria-label="Field notes" data-testid="card-note-legend">
              {doc.notesOnField.map((n, i) => (
                <li key={n.id} className="flex gap-2" data-testid="card-note-item">
                  <span className="font-bold tabular-nums" aria-hidden="true">{i + 1}.</span>
                  <span className="break-words min-w-0">{n.text}</span>
                </li>
              ))}
            </ol>
          )}
          <p className="text-xs muted">○ offense · △ defense · → route · ⊥ block · ∿ motion. Lines every 5 yd from the line of scrimmage.</p>
          <label className="flex flex-col gap-1 text-xs print-hide">
            <span className="muted">Coaching notes</span>
            <textarea
              className="rounded-lg px-2 py-2 text-sm min-h-20"
              style={{ background: "var(--subtle)", border: "var(--border-w) solid var(--border)", color: "var(--text)" }}
              maxLength={PLAY_LIMITS.notesChars}
              value={doc.notes}
              onChange={(e) => ed.change((d) => ({ ...d, notes: e.target.value }), "notes")}
              data-tip="Notes for the staff and players: the call, reads, coaching points (printed on the card)"
              data-testid="play-notes"
            />
          </label>
          {layout.notesLines > 0 && layout.notesOnNextPage && (
            <p className="text-sm font-semibold hidden print:block" data-testid="print-continued">
              Coaching notes continue on the next page.
            </p>
          )}
          <div className="print-hide">
            <PlaybackBar pb={pb} compact />
          </div>
        </section>
        {layout.notesLines > 0 && (
          // #57: the full coaching notes; when they may not fit under the card they start a new page, and the card says so.
          <section className={`hidden print:block w-full text-sm ${layout.notesOnNextPage ? "print-next-page" : ""}`} aria-hidden="true" data-testid="print-notes" data-next-page={layout.notesOnNextPage}>
            <h2 className="font-bold">{layout.notesOnNextPage ? `${doc.name}: coaching notes (continued)` : "Coaching notes"}</h2>
            <p className="whitespace-pre-wrap break-words">{doc.notes.trimEnd()}</p>
          </section>
        )}
        <div className="flex-1 min-w-0 w-full flex flex-col gap-4 print-hide">
          {sides.map((side) => {
            const players = doc.players.filter((p) => p.side === side);
            if (!players.length) return null;
            return (
              <div key={side} className="card overflow-x-auto">
                <table className="w-full text-sm" data-testid={`assign-table-${side}`}>
                  <caption className="text-left px-3 pt-3 pb-1 font-semibold">{side === "offense" ? "Offense" : "Defense"} · {players.length} players</caption>
                  <thead>
                    <tr className="text-xs muted text-left">
                      <th className="px-3 py-2 font-semibold">Player</th>
                      <th className="px-2 py-2 font-semibold">Off the line</th>
                      <th className="px-2 py-2 font-semibold">From the ball</th>
                      {side === "offense" && <th className="px-2 py-2 font-semibold">Motion</th>}
                      <th className="px-2 py-2 font-semibold">Assignment</th>
                      <th className="px-2 py-2 font-semibold">Planned speed</th>
                      <th className="px-2 py-2 font-semibold">Wait</th>
                    </tr>
                  </thead>
                  <tbody>
                    {players.map((p) => (
                      <Row key={p.id} doc={doc} p={p} on={sel.playerId === p.id} onFocus={() => setSel({ playerId: p.id })} change={ed.change} />
                    ))}
                  </tbody>
                </table>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}

function Row(p: { doc: PlayDoc; p: PlayPlayer; on: boolean; onFocus: () => void; change: (fn: (d: PlayDoc) => PlayDoc, merge?: string) => void }) {
  const { doc, p: pl } = p;
  const assign = assignmentOf(doc, pl.id);
  const motion = motionOf(doc, pl.id);
  const post = actionsOf(doc, pl.id).filter((a) => a.kind !== "motion");
  const main = post[0] ?? null;
  const depth = (pl.side === "offense" ? -pl.x : pl.x) / YARD_M;
  const split = pl.y / YARD_M;
  const setDepth = (v: number) => p.change((d) => movePlayer(d, pl.id, { x: (pl.side === "offense" ? -v : v) * YARD_M, y: pl.y }));
  const setSplit = (v: number, dir: "left" | "right") => p.change((d) => movePlayer(d, pl.id, { x: pl.x, y: (dir === "left" ? -1 : 1) * Math.abs(v) * YARD_M }));
  return (
    <tr
      style={p.on ? { background: "var(--subtle)", boxShadow: "inset 3px 0 0 var(--sel)" } : undefined}
      onFocusCapture={p.onFocus}
      data-testid="assign-row"
      data-label={pl.label}
      aria-label={playerSummary(doc, pl)}
    >
      <td className="px-3 py-1">
        <input
          className="min-h-11 w-14 rounded-lg px-2 text-sm font-semibold"
          style={selectStyle}
          maxLength={PLAY_LIMITS.labelChars}
          value={pl.label}
          aria-label={`Label of ${pl.label}`}
          onChange={(e) => e.target.value.trim() && p.change((d) => updatePlayer(d, pl.id, { label: e.target.value.toUpperCase() }), `label-${pl.id}`)}
          data-tip="What the player's marker shows: a position or a letter, up to 3 characters"
        />
      </td>
      <td className="px-2 py-1">
        <NumberField label="" value={depth} step={0.5} min={-5} max={25} unit="yd" onChange={setDepth} ariaLabel={`Yards off the line for ${pl.label}`} tip="Yards off the line of scrimmage, on the player's own side" testid="depth" />
      </td>
      <td className="px-2 py-1">
        <span className="flex items-end gap-1">
          <NumberField label="" value={Math.abs(split)} step={0.5} min={0} max={26} unit="yd" onChange={(v) => setSplit(v, split < 0 ? "left" : "right")} ariaLabel={`Yards from the ball for ${pl.label}`} tip="Yards from the ball, across the field" testid="split" />
          <select
            className="min-h-11 rounded-full px-2 text-sm"
            style={selectStyle}
            value={split < 0 ? "left" : "right"}
            onChange={(e) => setSplit(split, e.target.value as "left" | "right")}
            aria-label={`Side of the ball for ${pl.label}`}
            data-tip="Left or right of the ball (the offense's left and right)"
          >
            <option value="left">left</option>
            <option value="right">right</option>
          </select>
        </span>
      </td>
      {pl.side === "offense" && (
        <td className="px-2 py-1">
          <select
            className="min-h-11 rounded-full px-2 text-sm"
            style={selectStyle}
            value={motion ?? ""}
            onChange={(e) => p.change((d) => setMotion(d, pl.id, e.target.value || null))}
            aria-label={`Motion of ${pl.label}`}
            data-tip="Motion before the snap"
            data-testid="motion-select"
          >
            <option value="">None</option>
            {routesFor(pl.side, "motion").map((r) => (
              <option key={r.id} value={r.id}>{r.name}</option>
            ))}
            {motion === "custom" && <option value="custom" disabled>Drawn by hand</option>}
          </select>
        </td>
      )}
      <td className="px-2 py-1">
        <select
          id={`assign-${pl.id}`}
          className="min-h-11 rounded-full px-2 text-sm font-semibold"
          style={selectStyle}
          value={assign ?? ""}
          onChange={(e) => p.change((d) => setAssignment(d, pl.id, e.target.value || null))}
          aria-label={`Assignment of ${pl.label}`}
          data-tip={`Assignment: ${ROUTES.filter((r) => r.side === pl.side && r.kind !== "motion").map((r) => `${r.name} — ${r.description}`).join(" · ")}`}
          data-testid="assign-select"
        >
          <option value="">None</option>
          {routesFor(pl.side, "post").map((r) => (
            <option key={r.id} value={r.id}>{r.name}</option>
          ))}
          {assign === "custom" && <option value="custom" disabled>Drawn by hand</option>}
        </select>
      </td>
      <td className="px-2 py-1">
        {main ? (
          <NumberField label="" value={mpsToMph(main.speedMps)} step={0.5} min={1.2} max={26} unit="mph" ariaLabel={`Planned speed of ${pl.label}`} onChange={(v) => p.change((d) => updateAction(d, main.id, { speedMps: mphToMps(v) }))} tip="Planned speed for the animation, set by you (not a measurement)" testid="speed" />
        ) : (
          <span className="muted">—</span>
        )}
      </td>
      <td className="px-2 py-1">
        {main ? (
          <NumberField label="" value={main.delayS} step={0.1} min={0} max={10} unit="s" ariaLabel={`Wait after the snap for ${pl.label}`} onChange={(v) => p.change((d) => updateAction(d, main.id, { delayS: v }))} tip="Seconds after the snap before the assignment starts" testid="delay" />
        ) : (
          <span className="muted">—</span>
        )}
      </td>
    </tr>
  );
}

