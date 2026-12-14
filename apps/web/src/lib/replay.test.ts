import { describe, expect, it } from "vitest";
import type { StoredSample } from "@kinetics/telemetry";
import type { ReplayColumns, SessionDevice, SessionEvent } from "@kinetics/telemetry";
import {
  advance, between, buildTrack, chartSeries, clampRange, linePatterns, deviceViewAt, fmtElapsed, historyOf, lastAtOrBefore, markersOf,
  parseReplayQuery, recentMark, replayQuery, segmentsOf, stateAt, stepEvent, timeline, trackFromColumns, valueAt,
} from "./replay";
import type { HistoryPoint } from "./live-state";

const T0 = Date.UTC(2026, 0, 1, 15, 0, 0);
const s = (seq: number, sec: number, x: number | null = seq, y: number | null = 0): StoredSample => ({
  seq, t: new Date(T0 + sec * 1000).toISOString(), receivedAt: new Date(T0 + sec * 1000).toISOString(),
  lat: null, lon: null, positionInput: x === null ? null : "field", x, y,
  hAcc: null, speed: null, heading: null, hr: null, hrSource: null, battery: null, synthetic: true,
});

describe("replay engine", () => {
  it("orders samples by device time then seq, so late arrivals take their true place", () => {
    const tr = buildTrack({ deviceId: "d", samples: [s(3, 3), s(1, 1), s(2, 2), s(0, 0)] }, 1);
    expect(tr.seq).toEqual([0, 1, 2, 3]);
  });

  it("finds the last sample at or before t (binary search)", () => {
    const times = [10, 20, 30];
    expect([5, 10, 15, 30, 99].map((t) => lastAtOrBefore(times, t))).toEqual([-1, 0, 0, 2, 2]);
    expect(lastAtOrBefore([], 5)).toBe(-1);
  });

  it("steps between stored positions without interpolating", () => {
    const tr = buildTrack({ deviceId: "d", samples: [s(0, 0, 10, 5), s(1, 1, 20, 6)] }, 1);
    expect(stateAt(tr, T0 - 1).status).toBe("not-started");
    expect(stateAt(tr, T0 + 999).fix).toMatchObject({ x: 10, y: 5, seq: 0 });
    expect(stateAt(tr, T0 + 1000).fix).toMatchObject({ x: 20, y: 6, seq: 1 });
    expect(stateAt(tr, T0 + 1500)).toMatchObject({ status: "live", ageS: 0.5 });
  });

  it("keeps the last fix through samples without position, reported as no-fix", () => {
    const tr = buildTrack({ deviceId: "d", samples: [s(0, 0, 10, 5), s(1, 1, null, null)] }, 1);
    const st = stateAt(tr, T0 + 1000);
    expect(st.status).toBe("no-fix");
    expect(st.sample!.seq).toBe(1);
    expect(st.fix).toMatchObject({ x: 10, seq: 0 });
  });

  it("marks recording gaps stale after 3 intervals and offline after 10", () => {
    const tr = buildTrack({ deviceId: "d", samples: [s(0, 0)] }, 1);
    expect(stateAt(tr, T0 + 3000).status).toBe("live");
    expect(stateAt(tr, T0 + 3001).status).toBe("gap");
    expect(stateAt(tr, T0 + 10_001).status).toBe("offline");
  });

  it("computes the recorded time span across devices", () => {
    const a = buildTrack({ deviceId: "a", samples: [s(0, 2), s(1, 9)] }, 1);
    const b = buildTrack({ deviceId: "b", samples: [s(0, 1)] }, 1);
    const empty = buildTrack({ deviceId: "c", samples: [] }, 1);
    expect(timeline([a, b, empty])).toEqual({ start: T0 + 1000, end: T0 + 9000 });
    expect(timeline([empty])).toBeNull();
  });

  it("advances the playback clock at the chosen speed and stops at the end", () => {
    expect(advance(1000, 500, 4, 10_000)).toEqual({ posMs: 3000, ended: false });
    expect(advance(9000, 1000, 2, 10_000)).toEqual({ posMs: 10_000, ended: true });
    expect(advance(1000, -50, 1, 10_000).posMs).toBe(1000);
  });

  it("round-trips position, speed and range through the URL, rejecting bad values", () => {
    expect(replayQuery(12_300, 4)).toBe("?t=12.3&speed=4");
    expect(parseReplayQuery(replayQuery(12_345.4, 4), 60_000)).toMatchObject({ posMs: 12_345, speed: 4, range: null });
    expect(parseReplayQuery("?t=999&speed=3", 60_000)).toMatchObject({ posMs: 60_000, speed: 1 });
    expect(parseReplayQuery("?t=abc", 60_000)).toMatchObject({ posMs: 0, speed: 1 });
    const q = replayQuery(15_000, 2, { from: 10_000, to: 20_500 });
    expect(q).toBe("?t=15&speed=2&from=10&to=20.5");
    expect(parseReplayQuery(q, 60_000)).toMatchObject({ posMs: 15_000, range: { from: 10_000, to: 20_500 } });
    // A position outside the range starts at the range; a reversed range is put in order; the whole recording is no range.
    expect(parseReplayQuery("?t=50&from=10&to=20", 60_000)).toMatchObject({ posMs: 10_000, range: { from: 10_000, to: 20_000 } });
    expect(parseReplayQuery("?from=20&to=10", 60_000).range).toEqual({ from: 10_000, to: 20_000 });
    expect(parseReplayQuery("?from=0&to=60", 60_000).range).toBeNull();
    expect(parseReplayQuery("?from=5&to=5.5", 60_000).range).toBeNull();
    expect(parseReplayQuery("?drill=evt_1&focus=a,b,bad%20id,c,d", 60_000)).toMatchObject({ drill: "evt_1", focus: ["a", "b", "c"] });
    expect(parseReplayQuery("?drill=%3Cx%3E", 60_000).drill).toBeNull();
  });

  it("clamps a range to the recording", () => {
    expect(clampRange({ from: -5000, to: 4000 }, 10_000)).toEqual({ from: 0, to: 4000 });
    expect(clampRange({ from: 2000, to: 99_000 }, 10_000)).toEqual({ from: 2000, to: 10_000 });
    expect(clampRange(null, 10_000)).toBeNull();
  });

  it("formats elapsed time", () => {
    expect(fmtElapsed(0)).toBe("0:00");
    expect(fmtElapsed(75_900)).toBe("1:15");
    expect(fmtElapsed(3_725_000)).toBe("1:02:05");
  });
});

