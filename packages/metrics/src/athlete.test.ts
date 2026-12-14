import { describe, expect, it } from "vitest";
import type { SessionDevice, SessionSummary, StoredSample } from "@kinetics/telemetry";
import {
  activityOf,
  byPosition,
  compareMetric,
  groupOf,
  historyEntries,
  personalRecords,
  observedOf,
  rateBandOf,
  sensorClassOf,
  timelineOf,
  trend,
  vsOwnHistory,
  type HistoryEntry,
} from "./athlete";
import { DEFAULT_PARAMS } from "./metrics";
import { summarizeGroup } from "./team";
import type { MetricsWindow } from "./session";
import { gen, T0 } from "./test-helpers";

/* P05-M02: athlete history, comparability, records, trends, positions and the session timeline. */

const VEST = { position: true, speed: true, heading: true, hr: false, battery: true };
const WATCH = { position: true, speed: true, heading: false, hr: true, battery: true };

function device(o: Partial<SessionDevice> = {}): SessionDevice {
  return {
    deviceId: "dev-1",
    athleteId: "ath-1",
    athleteLabel: "Synthetic WR 1",
    marker: "1",
    team: "Offense",
    playingPosition: "WR",
    capabilities: VEST,
    expectedIntervalS: 0.1,
    synthetic: true,
    counters: { accepted: 0, duplicates: 0, late: 0 },
    ...o,
  };
}

function session(id: string, dayOffset: number): SessionSummary {
  const start = new Date(T0 + dayOffset * 86_400_000).toISOString();
  return { id, name: `Practice ${id}`, sport: "american_football", synthetic: true, purpose: "synthetic_demo", startedAt: start, endedAt: null, field: { originLat: 0, originLon: 0, bearingDeg: 0 }, kind: "other", opponent: null, team: null, venueField: null };
}

/** Shift generated samples by whole days so that several sessions share one generator. */
const shift = (samples: StoredSample[], days: number) =>
  samples.map((s) => ({ ...s, t: new Date(Date.parse(s.t) + days * 86_400_000).toISOString(), receivedAt: s.receivedAt }));

function entriesFor(o: {
  id: string;
  day: number;
  speed: (s: number) => number;
  durationS?: number;
  dev?: Partial<SessionDevice>;
  hz?: number;
  hr?: (s: number) => number | null;
  drills?: { id: string; label: string; fromS: number; toS: number }[];
  hrMaxBpm?: number | null;
}): HistoryEntry[] {
  const dur = o.durationS ?? 60;
  const hz = o.hz ?? 10;
  const samples = shift(gen({ hz, durationS: dur, speed: o.speed, hr: o.hr }), o.day);
  const ses = session(o.id, o.day);
  const at = (s: number) => new Date(T0 + o.day * 86_400_000 + s * 1000).toISOString();
  const windows: MetricsWindow[] = [
    { id: "session", kind: "session", label: null, from: ses.startedAt, to: at(dur + 0.001), open: false },
    ...(o.drills ?? []).map((d) => ({ id: d.id, kind: "drill" as const, label: d.label, from: at(d.fromS), to: at(d.toS), open: false })),
  ];
  return historyEntries({
    session: ses,
    device: device({ expectedIntervalS: Math.max(1, 1 / hz), ...o.dev }),
    samples,
    windows,
    params: DEFAULT_PARAMS,
    hrMaxBpm: o.hrMaxBpm ?? null,
    truncated: false,
  });
}

const only = (es: HistoryEntry[], windowId = "session") => es.find((e) => e.window.id === windowId)!;

