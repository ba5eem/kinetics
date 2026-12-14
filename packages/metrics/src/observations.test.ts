import { describe, expect, it } from "vitest";
import type { SessionDevice, SessionSummary } from "@kinetics/telemetry";
import { historyEntries, type HistoryEntry, type SensorClass } from "./athlete";
import { DEFAULT_PARAMS, type Quality, type Sprint } from "./metrics";
import { OBS, RULES, observe, sprintHalves, type RuleCheck } from "./observations";
import type { MetricsWindow } from "./session";
import { gen, T0 } from "./test-helpers";

/* P05-M04: each observation rule fires exactly when its documented condition holds, with its evidence. */

const VEST10: SensorClass = { key: "syn|field|10|spd", label: "Synthetic · Field coordinates · about 10 Hz · device speed", synthetic: true, position: "field", rateBand: 10, deviceSpeed: true };
const win = (id: string, kind: "session" | "drill", fromS: number, toS: number, label: string | null = null): MetricsWindow => ({
  id,
  kind,
  label,
  from: new Date(T0 + fromS * 1000).toISOString(),
  to: new Date(T0 + toS * 1000).toISOString(),
  open: false,
});
const WHOLE = win("session", "session", 0, 600);
const DRILL = win("d1", "drill", 60, 360, "Gassers");

const sprints = (peaks: number[]): Sprint[] =>
  peaks.map((p, i) => ({ start: new Date(T0 + (70 + i * 30) * 1000).toISOString(), end: new Date(T0 + (73 + i * 30) * 1000).toISOString(), durationS: 3, distanceM: 20, peakSpeed: p }));

function entry(o: { marker: number; window?: MetricsWindow; q?: Partial<Quality>; peaks?: number[] }): HistoryEntry {
  const w = o.window ?? WHOLE;
  return {
    key: `s1/${w.id}`,
    sessionId: "s1",
    sessionName: "Practice",
    sessionStartedAt: WHOLE.from,
    synthetic: true,
    window: w,
    deviceId: `dev-${o.marker}`,
    athleteId: `ath-${o.marker}`,
    athleteLabel: `Synthetic ${o.marker}`,
    marker: String(o.marker),
    team: "Offense",
    playingPosition: "WR",
    sensor: VEST10,
    hrMaxBpm: null,
    durationS: (Date.parse(w.to) - Date.parse(w.from)) / 1000,
    truncated: false,
    quality: {
      coverage: 1,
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
      hrCoverage: null,
      hrProvenance: null,
      ...o.q,
    },
    metrics: [],
    sprints: sprints(o.peaks ?? []),
    hrZones: { id: "hr.zones", version: "v0", seconds: null, reason: "hr_max_not_set", flags: [] },
  };
}
const check = (checks: RuleCheck[], id: string) => checks.find((c) => c.rule === id)!;

describe("rules", () => {
  it("are documented with a version, a kind and a scope", () => {
    expect(RULES.map((r) => r.id)).toEqual(["data.none", "data.partial", "data.low_rate", "hr.partial", "sprint.peak_decline", "group.few_full"]);
    for (const r of RULES) expect(r.version).toMatch(/^v\d+$/);
  });

  it("splits sprints into earlier and later halves, leaving out the middle one of an odd number", () => {
    expect(sprintHalves([8])).toBeNull();
    expect(sprintHalves([8, 7])).toEqual({ earlier: 8, later: 7 });
    expect(sprintHalves([8, 9, 100, 6, 7])).toEqual({ earlier: 8.5, later: 6.5 });
  });
});

