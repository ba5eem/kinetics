import { YARD_M } from "@kinetics/field";
import { newPlay, playTiming, validatePlay } from "@kinetics/playbook";
import { describe, expect, it } from "vitest";
import {
  addAction,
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
