import { describe, expect, it } from "vitest";
import { MAX_UNDO, endGroup, record, redo, replacePresent, startHistory, undo } from "./play-history";

/* P08-R01 #62: undo groups end at saves, document replacement and the end of an edit gesture. */
describe("play editor history", () => {
  it("typing in one field is one undo step", () => {
    let h = startHistory("");
    for (const v of ["b", "be", "bef"]) h = record(h, v, "notes");
    expect(h.past).toEqual([""]);
    h = undo(h);
    expect(h.present).toBe("");
    expect(redo(h).present).toBe("bef");
  });

  it("after a save (the gesture ends and the present takes the saved form) undo returns to the saved version, redo to the edit", () => {
    let h = startHistory("");
    h = record(h, "before", "notes");
    // Save: the gesture ends when it starts, the response replaces the present with the saved form.
    h = endGroup(h);
    h = replacePresent(h, "before");
    h = record(h, "before after", "notes");
    h = undo(h);
    expect(h.present).toBe("before");
    h = undo(h);
    expect(h.present).toBe("");
    h = redo(redo(h));
    expect(h.present).toBe("before after");
  });

  it("the first edit after a replaced document (loaded, conflict resolved) is undoable", () => {
    let h = record(startHistory("mine"), "mine 2", "notes");
    h = startHistory("theirs");
    h = record(h, "theirs edited", "notes");
    expect(h.past).toEqual(["theirs"]);
    expect(undo(h).present).toBe("theirs");
  });

  it("independent gestures do not merge: another field, a lane nudge, or the same field after it lost focus", () => {
    let h = startHistory(0);
    h = record(h, 1, "notes");
    h = record(h, 2, "label-o1");
    h = record(h, 3, "nudge-a1");
    h = record(h, 4, "nudge-a1");
    h = endGroup(h); // the lane bar lost focus
    h = record(h, 5, "nudge-a1");
    expect(h.past).toEqual([0, 1, 2, 4]);
    // Undo and redo end the gesture too.
    h = undo(h);
    h = record(h, 6, "nudge-a1");
    expect(h.past).toEqual([0, 1, 2, 4]);
    expect(h.future).toEqual([]);
  });

  it("an unchanged document records nothing, and the history is bounded", () => {
    const h0 = startHistory(0);
    expect(record(h0, 0)).toBe(h0);
    let h = h0;
    for (let i = 1; i <= MAX_UNDO + 20; i++) h = record(h, i);
    expect(h.past).toHaveLength(MAX_UNDO);
  });
});
