import { FIELD_WIDTH_M, YARD_M } from "@kinetics/field";
import { describe, expect, it } from "vitest";
import {
  FORMATIONS,
  HASH_Y_M,
  PLAY_LIMITS,
  ROUTES,
  actionFromTemplate,
  actionStart,
  mirrorPlay,
  newPlay,
  nextId,
  pathLength,
  placePoint,
  playTiming,
  pointAlong,
  positionsAt,
  normalizePlay,
  removePlayer,
  repairNoteIds,
  roundPlay,
  routePoints,
  unplacePoint,
  validatePlay,
  type PlayDoc,
} from "./index";

const route = (id: string) => ROUTES.find((r) => r.id === id)!;

function sample(): PlayDoc {
  const d = newPlay("Test", "gun-2x2", "d-43");
  const z = d.players.find((p) => p.label === "Z")!;
  d.actions.push(actionFromTemplate(d, z.id, route("go"), z));
  return d;
}

describe("play document", () => {
  it("formations give 11 players with unique ids on the right side of the ball", () => {
    for (const f of FORMATIONS) {
      expect(f.spots).toHaveLength(11);
      const d = newPlay("x", f.side === "offense" ? f.id : null, f.side === "defense" ? f.id : null);
      expect(d.players).toHaveLength(11);
      expect(new Set(d.players.map((p) => p.id)).size).toBe(11);
      for (const p of d.players) expect(f.side === "offense" ? p.x < 0 : p.x > 0).toBe(true);
      expect(validatePlay(d)).toEqual([]);
    }
  });

  it("offense and defense together: 22 players, formation names joined", () => {
    const d = newPlay("x", "i-form", "d-34");
    expect(d.players).toHaveLength(22);
    expect(d.formation).toBe("I formation vs 3-4");
    expect(validatePlay(d)).toEqual([]);
  });

  it("validation reports every problem", () => {
    const d = sample();
    expect(validatePlay(d)).toEqual([]);
    const bad = JSON.parse(JSON.stringify(d)) as unknown as Record<string, unknown> & PlayDoc;
    bad.name = "";
    bad.players[0]!.x = 1000;
    bad.players[1]!.id = bad.players[0]!.id;
    bad.actions[0]!.speedMps = 0;
    bad.actions.push({ ...bad.actions[0]!, id: "zz", playerId: "nobody" });
    const problems = validatePlay(bad);
    expect(problems.some((p) => p.startsWith("name"))).toBe(true);
    expect(problems.some((p) => p.includes("outside the play area"))).toBe(true);
    expect(problems.some((p) => p.includes("used twice"))).toBe(true);
    expect(problems.some((p) => p.includes("planned speed"))).toBe(true);
    expect(problems.some((p) => p.includes("playerId"))).toBe(true);
    expect(validatePlay(null)).toEqual(["The play is not an object."]);
  });

  it("more than 11 on a side is refused", () => {
    const d = newPlay("x", "gun-2x2");
    d.players.push({ id: "extra", side: "offense", label: "Q", x: -3, y: 0 });
    expect(validatePlay(d)).toContain(`At most ${PLAY_LIMITS.playersPerSide} players per side.`);
  });

  it("a motion after a route of the same player is refused", () => {
    const d = sample();
    const z = d.players.find((p) => p.label === "Z")!;
    d.actions.push({ id: "m9", playerId: z.id, kind: "motion", points: [{ x: -2, y: 0 }], speedMps: 3, delayS: 0 });
    expect(validatePlay(d).some((p) => p.includes("motion must come before"))).toBe(true);
  });

  it("nextId skips ids in use", () => {
    const d = sample();
    expect(nextId(d, "o")).toBe("o12");
    expect(nextId(d, "a")).toBe("a2");
  });

  it("mirror flips across and swaps the hash; twice is the original", () => {
    const d = sample();
    d.hash = "left";
    const m = mirrorPlay(d);
    expect(m.hash).toBe("right");
    expect(m.players[0]!.y).toBeCloseTo(-d.players[0]!.y);
    expect(m.actions[0]!.points[0]!.y).toBeCloseTo(-d.actions[0]!.points[0]!.y);
    expect(mirrorPlay(m)).toEqual(d);
  });

  it("removing a player removes their actions", () => {
    const d = sample();
    const z = d.actions[0]!.playerId;
    const r = removePlayer(d, z);
    expect(r.players.some((p) => p.id === z)).toBe(false);
    expect(r.actions).toHaveLength(0);
  });

  it("roundPlay keeps centimetres", () => {
    const d = sample();
    d.players[0]!.x = -0.914_44;
    expect(roundPlay(d).players[0]!.x).toBe(-0.91);
  });

  it("boundary coordinates stay valid after normalization, and normalizing twice changes nothing (#60)", () => {
    const L = PLAY_LIMITS;
    for (const y of [L.maxAbsY, -L.maxAbsY]) {
      for (const x of [L.minX, L.maxX]) {
        const d = sample();
        d.players[0]!.x = x;
        d.players[0]!.y = y;
        d.actions[0]!.points = [{ x, y }];
        d.notesOnField = [{ id: "n1", x, y, text: "edge" }];
        expect(validatePlay(d)).toEqual([]);
        const once = normalizePlay(d);
        expect(validatePlay(once)).toEqual([]);
        expect(normalizePlay(once)).toEqual(once);
        expect(JSON.parse(JSON.stringify(once))).toEqual(once);
      }
    }
    // Stored by the earlier code: 48.768 m was saved as 48.77 m; it must remain editable.
    const legacy = sample();
    legacy.players[0]!.y = 48.77;
    legacy.notesOnField = [{ id: "n1", x: 0, y: -48.77, text: "old" }];
    expect(validatePlay(legacy)).toEqual([]);
    // Genuinely outside: beyond the limit taken outward to the next centimetre.
    for (const bad of [{ x: 0, y: 48.78 }, { x: 0, y: -48.78 }, { x: 54.88, y: 0 }, { x: L.minX - 0.01, y: 0 }, { x: 0, y: 48.775 }, { x: 0, y: 60 }]) {
      const d = sample();
      d.players[0]!.x = bad.x;
      d.players[0]!.y = bad.y;
      expect(validatePlay(d)).toEqual(["players[0]: outside the play area."]);
      const r = sample();
      r.actions[0]!.points = [bad];
      expect(validatePlay(r)).toEqual(["actions[0].points[0]: outside the play area."]);
      const n = sample();
      n.notesOnField = [{ id: "n1", ...bad, text: "x" }];
      expect(validatePlay(n)).toEqual(["notesOnField[0]: outside the play area."]);
    }
  });

  it("duplicate note ids are refused, and stored duplicates are repaired without losing notes (#61)", () => {
    const d = sample();
    d.notesOnField = [
      { id: "n1", x: 1, y: 2, text: "first" },
      { id: "n1", x: 3, y: 4, text: "second" },
      { id: "n2", x: 5, y: 6, text: "third" },
      { id: "n2", x: 7, y: 8, text: "fourth" },
    ];
    expect(validatePlay(d)).toEqual([
      "notesOnField[1]: id n1 is already used by notesOnField[0]; give each note its own id.",
      "notesOnField[3]: id n2 is already used by notesOnField[2]; give each note its own id.",
    ]);
    const fixed = repairNoteIds(d);
    expect(validatePlay(fixed)).toEqual([]);
    expect(fixed.notesOnField.map((n) => [n.x, n.y, n.text])).toEqual(d.notesOnField.map((n) => [n.x, n.y, n.text]));
    expect(fixed.notesOnField.map((n) => n.id)).toEqual(["n1", "n3", "n2", "n4"]);
    expect(repairNoteIds(fixed)).toBe(fixed);
  });

  it("placement puts the ball on the hash and the line of scrimmage", () => {
    const los = 50 * YARD_M;
    expect(placePoint({ x: 0, y: 0 }, los, "middle")).toEqual({ x: los, y: FIELD_WIDTH_M / 2 });
    expect(placePoint({ x: 1, y: -2 }, los, "left")).toEqual({ x: los + 1, y: HASH_Y_M.left - 2 });
    const p = { x: 3.2, y: 7.5 };
    const back = unplacePoint(placePoint(p, los, "right"), los, "right");
    expect(back.x).toBeCloseTo(p.x);
    expect(back.y).toBeCloseTo(p.y);
  });
});

