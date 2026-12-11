import { describe, expect, it } from "vitest";
import { YARD_M } from "@kinetics/field";
import type { StoredSample } from "@kinetics/telemetry";
import type { DeviceView, HistoryPoint } from "./live-state";
import {
  COVERAGE_CELL_M,
  COVERAGE_COLS,
  COVERAGE_ROWS,
  HR_BANDS,
  SPEED_BANDS,
  accuracySummary,
  availability,
  bandOf,
  convexHull,
  coverageCellText,
  coverageOf,
  spacingOf,
  spacingPoints,
  trailRuns,
} from "./field-modes";

const sample = (over: Partial<StoredSample> = {}): StoredSample => ({
  seq: 1, t: "2026-01-11T15:00:00.000Z", receivedAt: "2026-01-11T15:00:00.100Z", lat: null, lon: null, positionInput: "field",
  x: 50, y: 20, hAcc: 2, speed: 3, heading: 90, hr: null, hrSource: null, battery: null, synthetic: true, ...over,
});
const dev = (id: string, over: Partial<DeviceView> = {}): DeviceView => ({
  deviceId: id, athleteId: `a-${id}`, athleteLabel: `Synthetic ${id}`, marker: id, team: null, playingPosition: null,
  capabilities: { position: true, speed: true, heading: true, hr: false, battery: false }, expectedIntervalS: 1, synthetic: true,
  counters: { accepted: 1, duplicates: 0, late: 0 }, state: "live", lastReceivedAt: "2026-01-11T15:00:00.100Z",
  latest: sample(), lastFix: { x: 50, y: 20, t: "2026-01-11T15:00:00.000Z" }, ...over,
});
const at = (id: string, x: number, y: number, hAcc: number | null = 2) => dev(id, { latest: sample({ x, y, hAcc }), lastFix: { x, y, t: "2026-01-11T15:00:00.000Z" } });
const pt = (t: number, x: number | null, y: number | null, speed: number | null = 1, hr: number | null = null): HistoryPoint => ({ t, x, y, speed, hr });

describe("display bands", () => {
  it("puts values in speed bands by mph and heart-rate bands by bpm; unknown stays unknown", () => {
    const mps = (mph: number) => mph * 0.44704;
    expect(bandOf(SPEED_BANDS, 0)).toBe(0);
    expect(bandOf(SPEED_BANDS, mps(3.9))).toBe(0);
    expect(bandOf(SPEED_BANDS, mps(4.01))).toBe(1);
    expect(bandOf(SPEED_BANDS, mps(12.5))).toBe(3);
    expect(bandOf(SPEED_BANDS, mps(22))).toBe(4);
    expect(bandOf(HR_BANDS, 99)).toBe(0);
    expect(bandOf(HR_BANDS, 130)).toBe(2);
    expect(bandOf(HR_BANDS, 205)).toBe(4);
    expect(bandOf(SPEED_BANDS, null)).toBeNull();
    // order is carried by line width too, not only colour
    for (const bands of [SPEED_BANDS, HR_BANDS]) for (let i = 1; i < bands.length; i++) expect(bands[i]!.width).toBeGreaterThan(bands[i - 1]!.width);
  });
});

describe("movement history runs", () => {
  const h = Array.from({ length: 101 }, (_, i) => pt(i * 100, i * 0.1, 5, i < 50 ? 1 : 4)); // 10 Hz for 10 s

  it("keeps received positions in the window, split by band", () => {
    const runs = trailRuns(h, 10_000, 10_000, (p) => p.speed, SPEED_BANDS, { buckets: 1 });
    expect(runs.map((r) => r.band)).toEqual([0, 2]);
    // continuous: the second run starts where the first ended
    const a = runs[0]!.pts;
    expect(runs[1]!.pts.slice(0, 2)).toEqual(a.slice(-2));
    expect(runs[0]!.pts.length / 2 + runs[1]!.pts.length / 2 - 1).toBe(101);
  });

  it("breaks at gaps and missing positions and never interpolates", () => {
    const g = [pt(0, 0, 0), pt(100, 1, 0), pt(5000, 9, 0), pt(5100, 10, 0), pt(5200, null, null), pt(5300, 12, 0), pt(5400, 13, 0)];
    const runs = trailRuns(g, 6000, 10_000, null, null, { buckets: 1 });
    expect(runs.map((r) => r.pts)).toEqual([[0, 0, 1, 0], [9, 0, 10, 0], [12, 0, 13, 0]]);
  });

  it("thins long windows to a bounded number of points, keeping the newest", () => {
    const long = Array.from({ length: 1801 }, (_, i) => pt(i * 100, i * 0.01, 5));
    const runs = trailRuns(long, 180_000, 180_000, null, null, { buckets: 1, maxPoints: 360 });
    const n = runs.reduce((s, r) => s + r.pts.length / 2, 0);
    expect(n).toBeLessThanOrEqual(362);
    const last = runs[runs.length - 1]!.pts;
    expect(last.slice(-2)).toEqual([18, 5]);
  });

  it("fades older history in steps", () => {
    const runs = trailRuns(h, 10_000, 10_000, null, null, { buckets: 5 });
    expect(runs.length).toBe(5);
    expect(runs[0]!.age01).toBeGreaterThan(runs[4]!.age01);
  });
});

