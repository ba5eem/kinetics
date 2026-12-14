"use client";

import { YARD_M, mpsToMph } from "@kinetics/field";
import { PLAY_LIMITS, removePlayer, type PlayDoc, type PlayPoint } from "@kinetics/playbook";
import { useEffect, useId, useRef, useState } from "react";
import { actionText, actionsOf, assignmentOf, clampPoint, deleteAction, deleteNote, depthText, motionOf, routesFor, setAssignment, setMotion, splitText, updateAction, updateNote, updatePlayer } from "@/lib/playbook-edit";
import { selectStyle } from "../team/parts";
import { registerPendingInput, type PlayEditor } from "./editor";
import type { Selection } from "./PlayDiagram";

/* P06-M03: details of what is selected on the field. Every value can be typed or chosen: no drawing is needed to change it. */

const mphToMps = (v: number) => (v * 1609.344) / 3600;
const inputStyle = { background: "var(--subtle)", border: "var(--border-w) solid var(--border)", color: "var(--text)" };

export function NumberField(p: { label: string; value: number; step: number; min: number; max: number; unit: string; onChange: (v: number) => void; tip: string; testid?: string; ariaLabel?: string }) {
  // What is typed, until it is committed (blur, Enter, or Save: #49); null shows the document's value.
  const [text, setText] = useState<string | null>(null);
  const [invalid, setInvalid] = useState(false);
  const errId = useId();
  const shown = String(Math.round(p.value * 10) / 10);
  const name = p.ariaLabel ?? p.label;
  /** Puts a typed number into the document (within the limits); a value that is not a number stays, with a message. */
  const commit = (): string | null => {
    if (text === null) return null;
    const v = Number(text);
    if (text.trim() === "" || !Number.isFinite(v)) {
      setInvalid(true);
      return `${name}: enter a number from ${p.min} to ${p.max} ${p.unit} (Escape puts back ${shown} ${p.unit}).`;
    }
    p.onChange(Math.min(p.max, Math.max(p.min, v)));
    setText(null);
    setInvalid(false);
    return null;
  };
  const commitRef = useRef(commit);
  useEffect(() => {
    commitRef.current = commit;
  });
  const pending = text !== null;
  // While a typed value is not in the document, Save commits it first (and the status says "Unsaved").
  useEffect(() => {
    if (!pending) return;
    let done = false;
    const unregister = registerPendingInput(() => {
      if (done) return null;
      const problem = commitRef.current();
      if (problem === null) done = true;
      return problem;
    });
    return unregister;
  }, [pending]);
  return (
    <label className="flex flex-col gap-1 text-xs">
      {p.label && <span className="muted">{p.label}</span>}
      <span className="flex items-center gap-1">
        <input
          type="number"
          inputMode="decimal"
          className="min-h-11 w-20 rounded-lg px-2 text-sm num"
          style={invalid ? { ...inputStyle, outline: "2px solid var(--attn)" } : inputStyle}
          step={p.step}
          min={p.min}
          max={p.max}
          value={text ?? shown}
          onChange={(e) => {
            setText(e.target.value);
            setInvalid(false);
          }}
          onBlur={() => void commit()}
          onKeyDown={(e) => {
            if (e.key === "Enter") (e.target as HTMLInputElement).blur();
            else if (e.key === "Escape" && text !== null) {
              setText(null);
              setInvalid(false);
            }
          }}
          aria-label={p.ariaLabel}
          aria-invalid={invalid || undefined}
          aria-describedby={invalid ? errId : undefined}
          data-tip={p.tip}
          data-testid={p.testid}
        />
        <span className="muted">{p.unit}</span>
      </span>
      {invalid && (
        <span id={errId} className="text-xs font-semibold" style={{ color: "var(--attn)" }} data-testid="number-invalid">
          ⚠ Not a number: enter {p.min} to {p.max} {p.unit}, or press Escape to put back {shown}.
        </span>
      )}
    </label>
  );
}

/**
 * Where a note (or point) is, typed (#58): yards past the line of scrimmage (negative: behind it) and yards
 * from the ball to the offense's left or right. Kept inside the play area.
 */