describe("sensor classes", () => {
  it("declared rate bands", () => {
    expect(rateBandOf(null)).toBe(0);
    expect(rateBandOf(0.05)).toBe(20);
    expect(rateBandOf(0.1)).toBe(10);
    expect(rateBandOf(0.2)).toBe(5);
    expect(rateBandOf(1)).toBe(1);
    expect(rateBandOf(5)).toBe(0);
  });

  it("the rate is observed from the samples, not the registered (transmission) interval", () => {
    const o = observedOf(gen({ hz: 10, durationS: 10, speed: () => 3, jitter: 0.3 }));
    expect(o.position).toBe("field");
    expect(o.medianIntervalS).toBeCloseTo(0.1, 2);
    expect(observedOf([])).toEqual({ position: null, medianIntervalS: null });
    // A 10 Hz device that transmits once a second is still a 10 Hz device.
    const es = entriesFor({ id: "s", day: 0, speed: () => 3, dev: { expectedIntervalS: 1 } });
    expect(es[0]!.sensor.rateBand).toBe(10);
  });

  it("10 Hz vests, 1 Hz watches, synthetic and measured data are different classes", () => {
    const g = { position: "geographic" as const, medianIntervalS: 0.1 };
    const vest = sensorClassOf({ capabilities: VEST, synthetic: true }, g);
    const watch = sensorClassOf({ capabilities: WATCH, synthetic: true }, { ...g, medianIntervalS: 1 });
    const real = sensorClassOf({ capabilities: VEST, synthetic: false }, g);
    const lps = sensorClassOf({ capabilities: VEST, synthetic: true }, { ...g, position: "field" });
    expect(new Set([vest.key, watch.key, real.key, lps.key]).size).toBe(4);
    expect(vest.label).toBe("Synthetic · GNSS · about 10 Hz · device speed");
    expect(real.label).toBe("GNSS · about 10 Hz · device speed");
  });
});

describe("history entries", () => {
  it("one entry per window, computed from that session's samples", () => {
    const es = entriesFor({ id: "s1", day: 0, speed: () => 4, drills: [{ id: "d1", label: "Gassers", fromS: 10, toS: 40 }] });
    expect(es.map((e) => e.key)).toEqual(["s1/session", "s1/d1"]);
    expect(only(es, "d1").durationS).toBeCloseTo(30, 6);
    expect(only(es, "d1").metrics.find((m) => m.id === "distance")!.value).toBeCloseTo(120, 0);
    expect(only(es).sensor.key).toBe("syn|field|10|spd");
  });
});

describe("comparability", () => {
  const a = entriesFor({ id: "a", day: 0, speed: () => 4, drills: [{ id: "d", label: "Gassers", fromS: 0, toS: 30 }] });
  const b = entriesFor({ id: "b", day: 1, speed: () => 5, drills: [{ id: "d", label: "  gassers ", fromS: 0, toS: 32 }, { id: "e", label: "Routes", fromS: 32, toS: 60 }] });

  it("the same drill (label case and spacing ignored), same device class: comparable", () => {
    expect(activityOf(only(a, "d").window)).toBe(activityOf(only(b, "d").window));
    expect(compareMetric(only(a, "d"), only(b, "d"), "distance")).toEqual({ verdict: "comparable", reasons: [] });
  });

  it("whole sessions and different drills need caution", () => {
    expect(compareMetric(only(a), only(b), "speed.max")).toEqual({ verdict: "caution", reasons: ["whole_session"] });
    expect(compareMetric(only(a, "d"), only(b, "e"), "speed.max").reasons).toContain("different_activity");
  });

  it("window lengths more than 20 % apart need caution for totals, not for speeds", () => {
    const c = entriesFor({ id: "c", day: 2, speed: () => 4, drills: [{ id: "d", label: "Gassers", fromS: 0, toS: 45 }] });
    expect(compareMetric(only(a, "d"), only(c, "d"), "distance").reasons).toEqual(["duration"]);
    expect(compareMetric(only(a, "d"), only(c, "d"), "speed.max").verdict).toBe("comparable");
  });

  it("different device classes are not comparable for movement", () => {
    const w = entriesFor({ id: "w", day: 3, hz: 1, speed: () => 4, dev: { capabilities: WATCH }, drills: [{ id: "d", label: "Gassers", fromS: 0, toS: 30 }] });
    const r = compareMetric(only(a, "d"), only(w, "d"), "distance");
    expect(r.verdict).toBe("not_comparable");
    expect(r.reasons).toContain("sensor");
  });

  it("synthetic and measured data are never compared", () => {
    const real = entriesFor({ id: "r", day: 4, speed: () => 4, dev: { synthetic: false }, drills: [{ id: "d", label: "Gassers", fromS: 0, toS: 30 }] });
    const r = compareMetric(only(a, "d"), only(real, "d"), "speed.max");
    expect(r.verdict).toBe("not_comparable");
    expect(r.reasons).toEqual(expect.arrayContaining(["data_kind", "sensor"]));
  });

  it("an unknown value blocks the comparison", () => {
    expect(compareMetric(only(a, "d"), only(b, "d"), "hr.mean").reasons).toContain("unknown");
  });

  it("heart rate compares across device classes when the source matches; load needs the same maximum heart rate", () => {
    const hr = () => 150;
    const vestHr = entriesFor({ id: "v", day: 5, speed: () => 4, hr, dev: { capabilities: { ...VEST, hr: true } }, hrMaxBpm: 200 });
    const watch = entriesFor({ id: "w", day: 6, hz: 1, speed: () => 4, hr, dev: { capabilities: WATCH }, hrMaxBpm: 190 });
    expect(compareMetric(only(vestHr), only(watch), "hr.mean").verdict).toBe("caution");
    const load = compareMetric(only(vestHr), only(watch), "load.edwards");
    expect(load.verdict).toBe("not_comparable");
    expect(load.reasons).toContain("hr_max");
    expect(groupOf(only(vestHr), "hr.mean")).toBe(groupOf(only(watch), "hr.mean"));
    expect(groupOf(only(vestHr), "distance")).not.toBe(groupOf(only(watch), "distance"));
  });

  it("partial coverage needs caution", () => {
    const gappy = entriesFor({ id: "g", day: 7, speed: () => 4, drills: [{ id: "d", label: "Gassers", fromS: 0, toS: 30 }] });
    const d = only(gappy, "d");
    const partial = { ...d, quality: { ...d.quality, coverage: 0.7 } };
    expect(compareMetric(only(a, "d"), partial, "speed.max").reasons).toEqual(["coverage"]);
  });
});