describe("route templates", () => {
  it("outside is toward the player's own sideline", () => {
    const left = routePoints(route("out"), { x: -1, y: -10 });
    const right = routePoints(route("out"), { x: -1, y: 10 });
    expect(left[1]!.y).toBeLessThan(left[0]!.y);
    expect(right[1]!.y).toBeGreaterThan(right[0]!.y);
    expect(right[0]!.x).toBeCloseTo(-1 + 10 * YARD_M);
  });

  it("a slant breaks inside; a defensive rush goes toward the offense", () => {
    const s = routePoints(route("slant"), { x: -1, y: 15 });
    expect(s[1]!.y).toBeLessThan(15);
    const r = routePoints(route("rush"), { x: 1, y: 2 });
    expect(r[0]!.x).toBeLessThan(1);
  });

  it("every template stays in the play area from typical alignments", () => {
    for (const f of FORMATIONS)
      for (const p of newPlay("x", f.side === "offense" ? f.id : null, f.side === "defense" ? f.id : null).players)
        for (const t of ROUTES.filter((r) => r.side === f.side)) {
          const d = newPlay("x", null);
          d.players.push(p);
          d.actions.push(actionFromTemplate(d, p.id, t, p));
          expect(validatePlay(d)).toEqual([]);
        }
  });
});

