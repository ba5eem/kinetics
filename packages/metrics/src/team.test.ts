import { describe, expect, it } from "vitest";
import type { SessionDevice, SessionSummary } from "@kinetics/telemetry";
import { historyEntries, type HistoryEntry, type SensorClass } from "./athlete";
import { DEFAULT_PARAMS, type MetricValue } from "./metrics";
import type { MetricsWindow } from "./session";
import {
  MEDIAN_CI_MIN_N,
  acrossSessions,
  attendance,
  drillIntensity,
  medianCi,
  participationOf,
  perMinute,
  positionGroupOf,
  quantile,
  statOf,
  summarize,
  teamActivities,
} from "./team";
import { gen, T0 } from "./test-helpers";

/* P05-M03: team summaries, uncertainty, participation, drill intensity and sessions over time. */

const VEST10: SensorClass = { key: "syn|field|10|spd", label: "Synthetic · Field coordinates · about 10 Hz · device speed", synthetic: true, position: "field", rateBand: 10, deviceSpeed: true };
const WATCH1: SensorClass = { key: "syn|geographic|1|spd", label: "Synthetic · GNSS · about 1 Hz · device speed", synthetic: true, position: "geographic", rateBand: 1, deviceSpeed: true };

const win = (id: string, kind: "session" | "drill", fromS: number, toS: number, label: string | null = null, day = 0): MetricsWindow => ({
  id,
  kind,
  label,
  from: new Date(T0 + day * 86_400_000 + fromS * 1000).toISOString(),
  to: new Date(T0 + day * 86_400_000 + toS * 1000).toISOString(),
  open: false,
});

const mv = (id: string, value: number | null, unit = "m", reason: MetricValue["reason"] = null): MetricValue => ({ id, version: "v0", value, unit, reason: value === null ? (reason ?? "no_movement_data") : null, flags: [] });

/** A hand-made entry: only what the team functions read. */
function entry(o: {
  marker: number;
  session?: string;
  day?: number;
  window?: MetricsWindow;
  position?: string | null;
  team?: string | null;
  distance?: number | null;
  hsr?: number | null;
  hr?: number | null;
  coverage?: number;
  sensor?: SensorClass;
  hrProvenance?: "synthetic" | "measured" | null;
}): HistoryEntry {
  const w = o.window ?? win("session", "session", 0, 600, null, o.day ?? 0);
  const sessionId = o.session ?? "s1";
  return {
    key: `${sessionId}/${w.id}/${o.marker}`,
    sessionId,
    sessionName: `Practice ${sessionId}`,
    sessionStartedAt: w.from,
    synthetic: true,
    window: w,
    deviceId: `dev-${o.marker}`,
    athleteId: `ath-${o.marker}`,
    athleteLabel: `Synthetic ${o.marker}`,
    marker: String(o.marker),
    team: o.team === undefined ? "Offense" : o.team,
    playingPosition: o.position === undefined ? "WR" : o.position,
    sensor: o.sensor ?? VEST10,
    hrMaxBpm: null,
    durationS: (Date.parse(w.to) - Date.parse(w.from)) / 1000,
    truncated: false,
    quality: {
      coverage: o.coverage ?? 1,
      movementSamples: 6000,
      effectiveHz: 10,
      medianAccuracyM: 1,
      gaps: 0,
      longestGapS: 0,
      lowAccuracy: 0,
      accuracyUnknown: 0,
      duplicates: 0,
      outOfOrder: 0,
      speedSource: "device",
      maxGapS: 2,
      hrCoverage: o.hr == null ? null : 1,
      hrProvenance: o.hrProvenance === undefined ? (o.hr == null ? null : "synthetic") : o.hrProvenance,
    },
    metrics: [mv("distance", o.distance === undefined ? 1000 : o.distance), mv("distance.hsr", o.hsr === undefined ? 100 : o.hsr), mv("hr.mean", o.hr ?? null, "bpm", o.hr === undefined ? "no_hr_sensor" : "no_hr_data")],
    sprints: [],
    hrZones: { id: "hr.zones", version: "v0", seconds: null, reason: "hr_max_not_set", flags: [] },
  };
}

