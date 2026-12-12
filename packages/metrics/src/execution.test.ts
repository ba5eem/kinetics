import { describe, expect, it } from "vitest";
import { YARD_M } from "@kinetics/field";
import { newPlay, playTiming, positionsAt, routePoints, ROUTES, type PlayDoc, type PlayPoint } from "@kinetics/playbook";
import type { StoredSample } from "@kinetics/telemetry";
import {
  buildTrack,
  compareExecution,
  distanceToPath,
  findSnaps,
  fitPlacement,
  hungarian,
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
