import { describe, expect, it } from "vitest";
import { YARD_M } from "@kinetics/field";
import { newPlay, playTiming, positionsAt, routePoints, ROUTES, type PlayDoc, type PlayPoint } from "@kinetics/playbook";
import type { StoredSample } from "@kinetics/telemetry";
import {
  attributeStarts,
  buildTrack,
  compareExecution,
  devicesAt,
  distanceToPath,
  findSnaps,
  fitPlacement,
  hungarian,
  localAccuracy,
  sideOfTeam,
  snapStartCheck,
  startsOf,
  suggestAssignments,
  toField,
  type AttackDir,
  type Track,
} from "./execution";
import { T0, gauss, rng } from "./test-helpers";

/** Gun 2×2 with X go, Z slant, H out, Y hitch and the line pass-setting (blocks). */
function play(): PlayDoc {
  const doc = newPlay("Test", "gun-2x2");
  const route = (label: string, id: string) => {
    const p = doc.players.find((x) => x.label === label)!;
    const t = ROUTES.find((r) => r.id === id)!;
    doc.actions.push({ id: `a${doc.actions.length}`, playerId: p.id, kind: t.kind, points: routePoints(t, p), speedMps: 6, delayS: 0 });
  };
  route("X", "go");
  route("Z", "slant");
  route("H", "out");
  route("Y", "hitch");
  return doc;
}

interface Deviation {
  /** Extra delay before every action, s. */
  lateS?: number;
  /** Moves every point (after the start) of the player's actions by this, in play metres. */
  shift?: PlayPoint;
}

/**
 * Stored samples of drawn players executing `doc` at a spot and direction, at `hz`, standing
 * still from `beforeS` before the snap; the snaps are at `snapsS` (s from T0), one rep each.
 */
function record(
  doc: PlayDoc,
  o: { spot: PlayPoint; dir: AttackDir; snapsS: number[]; hz?: number; noiseM?: number; hAcc?: number | null; dev?: Record<string, Deviation>; seed?: number },
): Map<string, StoredSample[]> {
  const hz = o.hz ?? 10;
  const out = new Map<string, StoredSample[]>();
  const r = rng(o.seed ?? 3);
  for (const pl of doc.players) {
    const dv = o.dev?.[pl.label] ?? {};
    // A deviated copy of the drawing for this player.
    const mine: PlayDoc = {
      ...doc,
      actions: doc.actions
        .filter((a) => a.playerId === pl.id)
        .map((a) => ({
          ...a,
          delayS: a.delayS + (dv.lateS ?? 0),
          points: a.points.map((q) => ({ x: q.x + (dv.shift?.x ?? 0), y: q.y + (dv.shift?.y ?? 0) })),
        })),
    };
    const timing = playTiming(mine);
    const at = (t: number) => toField(positionsAt(mine, timing, t).get(pl.id)!, o);
    const where = (s: number): PlayPoint => {
      // The rep whose snap is next (or the last); between reps the player walks back to the
      // alignment over 25 s, starting 5 s after the previous rep's end, and stands for the last 10 s.
      const k = o.snapsS.findIndex((x) => x + timing.endS + 5 >= s);
      const snap = o.snapsS[k === -1 ? o.snapsS.length - 1 : k]!;
      const prev = k > 0 ? o.snapsS[k - 1]! : null;
      if (prev !== null && s < snap - 10) {
        const from = at(timing.endS);
        const to = at(timing.startS - 0.5);
        const f = Math.max(0, Math.min(1, (s - (prev + timing.endS + 5)) / 25));
        return { x: from.x + (to.x - from.x) * f, y: from.y + (to.y - from.y) * f };
      }
      return at(Math.max(timing.startS - 0.5, Math.min(s - snap, timing.endS + 5)));
    };
    const samples: StoredSample[] = [];
    const end = o.snapsS[o.snapsS.length - 1]! + 20;
    for (let i = 0; i * (1 / hz) <= end; i++) {
      const s = i / hz;
      const a = where(s - 0.05);
      const b = where(s + 0.05);
      const p = where(s);
      const n = o.noiseM ?? 0;
      samples.push({
        seq: i,
        t: new Date(T0 + Math.round(s * 1000)).toISOString(),
        x: p.x + gauss(r) * n,
        y: p.y + gauss(r) * n,
        hAcc: o.hAcc === undefined ? 2 : o.hAcc,
        speed: Math.hypot(b.x - a.x, b.y - a.y) / 0.1 + Math.abs(gauss(r)) * 0.1,
        hr: null,
        hrSource: null,
      } as StoredSample);
    }
    out.set(`dev-${pl.label}`, samples);
  }
  return out;
}

const tracksOf = (m: Map<string, StoredSample[]>) => [...m].map(([id, s]) => buildTrack(id, s));
const assignAll = (doc: PlayDoc) => doc.players.map((p) => ({ playerId: p.id, deviceId: `dev-${p.label}` }));
const spot = { x: 40, y: 20 };

describe("hungarian", () => {
  it("finds the minimum-cost assignment", () => {
    expect(hungarian([[4, 1, 3], [2, 0, 5], [3, 2, 2]])).toEqual([1, 0, 2]);
    // Rectangular: 2 rows, 3 columns.
    expect(hungarian([[10, 1, 10], [1, 10, 10]])).toEqual([1, 0]);
    expect(hungarian([])).toEqual([]);
  });
});

