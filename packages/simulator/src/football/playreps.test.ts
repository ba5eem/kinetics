import { describe, expect, it } from "vitest";
import {
  buildTrack,
  compareExecution,
  findSnaps,
  snapStarters,
  fitPlacement,
  suggestAssignments,
  type Track,
} from "@kinetics/metrics";
import { HASH_Y_M, playTiming } from "@kinetics/playbook";
import type { StoredSample } from "@kinetics/telemetry";
import { seededRandom } from "../motion";
import { DT, SCENARIOS, positionOfDrawn, yardLineX, type ScenarioEvent } from "./index";
import { testPlay } from "./test-play";

/*
 * P06-M04: the play scenario, and a check of the comparison's alignment methods against the
 * simulation's known answers. SYNTHETIC: it shows the methods recover what the simulation did,
 * not that they work on real recordings.
 */

const T0 = Date.parse("2026-09-04T18:00:00Z");
const gaussian = (r: () => number) => Math.sqrt(-2 * Math.log(1 - r())) * Math.cos(2 * Math.PI * r());

/** Device-like samples of the simulated movement: `hz`, position noise SD `noiseM`, reported accuracy `hAcc`. */
function sampled(s: ReturnType<typeof build>, i: number, hz: number, noiseM: number, hAcc: number, seed: number): StoredSample[] {
  const tr = s.world.trace(i);
  const r = seededRandom(seed);
  const out: StoredSample[] = [];
  const step = Math.round(1 / hz / DT);
  for (let k = 0, seq = 0; k < tr.x.length; k += step, seq++) {
    out.push({
      seq,
      t: new Date(T0 + Math.round(k * DT * 1000)).toISOString(),
      x: tr.x[k]! + gaussian(r) * noiseM,
      y: tr.y[k]! + gaussian(r) * noiseM,
      hAcc,
      speed: Math.max(0, Math.hypot(tr.vx[k]!, tr.vy[k]!) + gaussian(r) * 0.1),
      hr: null,
      hrSource: null,
    } as StoredSample);
  }
  return out;
}

const build = (seed = 1) => SCENARIOS.play.build({ seed, durationS: 4 * 60, play: testPlay() });
const snapsOf = (s: ReturnType<typeof build>) => s.events.filter((e): e is Extract<ScenarioEvent, { kind: "snap" }> => e.kind === "snap");

describe("play scenario", () => {
  const s = build();
  const doc = testPlay();

  it("casts every drawn player as a labelled synthetic athlete on their side", () => {
    expect(s.athletes).toHaveLength(doc.players.length);
    s.athletes.forEach((a, i) => {
      expect(a.side).toBe(doc.players[i]!.side);
      expect(a.label).toMatch(/^Synthetic /);
      expect(a.position).toBe(positionOfDrawn(doc.players[i]!));
    });
    expect(positionOfDrawn({ side: "offense", label: "LT", x: -1, y: -2 })).toBe("OL");
    expect(positionOfDrawn({ side: "defense", label: "CB", x: 6.4, y: -14.6 })).toBe("CB");
    expect(positionOfDrawn({ side: "defense", label: "FS", x: 11, y: -4.6 })).toBe("S");
    expect(positionOfDrawn({ side: "defense", label: "E", x: 0.9, y: 3.3 })).toBe("DL");
  });

  it("runs rep after rep, everyone standing near their drawn spot before the snap", () => {
    const snaps = snapsOf(s);
    expect(snaps.length).toBeGreaterThanOrEqual(3);
    const ball = { x: yardLineX(35), y: HASH_Y_M[doc.hash] };
    const timing = playTiming(doc);
    for (const e of snaps) {
      expect(e.ball).toEqual(ball);
      // Just before any motion starts, everyone stands within 2 m of the drawn spot.
      const k = Math.round((e.t + timing.startS - 0.2) / DT);
      doc.players.forEach((p, i) => {
        const tr = s.world.trace(i);
        expect(Math.hypot(tr.x[k]! - (ball.x + p.x), tr.y[k]! - (ball.y + p.y))).toBeLessThan(2);
        expect(Math.hypot(tr.vx[k]!, tr.vy[k]!)).toBeLessThan(0.3);
      });
    }
  });

  it("is deterministic and needs a play", () => {
    expect(build().world.trace(3).x).toEqual(s.world.trace(3).x);
    expect(() => SCENARIOS.play.build({ seed: 1, durationS: 60 })).toThrow(/needs a play/);
  });
});

