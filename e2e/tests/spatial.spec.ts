import { apiTarget, expect, test, token } from "./auth";
import { SYNTHETIC_DEMO_FIELD } from "@kinetics/field";
import { gridLimit, groupGrid, groupRegions, groupSpacing, type SpatialResponse } from "@kinetics/metrics";
import { buildRoster, createSyntheticSession, runPhantomSquad } from "@kinetics/simulator";
import { API_PORT } from "../playwright.config";

const API = `http://127.0.0.1:${API_PORT}`;
const target = apiTarget(API);
const field = SYNTHETIC_DEMO_FIELD;
const headers = { get authorization() { return `Bearer ${token()}`; } }; // read when used, after setup
const noSleep = async () => {};

test("spatial analytics: heatmap, regions, spacing, routes and links with the replay (P06-M02)", async ({ page, request }) => {
  const roster = buildRoster(6, field, 5, "none");
  const session = await createSyntheticSession(target, { field, hz: 5, name: "E2E spatial", roster });
  const t0 = Date.now() - 60_000;
  // 40 s of telemetry at 5 Hz from t0; a drill from 5 s to 35 s.
  await runPhantomSquad({ target, sessionId: session.id, roster, field, hz: 5, count: 200, startMs: t0, sleep: noSleep });
  const iso = (s: number) => new Date(t0 + s * 1000).toISOString();
  const ev = (data: Record<string, unknown>) => request.post(`${API}/v1/sessions/${session.id}/events`, { headers, data });
  const drill = await (await ev({ kind: "drill_start", label: "Spatial drill", t: iso(5) })).json();
  expect((await ev({ kind: "drill_end", label: "Spatial drill", t: iso(35) })).ok()).toBe(true);
  expect((await request.post(`${API}/v1/sessions/${session.id}/end`, { headers })).ok()).toBe(true);
  const api = (await (await request.get(`${API}/v1/sessions/${session.id}/spatial?window=${drill.id}`)).json()) as SpatialResponse;
  expect(api.athletes).toHaveLength(6);
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));

  // Heatmap: the finest grid the accuracy allows, one shaded square per square with time in it.
  await page.goto(`/sessions/${session.id}/spatial?window=${drill.id}`);
  await expect(page.getByTestId("spatial-view")).toBeVisible();
  const finest = gridLimit(api.athletes).finest;
  await expect(page.getByTestId("spatial-field")).toHaveAttribute("data-grid", String(finest));
  const g = groupGrid(api.athletes, finest, "time");
  await expect(page.getByTestId("heat-cell")).toHaveCount(g.values.filter((v) => v > 0).length);
  await expect(page.getByTestId("field-note")).toContainText(`Time of the 6 athletes who were on the field`);
  await expect(page.getByTestId("grid-note")).toContainText(`Finest grid allowed: ${finest} yd`);
  await expect(page.getByTestId("spatial-summary")).toContainText("Drill: Spatial drill");
  // A coarser grid: fewer squares.
  await page.getByRole("radio", { name: "20 yd" }).click();
  await expect(page.getByTestId("spatial-field")).toHaveAttribute("data-grid", "20");
  await expect(page.getByTestId("heat-cell")).toHaveCount(groupGrid(api.athletes, 20, "time").values.filter((v) => v > 0).length);

  // Regions: the table lists every region used, with its share of the chosen measure.
  await page.getByRole("radio", { name: "Regions" }).click();
  await page.getByRole("radio", { name: "Distance", exact: true }).click();
  const r = groupRegions(api.athletes, "time");
  await expect(page.getByTestId("region-row")).toHaveCount(r.values.filter((v) => v > 0).length);
  await expect(page.getByTestId("region")).toHaveCount(21);
  await expect(page).toHaveURL(/mode=regions/);
  await expect(page).toHaveURL(/measure=distance/);

  // Spacing over time, with the same numbers the API's snapshots give.
  const sp = groupSpacing(api.athletes, api.params);
  expect(sp.withheld).toBeNull();
  await expect(page.getByTestId("spacing-chart")).toHaveCount(4);
  await expect(page.getByTestId("spacing-row")).toHaveCount(6);
  const yd = (m: number) => `${(m / 0.9144).toFixed(0)} yd`;
  await expect(page.locator('[data-testid="spacing-row"][data-key="widthM"]')).toContainText(yd(sp.summary!.widthM.median));
  // "Nearest" names the same population in the summary, the chart and the athletes table (#40):
  // teammates only for one known team, athletes when teams are mixed or unknown.
  const nearest = sp.nearestOf === "teammate" ? "Nearest teammate" : "Nearest athlete";
  expect(sp.nearestOf).toBe(new Set(api.athletes.map((a) => a.team)).size === 1 && api.athletes[0]!.team !== null ? "teammate" : "athlete");
  await expect(page.locator('[data-testid="spacing-row"][data-key="nearestM"]')).toContainText(nearest);
  await expect(page.getByTestId("athlete-nearest-head")).toHaveText(nearest);
  await expect(page.getByTestId("spacing-charts")).toContainText(nearest);
  const chart = page.getByTestId("spacing-chart").first().locator("svg");
  await chart.hover();
  await expect(page.getByTestId("spacing-hover")).toContainText("athletes on the field");

  // Routes: chosen in the athletes table, kept in the URL, at most four.
  await expect(page.getByTestId("spatial-athlete")).toHaveCount(6);
  const toggles = page.getByTestId("route-toggle");
  for (let i = 0; i < 4; i++) await toggles.nth(i).click();
  await expect(page.getByTestId("spatial-field")).toHaveAttribute("data-mode", "routes");
  await expect(page.getByTestId("route")).toHaveCount(4);
  await expect(toggles.nth(4)).toBeDisabled();
  await expect(page.getByTestId("route-band").first()).toBeAttached();
  await expect(page.getByTestId("route-legend")).toContainText("dash-dot");
  await page.reload();
  await expect(page.getByTestId("route")).toHaveCount(4);
  await toggles.nth(0).click();
  await expect(page.getByTestId("route")).toHaveCount(3);

  // To the replay: the same drill, the routes' athletes isolated and charted (at most three).
  const ids = roster.map((d) => d.deviceId);
  const href = await page.getByTestId("spatial-replay-link").getAttribute("href");
  expect(href).toContain(`drill=${drill.id}`);
  expect(href).toContain(`focus=${encodeURIComponent(ids.slice(1, 4).join(","))}`);
  await page.getByTestId("spatial-replay-link").click();
  await expect(page.getByTestId("replay-view")).toBeVisible();
  await expect(page.getByTestId("sync-chart").first()).toBeVisible();

  // And back: the replay's range opens here as a time range, with its charted athletes' routes.
  await page.getByTestId("replay-spatial-link").click();
  await expect(page.getByTestId("spatial-view")).toBeVisible();
  await expect(page).toHaveURL(/start=\d+&end=\d+/);
  await expect(page.getByTestId("spatial-window")).toHaveValue("range");
  await expect(page.getByTestId("spatial-summary")).toContainText("Time range from the replay");
  await expect(page.getByTestId("route")).toHaveCount(3);

  expect(errors).toEqual([]);
});

