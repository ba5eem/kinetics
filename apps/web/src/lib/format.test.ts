import { describe, expect, it } from "vitest";
import { fmtDateTime, fmtSessionSpan } from "./format";

describe("session date and span formatting (audit #125)", () => {
  it("distinguishes recurring practices at the same clock time on consecutive dates", () => {
    const day1 = fmtDateTime("2026-09-14T17:00:03.000Z", "UTC");
    const day2 = fmtDateTime("2026-09-15T17:00:03.000Z", "UTC");
    expect(day1).not.toBe(day2);
    expect(day1).toContain("Sep 14");
    expect(day2).toContain("Sep 15");
  });

  it("shows one date for same-day sessions and both dates for overnight or timezone-spanning sessions", () => {
    const sameDay = fmtSessionSpan("2026-09-14T17:00:00.000Z", "2026-09-14T18:30:00.000Z", "UTC");
    expect(sameDay).toContain("Sep 14");
    // End date is omitted on same-day span (appears once).
    expect(sameDay.split("Sep 14")).toHaveLength(2);

    const overnight = fmtSessionSpan("2026-09-14T23:15:00.000Z", "2026-09-15T00:45:00.000Z", "UTC");
    expect(overnight).toContain("Sep 14");
    expect(overnight).toContain("Sep 15");

    // In America/New_York (UTC-4 in Sep), 23:30 UTC is 19:30 Sep 14 and 04:30 UTC is 00:30 Sep 15.
    const tzSpan = fmtSessionSpan("2026-09-14T23:30:00.000Z", "2026-09-15T04:30:00.000Z", "America/New_York");
    expect(tzSpan).toContain("Sep 14");
    expect(tzSpan).toContain("Sep 15");

    const open = fmtSessionSpan("2026-09-14T17:00:00.000Z", null, "UTC");
    expect(open).toContain("In progress since");
    expect(open).toContain("Sep 14");
  });
});
