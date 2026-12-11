import { describe, expect, it } from "vitest";
import type { StoredSample } from "@kinetics/telemetry";
import {
  advance, buildTrack, fmtElapsed, lastAtOrBefore, parseReplayQuery, replayQuery, stateAt, timeline,
} from "./replay";

const T0 = Date.UTC(2026, 0, 1, 15, 0, 0);
const s = (seq: number, sec: number, x: number | null = seq, y: number | null = 0): StoredSample => ({
  seq, t: new Date(T0 + sec * 1000).toISOString(), receivedAt: new Date(T0 + sec * 1000).toISOString(),
  lat: null, lon: null, positionInput: x === null ? null : "field", x, y,
  hAcc: null, speed: null, heading: null, hr: null, hrSource: null, battery: null, synthetic: true,
});

describe("replay engine", () => {
  it("orders samples by device time then seq, so late arrivals take their true place", () => {
    const tr = buildTrack({ deviceId: "d", samples: [s(3, 3), s(1, 1), s(2, 2), s(0, 0)] }, 1);
    expect(tr.samples.map((x) => x.seq)).toEqual([0, 1, 2, 3]);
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

  it("round-trips position and speed through the URL, rejecting bad values", () => {
    expect(replayQuery(12_300, 4)).toBe("?t=12.3&speed=4");
    expect(parseReplayQuery(replayQuery(12_345.4, 4), 60_000)).toEqual({ posMs: 12_345, speed: 4 });
    expect(parseReplayQuery("?t=999&speed=3", 60_000)).toEqual({ posMs: 60_000, speed: 1 });
    expect(parseReplayQuery("?t=abc", 60_000)).toEqual({ posMs: 0, speed: 1 });
  });

  it("formats elapsed time", () => {
    expect(fmtElapsed(0)).toBe("0:00");
    expect(fmtElapsed(75_900)).toBe("1:15");
    expect(fmtElapsed(3_725_000)).toBe("1:02:05");
  });
});