describe("data rules (whole session)", () => {
  it("no data, partial data, low rate and partial heart rate fire on their thresholds only", () => {
    const es = [
      entry({ marker: 1 }),
      entry({ marker: 2, q: { coverage: 0, effectiveHz: null } }),
      entry({ marker: 3, q: { coverage: 0.89, gaps: 2, longestGapS: 41 } }),
      entry({ marker: 4, q: { coverage: OBS.fullCoverage } }), // exactly 90 %: not partial
      entry({ marker: 5, q: { effectiveHz: 1, speedSource: "position" } }),
      entry({ marker: 6, q: { effectiveHz: 5 } }), // exactly 5 Hz: not low
      entry({ marker: 7, q: { hrCoverage: 0.5, hrProvenance: "synthetic" } }),
      entry({ marker: 8, q: { hrCoverage: 0.9, hrProvenance: "synthetic" } }),
    ];
    const { observations: obs, checks } = observe(es, [WHOLE]);
    const fired = (rule: string) => obs.filter((o) => o.rule === rule).map((o) => o.subject!.marker);
    expect(fired("data.none")).toEqual(["2"]);
    expect(fired("data.partial")).toEqual(["3"]);
    expect(fired("data.low_rate")).toEqual(["5"]);
    expect(fired("hr.partial")).toEqual(["7"]);
    const partial = obs.find((o) => o.rule === "data.partial")!;
    expect(partial.evidence.map((e) => [e.key, e.value])).toEqual([
      ["coverage", 0.89],
      ["duration", 600],
      ["gaps", 2],
      ["longestGap", 41],
    ]);
    expect(partial.id).toBe("data.partial/session/dev-3");
    // What was and was not looked at.
    expect(check(checks, "data.none")).toMatchObject({ checked: 8, fired: 1 });
    expect(check(checks, "data.partial")).toMatchObject({ checked: 7, fired: 1, notChecked: [{ reason: "no_movement_data", count: 1 }] });
    expect(check(checks, "hr.partial")).toMatchObject({ checked: 2, fired: 1, notChecked: [{ reason: "no_hr_sensor", count: 6 }] });
  });

  it("are not repeated for drill windows", () => {
    const es = [entry({ marker: 1, q: { coverage: 0.5 } }), entry({ marker: 1, window: DRILL, q: { coverage: 0.2 } })];
    expect(observe(es, [WHOLE, DRILL]).observations.filter((o) => o.rule === "data.partial")).toHaveLength(1);
  });
});

describe("sprint.peak_decline", () => {
  const run = (peaks: number[], q: Partial<Quality> = {}) => observe([entry({ marker: 1 }), entry({ marker: 1, window: DRILL, peaks, q })], [WHOLE, DRILL]);

  it("fires when the later sprints' median peak is at least 5 % and 0.3 m/s lower", () => {
    const { observations, checks } = run([8.0, 8.1, 7.5, 7.4]);
    const o = observations.find((x) => x.rule === "sprint.peak_decline")!;
    expect(o.window.label).toBe("Gassers");
    const ev = Object.fromEntries(o.evidence.map((e) => [e.key, e.value]));
    expect(ev.earlier).toBeCloseTo(8.05, 6);
    expect(ev.later).toBeCloseTo(7.45, 6);
    expect(ev.drop).toBeCloseTo(0.6, 6);
    expect(ev.reps).toBe(4);
    // Every sprint is part of the evidence, with its start time.
    expect(o.evidence.filter((e) => e.key.startsWith("sprint.")).map((e) => [e.value, e.t !== undefined])).toEqual([
      [8.0, true],
      [8.1, true],
      [7.5, true],
      [7.4, true],
    ]);
    expect(check(checks, "sprint.peak_decline")).toMatchObject({ checked: 1, fired: 1 });
  });

  it("does not fire for small or relative-only drops, or for a rise", () => {
    expect(run([8.0, 8.0, 7.7, 7.7]).observations.filter((o) => o.rule === "sprint.peak_decline")).toHaveLength(0); // 0.3 m/s but 3.75 %
    expect(run([5.0, 5.0, 4.75, 4.75]).observations.filter((o) => o.rule === "sprint.peak_decline")).toHaveLength(0); // 5 % but 0.25 m/s
    expect(run([7.0, 7.1, 7.6, 7.8]).observations.filter((o) => o.rule === "sprint.peak_decline")).toHaveLength(0);
  });

  it("is not checked, with the reason, when repetitions could be missing or peaks are poorly resolved", () => {
    const reason = (peaks: number[], q: Partial<Quality> = {}) => check(run(peaks, q).checks, "sprint.peak_decline").notChecked;
    expect(reason([8, 8, 7])).toEqual([{ reason: "few_sprints", count: 1 }]);
    expect(reason([8, 8, 7, 7], { coverage: 0.8 })).toEqual([{ reason: "partial_data", count: 1 }]);
    expect(reason([8, 8, 7, 7], { effectiveHz: 1 })).toEqual([{ reason: "low_rate", count: 1 }]);
    expect(reason([8, 8, 7, 7], { coverage: 0, effectiveHz: null })).toEqual([{ reason: "no_movement_data", count: 1 }]);
    expect(check(observe([entry({ marker: 1 })], [WHOLE]).checks, "sprint.peak_decline").notChecked).toEqual([{ reason: "no_drills", count: 1 }]);
  });
});

