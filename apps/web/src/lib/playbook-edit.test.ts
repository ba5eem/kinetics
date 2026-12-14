import { YARD_M } from "@kinetics/field";
import { PLAY_LIMITS, newPlay, playTiming, removePlayer, validatePlay } from "@kinetics/playbook";
import { describe, expect, it } from "vitest";
import {
  addAction,
  addPlayer,
  commitDraft,
  draftFits,
  draftKey,
  liveSelection,
  pointText,
  startDraft,
  addNote,
  assignmentOf,
  deleteAction,
  deleteNote,
  depthText,
  motionOf,
  movePlayer,
  playerSummary,
  setAssignment,
  setMotion,
  snap,
  snapStart,
  splitText,
  updateAction,
  updateNote,
} from "./playbook-edit";

const base = () => newPlay("t", "gun-2x2");
const by = (d: ReturnType<typeof base>, label: string) => d.players.find((p) => p.label === label)!;

describe("playbook editing (P06-M03)", () => {
  it("snaps to half a yard", () => {
    expect(snap(0.3)).toBeCloseTo(YARD_M / 2);
    expect(snap(-0.2)).toBeCloseTo(0);
  });

  it("a template assignment is recognised, replaced and removed", () => {
    let d = base();
    const z = by(d, "Z");
    d = setAssignment(d, z.id, "slant");
    expect(assignmentOf(d, z.id)).toBe("slant");
    d = setAssignment(d, z.id, "go");
    expect(d.actions.filter((a) => a.playerId === z.id)).toHaveLength(1);
    expect(assignmentOf(d, z.id)).toBe("go");
    d = updateAction(d, d.actions[0]!.id, { points: [{ x: 5, y: 5 }] });
    expect(assignmentOf(d, z.id)).toBe("custom");
    d = setAssignment(d, z.id, null);
    expect(assignmentOf(d, z.id)).toBe(null);
    expect(validatePlay(d)).toEqual([]);
  });

  it("moving a player moves their plan with them", () => {
    let d = setAssignment(base(), by(base(), "X").id, "out");
    const x = by(d, "X");
    const before = d.actions[0]!.points[1]!;
    d = movePlayer(d, x.id, { x: x.x, y: x.y + 2 });
    expect(d.actions[0]!.points[1]!.y).toBeCloseTo(before.y + 2);
    expect(assignmentOf(d, x.id)).toBe("out");
  });

  it("a motion goes before the route, and the route starts where the motion ends", () => {
    let d = base();
    const h = by(d, "H");
    d = setAssignment(d, h.id, "flat");
    d = setMotion(d, h.id, "motion-across");
    expect(motionOf(d, h.id)).toBe("motion-across");
    const acts = d.actions.filter((a) => a.playerId === h.id);
    expect(acts.map((a) => a.kind)).toEqual(["motion", "route"]);
    // The motion moves toward the middle (H is on the left: +y).
    expect(snapStart(d, h.id).y).toBeGreaterThan(h.y);
    expect(assignmentOf(d, h.id)).toBe("flat");
    expect(validatePlay(d)).toEqual([]);
    const t = playTiming(d);
    expect(t.startS).toBeLessThan(0);
    // Removing the motion puts the route back at the alignment.
    d = deleteAction(d, acts[0]!.id);
    expect(snapStart(d, h.id)).toEqual({ x: h.x, y: h.y });
    expect(assignmentOf(d, h.id)).toBe("flat");
  });

  it("a drawn motion is inserted before routes added earlier", () => {
    let d = base();
    const y = by(d, "Y");
    d = addAction(d, y.id, "route", [{ x: 5, y: 9 }]).doc;
    d = addAction(d, y.id, "motion", [{ x: y.x, y: y.y - 3 }]).doc;
    expect(d.actions.filter((a) => a.playerId === y.id).map((a) => a.kind)).toEqual(["motion", "route"]);
    expect(validatePlay(d)).toEqual([]);
  });

  it("notes are added and removed", () => {
    const r = addNote(base(), { x: 3, y: 0 }, "Read the safety");
    expect(r.doc.notesOnField).toHaveLength(1);
    expect(deleteNote(r.doc, r.id).notesOnField).toHaveLength(0);
  });

  it("note ids stay unique after deleting and adding notes; each note edits and deletes alone (#61)", () => {
    let d = base();
    const a = addNote(d, { x: 1, y: 0 }, "one");
    const b = addNote(a.doc, { x: 2, y: 0 }, "two");
    const c = addNote(b.doc, { x: 3, y: 0 }, "three");
    d = deleteNote(c.doc, a.id);
    const e = addNote(d, { x: 4, y: 0 }, "four");
    const f = addNote(e.doc, { x: 5, y: 0 }, "five");
    const ids = f.doc.notesOnField.map((n) => n.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(validatePlay(f.doc)).toEqual([]);
    const edited = updateNote(f.doc, b.id, { text: "two edited" });
    expect(edited.notesOnField.map((n) => n.text)).toEqual(["two edited", "three", "four", "five"]);
    expect(deleteNote(edited, e.id).notesOnField.map((n) => n.text)).toEqual(["two edited", "three", "five"]);
  });

  it("describes alignments and plans in words", () => {
    const d = setAssignment(base(), by(base(), "Z").id, "go");
    expect(depthText(by(d, "QB"))).toBe("5 yd off the line");
    expect(splitText(by(d, "X").y)).toBe("17 yd left");
    expect(splitText(0)).toBe("over the ball");
    expect(playerSummary(d, by(d, "Z"))).toBe("Offense Z, 1 yd off the line, 17 yd right: Route (Go) of 25 yd.");
    expect(playerSummary(d, by(d, "C"))).toContain("no movement");
  });
});

describe("paths being drawn and the selection after undo or delete (P08-R01 #52, #58)", () => {
  it("draws a two-turn route by keyboard: the cursor moves, the player does not", () => {
    const doc = base();
    const z = by(doc, "Z");
    let d = startDraft(doc, z.id, "route");
    const press = (key: string, shift = false) => {
      const r = draftKey(d, key, shift);
      if (r) d = r.draft;
      return r;
    };
    press("ArrowRight", true); // 5 yd downfield
    press("ArrowRight", true);
    press("Enter");
    press("ArrowUp", true); // 5 yd toward the offense's left
    press("Enter");
    expect(d.points).toHaveLength(3);
    expect(d.points[1]!.x - z.x).toBeCloseTo(10 * YARD_M);
    expect(d.points[2]!.y - z.y).toBeCloseTo(-5 * YARD_M);
    // Enter on the last point finishes; the alignment never moved.
    expect(press("Enter")?.finish).toBe(true);
    const r = commitDraft(doc, d)!;
    expect(r.doc.players).toEqual(doc.players);
    expect(r.doc.actions.find((a) => a.id === r.id)!.points).toHaveLength(2);
    expect(validatePlay(r.doc)).toEqual([]);
  });

  it("Enter at the start adds nothing; Backspace removes the last point; the cursor stays in the play area", () => {
    const doc = base();
    let d = startDraft(doc, by(doc, "X").id, "block");
    expect(draftKey(d, "Enter", false)).toEqual({ draft: d, finish: false });
    d = draftKey(d, "ArrowDown", false)!.draft;
    d = draftKey(d, " ", false)!.draft;
    expect(d.points).toHaveLength(2);
    d = draftKey(d, "Backspace", false)!.draft;
    expect(d.points).toHaveLength(1);
    expect(d.cursor).toEqual(d.points[0]);
    for (let i = 0; i < 40; i++) d = draftKey(d, "ArrowRight", true)!.draft;
    expect(d.cursor.x).toBeLessThanOrEqual(PLAY_LIMITS.maxX);
    expect(draftKey(d, "a", false)).toBeNull();
  });

  it("a draft whose player was undone, deleted or replaced by a new player with the same id is never committed", () => {
    const doc = base();
    const added = addPlayer(doc, "defense", "D")!;
    let d = startDraft(added.doc, added.id, "motion");
    d = draftKey(d, "ArrowRight", true)!.draft;
    d = draftKey(d, "Enter", false)!.draft;
    expect(draftFits(added.doc, d)).toBe(true);
    // Undo of the addition: the player is gone.
    expect(draftFits(doc, d)).toBe(false);
    expect(commitDraft(doc, d)).toBeNull();
    // A new player takes the same id elsewhere: the path does not start at them.
    const moved = movePlayer(added.doc, added.id, { x: added.doc.players.at(-1)!.x + 5, y: 10 });
    expect(draftFits(moved, d)).toBe(false);
    expect(commitDraft(moved, d)).toBeNull();
    expect(draftFits(removePlayer(added.doc, added.id), d)).toBe(false);
  });

  it("the selection drops what is no longer in the play", () => {
    const doc = setAssignment(base(), by(base(), "Z").id, "go");
    const z = by(doc, "Z");
    const sel = { playerId: z.id, actionId: doc.actions[0]!.id };
    expect(liveSelection(doc, sel)).toBe(sel);
    expect(liveSelection(removePlayer(doc, z.id), sel)).toEqual({ playerId: null, actionId: null, noteId: null });
    expect(liveSelection(deleteAction(doc, doc.actions[0]!.id), sel)).toEqual({ playerId: z.id, actionId: null, noteId: null });
    const n = addNote(doc, { x: 0, y: 0 }, "Hot");
    expect(liveSelection(deleteNote(n.doc, n.id), { noteId: n.id })).toEqual({ noteId: null, playerId: null, actionId: null });
  });

  it("says where a point is from the ball", () => {
    expect(pointText({ x: 3 * YARD_M, y: -2 * YARD_M })).toBe("3 yd past the line, 2 yd left");
    expect(pointText({ x: -1.5 * YARD_M, y: 0 })).toBe("1.5 yd behind the line, over the ball");
    expect(pointText({ x: 0, y: 1 })).toMatch(/^on the line, /);
  });
});
