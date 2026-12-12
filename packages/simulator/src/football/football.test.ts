import { describe, expect, it } from "vitest";
import { FIELD_LENGTH_M, FIELD_WIDTH_M, SYNTHETIC_DEMO_FIELD } from "@kinetics/field";
import { seededRandom } from "../motion";
import { testPlay } from "./test-play";
import {
  DT,
  JOG_MPS,
  ON_LINE_MAX_YD,
  SCENARIOS,
  SCENARIO_NAMES,
  SD_LIMIT,
  SPEED_CEILING_MPS,
  SPRINT_PROFILE,
  WALK_MPS,
  World,
  buildScenario,
  groupOf,
  physiqueFor,
  sprintDistance,
  yd,
  type Position,
  type Scenario,
  type ScenarioEvent,
  type ScenarioName,
} from "./index";
import { buildRoster, runPhantomDevice } from "../phantom";
import { OUTPUT_LOSS_AT_EMPTY } from "../physiology";

/** Wellman et al. (2016) speed bands, km/h → m/s. */
const KMH = 1 / 3.6;
const BAND = { low: 10 * KMH, moderate: 16 * KMH, high: 23 * KMH };

const MINUTES: Record<ScenarioName, number> = { warmup: 8, conditioning: 10, routes: 6, passing: 8, coverage: 5, scrimmage: 15, play: 3 };

const optsFor = (name: ScenarioName, seed: number) => ({ seed, durationS: MINUTES[name] * 60, ...(name === "play" ? { play: testPlay() } : {}) });
const cache = new Map<string, Scenario>();
function scenario(name: ScenarioName, seed = 1): Scenario {
  const key = `${name}:${seed}`;
  if (!cache.has(key)) cache.set(key, SCENARIOS[name].build(optsFor(name, seed)));
  return cache.get(key)!;
}

function speeds(s: Scenario, i: number) {
  const tr = s.world.trace(i);
  return tr.vx.map((vx, k) => Math.hypot(vx, tr.vy[k]!));
}

const snaps = (s: Scenario) => s.events.filter((e): e is Extract<ScenarioEvent, { kind: "snap" }> => e.kind === "snap");

describe("movement model", () => {
  it("a maximal sprint from standing follows the mono-exponential sprint model (Samozino et al. 2016, eq. 3)", () => {
    const phys = { vmax: 9.3, tau: 9.3 / 6.8, dmax: 5, latMax: 4 };
    const w = new World([{ at: { x: 0, y: 20 }, phys }]);
    w.order(0, { kind: "go", to: { x: 200, y: 20 }, speed: phys.vmax, stop: false });
    for (const t of [1, 2, 4, 6]) {
      w.runUntil(() => w.t >= t - 1e-9, 10);
      // Discrete steps lag the continuous model by about one step.
      expect(Math.abs(w.pos(0).x - sprintDistance(phys.vmax, phys.tau, t))).toBeLessThan(phys.vmax * DT * 1.2);
    }
  });

  it("draws individual physiques inside the collegiate sprint-profile ranges (Hill et al. 2024)", () => {
    const rand = seededRandom(5);
    for (const p of ["QB", "RB", "FB", "WR", "TE", "OL", "DL", "LB", "CB", "S"] as Position[]) {
      const g = SPRINT_PROFILE[groupOf(p)];
      for (let k = 0; k < 200; k++) {
        const ph = physiqueFor(p, rand);
        expect(ph.vmax).toBeLessThanOrEqual(Math.min(SPEED_CEILING_MPS, g.v0[0] + SD_LIMIT * g.v0[1]) + 1e-9);
        expect(ph.vmax).toBeGreaterThanOrEqual(g.v0[0] - SD_LIMIT * g.v0[1] - 1e-9);
        const f0 = ph.vmax / ph.tau;
        expect(f0).toBeLessThanOrEqual(g.f0[0] + SD_LIMIT * g.f0[1] + 1e-9);
        expect(f0).toBeGreaterThanOrEqual(g.f0[0] - SD_LIMIT * g.f0[1] - 1e-9);
      }
    }
  });
});