describe("group.few_full", () => {
  it("fires in a window where fewer than 75 % of the athletes have full data", () => {
    const es = [1, 2, 3, 4].map((m) => entry({ marker: m, q: { coverage: m <= 3 ? 1 : 0.5 } })); // 3 of 4: not fewer than 75 %
    expect(observe(es, [WHOLE]).observations.filter((o) => o.rule === "group.few_full")).toHaveLength(0);
    const drill = [1, 2, 3, 4].map((m) => entry({ marker: m, window: DRILL, q: { coverage: m <= 2 ? 1 : 0 } }));
    const o = observe([...es, ...drill], [WHOLE, DRILL]).observations.find((x) => x.rule === "group.few_full")!;
    expect(o.subject).toBeNull();
    expect(o.window.id).toBe("d1");
    expect(o.evidence.map((e) => [e.key, e.value])).toEqual([
      ["registered", 4],
      ["full", 2],
      ["withData", 2],
    ]);
  });
});

describe("from stored samples", () => {
  it("finds a fall in peak speed across real sprints computed from 10 Hz samples", () => {
    const VEST = { position: true, speed: true, heading: true, hr: false, battery: true };
    const s: SessionSummary = { id: "s1", name: "Practice", sport: "american_football", synthetic: true, purpose: "synthetic_demo", startedAt: new Date(T0).toISOString(), endedAt: null, field: { originLat: 0, originLon: 0, bearingDeg: 0 }, kind: "other", opponent: null, team: null, venueField: null };
    const device: SessionDevice = { deviceId: "d1", athleteId: "a1", athleteLabel: "Synthetic 1", marker: "1", team: null, playingPosition: "WR", capabilities: VEST, expectedIntervalS: 0.1, synthetic: true, counters: { accepted: 0, duplicates: 0, late: 0 } };
    // Six 4 s sprints, one every 30 s, peaks 8.5 → 7.5 m/s; 2 m/s jogging in between.
    const peaks = [8.5, 8.4, 8.2, 7.9, 7.7, 7.5];
    const speed = (t: number) => {
      const i = Math.floor(t / 30);
      return i < peaks.length && t % 30 >= 10 && t % 30 < 14 ? peaks[i]! : 2;
    };
    const windows = [win("session", "session", 0, 190), win("d1", "drill", 0, 190, "Gassers")];
    const es = historyEntries({ session: s, device, samples: gen({ hz: 10, durationS: 190, speed, deviceSpeed: true, seed: 3 }), windows, params: DEFAULT_PARAMS, hrMaxBpm: null, truncated: false });
    const { observations } = observe(es, windows);
    const o = observations.find((x) => x.rule === "sprint.peak_decline")!;
    expect(o).toBeDefined();
    const ev = Object.fromEntries(o.evidence.map((e) => [e.key, e.value]));
    expect(ev.reps).toBe(6);
    expect(ev.earlier).toBeCloseTo(8.4, 1);
    expect(ev.later).toBeCloseTo(7.7, 1);
    // A steady athlete: no observation.
    const flat = historyEntries({ session: s, device, samples: gen({ hz: 10, durationS: 190, speed: (t) => (t % 30 >= 10 && t % 30 < 14 && t < 180 ? 8 : 2), deviceSpeed: true, seed: 3 }), windows, params: DEFAULT_PARAMS, hrMaxBpm: null, truncated: false });
    expect(observe(flat, windows).observations).toEqual([]);
  });
});