export function PointFields({ value, onChange, what, testid }: { value: PlayPoint; onChange: (p: PlayPoint) => void; what: string; testid: string }) {
  const along = value.x / YARD_M;
  const across = value.y / YARD_M;
  // Over the ball (0 yd) has no side: the side chosen is kept for the distance typed next.
  const [chosenSide, setChosenSide] = useState<"left" | "right">(across < 0 ? "left" : "right");
  const side = across < 0 ? "left" : across > 0 ? "right" : chosenSide;
  const set = (x: number, y: number) => onChange(clampPoint({ x: x * YARD_M, y: y * YARD_M }));
  return (
    <span className="flex flex-wrap items-end gap-2">
      <NumberField label="Past the line" value={along} step={0.5} min={PLAY_LIMITS.minX / YARD_M} max={PLAY_LIMITS.maxX / YARD_M} unit="yd" onChange={(v) => set(v, across)} ariaLabel={`Yards past the line of scrimmage for ${what} (negative: behind it)`} tip="Yards past the line of scrimmage, downfield; a negative number is behind it" testid={`${testid}-along`} />
      <NumberField label="From the ball" value={Math.abs(across)} step={0.5} min={0} max={Math.floor(PLAY_LIMITS.maxAbsY / YARD_M)} unit="yd" onChange={(v) => set(along, (side === "left" ? -1 : 1) * v)} ariaLabel={`Yards from the ball across the field for ${what}`} tip="Yards from the ball, across the field" testid={`${testid}-across`} />
      <select
        className="min-h-11 rounded-full px-2 text-sm"
        style={selectStyle}
        value={side}
        onChange={(e) => {
          setChosenSide(e.target.value as "left" | "right");
          set(along, (e.target.value === "left" ? -1 : 1) * Math.abs(across));
        }}
        aria-label={`Side of the ball for ${what}`}
        data-tip="Left or right of the ball (the offense's left and right)"
        data-testid={`${testid}-side`}
      >
        <option value="left">left</option>
        <option value="right">right</option>
      </select>
    </span>
  );
}