describe("trends and own history", () => {
  const es = [
    ...entriesFor({ id: "s1", day: 0, speed: () => 4 }),
    ...entriesFor({ id: "s2", day: 1, speed: () => 5 }),
    ...entriesFor({ id: "s3", day: 2, speed: () => 3, hz: 1, dev: { capabilities: WATCH } }),
    ...entriesFor({ id: "s4", day: 3, speed: () => 6 }),
  ];

  it("a trend holds one comparison group and one activity, oldest first", () => {
    const g = only(es).sensor.key;
    const t = trend(es, "speed.max", g, "session");
    expect(t.map((p) => p.key)).toEqual(["s1/session", "s2/session", "s4/session"]);
    expect(t.map((p) => Math.round(p.value))).toEqual([4, 5, 6]);
  });

  it("latest against the median of up to 4 earlier comparable values; none for the first", () => {
    const t = trend(es, "speed.max", only(es).sensor.key, "session");
    const v = vsOwnHistory(t);
    expect(v.n).toBe(2);
    expect(v.reference).toBeCloseTo(4.5, 3);
    expect(v.difference).toBeCloseTo(1.5, 3);
    expect(vsOwnHistory(t.slice(0, 1))).toMatchObject({ reference: null, difference: null, n: 0 });
    const many = [1, 2, 3, 4, 5, 6, 100].map((value, i) => ({ key: String(i), t: new Date(T0 + i).toISOString(), value, flags: [] }));
    expect(vsOwnHistory(many).reference).toBe(4.5); // 3, 4, 5, 6
  });
});