describe("tracks", () => {
  it("leaves out positions worse than the gate and reports median accuracy", () => {
    const s = record(play(), { spot, dir: 1, snapsS: [10], hAcc: 12 });
    const tr = buildTrack("x", s.get("dev-QB")!);
    expect(tr.pos).toHaveLength(0);
    expect(tr.lowAccuracy).toBeGreaterThan(0);
    const ok = buildTrack("x", record(play(), { spot, dir: 1, snapsS: [10], hAcc: 3 }).get("dev-QB")!);
    expect(ok.medianAccM).toBe(3);
    expect(ok.intervalS).toBeCloseTo(0.1, 5);
    const unknown = buildTrack("x", record(play(), { spot, dir: 1, snapsS: [10], hAcc: null }).get("dev-QB")!);
    expect(unknown.medianAccM).toBeNull();
  });

  it("finds when a standing athlete starts moving", () => {
    const tr = tracksOf(record(play(), { spot, dir: 1, snapsS: [10] })).find((t) => t.deviceId === "dev-X")!;
    const st = startsOf(tr, T0, T0 + 30_000);
    expect(st).toHaveLength(1);
    expect(Math.abs(st[0]! - (T0 + 10_000))).toBeLessThanOrEqual(150);
  });
});

describe("findSnaps", () => {
  it("suggests each rep's snap from the group starting together", () => {
    const doc = play();
    // The line stands still in this drawing (no blocks drawn), so 5 of 11 move: lower the share.
    const tracks = tracksOf(record(doc, { spot, dir: 1, snapsS: [12, 60], noiseM: 0.2 }));
    const movers = tracks.filter((t) => ["dev-X", "dev-Z", "dev-H", "dev-Y"].includes(t.deviceId));
    const snaps = findSnaps(movers, T0, T0 + 80_000);
    expect(snaps.map((s) => Math.round((s.t - T0) / 100) / 10)).toEqual([expect.closeTo(12, 0), expect.closeTo(60, 0)]);
    for (const s of snaps) expect(s.started).toBe(4);
    for (const [i, at] of [12, 60].entries()) expect(Math.abs(snaps[i]!.t - (T0 + at * 1000))).toBeLessThanOrEqual(200);
    // Everyone (the line stands): 4 of 11 is below the 60 % share.
    expect(findSnaps(tracks, T0, T0 + 80_000)).toEqual([]);
  });

  it("keeps the start of most athletes when a smaller group started a few seconds earlier (a huddle breaking)", () => {
    // Devices 0–1 jog off at 10 s; devices 2–5 start at 13.5 s (the snap). 10 Hz, standing before.
    const track = (id: string, startS: number) =>
      buildTrack(
        id,
        Array.from({ length: 300 }, (_, k) => {
          const tS = k / 10;
          const moving = tS > startS;
          return { seq: k, t: new Date(T0 + k * 100).toISOString(), x: moving ? (tS - startS) * 4 : 0, y: 0, hAcc: 1, speed: moving ? 4 : 0 } as never;
        }),
      );
    const tracks = [track("a", 10), track("b", 10), ...["c", "d", "e", "f"].map((id) => track(id, 13.5))];
    const snaps = findSnaps(tracks, T0, T0 + 30_000, { minStarted: 2 });
    expect(snaps).toHaveLength(1);
    expect(snaps[0]!.started).toBe(4);
    expect(Math.abs(snaps[0]!.t - (T0 + 13_500))).toBeLessThanOrEqual(100);
  });

  it("does not take one athlete's start for a snap", () => {
    const tracks = tracksOf(record(play(), { spot, dir: 1, snapsS: [12] })).filter((t) => ["dev-X", "dev-QB", "dev-RB"].includes(t.deviceId));
    expect(findSnaps(tracks, T0, T0 + 40_000)).toEqual([]);
  });
});

describe("fitPlacement", () => {
  it.each([1, -1] as const)("recovers the spot and the direction (dir %i)", (dir) => {
    const doc = play();
    const tracks = tracksOf(record(doc, { spot, dir, snapsS: [12], noiseM: 0.3 }));
    const fit = fitPlacement(doc, tracks, assignAll(doc), T0 + 12_000)!;
    expect(fit.dir).toBe(dir);
    expect(fit.dirFrom).toBe("movement");
    expect(Math.hypot(fit.spot.x - spot.x, fit.spot.y - spot.y)).toBeLessThan(0.4);
    expect(fit.used).toBe(11);
    expect(fit.uncertaintyM).toBeCloseTo(2 / Math.sqrt(11), 5);
  });

  it("is null without positions at the snap", () => {
    const doc = play();
    expect(fitPlacement(doc, [], assignAll(doc), T0)).toBeNull();
  });
});

describe("suggestAssignments", () => {
  it("matches devices to drawn players without labels", () => {
    const doc = play();
    const rec = record(doc, { spot, dir: -1, snapsS: [12], noiseM: 0.3 });
    // Anonymous device ids, in a shuffled order, and two bystanders far away.
    const map = new Map<string, string>();
    const tracks: Track[] = [];
    [...rec.keys()].reverse().forEach((k, i) => {
      map.set(`anon-${i}`, k);
      tracks.push(buildTrack(`anon-${i}`, rec.get(k)!));
    });
    const far = record(doc, { spot: { x: 90, y: 5 }, dir: 1, snapsS: [12] });
    tracks.push(buildTrack("bystander-1", far.get("dev-QB")!), buildTrack("bystander-2", far.get("dev-X")!));
    const s = suggestAssignments(doc, tracks, T0 + 12_000)!;
    expect(s.dir).toBe(-1);
    expect(Math.hypot(s.spot.x - spot.x, s.spot.y - spot.y)).toBeLessThan(0.5);
    expect(s.assignments).toHaveLength(11);
    for (const a of s.assignments) {
      const label = doc.players.find((p) => p.id === a.playerId)!.label;
      expect(map.get(a.deviceId)).toBe(`dev-${label}`);
    }
  });
});

