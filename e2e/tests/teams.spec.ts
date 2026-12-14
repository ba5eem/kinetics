import { apiTarget, bearer, expect, test } from "./auth";
import { SYNTHETIC_DEMO_FIELD } from "@kinetics/field";
import { buildRoster, registerRoster, runPhantomSquad } from "@kinetics/simulator";
import { API_PORT } from "../playwright.config";

/**
 * P07-M02 in the browser: a team, a season, a roster of synthetic athletes with school IDs, jersey numbers,
 * positions and device assignments; a practice whose phantom devices are bound to the rostered athletes;
 * attendance and notes; a game with a substitution. Organization isolation and roles: apps/server/test.
 */
const API = `http://127.0.0.1:${API_PORT}`;
const target = apiTarget(API);
const field = SYNTHETIC_DEMO_FIELD;

test("teams, seasons, rosters, device assignments, practices, attendance, notes and substitutions", async ({ page }) => {
  test.setTimeout(120_000);
  const stamp = Date.now().toString(36);
  const teamName = `E2E Varsity ${stamp}`;

  // Team and season.
  await page.goto("/teams");
  await expect(page.getByTestId("teams-notice")).toContainText("SYNTHETIC ROSTERS ONLY");
  await page.getByLabel("Team name").fill(teamName);
  await page.getByLabel("Level (optional)").fill("Varsity");
  await page.getByRole("button", { name: "Add team" }).click();
  await expect(page.getByRole("heading", { name: teamName })).toBeVisible();
  await page.getByLabel("Season name").fill("Fall 2026");
  await page.getByLabel("Starts").fill("2026-08-10");
  await page.getByRole("button", { name: "Add season" }).click();
  await expect(page.getByRole("heading", { name: "Fall 2026" })).toBeVisible();

  // Roster: four synthetic athletes on phantom-01…04, then one by hand; an email address is refused as a school ID.
  await page.getByLabel("Synthetic athletes").fill("4");
  await page.getByRole("button", { name: "Fill with synthetic athletes" }).click();
  await expect(page.getByTestId("roster-row")).toHaveCount(4);
  await page.getByLabel("School ID").fill("someone@school.edu");
  await page.getByLabel("Name", { exact: true }).fill("Synthetic Kicker");
  await page.getByRole("button", { name: "Add athlete" }).click();
  await expect(page.getByRole("alert").filter({ hasText: /not an email address/ })).toBeVisible();
  await page.getByLabel("School ID").fill(`SYN-K-${stamp}`);
  await page.getByLabel("No.").fill("99");
  await page.getByLabel("Positions").fill("k, p");
  await page.getByRole("button", { name: "Add athlete" }).click();
  await expect(page.getByTestId("roster-row")).toHaveCount(5);
  const kicker = page.getByTestId("roster-row").filter({ hasText: "Synthetic Kicker" });
  await expect(kicker).toContainText("K, P");
  await expect(kicker).toContainText("none");
  // Edit: give the kicker a device.
  await kicker.getByRole("button", { name: "Edit" }).click();
  await page.getByLabel("Device ID").fill("phantom-05");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByTestId("roster-row").filter({ hasText: "Synthetic Kicker" })).toContainText("phantom-05");

  // A practice: phantom devices are bound to the athletes assigned to them.
  await page.getByRole("button", { name: "Start practice" }).click();
  await expect(page).toHaveURL(/\/sessions\/ses_/);
  const sessionId = page.url().split("/sessions/")[1]!.split(/[/?#]/)[0]!;
  const roster = buildRoster(5, field, 2, "none", { scenario: "conditioning", seed: 3, profile: "watch-gnss-hr" }).slice(0, 5);
  expect(roster.map((r) => r.deviceId)).toEqual(["phantom-01", "phantom-02", "phantom-03", "phantom-04", "phantom-05"]);
  await registerRoster(target, sessionId, roster, 2);
  await runPhantomSquad({ target, sessionId, roster, field, hz: 2, count: 6 });
  await expect(page.getByTestId("athlete-dot")).toHaveCount(5, { timeout: 20_000 });
  const devices = (await (await page.request.get(`/v1/sessions/${sessionId}`)).json()).devices as { deviceId: string; athleteLabel: string; marker: string; team: string }[];
  const k = devices.find((d) => d.deviceId === "phantom-05")!;
  expect(k).toMatchObject({ athleteLabel: "Synthetic Kicker", marker: "99", team: teamName });

  // Session record: attendance and a note.
  await page.goto(`/sessions/${sessionId}/sheet`);
  await expect(page.getByTestId("attendance-row")).toHaveCount(5);
  await expect(page.getByTestId("attendance-summary")).toContainText("Not recorded 5");
  const kRow = page.getByTestId("attendance-row").filter({ hasText: "Synthetic Kicker" });
  await expect(kRow).toContainText("phantom-05");
  await kRow.getByText("Present", { exact: true }).click();
  await page.getByTestId("attendance-row").first().getByText("Excused", { exact: true }).click();
  await expect(page.getByTestId("attendance-summary")).toContainText("Present 1 · Late 0 · Excused 1 · Absent 0 · Not recorded 3");
  await page.getByLabel("About").selectOption({ label: "#99 Synthetic Kicker" });
  await page.getByLabel("Note", { exact: true }).fill("Good hang time on the last three kicks.");
  await page.getByRole("button", { name: "Add note" }).click();
  await expect(page.getByTestId("note-item")).toContainText("Good hang time");
  await page.reload();
  await expect(page.getByTestId("attendance-summary")).toContainText("Present 1 · Late 0 · Excused 1 · Absent 0 · Not recorded 3");
  // No substitutions in a practice.
  await expect(page.getByRole("heading", { name: /Substitutions/ })).toHaveCount(0);

  // A game with a substitution.
  await page.getByRole("link", { name: "Fall 2026" }).click();
  await expect(page.getByTestId("season-session")).toHaveCount(1);
  await expect(page.getByTestId("season-session")).toContainText("P 1 · L 0 · E 1 · A 0");
  await page.getByText("Game", { exact: true }).click();
  await page.getByLabel("Opponent (optional)").fill("Synthetic Rivals");
  await page.getByRole("button", { name: "Start game" }).click();
  await expect(page).toHaveURL(/\/sessions\/ses_/);
  const gameId = page.url().split("/sessions/")[1]!.split(/[/?#]/)[0]!;
  await page.goto(`/sessions/${gameId}/sheet`);
  await expect(page.getByRole("heading", { name: /Game record/ })).toBeVisible();
  await expect(page.getByText("vs Synthetic Rivals", { exact: true })).toBeVisible();
  await page.getByLabel("On", { exact: true }).selectOption({ label: "#99 Synthetic Kicker" });
  await page.getByLabel("Off", { exact: true }).selectOption({ index: 1 });
  await page.getByRole("button", { name: "Record substitution" }).click();
  await expect(page.getByTestId("sub-item")).toHaveCount(1);
  await expect(page.getByTestId("sub-item")).toContainText("On: #99 Synthetic Kicker");

  // The start page names the team and season of each session.
  await page.goto("/");
  await expect(page.getByTestId("session-team").filter({ hasText: "vs Synthetic Rivals" })).toContainText(`Game · ${teamName} · Fall 2026`);
});

test("attendance shows only what the server acknowledged: removed athletes, refusals, a lost answer, a failed refresh (#108)", async ({ page }) => {
  test.setTimeout(90_000);
  const stamp = Date.now().toString(36);
  const req = page.request;
  const post = async (path: string, data: unknown) => {
    const r = await req.post(path, { headers: bearer(), data });
    expect(r.status(), path).toBe(201);
    return r.json();
  };
  const team = await post("/v1/teams", { name: `E2E attendance ${stamp}`, level: null, synthetic: true });
  const season = await post(`/v1/teams/${team.id}/seasons`, { name: "Fall", startsOn: "2026-08-10", endsOn: null });
  const fill = await post(`/v1/seasons/${season.id}/roster/synthetic`, { count: 3 });
  const [a, b, c] = (fill.roster as { athleteId: string }[]).map((r) => r.athleteId) as [string, string, string];
  const session = await post("/v1/sessions", { name: `E2E attendance ${stamp}`, synthetic: true, field, kind: "practice", seasonId: season.id, opponent: null });
  const sheetUrl = `/v1/sessions/${session.id}/sheet`;
  const otherCoach = (athleteId: string, status: string | null) => req.put(`/v1/sessions/${session.id}/attendance/${athleteId}`, { headers: bearer(), data: { status } });
  // Removal names the entry's version (audit #109).
  const versionOf = async (athleteId: string) =>
    ((await (await req.get(`/v1/seasons/${season.id}`)).json()) as { roster: { athleteId: string; version: number }[] }).roster.find((r) => r.athleteId === athleteId)!.version;
  const removeFromRoster = async (athleteId: string) =>
    expect((await req.delete(`/v1/seasons/${season.id}/roster/${athleteId}?version=${await versionOf(athleteId)}`, { headers: bearer() })).status()).toBe(204);
  /** The summary line the page must show for the record the API has now. */
  const apiSummary = async () => {
    const sh = (await (await req.get(sheetUrl)).json()) as { roster: { athleteId: string }[]; attendance: Record<string, string> };
    const n = (s: string) => sh.roster.filter((r) => sh.attendance[r.athleteId] === s).length;
    return `Present ${n("present")} · Late ${n("late")} · Excused ${n("excused")} · Absent ${n("absent")} · Not recorded ${sh.roster.filter((r) => !sh.attendance[r.athleteId]).length}`;
  };
  const row = (id: string) => page.locator(`[data-testid="attendance-row"][data-athlete="${id}"]`);
  const summary = page.getByTestId("attendance-summary");

  await page.goto(`/sessions/${session.id}/sheet`);
  await expect(page.getByTestId("attendance-row")).toHaveCount(3);

  // Removed from the roster in another client, then chosen here: refused, not counted, said plainly.
  await removeFromRoster(a);
  await row(a).getByText("Present", { exact: true }).click();
  await expect(page.getByTestId("attendance-gone-error")).toContainText("Not saved");
  await expect(row(a)).toHaveCount(0);
  await expect(summary).toHaveText(await apiSummary());
  await expect(summary).toContainText("Present 0");

  // A refused clear: B is saved Present, then removed elsewhere; clearing it here is refused.
  await row(b).getByText("Present", { exact: true }).click();
  await expect(row(b)).toHaveAttribute("data-saved", "present");
  await expect(summary).toHaveText(await apiSummary());
  await removeFromRoster(b);
  await row(b).getByText("Not recorded", { exact: true }).click();
  await expect(page.getByTestId("attendance-gone-error")).toHaveCount(2);
  await expect(summary).toHaveText(await apiSummary());

  // A lost answer: the server saved Present, then another coach recorded Late. The page shows Late, not a re-send.
  const sheetPage = (u: URL) => u.pathname === `/sessions/${session.id}/sheet`;
  await page.route(sheetPage, async (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    await route.fetch();
    expect((await otherCoach(c, "late")).ok()).toBe(true);
    await route.abort("connectionreset");
  });
  await row(c).getByText("Present", { exact: true }).click();
  await expect(row(c).getByTestId("attendance-row-error")).toContainText("not known whether this was saved");
  await expect(row(c)).toHaveAttribute("data-saved", "late");
  await expect(summary).toHaveText(await apiSummary());
  await page.unroute(sheetPage);

  // Saved, but the refresh fails: the acknowledged choice shows, with a note that the record was not refreshed.
  await page.route(`**${sheetUrl}`, (route) => route.abort("internetdisconnected"));
  await row(c).getByText("Excused", { exact: true }).click();
  await expect(row(c).getByTestId("attendance-row-error")).toContainText("could not be refreshed");
  await expect(row(c)).toHaveAttribute("data-saved", "excused");
  await page.unroute(`**${sheetUrl}`);
  await expect(summary).toHaveText(await apiSummary());
  await page.reload();
  await expect(summary).toHaveText(await apiSummary());
});

test("a finished game's record keeps who took part when the roster changes; a later member is added explicitly (audit #106)", async ({ page }) => {
  const stamp = Date.now().toString(36);
  const json = async (r: Promise<{ json: () => Promise<unknown>; ok: () => boolean }>) => {
    const res = await r;
    expect(res.ok()).toBe(true);
    return (await res.json()) as Record<string, string>;
  };
  const team = await json(page.request.post("/v1/teams", { headers: bearer(), data: { name: `E2E Changes ${stamp}`, synthetic: true } }));
  const season = await json(page.request.post(`/v1/teams/${team.id}/seasons`, { headers: bearer(), data: { name: "Fall", startsOn: "2026-08-10" } }));
  const add = (ref: string, displayName: string, jersey: string) =>
    json(page.request.post(`/v1/seasons/${season.id}/roster`, { headers: bearer(), data: { schoolRef: `${ref}-${stamp}`, displayName, jersey } }));
  const leaver = await add("E2E-L", "Synthetic Leaver", "10");
  await add("E2E-S", "Synthetic Stayer", "10");
  const game = await json(page.request.post("/v1/sessions", { headers: bearer(), data: { name: "Changes game", synthetic: true, field: SYNTHETIC_DEMO_FIELD, seasonId: season.id, kind: "game" } }));
  await json(page.request.put(`/v1/sessions/${game.id}/attendance/${leaver.athleteId}`, { headers: bearer(), data: { status: "present" } }));
  await json(page.request.post(`/v1/sessions/${game.id}/end`, { headers: bearer() }));
  // Removal names the entry's version (audit #109).
  expect((await page.request.delete(`/v1/seasons/${season.id}/roster/${leaver.athleteId}?version=${leaver.version}`, { headers: bearer() })).status()).toBe(204);
  await add("E2E-N", "Synthetic Newcomer", "11");

  await page.goto(`/sessions/${game.id}/sheet`);
  await expect(page.getByTestId("attendance-row")).toHaveCount(2);
  await expect(page.getByTestId("attendance-row").filter({ hasText: "Synthetic Leaver" })).toContainText("no longer on the roster");
  await expect(page.getByTestId("attendance-summary")).toContainText("Present 1 · Late 0 · Excused 0 · Absent 0 · Not recorded 1");
  // The removed member's attendance can still be corrected.
  await page.getByTestId("attendance-row").filter({ hasText: "Synthetic Leaver" }).getByText("Late", { exact: true }).click();
  await expect(page.getByTestId("attendance-summary")).toContainText("Present 0 · Late 1");
  // The newcomer is listed apart, not counted, and added only on request.
  await page.getByTestId("not-in-session").getByText(/not part of this session's record/).click();
  await page.getByTestId("not-in-session-row").filter({ hasText: "Synthetic Newcomer" }).getByRole("button", { name: "Add to this session's record" }).click();
  await expect(page.getByTestId("attendance-row")).toHaveCount(3);
  await expect(page.getByTestId("attendance-row").filter({ hasText: "Synthetic Newcomer" })).toContainText("added after the session");
  await expect(page.getByTestId("attendance-summary")).toContainText("Not recorded 2");
});