describe("personal records", () => {
  const sprinty = (peak: number) => (s: number) => (s >= 10 && s < 14 ? peak : 3);
  const es = [
    ...entriesFor({ id: "s1", day: 0, speed: sprinty(7), drills: [{ id: "d", label: "Gassers", fromS: 5, toS: 20 }] }),
    ...entriesFor({ id: "s2", day: 1, speed: sprinty(8) }),
    ...entriesFor({ id: "s3", day: 2, speed: sprinty(8) }),
    ...entriesFor({ id: "w1", day: 3, hz: 1, speed: sprinty(9), dev: { capabilities: WATCH } }),
  ];
  const recs = personalRecords(es);

  it("one record per comparison group; a tie goes to the earlier session", () => {
    const peak = recs.filter((r) => r.id === "sprint.peak");
    expect(peak).toHaveLength(2);
    const vest = peak.find((r) => r.group === only(es).sensor.key)!;
    expect(vest.value).toBeCloseTo(8, 1);
    expect(vest.sessionId).toBe("s2");
    expect(vest.n).toBe(3);
    expect(Date.parse(vest.at)).toBeGreaterThan(Date.parse(es.find((e) => e.sessionId === "s2")!.sessionStartedAt));
  });

  it("drill windows do not count twice; unknown values make no record", () => {
    expect(recs.filter((r) => r.id === "distance").every((r) => r.key.endsWith("/session"))).toBe(true);
    expect(recs.find((r) => r.id === "hr.max")).toBeUndefined();
    expect(recs.find((r) => r.id === "accel.count" && r.group === only(es).sensor.key)).toBeDefined();
    expect(recs.find((r) => r.id === "accel.count" && r.group !== only(es).sensor.key)).toBeUndefined();
  });
});

describe("own history by playing position", () => {
  it("medians per recorded position, one group and activity", () => {
    const es = [
      ...entriesFor({ id: "s1", day: 0, speed: () => 4 }),
      ...entriesFor({ id: "s2", day: 1, speed: () => 6 }),
      ...entriesFor({ id: "s3", day: 2, speed: () => 5, dev: { playingPosition: "CB" } }),
      ...entriesFor({ id: "s4", day: 3, speed: () => 5, dev: { playingPosition: null } }),
    ];
    const rows = byPosition(es, ["speed.max", "distance"], only(es).sensor.key, "session");
    expect(rows.map((r) => r.position)).toEqual(["CB", "not given", "WR"]);
    const wr = rows.find((r) => r.position === "WR")!;
    expect(wr.medians["speed.max"]!.n).toBe(2);
    expect(wr.medians["speed.max"]!.median).toBeCloseTo(5, 3);
    expect(() => byPosition(es, ["hr.mean"], only(es).sensor.key, "session")).toThrow();
  });
});

describe("session timeline", () => {
  it("thins to at most maxPoints, keeps the mean, and breaks the line at a gap", () => {
    const samples = gen({ hz: 10, durationS: 120, speed: () => 4, hr: () => 140, skip: (s) => s > 50 && s < 60 });
    const tl = timelineOf(samples, T0, T0 + 120_001, 0.1, 200);
    expect(tl.speed.length).toBeLessThanOrEqual(210);
    expect(tl.bucketS).toBeCloseTo(0.6, 2);
    const values = tl.speed.filter((p) => p.v !== null).map((p) => p.v!);
    expect(Math.min(...values)).toBeCloseTo(4, 5);
    expect(tl.speed.filter((p) => p.v === null)).toHaveLength(1);
    expect(tl.hr.filter((p) => p.v === null)).toHaveLength(1);
    expect(tl.hr.every((p) => p.v === null || p.v === 140)).toBe(true);
  });

  it("buckets by the observed sampling interval, not the registered transmission interval", () => {
    // 2 Hz samples from a device that registers 5 s (it sends a batch every 5 s).
    const samples = gen({ hz: 2, durationS: 12, speed: () => 3, hr: () => 120 });
    const tl = timelineOf(samples, T0, T0 + 12_001, 5, 1200);
    expect(tl.bucketS).toBeCloseTo(0.5, 5);
    expect(tl.speed.filter((p) => p.v !== null).length).toBeGreaterThan(15);
  });
});

