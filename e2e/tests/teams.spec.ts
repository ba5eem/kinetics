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
  await expect(page.getByTestId("session-team").filter({ hasText: teamName }).filter({ hasText: "vs Synthetic Rivals" })).toContainText(`Game · ${teamName} · Fall 2026`);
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

  // A refused clear: B is saved Present here; elsewhere B's attendance is cleared and B is taken off the roster.
  // With nothing recorded about B, the running session drops B (audit #106: someone with a record would stay a
  // participant, and clearing would be accepted), so clearing it here from the stale page is refused.
  await row(b).getByText("Present", { exact: true }).click();
  await expect(row(b)).toHaveAttribute("data-saved", "present");
  await expect(summary).toHaveText(await apiSummary());
  expect((await otherCoach(b, null)).ok()).toBe(true);
  await removeFromRoster(b);
  await expect(row(b)).toHaveAttribute("data-saved", "present");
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

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** A synthetic team, season and roster made through the API with the coach token. */
async function fixture(page: import("@playwright/test").Page, label: string) {
  const stamp = Date.now().toString(36);
  const post = async (path: string, data: unknown) => {
    const r = await page.request.post(path, { headers: bearer(), data });
    expect(r.status(), path).toBe(201);
    return r.json();
  };
  const team = await post("/v1/teams", { name: `E2E ${label} ${stamp}`, level: null, synthetic: true });
  const season = await post(`/v1/teams/${team.id}/seasons`, { name: "Fall", startsOn: "2026-08-10", endsOn: null });
  return { stamp, post, team, season };
}