describe("compareExecution", () => {
  const doc = play();
  const snapMs = T0 + 12_000;
  const rep = (dir: AttackDir) => ({ snapMs, spot, dir, assignments: assignAll(doc), spotSource: "coach" as const });

  it("finds no difference when the drawing is run as drawn", () => {
    const tracks = tracksOf(record(doc, { spot, dir: -1, snapsS: [12] }));
    const c = compareExecution(doc, tracks, rep(-1));
    const x = c.players.find((p) => p.label === "X")!;
    expect(x.status).toBe("compared");
    expect(x.alignment.distanceM).toBeCloseTo(0, 6);
    expect(x.actions).toHaveLength(1);
    const a = x.actions[0]!;
    expect(a.pathMedianM).toBeLessThan(0.01);
    expect(a.pathP90M).toBeLessThan(0.01);
    expect(Math.abs(a.startedS!)).toBeLessThanOrEqual(0.15);
    for (const p of a.points) {
      expect(p.reached).toBe(true);
      expect(p.closestM).toBeLessThan(0.7);
      expect(Math.abs(p.closestS! - p.plannedS)).toBeLessThanOrEqual(0.11);
    }
    // Coach-placed spot: the possible error is the device's accuracy alone.
    expect(x.uncertaintyM).toBe(2);
    expect(c.spotUncertaintyM).toBeNull();
    // The line has no drawn actions: compared at the alignment only.
    expect(c.players.find((p) => p.label === "C")!.actions).toEqual([]);
  });

  it("reports a late start, and where the athlete was when closest to each drawn point, in play terms", () => {
    for (const dir of [1, -1] as const) {
      const shift = { x: -2 * YARD_M, y: 1 * YARD_M };
      const tracks = tracksOf(record(doc, { spot, dir, snapsS: [12], dev: { Z: { lateS: 0.5, shift }, X: { shift } } }));
      const c = compareExecution(doc, tracks, rep(dir));
      // X ran the go two yards short and a yard to the offense's right: the end point shows it.
      const end = c.players.find((p) => p.label === "X")!.actions[0]!.points.at(-1)!;
      expect(end.alongM).toBeCloseTo(-2 * YARD_M, 6);
      expect(end.acrossM).toBeCloseTo(1 * YARD_M, 6);
      expect(end.closestM).toBeCloseTo(Math.hypot(2, 1) * YARD_M, 6);
      // Z started half a second late; the closest approach to the drawn break is short of it.
      const a = c.players.find((p) => p.label === "Z")!.actions[0]!;
      expect(Math.abs(a.startedS! - 0.5)).toBeLessThanOrEqual(0.15);
      const brk = a.points[0]!;
      expect(brk.reached).toBe(true);
      expect(brk.closestM!).toBeLessThan(Math.hypot(2, 1) * YARD_M);
      expect(brk.alongM!).toBeLessThan(0);
      expect(brk.closestS! - brk.plannedS).toBeGreaterThan(0.1);
      expect(a.pathMedianM).toBeGreaterThan(0.5);
    }
  });

  it("does not compare a player without a device or with poor accuracy, and never invents positions", () => {
    const tracks = tracksOf(record(doc, { spot, dir: 1, snapsS: [12] }));
    const poor = buildTrack("dev-X", record(doc, { spot, dir: 1, snapsS: [12], hAcc: 7 }).get("dev-X")!);
    const r = { ...rep(1), assignments: assignAll(doc).filter((a) => a.deviceId !== "dev-Z") };
    const c = compareExecution(doc, [...tracks.filter((t) => t.deviceId !== "dev-X"), poor], r);
    const z = c.players.find((p) => p.label === "Z")!;
    expect(z.status).toBe("untracked");
    expect(z.recorded).toEqual([]);
    expect(z.alignment.recorded).toBeNull();
    const x = c.players.find((p) => p.label === "X")!;
    expect(x.status).toBe("accuracy");
    expect(x.actions).toEqual([]);
    expect(x.recorded.length).toBeGreaterThan(0);
    // A device with no samples in the window.
    const empty = compareExecution(doc, [buildTrack("dev-QB", [])], rep(1)).players.find((p) => p.label === "QB")!;
    expect(empty.status).toBe("no-data");
  });

  it("adds the fitted spot's possible error to every distance", () => {
    const tracks = tracksOf(record(doc, { spot, dir: 1, snapsS: [12] }));
    const c = compareExecution(doc, tracks, { ...rep(1), spotSource: "fitted" }, { spotUncertaintyM: 0.6 });
    expect(c.players.find((p) => p.label === "X")!.uncertaintyM).toBeCloseTo(2.6, 9);
    expect(c.spotUncertaintyM).toBe(0.6);
  });
});

describe("geometry", () => {
  it("measures the distance to a path", () => {
    const path = [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }];
    expect(distanceToPath({ x: 5, y: 2 }, path)).toBe(2);
    expect(distanceToPath({ x: 12, y: 5 }, path)).toBe(2);
    expect(distanceToPath({ x: -3, y: -4 }, path)).toBe(5);
  });
});

// ---------------------------------------------------------------------------------------------
// Audit regressions (P08-R01)

/** A play with the given players (play frame, metres) and routes. */
function smallPlay(players: { label: string; side: "offense" | "defense"; x: number; y: number }[], routes: { label: string; points: PlayPoint[] }[] = []): PlayDoc {
  const doc = newPlay("Audit", null);
  players.forEach((p, i) => doc.players.push({ id: `p${i}`, side: p.side, label: p.label, x: p.x, y: p.y }));
  routes.forEach((r, i) => doc.actions.push({ id: `r${i}`, playerId: doc.players.find((p) => p.label === r.label)!.id, kind: "route", points: r.points, speedMps: 6, delayS: 0 }));
  return doc;
}
/** Samples (s from T0, field x, y, hAcc; speed 0 unless given). */
const fixes = (pts: { s: number; x: number; y: number; hAcc: number | null; v?: number }[]): StoredSample[] =>
  pts.map((p, i) => ({ seq: i, t: new Date(T0 + Math.round(p.s * 1000)).toISOString(), x: p.x, y: p.y, hAcc: p.hAcc, speed: p.v ?? 0, hr: null, hrSource: null }) as StoredSample);