const dev = (id: string, interval = 1): SessionDevice => ({
  deviceId: id, athleteId: `ath-${id}`, athleteLabel: `Athlete ${id}`, marker: id, team: null, playingPosition: null,
  expectedIntervalS: interval, capabilities: { position: true, speed: true, hr: true },
} as unknown as SessionDevice);

describe("replay from columns (P06-M01)", () => {
  const cols: ReplayColumns = {
    deviceId: "d", dt: [0, 100, 200], seq: [5, 6, 7], x: [1, null, 3], y: [2, null, 4], hAcc: [3.1, null, 2.9],
    speed: [1.5, 2, null], heading: [90, null, 91.5], hr: [140, null, 141.2], hrSrc: [0, null, 1], battery: [0.9, 0.9, null], synthetic: true,
  };
  it("rebuilds samples with their device time and heart-rate source", () => {
    const tr = trackFromColumns(cols, T0, ["synthetic.hr-model/1", "watch"], 0.1);
    expect(tr.times).toEqual([T0, T0 + 100, T0 + 200]);
    const st = stateAt(tr, T0 + 150);
    expect(st.status).toBe("no-fix");
    expect(st.sample).toMatchObject({ seq: 6, x: null, speed: 2, hr: null, hrSource: null, synthetic: true });
    expect(st.fix).toMatchObject({ x: 1, y: 2, seq: 5 });
    expect(stateAt(tr, T0 + 200).sample).toMatchObject({ hr: 141.2, hrSource: "watch", heading: 91.5, positionInput: "field" });
  });

  it("presents each device as the live view would have drawn it at that moment", () => {
    const tr = trackFromColumns(cols, T0, ["a", "b"], 0.1);
    expect(deviceViewAt(dev("d", 0.1), tr, T0 - 1)).toMatchObject({ state: "offline", latest: null, lastFix: null, lastReceivedAt: null });
    expect(deviceViewAt(dev("d", 0.1), tr, T0 + 50)).toMatchObject({ state: "live", lastFix: { x: 1, y: 2 } });
    expect(deviceViewAt(dev("d", 0.1), tr, T0 + 600).state).toBe("stale");
    expect(deviceViewAt(dev("d", 0.1), tr, T0 + 1300).state).toBe("offline");
    expect(deviceViewAt(dev("d", 0.1), tr, T0 + 600).lastReceivedAt).toBe(new Date(T0 + 200).toISOString());
  });

  it("selects history between two times", () => {
    const pts: HistoryPoint[] = [0, 1, 2, 3, 4].map((i) => ({ t: i * 10, speed: i, hr: null, x: i, y: 0 }));
    expect(between(pts, 10, 30).map((p) => p.t)).toEqual([10, 20, 30]);
    expect(between(pts, 11, 19)).toEqual([]);
    expect(between(pts, -5, 100)).toHaveLength(5);
    expect(historyOf(trackFromColumns(cols, T0, [], 1)).map((p) => p.x)).toEqual([1, null, 3]);
  });
});

