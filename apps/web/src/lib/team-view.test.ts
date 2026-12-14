import { describe, expect, it } from "vitest";
import { statOf } from "@kinetics/metrics";
import { DASH } from "./format";
import { CARE_TEXT, trendAthletesText, trendBaselineText, fmtCi, fmtFlagCounts, fmtMedianIqr, fmtMissing, fmtRange, fmtTeam, teamLabel, teamReportPath, teamUnit, toDisplay } from "./team-view";

describe("team view formatting (P05-M03)", () => {
  it("converts SI only at the display edge", () => {
    expect(fmtTeam(1000, "m")).toBe("1,094");
    expect(fmtTeam(100, "m/min")).toBe("109");
    expect(fmtTeam(8, "m/s")).toBe("17.9");
    expect(fmtTeam(3, "count")).toBe("3");
    expect(fmtTeam(2.5, "count")).toBe("2.5");
    expect(fmtTeam(151.4, "bpm")).toBe("151");
    expect(fmtTeam(null, "m")).toBe(DASH);
    expect(fmtTeam(Number.NaN, "m")).toBe(DASH);
    expect(toDisplay(100, "m")).toBeCloseTo(109.36, 2);
    expect(toDisplay(10, "m/s")).toBeCloseTo(22.37, 2);
    expect(toDisplay(150, "bpm")).toBe(150);
  });

  it("labels metrics and units, falling back to the id", () => {
    expect(teamLabel("distance.rate")).toBe("Distance per minute");
    expect(teamUnit("distance.rate")).toBe("yd/min");
    expect(teamLabel("unknown.metric")).toBe("unknown.metric");
    expect(teamUnit("unknown.metric")).toBe("");
  });

  it("shows the IQR only from 4 values and the interval only from 6", () => {
    const three = statOf([100, 110, 120]);
    expect(fmtMedianIqr(three, "count")).toBe("110");
    expect(fmtCi(three, "count")).toBe("n < 6: too few for an interval");
    const six = statOf([1, 2, 3, 4, 5, 6]);
    expect(fmtMedianIqr(six, "count")).toBe("3.5 (IQR 2.3–4.8)");
    expect(fmtCi(six, "count")).toBe("1–6 (96.9 %)");
    const none = statOf([]);
    expect(fmtMedianIqr(none, "m")).toBe(DASH);
    expect(fmtCi(none, "m")).toBe(DASH);
    expect(fmtRange(none, "m")).toBe(DASH);
    expect(fmtRange(statOf([5]), "count")).toBe("5");
    expect(fmtRange(six, "count")).toBe("1–6");
  });

  it("names missing values by reason with counts", () => {
    expect(fmtMissing({ missing: [] })).toBe("none");
    expect(
      fmtMissing({
        missing: [
          { reason: "no_movement_data", count: 2 },
          { reason: "not_reported", count: 1 },
        ],
      }),
    ).toBe("3: no usable position or speed in this window (2) · not computed for this athlete (1)");
  });

  it("counts flags against n and explains caveats in words", () => {
    expect(fmtFlagCounts({ n: 7, flags: { partial: 3 } }, { partial: { short: "partial coverage" } })).toBe("partial coverage 3 of 7");
    expect(fmtFlagCounts({ n: 7, flags: {} }, {})).toBe("");
    for (const text of Object.values(CARE_TEXT)) expect(text.length).toBeGreaterThan(10);
    expect(teamReportPath("abc")).toBe("/sessions/abc/team");
  });

  it("a session without values reads n = 0 with its total and missing count, and the next comparison names its baseline (#13)", () => {
    const none = { n: 0, median: null, q1: null, q3: null, min: null, max: null, ci: null };
    const empty = { stat: none, total: 3, missing: 3, comparedWith: null, skipped: 0 };
    expect(trendAthletesText(empty)).toBe("0 of 3 (3 missing): no values");
    expect(fmtMedianIqr(none, "m")).toBe("—");
    expect(fmtCi(none, "m")).toBe("—");
    expect(fmtRange(none, "m")).toBe("—");
    expect(trendBaselineText(empty, (t) => t.slice(0, 10))).toMatch(/no median, and nothing to compare/);
    const after = { stat: { ...none, n: 2, median: 4 }, total: 2, missing: 0, comparedWith: { sessionId: "a", sessionName: "Practice a", t: "2026-09-01T16:00:00Z" }, skipped: 1 };
    expect(trendAthletesText(after)).toBe("2 of 2");
    expect(trendBaselineText(after, (t) => t.slice(0, 10))).toBe("Compared with 2026-09-01 · Practice a (1 session without values skipped)");
    expect(trendBaselineText({ ...after, comparedWith: null, skipped: 0 }, (t) => t)).toBeNull();
    expect(CARE_TEXT.after_gap).toMatch(/without values/);
  });
});
