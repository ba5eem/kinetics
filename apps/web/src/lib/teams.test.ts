import { describe, expect, it } from "vitest";
import type { RosterEntry } from "@kinetics/telemetry";
import { ATTENDANCE, athleteName, attendanceSummary, parsePositions, schoolRefProblem, seasonDates, teamErrorText, todayIso } from "./teams";

const entry = (athleteId: string, jersey: string | null = null): RosterEntry => ({
  athleteId, schoolRef: athleteId, displayName: `Athlete ${athleteId}`, jersey, positions: [], deviceId: null, status: "active", synthetic: true,
  version: 1, athleteVersion: 1, rosters: 1,
});

describe("teams screen helpers", () => {
  it("parses positions typed with commas, spaces or slashes", () => {
    expect(parsePositions("qb, p / kr")).toEqual(["QB", "P", "KR"]);
    expect(parsePositions("  ")).toEqual([]);
  });

  it("refuses email addresses and odd characters as school IDs", () => {
    expect(schoolRefProblem("S-1001")).toBeNull();
    expect(schoolRefProblem("jo@school.edu")).toMatch(/not an email/);
    expect(schoolRefProblem("")).toMatch(/Give/);
    expect(schoolRefProblem("a b")).toMatch(/1–32/);
    expect(schoolRefProblem("-x")).toMatch(/1–32/);
  });

  it("counts attendance with unrecorded athletes kept separate (never assumed present or absent)", () => {
    const roster = [entry("a"), entry("b"), entry("c")];
    expect(attendanceSummary({ roster, attendance: { a: "present", b: "excused" } })).toEqual({ present: 1, late: 0, excused: 1, absent: 0, unrecorded: 1 });
  });

  it("labels every attendance status with text and a letter, not colour alone", () => {
    expect(ATTENDANCE.map((a) => a.code)).toEqual(["P", "L", "E", "A"]);
    expect(new Set(ATTENDANCE.map((a) => a.label)).size).toBe(4);
  });

  it("names athletes and seasons", () => {
    expect(athleteName(entry("x", "7"))).toBe("#7 Athlete x");
    expect(athleteName(entry("x"))).toBe("Athlete x");
    expect(seasonDates({ startsOn: "2026-08-10", endsOn: null })).toBe("from 2026-08-10");
    expect(seasonDates({ startsOn: "2026-08-10", endsOn: "2026-11-20" })).toBe("2026-08-10 – 2026-11-20");
    expect(todayIso(new Date(2026, 0, 5))).toBe("2026-01-05");
  });

  it("explains refusals in plain language, falling back to the general text", () => {
    expect(teamErrorText(409, { error: "device_already_assigned" })).toMatch(/already wears this device/);
    expect(teamErrorText(403, { error: "forbidden" })).toMatch(/coach role/);
    // P08-R01 conflicts (audit #109, #111, #112).
    expect(teamErrorText(409, { error: "roster_changed" })).toMatch(/Someone else changed/);
    expect(teamErrorText(409, { error: "athlete_name_differs" })).toMatch(/already known under another name/);
    expect(teamErrorText(409, { error: "season_changed" })).toMatch(/season changed/);
    expect(teamErrorText(500, { error: "x" })).toMatch(/500: x/);
  });
});
