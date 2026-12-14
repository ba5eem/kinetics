import { type Page } from "@playwright/test";
import { apiTarget, expect, test, token } from "./auth";
import { SYNTHETIC_DEMO_FIELD } from "@kinetics/field";
import { buildRoster, createSyntheticSession, credentialKey, joinSyntheticSession, runPhantomSquad } from "@kinetics/simulator";
import { TELEMETRY_SCHEMA_ID, type StoredSample, type TrajectoryResponse } from "@kinetics/telemetry";
import { API_PORT } from "../playwright.config";

const API = `http://127.0.0.1:${API_PORT}`;
const target = apiTarget(API);
const field = SYNTHETIC_DEMO_FIELD;
const headers = { get authorization() { return `Bearer ${token()}`; } }; // read when used, after setup
const noSleep = async () => {};

test("a coach starts a session in the web app, phantoms join it, and the coach ends it", async ({ page, request }) => {
  const name = `E2E practice from web ${Date.now()}`; // unique: the e2e database keeps earlier runs
  await page.goto("/");
  await page.getByLabel("Start a session").fill(name);
  await page.getByRole("button", { name: "Start session" }).click();
  await expect(page).toHaveURL(/\/sessions\/ses_[A-Za-z0-9_-]+$/);
  const sessionId = page.url().split("/").pop()!;
  await expect(page.getByRole("heading", { name })).toBeVisible();
  await expect(page.getByTestId("command-line").getByRole("textbox")).toHaveValue(`docker compose run --rm simulator --session ${sessionId}`);

  const roster = buildRoster(3, field, 5, "none");
  await joinSyntheticSession(target, { sessionId, hz: 5, roster });
  await runPhantomSquad({ target, sessionId, roster, field, hz: 5, count: 5 });
  await expect(page.getByTestId("athlete-dot")).toHaveCount(3);

  await page.getByRole("button", { name: "End session" }).click();
  await page.getByRole("button", { name: "Confirm end" }).click();
  await expect(page.getByTestId("socket-state")).toContainText("ended");
  await expect(page.getByTestId("session-clock")).toContainText("ENDED");
  await expect(page.getByRole("button", { name: "End session" })).toHaveCount(0);

  // The device's own credential is refused once the session has ended.
  const late = await request.post(`${API}/v1/telemetry`, {
    headers: { authorization: `Bearer ${target.deviceTokens?.get(credentialKey(sessionId, roster[0]!.deviceId))}` },
    data: { schema: TELEMETRY_SCHEMA_ID, sessionId, deviceId: roster[0]!.deviceId, samples: [{ seq: 99, t: new Date().toISOString(), synthetic: true }] },
  });
  expect(late.status()).toBe(409);

  await page.goto("/");
  const item = page.getByTestId("session-item").filter({ hasText: name });
  await expect(item).toContainText("Ended");
  await item.getByRole("link", { name: "Replay" }).click();
  await expect(page).toHaveURL(new RegExp(`/sessions/${sessionId}/replay`));
  await expect(page.getByTestId("replay-source")).toContainText("15 stored samples");
});

/** What replay must show at time t: the latest stored sample, and the latest one with a position. */
function expectedAt(samples: StoredSample[], tMs: number) {
  let sample: StoredSample | null = null;
  let fix: StoredSample | null = null;
  for (const s of samples) {
    if (Date.parse(s.t) > tMs) break;
    sample = s;
    if (s.x !== null) fix = s;
  }
  return { sample, fix };
}

async function expectPositionsMatch(page: Page, traj: TrajectoryResponse, startMs: number) {
  const pos = Number(await page.getByTestId("replay-clock").getAttribute("data-pos-ms"));
  for (const d of traj.devices) {
    const { sample, fix } = expectedAt(d.samples, startMs + pos);
    const dot = page.locator(`[data-testid="athlete-dot"][data-device="${d.deviceId}"]`);
    if (!fix) {
      await expect(dot).toHaveCount(0);
      continue;
    }
    // The replay carries positions rounded to 0.01 m (D-037).
    const r2 = (v: number) => (Math.round(v * 100) / 100).toFixed(2);
    await expect(dot).toHaveAttribute("data-x", r2(fix.x!));
    await expect(dot).toHaveAttribute("data-y", r2(fix.y!));
    await expect(dot).toHaveAttribute("data-fix-t", fix.t);
    const row = page.locator(`[data-testid="replay-row"][data-device="${d.deviceId}"]`);
    await expect(row.getByTestId("replay-seq")).toContainText(`#${sample!.seq} `);
  }
  return pos;
}