describe("movement and heart rate kept apart (P08-R01 #20)", () => {
  const WATCH = { position: true, speed: true, heading: true, hr: true, battery: true };
  const s: SessionSummary = { id: "s1", name: "Practice", sport: "american_football", synthetic: true, purpose: "synthetic_demo", startedAt: new Date(T0).toISOString(), endedAt: null, field: { originLat: 0, originLon: 0, bearingDeg: 0 }, kind: "other", opponent: null, team: null, venueField: null };
  const device: SessionDevice = { deviceId: "d1", athleteId: "a1", athleteLabel: "Synthetic 1", marker: "1", team: null, playingPosition: "WR", capabilities: WATCH, expectedIntervalS: 0.1, synthetic: true, counters: { accepted: 0, duplicates: 0, late: 0 } };
  const windows = [win("session", "session", 0, 40)];
  const run = (samples: ReturnType<typeof gen>) => {
    const es = historyEntries({ session: s, device, samples, windows, params: DEFAULT_PARAMS, hrMaxBpm: null, truncated: false });
    const { observations } = observe(es, windows);
    const byRule = (r: string) => observations.find((o) => o.rule === r);
    const ev = (r: string) => Object.fromEntries((byRule(r)?.evidence ?? []).map((e) => [e.key, e.value]));
    const metric = (id: string) => es[0]!.metrics.find((m) => m.id === id)!;
    return { byRule, ev, metric };
  };

  it("heart rate only: no movement, but the heart-rate mean and maximum are available and not contradicted", () => {
    // 40 s at 10 Hz, 140 bpm, no position and no speed.
    const hrOnly = gen({ hz: 10, durationS: 40, speed: () => 0, hr: () => 140 }).map((x) => ({ ...x, x: null, y: null, speed: null, hAcc: null }));
    const r = run(hrOnly);
    expect(r.metric("hr.mean").value).toBeCloseTo(140, 5);
    expect(r.metric("hr.max").value).toBe(140);
    expect(r.ev("data.none")).toMatchObject({ coverage: 0, movementSamples: 0, hrSummaries: 1 });
    expect(r.byRule("hr.partial")).toBeUndefined();
  });

  it("movement only on a heart-rate device: the partial heart-rate note says the summaries are absent, not flagged", () => {
    const moveOnly = gen({ hz: 10, durationS: 40, speed: () => 2, deviceSpeed: true, hr: () => null });
    const r = run(moveOnly);
    expect(r.byRule("data.none")).toBeUndefined();
    expect(r.metric("hr.mean")).toMatchObject({ value: null, reason: "no_hr_data", flags: [] });
    expect(r.ev("hr.partial")).toMatchObject({ hrCoverage: 0, hrSummaries: 0, hrFlaggedPartial: 0 });
  });

  it("partial heart rate with summaries: they are flagged PARTIAL, as the evidence says", () => {
    const half = gen({ hz: 10, durationS: 40, speed: () => 2, deviceSpeed: true, hr: (t) => (t < 15 ? 150 : null) });
    const r = run(half);
    expect(r.metric("hr.mean").flags).toContain("partial_coverage");
    expect(r.ev("hr.partial")).toMatchObject({ hrSummaries: 1, hrFlaggedPartial: 1 });
  });

  it("a single isolated fix and a completely silent device are told apart", () => {
    const one = gen({ hz: 10, durationS: 40, speed: () => 0, hr: () => null }).slice(100, 101);
    const single = run(one);
    expect(single.ev("data.none")).toMatchObject({ coverage: 0, movementSamples: 1, hrSummaries: 0 });
    const silent = run([]);
    expect(silent.ev("data.none")).toMatchObject({ coverage: 0, movementSamples: 0, hrSummaries: 0 });
    expect(silent.ev("hr.partial")).toMatchObject({ hrCoverage: 0, hrSummaries: 0, hrFlaggedPartial: 0 });
  });
});