describe("statistics", () => {
  it("quantiles interpolate between order statistics (type 7)", () => {
    expect(quantile([], 0.5)).toBeNull();
    expect(quantile([4], 0.25)).toBe(4);
    expect(quantile([1, 2, 3, 4], 0.5)).toBe(2.5);
    expect(quantile([1, 2, 3, 4], 0.25)).toBe(1.75);
    expect(quantile([1, 2, 3, 4], 0.75)).toBe(3.25);
  });

  it("gives a distribution-free 95 % interval for the median only from 6 values", () => {
    expect(MEDIAN_CI_MIN_N).toBe(6);
    expect(medianCi([1, 2, 3, 4, 5])).toBeNull(); // best possible coverage 93.75 %
    const six = medianCi([1, 2, 3, 4, 5, 6])!;
    expect([six.low, six.high]).toEqual([1, 6]);
    expect(six.coverage).toBeCloseTo(1 - 2 / 64, 6); // 96.9 %
    // n = 20: x(6) and x(15), coverage 95.9 % (binomial tables).
    const xs = Array.from({ length: 20 }, (_, i) => i + 1);
    const ci = medianCi(xs)!;
    expect([ci.low, ci.high]).toEqual([6, 15]);
    expect(ci.coverage).toBeCloseTo(0.9586, 3);
    expect(ci.coverage).toBeGreaterThanOrEqual(0.95);
  });

  it("summarises values with n, quartiles, range and interval", () => {
    const s = statOf([5, 1, 3]);
    expect(s).toMatchObject({ n: 3, median: 3, min: 1, max: 5, q1: 2, q3: 4, ci: null });
    expect(statOf([])).toMatchObject({ n: 0, median: null, min: null, ci: null });
  });
});

describe("per-minute rates", () => {
  it("divide by measured time, and need a minute of it", () => {
    const e = entry({ marker: 1, distance: 900, coverage: 0.5 }); // 600 s window, 300 s measured
    expect(perMinute(e, "distance", "distance.rate").value).toBeCloseTo(180, 6);
    const short = entry({ marker: 2, distance: 50, coverage: 0.05 }); // 30 s measured
    expect(perMinute(short, "distance", "distance.rate")).toMatchObject({ value: null, reason: "window_too_short" });
    const none = entry({ marker: 3, distance: null });
    expect(perMinute(none, "distance", "distance.rate")).toMatchObject({ value: null, reason: "no_movement_data" });
  });
});

describe("group summaries", () => {
  it("count missing values by reason and never as 0", () => {
    const es = [entry({ marker: 1, distance: 1000 }), entry({ marker: 2, distance: 1200 }), entry({ marker: 3, distance: null })];
    const [g] = summarize(es, "distance", "team");
    expect(g!.total).toBe(3);
    expect(g!.missing).toEqual([{ reason: "no_movement_data", count: 1 }]);
    expect(g!.splits).toHaveLength(1);
    expect(g!.splits[0]).toMatchObject({ n: 2, median: 1100, min: 1000, max: 1200 });
  });

  it("split a group measured by different kinds of device, never combine them", () => {
    const es = [entry({ marker: 1, distance: 1000 }), entry({ marker: 2, distance: 1100 }), entry({ marker: 3, distance: 2000, sensor: WATCH1 })];
    const [g] = summarize(es, "distance", "team");
    expect(g!.splits.map((s) => [s.comparison, s.n])).toEqual([
      [VEST10.key, 2],
      [WATCH1.key, 1],
    ]);
  });

  it("split heart rate by source (simulated vs measured)", () => {
    const es = [entry({ marker: 1, hr: 150 }), entry({ marker: 2, hr: 140, hrProvenance: "measured" }), entry({ marker: 3 })];
    const [g] = summarize(es, "hr.mean", "team");
    expect(g!.splits).toHaveLength(2);
    expect(g!.missing).toEqual([{ reason: "no_hr_sensor", count: 1 }]);
    expect(g!.splits.map((s) => s.comparisonLabel).sort()).toEqual(["Synthetic · heart rate measured", "Synthetic · heart rate simulated"]);
  });

  it("group by position group in a fixed order, and list values in roster order, not by value", () => {
    const es = [
      entry({ marker: 22, position: "CB", distance: 900 }),
      entry({ marker: 7, position: "WR", distance: 1500 }),
      entry({ marker: 3, position: "WR", distance: 1200 }),
      entry({ marker: 80, position: null, distance: 800 }),
      entry({ marker: 1, position: "QB", distance: 700 }),
    ];
    const gs = summarize(es, "distance", "position");
    expect(gs.map((g) => g.group.label)).toEqual(["Backs", "Receivers", "Defensive backs", "No position"]);
    expect(gs[1]!.splits[0]!.values.map((v) => v.marker)).toEqual(["3", "7"]);
    expect(positionGroupOf("XYZ")).toEqual({ id: "position:XYZ", label: "XYZ" });
  });

  it("group by the team recorded in the session", () => {
    const gs = summarize([entry({ marker: 1, team: "Offense" }), entry({ marker: 2, team: "Defense" }), entry({ marker: 3, team: null })], "distance", "label");
    expect(gs.map((g) => g.group.label)).toEqual(["Defense", "Offense", "No team"]);
  });
});

