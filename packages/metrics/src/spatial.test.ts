import { describe, expect, it } from "vitest";
import { FIELD_LENGTH_M, FIELD_WIDTH_M, YARD_M } from "@kinetics/field";
import type { StoredSample } from "@kinetics/telemetry";
import {
  athleteSpatial,
  baseCellOf,
  BASE_COLS,
  gridLimit,
  gridSpec,
  groupGrid,
  groupRegions,
  groupSpacing,
  hullOf,
  polygonArea,
  regionBox,
  regionOf,
  regionText,
  REGION_COUNT,
  simplify,
  SPATIAL_PARAMS,
  stepsIn,
  visitedArea,
  weightedPercentile,
  type AthleteSpatial,
} from "./spatial";
import { gen, T0 } from "./test-helpers";

/** Samples at fixed positions: (s, x, y) with optional accuracy and speed. */
function at(points: { s: number; x: number; y: number; hAcc?: number | null; speed?: number | null }[]): StoredSample[] {
  return points.map((p, i) => ({
    seq: i,
    t: new Date(T0 + Math.round(p.s * 1000)).toISOString(),
    receivedAt: new Date(T0 + Math.round(p.s * 1000) + 300).toISOString(),
    lat: null,
    lon: null,
    positionInput: "field",
    x: p.x,
    y: p.y,
    hAcc: p.hAcc === undefined ? 1 : p.hAcc,
    speed: p.speed === undefined ? 0 : p.speed,
    heading: null,
    hr: null,
    hrSource: null,
    battery: null,
    synthetic: true,
  }));
}

const still = (x: number, y: number, seconds: number, hz = 10, hAcc: number | null = 1) =>
  at(Array.from({ length: seconds * hz + 1 }, (_, i) => ({ s: i / hz, x, y, hAcc })));

const run = (samples: StoredSample[], fromS = 0, toS = 1e6, expectedIntervalS = 0.1) =>
  athleteSpatial({ samples, from: T0 + fromS * 1000, to: T0 + toS * 1000, expectedIntervalS, params: SPATIAL_PARAMS });

const cellsOf = (a: AthleteSpatial) => {
  const out: { i: number; s: number; m: number; hsr: number }[] = [];
  for (let k = 0; k < a.cells.length; k += 4) out.push({ i: a.cells[k]!, s: a.cells[k + 1]!, m: a.cells[k + 2]!, hsr: a.cells[k + 3]! });
  return out;
};

describe("grids and regions", () => {
  it("5-yard squares line up with the yard lines; coarser grids are whole multiples", () => {
    expect(gridSpec(5)).toMatchObject({ cols: 24, rows: 11, factor: 1 });
    expect(gridSpec(10)).toMatchObject({ cols: 12, rows: 6, factor: 2 });
    expect(gridSpec(20)).toMatchObject({ cols: 6, rows: 3, factor: 4 });
    expect(baseCellOf(0, 0)).toBe(0);
    expect(baseCellOf(5 * YARD_M - 0.01, 0)).toBe(0);
    expect(baseCellOf(5 * YARD_M, 0)).toBe(1);
    expect(baseCellOf(FIELD_LENGTH_M, FIELD_WIDTH_M)).toBe(11 * BASE_COLS - 1);
    expect(baseCellOf(-0.1, 10)).toBe(-1);
    expect(baseCellOf(10, FIELD_WIDTH_M + 0.1)).toBe(-1);
  });

  it("regions: end zones, 20-yard bands and the hash-mark thirds", () => {
    expect(REGION_COUNT).toBe(21);
    expect(regionOf(1, 1)).toBe(0);
    expect(regionText(0)).toBe("Left end zone, far sideline to hash");
    expect(regionOf(60 * YARD_M, FIELD_WIDTH_M / 2)).toBe(7 + 3);
    expect(regionText(10)).toBe("Between the 40s, between the hashes");
    expect(regionOf(FIELD_LENGTH_M, FIELD_WIDTH_M)).toBe(20);
    expect(regionOf(-1, 1)).toBe(-1);
    // Boxes tile the field.
    const area = Array.from({ length: 21 }, (_, i) => regionBox(i)).reduce((s, b) => s + b.w * b.h, 0);
    expect(area).toBeCloseTo(FIELD_LENGTH_M * FIELD_WIDTH_M, 6);
    const b = regionBox(10);
    expect(regionOf(b.x + b.w / 2, b.y + b.h / 2)).toBe(10);
  });
});

