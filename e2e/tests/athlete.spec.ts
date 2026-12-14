import { apiTarget, expect, test, token } from "./auth";
import { SYNTHETIC_DEMO_FIELD } from "@kinetics/field";
import type { AthleteHistoryResponse, HistoryEntry } from "@kinetics/metrics";
import { buildRoster, createSyntheticSession, runPhantomSquad, type PhantomSpec } from "@kinetics/simulator";
import { API_PORT } from "../playwright.config";

/**
 * P05-M02: one athlete's history across sessions, compared only with their own earlier values and only
 * like with like: the same kind of sensor, the same kind of data and the same activity.
 */
const API = `http://127.0.0.1:${API_PORT}`;
const target = apiTarget(API);
const headers = { get authorization() { return `Bearer ${token()}`; } }; // read when used, after setup
const field = SYNTHETIC_DEMO_FIELD;

test("athlete analysis: history, own-median cards, like-for-like comparison, records, timeline", async ({ page, request }) => {
  test.setTimeout(150_000);
  const stamp = Date.now();
  // Stable athlete ids for this run, so the history holds only these sessions.
  const ids = (roster: PhantomSpec[]) => roster.map((s, i) => ({ ...s, athleteId: `e2e-ath-${stamp}-${i + 1}` }));
  const watch = (seed: number) => ids(buildRoster(2, field, 2, "none", { scenario: "conditioning", seed, profile: "watch-gnss-hr" }));
  const phone = ids(buildRoster(2, field, 5, "none", { scenario: "conditioning", seed: 3, profile: "phone-gnss" }));

  // Two sessions with watch-class devices (2 Hz, simulated HR), then one with a phone-class device at 5 Hz.
  const runs = [
    { name: `E2E athlete A ${stamp}`, roster: watch(1), hz: 2 },
    { name: `E2E athlete B ${stamp}`, roster: watch(2), hz: 2 },
    { name: `E2E athlete C ${stamp}`, roster: phone, hz: 5 },
  ];
  const sessions: string[] = [];
  for (const r of runs) {
    const s = await createSyntheticSession(target, { field, hz: r.hz, name: r.name, roster: r.roster });
    await runPhantomSquad({ target, sessionId: s.id, roster: r.roster, field, hz: r.hz, count: r.hz * 12 });
    expect((await request.post(`${API}/v1/sessions/${s.id}/end`, { headers })).ok()).toBe(true);
    sessions.push(s.id);
  }
  const athleteId = `e2e-ath-${stamp}-1`;

  // The API: every value comes from a stored session, newest first.
  const list = (await (await request.get(`${API}/v1/athletes`)).json()) as { athletes: { athleteId: string; sessions: number }[] };
  expect(list.athletes.find((a) => a.athleteId === athleteId)?.sessions).toBe(3);
  const hist = (await (await request.get(`${API}/v1/athletes/${athleteId}/history`)).json()) as AthleteHistoryResponse;
  expect(new Set(hist.entries.map((e) => e.sessionId))).toEqual(new Set(sessions));
  const whole = (sid: string) => hist.entries.find((e) => e.sessionId === sid && e.window.kind === "session")!;
  const [a, b, c] = sessions.map(whole) as [HistoryEntry, HistoryEntry, HistoryEntry];
  expect(a.sensor.key).toBe(b.sensor.key);
  expect(c.sensor.key).not.toBe(a.sensor.key);
  expect((await request.get(`${API}/v1/athletes/${athleteId}/history?hrMax=500`)).status()).toBe(400);
  expect((await request.get(`${API}/v1/athletes/e2e-nobody-${stamp}/history`)).status()).toBe(404);

  // The list of athletes links to the history.
  await page.setViewportSize({ width: 1366, height: 900 });
  await page.goto("/athletes");
  const item = page.getByTestId("athlete-item").filter({ hasText: a.athleteLabel ?? athleteId }).first();
  await expect(item).toBeVisible();
  await page.goto(`/athletes/${athleteId}`);
  const view = page.getByTestId("athlete-view");
  await expect(view.getByText("SYNTHETIC DATA").first()).toBeVisible();
  await expect(view.getByTestId("history-row")).toHaveCount(hist.entries.length);

  // Watch-class devices: the latest session against the one before it (own median of 1 earlier value).
  await view.getByTestId("group-select").selectOption(a.sensor.key);
  const dist = (e: HistoryEntry) => e.metrics.find((m) => m.id === "distance")!.value!;
  await expect(view.getByTestId("card-distance").getByTestId("card-value")).toHaveText(new RegExp(`^${Math.round(dist(b) / 0.9144).toLocaleString("en-US")}\\s*yd$`));
  await expect(view.getByTestId("card-distance").getByTestId("card-change")).toContainText("vs own median (1 earlier)");
  await expect(view.getByTestId("trend-chart")).toBeVisible();
  await expect(view.getByTestId("record-row").first()).toBeVisible();

  // Like for like: two watch sessions can be compared (with care: whole sessions); a phone session cannot.
  await view.getByTestId("compare-a").selectOption(a.key);
  await view.getByTestId("compare-b").selectOption(b.key);
  const row = (id: string) => view.getByTestId("compare-table").locator(`[data-testid="compare-row"][data-metric="${id}"]`);
  await expect(row("distance")).not.toHaveAttribute("data-verdict", "not_comparable");
  await expect(row("hr.mean")).not.toHaveAttribute("data-verdict", "not_comparable");
  await view.getByTestId("compare-b").selectOption(c.key);
  await expect(row("distance")).toHaveAttribute("data-verdict", "not_comparable");
  await expect(row("distance")).toContainText("different kinds of device");
  await expect(row("hr.mean")).toHaveAttribute("data-verdict", "not_comparable");

  // The timeline of a session, opened from the table of every session.
  await view.getByTestId("history-row").filter({ hasText: runs[0]!.name }).first().getByRole("button", { name: "Show" }).click();
  await expect(view.getByTestId("timeline-section")).toContainText(runs[0]!.name);
  const tl = await request.get(`${API}/v1/athletes/${athleteId}/sessions/${sessions[0]}/timeline`);
  expect(tl.ok()).toBe(true);
  expect(((await tl.json()) as { timeline: { speed: unknown[] } }).timeline.speed.length).toBeGreaterThan(5);
  expect((await request.get(`${API}/v1/athletes/e2e-nobody-${stamp}/sessions/${sessions[0]}/timeline`)).status()).toBe(404);

  // From a session's metrics page to the athlete's history.
  await page.goto(`/sessions/${sessions[2]}/metrics`);
  await page.locator(`[data-testid="athlete-link"][href="/athletes/${athleteId}"]`).click();
  await expect(page).toHaveURL(new RegExp(`/athletes/${athleteId}$`));
  await expect(page.getByTestId("history-row")).toHaveCount(hist.entries.length);
});