describe.each(SCENARIO_NAMES)("scenario %s", (name) => {
  const s = scenario(name);

  it("is deterministic: the same seed gives the same movement, another seed different movement", () => {
    const again = SCENARIOS[name].build(optsFor(name, 1));
    for (const i of [0, s.athletes.length - 1]) {
      expect(again.world.trace(i).x).toEqual(s.world.trace(i).x);
      expect(again.world.trace(i).y).toEqual(s.world.trace(i).y);
    }
    const other = scenario(name, 2);
    expect(other.world.trace(0).x).not.toEqual(s.world.trace(0).x);
  });

  it("keeps every athlete within its own top speed, acceleration and deceleration, and below the NFL record speed", () => {
    s.athletes.forEach((_, i) => {
      const ph = s.physiques[i]!;
      const v = speeds(s, i);
      // Track the extremes and assert once: an expect() per step is slow on CI runners.
      let maxV = v[0]!;
      let maxA = -Infinity;
      let minA = Infinity;
      for (let k = 1; k < v.length; k++) {
        maxV = Math.max(maxV, v[k]!);
        const a = (v[k]! - v[k - 1]!) / DT;
        maxA = Math.max(maxA, a);
        minA = Math.min(minA, a);
      }
      expect(maxV).toBeLessThanOrEqual(ph.vmax + 1e-9);
      expect(maxA).toBeLessThanOrEqual(ph.vmax / ph.tau + 1e-6);
      expect(minA).toBeGreaterThanOrEqual(-ph.dmax - 1e-6);
      expect(ph.vmax).toBeLessThanOrEqual(SPEED_CEILING_MPS);
    });
  });

  it("stays on the field (players may run up to 2 m past a line, as in real play); only substitutes go to the team area", () => {
    const APRON = 2;
    s.athletes.forEach((_, i) => {
      const tr = s.world.trace(i);
      const minX = Math.min(...tr.x);
      const maxX = Math.max(...tr.x);
      const minY = Math.min(...tr.y);
      const maxY = Math.max(...tr.y);
      expect(minX).toBeGreaterThanOrEqual(-APRON);
      expect(maxX).toBeLessThanOrEqual(FIELD_LENGTH_M + APRON);
      expect(maxY).toBeLessThanOrEqual(FIELD_WIDTH_M + APRON);
      if (minY < -APRON) {
        expect(name).toBe("scrimmage");
        expect(minY).toBeGreaterThan(-8);
      }
    });
  });

  it("has rest, walking and running; with build-up runs, sprints and accelerations where the drill calls for them", () => {
    let standing = 0;
    let walking = 0;
    let moderate = 0;
    let high = 0;
    let sprint = 0;
    let hardAccel = 0;
    let hardDecel = 0;
    let longRest = false;
    s.athletes.forEach((_, i) => {
      const v = speeds(s, i);
      let still = 0;
      for (let k = 1; k < v.length; k++) {
        const x = v[k]!;
        if (x < 0.2) {
          standing++;
          still += DT;
          if (still >= 10) longRest = true;
        } else still = 0;
        if (x >= 0.8 && x <= 1.8) walking++;
        if (x > BAND.low && x <= BAND.moderate) moderate++;
        if (x > BAND.moderate && x <= BAND.high) high++;
        if (x > BAND.high) sprint++;
        // Effort above Wellman's "high" band (2.6 m/s²), counted per step.
        const a = (v[k]! - v[k - 1]!) / DT;
        if (a > 2.6) hardAccel++;
        if (a < -2.6) hardDecel++;
      }
    });
    expect(longRest).toBe(true);
    expect(standing).toBeGreaterThan(0);
    expect(walking).toBeGreaterThan(0);
    expect(moderate).toBeGreaterThan(0);
    expect(high).toBeGreaterThan(0);
    expect(hardAccel).toBeGreaterThan(0);
    expect(hardDecel).toBeGreaterThan(0);
    // The test play is drawn at 6 m/s, below the sprint band.
    if (name !== "routes" && name !== "coverage" && name !== "play") expect(sprint).toBeGreaterThan(0);
  });

  it("produces motion whose reported speed matches its displacement", () => {
    const m = buildScenario(name, SYNTHETIC_DEMO_FIELD, { seed: 1, minutes: 2, ...(name === "play" ? { play: testPlay() } : {}) }).motions;
    for (const i of [0, Math.floor(m.length / 2)]) {
      for (let t = 5; t < 110; t += 7.3) {
        const a = m[i]!(t);
        const b = m[i]!(t + DT);
        expect(Math.abs(Math.hypot(b.x - a.x, b.y - a.y) / DT - a.speed)).toBeLessThan(0.35);
        if (a.speed < 0.3) expect(a.heading).toBeNull();
      }
    }
  });
});