test("athletes with the same name and number are told apart in attendance, notes and substitutions (#114)", async ({ page }) => {
  test.setTimeout(120_000);
  const { stamp, post, season } = await fixture(page, "twins");
  const twinA = await post(`/v1/seasons/${season.id}/roster`, { schoolRef: `TWA${stamp}1`, displayName: "Synthetic Twin", jersey: "8", positions: ["WR"] });
  const twinB = await post(`/v1/seasons/${season.id}/roster`, { schoolRef: `TWB${stamp}2`, displayName: "Synthetic Twin", jersey: "8", positions: ["WR"] });
  // A large synthetic fill: past 100 athletes the numbers repeat.
  await post(`/v1/seasons/${season.id}/roster/synthetic`, { count: 60 });
  await post(`/v1/seasons/${season.id}/roster/synthetic`, { count: 58 });
  const game = await post("/v1/sessions", { name: `E2E twins ${stamp}`, synthetic: true, field, kind: "game", seasonId: season.id, opponent: null });

  await page.goto(`/sessions/${game.id}/sheet`);
  await expect(page.getByTestId("attendance-row")).toHaveCount(120);
  // Every choice in every selector has its own visible text (its accessible name).
  for (const id of ["sub-in", "sub-out", "note-athlete"]) {
    const texts = await page.locator(`#${id} option`).allTextContents();
    expect(texts.length).toBeGreaterThanOrEqual(121);
    expect(new Set(texts).size, id).toBe(texts.length);
    expect(texts).not.toContain("#8 Synthetic Twin");
  }
  const legends = await page.locator('[data-testid="attendance-row"] legend').allTextContents();
  expect(new Set(legends).size).toBe(120);
  const labelOf = async (athleteId: string) => (await page.locator(`#note-athlete option[value="${athleteId}"]`).textContent())!;
  const a = await labelOf(twinA.athleteId);
  const b = await labelOf(twinB.athleteId);
  expect(a).toMatch(/^#8 Synthetic Twin \(WR, ID …/);
  expect(a).not.toBe(b);
  expect(a).not.toContain(`TWA${stamp}1`); // only a short tail of the school ID

  // Choosing each twin stores that twin's opaque id, and the record stays distinguishable after a reload.
  await page.locator("#sub-in").selectOption({ label: b });
  await page.locator("#sub-out").selectOption({ label: a });
  await page.getByRole("button", { name: "Record substitution" }).click();
  await expect(page.getByTestId("sub-item")).toHaveCount(1);
  await page.locator("#note-athlete").selectOption({ label: b });
  await page.getByLabel("Note", { exact: true }).fill("Synthetic note about twin B.");
  await page.getByRole("button", { name: "Add note" }).click();
  await expect(page.getByTestId("note-item")).toHaveCount(1);
  await page.getByRole("group", { name: `Attendance for ${a}` }).getByText("Present", { exact: true }).click();
  await expect(page.locator(`[data-testid="attendance-row"][data-athlete="${twinA.athleteId}"]`)).toHaveAttribute("data-saved", "present");
  await page.reload();
  await expect(page.getByTestId("sub-item")).toContainText(`On: ${b}`);
  await expect(page.getByTestId("sub-item")).toContainText(`Off: ${a}`);
  await expect(page.getByTestId("note-item")).toContainText(b);
  const sheet = (await (await page.request.get(`/v1/sessions/${game.id}/sheet`)).json()) as { notes: { athleteId: string }[]; substitutions: { inAthleteId: string; outAthleteId: string }[]; attendance: Record<string, string> };
  expect(sheet.notes[0]!.athleteId).toBe(twinB.athleteId);
  expect(sheet.substitutions[0]).toMatchObject({ inAthleteId: twinB.athleteId, outAthleteId: twinA.athleteId });
  expect(sheet.attendance[twinA.athleteId]).toBe("present");
  expect(sheet.attendance[twinB.athleteId]).toBeUndefined();
});

test("edits made while a note, substitution or roster change is saving are never lost or mixed up (#115)", async ({ page }) => {
  test.setTimeout(120_000);
  const { stamp, post, season } = await fixture(page, "saving");
  const one = await post(`/v1/seasons/${season.id}/roster`, { schoolRef: `SV1${stamp}`, displayName: "Synthetic One", jersey: "10" });
  await post(`/v1/seasons/${season.id}/roster`, { schoolRef: `SV2${stamp}`, displayName: "Synthetic Two", jersey: "11" });
  const game = await post("/v1/sessions", { name: `E2E saving ${stamp}`, synthetic: true, field, kind: "game", seasonId: season.id, opponent: null });
  /** Server actions are POSTs to the page itself: hold each one for a while. */
  const slow = async (path: string) => {
    const match = (u: URL) => u.pathname === path;
    await page.route(match, async (route) => {
      if (route.request().method() !== "POST") return route.fallback();
      await wait(1500);
      await route.continue();
    });
    return match;
  };

  // Notes: the text box is locked while the first note is saved, then empty and editable; a second note follows.
  const sheetMatch = await slow(`/sessions/${game.id}/sheet`);
  await page.goto(`/sessions/${game.id}/sheet`);
  const body = page.getByLabel("Note", { exact: true });
  await body.fill("First note");
  await page.getByRole("button", { name: "Add note" }).click();
  await expect(body).toHaveAttribute("readonly", "");
  await body.press("End");
  await page.keyboard.type(" typed while saving");
  await expect(body).toHaveValue("First note");
  await expect(page.getByTestId("note-item")).toHaveCount(1);
  await expect(page.getByRole("status").filter({ hasText: "Note about the whole session added." })).toBeVisible();
  await expect(body).not.toHaveAttribute("readonly", "");
  await expect(body).toHaveValue("");
  await body.fill("Second note");
  await wait(500);
  await expect(body).toHaveValue("Second note");
  await page.getByRole("button", { name: "Add note" }).click();
  await expect(page.getByTestId("note-item")).toHaveCount(2);
  await expect(page.getByTestId("note-item").filter({ hasText: "Second note" })).toHaveCount(1);

  // Substitutions: locked while saving, cleared after; the status names who was recorded.
  await page.locator("#sub-in").selectOption({ label: "#10 Synthetic One" });
  await page.getByRole("button", { name: "Record substitution" }).click();
  await expect(page.locator("#sub-in")).toBeDisabled();
  await expect(page.getByRole("status").filter({ hasText: "on #10 Synthetic One" })).toBeVisible();
  await expect(page.locator("#sub-in")).toBeEnabled();
  await expect(page.locator("#sub-in")).toHaveValue("");
  await page.unroute(sheetMatch);

  // Roster: an edit is locked while it saves and its answer closes only that editor; another row waits for it.
  await slow(`/seasons/${season.id}`);
  await page.goto(`/seasons/${season.id}`);
  const rowOne = page.getByTestId("roster-row").filter({ hasText: `SV1${stamp}` });
  await rowOne.getByRole("button", { name: "Edit" }).click();
  await page.getByLabel("Jersey number").fill("19");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByLabel("Jersey number")).toHaveAttribute("readonly", "");
  await page.getByLabel("Jersey number").press("End");
  await page.keyboard.type("1");
  await expect(page.getByLabel("Jersey number")).toHaveValue("19");
  const rowTwo = page.getByTestId("roster-row").filter({ hasText: `SV2${stamp}` });
  await expect(rowTwo.getByRole("button", { name: "Edit" })).toBeDisabled();
  await expect(page.getByRole("status").filter({ hasText: "Saved #19 Synthetic One." })).toBeVisible();
  await expect(page.getByLabel("Jersey number")).toHaveCount(0);
  await rowTwo.getByRole("button", { name: "Edit" }).click();
  await expect(page.getByLabel("Jersey number")).toHaveValue("11");
  await wait(1000);
  await expect(page.getByLabel("Jersey number")).toHaveValue("11"); // nothing late closed or changed it
  await page.getByRole("button", { name: "Cancel" }).click();
  const stored = (await (await page.request.get(`/v1/seasons/${season.id}`)).json()) as { roster: { athleteId: string; jersey: string | null }[] };
  expect(stored.roster.find((e) => e.athleteId === one.athleteId)!.jersey).toBe("19");

  // Adding an athlete: locked while saving, cleared after, the status names them.
  await page.getByLabel("School ID").fill(`SV3${stamp}`);
  await page.getByLabel("Name", { exact: true }).fill("Synthetic Three");
  await page.getByRole("button", { name: "Add athlete" }).click();
  await expect(page.getByLabel("Name", { exact: true })).toHaveAttribute("readonly", "");
  await expect(page.getByRole("status").filter({ hasText: "Added Synthetic Three to the roster." })).toBeVisible();
  await expect(page.getByLabel("Name", { exact: true })).toHaveValue("");
  await expect(page.getByTestId("roster-row")).toHaveCount(3);
});

