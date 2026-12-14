import type { Route } from "@playwright/test";
import { expect, test, token } from "./auth";
import type { PlayRepResponse } from "@kinetics/metrics";
import type { StoredPlay } from "@kinetics/playbook";
import { testPlay } from "../../packages/simulator/src/football/test-play";
import { SYNTHETIC_DEMO_FIELD } from "@kinetics/field";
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

  // Audit #80: edits made while Apply is in flight stay pending; a later Apply saves them. The save (a
  // server action POST to this page) and the reload after it are each held 900 ms.
  const repPath = new URL(page.url()).pathname;
  const repApi = new RegExp(`/v1/sessions/${sessionId}/plays/${repId}$`);
  const hold = async (route: Route) => {
    await new Promise((r) => setTimeout(r, 900));
    await route.fallback();
  };
  await page.route((u) => u.pathname === repPath, (route) => (route.request().method() === "POST" && route.request().headers()["next-action"] ? hold(route) : route.fallback()));
  await page.route(repApi, (route) => (route.request().method() === "GET" ? hold(route) : route.fallback()));
  const snapText = page.locator('[data-testid="adj-snap"]:visible');
  const applyBtn = page.locator('[data-testid="rep-apply"]:visible');
  const status = page.locator('[data-testid="rep-status"]:visible');
  await page.locator('[data-testid="adj-snap-0.1"]:visible').click();
  const sent = await snapText.textContent();
  await applyBtn.click();
  await expect(status).toHaveText("Comparing…");
  await page.locator('[data-testid="adj-snap-0.1"]:visible').click();
  const later = await snapText.textContent();
  expect(later).not.toBe(sent);
  await expect(status).toContainText("not applied yet", { timeout: 10_000 });
  await expect(snapText).toHaveText(later!);
  await expect(applyBtn).toBeEnabled();
  const v5 = (await (await request.get(`${API}/v1/sessions/${sessionId}/plays/${repId}`)).json()).rep;
  expect(v5.version).toBe(5);
  await applyBtn.click();
  await expect(status).toHaveText("Applied. The comparison below uses the new alignment.", { timeout: 10_000 });
  await expect(snapText).toHaveText(later!);
  await expect(applyBtn).toBeDisabled();
  const v6 = (await (await request.get(`${API}/v1/sessions/${sessionId}/plays/${repId}`)).json()).rep;
  expect(v6.version).toBe(6);
  expect(Date.parse(v6.snapAt) - Date.parse(v5.snapAt)).toBe(100);
  await page.unrouteAll({ behavior: "wait" });
  // A failed save keeps the draft as it is.
  await page.route((u) => u.pathname === repPath, (route) => (route.request().method() === "POST" && route.request().headers()["next-action"] ? route.abort() : route.fallback()));
  await page.locator('[data-testid="adj-snap--0.1"]:visible').click();
  const failed = await snapText.textContent();
  await applyBtn.click();
  await expect(status).not.toHaveText("Comparing…");
  await expect(snapText).toHaveText(failed!);
  await expect(applyBtn).toBeEnabled();
  await page.unrouteAll({ behavior: "wait" });
  // A conflict: another editor saved meanwhile. The coach's snap stays pending on the newer version.
  const theirs = await request.put(`${API}/v1/sessions/${sessionId}/plays/${repId}`, {
    headers: auth,
    data: { label: "Third editor", snapAt: v6.snapAt, spot: v6.spot, dir: v6.dir, assignments: v6.assignments, version: 6 },
  });
  expect(theirs.status()).toBe(200);
  await applyBtn.click();
  await expect(page.locator('[data-testid="rep-view"]:visible')).toContainText("Third editor");
  await expect(snapText).toHaveText(failed!);
  await expect(applyBtn).toBeEnabled();
  await applyBtn.click();
  await expect(status).toContainText("Applied");
  const v8 = (await (await request.get(`${API}/v1/sessions/${sessionId}/plays/${repId}`)).json()).rep;
  expect(v8.version).toBe(8);
  expect(Date.parse(v8.snapAt) - Date.parse(v6.snapAt)).toBe(-100);

  // Audits #74, #75: recorded trails break across silences and withheld players still show their path. The
  // stored comparison is altered in the browser: one route runner's device is silent from 0.1 s to 4.9 s; two
  // are withheld for accuracy (7 m, and not reported); a defender with nothing drawn is withheld too.
  const ids: Record<string, string> = {};
  await page.route(repApi, async (route) => {
    if (route.request().method() !== "GET") return route.fallback();
    const res = await route.fetch();
    const j = (await res.json()) as PlayRepResponse;
    const byLabel = (l: string) => j.comparison.players.find((p) => p.label === l)!;
    const gap = byLabel("X");
    const poor = byLabel("Z");
    const unknown = byLabel("Y");
    const still = j.comparison.players.find((p) => p.side === "defense" && p.label !== "M" && p.recorded.length > 0)!;
    Object.assign(ids, { gap: gap.playerId, poor: poor.playerId, unknown: unknown.playerId, still: still.playerId });
    const x0 = gap.recorded[0]!;
    gap.recorded = [0, 0.1, 4.9, 5.0].map((t, i) => ({ t, x: x0.x + [0, 1, 10, 11][i]!, y: x0.y }));
    gap.intervalS = 0.1;
    for (const [p, acc] of [[poor, 7], [unknown, null], [still, 7]] as const) Object.assign(p, { status: "accuracy", medianAccM: acc, uncertaintyM: null, actions: [] });
    await route.fulfill({ response: res, json: j });
  });
  await page.reload();
  const slider = page.locator('[data-testid="rep-slider"]:visible');
  await slider.focus();
  await page.keyboard.press("End");
  // Inside the visible field: Playwright does not count every SVG group as visible (a trail group can have no box of
  // its own), so ":visible" on the group itself can miss a drawn trail.
  const field = page.getByTestId("rep-field");
  const rec = (k: string) => field.locator(`[data-testid="rep-recorded"][data-player="${ids[k]}"]`);
  // No line or band crosses the 4.8 s silence: two runs, each with its own band.
  await expect(rec("gap").getByTestId("rep-segment")).toHaveCount(2);
  await expect(rec("gap").getByTestId("rep-segment").nth(0)).toHaveAttribute("data-to", "0.10");
  await expect(rec("gap").getByTestId("rep-segment").nth(1)).toHaveAttribute("data-from", "4.90");
  await expect(rec("gap").getByTestId("rep-band")).toHaveCount(2);
  // Scrubbing into the silence draws no recorded position (nothing is interpolated).
  await page.locator('[data-testid="rep-go-+2 s"]:visible').click();
  await expect(page.locator(`[data-testid="rep-player"][data-player="${ids.gap}"]:visible`)).toHaveAttribute("data-recorded", "no");
  await expect(rec("gap").getByTestId("rep-segment")).toHaveCount(1);
  await slider.focus();
  await page.keyboard.press("End");
  // Withheld with a known 7 m accuracy: path and band; unknown accuracy: path without a band; nothing drawn: no path.
  await expect(rec("poor")).toHaveAttribute("data-band", "14.00");
  await expect(rec("poor").getByTestId("rep-line").first()).toBeAttached();
  await expect(rec("unknown")).toHaveAttribute("data-band", "none");
  await expect(rec("unknown").getByTestId("rep-line").first()).toBeAttached();
  await expect(rec("still")).toHaveCount(0);
  await expect(page.locator('[data-testid="rep-results"]:visible')).toContainText("typical accuracy 7.0 m is worse than 5 m. The recorded path is drawn with its band.");
  await expect(page.locator('[data-testid="rep-results"]:visible')).toContainText("The recorded path is drawn without a band, because its accuracy is unknown.");
  await expect(page.locator('[data-testid="rep-results"]:visible')).toContainText("No movement is drawn for this player, so no recorded path is shown");
  // Untracked players get no trail.
  for (const p of (await (await request.get(`${API}/v1/sessions/${sessionId}/plays/${repId}`)).json()).comparison.players.filter((x: { status: string }) => x.status === "untracked"))
    await expect(field.locator(`[data-testid="rep-recorded"][data-player="${p.playerId}"]`)).toHaveCount(0);
  await page.unrouteAll({ behavior: "wait" });

  // Delete asks first; the telemetry stays.
  await page.locator('[data-testid="rep-delete"]:visible').click();
  await expect(page.locator('[data-testid="rep-delete"]:visible')).toHaveText("Press again to delete");
  await page.locator('[data-testid="rep-delete"]:visible').click();
  await page.waitForURL(/\/plays(\?|$)/);
  expect((await request.get(`${API}/v1/sessions/${sessionId}/plays/${repId}`)).status()).toBe(404);
  const traj = await (await request.get(`${API}/v1/sessions/${sessionId}/trajectory`)).json();
  expect(traj.devices.length).toBe(22);
});