test("route choices without positions in a new drill are released, so the drill's own athletes can be chosen (#38)", async ({ page, request }) => {
  const roster = buildRoster(8, field, 5, "none");
  const session = await createSyntheticSession(target, { field, hz: 5, name: "E2E disjoint drills", roster });
  const t0 = Date.now() - 90_000;
  // Athletes 1–4 send 0–20 s, athletes 5–8 send 30–50 s. Drill A: 0–20 s, drill B: 30–50 s.
  await runPhantomSquad({ target, sessionId: session.id, roster: roster.slice(0, 4), field, hz: 5, count: 100, startMs: t0, sleep: noSleep });
  await runPhantomSquad({ target, sessionId: session.id, roster: roster.slice(4), field, hz: 5, count: 100, startMs: t0 + 30_000, sleep: noSleep });
  const iso = (s: number) => new Date(t0 + s * 1000).toISOString();
  const ev = (data: Record<string, unknown>) => request.post(`${API}/v1/sessions/${session.id}/events`, { headers, data });
  const a = await (await ev({ kind: "drill_start", label: "Drill A", t: iso(0) })).json();
  expect((await ev({ kind: "drill_end", label: "Drill A", t: iso(20) })).ok()).toBe(true);
  const b = await (await ev({ kind: "drill_start", label: "Drill B", t: iso(30) })).json();
  expect((await ev({ kind: "drill_end", label: "Drill B", t: iso(50) })).ok()).toBe(true);
  expect((await request.post(`${API}/v1/sessions/${session.id}/end`, { headers })).ok()).toBe(true);

  const toggle = (i: number) => page.locator(`[data-testid="route-toggle"]`).nth(i);
  await page.goto(`/sessions/${session.id}/spatial?window=${a.id}`);
  await expect(page.getByTestId("spatial-athlete")).toHaveCount(8);
  for (let i = 0; i < 4; i++) await toggle(i).click();
  await expect(page.getByTestId("route")).toHaveCount(4);
  await expect(page).toHaveURL(new RegExp(`routes=${roster.slice(0, 4).map((r) => r.deviceId).join("%2C")}`));

  // Drill B: athletes 1–4 have no positions there. Their choices are released; 5–8 can be chosen.
  await page.getByTestId("spatial-window").selectOption(b.id);
  await expect(page.getByTestId("spatial-summary")).toContainText("Drill: Drill B");
  await expect(page.getByTestId("route")).toHaveCount(0);
  await expect(page.getByTestId("route-legend")).toHaveCount(0);
  for (let i = 0; i < 4; i++) {
    await expect(toggle(i)).toHaveAttribute("aria-pressed", "false");
    await expect(toggle(i)).toBeDisabled(); // no positions in this drill
  }
  await expect(page).not.toHaveURL(/routes=/);
  for (let i = 4; i < 8; i++) await toggle(i).click();
  await expect(page.getByTestId("route")).toHaveCount(4);
  await expect(page.getByTestId("route-legend").locator("li")).toHaveCount(4);
  await expect(page).toHaveURL(new RegExp(`window=${b.id}`));
  await expect(page).toHaveURL(new RegExp(`routes=${roster.slice(4).map((r) => r.deviceId).join("%2C")}`));

  // A refresh of drill B: legend, controls and drawn paths agree.
  await page.reload();
  await expect(page.getByTestId("route")).toHaveCount(4);
  await expect(page.getByTestId("route-legend").locator("li")).toHaveCount(4);
  for (let i = 4; i < 8; i++) await expect(toggle(i)).toHaveAttribute("aria-pressed", "true");
  for (let i = 0; i < 4; i++) await expect(toggle(i)).toBeDisabled();
  // Every drawn route can be removed.
  await toggle(7).click();
  await expect(page.getByTestId("route")).toHaveCount(3);

  // A link that names athletes without positions in the window draws nothing for them and frees the limit.
  await page.goto(`/sessions/${session.id}/spatial?window=${b.id}&mode=routes&routes=${roster.slice(0, 4).map((r) => r.deviceId).join(",")}`);
  await expect(page.getByTestId("spatial-athlete")).toHaveCount(8);
  await expect(page).not.toHaveURL(/routes=/);
  await toggle(4).click();
  await expect(page.getByTestId("route")).toHaveCount(1);
});