test("keyboard attendance keeps focus in the athlete's group through saves, clears, delays and errors (#122)", async ({ page }) => {
  test.setTimeout(90_000);
  const { post, season, stamp } = await fixture(page, "keyboard");
  const fill = await post(`/v1/seasons/${season.id}/roster/synthetic`, { count: 3 });
  const ids = (fill.roster as { athleteId: string }[]).map((r) => r.athleteId);
  const practice = await post("/v1/sessions", { name: `E2E keyboard ${stamp}`, synthetic: true, field, kind: "practice", seasonId: season.id, opponent: null });
  await page.goto(`/sessions/${practice.id}/sheet`);
  await expect(page.getByTestId("attendance-row")).toHaveCount(3);
  const row = (id: string) => page.locator(`[data-testid="attendance-row"][data-athlete="${id}"]`);
  const radio = (id: string, name: string) => row(id).getByRole("radio", { name, exact: true });
  const first = ids[0]!;

  await radio(first, "Not recorded").focus();
  await page.keyboard.press("ArrowRight"); // wraps to the first option
  await expect(row(first)).toHaveAttribute("data-saved", "present");
  await expect(radio(first, "Present")).toBeFocused();
  await page.keyboard.press("ArrowRight");
  await expect(row(first)).toHaveAttribute("data-saved", "late");
  await expect(radio(first, "Late")).toBeFocused();

  // Delayed saves: two quick choices; focus stays on the latest, which is the one stored.
  const sheetPage = (u: URL) => u.pathname === `/sessions/${practice.id}/sheet`;
  await page.route(sheetPage, async (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    await wait(1000);
    await route.continue();
  });
  await page.keyboard.press("ArrowRight");
  await expect(radio(first, "Excused")).toBeFocused();
  await page.keyboard.press("ArrowRight");
  await expect(radio(first, "Absent")).toBeFocused();
  await expect(row(first).getByTestId("attendance-sending")).toBeVisible();
  await expect(row(first)).toHaveAttribute("data-saved", "absent", { timeout: 10_000 });
  await expect(row(first).getByTestId("attendance-sending")).toHaveCount(0);
  await expect(radio(first, "Absent")).toBeFocused();
  // A clear.
  await page.keyboard.press("ArrowRight");
  await expect(row(first)).toHaveAttribute("data-saved", "none", { timeout: 10_000 });
  await expect(radio(first, "Not recorded")).toBeFocused();
  await page.unroute(sheetPage);
  const stored = (await (await page.request.get(`/v1/sessions/${practice.id}/sheet`)).json()) as { attendance: Record<string, string> };
  expect(stored.attendance[first]).toBeUndefined();

  // Tab moves to the next athlete's group.
  await page.keyboard.press("Tab");
  await expect(page.locator(":focus")).toHaveAttribute("name", `att-${ids[1]}`);

  // A failed save: focus stays, the problem is announced on the row.
  await page.route(sheetPage, (route) => (route.request().method() === "POST" ? route.abort("internetdisconnected") : route.fallback()));
  await page.keyboard.press("ArrowRight");
  await expect(row(ids[1]!).getByTestId("attendance-row-error")).toBeVisible();
  await expect(page.locator(":focus")).toHaveAttribute("name", `att-${ids[1]}`);
  await page.unroute(sheetPage);
});

