import { describe, expect, it } from "vitest";
import { YARD_M } from "@kinetics/field";
import type { SpatialAthleteRow, SpatialWindow } from "@kinetics/metrics";
import { parseReplayQuery } from "./replay";
import {
  activeRoutes,
  windowKeyOf,
  DEFAULT_QUERY,
  fmtShare,
  gridOptions,
  gridUsed,
  parseSpatialQuery,
  rangeAlongText,
  spacingMomentText,
  replayLinkOf,
  spatialLinkQuery,
  spatialQuery,
  thinSeries,
  yardLineText,
} from "./spatial-view";

const athlete = (medianHAccM: number | null, positions = 100): SpatialAthleteRow =>
  ({ quality: { positions, accuracyUnknown: medianHAccM === null ? positions : 0, medianHAccM }, cells: [], regions: [], track: [], route: [] }) as unknown as SpatialAthleteRow;

describe("spatial view URL", () => {
  it("round-trips the view and ignores bad values", () => {
    const q = { ...DEFAULT_QUERY, window: "evt_1", group: "Offense", mode: "routes" as const, measure: "hsr" as const, grid: 10 as const, routes: ["a", "b"] };
    expect(parseSpatialQuery(`?${spatialQuery(q, "dark")}`)).toEqual(q);
    expect(parseSpatialQuery("?mode=x&measure=y&grid=7&window=bad%20id&routes=a,a,b%20c,d,e,f,g")).toEqual({ ...DEFAULT_QUERY, routes: ["a", "d", "e", "f"] });
    // A range (device time) overrides the window; a range under a second is ignored.
    expect(parseSpatialQuery("?window=evt_1&start=1000&end=61000")).toMatchObject({ window: "evt_1", start: 1000, end: 61000 });
    expect(spatialQuery({ ...DEFAULT_QUERY, window: "evt_1", start: 1000, end: 61000 }, "light")).toBe("start=1000&end=61000&theme=light");
    expect(parseSpatialQuery("?start=1000&end=1500")).toMatchObject({ start: null, end: null });
  });

  it("links from and to the replay keep the time range and the athletes", () => {
    expect(spatialLinkQuery({ start: 5000, end: 9000 }, ["a", "b"], "dark")).toBe("start=5000&end=9000&mode=routes&routes=a%2Cb&theme=dark");
    expect(parseSpatialQuery("?focus=a,b")).toMatchObject({ routes: ["a", "b"] });
    const w = (kind: SpatialWindow["kind"]): SpatialWindow => ({ id: "evt_9", kind, label: "X", from: "2026-01-01T00:00:10.000Z", to: "2026-01-01T00:00:40.000Z", open: false });
    expect(replayLinkOf("ses_1", w("drill"), ["a", "b", "c", "d"], "light")).toBe("/sessions/ses_1/replay?drill=evt_9&focus=a%2Cb%2Cc&theme=light");
    const range = replayLinkOf("ses_1", w("range"), [], "light");
    expect(range).toContain(`start=${Date.parse("2026-01-01T00:00:10Z")}`);
    // The replay turns start/end (device time) into its own range, relative to the recording start.
    const t0 = Date.parse("2026-01-01T00:00:00Z");
    expect(parseReplayQuery(range.slice(range.indexOf("?")), 60_000, t0).range).toEqual({ from: 10_000, to: 40_000 });
  });
});