describe("inclusive thresholds through computed inputs (P08-R01 #17)", () => {
  const VEST = { position: true, speed: true, heading: true, hr: false, battery: true };
  const s: SessionSummary = { id: "s1", name: "Practice", sport: "american_football", synthetic: true, purpose: "synthetic_demo", startedAt: new Date(T0).toISOString(), endedAt: null, field: { originLat: 0, originLon: 0, bearingDeg: 0 }, kind: "other", opponent: null, team: null, venueField: null };
  const windows = [win("session", "session", 0, 40), win("d1", "drill", 0, 40, "Accelerations")];
  /** 40 s, three-second efforts at 2, 12, 22 and 32 s with the given speeds, 2 m/s otherwise. */
  const efforts = (hz: number, peaks: number[]) => {
    const device: SessionDevice = { deviceId: "d1", athleteId: "a1", athleteLabel: "Synthetic 1", marker: "1", team: null, playingPosition: "WR", capabilities: VEST, expectedIntervalS: 1 / hz, synthetic: true, counters: { accepted: 0, duplicates: 0, late: 0 } };
    const speed = (t: number) => {
      const i = Math.floor((t - 2) / 10);
      return t >= 2 && i < peaks.length && t - 2 - 10 * i < 3 ? peaks[i]! : 2;
    };
    const es = historyEntries({ session: s, device, samples: gen({ hz, durationS: 40, speed, deviceSpeed: true }), windows, params: DEFAULT_PARAMS, hrMaxBpm: null, truncated: false });
    return { es, ...observe(es, windows) };
  };

  it("exactly 5 Hz is not a low rate, and the decline is checked and found", () => {
    const { es, observations, checks } = efforts(5, [9, 9, 8, 8]);
    expect(es[0]!.quality.effectiveHz).toBe(5);
    expect(es[0]!.metrics.find((m) => m.id === "distance")!.flags).not.toContain("low_rate");
    expect(observations.filter((o) => o.rule === "data.low_rate")).toHaveLength(0);
    expect(observations.filter((o) => o.rule === "sprint.peak_decline")).toHaveLength(1);
    expect(check(checks, "data.low_rate")).toMatchObject({ checked: 1, fired: 0, notChecked: [] });
    expect(check(checks, "sprint.peak_decline")).toMatchObject({ checked: 1, fired: 1, notChecked: [] });
  });

  it("an exact 5 % drop at 10 Hz fires; a drop just under 5 % does not", () => {
    const exact = efforts(10, [9, 9, 8.55, 8.55]);
    expect(exact.observations.filter((o) => o.rule === "sprint.peak_decline")).toHaveLength(1);
    expect(check(exact.checks, "sprint.peak_decline")).toMatchObject({ checked: 1, fired: 1 });
    const ev = Object.fromEntries(exact.observations.find((o) => o.rule === "sprint.peak_decline")!.evidence.map((e) => [e.key, e.value]));
    expect(ev.dropShare).toBeCloseTo(0.05, 9);
    expect(efforts(10, [9, 9, 8.54999, 8.54999]).observations.filter((o) => o.rule === "sprint.peak_decline")).toHaveLength(1);
    const under = efforts(10, [9, 9, 8.5501, 8.5501]);
    expect(under.observations.filter((o) => o.rule === "sprint.peak_decline")).toHaveLength(0);
    expect(check(under.checks, "sprint.peak_decline")).toMatchObject({ checked: 1, fired: 0 });
  });

  it("values immediately above and below each boundary", () => {
    const fires = (rule: string, q: Partial<Quality>) => observe([entry({ marker: 1, q })], [WHOLE]).observations.some((o) => o.rule === rule);
    expect(fires("data.partial", { coverage: 0.9 - 1e-6 })).toBe(true);
    expect(fires("data.partial", { coverage: 0.9 * (1 - 1e-15) })).toBe(false); // floating-point error only
    expect(fires("data.partial", { coverage: 0.9 + 1e-6 })).toBe(false);
    expect(fires("data.low_rate", { effectiveHz: 5 - 1e-6 })).toBe(true);
    expect(fires("data.low_rate", { effectiveHz: 4.9999999999999964 })).toBe(false); // what 200 samples / Σ 0.2 s gave
    expect(fires("data.low_rate", { effectiveHz: 5 + 1e-6 })).toBe(false);
    expect(fires("hr.partial", { hrCoverage: 0.9 - 1e-6, hrProvenance: "measured" })).toBe(true);
    expect(fires("hr.partial", { hrCoverage: 0.9, hrProvenance: "measured" })).toBe(false);
    const decline = (peaks: number[], q: Partial<Quality> = {}) =>
      observe([entry({ marker: 1 }), entry({ marker: 1, window: DRILL, peaks, q })], [WHOLE, DRILL]).observations.some((o) => o.rule === "sprint.peak_decline");
    // Absolute limit 0.3 m/s (6 % here): 5 − 4.7 is 0.2999999999999998 in floating point.
    expect(decline([5, 5, 4.7, 4.7])).toBe(true);
    expect(decline([5, 5, 4.7001, 4.7001])).toBe(false);
    expect(decline([5, 5, 4.6999, 4.6999])).toBe(true);
    // Eligibility: 90 % coverage and 5 Hz are inclusive; just under is not checked.
    expect(decline([9, 9, 8, 8], { coverage: 0.9 })).toBe(true);
    expect(decline([9, 9, 8, 8], { coverage: 0.9 - 1e-6 })).toBe(false);
    expect(decline([9, 9, 8, 8], { effectiveHz: 4.9999999999999964 })).toBe(true);
    expect(decline([9, 9, 8, 8], { effectiveHz: 4.99 })).toBe(false);
  });

  it("group coverage counts exactly 90 % as full", () => {
    const es = [1, 2, 3, 4].map((m) => entry({ marker: m, q: { coverage: m <= 3 ? 0.9 * (1 - 1e-15) : 0.5 } }));
    expect(observe(es, [WHOLE]).observations.filter((o) => o.rule === "group.few_full")).toHaveLength(0);
  });
});

