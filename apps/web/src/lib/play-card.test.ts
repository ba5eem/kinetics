import { describe, expect, it } from "vitest";

import { FIELD_WIDTH_M, YARD_M } from "@kinetics/field";
import { HASH_Y_M, PLAY_LIMITS, ROUTES, mirrorPlay, newPlay, routePoints, type PlayDoc } from "@kinetics/playbook";
import { CARD_PAD_M, PRINT_LINES_FIRST_PAGE, cardGuides, cardViewFor, cardYardLines, printLayout, printTip } from "./play-card";
import { setAssignment } from "./playbook-edit";

const base = () => newPlay("t", "gun-2x2");
const by = (d: PlayDoc, label: string) => d.players.find((p) => p.label === label)!;
const inside = (v: { x: number; y: number; w: number; h: number }, p: { x: number; y: number }) => {
  // Play frame → card: x = play.y, y = −play.x.
  const cx = p.y;
  const cy = -p.x;
  return cx >= v.x && cx <= v.x + v.w && cy >= v.y && cy <= v.y + v.h;
};

describe("the play card fits the whole plan (P08-R01 #56)", () => {
  it("keeps the default box when the plan is inside it", () => {
    const v = cardViewFor(newPlay("t", null, null));
    expect(v.x).toBeCloseTo(-20 * YARD_M, 9);
    expect(v.y).toBeCloseTo(-22 * YARD_M, 9);
    expect(v.w).toBeCloseTo(40 * YARD_M, 9);
    expect(v.h).toBeCloseTo(31 * YARD_M, 9);
  });

  it("grows to hold a Post from 1 yd off the line, its end and the arrow room", () => {
    let d = base();
    const x = d.players.find((p) => p.side === "offense" && Math.abs(p.y) > 10)!;
    d = { ...d, players: d.players.map((p) => (p.id === x.id ? { ...p, x: -1 * YARD_M } : p)) };
    d = setAssignment(d, x.id, "post");
    const end = d.actions.find((a) => a.playerId === x.id)!.points.at(-1)!;
    expect(end.x).toBeGreaterThan(26 * YARD_M);
    const v = cardViewFor(d);
    expect(inside(v, end)).toBe(true);
    // The arrow head and marker room is kept beyond the end.
    expect(v.y).toBeLessThanOrEqual(-end.x - CARD_PAD_M + 1e-9);
  });

  it("holds every built-in assignment for every offensive player, and wide alignments and notes", () => {
    for (const r of ROUTES.filter((x) => x.side === "offense" && x.kind !== "motion")) {
      let d = base();
      for (const p of d.players.filter((q) => q.side === "offense")) d = setAssignment(d, p.id, r.id);
      const v = cardViewFor(d);
      for (const a of d.actions) for (const pt of a.points) expect(inside(v, pt), `${r.id} ${a.id}`).toBe(true);
    }
    let d = base();
    const z = by(d, "Z");
    d = { ...d, players: d.players.map((p) => (p.id === z.id ? { ...p, y: 25 * YARD_M } : p)), notesOnField: [{ id: "n1", x: 40 * YARD_M, y: -22 * YARD_M, text: "Far" }] };
    const v = cardViewFor(d);
    expect(inside(v, { x: z.x, y: 25 * YARD_M })).toBe(true);
    expect(inside(v, d.notesOnField[0]!)).toBe(true);
    // The scale is unchanged: the view grows, it does not stretch.
    expect(v.w).toBeGreaterThan(40 * YARD_M);
  });

  it("the default card is 31 yd tall, so a deep plan makes it taller, not narrower", () => {
    const d = setAssignment(base(), by(base(), "X").id, "go");
    expect(cardViewFor(d).h).toBeGreaterThan(31 * YARD_M);
    expect(cardViewFor(d).w).toBeCloseTo(40 * YARD_M, 9);
  });
});

describe("hash marks follow the ball (P08-R01 #56)", () => {
  it("left, middle and right hash give different guides, with the ball on its hash", () => {
    const l = cardGuides("left");
    const m = cardGuides("middle");
    const r = cardGuides("right");
    expect(l.hashes[0]).toBe(0);
    expect(r.hashes[1]).toBe(0);
    expect(m.hashes[0]).toBeCloseTo(-(HASH_Y_M.middle - HASH_Y_M.left), 9);
    expect(m.hashes[1]).toBeCloseTo(HASH_Y_M.right - HASH_Y_M.middle, 9);
    expect(l.hashes[1]).toBeCloseTo(HASH_Y_M.right - HASH_Y_M.left, 9);
    expect(l.sidelines[0]).toBeCloseTo(-HASH_Y_M.left, 9);
    expect(r.sidelines[1]).toBeCloseTo(FIELD_WIDTH_M - HASH_Y_M.right, 9);
    expect(l).not.toEqual(r);
  });

  it("flipping the play mirrors the guides with it", () => {
    const d = { ...base(), hash: "left" as const };
    const f = mirrorPlay(d);
    const a = cardGuides(d.hash);
    const b = cardGuides(f.hash);
    expect(b.hashes[0]).toBeCloseTo(-a.hashes[1], 9);
    expect(b.hashes[1]).toBeCloseTo(-a.hashes[0], 9);
    expect(b.sidelines[0]).toBeCloseTo(-a.sidelines[1], 9);
  });

  it("yard lines every 5 yd cover a grown view", () => {
    expect(cardYardLines({ x: 0, y: -22 * YARD_M, w: 1, h: 31 * YARD_M })).toEqual([-5, 5, 10, 15, 20]);
    expect(cardYardLines({ x: 0, y: -40 * YARD_M, w: 1, h: 52 * YARD_M })).toEqual([-10, -5, 5, 10, 15, 20, 25, 30, 35, 40]);
  });
});

describe("print layout (P08-R01 #57)", () => {
  it("short notes print on the card's page", () => {
    const d = { ...base(), notes: "Read the safety." };
    expect(printLayout(d)).toEqual({ legendLines: 0, notesLines: 2, notesOnNextPage: false });
    expect(printTip(d)).toBe("Print the play card, black on white, on one page");
  });

  it("the longest coaching note, with line breaks, continues on the next page and the tip says so", () => {
    const line = "Coaching point about the read and the leverage of the safety.";
    let notes = "";
    while ((notes + line + "\n").length <= PLAY_LIMITS.notesChars) notes += line + "\n";
    const d = { ...base(), notes };
    const l = printLayout(d);
    expect(l.notesLines).toBeGreaterThan(PRINT_LINES_FIRST_PAGE);
    expect(l.notesOnNextPage).toBe(true);
    expect(printTip(d)).toMatch(/continue on the next page/);
  });

  it("every field note has a legend line, and full field notes push long coaching notes over", () => {
    const text = "x".repeat(PLAY_LIMITS.noteChars);
    const notesOnField = Array.from({ length: PLAY_LIMITS.notesOnField }, (_, i) => ({ id: `n${i}`, x: i, y: 0, text }));
    const d = { ...base(), notesOnField, notes: "One line." };
    const l = printLayout(d);
    expect(l.legendLines).toBe(PLAY_LIMITS.notesOnField);
    expect(l.notesOnNextPage).toBe(true);
    expect(printLayout({ ...d, notes: "" }).notesOnNextPage).toBe(false);
  });

  it("routePoints is the shape the card holds", () => {
    // Guard: the Post shape still ends near 30 yd downfield (the case in #56).
    const post = ROUTES.find((r) => r.id === "post")!;
    expect(routePoints(post, { x: 0, y: 5 }).at(-1)!.x).toBeCloseTo(30 * YARD_M, 1);
  });
});
