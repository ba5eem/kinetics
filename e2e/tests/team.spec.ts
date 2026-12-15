import { apiTarget, expect, test, token } from "./auth";
import { SYNTHETIC_DEMO_FIELD } from "@kinetics/field";
import type { HistoryEntry } from "@kinetics/metrics";
import { buildRoster, createSyntheticSession, runPhantomSquad } from "@kinetics/simulator";
import { API_PORT } from "../playwright.config";

/**
 * P05-M03: team analytics from stored telemetry. Every aggregate shows n, missing counts and, where it
 * applies, uncertainty; groups are never ranked; sessions are compared with caveats.
 */
const API = `http://127.0.0.1:${API_PORT}`;
const target = apiTarget(API);
const headers = { get authorization() { return `Bearer ${token()}`; } }; // read when used, after setup
const field = SYNTHETIC_DEMO_FIELD;

test("team report and team across sessions: n, missing, intervals, drills, participation", async ({ page, request }) => {
  test.setTimeout(150_000);
  const stamp = Date.now();
  const teamName = `E2E Team ${stamp}`;
  // Two sessions of the same synthetic team (8 athletes, then 3), 66 s of watch-class data each (2 Hz, simulated
  // HR) sent in real time, both at once. Per-minute rates need at least 60 s of measured time.
  const made = [];
  for (const [i, n] of [[0, 8], [1, 3]] as const) {
    // Stable athlete ids for this run: the second session has the first three athletes of the first.
    const roster = buildRoster(n, field, 2, "none", { scenario: "conditioning", seed: 20 + i, profile: "watch-gnss-hr", teamName }).map((r, k) => ({ ...r, athleteId: `e2e-team-${stamp}-${k + 1}` }));
    const s = await createSyntheticSession(target, { field, hz: 2, name: `E2E team ${i === 0 ? "A" : "B"} ${stamp}`, roster });
    made.push({ id: s.id, roster, t0: Date.now() });
  }
  await Promise.all(made.map((m) => runPhantomSquad({ target, sessionId: m.id, roster: m.roster, field, hz: 2, count: 132 })));
  for (const m of made) {
    const ev = (kind: string, t: number) => request.post(`${API}/v1/sessions/${m.id}/events`, { headers, data: { kind, label: "Gassers", t: new Date(t).toISOString() } });
    expect((await ev("drill_start", m.t0 + 1_000)).ok()).toBe(true);
    expect((await ev("drill_end", m.t0 + 63_000)).ok()).toBe(true);
    expect((await request.post(`${API}/v1/sessions/${m.id}/end`, { headers })).ok()).toBe(true);
  }
  const sessions = made.map((m) => m.id);
  const [first, second] = sessions as [string, string];

  // The API: every athlete in every window.
  const report = (await (await request.get(`${API}/v1/sessions/${first}/team`)).json()) as { entries: HistoryEntry[]; windows: { kind: string }[] };
  const athletes = new Set(report.entries.map((e) => e.athleteId)).size;
  expect(report.windows.map((w) => w.kind)).toEqual(["session", "drill"]);
  expect(report.entries).toHaveLength(athletes * 2);
  expect((await request.get(`${API}/v1/team/sessions?team=${"x".repeat(41)}`)).status()).toBe(400);

  // The team report for the first session.
  await page.setViewportSize({ width: 1366, height: 900 });
  await page.goto(`/sessions/${first}/team`);
  await expect(page.getByText("SYNTHETIC DATA").first()).toBeVisible();
  await expect(page.getByTestId("participation-counts")).toContainText(`${athletes} registered`);
  // Everyone in one group: n of n, and an interval once there are 6 or more.
  await page.getByRole("radio", { name: "Everyone" }).click();
  const row = page.getByTestId("group-row").first();
  await expect(row).toContainText(`${athletes} of ${athletes}`);
  await expect(row).toContainText("%)");
  // Position groups are small: too few for an interval, and the page says so.
  await page.getByRole("radio", { name: "Position group" }).click();
  await expect(page.getByTestId("group-row").filter({ hasText: "too few for an interval" }).first()).toBeVisible();
  // Every metric row says how many athletes it covers; accelerations need 10 Hz speed, so all are missing with the reason.
  const accel = page.locator('[data-testid="all-metrics-row"][data-metric="accel.count"]');
  await expect(accel).toContainText(`0 of ${athletes}`);
  await expect(accel).toContainText("10 Hz");
  // The drill: intensity per minute, and its name switches the window.
  const drill = page.getByTestId("drill-row");
  await expect(drill).toHaveCount(1);
  await expect(drill).toContainText("Gassers");
  await expect(drill.getByTestId("drill-rate")).toContainText(/\d/);
  await drill.getByRole("button").click();
  await expect(page.getByTestId("team-summary")).toContainText("Drill: Gassers");

  // Across sessions for the team: two sessions, the second with fewer than half as many athletes, flagged.
  await page.goto(`/team?team=${encodeURIComponent(teamName)}`);
  const trends = page.getByTestId("team-trends");
  // A team label without a team record is chosen as "label:<name>" (a registered team as "id:<teamId>", #110).
  await expect(trends.getByTestId("trend-team")).toHaveValue(`label:${teamName}`);
  await expect(trends.getByTestId("trend-row")).toHaveCount(2, { timeout: 20_000 });
  await expect(trends.getByTestId("trend-point")).toHaveCount(2);
  const newest = trends.getByTestId("trend-row").first();
  await expect(newest).toContainText("E2E team B");
  await expect(newest).toContainText("3 of 3");
  await expect(newest).toContainText("fewer than half as many athletes");
  await expect(trends.getByTestId("attendance-row")).toHaveCount(8);
  await expect(trends.getByTestId("attendance-row").filter({ hasText: "2 of 2" })).toHaveCount(3);
  await expect(trends.getByTestId("attendance-row").filter({ hasText: "1 of 2" })).toHaveCount(5);
  // A metric nobody has (accelerations need 10 Hz device speed): both sessions stay, n = 0 of the total, no dot, no median (#13).
  await trends.getByTestId("trend-metric").selectOption("accel.count");
  await expect(trends.getByTestId("trend-all-missing")).toBeVisible();
  await expect(trends.getByTestId("trend-row")).toHaveCount(2);
  await expect(trends.getByTestId("trend-point")).toHaveCount(0);
  await expect(trends.getByTestId("trend-point-missing")).toHaveCount(2);
  await expect(trends.getByTestId("trend-row").first()).toContainText("0 of 3 (3 missing): no values");
  await expect(trends.getByTestId("trend-row").last()).toContainText("0 of 8 (8 missing): no values");
  await trends.getByTestId("trend-metric").selectOption("distance.rate");
  await expect(trends.getByTestId("trend-point")).toHaveCount(2);
  // The drill as the activity.
  await trends.getByTestId("trend-activity").selectOption("drill:gassers");
  await expect(trends.getByTestId("trend-summary")).toContainText("Gassers");
  await expect(trends.getByTestId("trend-row")).toHaveCount(2);
  // Links: session row to its report, and the live view to the report.
  await newest.getByRole("link").click();
  await expect(page).toHaveURL(new RegExp(`/sessions/${second}/team`));
  await page.goto(`/sessions/${second}`);
  await page.getByRole("link", { name: "Team report" }).click();
  await expect(page).toHaveURL(new RegExp(`/sessions/${second}/team`));
});