test("a play is chosen from the whole playbook: a linked play past 50 collections, search, more plays, a deleted collection, a failed read (#81)", async ({ page, request }) => {
  const stamp = Date.now();
  const made: string[] = [];
  const collection = async (name: string) => {
    const c = await (await request.post(`${API}/v1/playbook/collections`, { headers: auth, data: { name } })).json();
    made.push(c.id);
    return c as { id: string };
  };
  const addPlay = async (collectionId: string, name: string): Promise<StoredPlay> =>
    (await request.post(`${API}/v1/playbook/collections/${collectionId}/plays`, { headers: auth, data: { document: { ...testPlay(), name } } })).json();
  try {
    // The linked play is in an older collection; 51 newer collections hold 204 plays, more than one page of the list.
    const older = await collection(`E2E older ${stamp}`);
    const linked = await addPlay(older.id, `E2E linked ${stamp}`);
    const doomed = await collection(`E2E doomed ${stamp}`);
    const gone = await addPlay(doomed.id, `E2E soon gone ${stamp}`);
    for (let i = 0; i < 51; i++) {
      const c = await collection(`E2E newer ${stamp} ${i}`);
      for (let k = 0; k < 4; k++) await addPlay(c.id, `E2E filler ${stamp} ${i}.${k}`);
    }
    const session = await (await request.post(`${API}/v1/sessions`, { headers: auth, data: { name: `E2E choose ${stamp}`, synthetic: true, field: SYNTHETIC_DEMO_FIELD } })).json();
    let summaryReads = 0;
    let collectionReads = 0;
    page.on("request", (r) => {
      const u = new URL(r.url());
      if (u.pathname === "/v1/playbook/plays") summaryReads++;
      if (u.pathname.startsWith("/v1/playbook/collections/")) collectionReads++;
    });

    // Plays run, linked: the play is found by its id and can be used at once.
    await page.goto(`/sessions/${session.id}/plays?play=${linked.id}`);
    await expect(page.getByTestId("rep-play")).toHaveValue(linked.id);
    await expect(page.getByTestId("rep-play").locator(`option[value="${linked.id}"]`).first()).toHaveText(`E2E linked ${stamp}`);
    await expect(page.getByTestId("find-snaps")).toBeEnabled();
    await expect(page.getByTestId("rep-play-more")).toContainText("200 shown");
    expect(collectionReads).toBe(0); // no request per collection
    // More plays: the older collection's play appears in its group.
    await page.getByTestId("rep-play-more").click();
    await expect(page.getByTestId("rep-play").locator(`optgroup[label="E2E older ${stamp}"] option[value="${linked.id}"]`)).toHaveCount(1);
    // Search by name.
    await page.getByTestId("rep-play-search").fill(`linked ${stamp}`);
    await expect(page.getByTestId("rep-play").locator("option")).toHaveCount(2); // the prompt and the play
    await page.getByTestId("rep-play-search").fill(`nothing like this ${stamp}`);
    await expect(page.getByTestId("rep-play").locator("option").first()).toHaveText(`No play matches “nothing like this ${stamp}”`);

    // A collection deleted while choosing: the play is reported as gone and cannot be used.
    await page.getByTestId("rep-play-search").fill(`soon gone ${stamp}`);
    await expect(page.getByTestId("rep-play").locator(`option[value="${gone.id}"]`)).toHaveCount(1);
    const readGone = (u: URL) => u.pathname === `/v1/playbook/plays/${gone.id}`;
    await page.route(readGone, async (route) => {
      expect((await request.delete(`${API}/v1/playbook/collections/${doomed.id}`, { headers: auth })).status()).toBe(204);
      await route.continue();
    });
    await page.getByTestId("rep-play").selectOption(gone.id);
    await expect(page.getByTestId("rep-play-problem")).toContainText("no longer in the playbook");
    await expect(page.getByTestId("find-snaps")).toBeDisabled();
    await page.unroute(readGone);

    // A failed read is not an empty playbook; a retry recovers. A failed later page keeps the plays shown.
    const list = (u: URL) => u.pathname === "/v1/playbook/plays";
    await page.route(list, (route) => route.fulfill({ status: 503, body: "" }));
    await page.goto(`/sessions/${session.id}/plays`);
    await expect(page.getByTestId("rep-play").locator("option").first()).toHaveText("The playbook could not be loaded");
    await expect(page.getByTestId("rep-play-error")).toBeVisible();
    await page.unroute(list);
    await page.getByTestId("rep-play-retry").click();
    await expect(page.getByTestId("rep-play").locator("option").first()).toHaveText("Choose a play…");
    await page.route(list, (route) => (new URL(route.request().url()).searchParams.has("after") ? route.fulfill({ status: 503, body: "" }) : route.fallback()));
    await page.getByTestId("rep-play-more").click();
    await expect(page.getByTestId("rep-play-error")).toContainText("the 200 shown are kept");
    await expect(page.getByTestId("rep-play").locator("option")).toHaveCount(201);
    await page.unroute(list);
    expect(summaryReads).toBeGreaterThan(0);
    expect(collectionReads).toBe(0);

    // The Simulation Lab: the same list; the older play is found by search and runs with its 22 players.
    await page.goto("/lab");
    await page.getByLabel("Scenario", { exact: true }).selectOption("play");
    await page.getByTestId("lab-play-search").fill(`linked ${stamp}`);
    await expect(page.getByTestId("lab-play").locator(`option[value="${linked.id}"]`)).toHaveCount(1);
    await page.getByTestId("lab-play").selectOption(linked.id);
    await expect(page.getByTestId("lab-preview")).toContainText("22 synthetic athletes");
    await expect(page.getByTestId("lab-play-problem")).toHaveCount(0);
  } finally {
    for (const id of made) await request.delete(`${API}/v1/playbook/collections/${id}`, { headers: auth });
  }
});