describe("warm-up", () => {
  it("runs build-ups at about 60, 75 and 90% of each athlete's top speed (as fatigue leaves it)", () => {
    const s = scenario("warmup");
    s.athletes.forEach((_, i) => {
      const v = speeds(s, i);
      const out = s.world.trace(i).output;
      const top = Math.max(...v);
      const topOfFatigued = Math.max(...v.map((x, k) => x / out[k]!));
      expect(topOfFatigued / s.physiques[i]!.vmax).toBeGreaterThan(0.85);
      expect(top / s.physiques[i]!.vmax).toBeLessThanOrEqual(0.9 + 1e-9);
    });
  });
});

describe("conditioning", () => {
  it("40-yard sprint times follow each athlete's sprint model, at the top speed fatigue leaves", () => {
    const s = scenario("conditioning");
    const sprints = s.events.filter((e): e is Extract<ScenarioEvent, { kind: "sprint" }> => e.kind === "sprint");
    expect(sprints.length).toBeGreaterThan(20);
    for (const e of sprints.slice(0, 30)) {
      const tr = s.world.trace(e.athlete);
      const k0 = Math.round(e.t / DT);
      let k = k0;
      while (k < tr.x.length && tr.x[k]! < e.fromX + e.distanceM) k++;
      const time = (k - k0) * DT;
      const ph = s.physiques[e.athlete]!;
      // Solve the model's 40-yard time at the athlete's current (fatigued) top speed.
      const vmax = ph.vmax * tr.output[k0]!;
      let t = 1;
      while (sprintDistance(vmax, ph.tau, t) < e.distanceM) t += 0.001;
      expect(Math.abs(time - t)).toBeLessThan(0.15);
    }
    // And every time lies between the fastest and the slowest profile the parameters allow.
    const time40 = (v: number, f0: number) => {
      let t = 1;
      while (sprintDistance(v, v / f0, t) < yd(40)) t += 0.001;
      return t;
    };
    const lo = time40(SPEED_CEILING_MPS, Math.max(...Object.values(SPRINT_PROFILE).map((g) => g.f0[0] + SD_LIMIT * g.f0[1])));
    const hi = time40((1 - OUTPUT_LOSS_AT_EMPTY) * Math.min(...Object.values(SPRINT_PROFILE).map((g) => g.v0[0] - SD_LIMIT * g.v0[1])), Math.min(...Object.values(SPRINT_PROFILE).map((g) => g.f0[0] - SD_LIMIT * g.f0[1])));
    for (const e of sprints) {
      const tr = s.world.trace(e.athlete);
      const k0 = Math.round(e.t / DT);
      let k = k0;
      while (k < tr.x.length && tr.x[k]! < e.fromX + e.distanceM) k++;
      expect((k - k0) * DT).toBeGreaterThan(lo - 0.1);
      expect((k - k0) * DT).toBeLessThan(hi + 0.1);
    }
  });
});

describe("routes", () => {
  it("receivers run downfield and jog back while quarterbacks drop", () => {
    const s = scenario("routes");
    expect(snaps(s).length).toBeGreaterThan(10);
    const wr = s.athletes.findIndex((a) => a.position === "WR");
    expect(Math.max(...speeds(s, wr))).toBeGreaterThan(0.8 * s.physiques[wr]!.vmax);
    const qb = s.athletes.findIndex((a) => a.position === "QB");
    expect(Math.max(...speeds(s, qb))).toBeLessThan(0.65 * s.physiques[qb]!.vmax);
  });
});

