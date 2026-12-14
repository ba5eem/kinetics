import { expect, test, token } from "./auth";
import type { StoredPlay } from "@kinetics/playbook";
import { testPlay } from "../../packages/simulator/src/football/test-play";
import { API_PORT } from "../playwright.config";

/**
 * P06-M04 planned versus executed plays: a drawn play is run by synthetic athletes in the
 * Simulation Lab (production ingestion), then the coach finds the snaps, compares a rep with
 * the drawing, changes the alignment and deletes the rep.
 */
const API = `http://127.0.0.1:${API_PORT}`;
const auth = { get authorization() { return `Bearer ${token()}`; } }; // read when used, after setup

test.setTimeout(180_000);

test("a lab run of a drawn play: find snaps, compare, adjust, delete", async ({ page, request }) => {
  const stamp = Date.now();
  const c = await (await request.post(`${API}/v1/playbook/collections`, { headers: auth, data: { name: `E2E plays ${stamp}` } })).json();
  const doc = { ...testPlay(), name: `E2E doubles ${stamp}` };
  const play: StoredPlay = await (await request.post(`${API}/v1/playbook/collections/${c.id}/plays`, { headers: auth, data: { document: doc } })).json();

  // The lab runs the play: every drawn player is a synthetic athlete.
  await page.goto("/lab");
  await page.getByLabel("Simulation name", { exact: true }).fill(`E2E play run ${stamp}`);
  await page.getByLabel("Scenario", { exact: true }).selectOption("play");
  await page.getByLabel("Play", { exact: true }).selectOption(play.id);
  await page.getByLabel("Length (minutes)", { exact: true }).fill("2");
  await page.getByLabel("Device profile", { exact: true }).selectOption("vest-gnss-10hz");
  await expect(page.getByTestId("lab-preview")).toContainText("22 synthetic athletes");
  await page.getByLabel("Simulation speed", { exact: true }).selectOption("10");
  await page.getByRole("button", { name: "Start simulation" }).click();
  await page.waitForURL(/\/lab\/runs\/run_/);
  await expect(page.getByTestId("run-status").locator("visible=true")).toHaveText(/Completed/, { timeout: 90_000 });

  // Plays run: the play comes from the run; the window defaults to the run's drill.
  await page.getByTestId("run-plays").click();
  await page.waitForURL(/\/plays\?play=/);
  await expect(page.locator('[data-testid="rep-play"]:visible')).toHaveValue(play.id);
  await expect(page.locator('[data-testid="rep-window"]:visible')).toContainText("Drill: Play:");
  await page.locator('[data-testid="find-snaps"]:visible').click();
  await expect(page.locator('[data-testid="rep-finder-status"]:visible')).toContainText(/snaps? suggested/, { timeout: 30_000 });
  const snaps = await page.locator('[data-testid="snap-candidate"]:visible').count();
  expect(snaps).toBeGreaterThanOrEqual(2);
  // P08-R01 (#69, #70): a shown distance carries its possible error; the device mapping is shown; the lab
  // registers its athletes to Offense and Defense, so no side needs confirming.
  const first = page.locator('[data-testid="snap-candidate"]:visible').first();
  await expect(first).toContainText(/on average [\d.]+ yd ± [\d.]+ yd from the drawing/);
  await expect(first.getByTestId("snap-mapping")).toBeAttached();
  await expect(first.getByTestId("confirm-defenders")).toHaveCount(0);

  // Compare the first snap: every drawn player lined up; the movers' routes are compared.
  await page.locator('[data-testid="compare-snap"]:visible').first().click();
  await page.waitForURL(/\/plays\/rep_/);
  const rows = page.locator('[data-testid="rep-row"]:visible');
  await expect(rows).toHaveCount(22);
  // The suggestion may leave a player without a device (the coach can assign it); the rest are compared.
  const compared = await page.locator('[data-testid="rep-row"][data-status="compared"]:visible').count();
  const untracked = await page.locator('[data-testid="rep-row"][data-status="untracked"]:visible').count();
  expect(compared).toBeGreaterThanOrEqual(20);
  expect(compared + untracked).toBe(22);
  expect(await page.locator('[data-testid="rep-action"]:visible').count()).toBeGreaterThanOrEqual(5);
  const reached = await page.locator('[data-testid="rep-point"][data-reached="yes"]:visible').count();
  const points = await page.locator('[data-testid="rep-point"]:visible').count();
  expect(points).toBeGreaterThan(0);
  expect(reached).toBeGreaterThanOrEqual(points - 1);
  await expect(page.locator('[data-testid="rep-view"]:visible')).toContainText("SYNTHETIC DATA");
  await expect(page.locator('[data-testid="rep-no-starts"]:visible')).toHaveCount(0);
  await expect(rows.first()).toContainText("Synthetic");

  // The field: drawn and recorded paths; the time controls move the playhead.
  await expect(page.locator('[data-testid="rep-drawn"]:visible')).toBeVisible();
  await page.locator('[data-testid="rep-go-+2 s"]:visible').click();
  await expect(page.locator('[data-testid="rep-t"]:visible')).toContainText("2.0");
  // Trails of the players who move (from just before their movement to the time shown).
  expect(await page.locator('[data-testid="rep-recorded"]:visible').count()).toBeGreaterThanOrEqual(4);

  // Adjust: move the snap, flip the direction, apply; the stored rep follows.
  const snapBefore = await page.locator('[data-testid="adj-snap"]:visible').textContent();
  await page.locator('[data-testid="adj-snap-0.1"]:visible').click();
  await expect(page.locator('[data-testid="adj-snap"]:visible')).not.toHaveText(snapBefore!);
  await page.locator('[data-testid="rep-adjust"]:visible').getByRole("radio", { name: "By hand" }).click();
  await page.locator('[data-testid="adj-flip"]:visible').click();
  await expect(page.locator('[data-testid="adj-ball"]:visible')).toContainText("←");
  await page.locator('[data-testid="rep-apply"]:visible').click();
  await expect(page.locator('[data-testid="rep-status"]:visible')).toContainText("Applied");
  const repId = page.url().split("/").pop()!.split("?")[0]!;
  const sessionId = page.url().split("/sessions/")[1]!.split("/")[0]!;
  const stored = await (await request.get(`${API}/v1/sessions/${sessionId}/plays/${repId}`)).json();
  expect(stored.rep.dir).toBe(-1);
  expect(stored.rep.spotSource).toBe("coach");
  expect(stored.rep.version).toBe(2);

  // Delete asks first; the telemetry stays.
  await page.locator('[data-testid="rep-delete"]:visible').click();
  await expect(page.locator('[data-testid="rep-delete"]:visible')).toHaveText("Press again to delete");
  await page.locator('[data-testid="rep-delete"]:visible').click();
  await page.waitForURL(/\/plays(\?|$)/);
  expect((await request.get(`${API}/v1/sessions/${sessionId}/plays/${repId}`)).status()).toBe(404);
  const traj = await (await request.get(`${API}/v1/sessions/${sessionId}/trajectory`)).json();
  expect(traj.devices.length).toBe(22);
});