test("saving a roster row keeps every position code and its order, combined codes included (audit #117)", async ({ page }) => {
  const { stamp, post, season } = await fixture(page, "positions");
  const combined = await post(`/v1/seasons/${season.id}/roster`, { schoolRef: `PC1${stamp}`, displayName: "Synthetic Combined", jersey: "4", positions: ["WR/KR"] });
  const four = await post(`/v1/seasons/${season.id}/roster`, { schoolRef: `PC2${stamp}`, displayName: "Synthetic Four", jersey: "5", positions: ["ls", "QB", "p/k", "H"] });
  const stored = async (athleteId: string) =>
    ((await (await page.request.get(`/v1/seasons/${season.id}`, { headers: bearer() })).json()) as { roster: { athleteId: string; positions: string[] }[] }).roster.find((e) => e.athleteId === athleteId)!.positions;
  expect(await stored(four.athleteId)).toEqual(["LS", "QB", "P/K", "H"]);
  await page.goto(`/seasons/${season.id}`);
  // Unchanged save, and a save changing only another field: the codes stay as they were.
  for (const [athleteId, ref] of [[combined.athleteId, `PC1${stamp}`], [four.athleteId, `PC2${stamp}`]] as const) {
    const before = await stored(athleteId);
    await page.getByTestId("roster-row").filter({ hasText: ref }).getByRole("button", { name: "Edit" }).click();
    await page.getByLabel("Jersey number").fill("44");
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await expect(page.getByLabel("Jersey number")).toHaveCount(0);
    expect(await stored(athleteId)).toEqual(before);
  }
  // Typing two positions with a comma gives two; a slash keeps one combined code.
  const combinedRow = page.getByTestId("roster-row").filter({ hasText: `PC1${stamp}` });
  await combinedRow.getByRole("button", { name: "Edit" }).click();
  await combinedRow.getByLabel("Positions").fill("wr/kr, rs");
  await combinedRow.getByRole("button", { name: "Save", exact: true }).click();
  await expect(combinedRow.getByLabel("Jersey number")).toHaveCount(0);
  expect(await stored(combined.athleteId)).toEqual(["WR/KR", "RS"]);
  await page.reload();
  await expect(page.getByTestId("roster-row").filter({ hasText: `PC1${stamp}` })).toContainText("WR/KR, RS");
});

test("a game whose season was deleted shows its record without roster forms (audit #118)", async ({ page }) => {
  const { stamp, post, season } = await fixture(page, "detached");
  const athlete = await post(`/v1/seasons/${season.id}/roster`, { schoolRef: `DT${stamp}`, displayName: "Synthetic Detached", jersey: "3", positions: [] });
  const game = await post("/v1/sessions", { name: `E2E detached ${stamp}`, synthetic: true, field, kind: "game", seasonId: season.id, opponent: null });
  await post(`/v1/sessions/${game.id}/substitutions`, { inAthleteId: athlete.athleteId });
  const detail = (await (await page.request.get(`/v1/seasons/${season.id}`, { headers: bearer() })).json()) as { season: { revision: string } };
  expect((await page.request.delete(`/v1/seasons/${season.id}?revision=${detail.season.revision}`, { headers: bearer() })).status()).toBe(204);
  // Creating a new game without a season is refused.
  expect((await page.request.post("/v1/sessions", { headers: bearer(), data: { name: "No season", synthetic: true, field, kind: "game" } })).status()).toBe(400);
  await page.goto(`/sessions/${game.id}/sheet`);
  await expect(page.getByTestId("no-season")).toContainText("its team or season was deleted");
  await expect(page.getByTestId("sub-item")).toHaveCount(1);
  await expect(page.getByTestId("sub-unavailable")).toBeVisible();
  await expect(page.locator("#sub-in")).toHaveCount(0);
});

