"use client";

import { useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import { YARD_M } from "@kinetics/field";
import { PLAY_LIMITS, mirrorPlay, removePlayer, type PlayDoc, type PlayPoint } from "@kinetics/playbook";
import {
  addNote,
  addPlayer,
  clampPoint,
  commitDraft,
  deleteAction,
  deleteNote,
  draftFits,
  draftKey,
  movePlayer,
  pointText,
  snapPoint,
  startDraft,
  updateNote,
  type PathDraft,
} from "@/lib/playbook-edit";
import { Segmented } from "../concepts/shared";
import { btn, type PlayEditor, type Playback } from "./editor";
import { Inspector, PointFields } from "./Inspector";
import { PlayDiagram, fieldView, playPointOf, type Selection } from "./PlayDiagram";
import { PlayLanes } from "./PlayLanes";

/*
 * P06-M03 — the playbook's Field view (concept A, the whiteboard, chosen by the
 * owner, with concept C's lanes as the playback panel). The coach draws on the
 * real field: drag players, tap out routes point by point, drop notes. Every
 * drag has a tap alternative (choose, then tap where), and players move by
 * arrow keys, so nothing needs a dragging movement (WCAG 2.2 SC 2.5.7).
 */

export type Tool = "move" | "route" | "block" | "motion" | "note" | "erase";
const TOOLS: { id: Tool; label: string; tip: string }[] = [
  { id: "move", label: "Move", tip: "Move: drag a player, or choose one and tap where they line up" },
  { id: "route", label: "Route", tip: "Route: tap a player, then tap each turn of the route; tap the last point again to finish" },
  { id: "block", label: "Block", tip: "Block: tap a player, then where they block; tap the last point again to finish" },
  { id: "motion", label: "Motion", tip: "Motion: tap a player, then where they move before the snap" },
  { id: "note", label: "Note", tip: "Note: tap the field where the note goes, then type it" },
  { id: "erase", label: "Erase", tip: "Erase: tap a route, block, motion, note or player to delete it (Undo brings it back)" },
];
const TOOL_HELP: Record<Tool, string> = {
  move: "Drag a player to move them and their routes, or choose a player and tap the spot. Arrow keys move the chosen player ½ yd (with Shift, 5 yd).",
  route: "Tap a player (or focus them and press Enter), then tap each point of the route, or move the cursor with the arrow keys and press Enter. Finish on the last point, or with Done. Esc cancels.",
  block: "Tap a player (or focus them and press Enter), then where they block, or move the cursor with the arrow keys and press Enter. Finish with Done.",
  motion: "Tap a player (or focus them and press Enter), then where they move before the snap. Motions end at the snap; routes start where the motion ends.",
  note: "Tap the field where the note should go, or add one by keyboard and type where it goes. A note on the field takes focus: Enter edits it, arrow keys move it, Delete removes it.",
  erase: "Tap what to delete. Undo brings it back.",
};
const HASHES = [
  { id: "left", label: "Left hash", tip: "Ball on the left hash" },
  { id: "middle", label: "Middle", tip: "Ball in the middle of the field" },
  { id: "right", label: "Right hash", tip: "Ball on the right hash" },
] as const;

/**
 * Work in the Field view that is not in the play yet (#52): the tool, a path being drawn and a note being
 * written. It belongs to the editor page, so switching to the Card view and back keeps it.
 */
export interface FieldWork {
  tool: Tool;
  setTool: (t: Tool) => void;
  draft: PathDraft | null;
  setDraft: (d: PathDraft | null) => void;
  noteAt: PlayPoint | null;
  setNoteAt: (p: PlayPoint | null) => void;
  noteText: string;
  setNoteText: (t: string) => void;
}

export function useFieldWork(): FieldWork {
  const [tool, setTool] = useState<Tool>("move");
  const [draft, setDraft] = useState<PathDraft | null>(null);
  const [noteAt, setNoteAt] = useState<PlayPoint | null>(null);
  const [noteText, setNoteText] = useState("");
  return { tool, setTool, draft, setDraft, noteAt, setNoteAt, noteText, setNoteText };
}

/** A line saying what is in progress in the Field view, for the Card view (#52). */
export function pendingWorkText(doc: PlayDoc, w: FieldWork): string | null {
  const parts: string[] = [];
  if (w.draft && draftFits(doc, w.draft)) {
    const n = w.draft.points.length - 1;
    parts.push(`a ${w.draft.kind} for ${doc.players.find((p) => p.id === w.draft!.playerId)?.label} (${n} point${n === 1 ? "" : "s"})`);
  }
  if (w.noteAt) parts.push(w.noteText ? `a note (“${w.noteText}”)` : "a note");
  return parts.length ? `Not in the play yet: ${parts.join(" and ")} you started in the Field view. Go back to Field to finish it, or discard it.` : null;
}

export function FieldEditor({ ed, pb, sel, setSel, work }: { ed: PlayEditor; pb: Playback; sel: Selection; setSel: (s: Selection) => void; work: FieldWork }) {
  const { tool, noteAt, noteText, setNoteAt, setNoteText } = work;
  const [said, setSaid] = useState<string | null>(null);
  const svg = useRef<SVGSVGElement>(null);
  const drag = useRef<{ kind: "player" | "note"; id: string; x0: number; y0: number; moved: boolean; pointer: number } | null>(null);
  const view = fieldView(12, 40);

  const doc = ed.doc as PlayDoc;
  // #52: a path whose player is gone (undo, delete) or whose start moved is not shown and cannot be committed.
  const draft = work.draft && draftFits(doc, work.draft) ? work.draft : null;
  const setDraft = (d: PathDraft | null) => {
    work.setDraft(d);
    setSaid(null);
  };
  const at = (e: { clientX: number; clientY: number }) => playPointOf(e, svg.current, "field", doc.hash);
  const labelOf = (id: string) => doc.players.find((p) => p.id === id)?.label ?? "?";

  const finishDraft = () => {
    const d = work.draft;
    if (!d) return;
    if (d.points.length > 1) {
      // Checked against the play as it is now: never added to a player who is gone or was replaced (#52).
      const r = commitDraft(doc, d);
      if (r) {
        ed.change(() => r.doc);
        setSel({ playerId: d.playerId, actionId: r.id });
        setSaid(`Added: a ${d.kind} for ${labelOf(d.playerId)} with ${d.points.length - 1} point${d.points.length === 2 ? "" : "s"}.`);
      } else setSaid("The path was not added: its player is no longer in the play, or moved.");
    }
    work.setDraft(null);
  };
  const cancelDraft = () => {
    setDraft(null);
    setSaid("Path cancelled.");
  };
  const stopAnimation = () => {
    pb.pause();
    pb.setT(null);
  };
  const changeTool = (t: Tool) => {
    setDraft(null);
    setNoteAt(null);
    work.setTool(t);
  };
  const begin = (id: string, kind: PathDraft["kind"]) => {
    setDraft(startDraft(doc, id, kind));
    setSel({ playerId: id });
  };

  const onPlayerDown = (id: string, e: PointerEvent<SVGGElement>) => {
    // While drawing, a tap on a player is a point of the path (the field's handler takes it).
    if (draft) return;
    e.stopPropagation();
    stopAnimation();
    if (tool === "erase") {
      ed.change((d) => removePlayer(d, id));
      setSel({});
      return;
    }
    if (tool === "route" || tool === "block" || tool === "motion") {
      begin(id, tool);
      return;
    }
    setSel({ playerId: id });
    if (tool === "move") {
      try {
        e.currentTarget.setPointerCapture(e.pointerId);
      } catch {
        // No active pointer (synthetic events): dragging still works without capture.
      }
      drag.current = { kind: "player", id, x0: e.clientX, y0: e.clientY, moved: false, pointer: e.pointerId };
    }
  };
  const onNoteDown = (id: string, e: PointerEvent<SVGGElement>) => {
    if (draft) return;
    e.stopPropagation();
    if (tool === "erase") {
      ed.change((d) => deleteNote(d, id));
      setSel({});
      return;
    }
    setSel({ noteId: id });
    if (tool === "move") {
      try {
        e.currentTarget.setPointerCapture(e.pointerId);
      } catch {
        // No active pointer (synthetic events): dragging still works without capture.
      }
      drag.current = { kind: "note", id, x0: e.clientX, y0: e.clientY, moved: false, pointer: e.pointerId };
    }
  };
  const onActionDown = (id: string, e: PointerEvent<SVGGElement>) => {
    if (draft) return;
    e.stopPropagation();
    const a = doc.actions.find((x) => x.id === id);
    if (!a) return;
    if (tool === "erase") {
      ed.change((d) => deleteAction(d, id));
      return;
    }
    setSel({ playerId: a.playerId, actionId: id });
  };
  const onMove = (e: PointerEvent<Element>) => {
    const d = drag.current;
    if (!d || e.pointerId !== d.pointer) return;
    if (!d.moved && Math.hypot(e.clientX - d.x0, e.clientY - d.y0) < 5) return;
    d.moved = true;
    const p = at(e);
    if (!p) return;
    const q = snapPoint(p);
    if (d.kind === "player") ed.change((x) => movePlayer(x, d.id, q), `drag-${d.id}-${d.x0}-${d.y0}`);
    else ed.change((x) => updateNote(x, d.id, q), `drag-${d.id}-${d.x0}-${d.y0}`);
  };
  const onUp = () => {
    drag.current = null;
    ed.endGroup();
  };
  const onBackground = (e: PointerEvent<Element>) => {
    const p = at(e);
    if (!p) return;
    const q = snapPoint(p);
    stopAnimation();
    if (draft) {
      const last = draft.points[draft.points.length - 1]!;
      if (draft.points.length > 1 && Math.hypot(q.x - last.x, q.y - last.y) < 1.2) return finishDraft();
      if (draft.points.length > PLAY_LIMITS.pointsPerAction) return finishDraft();
      setDraft({ ...draft, points: [...draft.points, q], cursor: q });
      return;
    }
    if (tool === "note") {
      setNoteAt(q);
      setNoteText("");
      return;
    }
    if (tool === "move" && sel.playerId) {
      // Tap alternative to dragging: the chosen player lines up where the field was tapped.
      ed.change((x) => movePlayer(x, sel.playerId!, q));
      return;
    }
    setSel({});
  };
  const onPlayerKey = (id: string, e: KeyboardEvent<SVGGElement>) => {
    // While a path is drawn, keys move its cursor (handled below): the player never moves (#58).
    if (work.draft) return;
    const step = (e.shiftKey ? 5 : 0.5) * YARD_M;
    const d = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }[e.key];
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      if (tool === "route" || tool === "block" || tool === "motion") begin(id, tool);
      else if (tool === "erase") {
        ed.change((x) => removePlayer(x, id));
        setSel({});
      } else setSel({ playerId: id });
      return;
    }
    if (!d) return;
    e.preventDefault();
    const p = doc.players.find((x) => x.id === id)!;
    ed.change((x) => movePlayer(x, id, { x: p.x + d[0]!, y: p.y + d[1]! }), `key-${id}`);
    setSel({ playerId: id });
  };
  const onNoteKey = (id: string, e: KeyboardEvent<SVGGElement>) => {
    if (work.draft) return;
    const n = doc.notesOnField.find((x) => x.id === id);
    if (!n) return;
    const step = (e.shiftKey ? 5 : 0.5) * YARD_M;
    const d = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }[e.key];
    if (e.key === "Delete" || e.key === "Backspace" || (tool === "erase" && (e.key === "Enter" || e.key === " "))) {
      e.preventDefault();
      ed.change((x) => deleteNote(x, id));
      setSel({});
      setSaid("Note deleted (Undo brings it back).");
      return;
    }
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      setSel({ noteId: id });
      return;
    }
    if (!d) return;
    e.preventDefault();
    ed.change((x) => updateNote(x, id, clampPoint({ x: n.x + d[0]!, y: n.y + d[1]! })), `key-note-${id}`);
    setSel({ noteId: id });
  };
  // Keys while a path is drawn (#58): on the field (a player or the drawing has focus). Esc cancels from anywhere.
  const onFieldKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if (!draft) return;
    if (e.key === "Escape") {
      e.preventDefault();
      cancelDraft();
      return;
    }
    const target = e.target as HTMLElement;
    if (!target.closest?.('[data-testid="play-diagram"]')) {
      // Outside the drawing (after tapping points, focus is still on the page): Enter finishes, as Done does.
      if (e.key === "Enter" && !target.closest?.("input, textarea, select, button, a, [role]")) {
        e.preventDefault();
        finishDraft();
      }
      return;
    }
    const r = draftKey(draft, e.key, e.shiftKey);
    if (!r) return;
    e.preventDefault();
    if (r.finish) return finishDraft();
    if ((e.key === "Enter" || e.key === " ") && r.draft === draft) {
      setSaid("Move the cursor with the arrow keys first, then press Enter to add a point.");
      return;
    }
    work.setDraft(r.draft);
    setSaid(null);
  };
  const keyboardNote = () => {
    // A note placed by keyboard starts 5 yd past the line at the ball; its place is typed in the form.
    setNoteAt({ x: 5 * YARD_M, y: 0 });
    setNoteText("");
  };

  const fieldLabel = `Play ${doc.name} on the field: ${doc.players.length} players, ${doc.actions.length} movements, ${doc.notesOnField.length} notes. Offense attacks left to right. Each player and note is a button that describes it.`;
  const n = draft ? draft.points.length - 1 : 0;
  return (
    <div
      className="flex flex-col"
      data-testid="playbook-field"
      // #62: leaving a field, a player or a lane bar ends that edit gesture; the next change is a new undo step.
      onBlur={ed.endGroup}
      onKeyDown={onFieldKey}
    >
      <div className="flex flex-wrap items-center gap-2 px-4 pb-2">
        <Segmented label="Tool" options={TOOLS} value={tool} onChange={changeTool} />
        <button type="button" className="min-h-11 px-3 rounded-full text-sm font-semibold" style={btn()} onClick={() => { const r = addPlayer(doc, "offense", "O"); if (r) { ed.change(() => r.doc); setSel({ playerId: r.id }); } }} data-tip="Add an offensive player near the ball (at most 11)" data-testid="add-offense">
          + Offense
        </button>
        <button type="button" className="min-h-11 px-3 rounded-full text-sm font-semibold" style={btn()} onClick={() => { const r = addPlayer(doc, "defense", "D"); if (r) { ed.change(() => r.doc); setSel({ playerId: r.id }); } }} data-tip="Add a defender near the ball (at most 11)" data-testid="add-defense">
          + Defense
        </button>
        <button type="button" className="min-h-11 px-3 rounded-full text-sm font-semibold" style={btn()} onClick={() => ed.change(mirrorPlay)} data-tip="Flip: the same play run to the other side (left ↔ right)" data-testid="mirror">
          Flip
        </button>
        <Segmented label="Ball on" options={HASHES.map((h) => ({ ...h }))} value={doc.hash} onChange={(h) => ed.change((d) => ({ ...d, hash: h }))} />
      </div>
      {/* Two lines tall at all times, so the field does not move while drawing. */}
      <div className="px-4 pb-2 text-sm muted min-h-[3.25rem] flex flex-wrap items-center gap-x-2" data-testid="tool-help">
        {draft ? (
          <>
            <span aria-live="polite" data-testid="draft-status" data-points={n}>
              Drawing a {draft.kind} for {labelOf(draft.playerId)}: {n} point{n === 1 ? "" : "s"}. Cursor {pointText(draft.cursor)}.{said ? ` ${said}` : ""}
            </span>
            <span className="sr-only">Arrow keys move the cursor half a yard (Shift: 5 yd); Enter or Space adds a point, Enter on the last point finishes; Backspace removes the last point; Escape cancels.</span>
            <button type="button" className="min-h-11 px-3 rounded-full font-semibold" style={btn(true)} onClick={finishDraft} data-tip="Done: keep this path (Enter on the last point)" data-testid="draft-done">
              Done
            </button>{" "}
            <button type="button" className="min-h-11 px-3 rounded-full" style={btn()} onClick={cancelDraft} data-tip="Cancel this path (Esc)" data-testid="draft-cancel">
              Cancel
            </button>
          </>
        ) : (
          <>
            <span>{TOOL_HELP[tool]}</span>
            {tool === "note" && !noteAt && (
              <button type="button" className="min-h-11 px-3 rounded-full font-semibold" style={btn()} onClick={keyboardNote} data-tip="New note: type its text and where it goes" data-testid="note-new">
                New note by typing
              </button>
            )}
            <span aria-live="polite" data-testid="field-said">
              {said}
            </span>
          </>
        )}
      </div>
      <div className="flex flex-col lg:flex-row gap-3 px-4">
        <div className="flex-1 min-w-0 flex flex-col gap-2">
          <PlayDiagram
            doc={doc}
            orientation="field"
            ink="turf"
            view={view}
            label={fieldLabel}
            positions={pb.positions}
            selection={sel}
            draft={draft?.points ?? null}
            draftKind={draft?.kind}
            cursor={draft?.cursor ?? null}
            svgRef={svg}
            interactive
            onPlayerDown={onPlayerDown}
            onPlayerKey={onPlayerKey}
            onActionDown={onActionDown}
            onNoteDown={onNoteDown}
            onNoteKey={onNoteKey}
            onBackgroundDown={onBackground}
            onPointerMove={onMove}
            onPointerUp={onUp}
            maxVh={68}
          />
          <p className="text-xs muted">
            ○ offense · △ defense · line with an arrow: route · line ending in a bar: block · wavy line: motion before the snap. The animation moves everyone at
            the planned speeds you set; it is a drawing of the plan, not a prediction.
          </p>
          <PlayLanes ed={ed} pb={pb} sel={sel} setSel={setSel} />
        </div>
        <aside className="lg:w-80 flex flex-col gap-3 card p-3 self-start" aria-label="Details of the selection">
          {noteAt ? (
            <form
              className="flex flex-col gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                if (!noteText.trim()) return;
                const r = addNote(doc, noteAt, noteText.trim().slice(0, PLAY_LIMITS.noteChars));
                ed.change(() => r.doc);
                setNoteAt(null);
                setSel({ noteId: r.id });
                setSaid("Note added.");
              }}
              data-testid="note-form"
            >
              <label className="flex flex-col gap-1 text-xs">
                <span className="muted">New note</span>
                <input
                  autoFocus
                  className="min-h-11 rounded-lg px-2 text-sm"
                  style={{ background: "var(--subtle)", border: "var(--border-w) solid var(--border)", color: "var(--text)" }}
                  maxLength={PLAY_LIMITS.noteChars}
                  value={noteText}
                  onChange={(e) => setNoteText(e.target.value)}
                  data-tip="Type the note (up to 80 characters), then Add"
                  data-testid="note-text"
                />
              </label>
              <PointFields value={noteAt} onChange={setNoteAt} what="the new note" testid="new-note" />
              <span className="flex gap-2">
                <button type="submit" className="min-h-11 px-4 rounded-full font-semibold text-sm" style={btn(true)} data-tip="Add the note on the field" data-testid="note-add">
                  Add note
                </button>
                <button type="button" className="min-h-11 px-3 rounded-full text-sm" style={btn()} onClick={() => setNoteAt(null)} data-tip="Cancel the note" data-testid="note-cancel">
                  Cancel
                </button>
              </span>
            </form>
          ) : (
            <Inspector ed={ed} sel={sel} setSel={setSel} />
          )}
          <label className="flex flex-col gap-1 text-xs">
            <span className="muted">Coaching notes</span>
            <textarea
              className="rounded-lg px-2 py-2 text-sm min-h-24"
              style={{ background: "var(--subtle)", border: "var(--border-w) solid var(--border)", color: "var(--text)" }}
              maxLength={PLAY_LIMITS.notesChars}
              value={doc.notes}
              onChange={(e) => ed.change((d) => ({ ...d, notes: e.target.value }), "notes")}
              data-tip="Notes for the staff and players: the call, reads, coaching points"
              data-testid="play-notes"
            />
          </label>
        </aside>
      </div>
    </div>
  );
}
