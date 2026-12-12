"use client";

import { useRouter } from "next/navigation";
import { useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import { YARD_M } from "@kinetics/field";
import { PLAY_LIMITS, mirrorPlay, removePlayer, type ActionKind, type PlayDoc, type PlayPoint } from "@kinetics/playbook";
import { addAction, addNote, addPlayer, deleteAction, deleteNote, drawStart, movePlayer, snapPoint, updateNote } from "@/lib/playbook-edit";
import { Segmented, useTheme } from "../concepts/shared";
import { EditorMessage, PlaybackBar, PlaybookConceptNav, PlaybookHeader, btn, playHref, useEditorKeys, usePlayEditor, usePlayback } from "./editor";
import { Inspector } from "./Inspector";
import { PlayDiagram, fieldView, playPointOf, type Selection } from "./PlayDiagram";

/*
 * P06-M03 concept A — Whiteboard. The coach draws on the real field, as on a
 * whiteboard: drag players, tap out routes point by point, drop notes. Every
 * drag has a tap alternative (choose, then tap where), and players move by
 * arrow keys, so nothing needs a dragging movement (WCAG 2.2 SC 2.5.7).
 */

type Tool = "move" | "route" | "block" | "motion" | "note" | "erase";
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
  route: "Tap a player, then tap each point of the route. Finish by tapping the last point again, pressing Enter or Done. Esc cancels.",
  block: "Tap a player, then where they block. Finish by tapping the last point again, pressing Enter or Done.",
  motion: "Tap a player, then where they move before the snap. Motions end at the snap; routes start where the motion ends.",
  note: "Tap the field where the note should go.",
  erase: "Tap what to delete. Undo brings it back.",
};
const HASHES = [
  { id: "left", label: "Left hash", tip: "Ball on the left hash" },
  { id: "middle", label: "Middle", tip: "Ball in the middle of the field" },
  { id: "right", label: "Right hash", tip: "Ball on the right hash" },
] as const;

export function Whiteboard({ playId }: { playId: string }) {
  const [theme, setTheme] = useTheme();
  const router = useRouter();
  const ed = usePlayEditor(playId);
  useEditorKeys(ed);
  const pb = usePlayback(ed.doc);
  const [tool, setTool] = useState<Tool>("move");
  const [sel, setSel] = useState<Selection>({});
  const [draft, setDraft] = useState<{ playerId: string; kind: ActionKind; points: PlayPoint[] } | null>(null);
  const [noteAt, setNoteAt] = useState<PlayPoint | null>(null);
  const [noteText, setNoteText] = useState("");
  const svg = useRef<SVGSVGElement>(null);
  const drag = useRef<{ kind: "player" | "note"; id: string; x0: number; y0: number; moved: boolean; pointer: number } | null>(null);
  const view = fieldView(12, 40);

  if (ed.loadError) return <p className="p-6" role="alert">{ed.loadError}</p>;
  if (!ed.doc) return <p className="p-6">Loading play…</p>;
  const doc: PlayDoc = ed.doc;
  const at = (e: { clientX: number; clientY: number }) => playPointOf(e, svg.current, "field", doc.hash);

  const finishDraft = () => {
    if (draft && draft.points.length > 1) {
      const r = addAction(doc, draft.playerId, draft.kind, draft.points.slice(1));
      ed.change(() => r.doc);
      setSel({ playerId: draft.playerId, actionId: r.id });
    }
    setDraft(null);
  };
  const stopAnimation = () => {
    pb.pause();
    pb.setT(null);
  };
  const changeTool = (t: Tool) => {
    setDraft(null);
    setNoteAt(null);
    setTool(t);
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
      setDraft({ playerId: id, kind: tool, points: [drawStart(doc, id, tool)] });
      setSel({ playerId: id });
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
      setDraft({ ...draft, points: [...draft.points, q] });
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
    const step = (e.shiftKey ? 5 : 0.5) * YARD_M;
    const d = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }[e.key];
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      if (tool === "route" || tool === "block" || tool === "motion") {
        if (draft) finishDraft();
        else setDraft({ playerId: id, kind: tool, points: [drawStart(doc, id, tool)] });
      } else if (tool === "erase") ed.change((x) => removePlayer(x, id));
      setSel({ playerId: id });
      return;
    }
    if (!d) return;
    e.preventDefault();
    const p = doc.players.find((x) => x.id === id)!;
    ed.change((x) => movePlayer(x, id, { x: p.x + d[0]!, y: p.y + d[1]! }), `key-${id}`);
    setSel({ playerId: id });
  };

  const fieldLabel = `Play ${doc.name} on the field: ${doc.players.length} players, ${doc.actions.length} movements. Offense attacks left to right. Each player is a button that describes their alignment and plan.`;
  return (
    <div
      className="concept min-h-full flex flex-col flex-1"
      data-theme={theme}
      data-testid="playbook-whiteboard"
      onKeyDown={(e) => {
        if (draft && e.key === "Enter") {
          e.preventDefault();
          finishDraft();
        }
        if (draft && e.key === "Escape") setDraft(null);
      }}
    >
      <PlaybookHeader ed={ed} concept="whiteboard" theme={theme} setTheme={setTheme} />
      <EditorMessage ed={ed} onCopy={(id) => router.push(playHref(id, "whiteboard", theme))} />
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
      <div className="px-4 pb-2 text-sm muted min-h-[3.25rem] flex flex-wrap items-center gap-x-2" aria-live="polite" data-testid="tool-help">
        {draft ? (
          <>
            <span>
              Drawing a {draft.kind} for {doc.players.find((p) => p.id === draft.playerId)?.label}: {draft.points.length - 1} point{draft.points.length === 2 ? "" : "s"}.
            </span>
            <button type="button" className="min-h-11 px-3 rounded-full font-semibold" style={btn(true)} onClick={finishDraft} data-tip="Done: keep this path (Enter)" data-testid="draft-done">
              Done
            </button>{" "}
            <button type="button" className="min-h-11 px-3 rounded-full" style={btn()} onClick={() => setDraft(null)} data-tip="Cancel this path (Esc)">
              Cancel
            </button>
          </>
        ) : (
          <span>{TOOL_HELP[tool]}</span>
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
            svgRef={svg}
            interactive
            onPlayerDown={onPlayerDown}
            onPlayerKey={onPlayerKey}
            onActionDown={onActionDown}
            onNoteDown={onNoteDown}
            onBackgroundDown={onBackground}
            onPointerMove={onMove}
            onPointerUp={onUp}
            maxVh={74}
          />
          <PlaybackBar pb={pb} />
          <p className="text-xs muted">
            ○ offense · △ defense · line with an arrow: route · line ending in a bar: block · wavy line: motion before the snap. The animation moves everyone at
            the planned speeds you set; it is a drawing of the plan, not a prediction.
          </p>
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
              }}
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
              <span className="flex gap-2">
                <button type="submit" className="min-h-11 px-4 rounded-full font-semibold text-sm" style={btn(true)} data-tip="Add the note on the field" data-testid="note-add">
                  Add note
                </button>
                <button type="button" className="min-h-11 px-3 rounded-full text-sm" style={btn()} onClick={() => setNoteAt(null)} data-tip="Cancel the note">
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
      <PlaybookConceptNav playId={playId} concept="whiteboard" theme={theme} />
    </div>
  );
}