describe("speed source per window (P08-R01 #11)", () => {
  /** One speed-capable 10 Hz device for 60 s: device speed in 0–30 s; in 30–60 s it sends positions only. */
  function mixedSession(id: string, day: number, positionsOnlyFrom = 30) {
    const samples = shift(gen({ hz: 10, durationS: 60, speed: () => 4 }), day).map((s) =>
      Date.parse(s.t) - T0 - day * 86_400_000 >= positionsOnlyFrom * 1000 ? { ...s, speed: null } : s,
    );
    const ses = session(id, day);
    const at = (s: number) => new Date(T0 + day * 86_400_000 + s * 1000).toISOString();
    const windows: MetricsWindow[] = [
      { id: "session", kind: "session", label: null, from: ses.startedAt, to: at(60.001), open: false },
      { id: "a", kind: "drill", label: "Tempo", from: at(0), to: at(30), open: false },
      { id: "b", kind: "drill", label: "Tempo", from: at(30), to: at(60), open: false },
    ];
    return historyEntries({ session: ses, device: device(), samples, windows, params: DEFAULT_PARAMS, hrMaxBpm: null, truncated: false });
  }

  it("a window on positions alone is not grouped with a window of device speed from the same device", () => {
    const es = mixedSession("s1", 0);
    const [whole, a, b] = ["session", "a", "b"].map((w) => only(es, w)) as [HistoryEntry, HistoryEntry, HistoryEntry];
    expect(a.quality.speedSource).toBe("device");
    expect(b.quality.speedSource).toBe("position");
    expect(whole.quality.speedSource).toBe("mixed");
    expect(a.sensor).toMatchObject({ key: "syn|field|10|spd", deviceSpeed: true, speedSource: "device" });
    expect(b.sensor).toMatchObject({ key: "syn|field|10|pos", deviceSpeed: false, speedSource: "position", label: expect.stringContaining("speed from positions") });
    expect(whole.sensor).toMatchObject({ key: "syn|field|10|mix", deviceSpeed: false, speedSource: "mixed", label: expect.stringContaining("mixed") });
    // Same drill, same length, same device: blocked because the speeds were obtained differently.
    const c = compareMetric(a, b, "speed.max");
    expect(c.verdict).toBe("not_comparable");
    expect(c.reasons).toContain("sensor");
    expect(groupOf(a, "distance")).not.toBe(groupOf(b, "distance"));
    // Heart-rate metrics do not depend on the movement source.
    expect(groupOf(a, "hr.mean")).toBe(groupOf(b, "hr.mean"));
  });

  it("equivalent measured windows stay comparable; mixed windows are isolated and flagged", () => {
    const one = mixedSession("s1", 0);
    const two = mixedSession("s2", 1);
    const allDevice = mixedSession("s3", 2, 1e9);
    // Device-speed drill vs device-speed drill: comparable.
    expect(compareMetric(only(one, "a"), only(two, "a"), "speed.max")).toEqual({ verdict: "comparable", reasons: [] });
    // Position-only drill vs position-only drill: comparable.
    expect(compareMetric(only(one, "b"), only(two, "b"), "distance").verdict).toBe("comparable");
    // Mixed whole session vs device-only whole session: blocked; mixed vs mixed: caution, flagged.
    expect(compareMetric(only(one), only(allDevice), "distance").reasons).toContain("sensor");
    const mm = compareMetric(only(one), only(two), "distance");
    expect(mm.verdict).toBe("caution");
    expect(mm.reasons).toContain("mixed_speed_source");
  });

  it("records, trends and team splits never pool different speed sources", () => {
    const es = [...mixedSession("s1", 0), ...mixedSession("s3", 2, 1e9)];
    const recs = personalRecords(es).filter((r) => r.id === "speed.max");
    expect(recs.map((r) => r.group).sort()).toEqual(["syn|field|10|mix", "syn|field|10|spd"]);
    for (const r of recs) expect(r.n).toBe(1);
    expect(trend(es, "distance", "syn|field|10|spd", "drill:tempo").map((p) => p.key)).toEqual(["s1/a", "s3/a", "s3/b"]); // s3 measured device speed throughout
    expect(trend(es, "distance", "syn|field|10|pos", "drill:tempo").map((p) => p.key)).toEqual(["s1/b"]);
    // A team summary of drill b in two sessions: one split per source, never one pooled value.
    const g = summarizeGroup({ id: "all", label: "Everyone" }, [only(es.slice(0, 3), "b"), es.find((e) => e.key === "s3/b")!], "distance");
    expect(g.splits.map((s) => s.comparison).sort()).toEqual(["syn|field|10|pos", "syn|field|10|spd"]);
    expect(g.splits.every((s) => s.n === 1)).toBe(true);
  });
});