const ev = (id: string, kind: SessionEvent["kind"], sec: number, label: string | null = null, deviceId: string | null = null): SessionEvent => ({
  id, sessionId: "s", kind, t: new Date(T0 + sec * 1000).toISOString(), label, deviceId, source: "coach", createdAt: new Date(T0).toISOString(),
});

describe("drill segments and event markers (P06-M01)", () => {
  const span = { start: T0, end: T0 + 100_000 };
  it("segments drills by the metrics window rule and clips them to the recording", () => {
    const events = [
      ev("a", "drill_start", -10, "Warm-up"), ev("a2", "drill_end", 20),
      ev("b", "drill_start", 30, "Routes"), ev("c", "drill_start", 50, null),
      ev("z", "drill_start", 200, "After"),
    ];
    expect(segmentsOf(events, span)).toEqual([
      { id: "a", label: "Warm-up", from: 0, to: 20_000, openEnd: false, clipped: true },
      { id: "b", label: "Routes", from: 30_000, to: 50_000, openEnd: true, clipped: false },
      { id: "c", label: "Drill", from: 50_000, to: 100_000, openEnd: true, clipped: true },
    ]);
  });

  it("places marks, finds the one just before the playhead and steps between events", () => {
    const m = markersOf([ev("m2", "mark", 40, "Late"), ev("m1", "mark", 10, "Rep 6", "dev-7"), ev("d", "drill_start", 20), ev("x", "mark", 120)], span);
    expect(m.map((x) => [x.id, x.at, x.inside])).toEqual([["m1", 10_000, true], ["d", 20_000, true], ["m2", 40_000, true], ["x", 120_000, false]]);
    expect(recentMark(m, 15_000)?.id).toBe("m1");
    expect(recentMark(m, 25_000)).toBeNull();
    expect(recentMark(m, 5000)).toBeNull();
    expect(stepEvent(m, 0, 1)).toBe(10_000);
    expect(stepEvent(m, 10_000, 1)).toBe(20_000);
    expect(stepEvent(m, 20_000, -1)).toBe(10_000);
    expect(stepEvent(m, 40_000, 1)).toBeNull();
  });
});

