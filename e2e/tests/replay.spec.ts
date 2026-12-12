import { expect, test, type Page } from "@playwright/test";
import { SYNTHETIC_DEMO_FIELD } from "@kinetics/field";
import { buildRoster, createSyntheticSession, joinSyntheticSession, runPhantomSquad } from "@kinetics/simulator";
import { TELEMETRY_SCHEMA_ID, type StoredSample, type TrajectoryResponse } from "@kinetics/telemetry";
import { API_PORT, TOKEN } from "../playwright.config";

const API = `http://127.0.0.1:${API_PORT}`;
const target = { baseUrl: API, token: TOKEN };
const field = SYNTHETIC_DEMO_FIELD;
const headers = { authorization: `Bearer ${TOKEN}` };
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

  const late = await request.post(`${API}/v1/telemetry`, {
    headers,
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
    await expect(dot).toHaveAttribute("data-x", fix.x!.toFixed(2));
    await expect(dot).toHaveAttribute("data-y", fix.y!.toFixed(2));
    await expect(dot).toHaveAttribute("data-seq", String(fix.seq));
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