describe("athleteSpatial", () => {
  it("an athlete standing still: all time in one square, no distance, centroid and range at the spot", () => {
    const a = run(still(30, 10, 60));
    expect(a.onFieldS).toBeCloseTo(60, 5);
    expect(a.offFieldS).toBe(0);
    const c = cellsOf(a);
    expect(c).toHaveLength(1);
    expect(c[0]).toMatchObject({ i: baseCellOf(30, 10), s: 60, m: 0, hsr: 0 });
    expect(a.distanceM).toBe(0);
    expect(a.centroid).toEqual({ x: 30, y: 10 });
    expect(a.rangeX).toEqual([30, 30]);
    expect(a.quality).toMatchObject({ positions: 601, medianHAccM: 1, lowAccuracy: 0, accuracyUnknown: 0 });
    expect(a.route).toEqual([[30, 10, 30, 10]]);
  });

  it("distance comes from speed, not from position noise, and is placed where it happened", () => {
    // 4.8 m/s along x for 20 s with 1 m position noise at 10 Hz, device speed reported.
    const s = gen({ hz: 10, durationS: 20, speed: () => 4.8, noiseM: 1, hAcc: 2, seed: 3 });
    const a = run(s);
    expect(a.distanceM!).toBeCloseTo(96, 0);
    expect(a.hsrM!).toBeCloseTo(96, 0); // 4.8 m/s is above 4.47 m/s
    const c = cellsOf(a);
    // From x = 10 to 106 m: about 21 squares along the row of y = 20.
    expect(c.length).toBeGreaterThanOrEqual(20);
    expect(c.reduce((t, v) => t + v.m, 0)).toBeCloseTo(a.distanceM!, 0);
    expect(c.reduce((t, v) => t + v.s, 0)).toBeCloseTo(20, 1);
  });

  it("a gap is not filled in: no time, and the route is split", () => {
    const s = gen({ hz: 10, durationS: 30, speed: () => 2, hAcc: 2, skip: (t) => t > 10 && t < 20 });
    const a = run(s);
    expect(a.onFieldS).toBeCloseTo(20, 0);
    expect(a.route).toHaveLength(2);
    expect(a.quality.positionCoverage).toBeCloseTo(20 / 1e6, 4); // window here is the default, very long
  });

  it("positions with poor accuracy are left out and counted; unknown accuracy is used and counted", () => {
    const pts = [
      ...Array.from({ length: 11 }, (_, i) => ({ s: i, x: 20, y: 20, hAcc: 2 })),
      ...Array.from({ length: 5 }, (_, i) => ({ s: 11 + i, x: 20, y: 20, hAcc: 15 })),
      ...Array.from({ length: 5 }, (_, i) => ({ s: 16 + i, x: 20, y: 20, hAcc: null })),
    ];
    const a = run(at(pts), 0, 30, 1);
    expect(a.quality.lowAccuracy).toBe(5);
    expect(a.quality.accuracyUnknown).toBe(5);
    expect(a.quality.positions).toBe(16);
    expect(a.quality.medianHAccM).toBe(2);
    // 10 s, then a 6 s hole (left-out positions; over the 3 s gap rule at 1 Hz), then 4 s.
    expect(a.onFieldS).toBeCloseTo(14, 5);
  });

  it("time off the playing surface is counted separately", () => {
    const a = run(at([...Array.from({ length: 11 }, (_, i) => ({ s: i, x: 30, y: -3 })), ...Array.from({ length: 10 }, (_, i) => ({ s: 11 + i, x: 30, y: 5 }))]), 0, 30, 1);
    expect(a.offFieldS).toBeCloseTo(10, 5);
    expect(a.onFieldS).toBeCloseTo(10, 5); // the step from y = -3 to 5 has its midpoint at y = 1: on the field
  });

  it("only the window counts, clipped exactly", () => {
    const a = run(still(30, 10, 60), 10, 25);
    expect(a.onFieldS).toBeCloseTo(15, 5);
    expect(a.quality.positionCoverage).toBe(1);
    expect(a.track).toHaveLength(2 * stepsIn(T0 + 10_000, T0 + 25_000, 1));
  });

  it("snapshots are stored positions within half a step, never interpolated", () => {
    // 1 Hz positions at x = 10, 20, 30 …, then a hole from 5 s to 9 s.
    const s = at([0, 1, 2, 3, 4, 9, 10].map((t) => ({ s: t + 0.2, x: 10 + 10 * t, y: 5 })));
    const a = run(s, 0, 10, 1);
    expect(a.track.slice(0, 10)).toEqual([10, 5, 20, 5, 30, 5, 40, 5, 50, 5]);
    expect(a.track.slice(10, 18)).toEqual([null, null, null, null, null, null, null, null]); // 5–8 s
    expect(a.track.slice(18, 22)).toEqual([100, 5, 110, 5]);
  });
});

describe("helpers", () => {
  it("weighted percentiles", () => {
    expect(weightedPercentile([1, 2, 3], [1, 1, 8], 0.5)).toBe(3);
    expect(weightedPercentile([1, 2, 3], [5, 1, 1], 0.1)).toBe(1);
    expect(weightedPercentile([], [], 0.5)).toBeNull();
  });

  it("route simplification keeps corners and drops points on a line", () => {
    expect(simplify([0, 1, 2, 3], [0, 0, 0, 0], 0.25)).toEqual([0, 0, 3, 0]);
    expect(simplify([0, 1, 2, 2, 2], [0, 0, 0, 1, 2], 0.25)).toEqual([0, 0, 2, 0, 2, 2]);
    expect(simplify([0, 1, 2], [0, 0.2, 0], 0.25)).toEqual([0, 0, 2, 0]);
    expect(simplify([0, 1, 2], [0, 0.3, 0], 0.25)).toEqual([0, 0, 1, 0.3, 2, 0]);
  });

  it("hull and area", () => {
    const sq = hullOf([{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }, { x: 0, y: 10 }, { x: 5, y: 5 }]);
    expect(sq).toHaveLength(4);
    expect(polygonArea(sq)).toBe(100);
  });
});