const standing = (x: number, y: number, fromS: number, toS: number, hAcc: number | null, hz = 10) =>
  Array.from({ length: Math.round((toS - fromS) * hz) + 1 }, (_, k) => ({ s: fromS + k / hz, x, y, hAcc }));

describe("#66 the accuracy gate uses the rep's own positions", () => {
  // A stationary drawing; the ball placed by hand at (30, 20); the snap at T0 + 10 s.
  const doc = smallPlay([{ label: "QB", side: "offense", x: 0, y: 0 }]);
  const snapMs = T0 + 10_000;
  const rep = { snapMs, spot: { x: 30, y: 20 }, dir: 1 as AttackDir, assignments: [{ playerId: "p0", deviceId: "d" }], spotSource: "coach" as const };
  const qb = (inAcc: number | null, padAcc: number | null) =>
    buildTrack("d", fixes([...standing(30, 20, 6.5, 8.4, padAcc), ...standing(30, 20, 10, 10.7, inAcc)]));

  it("8 m (or unknown) in the window with good padding withholds; good in the window with poor padding compares", () => {
    const poorIn = compareExecution(doc, [qb(8, 1)], rep).players[0]!;
    expect(poorIn).toMatchObject({ status: "accuracy", medianAccM: 8, uncertaintyM: null });
    expect(compareExecution(doc, [qb(null, 1)], rep).players[0]).toMatchObject({ status: "accuracy", medianAccM: null });
    const goodIn = compareExecution(doc, [qb(1, 8)], rep).players[0]!;
    expect(goodIn).toMatchObject({ status: "compared", medianAccM: 1, uncertaintyM: 1 });
  });

  it("the 5 m limit is inclusive", () => {
    expect(compareExecution(doc, [qb(5, 1)], rep).players[0]).toMatchObject({ status: "compared", uncertaintyM: 5 });
    expect(compareExecution(doc, [qb(5.01, 1)], rep).players[0]!.status).toBe("accuracy");
  });

  it("changing only context samples changes neither cadence, uncertainty nor status", () => {
    const a = compareExecution(doc, [buildTrack("d", fixes([...standing(30, 20, 6.5, 8.4, 1, 10), ...standing(30, 20, 10, 10.7, 2)]))], rep).players[0]!;
    const b = compareExecution(doc, [buildTrack("d", fixes([...standing(30, 20, 6.5, 8.4, 9, 2), ...standing(30, 20, 10, 10.7, 2)]))], rep).players[0]!;
    expect(b).toEqual(a);
    expect(a.intervalS).toBeCloseTo(0.1, 9);
    expect(localAccuracy(buildTrack("d", fixes(standing(30, 20, 10, 10.7, 2))), snapMs - 1000, snapMs + 3000)).toEqual({ medianAccM: 2, intervalS: expect.closeTo(0.1, 9), n: 8 });
  });
});

describe("#67 an unknown fitted-spot error is never treated as zero", () => {
  const doc = smallPlay([{ label: "X", side: "offense", x: 0, y: 5 }], [{ label: "X", points: [{ x: 10, y: 5 }] }]);
  const snapMs = T0 + 10_000;
  // No accuracy at the snap; 1 m at +0.1, +0.2 and +0.3 s.
  const track = buildTrack("d", fixes([{ s: 10, x: 30, y: 25, hAcc: null }, ...[0.1, 0.2, 0.3].map((d) => ({ s: 10 + d, x: 30 + d * 6, y: 25, hAcc: 1, v: 6 }))]));
  const assignments = [{ playerId: "p0", deviceId: "d" }];

  it("a fit with a device missing snap accuracy has no error estimate, and the comparison is withheld", () => {
    const fit = fitPlacement(doc, [track], assignments, snapMs)!;
    expect(fit.uncertaintyM).toBeNull();
    const c = compareExecution(doc, [track], { snapMs, spot: fit.spot, dir: fit.dir, assignments, spotSource: "fitted" }, { spotUncertaintyM: fit.uncertaintyM });
    expect(c.spotUncertaintyUnknown).toBe(true);
    const x = c.players[0]!;
    expect(x).toMatchObject({ status: "spot", uncertaintyM: null, actions: [] });
    expect(x.alignment.distanceM).toBeNull();
  });

  it("a known fitted error still adds to the device's; a coach-placed spot keeps the device's alone", () => {
    const known = buildTrack("d", fixes([{ s: 10, x: 30, y: 25, hAcc: 1 }, ...[0.1, 0.2, 0.3].map((d) => ({ s: 10 + d, x: 30 + d * 6, y: 25, hAcc: 1, v: 6 }))]));
    const fit = fitPlacement(doc, [known], assignments, snapMs)!;
    expect(fit.uncertaintyM).toBe(1);
    const c = compareExecution(doc, [known], { snapMs, spot: fit.spot, dir: fit.dir, assignments, spotSource: "fitted" }, { spotUncertaintyM: fit.uncertaintyM });
    expect(c.spotUncertaintyUnknown).toBe(false);
    expect(c.players[0]).toMatchObject({ status: "compared", uncertaintyM: 2 });
    const coach = compareExecution(doc, [track], { snapMs, spot: { x: 30, y: 20 }, dir: 1, assignments, spotSource: "coach" });
    expect(coach.spotUncertaintyUnknown).toBe(false);
    expect(coach.players[0]).toMatchObject({ status: "compared", uncertaintyM: 1 });
  });
});