describe("alignment methods against the simulation's known answers (synthetic, 10 Hz, 1 m noise)", () => {
  const doc = testPlay();
  const s = build(2);
  const truth = snapsOf(s);
  const tracks: Track[] = doc.players.map((_, i) => buildTrack(`d${i}`, sampled(s, i, 10, 1, 2.8, 100 + i)));
  const spot = truth[0]!.ball;

  it("suggests each snap within 0.4 s, from the drawn players' start", () => {
    // Every device (both sides): the play tells how many starts make a snap.
    expect(snapStarters(doc)).toBe(3);
    const found = findSnaps(tracks, T0, T0 + 4 * 60_000, { minStarted: snapStarters(doc) });
    expect(found).toHaveLength(truth.length);
    found.forEach((f, k) => {
      const err = (f.t - T0) / 1000 - truth[k]!.t;
      // The group's start follows the snap by the athletes' start (0–0.25 s here) and the 1 m noise.
      expect(err).toBeGreaterThan(-0.2);
      expect(err).toBeLessThan(0.4);
    });
  });

  it("assigns devices to drawn players and recovers the spot and the direction", () => {
    for (const e of truth) {
      const snapMs = T0 + e.t * 1000;
      const sug = suggestAssignments(doc, tracks, snapMs)!;
      expect(sug.dir).toBe(1);
      const right = sug.assignments.filter((a) => a.deviceId === `d${doc.players.findIndex((p) => p.id === a.playerId)}`).length;
      // Linemen stand 1.2–1.35 m apart with 1 m noise: a swap among them is possible.
      expect(right).toBeGreaterThanOrEqual(doc.players.length - 2);
      // Every player with drawn movement is matched to their own device.
      for (const p of doc.players.filter((q) => doc.actions.some((a) => a.playerId === q.id))) {
        expect(sug.assignments.find((a) => a.playerId === p.id)?.deviceId).toBe(`d${doc.players.indexOf(p)}`);
      }
      const truthAssign = doc.players.map((p, i) => ({ playerId: p.id, deviceId: `d${i}` }));
      const fit = fitPlacement(doc, tracks, truthAssign, snapMs)!;
      expect(fit.dir).toBe(1);
      expect(Math.hypot(fit.spot.x - spot.x, fit.spot.y - spot.y)).toBeLessThan(0.5);
      // The comparison finds every drawn route point reached.
      const c = compareExecution(doc, tracks, { snapMs, spot: fit.spot, dir: fit.dir, assignments: truthAssign, spotSource: "fitted" }, { spotUncertaintyM: fit.uncertaintyM });
      const routes = c.players.flatMap((p) => p.actions.filter((a) => a.kind !== "motion"));
      expect(routes.length).toBe(5);
      for (const a of routes) for (const p of a.points) expect(p.reached).toBe(true);
    }
  });

  it("withholds distances for watch-class accuracy (7 m)", () => {
    const poor = doc.players.map((_, i) => buildTrack(`d${i}`, sampled(s, i, 1, 5, 7, 200 + i)));
    const e = truth[0]!;
    const c = compareExecution(doc, poor, {
      snapMs: T0 + e.t * 1000, spot, dir: 1, spotSource: "coach",
      assignments: doc.players.map((p, i) => ({ playerId: p.id, deviceId: `d${i}` })),
    });
    for (const p of c.players) {
      expect(p.status).toBe("accuracy");
      expect(p.alignment.distanceM).toBeNull();
    }
  });
});