test("replay shows stored telemetry: scrub, refresh, play, pause and speed", async ({ page, request }) => {
  const roster = buildRoster(22, field, 2, "demo");
  const session = await createSyntheticSession(target, { field, hz: 2, name: "E2E replay", roster });
  // 20 s of telemetry per athlete, sent as fast as possible (device timestamps are still 0.5 s apart).
  await runPhantomSquad({ target, sessionId: session.id, roster, field, hz: 2, count: 40, sleep: noSleep });
  expect((await request.post(`${API}/v1/sessions/${session.id}/end`, { headers })).ok()).toBe(true);

  const traj = (await (await request.get(`${API}/v1/sessions/${session.id}/trajectory`)).json()) as TrajectoryResponse;
  const startMs = Math.min(...traj.devices.filter((d) => d.samples.length).map((d) => Date.parse(d.samples[0]!.t)));
  const consoleErrors: string[] = [];
  page.on("pageerror", (e) => consoleErrors.push(e.message));

  // Open at an explicit moment (as after a refresh or a shared link).
  await page.goto(`/sessions/${session.id}/replay?t=4.2&speed=1`);
  await expect(page.getByTestId("replay-clock")).toHaveAttribute("data-pos-ms", "4200");
  await expect(page.getByTestId("athlete-dot")).toHaveCount(22);
  await expectPositionsMatch(page, traj, startMs);

  // Scrub the timeline.
  await page.getByTestId("replay-slider").fill("12300");
  await expect(page.getByTestId("replay-clock")).toHaveAttribute("data-pos-ms", "12300");
  await expectPositionsMatch(page, traj, startMs);
  // #22 disconnected at 15 s: by 19 s its last position is a gap / no-data marker, never live.
  await page.getByTestId("replay-slider").fill("19400");
  await expect(page.locator('[data-testid="athlete-dot"][data-device="phantom-22"]')).not.toHaveAttribute("data-state", "live");
  await page.getByTestId("replay-slider").fill("12300");

  // Refresh keeps the position.
  await expect(page).toHaveURL(/t=12\.3/);
  await page.reload();
  await expect(page.getByTestId("replay-clock")).toHaveAttribute("data-pos-ms", "12300");
  await expectPositionsMatch(page, traj, startMs);

  // Play at 4×, then pause.
  await page.getByRole("button", { name: "4×" }).click();
  await expect(page.getByRole("button", { name: "4×" })).toHaveAttribute("aria-pressed", "true");
  await page.getByTestId("replay-slider").fill("0");
  await page.getByTestId("play-button").click();
  await page.waitForTimeout(1000);
  await page.getByTestId("play-button").click(); // pause
  const paused = Number(await page.getByTestId("replay-clock").getAttribute("data-pos-ms"));
  expect(paused).toBeGreaterThan(2500); // ≈ 4 s of recording in 1 s
  expect(paused).toBeLessThan(6500);
  await page.waitForTimeout(600);
  expect(Number(await page.getByTestId("replay-clock").getAttribute("data-pos-ms"))).toBe(paused);
  await expectPositionsMatch(page, traj, startMs);

  // Play to the end at 16×; playback stops there.
  await page.getByRole("button", { name: "16×" }).click();
  await page.getByTestId("play-button").click();
  await expect(page.getByTestId("play-button")).toHaveText("↺ Replay", { timeout: 5000 });
  await page.reload();
  await expect(page).toHaveURL(/speed=16/);
  await expect(page.getByRole("button", { name: "16×" })).toHaveAttribute("aria-pressed", "true");

  expect(consoleErrors).toEqual([]);
  await page.screenshot({ path: "test-results/p01-m03-replay.png", fullPage: true });
});