test("substitution times stay within the game, in the browser's time zone (audit #113)", async ({ page }) => {
  const { stamp, post, season } = await fixture(page, "subtime");
  const athlete = await post(`/v1/seasons/${season.id}/roster`, { schoolRef: `ST${stamp}`, displayName: "Synthetic Timer", jersey: "21", positions: [] });
  const game = await post("/v1/sessions", { name: `E2E subtime ${stamp}`, synthetic: true, field, kind: "game", seasonId: season.id, opponent: null });
  // The current local time, and one three hours earlier (before the game), as the time input expects them.
  const [nowHms, earlyHms] = await page.evaluate(() => {
    const f = (d: Date) => [d.getHours(), d.getMinutes(), d.getSeconds()].map((n) => String(n).padStart(2, "0")).join(":");
    return [f(new Date()), f(new Date(Date.now() - 3 * 3_600_000))];
  });
  expect((await page.request.post(`/v1/sessions/${game.id}/end`, { headers: bearer() })).status()).toBe(200);
  await page.goto(`/sessions/${game.id}/sheet`);
  await page.locator("#sub-in").selectOption(athlete.athleteId);
  // After the end, a blank time is refused (the input is required) and an earlier time is outside the game.
  await expect(page.locator("#sub-time")).toHaveAttribute("required", "");
  await page.locator("#sub-time").fill(earlyHms);
  await page.getByRole("button", { name: "Record substitution" }).click();
  await expect(page.getByText(/is not within the game/)).toBeVisible();
  await expect(page.getByTestId("sub-item")).toHaveCount(0);
  // A time within the game is stored and survives a reload.
  await page.locator("#sub-time").fill(nowHms);
  await page.getByRole("button", { name: "Record substitution" }).click();
  await expect(page.getByTestId("sub-item")).toHaveCount(1);
  await page.reload();
  await expect(page.getByTestId("sub-item")).toHaveCount(1);
  const subs = ((await (await page.request.get(`/v1/sessions/${game.id}/sheet`, { headers: bearer() })).json()) as { session: { startedAt: string; endedAt: string }; substitutions: { t: string }[] });
  const t = Date.parse(subs.substitutions[0]!.t);
  expect(t).toBeGreaterThanOrEqual(Date.parse(subs.session.startedAt) - 300_000);
  expect(t).toBeLessThanOrEqual(Date.parse(subs.session.endedAt) + 300_000);
});