export function Inspector({ ed, sel, setSel }: { ed: PlayEditor; sel: Selection; setSel: (s: Selection) => void }) {
  const doc = ed.doc as PlayDoc;
  const pl = sel.playerId ? doc.players.find((x) => x.id === sel.playerId) : null;
  const note = sel.noteId ? doc.notesOnField.find((x) => x.id === sel.noteId) : null;
  if (note)
    return (
      <div className="flex flex-col gap-2" data-testid="inspector">
        <h2 className="text-sm font-semibold">Note on the field</h2>
        <label className="flex flex-col gap-1 text-xs">
          <span className="muted">Text</span>
          <input
            className="min-h-11 rounded-lg px-2 text-sm"
            style={inputStyle}
            maxLength={PLAY_LIMITS.noteChars}
            value={note.text}
            onChange={(e) => e.target.value.trim() && ed.change((d) => updateNote(d, note.id, { text: e.target.value }), `note-${note.id}`)}
            data-tip="The note's text (up to 80 characters)"
            data-testid="note-edit-text"
          />
        </label>
        <PointFields value={note} onChange={(q) => ed.change((d) => updateNote(d, note.id, { x: q.x, y: q.y }))} what="this note" testid="note-edit" />
        <button
          type="button"
          className="min-h-11 px-3 rounded-full text-sm font-semibold self-start"
          style={{ border: "var(--border-w) solid var(--border)" }}
          onClick={() => {
            ed.change((d) => deleteNote(d, note.id));
            setSel({});
          }}
          data-tip="Delete this note (Undo brings it back)"
          data-testid="note-delete"
        >
          Delete note
        </button>
      </div>
    );
  if (!pl)
    return (
      <p className="text-sm muted" data-testid="inspector">
        Choose a player or a note to see and change its details.
      </p>
    );
  const acts = actionsOf(doc, pl.id);
  return (
    <div className="flex flex-col gap-3" data-testid="inspector">
      <div className="flex items-end gap-2">
        <label className="flex flex-col gap-1 text-xs">
          <span className="muted">{pl.side === "offense" ? "Offense" : "Defense"} · label</span>
          <input
            className="min-h-11 w-16 rounded-lg px-2 text-sm font-semibold"
            style={inputStyle}
            maxLength={PLAY_LIMITS.labelChars}
            value={pl.label}
            onChange={(e) => e.target.value.trim() && ed.change((d) => updatePlayer(d, pl.id, { label: e.target.value.toUpperCase() }), `label-${pl.id}`)}
            data-tip="What the player's marker shows: a position or a letter, up to 3 characters"
            data-testid="player-label"
          />
        </label>
        <p className="text-xs muted pb-1">
          {depthText(pl)}, {splitText(pl.y)}
        </p>
      </div>
      <div className="flex flex-wrap gap-2">
        <label className="flex flex-col gap-1 text-xs">
          <span className="muted">Assignment</span>
          <select
            className="min-h-11 rounded-full px-3 text-sm font-semibold"
            style={selectStyle}
            value={assignmentOf(doc, pl.id) ?? ""}
            onChange={(e) => ed.change((d) => setAssignment(d, pl.id, e.target.value || null))}
            data-tip="Assignment: replace this player's route or block with one from the list"
            data-testid="inspector-assign"
          >
            <option value="">None</option>
            {routesFor(pl.side, "post").map((r) => (
              <option key={r.id} value={r.id}>{r.name}</option>
            ))}
            {assignmentOf(doc, pl.id) === "custom" && <option value="custom" disabled>Drawn by hand</option>}
          </select>
        </label>
        {pl.side === "offense" && (
          <label className="flex flex-col gap-1 text-xs">
            <span className="muted">Motion</span>
            <select
              className="min-h-11 rounded-full px-3 text-sm"
              style={selectStyle}
              value={motionOf(doc, pl.id) ?? ""}
              onChange={(e) => ed.change((d) => setMotion(d, pl.id, e.target.value || null))}
              data-tip="Motion before the snap"
              data-testid="inspector-motion"
            >
              <option value="">None</option>
              {routesFor(pl.side, "motion").map((r) => (
                <option key={r.id} value={r.id}>{r.name}</option>
              ))}
              {motionOf(doc, pl.id) === "custom" && <option value="custom" disabled>Drawn by hand</option>}
            </select>
          </label>
        )}
      </div>
      {acts.length === 0 ? (
        <p className="text-sm muted">No movement planned.</p>
      ) : (
        <ol className="flex flex-col gap-2" aria-label={`Plan of ${pl.label}`}>
          {acts.map((a, i) => (
            <li key={a.id} className="flex flex-wrap items-end gap-2 pb-2" style={{ borderBottom: "var(--border-w) solid var(--border)" }} data-testid="inspector-action">
              <span className="text-sm font-semibold w-full">
                {i + 1}. {actionText(doc, a)} {a.kind === "motion" ? <span className="muted font-normal">· before the snap</span> : null}
              </span>
              <NumberField
                label="Planned speed"
                value={mpsToMph(a.speedMps)}
                step={0.5}
                min={Math.ceil(mpsToMph(PLAY_LIMITS.speedMps[0]) * 10) / 10}
                max={Math.floor(mpsToMph(PLAY_LIMITS.speedMps[1]))}
                unit="mph"
                onChange={(v) => ed.change((d) => updateAction(d, a.id, { speedMps: mphToMps(v) }))}
                tip="Planned speed for the animation, set by you (not a measurement)"
                testid="action-speed"
              />
              <NumberField
                label="Wait first"
                value={a.delayS}
                step={0.1}
                min={0}
                max={PLAY_LIMITS.delayS[1]}
                unit="s"
                onChange={(v) => ed.change((d) => updateAction(d, a.id, { delayS: v }))}
                tip={a.kind === "motion" ? "Seconds standing still before this motion. Motions end at the snap, so a longer wait makes the motions before it start earlier" : "Seconds to wait before this movement starts"}
                testid="action-delay"
              />
              <button
                type="button"
                className="min-h-11 px-3 rounded-full text-sm"
                style={{ border: "var(--border-w) solid var(--border)" }}
                onClick={() => ed.change((d) => deleteAction(d, a.id))}
                data-tip="Delete this movement (Undo brings it back)"
                data-testid="action-delete"
              >
                Delete
              </button>
            </li>
          ))}
        </ol>
      )}
      <button
        type="button"
        className="min-h-11 px-3 rounded-full text-sm font-semibold self-start"
        style={{ border: "var(--border-w) solid var(--border)" }}
        onClick={() => {
          ed.change((d) => removePlayer(d, pl.id));
          setSel({});
        }}
        data-tip="Remove this player and their movement from the play (Undo brings them back)"
        data-testid="player-remove"
      >
        Remove player
      </button>
    </div>
  );
}