describe("timing", () => {
  it("path length and point along", () => {
    const path = [{ x: 0, y: 0 }, { x: 3, y: 0 }, { x: 3, y: 4 }];
    expect(pathLength(path)).toBe(7);
    expect(pointAlong(path, 5)).toEqual({ x: 3, y: 2 });
    expect(pointAlong(path, -1)).toEqual({ x: 0, y: 0 });
    expect(pointAlong(path, 99)).toEqual({ x: 3, y: 4 });
  });

  it("a route starts at the snap and lasts length / planned speed, after its delay", () => {
    const d = newPlay("x", null);
    d.players.push({ id: "p1", side: "offense", label: "Z", x: 0, y: 0 });
    d.actions.push({ id: "a1", playerId: "p1", kind: "route", points: [{ x: 12, y: 0 }], speedMps: 6, delayS: 0.5 });
    const t = playTiming(d);
    expect(t.actions[0]).toMatchObject({ waitS: 0, startS: 0.5, endS: 2.5, lengthM: 12 });
    expect(t.startS).toBe(0);
    expect(t.endS).toBe(2.5);
    expect(positionsAt(d, t, 0.5).get("p1")).toEqual({ x: 0, y: 0 });
    expect(positionsAt(d, t, 1.5).get("p1")!.x).toBeCloseTo(6);
    expect(positionsAt(d, t, 9).get("p1")).toEqual({ x: 12, y: 0 });
  });

  it("motions end at the snap; the route then starts where the motion ended", () => {
    const d = newPlay("x", null);
    d.players.push({ id: "p1", side: "offense", label: "H", x: -1, y: -9 });
    d.actions.push({ id: "m1", playerId: "p1", kind: "motion", points: [{ x: -1, y: 0 }], speedMps: 3, delayS: 0 });
    d.actions.push({ id: "a1", playerId: "p1", kind: "route", points: [{ x: 5, y: 0 }], speedMps: 6, delayS: 0 });
    const t = playTiming(d);
    const [m, r] = t.actions;
    expect(m!.startS).toBe(-3);
    expect(m!.endS).toBe(0);
    expect(r!.path[0]).toEqual({ x: -1, y: 0 });
    expect(r!.endS).toBe(1);
    expect(t.startS).toBe(-3);
    expect(positionsAt(d, t, -4).get("p1")).toEqual({ x: -1, y: -9 });
    expect(positionsAt(d, t, -1.5).get("p1")!.y).toBeCloseTo(-4.5);
    expect(positionsAt(d, t, 0).get("p1")).toEqual({ x: -1, y: 0 });
    expect(actionStart(d, "a1")).toEqual({ x: -1, y: 0 });
    expect(actionStart(d, "m1")).toEqual({ x: -1, y: -9 });
  });

  it("two routes of one player run one after another", () => {
    const d = newPlay("x", null);
    d.players.push({ id: "p1", side: "offense", label: "RB", x: 0, y: 0 });
    d.actions.push({ id: "a1", playerId: "p1", kind: "block", points: [{ x: 0, y: 2 }], speedMps: 2, delayS: 0 });
    d.actions.push({ id: "a2", playerId: "p1", kind: "route", points: [{ x: 6, y: 2 }], speedMps: 6, delayS: 1 });
    const t = playTiming(d);
    expect(t.actions[1]).toMatchObject({ waitS: 1, startS: 2, endS: 3 });
    expect(positionsAt(d, t, 1.5).get("p1")).toEqual({ x: 0, y: 2 });
  });

  it("players without actions stay at their alignment", () => {
    const d = sample();
    const t = playTiming(d);
    const pos = positionsAt(d, t, t.endS);
    const qb = d.players.find((p) => p.label === "QB")!;
    expect(pos.get(qb.id)).toEqual({ x: qb.x, y: qb.y });
  });
});
