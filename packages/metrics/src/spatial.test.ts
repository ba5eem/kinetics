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
    // 9.2 s is in the window; 10.2 s is after its end (10 s), so the 10 s step has no snapshot (#35).
    expect(a.track.slice(18, 22)).toEqual([100, 5, null, null]);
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

describe("audit regressions (P08-R01)", () => {
  /** Distance from a point to a polyline given as [x, y, x, y, …]. */
  const toLine = (px: number, py: number, line: number[]) => {
    if (line.length === 2) return Math.hypot(px - line[0]!, py - line[1]!);
    let best = Infinity;
    for (let i = 2; i < line.length; i += 2) {
      const [ax, ay, bx, by] = [line[i - 2]!, line[i - 1]!, line[i]!, line[i + 1]!];
      const L = (bx - ax) ** 2 + (by - ay) ** 2;
      const f = L === 0 ? 0 : Math.max(0, Math.min(1, ((px - ax) * (bx - ax) + (py - ay) * (by - ay)) / L));
      best = Math.min(best, Math.hypot(px - (ax + f * (bx - ax)), py - (ay + f * (by - ay))));
    }
    return best;
  };

  describe("#32 routes keep turns back along a straight line", () => {
    it("pure three-point out-and-back keeps the turn", () => {
      expect(simplify([10, 16, 12], [8, 8, 8], 0.25)).toEqual([10, 8, 16, 8, 12, 8]);
    });

    const fixtures: Record<string, { s: number; x: number; y: number }[]> = {
      outAndBack: [10, 16, 12].map((x, i) => ({ s: i, x, y: 8 })),
      overshoot: [10, 13, 16, 19, 22, 20.5, 19.5].map((x, i) => ({ s: i * 0.5, x, y: 8 })),
      coincidentEnds: [10, 14, 18, 14, 10].map((x, i) => ({ s: i * 0.5, x, y: 8 })),
      straight: Array.from({ length: 30 }, (_, i) => ({ s: i * 0.1, x: 10 + i * 0.5 + (i % 3 === 0 ? 0.004 : -0.003), y: 8.123 })),
    };
    for (const [name, pts] of Object.entries(fixtures)) {
      it(`every stored position is within 0.25 m of the route as sent (${name})`, () => {
        const a = athleteSpatial({ samples: at(pts.map((p) => ({ ...p, speed: null }))), from: T0, to: T0 + 60_000, expectedIntervalS: 1, params: SPATIAL_PARAMS });
        const sent = JSON.parse(JSON.stringify(a.route)) as number[][];
        expect(sent).toHaveLength(1);
        for (const p of pts) expect(toLine(p.x, p.y, sent[0]!)).toBeLessThanOrEqual(0.25);
        if (name === "outAndBack") expect(sent[0]).toEqual([10, 8, 16, 8, 12, 8]);
        if (name === "straight") expect(sent[0]!.length).toBe(4);
      });
    }

    it("no line connects across a gap", () => {
      const pts = [...[10, 16, 12].map((x, i) => ({ s: i, x, y: 8 })), ...[40, 41].map((x, i) => ({ s: 20 + i, x, y: 8 }))];
      const a = athleteSpatial({ samples: at(pts), from: T0, to: T0 + 60_000, expectedIntervalS: 1, params: SPATIAL_PARAMS });
      expect(a.route).toEqual([
        [10, 8, 16, 8, 12, 8],
        [40, 8, 41, 8],
      ]);
    });
  });

  describe("#33 speed from positions never crosses a missing-position stretch", () => {
    // Two stationary pairs, no device speed: x = 10 at 0 and 0.1 s, x = 50 at 5 and 5.1 s.
    const pairs = [
      { s: 0, x: 10 },
      { s: 0.1, x: 10 },
      { s: 5, x: 50 },
      { s: 5.1, x: 50 },
    ];
    const sample = (i: number, s: number, x: number | null, speed: number | null): StoredSample => ({
      ...at([{ s, x: x ?? 0, y: 20, speed }])[0]!,
      seq: i,
      x,
      y: x === null ? null : 20,
      hAcc: x === null ? null : 1,
    });
    const positionsOnly = pairs.map((p, i) => sample(i, p.s, p.x, null));
    const withSpeedOnly = [...positionsOnly, ...[1, 2, 3, 4].map((s, i) => sample(10 + i, s, null, 2))];

    for (const [name, samples] of [
      ["without speed-only samples", positionsOnly],
      ["with speed-only samples in the gap", withSpeedOnly],
    ] as const) {
      it(`two stationary runs have zero distance ${name}`, () => {
        const a = athleteSpatial({ samples, from: T0, to: T0 + 10_000, expectedIntervalS: 0.1, params: SPATIAL_PARAMS });
        expect(a.route).toHaveLength(2);
        expect(a.onFieldS).toBeCloseTo(0.2, 9);
        expect(a.distanceM).toBe(0);
        expect(a.hsrM).toBe(0);
        expect(cellsOf(a).every((c) => c.m === 0 && c.hsr === 0)).toBe(true);
        expect(groupRegions([a], "distance").total).toBe(0);
        expect(groupGrid([a], 5, "hsr").total).toBe(0);
      });
    }

    it("a gap exactly at the gap rule is an interval; just above it is not", () => {
      // Gap rule at 10 Hz: 2 s. Positions 10 m apart, 2.000 s and 2.001 s after the last.
      const mk = (gapMs: number) => [
        sample(0, 0, 10, null),
        sample(1, 0.1, 10, null),
        sample(2, 0.1 + gapMs / 1000, 20, null),
        sample(3, 0.2 + gapMs / 1000, 20, null),
      ];
      const atRule = athleteSpatial({ samples: mk(2000), from: T0, to: T0 + 10_000, expectedIntervalS: 0.1, params: SPATIAL_PARAMS });
      const above = athleteSpatial({ samples: mk(2001), from: T0, to: T0 + 10_000, expectedIntervalS: 0.1, params: SPATIAL_PARAMS });
      expect(atRule.route).toHaveLength(1);
      expect(atRule.onFieldS).toBeCloseTo(2.2, 9);
      expect(atRule.distanceM!).toBeGreaterThan(0);
      expect(above.route).toHaveLength(2);
      expect(above.onFieldS).toBeCloseTo(0.2, 9);
      expect(above.distanceM).toBe(0);
    });

    it("measured device speed is kept on moving runs", () => {
      // 3 m/s device speed while positions move 3 m/s; speed-only samples in between change nothing.
      const pts = Array.from({ length: 51 }, (_, i) => sample(i, i * 0.1, 10 + 0.3 * i, 3));
      const extra = [0.05, 1.05, 2.05].map((s, i) => sample(100 + i, s, null, 3));
      const a = athleteSpatial({ samples: [...pts, ...extra], from: T0, to: T0 + 5_000, expectedIntervalS: 0.1, params: SPATIAL_PARAMS });
      expect(a.distanceM!).toBeCloseTo(15, 6);
      expect(cellsOf(a).reduce((s, c) => s + c.m, 0)).toBeCloseTo(15, 6);
    });
  });

  describe("#34 group totals agree with athlete totals before display rounding", () => {
    // 15 s at 20 Hz along x from 0 at 6.096 m/s (2 yd/s) at y = 5: 301 samples including both ends.
    const track = (y: number) =>
      at(Array.from({ length: 301 }, (_, i) => ({ s: i / 20, x: (6.096 * i) / 20, y, speed: 6.096, hAcc: 1 })));
    const sum = (xs: number[]) => xs.reduce((s, v) => s + v, 0);

    for (const yards of [5, 10, 20] as const) {
      it(`time, distance and high-speed distance agree across athlete, region and ${yards}-yard grid totals`, () => {
        const a = run(track(5), 0, 15.0001, 0.05);
        expect(a.onFieldS).toBe(15);
        expect(a.distanceM!).toBeCloseTo(91.44, 6);
        const g = (m: "time" | "distance" | "hsr") => groupGrid([a], yards, m).total;
        const r = (m: "time" | "distance" | "hsr") => groupRegions([a], m).total;
        expect(g("time")).toBeCloseTo(15, 9);
        expect(r("time")).toBeCloseTo(15, 9);
        expect(g("distance")).toBeCloseTo(a.distanceM!, 2);
        expect(r("distance")).toBeCloseTo(a.distanceM!, 2);
        expect(g("hsr")).toBeCloseTo(a.hsrM!, 2);
        expect(r("hsr")).toBeCloseTo(a.hsrM!, 2);
      });
    }

    it("with several athletes the group equals the sum of athlete totals", () => {
      const as = [5, 20, 40].map((y) => run(track(y), 0, 15.0001, 0.05));
      for (const yards of [5, 10, 20] as const) {
        expect(groupGrid(as, yards, "time").total).toBeCloseTo(sum(as.map((a) => a.onFieldS)), 9);
        expect(groupGrid(as, yards, "distance").total).toBeCloseTo(sum(as.map((a) => a.distanceM!)), 2);
        expect(groupGrid(as, yards, "hsr").total).toBeCloseTo(sum(as.map((a) => a.hsrM!)), 2);
      }
      expect(groupRegions(as, "time").total).toBeCloseTo(45, 9);
    });

    it("a positive visit shorter than 50 ms still counts for coverage", () => {
      // 10 ms in one square, then a gap, then time elsewhere.
      const a = run(at([{ s: 0, x: 1, y: 1 }, { s: 0.01, x: 1, y: 1 }, { s: 10, x: 60, y: 30 }, { s: 11, x: 60, y: 30 }]), 0, 20, 0.1);
      expect(cellsOf(a).find((c) => c.i === baseCellOf(1, 1))!.s).toBe(0.01);
      expect(visitedArea(a.cells, 5).squares).toBe(2);
      expect(groupGrid([a], 5, "time").visited).toBe(2);
    });
  });

  describe("#35 spacing snapshots use only positions inside the window", () => {
    // Drill 0–2 s. Three athletes 6 m apart at 0.5 and 1.5 s (1 m accuracy); outside the window,
    // at −0.1 and 2.1 s, they are 3 m apart with 9 m accuracy.
    const athlete = (id: string, k: number, outside = true) => {
      const pts = [
        { s: 0.5, x: 20 + 6 * k, y: 20, hAcc: 1 },
        { s: 1.5, x: 20 + 6 * k, y: 20, hAcc: 1 },
        ...(outside
          ? [
              { s: -0.1, x: 20 + 3 * k, y: 20, hAcc: 9 },
              { s: 2.1, x: 20 + 3 * k, y: 20, hAcc: 9 },
            ]
          : []),
      ];
      return { deviceId: id, ...run(at(pts.sort((a, b) => a.s - b.s)), 0, 2, 1) };
    };

    it("positions strictly outside the window cannot change the spacing result", () => {
      const withOut = groupSpacing([athlete("a", 0), athlete("b", 1), athlete("c", 2)], SPATIAL_PARAMS);
      const without = groupSpacing([athlete("a", 0, false), athlete("b", 1, false), athlete("c", 2, false)], SPATIAL_PARAMS);
      expect(withOut).toEqual(without);
      expect(withOut.summary!.nearestM.median).toBe(6);
      expect(withOut.uncertaintyM).toBe(2); // the admitted samples' accuracy (1 m each)
      expect(withOut.steps.map((s) => s?.nearestM ?? null)).toEqual([6, 6, 6]);
      expect(withOut.worstHAccM).toBe(1);
    });

    it("the spacing accuracy rule rests on the fixes the snapshots used", () => {
      // In-window fixes at 1 m, except the ones nearest each step, which report 7 m: spacing is withheld.
      const mk = (id: string, k: number) => {
        const pts = Array.from({ length: 21 }, (_, i) => ({ s: i / 10, x: 20 + 6 * k, y: 20, hAcc: i % 10 === 0 ? 7 : 1 }));
        return { deviceId: id, ...run(at(pts), 0, 2, 0.1) };
      };
      const g = [mk("a", 0), mk("b", 1), mk("c", 2)];
      expect(g[0]!.quality.medianHAccM).toBe(1);
      expect(g[0]!.trackHAcc).toEqual({ medianM: 7, unknown: 0, n: 3 });
      expect(groupSpacing(g, SPATIAL_PARAMS)).toMatchObject({ withheld: "accuracy_too_low", worstHAccM: 7, uncertaintyM: 14 });
    });

    it("pre-start, after-end, exact-start, exact-end and an edge with nothing within half a step", () => {
      const a = run(at([{ s: -0.2, x: 30, y: 10 }, { s: 0, x: 31, y: 10 }, { s: 1.6, x: 32, y: 10 }, { s: 2, x: 33, y: 10 }, { s: 3.3, x: 34, y: 10 }]), 0, 3, 1);
      // Steps at 0, 1, 2, 3 s: the fix exactly at the start is used (not the pre-start one); 1 s has nothing
      // within 0.5 s; 2 s uses the fix at 2 s; 3 s has nothing in the window (3.3 s is after the end).
      expect(a.track).toEqual([31, 10, null, null, 33, 10, null, null]);
      // The last step is at the window end: a fix stamped exactly then is used for it, and its accuracy is reported.
      const b = run(at([{ s: 0.4, x: 30, y: 10, hAcc: 1 }, { s: 1, x: 31, y: 10, hAcc: 3 }]), 0, 1, 1);
      expect(b.track).toEqual([30, 10, 31, 10]);
      expect(b.trackHAcc).toEqual({ medianM: 2, unknown: 0, n: 2 });
      // A pre-start fix never stands in for the first step.
      const c = run(at([{ s: -0.1, x: 30, y: 10 }, { s: 0.7, x: 31, y: 10 }]), 0, 2, 1);
      expect(c.track.slice(0, 2)).toEqual([null, null]);
    });
  });
});
