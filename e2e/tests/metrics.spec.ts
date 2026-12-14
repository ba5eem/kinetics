import { apiTarget, expect, test, token } from "./auth";
import { SYNTHETIC_DEMO_FIELD } from "@kinetics/field";
import type { MetricsResponse } from "@kinetics/metrics";
import { buildRoster, createSyntheticSession, runPhantomSquad } from "@kinetics/simulator";
import { API_PORT } from "../playwright.config";

/**
 * P05-M01: foundational metrics computed by the API from stored telemetry and shown per athlete,
 * for the whole session and for a drill, with thresholds, maximum heart rates and missing-value reasons.
 */
const API = `http://127.0.0.1:${API_PORT}`;
const target = apiTarget(API);
const headers = { get authorization() { return `Bearer ${token()}`; } }; // read when used, after setup

test("metrics: session and drill windows, thresholds, max HR, reasons for missing values", async ({ page, request }) => {
  test.setTimeout(120_000);
  const field = SYNTHETIC_DEMO_FIELD;
  // Watch-class devices: position, speed and simulated heart rate, 2 Hz, 30 s of data sent as it happens.
  const roster = buildRoster(4, field, 2, "none", { scenario: "conditioning", seed: 9, profile: "watch-gnss-hr" });
  const session = await createSyntheticSession(target, { field, hz: 2, name: `E2E metrics ${Date.now()}`, roster });
  const start = Date.now();
  await runPhantomSquad({ target, sessionId: session.id, roster, field, hz: 2, count: 60 });
  const drillStart = new Date(start + 5_000).toISOString();
  const drillEnd = new Date(start + 20_000).toISOString();
  expect((await request.post(`${API}/v1/sessions/${session.id}/events`, { headers, data: { kind: "drill_start", label: "Gassers", t: drillStart } })).ok()).toBe(true);
  expect((await request.post(`${API}/v1/sessions/${session.id}/events`, { headers, data: { kind: "drill_end", label: "Gassers", t: drillEnd } })).ok()).toBe(true);
  expect((await request.post(`${API}/v1/sessions/${session.id}/end`, { headers })).ok()).toBe(true);

  // The API's numbers, for comparison with what the page shows.
  const api = (await (await request.get(`${API}/v1/sessions/${session.id}/metrics`)).json()) as MetricsResponse;
  expect(api.athletes).toHaveLength(4);
  const first = api.athletes[0]!;
  const dist = first.metrics.find((m) => m.id === "distance")!;
  expect(dist.value).not.toBeNull();
  expect(dist.version).toBe("v0");

  await page.setViewportSize({ width: 1366, height: 768 });
  await page.goto(`/sessions/${session.id}/metrics`);
  const view = page.getByTestId("metrics-view");
  await expect(view.getByTestId("metrics-row")).toHaveCount(4);
  await expect(view.getByRole("heading", { level: 1 })).toContainText("E2E metrics");
  await expect(view.getByTestId("hr-disclaimer")).toContainText("SIMULATED HEART RATE");
  await expect(view.getByTestId("metrics-summary")).toContainText("Whole session");
  // Distance shown in yards, from the API value in metres.
  const row = view.locator(`[data-testid="metrics-row"][data-device="${first.deviceId}"]`);
  await expect(row.getByTestId("m-distance")).toHaveText(Math.round(dist.value! / 0.9144).toLocaleString("en-US"));
  await expect(row.getByTestId("m-hr.mean")).toContainText("SIM");
  // HR load needs a maximum heart rate: missing, with the reason in words.
  await expect(row.getByTestId("m-load.edwards")).toHaveText(/^—/);
  await view.getByText("How these are measured").click();
  await expect(view.getByTestId("metrics-notes")).toContainText("Set this athlete's maximum heart rate");
  // Recovery needs 60 s after the session: missing, with the reason.
  await expect(view.getByTestId("metrics-notes")).toContainText("HR recovery: Needs 60 s of data after the window ends.");

  // Enter a max HR: load appears, and the value is kept in this browser only.
  await row.getByTestId("hr-max-input").fill("205");
  await row.getByTestId("hr-max-input").press("Enter");
  await expect(row.getByTestId("m-load.edwards")).toHaveText(/^\d+/);
  expect(await page.evaluate((id) => localStorage.getItem(`kinetics.hrMax.${id}`), session.id)).toContain(`${first.deviceId}:205`);
  // A bad value is refused and marked.
  await row.getByTestId("hr-max-input").fill("400");
  await row.getByTestId("hr-max-input").press("Enter");
  await expect(row.getByTestId("hr-max-input")).toHaveAttribute("aria-invalid", "true");

  // The drill window: 15 s, so less distance than the whole session.
  await view.getByTestId("window-select").selectOption(api.windows.find((w) => w.kind === "drill")!.id);
  await expect(view.getByTestId("metrics-summary")).toContainText("Drill: Gassers");
  const drillDist = Number((await row.getByTestId("m-distance").getAttribute("data-value")) ?? "NaN");
  expect(drillDist).toBeLessThan(dist.value!);
  // Recovery after the drill: the athletes keep running, so it is not measured.
  await expect(row.getByTestId("m-hr.recovery")).toHaveText(/^—/);

  // Thresholds: a lower sprint speed cannot give fewer sprints.
  const before = Number((await row.getByTestId("m-sprint.count").getAttribute("data-value")) || "0");
  await view.getByLabel("High-speed from (mph)").fill("6");
  await view.getByLabel("Sprint from (mph)").fill("8");
  await view.getByRole("button", { name: "Apply thresholds" }).click();
  await expect(view.getByTestId("metrics-summary")).toContainText("sprint from 8.0 mph");
  const after = Number((await row.getByTestId("m-sprint.count").getAttribute("data-value")) || "0");
  expect(after).toBeGreaterThanOrEqual(before);

  // Data quality is shown beside the metrics.
  await expect(view.getByTestId("quality-row")).toHaveCount(4);
  await expect(view.getByTestId("quality-row").first()).toContainText(/device|positions|both/);

  // Reached from the live view.
  await page.goto(`/sessions/${session.id}`);
  await page.getByRole("link", { name: "Metrics" }).click();
  await expect(page).toHaveURL(new RegExp(`/sessions/${session.id}/metrics`));
});