describe("#68 closest approaches stay in route order", () => {
  const snapMs = T0 + 10_000;
  // Spot at x = 30 (dir +1); the route goes to x = 40, then back to x = 33, at y = 20.
  const doc = smallPlay([{ label: "X", side: "offense", x: 0, y: 0 }], [{ label: "X", points: [{ x: 10, y: 0 }, { x: 3, y: 0 }] }]);
  const rep = { snapMs, spot: { x: 30, y: 20 }, dir: 1 as AttackDir, assignments: [{ playerId: "p0", deviceId: "d" }], spotSource: "coach" as const };
  const pointsOf = (pts: { s: number; x: number }[]) =>
    compareExecution(doc, [buildTrack("d", fixes([...standing(30, 20, 7, 10, 1), ...pts.map((p) => ({ s: 10 + p.s, x: p.x, y: 20, hAcc: 1 }))]))], rep).players[0]!.actions[0]!.points;

  it("after a missed turn, the end is not credited to an earlier fix", () => {
    const [turn, end] = pointsOf([{ s: 0.6, x: 33 }, { s: 1.5, x: 35 }]);
    expect(turn).toMatchObject({ reached: false, closestS: 1.5, closestM: 5 });
    // Nothing after +1.5 s: no evidence for the end (not a measured miss).
    expect(end).toMatchObject({ reached: false, closestM: null, closestS: null });
  });

  it("closest times strictly increase, a single fix never serves two points, and a later real return qualifies", () => {
    const [turn, end] = pointsOf([{ s: 0.6, x: 36 }, { s: 1.5, x: 40 }, { s: 2.2, x: 36 }, { s: 3, x: 33 }]);
    expect(turn).toMatchObject({ reached: true, closestS: 1.5 });
    expect(end).toMatchObject({ reached: true, closestS: 3, closestM: 0 });
    // Adjacent targets: two drawn points at almost the same place and one fix near them.
    const adj = smallPlay([{ label: "X", side: "offense", x: 0, y: 0 }], [{ label: "X", points: [{ x: 10, y: 0 }, { x: 10, y: 0.5 }] }]);
    const c = compareExecution(adj, [buildTrack("d", fixes([...standing(30, 20, 7, 10, 1), { s: 11.5, x: 40, y: 20, hAcc: 1 }]))], rep).players[0]!.actions[0]!.points;
    expect(c[0]).toMatchObject({ reached: true, closestS: 1.5 });
    expect(c[1]).toMatchObject({ closestM: null, closestS: null, reached: false });
  });

  it("sparse end-of-track data: the last point has no later fix", () => {
    const pts = pointsOf([{ s: 1.7, x: 40 }]);
    expect(pts[0]).toMatchObject({ reached: true, closestS: 1.7 });
    expect(pts[1]!.closestM).toBeNull();
  });
});

describe("#69 the snap finder shows no movement distance from unreliable evidence", () => {
  const doc = play();
  const snapMs = T0 + 12_000;
  const with_ = (acc: (label: string) => number | null) =>
    [...record(doc, { spot, dir: 1, snapsS: [12], hAcc: 2 })].map(([id, s]) => {
      const a = acc(id.slice(4));
      return buildTrack(id, s.map((x) => ({ ...x, hAcc: a })));
    });

  it("all devices above 5 m: no number, reason accuracy, every device listed as excluded", () => {
    const s = suggestAssignments(doc, with_(() => 7), snapMs)!;
    expect(s.assignments.length).toBeGreaterThan(0);
    expect(s).toMatchObject({ meanDistanceM: null, meanDistanceUncertaintyM: null, meanDistanceOf: 0, meanDistanceUnavailable: "accuracy" });
    expect(s.excluded).toHaveLength(s.assignments.length);
  });

  it("missing accuracy: no number, reason accuracy_unknown", () => {
    const s = suggestAssignments(doc, with_(() => null), snapMs)!;
    expect(s).toMatchObject({ meanDistanceM: null, meanDistanceUnavailable: "accuracy_unknown" });
  });

  it("exactly 5 m: a mean with its possible error (device accuracy plus the fitted spot's)", () => {
    const s = suggestAssignments(doc, with_(() => 5), snapMs)!;
    expect(s.meanDistanceUnavailable).toBeNull();
    expect(s.meanDistanceM!).toBeLessThan(0.1);
    expect(s.meanDistanceOf).toBe(s.assignments.length);
    expect(s.meanDistanceUncertaintyM).toBeCloseTo(5 + 5 / Math.sqrt(s.assignments.length), 9);
  });

  it("mixed devices: the mean covers the eligible ones and names the excluded", () => {
    const s = suggestAssignments(doc, with_((l) => (l === "X" || l === "Z" ? 7 : 2)), snapMs)!;
    expect(s.meanDistanceOf).toBe(s.assignments.length - 2);
    expect(s.excluded.map((e) => e.deviceId).sort()).toEqual(["dev-X", "dev-Z"]);
    expect(s.excluded.every((e) => e.reason === "accuracy")).toBe(true);
    expect(s.meanDistanceM).not.toBeNull();
  });

  it("samples far from the snap cannot change the gate or the reported distance", () => {
    const near = with_(() => 2);
    const padded = near.map((t) => ({ ...t, pos: [...t.pos.map((p) => ({ ...p, t: p.t - 60_000, hAcc: 9 })), ...t.pos] }));
    expect(suggestAssignments(doc, padded, snapMs)).toEqual(suggestAssignments(doc, near, snapMs));
  });
});

