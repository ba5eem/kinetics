import { describe, expect, it } from "vitest";
import type { HistoryEntry } from "@kinetics/metrics";
import { activityOptions, differenceDirection, fmtDifference, fmtValue, groupFor, groupOptions, parseBpm, sprintRows, timelineShown, timelineTarget, verdictText, windowName } from "./athlete-view";

/* P05-M02: athlete history display helpers. */

function entry(o: { key: string; sensor: string; from: string; kind?: "session" | "drill"; label?: string | null; hr?: "measured" | "synthetic" | null; sprints?: { start: string; peakSpeed: number; distanceM: number; durationS: number }[] }): HistoryEntry {
  return {
    key: o.key,
    sessionId: o.key.split("/")[0]!,
    sessionName: `Session ${o.key}`,
    sessionStartedAt: o.from,
    synthetic: true,
    window: { id: o.key.split("/")[1]!, kind: o.kind ?? "session", label: o.label ?? null, from: o.from, to: o.from, open: false },
    deviceId: "d",
    athleteId: "a",
    athleteLabel: "A",
    marker: "1",
    team: null,
    playingPosition: null,
    sensor: { key: o.sensor, label: `Label ${o.sensor}`, synthetic: true, position: "geographic", rateBand: 10, deviceSpeed: true },
    hrMaxBpm: null,
    durationS: 60,
    truncated: false,
    quality: { hrProvenance: o.hr ?? null } as HistoryEntry["quality"],
    metrics: [],
    sprints: (o.sprints ?? []).map((s) => ({ ...s, end: s.start })),
    hrZones: { id: "hr.zones", version: "v0", seconds: null, reason: null, flags: [] },
  };
}

describe("athlete view helpers", () => {
  it("formats values and signed differences with a glyph (never colour alone), unknown as a dash", () => {
    expect(fmtValue(100, "m")).toBe("109");
    expect(fmtValue(10, "m/s")).toBe("22.4");
    expect(fmtValue(null, "m")).toBe("—");
    expect(fmtDifference(9.144, "m")).toBe("▲ 10");
    expect(fmtDifference(-0.44704, "m/s")).toBe("▼ 1.0");
    expect(fmtDifference(0.01, "m/s")).toBe("= 0.0");
    expect(fmtDifference(-75, "s")).toBe("▼ 1:15");
    expect(fmtDifference(null, "m")).toBe("—");
  });

  it("device groups by use, activities with whole sessions first, drill labels merged case-insensitively", () => {
    const es = [
      entry({ key: "a/session", sensor: "vest", from: "2026-09-01T10:00:00Z" }),
      entry({ key: "b/session", sensor: "watch", from: "2026-09-02T10:00:00Z" }),
      entry({ key: "c/session", sensor: "watch", from: "2026-09-03T10:00:00Z" }),
      entry({ key: "c/d1", sensor: "watch", from: "2026-09-03T10:05:00Z", kind: "drill", label: "Gassers" }),
      entry({ key: "b/d1", sensor: "watch", from: "2026-09-02T10:05:00Z", kind: "drill", label: "gassers " }),
    ];
    expect(groupOptions(es).map((g) => [g.value, g.count])).toEqual([["watch", 2], ["vest", 1]]);
    expect(activityOptions(es, "watch").map((a) => [a.value, a.count])).toEqual([["session", 2], ["drill:gassers", 2]]);
    expect(windowName(es[3]!)).toBe("Drill: Gassers");
  });

  it("heart-rate metrics use the heart-rate group of the newest window with the chosen device", () => {
    const es = [
      entry({ key: "a/session", sensor: "watch", from: "2026-09-01T10:00:00Z", hr: "measured" }),
      entry({ key: "b/session", sensor: "watch", from: "2026-09-02T10:00:00Z", hr: "synthetic" }),
    ];
    expect(groupFor(es, "distance", "watch", "session")).toBe("watch");
    expect(groupFor(es, "hr.mean", "watch", "session")).toBe("hr|syn|synthetic");
    expect(groupFor(es, "hr.mean", "vest", "session")).toBeNull();
  });

  it("sprints from whole sessions of one device, sorted, ties newest first", () => {
    const es = [
      entry({ key: "a/session", sensor: "vest", from: "2026-09-01T10:00:00Z", sprints: [{ start: "2026-09-01T10:01:00Z", peakSpeed: 8, distanceM: 20, durationS: 3 }] }),
      entry({ key: "b/session", sensor: "vest", from: "2026-09-02T10:00:00Z", sprints: [{ start: "2026-09-02T10:01:00Z", peakSpeed: 8, distanceM: 30, durationS: 2 }] }),
      entry({ key: "b/d", sensor: "vest", kind: "drill", from: "2026-09-02T10:00:00Z", sprints: [{ start: "2026-09-02T10:01:00Z", peakSpeed: 8, distanceM: 30, durationS: 2 }] }),
      entry({ key: "w/session", sensor: "watch", from: "2026-09-03T10:00:00Z", sprints: [{ start: "2026-09-03T10:01:00Z", peakSpeed: 9, distanceM: 40, durationS: 4 }] }),
    ];
    expect(sprintRows(es, "vest", "peak").map((r) => r.sessionId)).toEqual(["b", "a"]);
    expect(sprintRows(es, "vest", "duration").map((r) => r.sessionId)).toEqual(["a", "b"]);
  });

  it("maximum heart rate is a whole number from 100 to 240", () => {
    expect(parseBpm("195")).toBe(195);
    expect(parseBpm("95")).toBeNull();
    expect(parseBpm("190.5")).toBeNull();
    expect(parseBpm("")).toBeNull();
  });

  it("explains a comparability verdict in words", () => {
    expect(verdictText("comparable", [])).toBe("Comparable");
    expect(verdictText("not_comparable", ["unknown", "whole_session", "coverage"])).toBe("Not comparable: a value is unknown");
    expect(verdictText("not_comparable", ["sensor"])).toBe("Not comparable: different kinds of device (position source, sampling rate or speed measurement)");
  });
});