describe("participation and drill intensity", () => {
  it("counts athletes with data and full coverage, and lists the gaps", () => {
    const p = participationOf([entry({ marker: 5, coverage: 1 }), entry({ marker: 2, coverage: 0.5 }), entry({ marker: 9, coverage: 0 })]);
    expect(p).toMatchObject({ registered: 3, withData: 2, fullCoverage: 1, medianCoverage: 0.5 });
    expect(p.gaps.map((g) => g.marker)).toEqual(["2", "9"]);
  });

  it("gives each drill its per-minute rates from the drill's own entries", () => {
    const w1 = win("d1", "drill", 0, 300, "Routes");
    const w2 = win("d2", "drill", 300, 900, "Gassers");
    const whole = win("session", "session", 0, 900);
    const es = [
      entry({ marker: 1, window: w1, distance: 300 }),
      entry({ marker: 2, window: w1, distance: 500 }),
      entry({ marker: 1, window: w2, distance: 1800 }),
      entry({ marker: 2, window: w2, distance: 1200 }),
      entry({ marker: 1, window: whole, distance: 2100 }),
    ];
    const d = drillIntensity(es, [whole, w1, w2]);
    expect(d.map((x) => x.window.label)).toEqual(["Routes", "Gassers"]);
    expect(d[0]!.durationS).toBe(300);
    expect(d[0]!.rate.splits[0]!.median).toBeCloseTo(80, 6); // 60 and 100 m/min
    expect(d[1]!.rate.splits[0]!.median).toBeCloseTo(150, 6); // 180 and 120 m/min
  });
});

describe("across sessions", () => {
  const day = (d: number, toS = 600) => win("session", "session", 0, toS, null, d);

  it("one point per session, oldest first, with care when the athletes or window lengths differ", () => {
    const es = [
      ...[1, 2, 3, 4].map((m) => entry({ marker: m, session: "a", window: day(0), distance: 1000 + m })),
      ...[1, 2, 3, 4].map((m) => entry({ marker: m, session: "b", window: day(1), distance: 1100 + m })),
      ...[5].map((m) => entry({ marker: m, session: "c", window: day(2, 1200), distance: 2000 })),
    ];
    const [series] = acrossSessions(es, "distance");
    expect(series!.points.map((p) => p.sessionId)).toEqual(["a", "b", "c"]);
    expect(series!.points[1]!.care).toEqual(["no_interval"]);
    expect(series!.points[2]!.care).toEqual(["duration", "fewer_athletes", "different_athletes", "no_interval"]);
    // Rates depend on the window length too (shorter windows show higher rates): same caveat.
    expect(acrossSessions(es, "distance.rate")[0]!.points[2]!.care).toContain("duration");
    // No athlete has a heart rate: the series stays, every session n = 0 with its total and missing count, no statistics.
    const [hr] = acrossSessions(es, "hr.mean");
    expect(hr!.withValues).toBe(0);
    expect(hr!.points.map((p) => [p.sessionId, p.stat.n, p.total, p.missing, p.stat.median, p.stat.ci, p.care])).toEqual([
      ["a", 0, 4, 4, null, null, []],
      ["b", 0, 4, 4, null, null, []],
      ["c", 0, 1, 1, null, null, []],
    ]);
  });

  it("keeps a session where nobody has a value, with n = 0, and says the next comparison skips it (#13)", () => {
    const es = [
      entry({ marker: 1, session: "a", window: day(0), distance: 3 }),
      entry({ marker: 1, session: "b", window: day(1), distance: null }),
      entry({ marker: 1, session: "c", window: day(2), distance: 4 }),
    ];
    const [series] = acrossSessions(es, "distance");
    expect(series!.points.map((p) => p.sessionId)).toEqual(["a", "b", "c"]);
    expect(series!.withValues).toBe(2);
    const [a, b, c] = series!.points;
    expect(b).toMatchObject({ total: 1, missing: 1, care: [], comparedWith: null, skipped: 0 });
    expect(b!.stat).toEqual({ n: 0, median: null, q1: null, q3: null, min: null, max: null, ci: null });
    expect(a!.comparedWith).toBeNull();
    expect(c!.comparedWith).toMatchObject({ sessionId: "a" });
    expect(c!.skipped).toBe(1);
    expect(c!.care).toContain("after_gap");
    expect(c!.stat.median).toBe(4);
  });

  it("partial coverage: n of total with the missing count; a leading empty session is no gap", () => {
    const es = [
      ...[1, 2].map((m) => entry({ marker: m, session: "a", window: day(0), distance: null })),
      ...[1, 2, 3].map((m) => entry({ marker: m, session: "b", window: day(1), distance: m === 3 ? null : 1000 })),
      ...[1, 2, 3].map((m) => entry({ marker: m, session: "c", window: day(2), distance: 1000 + m })),
    ];
    const [series] = acrossSessions(es, "distance");
    expect(series!.points.map((p) => [p.stat.n, p.total, p.missing])).toEqual([[0, 2, 2], [2, 3, 1], [3, 3, 0]]);
    expect(series!.points[1]!.comparedWith).toBeNull();
    expect(series!.points[1]!.care).not.toContain("after_gap");
    expect(series!.points[2]!.comparedWith).toMatchObject({ sessionId: "b" });
    expect(series!.points[2]!.skipped).toBe(0);
  });

  it("orders series with values before a series without any", () => {
    const es = [
      entry({ marker: 1, session: "a", window: day(0), distance: null, sensor: WATCH1 }),
      entry({ marker: 1, session: "b", window: day(1), distance: null, sensor: WATCH1 }),
      entry({ marker: 2, session: "a", window: day(0), distance: 10 }),
    ];
    expect(acrossSessions(es, "distance").map((s) => [s.comparison, s.withValues])).toEqual([[VEST10.key, 1], [WATCH1.key, 0]]);
  });

  it("flags a session that adds many athletes as well as one that loses them", () => {
    const es = [
      ...[1, 2].map((m) => entry({ marker: m, session: "a", window: day(0), distance: 1000 })),
      ...[1, 2, 3, 4, 5, 6].map((m) => entry({ marker: m, session: "b", window: day(1), distance: 1000 })),
    ];
    const [series] = acrossSessions(es, "distance");
    // 2 athletes in common of 6: not the same group, although everyone from the first session came back.
    expect(series!.points[1]!.care).toEqual(["different_athletes"]);
  });

  it("keeps each way of measuring in its own series", () => {
    const es = [entry({ marker: 1, session: "a", window: day(0) }), entry({ marker: 2, session: "a", window: day(0), sensor: WATCH1 })];
    expect(acrossSessions(es, "distance").map((s) => s.comparison).sort()).toEqual([VEST10.key, WATCH1.key].sort());
  });

  it("counts attendance and lists activities", () => {
    const d = win("d1", "drill", 0, 300, "Routes");
    const es = [
      entry({ marker: 1, session: "a", window: day(0) }),
      entry({ marker: 1, session: "b", window: day(1), coverage: 0.5 }),
      entry({ marker: 2, session: "b", window: day(1), coverage: 0 }),
      entry({ marker: 2, session: "b", window: d }),
    ];
    expect(attendance(es.filter((e) => e.window.kind === "session"), 2)).toEqual([
      { athleteId: "ath-1", marker: "1", athleteLabel: "Synthetic 1", positions: ["WR"], present: 2, full: 1, sessions: 2 },
      { athleteId: "ath-2", marker: "2", athleteLabel: "Synthetic 2", positions: ["WR"], present: 0, full: 0, sessions: 2 },
    ]);
    expect(teamActivities(es)).toEqual([
      { id: "session", label: "Whole sessions", sessions: 2 },
      { id: "drill:routes", label: "Drill: Routes", sessions: 1 },
    ]);
  });
});