test("advanced replay: drills, marks, a time range, isolation, trails and synchronized charts (P06-M01)", async ({ page, request }) => {
  const roster = buildRoster(6, field, 5, "none");
  const session = await createSyntheticSession(target, { field, hz: 5, name: "E2E advanced replay", roster });
  const t0 = Date.now() - 60_000;
  // 40 s of telemetry at 5 Hz, device timestamps from t0.
  await runPhantomSquad({ target, sessionId: session.id, roster, field, hz: 5, count: 200, startMs: t0, sleep: noSleep });
  const iso = (s: number) => new Date(t0 + s * 1000).toISOString();
  const ev = (data: Record<string, unknown>) => request.post(`${API}/v1/sessions/${session.id}/events`, { headers, data });
  for (const e of [
    { kind: "drill_start", label: "Warm-up", t: iso(0) },
    { kind: "drill_end", label: "Warm-up", t: iso(12) },
    { kind: "drill_start", label: "Flying 20s", t: iso(20) },
    { kind: "drill_end", label: "Flying 20s", t: iso(32) },
    { kind: "mark", label: "Rep 2: good finish", deviceId: roster[1]!.deviceId, t: iso(25) },
  ]) expect((await ev(e)).ok()).toBe(true);
  expect((await request.post(`${API}/v1/sessions/${session.id}/end`, { headers })).ok()).toBe(true);
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));

  await page.goto(`/sessions/${session.id}/replay`);
  await expect(page.getByTestId("replay-view")).toBeVisible();
  await expect(page.getByTestId("athlete-dot")).toHaveCount(6);

  // Drill segmentation and event markers, on the strip and in the lists.
  await expect(page.getByTestId("strip-drill")).toHaveCount(2);
  await expect(page.getByTestId("strip-mark")).toHaveCount(1);
  await expect(page.getByTestId("segment-row")).toHaveCount(2);
  await expect(page.getByTestId("segment-row").nth(1)).toContainText("Flying 20s");
  await expect(page.getByTestId("segment-row").nth(1)).toContainText("0:20–0:32");
  await expect(page.getByTestId("mark-row")).toContainText("Rep 2: good finish");
  await expect(page.getByTestId("mark-row")).toContainText(`#${roster[1]!.marker}`);

  // Jump between events.
  await page.getByTestId("next-event").click();
  await expect(page.getByTestId("replay-clock")).toHaveAttribute("data-pos-ms", "12000");
  await page.getByTestId("next-event").click();
  await expect(page.getByTestId("replay-clock")).toHaveAttribute("data-pos-ms", "20000");
  await expect(page.getByTestId("moment-drill")).toContainText("Flying 20s");
  await page.getByTestId("mark-row").getByRole("button").click();
  await expect(page.getByTestId("replay-clock")).toHaveAttribute("data-pos-ms", "25000");
  await expect(page.getByTestId("moment-mark")).toContainText("Rep 2: good finish");

  // Select a drill as the range: playback stays inside it.
  await page.getByTestId("segment-row").nth(1).getByRole("button", { name: "Select drill" }).click();
  await expect(page.getByTestId("range-text")).toContainText("0:20–0:32");
  await expect(page.getByTestId("strip-range")).toBeVisible();
  await expect(page).toHaveURL(/from=20&to=32/);
  await expect(page.getByTestId("replay-clock")).toHaveAttribute("data-pos-ms", "20000");
  await page.getByRole("button", { name: "16×" }).click();
  await page.getByTestId("play-button").click();
  await expect(page.getByTestId("play-button")).toHaveText("↺ Replay", { timeout: 5000 });
  await expect(page.getByTestId("replay-clock")).toHaveAttribute("data-pos-ms", "32000");
  // A refresh keeps the range.
  await page.reload();
  await expect(page.getByTestId("range-text")).toContainText("0:20–0:32");

  // Set a range with the buttons; the slider keeps to it.
  await page.getByTestId("replay-slider").fill("24000");
  await page.getByTestId("range-start").click();
  await expect(page.getByTestId("range-text")).toContainText("0:24–0:32");
  await page.getByTestId("replay-slider").fill("28000");
  await page.getByTestId("range-end").click();
  await expect(page.getByTestId("range-text")).toContainText("0:24–0:28");
  await page.getByTestId("replay-slider").fill("1000");
  await expect(page.getByTestId("replay-clock")).toHaveAttribute("data-pos-ms", "24000");
  // Movement trail over the range.
  await page.getByRole("radio", { name: "Range", exact: true }).click();
  await expect(page.getByRole("radio", { name: "Range", exact: true })).toHaveAttribute("aria-checked", "true");

  // Select an athlete: their speed is charted with the playhead; compare a second.
  await expect(page.getByTestId("charts-empty")).toBeVisible();
  await page.locator(`[data-testid="tower-row"][data-device="${roster[1]!.deviceId}"]`).click();
  await expect(page.locator('[data-testid="sync-chart"][data-measure="mph"]')).toHaveCount(1);
  await expect(page.locator('[data-testid="sync-chart"][data-measure="mph"] [data-testid="chart-playhead"]')).toHaveCount(1);
  await page.getByTestId("athlete-detail").getByRole("button", { name: "Compare" }).click();
  await page.locator(`[data-testid="tower-row"][data-device="${roster[2]!.deviceId}"]`).click();
  await page.getByTestId("athlete-detail").getByRole("button", { name: "Compare" }).click();
  await expect(page.locator('[data-testid="sync-chart"][data-measure="mph"] [data-testid="chart-line"]')).toHaveCount(2);
  await expect(page.getByTestId("chart-legend")).toContainText(`#${roster[1]!.marker}`);
  await page.getByTestId("chart-table").locator("summary").click();
  await expect(page.getByTestId("chart-row")).toHaveCount(2);
  await expect(page.getByTestId("chart-row").first()).toContainText("mph");
  // A click on the chart moves the playhead (inside the range).
  const box = (await page.locator('[data-testid="sync-chart"][data-measure="mph"] svg').boundingBox())!;
  // Hovering shows the values of both athletes at that moment, on every panel.
  await page.mouse.move(box.x + box.width * 0.5, box.y + box.height / 2);
  await expect(page.getByTestId("chart-tip").first()).toContainText(`#${roster[1]!.marker}:`);
  await expect(page.getByTestId("chart-tip").first()).toContainText(`#${roster[2]!.marker}:`);
  await page.mouse.click(box.x + box.width * 0.75, box.y + box.height / 2);
  const pos = Number(await page.getByTestId("replay-clock").getAttribute("data-pos-ms"));
  expect(pos).toBeGreaterThan(25_000);
  expect(pos).toBeLessThanOrEqual(28_000);

  // Isolate the charted athletes.
  await page.getByTestId("isolate-charted").click();
  await expect(page.getByTestId("isolation-note")).toBeVisible();
  await expect(page.getByTestId("athlete-dot")).toHaveCount(2);

  // Whole recording again.
  await page.getByTestId("range-clear").click();
  await expect(page.getByTestId("range-text")).toContainText("whole recording");

  // A link from another view opens a drill with an athlete isolated and charted.
  const drill = (await (await request.get(`${API}/v1/sessions/${session.id}/events`)).json()).events.find((e: { label: string }) => e.label === "Flying 20s").id;
  await page.goto(`/sessions/${session.id}/replay?drill=${drill}&focus=${roster[3]!.deviceId}`);
  await expect(page.getByTestId("range-text")).toContainText("0:20–0:32");
  await expect(page.getByTestId("athlete-dot")).toHaveCount(1);
  await expect(page.locator('[data-testid="sync-chart"][data-measure="mph"] [data-testid="chart-line"]')).toHaveCount(1);

  expect(errors).toEqual([]);
  await page.screenshot({ path: "test-results/p06-m01-replay.png", fullPage: true });
});