describe("synchronized chart series (P06-M01)", () => {
  const pts = (n: number, f: (i: number) => number | null, dt = 100): HistoryPoint[] =>
    Array.from({ length: n }, (_, i) => ({ t: i * dt, speed: f(i), hr: null, x: 0, y: 0 }));
  it("keeps every sample when there are few", () => {
    expect(chartSeries(pts(5, (i) => i), (p) => p.speed, 0, 1000)).toEqual([0, 1, 2, 3, 4].map((i) => ({ t: i * 100, v: i })));
  });

  it("thins long series by keeping each step's lowest and highest value, so a peak survives", () => {
    const series = chartSeries(pts(6000, (i) => (i === 3333 ? 9.7 : 3 + (i % 7) * 0.1)), (p) => p.speed, 0, 600_000, 200);
    expect(series.length).toBeLessThanOrEqual(220);
    expect(Math.max(...series.map((s) => s.v ?? 0))).toBe(9.7);
    expect(series.some((s) => s.t === 333_300 && s.v === 9.7)).toBe(true);
    for (let i = 1; i < series.length; i++) expect(series[i]!.t).toBeGreaterThanOrEqual(series[i - 1]!.t);
  });

  it("keeps a recording gap as a break when thinning", () => {
    const p = pts(6000, () => 3).map((x) => (x.t >= 300_000 ? { ...x, t: x.t + 20_000 } : x));
    const s = chartSeries(p, (x) => x.speed, 0, 620_000, 200);
    expect(s.filter((x) => x.v === null)).toHaveLength(1);
    expect(s.find((x) => x.v === null)!.t).toBe(299_901);
  });

  it("breaks the line at a gap and at unknown values, never drawing zero", () => {
    const p = [...pts(3, () => 2), { t: 10_000, speed: 3, hr: null, x: 0, y: 0 }, { t: 10_100, speed: null, hr: null, x: 0, y: 0 }];
    const s = chartSeries(p, (x) => x.speed, 0, 20_000);
    expect(s.map((x) => x.v)).toEqual([2, 2, 2, null, 3, null]);
  });

  // #23: at epoch-scale times, rounding could leave a sample exactly on a step's upper bound and the loop
  // re-read it forever. A bounded read counter turns a stall into a test failure instead of a hung worker.
  const bounded = (budget: number) => {
    let reads = 0;
    return (p: HistoryPoint) => {
      if (++reads > budget) throw new Error("chartSeries did not terminate");
      return p.speed;
    };
  };
  const epoch = 1797020000000;
  const track = Array.from({ length: 901 }, (_, i) => ({ t: epoch + i * 100, speed: 3 + Math.sin(i / 7), hr: null, x: 0, y: 0 }));

  it.each([699, 700, 701])("terminates for a 90 s track at 10 Hz with a %i-point budget (#23)", (max) => {
    const s = chartSeries(track, bounded(901 * 10), epoch, epoch + 90_000, max);
    for (let i = 1; i < s.length; i++) expect(s[i]!.t).toBeGreaterThanOrEqual(s[i - 1]!.t);
    expect(s[s.length - 1]!.t).toBe(epoch + 90_000);
    const vals = track.map((p) => p.speed);
    const kept = s.map((p) => p.v).filter((v): v is number => v !== null);
    expect(Math.max(...kept)).toBe(Math.max(...vals));
    expect(Math.min(...kept)).toBe(Math.min(...vals));
  });

  it("terminates and keeps extrema for fractional steps, duplicate times and the final endpoint (#23)", () => {
    for (let max = 3; max < 120; max++) {
      const p = Array.from({ length: 301 }, (_, i) => ({ t: epoch + 333 * Math.floor(i / 2), speed: i === 300 ? 50 : i % 5, hr: null, x: 0, y: 0 }));
      const s = chartSeries(p, bounded(301 * 10), epoch, epoch + 333 * 150, max);
      for (let i = 1; i < s.length; i++) expect(s[i]!.t).toBeGreaterThanOrEqual(s[i - 1]!.t);
      expect(s.some((x) => x.v === 50 && x.t === epoch + 333 * 150)).toBe(true);
      expect(Math.min(...s.map((x) => x.v ?? Infinity))).toBe(0);
    }
  });

  it("handles a zero span explicitly (#23)", () => {
    const p = Array.from({ length: 10 }, (_, i) => ({ t: epoch, speed: i, hr: null, x: 0, y: 0 }));
    const s = chartSeries(p, bounded(100), epoch, epoch, 4);
    expect(s.map((x) => x.v).sort()).toEqual([0, 9]);
    expect(s.every((x) => x.t === epoch)).toBe(true);
  });

  it("assigns line patterns by device in comparison order, whatever a panel leaves out (#24)", () => {
    const pat = linePatterns(["d2", "d1", "d4"]);
    // A heart-rate panel that only has d1 and d4 still looks them up by device: dashed and dotted.
    expect(["d1", "d4"].map((id) => pat.get(id))).toEqual([1, 2]);
    expect(pat.get("d2")).toBe(0);
    // Reordering reassigns by the new order.
    expect([...linePatterns(["d4", "d2", "d1"])]).toEqual([["d4", 0], ["d2", 1], ["d1", 2]]);
  });

  it("reads the value at the playhead without interpolating", () => {
    const p = pts(5, (i) => (i === 3 ? null : i));
    expect(valueAt(p, (x) => x.speed, 350, 1000)).toEqual({ t: 200, v: 2 });
    expect(valueAt(p, (x) => x.speed, 5000, 1000)).toBeNull();
  });
});
