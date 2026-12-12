import { describe, expect, it } from "vitest";
import { STATUS_TEXT, apiErrorText, fmtSimTime, memberRow, membersFromRows, runRequest, type RunForm } from "./lab";

const form = (o: Partial<RunForm> = {}): RunForm => ({
  name: "Run", teamId: "", scenario: "routes", playId: "", minutes: "5", athletes: "", seed: "42", rate: "4", profile: "watch-gnss-hr",
  samplingHz: "1", packetLossPct: "", latencyMs: "", failuresPerHour: "", missingPct: "", noiseM: "", failures: [], ...o,
});

describe("Simulation Lab helpers (P03-M04)", () => {
  it("turns the form into a request: blanks stay null (the profile's own), percentages become probabilities", () => {
    const r = runRequest(form({ packetLossPct: "5", missingPct: "12.5", latencyMs: "300", athletes: "8" }));
    expect("req" in r && r.req).toMatchObject({
      name: "Run", teamId: null, rate: 4, scenario: "routes", minutes: 5, athletes: 8, seed: 42,
      device: { profile: "watch-gnss-hr", samplingHz: 1, packetLoss: 0.05, latencyMs: 300, failuresPerHour: null, missing: 0.125, noiseM: null },
      failures: [],
    });
  });

  it("with a team the squad size comes from the team", () => {
    const r = runRequest(form({ teamId: "team_1", athletes: "8" }));
    expect("req" in r && r.req.athletes).toBeNull();
  });

  it("failures: times only for timed kinds, blank outage duration = for good, a device must be chosen", () => {
    const r = runRequest(form({
      failures: [
        { device: "2", kind: "outage", atS: "30", durationS: "" },
        { device: "0", kind: "late", atS: "99", durationS: "5" },
      ],
    }));
    expect("req" in r && r.req.failures).toEqual([
      { device: 2, kind: "outage", atS: 30, durationS: null },
      { device: 0, kind: "late", atS: 0, durationS: null },
    ]);
    const bad = runRequest(form({ failures: [{ device: "", kind: "outage", atS: "x", durationS: "" }] }));
    expect("error" in bad && bad.error).toMatch(/choose a device.*time must be a number/);
  });

  it("reports form problems instead of sending them", () => {
    const r = runRequest(form({ name: " ", seed: "", noiseM: "abc" }));
    expect("error" in r && r.error).toMatch(/Seed must be a number.*Position noise.*name/);
  });

  it("team rows: blank characteristic = drawn (null), numbers parsed", () => {
    const m = { number: 12, name: "Synthetic QB 1", position: "QB", topSpeedMps: 8.1, accelMps2: null, hrMaxBpm: null, hrRestBpm: 60, vo2max: null };
    const row = memberRow(m);
    expect(row).toMatchObject({ number: "12", topSpeedMps: "8.1", accelMps2: "", hrRestBpm: "60" });
    expect(membersFromRows([row])).toEqual({ members: [m] });
    expect(membersFromRows([{ ...row, number: "" }])).toMatchObject({ error: expect.stringMatching(/whole number/) });
    expect(membersFromRows([{ ...row, vo2max: "fast" }])).toMatchObject({ error: expect.stringMatching(/vo2max/) });
  });

  it("formats simulated time and status without relying on colour", () => {
    expect(fmtSimTime(0)).toBe("0:00");
    expect(fmtSimTime(83.9)).toBe("1:23");
    expect(fmtSimTime(3725)).toBe("1:02:05");
    expect(fmtSimTime(null)).toBe("—");
    for (const v of Object.values(STATUS_TEXT)) expect(v).toMatch(/^\S+ [A-Z][a-z]+$/);
  });

  it("explains API errors", () => {
    expect(apiErrorText(400, { error: "invalid_request", issues: [{ path: "minutes", message: "Too big" }] })).toMatch(/minutes — Too big/);
    expect(apiErrorText(400, { error: "too_fast", message: "28 devices at 20 Hz allow at most 3.5×" })).toMatch(/3.5×/);
    expect(apiErrorText(401, { error: "unauthorized" })).toMatch(/Sign in again/);
    expect(apiErrorText(403, { error: "forbidden" })).toMatch(/coach role/);
    expect(apiErrorText(500, null)).toMatch(/500/);
  });
});

describe("Simulation Lab play runs (P06-M04)", () => {
  it("sends the play only with the play scenario, and asks for one", () => {
    const r = runRequest(form({ scenario: "play", playId: "play_1" }));
    expect("req" in r && r.req.playId).toBe("play_1");
    const other = runRequest(form({ scenario: "routes", playId: "play_1" }));
    expect("req" in other && other.req.playId).toBeNull();
    const none = runRequest(form({ scenario: "play", playId: "" }));
    expect("error" in none && none.error).toContain("Choose the play to run");
  });
});