describe("7-on-7 and coverage", () => {
  it("in Cover 1 the man defenders stay with their receivers until the throw", () => {
    const s = scenario("passing");
    const c1 = snaps(s).filter((e) => e.coverage === "Cover 1");
    expect(c1.length).toBeGreaterThan(0);
    for (const snap of c1) {
      const thr = s.events.find((e) => e.kind === "throw" && e.t > snap.t)!;
      const k = Math.round(thr.t / DT);
      // LCB (index 7) on X (index 4), RCB (8) on Z (5).
      for (const [d, r] of [[7, 4], [8, 5]] as const) {
        const dx = s.world.trace(d).x[k]! - s.world.trace(r).x[k]!;
        const dy = s.world.trace(d).y[k]! - s.world.trace(r).y[k]!;
        expect(Math.hypot(dx, dy)).toBeLessThan(yd(5));
      }
    }
  });

  it("defenders react to the throw and close on the ball", () => {
    for (const name of ["passing", "coverage"] as const) {
      const s = scenario(name);
      const throws = s.events.filter((e): e is Extract<ScenarioEvent, { kind: "throw" }> => e.kind === "throw");
      let closed = 0;
      for (const thr of throws) {
        const after = s.events.find((e) => e.kind === "whistle" && e.t > thr.t)!;
        const defense = snaps(s).filter((e) => e.t < thr.t).at(-1)!.defense;
        const target = (k: number) => (thr.to >= 0 ? { x: s.world.trace(thr.to).x[k]!, y: s.world.trace(thr.to).y[k]! } : thr.catchAt);
        const meanDist = (k: number) => {
          const p = target(k);
          return defense.reduce((sum, d) => sum + Math.hypot(s.world.trace(d).x[k]! - p.x, s.world.trace(d).y[k]! - p.y), 0) / defense.length;
        };
        if (meanDist(Math.round(after.t / DT)) < meanDist(Math.round(thr.t / DT))) closed++;
      }
      expect(throws.length).toBeGreaterThan(3);
      expect(closed / throws.length, name).toBeGreaterThanOrEqual(0.8);
    }
  });
});