test("each compared athlete keeps one line pattern on every chart, whichever lacks heart rate (#24)", async ({ page }) => {
  // The ideal phantom profile gives heart rate to every third device: roster[0] and roster[3], not roster[1].
  const roster = buildRoster(4, field, 5, "none");
  expect(roster.map((r) => r.capabilities.hr)).toEqual([true, false, false, true]);
  const session = await createSyntheticSession(target, { field, hz: 5, name: "E2E chart patterns", roster });
  await runPhantomSquad({ target, sessionId: session.id, roster, field, hz: 5, count: 60, startMs: Date.now() - 30_000, sleep: noSleep });
  await page.goto(`/sessions/${session.id}/replay`);
  await expect(page.getByTestId("athlete-dot")).toHaveCount(4);
  const toggle = async (i: number) => {
    await page.locator(`[data-testid="tower-row"][data-device="${roster[i]!.deviceId}"]`).click();
    await page.getByTestId("athlete-detail").getByRole("button", { name: /^(Compare|✓ Comparing)$/ }).click();
  };
  const patterns = async (sel: string) =>
    Object.fromEntries(await page.locator(sel).evaluateAll((els) => els.map((e) => [e.getAttribute("data-device"), e.getAttribute("data-pattern")])));
  const check = async (order: number[]) => {
    const want = Object.fromEntries(order.map((i, k) => [roster[i]!.deviceId, ["solid", "dashed", "dotted"][k]]));
    await expect(page.getByTestId("legend-item")).toHaveCount(order.length);
    expect(await patterns('[data-testid="legend-item"]')).toEqual(want);
    expect(await patterns('[data-testid="sync-chart"][data-measure="mph"] [data-testid="chart-line"]')).toEqual(want);
    // Heart rate: only athletes with a sensor get a trace, each in its legend pattern.
    const hrWant = Object.fromEntries(Object.entries(want).filter(([id]) => roster.find((r) => r.deviceId === id)!.capabilities.hr));
    expect(await patterns('[data-testid="sync-chart"][data-measure="bpm"] [data-testid="chart-line"]')).toEqual(hrWant);
  };
  // Missing sensor first: #2, #1, #4.
  for (const i of [1, 0, 3]) await toggle(i);
  await check([1, 0, 3]);
  // Reorder so the missing sensor is in the middle: #1, #2, #4.
  await toggle(1); // remove #2
  await toggle(3); // remove #4
  await toggle(1);
  await toggle(3);
  await check([0, 1, 3]);
});