describe("#70 assignments respect known sides", () => {
  const doc = smallPlay([
    { label: "A", side: "offense", x: 0, y: 0 },
    { label: "B", side: "offense", x: 0, y: 6 },
    { label: "D", side: "defense", x: 4, y: 3 },
  ]);
  const snapMs = T0 + 10_000;
  const tracks = (sides: ("offense" | "defense" | null)[]) =>
    [
      [30, 24],
      [30, 30],
      [34, 27],
    ].map(([x, y], i) => buildTrack(`d${i}`, fixes(standing(x!, y!, 5, 15, 1)), undefined, sides[i]!));

  it("only the explicit unit labels give a side", () => {
    expect(["Offense", " offense ", "DEFENSE", "Defence", "Eagles", "", null].map(sideOfTeam)).toEqual(["offense", "offense", "defense", "defense", null, null, null]);
  });

  it("an offense-only session leaves the untracked defender unassigned despite a perfect fit, and the rep says Not tracked", () => {
    const s = suggestAssignments(doc, tracks(["offense", "offense", "offense"]), snapMs)!;
    expect(s.assignments.map((a) => a.playerId).sort()).toEqual(["p0", "p1"]);
    expect(s.sideUnknown).toEqual([]);
    const c = compareExecution(doc, tracks(["offense", "offense", "offense"]), { snapMs, spot: s.spot, dir: s.dir, assignments: s.assignments, spotSource: "coach" });
    expect(c.players.find((p) => p.label === "D")!.status).toBe("untracked");
  });

  it("mixed sides match each side's players", () => {
    const s = suggestAssignments(doc, tracks(["offense", "offense", "defense"]), snapMs)!;
    expect(s.assignments).toHaveLength(3);
    expect(s.assignments.find((a) => a.playerId === "p2")!.deviceId).toBe("d2");
  });

  it("unknown sides are matched but listed for the coach to confirm", () => {
    const s = suggestAssignments(doc, tracks([null, null, null]), snapMs)!;
    expect(s.assignments).toHaveLength(3);
    expect([...s.sideUnknown].sort()).toEqual(["p0", "p1", "p2"]);
  });
});

describe("#71 the suggestion and the saved rep use one fit", () => {
  // P and Q drawn 6 m apart, P running forward; recorded at (30, 24) and (30, 30) at the snap.
  const doc = smallPlay(
    [
      { label: "P", side: "offense", x: 0, y: 0 },
      { label: "Q", side: "offense", x: 0, y: 6 },
    ],
    [{ label: "P", points: [{ x: 15, y: 0 }] }],
  );
  const snapMs = T0 + 10_000;
  /** P's x after the snap (s → x), 1 m accuracy; Q stands. */
  const tracksWith = (after: [number, number][]) => [
    buildTrack("dP", fixes([...standing(30, 24, 5, 10, 1, 2), ...after.map(([s, x]) => ({ s: 10 + s, x, y: 24, hAcc: 1 }))])),
    buildTrack("dQ", fixes(standing(30, 30, 5, 15, 1, 2))),
  ];
  // The audit fixture: 30.3 at +1.5 s and 29.8 at +2 s: 0.2 m of drift inside 1 m accuracy.
  const drift = tracksWith([[0.5, 30.1], [1, 30.2], [1.5, 30.3], [2, 29.8], [2.5, 29.9], [3, 29.9]]);

  it("the audit fixture: saving the suggested assignments gives the previewed spot and direction", () => {
    const s = suggestAssignments(doc, drift, snapMs)!;
    expect(s.dir).toBe(1);
    expect(s.spot.x).toBeCloseTo(30, 9);
    expect(s.spot.y).toBeCloseTo(24, 9);
    const fit = fitPlacement(doc, drift, s.assignments, snapMs)!;
    expect(fit).toMatchObject({ dir: s.dir, spot: s.spot, dirFrom: s.dirFrom, uncertaintyM: s.spotUncertaintyM });
    expect(fit.dirFrom).toBe("alignment");
  });

  it("drift inside the position error cannot override the alignment; clear reverse motion still decides", () => {
    const asg = [{ playerId: "p0", deviceId: "dP" }, { playerId: "p1", deviceId: "dQ" }];
    expect(fitPlacement(doc, drift, asg, snapMs)).toMatchObject({ dir: 1, dirFrom: "alignment" });
    // 5 m back in 2 s is far beyond 1 m + 1 m: the movement decides.
    const back = tracksWith([[0.5, 29], [1, 28], [1.5, 26.5], [2, 25], [2.5, 24], [3, 23]]);
    expect(fitPlacement(doc, back, asg, snapMs)).toMatchObject({ dir: -1, dirFrom: "movement" });
    // Forward as drawn: movement and alignment agree.
    const fwd = tracksWith([[0.5, 31], [1, 32], [1.5, 33.5], [2, 35], [2.5, 36], [3, 37]]);
    expect(fitPlacement(doc, fwd, asg, snapMs)).toMatchObject({ dir: 1, dirFrom: "movement" });
  });

  it("with unconfirmed defenders the suggestion also gives the fit without them", () => {
    const d3 = smallPlay([
      { label: "A", side: "offense", x: 0, y: 0 },
      { label: "B", side: "offense", x: 0, y: 6 },
      { label: "D", side: "defense", x: 4, y: 3 },
    ]);
    const tr = [[30, 24], [30, 30], [34.6, 27.4]].map(([x, y], i) => buildTrack(`d${i}`, fixes(standing(x!, y!, 5, 15, 1))));
    const s = suggestAssignments(d3, tr, snapMs)!;
    expect(s.sideUnknown).toContain("p2");
    const without = fitPlacement(d3, tr, s.assignments.filter((a) => a.playerId !== "p2"), snapMs)!;
    expect(s.withoutUnconfirmed).toEqual({ spot: without.spot, dir: without.dir, dirFrom: without.dirFrom, uncertaintyM: without.uncertaintyM });
    expect(fitPlacement(d3, tr, s.assignments, snapMs)!.spot).toEqual(s.spot);
  });
});

describe("#76 one device: no automatic match, a manual one is possible", () => {
  const doc = smallPlay([
    { label: "P", side: "offense", x: 0, y: 0 },
    { label: "Q", side: "offense", x: 0, y: 6 },
  ]);
  const snapMs = T0 + 10_000;
  const one = [buildTrack("dP", fixes(standing(30, 24, 5, 15, 1)))];

  it("the finder can tell insufficient evidence from absent positions", () => {
    expect(suggestAssignments(doc, one, snapMs)).toBeNull();
    expect(devicesAt(one, snapMs)).toEqual(["dP"]);
    expect(devicesAt(one, T0 + 30_000)).toEqual([]);
    expect(devicesAt([], snapMs)).toEqual([]);
  });

  it("one assigned device fits a spot; the direction is the coach's, or marked as not determined", () => {
    const asg = [{ playerId: "p1", deviceId: "dP" }];
    expect(fitPlacement(doc, one, asg, snapMs, undefined, { dir: -1 })).toMatchObject({ dir: -1, dirFrom: "coach", spot: { x: 30, y: 30 }, used: 1 });
    expect(fitPlacement(doc, one, asg, snapMs)).toMatchObject({ dir: 1, dirFrom: "none", spot: { x: 30, y: 18 } });
  });
});