describe("groups", () => {
  const q = (medianHAccM: number | null, positions = 100, accuracyUnknown = 0) => ({ quality: { positions, accuracyUnknown, medianHAccM } });

  it("the grid can be no finer than the worst typical accuracy; unknown accuracy rules out 5 yards", () => {
    expect(gridLimit([q(2.83), q(0.5)]).finest).toBe(5);
    expect(gridLimit([q(2.83), q(6.4)])).toMatchObject({ finest: 10, worstHAccM: 6.4 });
    expect(gridLimit([q(9.5)]).finest).toBe(20);
    expect(gridLimit([q(1), q(null)])).toMatchObject({ finest: 10, unknown: 1 });
    expect(gridLimit([q(1), q(1, 100, 80)])).toMatchObject({ finest: 10, unknown: 1 });
    expect(gridLimit([q(9.5, 0)]).finest).toBe(5); // no positions: does not limit
  });

  it("group grids sum the athletes and coarsen exactly", () => {
    const a = run(still(1, 1, 10)); // square 0
    const b = run(still(6 * YARD_M, 1, 20)); // square 1 (5–10 yd): same 10-yard square as a
    const g5 = groupGrid([a, b], 5, "time");
    expect(g5.values[0]).toBeCloseTo(10, 5);
    expect(g5.values[1]).toBeCloseTo(20, 5);
    expect(g5.visited).toBe(2);
    const g10 = groupGrid([a, b], 10, "time");
    expect(g10.values[0]).toBeCloseTo(30, 5);
    expect(g10.visited).toBe(1);
    expect(g10.athletes).toBe(2);
    const r = groupRegions([a, b], "time");
    expect(r.values[0]).toBeCloseTo(30, 5);
    expect(r.total).toBeCloseTo(30, 5);
  });

  it("visited area uses the smaller last row", () => {
    const a = run(still(1, FIELD_WIDTH_M - 0.5, 5));
    expect(visitedArea(a.cells, 5).squares).toBe(1);
    expect(visitedArea(a.cells, 5).areaM2).toBeCloseTo(5 * YARD_M * (FIELD_WIDTH_M - 10 * 5 * YARD_M), 6);
  });

  it("spacing: width, depth, hull area and nearest teammate from snapshots", () => {
    const mk = (id: string, x: number, y: number, hAcc = 1) => ({ deviceId: id, ...run(still(x, y, 10, 10, hAcc), 0, 10) });
    const s = groupSpacing([mk("a", 20, 10), mk("b", 30, 10), mk("c", 20, 30), mk("d", 30, 30)], SPATIAL_PARAMS);
    expect(s.withheld).toBeNull();
    expect(s.stepsUsed).toBe(11);
    expect(s.steps[0]).toMatchObject({ n: 4, widthM: 20, depthM: 10, hullAreaM2: 200, nearestM: 10, centroidX: 25, centroidY: 20 });
    expect(s.summary!.widthM).toEqual({ median: 20, p10: 20, p90: 20 });
    expect(s.nearestByAthlete).toEqual({ a: 10, b: 10, c: 10, d: 10 });
    expect(s.uncertaintyM).toBe(2);
  });

  it("spacing is withheld when accuracy does not permit it, or for fewer than 3 athletes", () => {
    const mk = (id: string, x: number, hAcc: number | null) => ({ deviceId: id, ...run(still(x, 10, 5, 10, hAcc), 0, 5) });
    expect(groupSpacing([mk("a", 10, 1), mk("b", 20, 1)], SPATIAL_PARAMS).withheld).toBe("too_few_athletes");
    const low = groupSpacing([mk("a", 10, 1), mk("b", 20, 1), mk("c", 30, 6.4)], SPATIAL_PARAMS);
    expect(low).toMatchObject({ withheld: "accuracy_too_low", worstHAccM: 6.4, uncertaintyM: 7.4, summary: null, stepsUsed: 0 });
    expect(groupSpacing([mk("a", 10, 1), mk("b", 20, 1), mk("c", 30, null)], SPATIAL_PARAMS).withheld).toBe("accuracy_unknown");
  });

  it("a step needs three quarters of the group on the field", () => {
    const mk = (id: string, x: number, seconds: number) => ({ deviceId: id, ...run(still(x, 10, seconds), 0, 10) });
    // Four athletes; two stop sending after 4 s: steps 5–10 have 2 of 4 (< 3).
    const s = groupSpacing([mk("a", 10, 10), mk("b", 20, 10), mk("c", 30, 4), mk("d", 40, 4)], SPATIAL_PARAMS);
    expect(s.minAthletes).toBe(3);
    expect(s.steps.slice(0, 5).every((x) => x !== null && x.n === 4)).toBe(true);
    expect(s.steps.slice(5).every((x) => x === null)).toBe(true);
  });
});