describe("samples cut at a read limit (audit #18)", () => {
  const VEST = { position: true, speed: true, heading: true, hr: false, battery: true };
  const s: SessionSummary = { id: "s1", name: "Practice", sport: "american_football", synthetic: true, purpose: "synthetic_demo", startedAt: new Date(T0).toISOString(), endedAt: null, field: { originLat: 0, originLon: 0, bearingDeg: 0 }, kind: "other", opponent: null, team: null, venueField: null };
  const device: SessionDevice = { deviceId: "d1", athleteId: "a1", athleteLabel: "Synthetic 1", marker: "1", team: null, playingPosition: "WR", capabilities: VEST, expectedIntervalS: 0.1, synthetic: true, counters: { accepted: 0, duplicates: 0, late: 0 } };
  // A 100 s drill at 10 Hz: six 3 s sprints with peaks 9, 9, 8, 8, 10, 10 m/s; 2 m/s in between.
  const starts = [2, 12, 22, 32, 91, 96];
  const peaks = [9, 9, 8, 8, 10, 10];
  const speed = (t: number) => {
    const i = starts.findIndex((a) => t >= a && t < a + 3);
    return i < 0 ? 2 : peaks[i]!;
  };
  const all = gen({ hz: 10, durationS: 300, speed: (t) => (t <= 100 ? speed(t) : t >= 200 ? speed(t - 200) : 2), deviceSpeed: true, seed: 5 });
  const at = (sec: number) => new Date(T0 + sec * 1000).toISOString();
  /** The read as samplesBetween returns it when cut: a time-ordered prefix, every sample before `cutS` present. */
  const prefix = (cutS: number) => all.filter((x) => Date.parse(x.t) < T0 + cutS * 1000);
  const entries = (samples: typeof all, windows: MetricsWindow[], truncated: boolean) =>
    historyEntries({ session: s, device, samples, windows, params: DEFAULT_PARAMS, hrMaxBpm: null, truncated });
  const checkOf = (cs: RuleCheck[], r: string) => cs.find((c) => c.rule === r)!;

  it("finds no decline from all six sprints, and does not invent one from the first 90.5 s", () => {
    const windows = [win("session", "session", 0, 100), win("d1", "drill", 0, 100, "Sprints")];
    const full = observe(entries(prefix(101), windows, false), windows);
    expect(full.observations.filter((o) => o.rule === "sprint.peak_decline")).toEqual([]);
    expect(checkOf(full.checks, "sprint.peak_decline")).toMatchObject({ checked: 1, fired: 0 });

    const cut = entries(prefix(90.5), windows, true);
    // Without knowing where the read stopped, the first four peaks look like a decline and coverage passes 90 %.
    expect(observe(cut, windows).observations.map((o) => o.rule)).toContain("sprint.peak_decline");
    // Knowing it, the cut windows are not checked, and say why.
    const r = observe(cut, windows, { completeBefore: at(90.5) });
    expect(r.observations).toEqual([]);
    expect(checkOf(r.checks, "sprint.peak_decline")).toEqual({ rule: "sprint.peak_decline", checked: 0, fired: 0, notChecked: [{ reason: "truncated", count: 1 }] });
    for (const rule of ["data.none", "data.partial", "data.low_rate"])
      expect(checkOf(r.checks, rule)).toEqual({ rule, checked: 0, fired: 0, notChecked: [{ reason: "truncated", count: 1 }] });
    expect(checkOf(r.checks, "group.few_full")).toEqual({ rule: "group.few_full", checked: 0, fired: 0, notChecked: [{ reason: "truncated", count: 2 }] });
  });

  it("skips a drill entirely after the cut, and checks a complete earlier drill exactly as from all samples", () => {
    const windows = [win("session", "session", 0, 300), win("d1", "drill", 0, 100, "Early"), win("d2", "drill", 200, 300, "Late")];
    const cut = entries(prefix(150), windows, true);
    // Without the cut time, the later drill (no samples read) reads as "no athlete had data".
    expect(observe(cut, windows).observations.map((o) => `${o.rule}/${o.window.id}`)).toContain("group.few_full/d2");
    const r = observe(cut, windows, { completeBefore: at(150) });
    expect(r.observations).toEqual([]);
    expect(checkOf(r.checks, "group.few_full")).toEqual({ rule: "group.few_full", checked: 1, fired: 0, notChecked: [{ reason: "truncated", count: 2 }] });
    expect(checkOf(r.checks, "sprint.peak_decline")).toEqual({ rule: "sprint.peak_decline", checked: 1, fired: 0, notChecked: [{ reason: "truncated", count: 1 }] });
    // The complete drill: the same values as computed from every sample.
    const fromAll = entries(all, windows, false).find((e) => e.window.id === "d1")!;
    const fromCut = cut.find((e) => e.window.id === "d1")!;
    expect(fromCut.sprints).toEqual(fromAll.sprints);
    expect(fromCut.quality).toEqual(fromAll.quality);
    expect(fromCut.sprints.map((x) => Math.round(x.peakSpeed))).toEqual(peaks);
  });
});