describe("coverage", () => {
  it("adds time per 5-yard square from received positions, ignoring gaps and time off the playing surface", () => {
    const a = [pt(0, 1, 1), pt(1000, 1, 1), pt(2000, 1, 1)]; // 2 s in the first square
    const b = [pt(0, COVERAGE_CELL_M + 1, 1), pt(1000, COVERAGE_CELL_M + 1, 1), pt(9000, COVERAGE_CELL_M + 1, 1)]; // 1 s, then a gap
    const off = [pt(0, -2, 1), pt(1000, -2, 1)];
    const c = coverageOf([a, b, off], 10_000, 60_000);
    expect(c.seconds[0]).toBe(2);
    expect(c.seconds[1]).toBe(1);
    expect(c.totalS).toBe(3);
    expect(c.visited).toBe(2);
    expect(c.athletes).toBe(2);
    expect(c.seconds.length).toBe(COVERAGE_COLS * COVERAGE_ROWS);
  });

  it("counts only the window", () => {
    const a = [pt(0, 1, 1), pt(1000, 1, 1), pt(50_000, 1, 1), pt(51_000, 1, 1)];
    expect(coverageOf([a], 51_000, 10_000).totalS).toBe(1);
  });

  it("names squares by yard lines", () => {
    expect(COVERAGE_COLS).toBe(24);
    expect(COVERAGE_ROWS).toBe(11);
    expect(coverageCellText(0, 0)).toBe("left end zone, at the far sideline");
    expect(coverageCellText(4, 3)).toBe("between the 10 and 15 yard lines, 15–20 yd from the far sideline");
    expect(coverageCellText(12, 10)).toBe("between the 50 and 45 yard lines, at the near sideline");
  });
});

describe("formation spacing", () => {
  it("needs three live athletes", () => {
    expect(spacingOf(spacingPoints([at("1", 0, 0), at("2", 10, 0)]))).toBeNull();
  });

  it("measures width across, depth along, and nearest teammates", () => {
    const s = spacingOf(spacingPoints([at("1", 40, 10, 2), at("2", 40, 30, 4), at("3", 50, 20, null), at("4", 45, 20, 2)]))!;
    expect(s.n).toBe(4);
    expect(s.widthM).toBe(20);
    expect(s.depthM).toBe(10);
    expect(s.hull.length).toBe(3); // #4 is inside
    const n4 = s.nearest.find((n) => n.id === "4")!;
    expect(n4.to).toBe("3");
    expect(n4.d).toBe(5);
    expect(s.medianAccM).toBe(2);
    expect(s.maxAccM).toBe(4);
    expect(s.noAcc).toBe(1);
  });

  it("leaves out athletes on the sideline or in the team area", () => {
    const pts = spacingPoints([at("1", 40, 10), at("2", 50, 20), at("3", 45, -1.5), at("4", 60, 49.5)]);
    expect(pts.map((p) => p.id)).toEqual(["1", "2"]);
  });

  it("leaves out athletes that are not live or have no fix", () => {
    const pts = spacingPoints([at("1", 0, 0), dev("2", { state: "stale" }), dev("3", { latest: sample({ x: null, y: null }) })]);
    expect(pts.map((p) => p.id)).toEqual(["1"]);
  });

  it("convex hull of a square with an inside point", () => {
    const hull = convexHull([{ x: 0, y: 0 }, { x: 2, y: 0 }, { x: 2, y: 2 }, { x: 0, y: 2 }, { x: 1, y: 1 }]);
    expect(hull).toHaveLength(4);
  });
});

describe("accuracy summary", () => {
  it("reports median, best and worst of the live positions, and who reports none", () => {
    const a = accuracySummary([at("1", 0, 0, 1.5), at("2", 0, 0, 6), at("3", 0, 0, 2.5), at("4", 0, 0, null), dev("5", { state: "offline" })]);
    expect(a).toEqual({ live: 4, reporting: 3, medianM: 2.5, best: { marker: "1", m: 1.5 }, worst: { marker: "2", m: 6 } });
    expect(accuracySummary([at("1", 0, 0, null)]).medianM).toBeNull();
  });
});

describe("mode availability", () => {
  it("disables modes whose measurements do not exist, with a reason", () => {
    const list = [at("1", 1, 1), at("2", 5, 5), at("3", 9, 9)];
    const a = availability(list, {});
    expect(a.speed).toBeNull();
    expect(a.hr).toBe("No device in this session reports heart rate.");
    expect(a.coverage).toBeNull();
    expect(a.spacing).toBeNull();
    expect(a.accuracy).toBeNull();

    const hrCap = list.map((d) => ({ ...d, capabilities: { ...d.capabilities, hr: true } }));
    expect(availability(hrCap, {}).hr).toBe("No heart-rate reading has arrived yet.");
    expect(availability(hrCap, { "1": [pt(0, 1, 1, 1, 120)] }).hr).toBeNull();

    const noSpeed = list.map((d) => ({ ...d, capabilities: { ...d.capabilities, speed: false } }));
    expect(availability(noSpeed, {}).speed).toBe("No device in this session reports speed.");
    expect(availability(list.slice(0, 2), {}).spacing).toMatch(/at least 3/);
    expect(availability([at("1", 1, 1, null)], {}).accuracy).toMatch(/accuracy/);
    expect(YARD_M).toBeCloseTo(0.9144);
  });
});
