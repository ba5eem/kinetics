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
  // The form's rate stays 1 Hz unless chosen. At 1 Hz the finder misses about a third of the snaps
  // (docs/execution.md §6: it needs standing speeds through a full second before a start, #77), so a two-minute
  // run with a random seed can show only one; at 5 Hz (between the validated 2 and 10 Hz) 10× is still allowed.
  await page.getByLabel("Sampling rate", { exact: true }).selectOption("5");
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

  // Audit #72: a slow reply to a search never comes back after the window changed.
  const drillWindow = await page.locator('[data-testid="rep-window"]:visible').inputValue();
  const slow = /\/sessions\/[^/]+\/plays(\?.*)?$/;
  await page.route(slow, async (route) => {
    if (route.request().method() === "POST") await new Promise((r) => setTimeout(r, 900));
    await route.continue();
  });
  await page.locator('[data-testid="find-snaps"]:visible').click();
  await page.locator('[data-testid="rep-window"]:visible').selectOption("session");
  await page.waitForTimeout(1_800);
  await expect(page.locator('[data-testid="snap-candidate"]:visible')).toHaveCount(0);
  // An empty status paragraph has no height, so it is never ":visible": read it inside the visible finder.
  await expect(page.getByTestId("rep-finder").locator('[data-testid="rep-finder-status"]')).toBeEmpty();
  await page.unroute(slow);
  await page.locator('[data-testid="rep-window"]:visible').selectOption(drillWindow);
  await page.locator('[data-testid="find-snaps"]:visible').click();
  await expect(page.locator('[data-testid="snap-list"]:visible')).toHaveAttribute("data-play-version", "1", { timeout: 30_000 });

  // Audit #72: the play is edited after the suggestion: saving it is refused, nothing is stored, and a new search is offered.
  const edited = await request.put(`${API}/v1/playbook/plays/${play.id}`, { headers: auth, data: { document: play.document, version: 1 } });
  expect(edited.status()).toBe(200);
  await page.locator('[data-testid="compare-snap"]:visible').first().click();
  await expect(page.locator('[data-testid="rep-finder-status"]:visible')).toContainText("find snaps again");
  await expect(page.locator('[data-testid="snap-candidate"]:visible')).toHaveCount(0);
  const sid = page.url().split("/sessions/")[1]!.split("/")[0]!;
  expect((await (await request.get(`${API}/v1/sessions/${sid}/plays`)).json()).reps).toHaveLength(0);
  await page.locator('[data-testid="find-snaps"]:visible').click();
  await expect(page.locator('[data-testid="snap-list"]:visible')).toHaveAttribute("data-play-version", "2", { timeout: 30_000 });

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

  // Audit #73: an edit after the first press disarms Delete; so does Apply.
  const del = page.locator('[data-testid="rep-delete"]:visible');
  await del.click();
  await expect(del).toHaveText("Press again to delete");
  await page.locator('[data-testid="adj-snap-0.1"]:visible').click();
  await expect(del).toHaveText("Delete rep");
  await del.click();
  await expect(del).toHaveText("Press again to delete");
  await page.locator('[data-testid="rep-apply"]:visible').click();
  await expect(page.locator('[data-testid="rep-status"]:visible')).toContainText("Applied");
  await expect(del).toHaveText("Delete rep");
  // Audit #73: another editor saves a newer alignment between the two presses: it is kept.
  const v3 = await (await request.get(`${API}/v1/sessions/${sessionId}/plays/${repId}`)).json();
  expect(v3.rep.version).toBe(3);
  await del.click();
  const other = await request.put(`${API}/v1/sessions/${sessionId}/plays/${repId}`, {
    headers: auth,
    data: { label: "Other editor", snapAt: v3.rep.snapAt, spot: v3.rep.spot, dir: v3.rep.dir, assignments: v3.rep.assignments, version: 3 },
  });
  expect(other.status()).toBe(200);
  await del.click();
  await expect(page.locator('[data-testid="rep-status"]:visible')).toContainText("Not deleted");
  await expect(page.locator('[data-testid="rep-summary"]:visible')).toBeVisible();
  await expect(del).toHaveText("Delete rep");
  expect((await (await request.get(`${API}/v1/sessions/${sessionId}/plays/${repId}`)).json()).rep).toMatchObject({ version: 4, label: "Other editor" });

  // Delete asks first; the telemetry stays.
  await page.locator('[data-testid="rep-delete"]:visible').click();
  await expect(page.locator('[data-testid="rep-delete"]:visible')).toHaveText("Press again to delete");
  await page.locator('[data-testid="rep-delete"]:visible').click();
  await page.waitForURL(/\/plays(\?|$)/);
  expect((await request.get(`${API}/v1/sessions/${sessionId}/plays/${repId}`)).status()).toBe(404);
  const traj = await (await request.get(`${API}/v1/sessions/${sessionId}/trajectory`)).json();
  expect(traj.devices.length).toBe(22);
});