describe("11-on-11 scrimmage", () => {
  const s = scenario("scrimmage");
  const all = snaps(s);

  it("snaps with 11 per side in legal formations: at least 5 on the line, at most 4 backs (NFHS 2-14-1, 7-2-5a)", () => {
    expect(all.length).toBeGreaterThan(15);
    for (const e of all) {
      expect(new Set(e.offense).size).toBe(11);
      expect(new Set(e.defense).size).toBe(11);
      const k = Math.round(e.t / DT);
      const depthYd = (i: number) => (e.ball.x - s.world.trace(i).x[k]!) / yd(1);
      const onLine = e.offense.filter((i) => depthYd(i) <= ON_LINE_MAX_YD + 0.05).length;
      expect(onLine).toBeGreaterThanOrEqual(5);
      expect(11 - onLine).toBeLessThanOrEqual(4);
      for (const i of e.offense) expect(depthYd(i)).toBeGreaterThan(0);
      for (const i of e.defense) expect(s.world.trace(i).x[k]!).toBeGreaterThan(e.ball.x);
      for (const i of [...e.offense, ...e.defense]) expect(s.world.trace(i).y[k]!).toBeGreaterThan(0);
    }
    expect(new Set(all.map((e) => e.formation)).size).toBeGreaterThanOrEqual(3);
    expect(new Set(all.map((e) => e.coverage)).size).toBeGreaterThanOrEqual(3);
    expect(all.some((e) => e.play.includes("run"))).toBe(true);
    expect(all.some((e) => e.play.includes("pass"))).toBe(true);
  });

  it("plays last about as long as high-school plays, and every snap comes inside the 40-second play clock", () => {
    const whistles = s.events.filter((e) => e.kind === "whistle");
    const durations = all.map((snap) => whistles.find((w) => w.t > snap.t)!.t - snap.t);
    const mean = durations.reduce((a, b) => a + b, 0) / durations.length;
    // Rhea et al. 2006: 5.6 ± 2.0 s; Gleason et al. 2017: 5.7 ± 2.1 s.
    expect(mean).toBeGreaterThan(3.6);
    expect(mean).toBeLessThan(7.7);
    const rests = all.slice(1).map((snap) => snap.t - whistles.filter((w) => w.t < snap.t).at(-1)!.t);
    for (const r of rests) expect(r).toBeLessThanOrEqual(40);
    const meanRest = rests.reduce((a, b) => a + b, 0) / rests.length;
    // Gleason et al. 2017: 33.4 ± 13.6 s between plays.
    expect(meanRest).toBeGreaterThan(19.8);
    expect(meanRest).toBeLessThan(40);
  });

  it("substitutes come on from the team area and the players they replace go off", () => {
    const subs = s.events.filter((e): e is Extract<ScenarioEvent, { kind: "substitution" }> => e.kind === "substitution");
    expect(subs.length).toBeGreaterThan(3);
    for (const sub of subs) {
      const next = all.find((e) => e.t > sub.t);
      if (!next) continue;
      const k = Math.round(next.t / DT);
      expect([...next.offense, ...next.defense]).toContain(sub.in);
      expect([...next.offense, ...next.defense]).not.toContain(sub.out);
      expect(s.world.trace(sub.out).y[k]!).toBeLessThan(0);
    }
  });

  it("linemen cover less distance and reach lower speeds than receivers and defensive backs (Gleason et al. 2017; Wellman et al. 2016)", () => {
    const by = (ps: Position[]) => s.athletes.map((a, i) => (ps.includes(a.position) && !s.bench.includes(i) ? i : -1)).filter((i) => i >= 0);
    const distance = (i: number) => {
      const tr = s.world.trace(i);
      let d = 0;
      for (let k = 1; k < tr.x.length; k++) d += Math.hypot(tr.x[k]! - tr.x[k - 1]!, tr.y[k]! - tr.y[k - 1]!);
      return d;
    };
    const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;
    const linemen = by(["OL", "DL"]);
    const skill = by(["WR", "CB", "S"]);
    expect(mean(linemen.map(distance))).toBeLessThan(mean(skill.map(distance)));
    expect(mean(linemen.map((i) => Math.max(...speeds(s, i))))).toBeLessThan(mean(skill.map((i) => Math.max(...speeds(s, i)))));
  });

  it("walks between plays and jogs to line up", () => {
    let walk = 0;
    let jog = 0;
    s.athletes.forEach((_, i) => speeds(s, i).forEach((v) => {
      if (Math.abs(v - WALK_MPS) < 0.05) walk++;
      if (Math.abs(v - JOG_MPS * 0.75) < 0.05) jog++;
    }));
    expect(walk).toBeGreaterThan(100);
    expect(jog).toBeGreaterThan(100);
  });
});

describe("phantom squads from scenarios", () => {
  it("label every athlete with position and drill, and send the scenario's movement through the ingestion API", async () => {
    const roster = buildRoster(1, SYNTHETIC_DEMO_FIELD, 1, "none", { scenario: "coverage", seed: 3, minutes: 1 });
    expect(roster).toHaveLength(7);
    expect(roster[0]!.athleteLabel).toMatch(/^Synthetic CB 1 \(#1\)$/);
    expect(roster[0]!.role).toMatch(/coverage drill/);
    expect(roster[0]!.scenarioEndS).toBeGreaterThan(55);
    const stored: { x: number | null; y: number | null; lat: number | null }[] = [];
    const fetchImpl = (async (_url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body));
      stored.push(...body.samples);
      return new Response(JSON.stringify({ accepted: body.samples.length, duplicates: 0 }), { status: 200 });
    }) as unknown as typeof fetch;
    const r = await runPhantomDevice({
      target: { baseUrl: "http://fake", token: "t", fetchImpl }, sessionId: "ses_x", spec: roster[0]!, field: SYNTHETIC_DEMO_FIELD,
      count: 20, startMs: Date.UTC(2026, 0, 1), now: () => 0, sleep: async () => {},
    });
    expect(r.samplesAccepted).toBe(20);
    expect(stored).toHaveLength(20);
  });

  it("fixed-size drills ignore the requested squad size; open drills use it", () => {
    expect(buildRoster(5, SYNTHETIC_DEMO_FIELD, 1, "none", { scenario: "scrimmage", minutes: 1 })).toHaveLength(28);
    expect(buildRoster(5, SYNTHETIC_DEMO_FIELD, 1, "none", { scenario: "warmup", minutes: 1 })).toHaveLength(5);
  });
});