describe("from stored samples", () => {
  it("summarises real metric output for a small synthetic squad", () => {
    const VEST = { position: true, speed: true, heading: true, hr: false, battery: true };
    const s: SessionSummary = { id: "s1", name: "Practice", sport: "american_football", synthetic: true, purpose: "synthetic_demo", startedAt: new Date(T0).toISOString(), endedAt: null, field: { originLat: 0, originLon: 0, bearingDeg: 0 }, kind: "other", opponent: null, team: null, venueField: null };
    const windows = [win("session", "session", 0, 120)];
    const entries = [3, 4, 5, 6, 7, 8].flatMap((v, i) => {
      const device: SessionDevice = { deviceId: `d${i}`, athleteId: `a${i}`, athleteLabel: `Synthetic ${i}`, marker: String(i + 1), team: "Offense", playingPosition: "WR", capabilities: VEST, expectedIntervalS: 0.1, synthetic: true, counters: { accepted: 0, duplicates: 0, late: 0 } };
      return historyEntries({ session: s, device, samples: gen({ hz: 10, durationS: 120, speed: () => v, seed: i + 1 }), windows, params: DEFAULT_PARAMS, hrMaxBpm: null, truncated: false });
    });
    const [g] = summarize(entries, "distance.rate", "team");
    expect(g!.total).toBe(6);
    expect(g!.splits).toHaveLength(1);
    // Constant speeds 3–8 m/s: 180–480 m/min; median 330, interval from the extremes (n = 6).
    expect(g!.splits[0]!.median!).toBeCloseTo(330, -1);
    expect(g!.splits[0]!.ci!.low).toBeCloseTo(180, -1);
    expect(g!.splits[0]!.ci!.high).toBeCloseTo(480, -1);
  });
});
