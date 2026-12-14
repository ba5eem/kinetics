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
  await expect(page.getByTestId("simulator-token-note")).toContainText("KINETICS_API_TOKEN"); // #103
  await expect(page.getByTestId("session-enroll-link")).toBeVisible(); // #168: an administrator is offered enrollment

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

/** A 40 s, six-athlete recording at 5 Hz (device times from t0) with the given events, ended. */
async function recording(request: import("@playwright/test").APIRequestContext, name: string, seconds: number, events: Record<string, unknown>[]) {
  const roster = buildRoster(6, field, 5, "none");
  const session = await createSyntheticSession(target, { field, hz: 5, name, roster });
  const t0 = Date.now() - (seconds + 20) * 1000;
  await runPhantomSquad({ target, sessionId: session.id, roster, field, hz: 5, count: seconds * 5, startMs: t0, sleep: noSleep });
  const iso = (s: number) => new Date(t0 + s * 1000).toISOString();
  for (const e of events) {
    const r = await request.post(`${API}/v1/sessions/${session.id}/events`, { headers, data: { ...e, t: iso(e.t as number) } });
    expect(r.ok()).toBe(true);
  }
  expect((await request.post(`${API}/v1/sessions/${session.id}/end`, { headers })).ok()).toBe(true);
  const ids = (await (await request.get(`${API}/v1/sessions/${session.id}/events`)).json()).events as { id: string; label: string | null }[];
  return { session, roster, idOf: (label: string) => ids.find((e) => e.label === label)!.id };
}

const posOf = async (page: Page) => Number(await page.getByTestId("replay-clock").getAttribute("data-pos-ms"));
const urlT = (page: Page) => Number(new URL(page.url()).searchParams.get("t"));

test("the URL follows uninterrupted playback, a reload resumes there, and nothing writes it after leaving (#5)", async ({ page, request }) => {
  const { session } = await recording(request, "E2E replay URL", 40, []);
  await page.goto(`/sessions/${session.id}/replay?t=0&speed=2`);
  await expect(page.getByTestId("athlete-dot")).toHaveCount(6);
  await page.getByTestId("play-button").click();
  // Several distinct, increasing positions in the URL while playback never pauses.
  const seen: number[] = [];
  for (let i = 0; i < 6; i++) {
    await page.waitForTimeout(400);
    seen.push(urlT(page));
  }
  await expect(page.getByTestId("play-button")).toHaveText("❚❚ Pause");
  expect(new Set(seen).size).toBeGreaterThanOrEqual(3);
  for (let i = 1; i < seen.length; i++) expect(seen[i]!).toBeGreaterThanOrEqual(seen[i - 1]!);
  expect(seen[seen.length - 1]!).toBeGreaterThan(2);
  // Reload while playing: the restored moment is within one update interval (500 ms real time × 2) of the clock.
  const before = await posOf(page);
  await page.reload();
  const restored = await posOf(page);
  expect(restored).toBeGreaterThanOrEqual(before - 1000 - 250);
  expect(restored).toBeLessThanOrEqual(before + 1500);
  // Play, then leave the replay: no timer survives to rewrite the URL of the next page.
  await page.getByTestId("play-button").click();
  await page.waitForTimeout(300);
  await page.getByRole("link", { name: "Session", exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`/sessions/${session.id}\\?theme=`));
  await page.waitForTimeout(1500);
  expect(new URL(page.url()).pathname).toBe(`/sessions/${session.id}`);
  expect(new URL(page.url()).searchParams.get("t")).toBeNull();
});