test("a season with more practices than one page shows the true total and reaches the oldest (audit #119)", async ({ page }) => {
  test.setTimeout(180_000);
  const { stamp, post, season } = await fixture(page, "pages");
  const ids: string[] = [];
  for (let i = 0; i < 101; i++) {
    const s = await post("/v1/sessions", { name: `E2E page ${stamp} ${String(i).padStart(3, "0")}`, synthetic: true, field, kind: "practice", seasonId: season.id, opponent: null });
    ids.push(s.id);
    await page.request.post(`/v1/sessions/${s.id}/end`, { headers: bearer() });
  }
  await page.goto(`/seasons/${season.id}`);
  await expect(page.locator("#season-sessions")).toContainText("Practices and games (101)");
  await expect(page.getByTestId("season-session")).toHaveCount(100);
  await expect(page.getByTestId("season-sessions-range")).toContainText("newest 100 of 101");
  const oldest = page.getByTestId("season-session").filter({ hasText: `E2E page ${stamp} 000` });
  await expect(oldest).toHaveCount(0);
  await page.getByTestId("season-sessions-more").click();
  await expect(page.getByTestId("season-session")).toHaveCount(101);
  await expect(oldest).toHaveCount(1);
  await expect(page.getByTestId("season-sessions-more")).toHaveCount(0);
  // A roster change reloads the newest page only, and keeps the older one shown, without repeats.
  await page.getByLabel("School ID").fill(`PG${stamp}`);
  await page.getByLabel("Name", { exact: true }).fill("Synthetic Pager");
  await page.getByRole("button", { name: "Add athlete" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Added Synthetic Pager to the roster." })).toBeVisible();
  await expect(page.getByTestId("season-session")).toHaveCount(101);
});

test("a note or substitution whose athlete leaves the record is kept, shown as unavailable and needs a new choice (#124)", async ({ page }) => {
  test.setTimeout(90_000);
  const { stamp, post, season } = await fixture(page, "reconcile");
  const add = (n: number, name: string) => post(`/v1/seasons/${season.id}/roster`, { schoolRef: `RC${n}${stamp}`, displayName: name, jersey: String(20 + n) });
  const onA = await add(1, "Synthetic Leaver");
  const offB = await add(2, "Synthetic Resting");
  const aboutC = await add(3, "Synthetic Deleted");
  const stayD = await add(4, "Synthetic Stayer");
  const game = await post("/v1/sessions", { name: `E2E reconcile ${stamp}`, synthetic: true, field, kind: "game", seasonId: season.id, opponent: null });
  await page.goto(`/sessions/${game.id}/sheet`);
  await expect(page.getByTestId("attendance-row")).toHaveCount(4);

  // A draft note about C and a pending substitution A on, B off.
  await page.locator("#note-athlete").selectOption({ label: "#23 Synthetic Deleted" });
  await page.getByLabel("Note", { exact: true }).fill("Synthetic draft that must survive.");
  await page.locator("#sub-in").selectOption({ label: "#21 Synthetic Leaver" });
  await page.locator("#sub-out").selectOption({ label: "#22 Synthetic Resting" });

  // Elsewhere: A is taken off the roster, B is deactivated, C's record is deleted (administrator).
  expect((await page.request.delete(`/v1/seasons/${season.id}/roster/${onA.athleteId}?version=${onA.version}`, { headers: bearer() })).status()).toBe(204);
  const put = await page.request.put(`/v1/seasons/${season.id}/roster/${offB.athleteId}`, { headers: bearer(), data: { version: offB.version, jersey: offB.jersey, positions: offB.positions, deviceId: offB.deviceId, status: "inactive" } });
  expect(put.status()).toBe(200);
  expect((await page.request.delete(`/v1/roster-athletes/${aboutC.athleteId}`)).status()).toBe(204);

  // Marking D present refreshes the record.
  await page.locator(`[data-testid="attendance-row"][data-athlete="${stayD.athleteId}"]`).getByText("Present", { exact: true }).click();
  // Audit #106 (docs/teams.md): taking A off the roster while the game runs drops A from its record, since nothing
  // was recorded about A; C's record is deleted; B (deactivated) and D stay.
  await expect(page.getByTestId("attendance-row")).toHaveCount(2);
  await expect(page.locator(`[data-testid="attendance-row"][data-athlete="${offB.athleteId}"]`)).toHaveCount(1);
  await expect(page.locator(`[data-testid="attendance-row"][data-athlete="${onA.athleteId}"]`)).toHaveCount(0);

  // The note keeps its draft and its (unavailable) target: shown and stored selection agree, and it cannot be sent.
  const about = page.locator("#note-athlete");
  await expect(about).toHaveValue(aboutC.athleteId);
  await expect(about.locator("option:checked")).toHaveText(/^Unavailable: #23 Synthetic Deleted/);
  await expect(page.getByTestId("note-gone")).toBeVisible();
  await expect(page.getByLabel("Note", { exact: true })).toHaveValue("Synthetic draft that must survive.");
  await expect(page.getByRole("button", { name: "Add note" })).toBeDisabled();
  // Both substitution choices are flagged; nothing is recorded until the coach chooses again.
  await expect(page.locator("#sub-in")).toHaveValue(onA.athleteId);
  await expect(page.locator("#sub-in option:checked")).toHaveText(/^Unavailable: #21 Synthetic Leaver/);
  await expect(page.locator("#sub-out")).toHaveValue(offB.athleteId);
  await expect(page.getByTestId("sub-gone")).toContainText("On and Off");
  await expect(page.getByRole("button", { name: "Record substitution" })).toBeDisabled();

  // An explicit new choice: the whole session for the note, D on and nobody off for the substitution.
  await about.selectOption({ label: "Whole session" });
  await expect(page.getByTestId("note-gone")).toHaveCount(0);
  await page.getByRole("button", { name: "Add note" }).click();
  await expect(page.getByTestId("note-item")).toHaveCount(1);
  await page.locator("#sub-in").selectOption({ label: "#24 Synthetic Stayer" });
  await expect(page.getByRole("button", { name: "Record substitution" })).toBeDisabled();
  await page.locator("#sub-out").selectOption({ label: "—" });
  await page.getByRole("button", { name: "Record substitution" }).click();
  await expect(page.getByTestId("sub-item")).toHaveCount(1);
  const sheet = (await (await page.request.get(`/v1/sessions/${game.id}/sheet`)).json()) as { notes: { athleteId: string | null; body: string }[]; substitutions: { inAthleteId: string | null; outAthleteId: string | null }[] };
  expect(sheet.notes).toEqual([expect.objectContaining({ athleteId: null, body: "Synthetic draft that must survive." })]);
  expect(sheet.substitutions[0]).toMatchObject({ inAthleteId: stayD.athleteId, outAthleteId: null });
});