describe("differenceDirection", () => {
  it("follows the displayed rounding, so a near-zero change is neither up nor down", () => {
    expect(differenceDirection(-0.4, "m")).toBe("same");
    expect(differenceDirection(2, "m")).toBe("up");
    expect(differenceDirection(-2, "m")).toBe("down");
    expect(differenceDirection(null, "m")).toBeNull();
  });
});

describe("timeline target (#19)", () => {
  const es = [{ key: "ses_new/session", sessionId: "ses_new" }, { key: "ses_new/d1", sessionId: "ses_new" }];
  it("opens the linked session directly even when the history page left it out", () => {
    expect(timelineTarget("ses_old/session", es, "ses_new")).toEqual({ sessionId: "ses_old", inHistory: false });
    expect(timelineTarget("ses_old/drill_7", es, "ses_new")).toEqual({ sessionId: "ses_old", inHistory: false });
  });
  it("keeps normal history navigation", () => {
    expect(timelineTarget("ses_new/d1", es, "ses_new")).toEqual({ sessionId: "ses_new", inHistory: true });
    expect(timelineTarget(null, es, "ses_new")).toEqual({ sessionId: "ses_new", inHistory: true });
    expect(timelineTarget(null, [], null)).toEqual({ sessionId: null, inHistory: true });
    expect(timelineTarget("/session", es, "ses_new")).toEqual({ sessionId: null, inHistory: false });
  });
});

describe("timelineShown (#19)", () => {
  it("draws a linked session's timeline even when the history page has no entries", () => {
    const t = timelineTarget("ses_old/session", [], null);
    expect(timelineShown(null, t)).toBe(true);
  });
  it("draws nothing without history and without a link, and always with history in view", () => {
    expect(timelineShown(null, timelineTarget(null, [], null))).toBe(false);
    expect(timelineShown(null, timelineTarget("/session", [], null))).toBe(false);
    expect(timelineShown("g", timelineTarget(null, [], null))).toBe(true);
  });
});