describe("#77 a start needs the whole standing second", () => {
  /** Speeds (s from T0, m/s) at x = 0. */
  const tr = (pts: [number, number][]) => buildTrack("d", fixes(pts.map(([s, v]) => ({ s, x: 0, y: 0, hAcc: 1, v }))));
  const at10 = (fromS: number, toS: number, v: number) => Array.from({ length: Math.round((toS - fromS) * 10) + 1 }, (_, k) => [fromS + k / 10, v] as [number, number]);

  it("two still readings 0.1 s apart at the start of a recording are not a stand", () => {
    expect(startsOf(tr([[-0.1, 0], [0, 0], [0.1, 3]]), T0 - 1000, T0 + 1000)).toEqual([]);
    // Half a second of standing at 10 Hz from the first sample: still not a full second.
    expect(startsOf(tr([...at10(0, 0.5, 0), ...at10(0.6, 2, 3)]), T0, T0 + 3000)).toEqual([]);
  });

  it("a full second, then qualifying movement, is a start at 1 Hz and at 10 Hz", () => {
    expect(startsOf(tr([[0, 0], [1, 0], [2, 3], [3, 3]]), T0, T0 + 5000)).toEqual([T0 + 1000]);
    expect(startsOf(tr([...at10(0, 1, 0), ...at10(1.1, 2, 3)]), T0, T0 + 3000)).toEqual([T0 + 1000]);
    // 0.9 s of standing (inside the 0.1 s tolerance) passes; 0.8 s does not.
    expect(startsOf(tr([...at10(0.1, 1, 0), ...at10(1.1, 2, 3)]), T0, T0 + 3000)).toEqual([T0 + 1000]);
    expect(startsOf(tr([...at10(0.2, 1, 0), ...at10(1.1, 2, 3)]), T0, T0 + 3000)).toEqual([]);
  });

  it("a gap in the standing interval breaks it; an irregular cadence that covers it does not", () => {
    // Still until 3 s, nothing until 5.9 s (2.9 s > the 2 s gap rule), still at 5.9–6 s, then moving.
    expect(startsOf(tr([...at10(0, 3, 0), [5.9, 0], [6, 0], ...at10(6.1, 7, 3)]), T0, T0 + 8000)).toEqual([]);
    // Irregular still readings at 0, 0.35, 0.95 and 1.05 s, moving at 1.2 s.
    expect(startsOf(tr([[0, 0], [0.35, 0], [0.95, 0], [1.05, 0], [1.2, 3], [1.4, 3]]), T0, T0 + 2000)).toEqual([T0 + 1050]);
    expect(startsOf(tr([[0.2, 0], [0.6, 0], [1.05, 0], [1.2, 3], [1.4, 3]]), T0, T0 + 2000)).toEqual([]);
    // Moving within the standing second: not a stand.
    expect(startsOf(tr([[0, 0], [0.5, 1], [1, 0], [1.2, 3], [1.4, 3]]), T0, T0 + 2000)).toEqual([]);
  });

  it("a valid group snap: three devices standing a full second, starting together", () => {
    const tracks = [0, 0.2, 0.4].map((d, i) => buildTrack(`g${i}`, fixes([...at10(0, 3 + d, 0), ...at10(3.1 + d, 5, 3)].map(([s, v]) => ({ s, x: i * 5, y: 0, hAcc: 1, v })))));
    const snaps = findSnaps(tracks, T0, T0 + 6000, { minStarted: 3 });
    expect(snaps).toHaveLength(1);
    expect(snaps[0]).toMatchObject({ started: 3, t: T0 + 3200 });
    // Cut the recording to start 0.5 s before the first start: no device has stood a full second.
    const cut = [0, 0.2, 0.4].map((d, i) => buildTrack(`c${i}`, fixes([...at10(2.5, 3 + d, 0), ...at10(3.1 + d, 5, 3)].map(([s, v]) => ({ s, x: i * 5, y: 0, hAcc: 1, v })))));
    expect(findSnaps(cut, T0, T0 + 6000, { minStarted: 3 })).toEqual([]);
  });
});