describe("spatial view text", () => {
  it("yard lines as a coach reads them", () => {
    expect(yardLineText(5)).toBe("left end zone");
    expect(yardLineText(10 * YARD_M)).toBe("left goal line");
    expect(yardLineText(35 * YARD_M)).toBe("left 25");
    expect(yardLineText(60 * YARD_M)).toBe("50");
    expect(yardLineText(80 * YARD_M)).toBe("right 30");
    expect(yardLineText(115 * YARD_M)).toBe("right end zone");
    expect(rangeAlongText([35 * YARD_M, 80 * YARD_M])).toBe("left 25 to right 30");
    expect(rangeAlongText(null)).toBe("—");
  });

  it("shares never round a real value down to 0 %", () => {
    expect(fmtShare(1, 300)).toBe("<1%");
    expect(fmtShare(0, 300)).toBe("0%");
    expect(fmtShare(30, 300)).toBe("10%");
    expect(fmtShare(1, 0)).toBe("—");
  });

  it("grids finer than the accuracy are offered as unavailable, with the reason", () => {
    const opts = gridOptions([athlete(2.8), athlete(6.4)]);
    expect(opts.map((o) => [o.id, o.unavailable !== null])).toEqual([["5", true], ["10", false], ["20", false]]);
    expect(opts[0]!.unavailable).toContain("6.4 m");
    expect(gridOptions([athlete(1), athlete(null)])[0]!.unavailable).toContain("without reported accuracy");
    expect(gridUsed(5, [athlete(6.4)])).toBe(10);
    expect(gridUsed(20, [athlete(1)])).toBe(20);
    expect(gridUsed(null, [athlete(1)])).toBe(5);
  });
});

describe("thinSeries", () => {
  it("keeps each column's lowest and highest value and breaks at missing steps", () => {
    const v = [1, 9, 2, 3, null, null, 4, 5];
    expect(thinSeries(v, 8)).toEqual([[{ i: 0, v: 1 }, { i: 1, v: 9 }, { i: 2, v: 2 }, { i: 3, v: 3 }], [{ i: 6, v: 4 }, { i: 7, v: 5 }]]);
    const thin = thinSeries([1, 9, 2, 3], 2);
    expect(thin).toEqual([[{ i: 0, v: 1 }, { i: 1, v: 9 }, { i: 2, v: 2 }, { i: 3, v: 3 }]]);
    expect(thinSeries([5, 5, 5, 5], 2)[0]).toHaveLength(2);
  });
});

describe("route choices in the loaded window (#38)", () => {
  const ath = (id: string, positions: number) => ({ deviceId: id, quality: { positions } }) as unknown as SpatialAthleteRow;
  it("keeps only athletes with positions in the window, in the order chosen", () => {
    const drillB = [ath("d1", 0), ath("d2", 0), ath("d5", 40), ath("d6", 12)];
    expect(activeRoutes(["d1", "d2", "d3", "d4"], drillB)).toEqual([]);
    expect(activeRoutes(["d6", "d1", "d5"], drillB)).toEqual(["d6", "d5"]);
    expect(activeRoutes(["gone"], drillB)).toEqual([]);
  });
  it("keys the loaded data by window or range, not by routes", () => {
    expect(windowKeyOf({ window: "d1", start: null, end: null })).toBe("window=d1");
    expect(windowKeyOf({ window: "session", start: 5, end: 9 })).toBe("start=5&end=9");
  });
});

describe("spacing moment readout (P08-R01 #39)", () => {
  const step = { n: 6, widthM: 30 * 0.9144, depthM: 12 * 0.9144, hullAreaM2: 100, nearestM: 8.14 * 0.9144, centroidX: 50 * 0.9144, centroidY: 20 };
  it("gives every value at the chosen second, and marks the first and last snapshots", () => {
    expect(spacingMomentText(step, 5, 40, 1000)).toBe("At 0:05: 6 athletes on the field · width 30 yd · depth 12 yd · nearest teammate 8.1 yd · centre left 40");
    expect(spacingMomentText(step, 0, 40, 1000)).toMatch(/^At 0:00 \(first snapshot\): 6 athletes/);
    expect(spacingMomentText(step, 39, 40, 1000)).toMatch(/^At 0:39 \(last snapshot\): 6 athletes/);
    expect(spacingMomentText(step, 0, 1, 1000)).toMatch(/^At 0:00: /);
  });
  it("says a missing snapshot is missing, never a value", () => {
    const t = spacingMomentText(null, 7, 40, 1000);
    expect(t).toBe("At 0:07: no snapshot, too few athletes on the field (values not available).");
    expect(t).not.toMatch(/\d+ yd/);
  });
});
