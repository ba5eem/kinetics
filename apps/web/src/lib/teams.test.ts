import { describe, expect, it } from "vitest";
import type { RosterEntry } from "@kinetics/telemetry";
import { ATTENDANCE, athleteName, attendanceSummary, parsePositions, positionsText, positionsToSend, rosterLabels, schoolRefProblem, seasonDates, teamErrorText, todayIso } from "./teams";

const entry = (athleteId: string, jersey: string | null = null): RosterEntry => ({
  athleteId, schoolRef: athleteId, displayName: `Athlete ${athleteId}`, jersey, positions: [], deviceId: null, status: "active", synthetic: true,
  version: 1, athleteVersion: 1, rosters: 1,
});

describe("teams screen helpers", () => {
  it("parses positions separated by commas or spaces; a slash belongs to the code (audit #117)", () => {
    expect(parsePositions("qb, p / kr")).toEqual(["QB", "P", "KR"]);
    expect(parsePositions("  ")).toEqual([]);
    expect(parsePositions("WR/KR")).toEqual(["WR/KR"]);
    expect(parsePositions("wr, kr")).toEqual(["WR", "KR"]);
    expect(parsePositions("wr/kr, Ls")).toEqual(["WR/KR", "LS"]);
  });

  it("round-trips stored codes, and keeps them when the field is unchanged (audit #117)", () => {
    for (const ps of [["WR/KR"], ["WR", "KR"], ["QB", "P/K", "H", "LS"], ["DB+", "S-1"], []]) {
      expect(parsePositions(positionsText(ps))).toEqual(ps);
      expect(positionsToSend(positionsText(ps), ps)).toEqual(ps);
    }
    // Only a changed field is parsed again; order is kept.
    expect(positionsToSend("WR/KR, RS", ["WR/KR"])).toEqual(["WR/KR", "RS"]);
    expect(positionsToSend("ls, qb, p/k, h", ["QB"])).toEqual(["LS", "QB", "P/K", "H"]);
  });

  it("labels a combined code and two positions differently (audit #117)", () => {
    const twin = (id: string, ref: string, positions: string[]): RosterEntry => ({ ...entry(id, "8"), schoolRef: ref, displayName: "Synthetic Twin", positions });
    const labels = rosterLabels([twin("a", "S-0001", ["WR/KR"]), twin("b", "S-0002", ["WR", "KR"])]);
    expect(labels.get("a")).not.toBe(labels.get("b"));
    expect(labels.get("b")).toContain("WR, KR");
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

describe("telling athletes apart (audit #114)", () => {
  const twin = (athleteId: string, schoolRef: string, positions: string[] = []): RosterEntry => ({ ...entry(athleteId, "8"), schoolRef, displayName: "Synthetic Twin", positions });

  it("keeps unique names as they are and adds positions and a short school ID tail to repeated ones", () => {
    const labels = rosterLabels([twin("a", "S-1001", ["WR"]), twin("b", "S-2001", ["WR"]), entry("c", "8")]);
    expect(labels.get("c")).toBe("#8 Athlete c");
    expect(labels.get("a")).toBe("#8 Synthetic Twin (WR, ID …1001)");
    expect(labels.get("b")).toBe("#8 Synthetic Twin (WR, ID …2001)");
    expect(new Set(labels.values()).size).toBe(3);
  });

  it("shows only as much of the school ID as needed (at least 3 characters), never the whole when a tail suffices", () => {
    const labels = rosterLabels([twin("a", "SYN-AB12CD"), twin("b", "SYN-FF34EE")]);
    expect(labels.get("a")).toBe("#8 Synthetic Twin (ID …2CD)");
    expect(labels.get("b")).toBe("#8 Synthetic Twin (ID …4EE)");
    expect(labels.get("a")).not.toContain("SYN-AB12CD");
  });

  it("matches names regardless of case and spacing", () => {
    const a = { ...twin("a", "X-100"), displayName: "Synthetic  twin" };
    const labels = rosterLabels([a, twin("b", "X-200")]);
    expect(labels.get("a")).toMatch(/\(ID …100\)$/);
    expect(labels.get("b")).toMatch(/\(ID …200\)$/);
  });

  it("a large synthetic fill with repeated numbers yields 120 distinct labels", () => {
    const roster = Array.from({ length: 120 }, (_, i) => ({ ...entry(`ra_${i}`, String(i % 100)), displayName: `Synthetic ${["QB", "WR"][i % 2]} ${i % 100}`, schoolRef: `SYN-${(0xa0000000 + i * 7919).toString(16).toUpperCase()}`, positions: [["QB", "WR"][i % 2]!] }));
    const labels = rosterLabels(roster);
    expect(new Set(labels.values()).size).toBe(120);
  });
});

describe("substitution times on the game's timeline (audit #113)", () => {
  // Local (browser) times: the tests build them with the local Date constructor, so they hold in any time zone.
  const local = (d: number, h: number, m: number) => new Date(2026, 11, d, h, m).getTime();
  const iso = (ms: number) => new Date(ms).toISOString();
  it("places a time on the start day, or the next day for a game that crossed midnight", async () => {
    const { substitutionInstant } = await import("./teams");
    const start = iso(local(5, 23, 0));
    const end = iso(local(6, 1, 30));
    expect(substitutionInstant(start, end, Date.now(), "23:40")).toEqual({ ok: true, t: iso(local(5, 23, 40)) });
    expect(substitutionInstant(start, end, Date.now(), "00:15")).toEqual({ ok: true, t: iso(local(6, 0, 15)) });
    expect(substitutionInstant(start, end, Date.now(), "01:34:59")).toEqual({ ok: true, t: iso(local(6, 1, 34) + 59_000) }); // within the tolerance
    const out = substitutionInstant(start, end, Date.now(), "12:00");
    expect(out).toMatchObject({ ok: false });
    expect(out && !out.ok && out.error).toMatch(/not within the game/);
    expect(substitutionInstant(start, end, Date.now(), "7pm")).toBeNull();
  });
  it("a running game ends at now", async () => {
    const { substitutionInstant } = await import("./teams");
    const start = iso(local(5, 18, 0));
    expect(substitutionInstant(start, null, local(5, 19, 0), "18:30")).toEqual({ ok: true, t: iso(local(5, 18, 30)) });
    expect(substitutionInstant(start, null, local(5, 19, 0), "20:00")).toMatchObject({ ok: false });
  });
  it("shows the date only for a time past the start day", async () => {
    const { substitutionTimeText } = await import("./teams");
    const start = iso(local(5, 23, 0));
    expect(substitutionTimeText(iso(local(5, 23, 40)), start)).not.toMatch(/Dec|12/);
    expect(substitutionTimeText(iso(local(6, 0, 15)), start)).toMatch(/6/);
  });
  it("explains the server's timeline refusals", async () => {
    const { teamErrorText } = await import("./teams");
    expect(teamErrorText(422, { error: "time_before_start" })).toMatch(/before the game started/);
    expect(teamErrorText(422, { error: "time_after_end" })).toMatch(/after the game ended/);
    expect(teamErrorText(422, { error: "time_required" })).toMatch(/give the time/);
  });
});

describe("season session pages (audit #119)", () => {
  it("a reload of the newest page keeps older pages without repeats or gaps", async () => {
    const { mergeSessionPages } = await import("./teams");
    const ses = (id: string) => ({ id, name: id, kind: "practice" as const, opponent: null, startedAt: "2026-09-01T18:00:00Z", endedAt: null, synthetic: true, attendance: { present: 0, late: 0, excused: 0, absent: 0 } });
    const shown = ["s5", "s4", "s3", "s2", "s1"].map(ses); // pages [s5, s4] + [s3, s2] + [s1]
    // A new session started: the fresh newest page is [s6, s5]; s4 left it but is still shown, once.
    expect(mergeSessionPages(["s6", "s5"].map(ses), shown).map((x) => x.id)).toEqual(["s6", "s5", "s4", "s3", "s2", "s1"]);
  });
});