describe("#78 snap starter counts use one population at the candidate time", () => {
  /** Samples (s from T0, speed m/s) with or without a position. */
  const dev = (id: string, pts: [number, number][], pos: { x: number; y: number } | null) =>
    buildTrack(
      id,
      pts.map(([s, v], i) => ({ seq: i, t: new Date(T0 + Math.round(s * 1000)).toISOString(), x: pos?.x ?? null, y: pos?.y ?? null, hAcc: pos ? 1 : null, speed: v, hr: null, hrSource: null }) as StoredSample),
    );
  /** Standing at −1 and 0 s, moving at 3 m/s at +0.5 s (the audit fixture), shifted by `d` s from T0 + 10 s. */
  const starter = (d = 0): [number, number][] => [[9 + d, 0], [10 + d, 0], [10.5 + d, 3], [11 + d, 3]];

  it("two speed-only devices: 2 of 2 started, and neither has a position to match", () => {
    const tracks = [dev("a", starter(), null), dev("b", starter(), null)];
    const snaps = findSnaps(tracks, T0, T0 + 20_000);
    expect(snaps).toEqual([{ t: T0 + 10_000, started: 2, of: 2 }]);
    expect(devicesAt(tracks, snaps[0]!.t)).toEqual([]);
  });

  it("mixed: speed-only and positioned devices both count; a positioned bystander counts in `of`", () => {
    const tracks = [dev("a", starter(), null), dev("b", starter(), { x: 5, y: 0 }), dev("c", [[9, 0], [10, 0], [10.5, 0], [11, 0]], { x: 9, y: 0 })];
    const [s] = findSnaps(tracks, T0, T0 + 20_000);
    expect(s).toMatchObject({ started: 2, of: 3 });
    expect(devicesAt(tracks, s!.t)).toEqual(["b", "c"]);
  });

  it("missing positions around the snap: a device without data then is not counted; starters never exceed `of`", () => {
    // `c` has data only up to 8.7 s: within 1 s of the earliest start (9.6 s), not of the candidate (10 s).
    // Before #78 `of` counted positioned devices around the earliest start (b, c): "3 of 2".
    const tracks = [dev("a", starter(-0.4), null), dev("b", starter(0), { x: 1, y: 0 }), dev("e", starter(0.4), null), dev("c", [[7, 0], [8.7, 0]], { x: 9, y: 0 })];
    const snaps = findSnaps(tracks, T0, T0 + 20_000, { minStarted: 2 });
    expect(snaps).toHaveLength(1);
    expect(snaps[0]).toMatchObject({ t: T0 + 10_000, started: 3, of: 3 });
    for (const s of snaps) expect(s.started).toBeLessThanOrEqual(s.of);
  });
});

describe("#79 one acceleration is one start", () => {
  /** Speeds at 10 Hz on [fromS, toS], at x = 0. */
  const run = (fromS: number, toS: number, v: number) => Array.from({ length: Math.round((toS - fromS) * 10) + 1 }, (_, k) => ({ s: fromS + k / 10, x: 0, y: 0, hAcc: 1, v }));
  const snapMs = T0 + 10_000;

  it("two sequential actions overlapping in time: the single start goes to the first, the second is continuous movement", () => {
    // Two 2 m actions at 5 m/s: drawn starts 0 and +0.4 s. One stand-to-run at 0 s, then continuous running.
    const doc = smallPlay([{ label: "X", side: "offense", x: 0, y: 0 }], [
      { label: "X", points: [{ x: 2, y: 0 }] },
      { label: "X", points: [{ x: 2, y: 2 }] },
    ]);
    for (const a of doc.actions) a.speedMps = 5;
    expect(playTiming(doc).actions.map((a) => a.startS)).toEqual([0, 0.4]);
    const tr = buildTrack("d", fixes([...run(7, 10, 0), ...run(10.1, 13, 5)]));
    const c = compareExecution(doc, [tr], { snapMs, spot: { x: 0, y: 0 }, dir: 1, assignments: [{ playerId: "p0", deviceId: "d" }], spotSource: "coach" });
    const acts = c.players[0]!.actions;
    expect(acts.map((a) => [a.startedS, a.startEvidence])).toEqual([
      [0, "start"],
      [null, "moving"],
    ]);
  });

  it("a genuine second acceleration (after standing again) is attributed to the later action", () => {
    const tr = buildTrack("d", fixes([...run(7, 10, 0), ...run(10.1, 10.4, 4), ...run(10.5, 11.6, 0), ...run(11.7, 13, 4)]));
    const r = attributeStarts(tr, [{ startS: 0 }, { startS: 1.2 }], snapMs);
    expect(r).toEqual([
      { startedS: 0, startEvidence: "start" },
      { startedS: 1.6, startEvidence: "start" },
    ]);
    // Order is by drawn start, whatever the order given.
    expect(attributeStarts(tr, [{ startS: 1.2 }, { startS: 0 }], snapMs)).toEqual([r[1], r[0]]);
  });

  it("no start and no movement is 'none'; no speed near the drawn start is 'none' too", () => {
    const still = buildTrack("d", fixes(run(7, 13, 0)));
    expect(attributeStarts(still, [{ startS: 0 }], snapMs)).toEqual([{ startedS: null, startEvidence: "none" }]);
    const gap = buildTrack("d", fixes([...run(7, 9, 0), ...run(11, 13, 0)]));
    expect(attributeStarts(gap, [{ startS: 0 }], snapMs)).toEqual([{ startedS: null, startEvidence: "none" }]);
  });

  it("a delayed route that starts on time cannot hide that nobody started near the snap", () => {
    // A goes at the snap but never moves; B's route is drawn 2 s after the snap and starts then.
    const doc = smallPlay(
      [
        { label: "A", side: "offense", x: 0, y: 0 },
        { label: "B", side: "offense", x: 0, y: 5 },
      ],
      [
        { label: "A", points: [{ x: 6, y: 0 }] },
        { label: "B", points: [{ x: 6, y: 5 }] },
      ],
    );
    doc.actions[1]!.delayS = 2;
    const a = buildTrack("a", fixes(run(7, 14, 0)));
    const b = buildTrack("b", fixes([...run(7, 12, 0), ...run(12.1, 14, 6)].map((p) => ({ ...p, y: 5 }))));
    const rep = { snapMs, spot: { x: 0, y: 0 }, dir: 1 as AttackDir, assignments: [{ playerId: "p0", deviceId: "a" }, { playerId: "p1", deviceId: "b" }], spotSource: "coach" as const };
    const c = compareExecution(doc, [a, b], rep);
    expect(c.players[1]!.actions[0]).toMatchObject({ startedS: 2, startEvidence: "start" });
    expect(snapStartCheck(c)).toEqual({ tested: 1, startedNearSnap: 0 });
    // When A does go at the snap, the check passes.
    const a2 = buildTrack("a", fixes([...run(7, 10, 0), ...run(10.1, 14, 6)]));
    expect(snapStartCheck(compareExecution(doc, [a2, b], rep))).toEqual({ tested: 1, startedNearSnap: 1 });
  });
});