test("range coverage and trails keep to the selected window; clearing the range resolves the trail once (#25) and drills select safely (#26)", async ({ page, request }) => {
  // Athletes move from the start, so there is movement before the range. A drill spans the whole recording.
  const { session } = await recording(request, "E2E replay range window", 40, [
    { kind: "drill_start", label: "Whole session", t: -2 },
    { kind: "drill_end", label: "Whole session", t: 45 },
    { kind: "mark", label: "Early", t: 5 },
  ]);
  const summary = page.getByTestId("mode-summary");
  const trailRadio = (name: string) => page.getByRole("radiogroup", { name: "Movement trail" }).getByRole("radio", { name, exact: true });
  await page.goto(`/sessions/${session.id}/replay?from=20&to=30&t=20`);
  await expect(page.getByTestId("athlete-dot")).toHaveCount(6);
  await page.getByRole("radio", { name: "Coverage", exact: true }).click();
  await trailRadio("Range").click();
  // At the range start nothing has accumulated yet: no time from before the range.
  await expect(summary).toHaveAttribute("data-window-ms", "0");
  await expect(summary).toContainText("no positions on the playing surface in the selected range up to the playhead (0:00)");
  // Later, only the range start to the playhead.
  await page.getByTestId("replay-slider").fill("25000");
  await expect(summary).toHaveAttribute("data-window-ms", "5000");
  await expect(summary).toContainText("the selected range up to the playhead (0:05)");
  // Clearing the range: the control, the field window and the summary agree (10 s).
  await page.getByTestId("range-clear").click();
  await expect(trailRadio("10 s")).toHaveAttribute("aria-checked", "true");
  await expect(summary).toHaveAttribute("data-window-ms", "10000");
  await expect(summary).toContainText("last 10 s");
  // Reselecting a range keeps the chosen 10 s trail until Range is chosen again.
  await page.getByTestId("replay-slider").fill("22000");
  await page.getByTestId("range-start").click();
  await expect(page.getByTestId("range-text")).toContainText("0:22–0:39");
  await expect(trailRadio("10 s")).toHaveAttribute("aria-checked", "true");
  await expect(summary).toHaveAttribute("data-window-ms", "10000");
  await trailRadio("Range").click();
  await expect(summary).toHaveAttribute("data-window-ms", "0");
  // Jumping outside the range clears it; the trail falls back to the 10 s the control shows.
  await page.getByTestId("mark-row").getByRole("button").click();
  await expect(page.getByTestId("range-text")).toContainText("whole recording");
  await expect(trailRadio("10 s")).toHaveAttribute("aria-checked", "true");
  await expect(summary).toHaveAttribute("data-window-ms", "10000");

  // #26: a drill covering the whole recording clears a narrower range and moves everything to the start,
  // by pointer and by keyboard.
  for (const how of ["pointer", "keyboard"] as const) {
    await page.goto(`/sessions/${session.id}/replay?from=20&to=30&t=25`);
    await expect(page.getByTestId("range-text")).toContainText("0:20–0:30");
    const button = page.getByTestId("segment-row").filter({ hasText: "Whole session" }).getByRole("button");
    if (how === "pointer") await button.click();
    else {
      await button.focus();
      await page.keyboard.press("Enter");
    }
    await expect(page.getByTestId("range-text")).toContainText("whole recording");
    await expect(page.getByTestId("range-note")).toContainText("covers the whole recording");
    await expect(page.getByTestId("replay-clock")).toHaveAttribute("data-pos-ms", "0");
    await expect(page.getByTestId("moment-clock")).toHaveText("0:00");
    await expect(page.getByTestId("replay-slider")).toHaveValue("0");
    await expect(page).toHaveURL(/[?&]t=0&/);
    expect(new URL(page.url()).searchParams.get("from")).toBeNull();
  }
});

test("close events are each visited, a pre-recording mark is not the current moment, and a short drill cannot be selected (#27, #26)", async ({ page, request }) => {
  const { session, idOf } = await recording(request, "E2E replay events", 10, [
    { kind: "mark", label: "Before the recording", t: -1 },
    { kind: "mark", label: "A", t: 1 },
    { kind: "mark", label: "B", t: 1.2 },
    { kind: "mark", label: "C", t: 1.45 },
    { kind: "drill_start", label: "Short", t: 5 },
    { kind: "drill_end", label: "Short", t: 5.5 },
  ]);
  await page.goto(`/sessions/${session.id}/replay?t=0`);
  await expect(page.getByTestId("athlete-dot")).toHaveCount(6);
  // At zero, the mark from before the recording is listed as outside it, not shown as this moment.
  await expect(page.getByTestId("mark-row").filter({ hasText: "Before the recording" })).toContainText("outside the recorded data");
  await expect(page.getByTestId("moment-mark")).toHaveCount(0);
  await expect(page.getByTestId("prev-event")).toBeDisabled();
  // Next visits every distinct time, 200 and 250 ms apart, then the drill boundaries (pointer, then keyboard).
  const stops = ["1000", "1200", "1450", "5000", "5500"];
  for (const [i, ms] of stops.entries()) {
    if (i % 2 === 0) await page.getByTestId("next-event").click();
    else {
      await page.getByTestId("next-event").focus();
      await page.keyboard.press("Enter");
    }
    await expect(page.getByTestId("replay-clock")).toHaveAttribute("data-pos-ms", ms);
  }
  await expect(page.getByTestId("next-event")).toBeDisabled();
  for (const ms of [...stops].reverse().slice(1)) {
    await page.getByTestId("prev-event").click();
    await expect(page.getByTestId("replay-clock")).toHaveAttribute("data-pos-ms", ms);
  }
  await expect(page.getByTestId("moment-mark")).toContainText("A");
  await expect(page.getByTestId("prev-event")).toBeDisabled();

  // The sub-second drill cannot be selected; a link naming it keeps the linked range and moment.
  const short = page.getByTestId("segment-row").filter({ hasText: "Short" }).getByRole("button");
  await expect(short).toBeDisabled();
  await expect(short).toHaveAttribute("data-tip", /shorter than 1 second/);
  await page.goto(`/sessions/${session.id}/replay?drill=${idOf("Short")}&from=2&to=8&t=3`);
  await expect(page.getByTestId("range-text")).toContainText("0:02–0:08");
  await expect(page.getByTestId("replay-clock")).toHaveAttribute("data-pos-ms", "3000");
  // During playback the disabled drill changes nothing.
  await page.getByTestId("play-button").click();
  await expect(short).toBeDisabled();
  await expect(page.getByTestId("play-button")).toHaveText("❚❚ Pause");
  await expect(page.getByTestId("range-text")).toContainText("0:02–0:08");
});
