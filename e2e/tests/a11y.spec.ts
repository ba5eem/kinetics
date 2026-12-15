import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import AxeBuilder from "@axe-core/playwright";
import { type Page } from "@playwright/test";
import { apiTarget, expect, test, token } from "./auth";
import { CORNERS, DEFAULT_SIZE, SYNTHETIC_DEMO_FIELD, cornerXY, fieldToGeo } from "@kinetics/field";
import { TRACKING_DISCLOSURE } from "@kinetics/telemetry";
import { ROUTES, actionFromTemplate, newPlay } from "@kinetics/playbook";
import type { PlayRep, SuggestResponse } from "@kinetics/metrics";
import { testPlay } from "../../packages/simulator/src/football/test-play";
import { buildRoster, createSyntheticSession, runPhantomSquad } from "@kinetics/simulator";
import { API_PORT } from "../playwright.config";

/**
 * P04-M03: visual and accessibility review, kept as a regression check.
 * Every coaching screen, at five form factors (and the live view in all three themes and
 * several states), must have:
 *  - no axe-core violations (WCAG 2.0/2.1/2.2 A and AA rules, plus axe best practices);
 *  - no interactive target under 44 × 44 px on touch form factors (project rule, CLAUDE.md);
 *  - no sideways scrolling of the page;
 *  - no running animations when the system asks for reduced motion.
 * With REVIEW_OUT=<dir> it also writes full-page screenshots and a JSON report there.
 */
const OUT = process.env.REVIEW_OUT;
const API = `http://127.0.0.1:${API_PORT}`;
const target = apiTarget(API);

const FORM_FACTORS = [
  { id: "desktop", width: 1440, height: 900, touch: false },
  { id: "laptop", width: 1366, height: 768, touch: false },
  { id: "tablet-landscape", width: 1194, height: 834, touch: true },
  { id: "tablet-portrait", width: 834, height: 1194, touch: true },
  { id: "phone", width: 390, height: 844, touch: true },
] as const;
const THEMES = ["light", "dark", "outdoor"] as const;

/** Interactive elements smaller than 44 × 44 px, and how far the page scrolls sideways. */
async function measure(page: Page) {
  return page.evaluate(() => {
    const sel = 'a[href], button, input:not([type="hidden"]), select, textarea, [role="radio"], [role="tab"], [role="button"], [tabindex]:not([tabindex="-1"])';
    const small: string[] = [];
    for (const el of Array.from(document.querySelectorAll<HTMLElement>(sel))) {
      let r = el.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) continue;
      const st = getComputedStyle(el);
      if (st.visibility === "hidden") continue;
      // A link inside running text is exempt (WCAG 2.5.8 inline exception).
      if (el.tagName === "A" && st.display === "inline") continue;
      // A focusable scroll area or the field surface is not a touch target: what is inside it is.
      if (!el.matches('a, button, input, select, textarea, [role="radio"], [role="tab"], [role="button"]')) continue;
      // A checkbox or radio inside its label: the label is the target.
      const label = el.closest("label");
      if (label && el.tagName === "INPUT") r = label.getBoundingClientRect();
      if (r.width < 44 || r.height < 44) {
        const name = (el.getAttribute("aria-label") ?? el.textContent ?? "").trim().slice(0, 40);
        small.push(`${el.tagName.toLowerCase()}${el.getAttribute("role") ? `[${el.getAttribute("role")}]` : ""} "${name}" ${Math.round(r.width)}×${Math.round(r.height)}`);
      }
    }
    const wide: string[] = [];
    if (document.documentElement.scrollWidth > window.innerWidth)
      for (const el of Array.from(document.body.querySelectorAll<HTMLElement>("*"))) {
        const r = el.getBoundingClientRect();
        let clipped = false;
        for (let a = el.parentElement; a && a !== document.body; a = a.parentElement) if (getComputedStyle(a).overflowX !== "visible") clipped = true;
        if (!clipped && r.right > window.innerWidth + 1 && wide.length < 5) wide.push(`${el.tagName.toLowerCase()}.${String(el.getAttribute("class")).slice(0, 60)} ${el.dataset.testid ?? ""} right=${Math.round(r.right)}`);
      }
    return { small, overflowX: document.documentElement.scrollWidth - window.innerWidth, wide, animations: document.getAnimations().length };
  });
}

test.describe.serial("accessibility and layout at every form factor (#277)", () => {
  type Screen = { id: string; path: string; themed: boolean; ready: (p: Page) => Promise<void> };
  let screens: Screen[] = [];
  const combinedProblems: string[] = [];
  const combinedReport: unknown[] = [];

  test.beforeAll(async ({ request }) => {
    test.setTimeout(180_000);
    if (OUT) mkdirSync(join(OUT, "shots"), { recursive: true });
    const field = SYNTHETIC_DEMO_FIELD;
    // Two teams on watch-class devices (position, speed, simulated heart rate), live for the whole matrix.
    const roster = buildRoster(14, field, 2, "none", { scenario: "passing", seed: 11, profile: "watch-gnss-hr" });
    const live = await createSyntheticSession(target, { field, hz: 2, name: `A11y live ${Date.now()}`, roster });
    // Not awaited: keeps sending for ~12 minutes, longer than all 5 viewport cases take.
    runPhantomSquad({ target, sessionId: live.id, roster, field, hz: 2, count: 1440 }).catch(() => {});
  // A short session that has ended: stale markers, the attention strip, replay.
  const few = roster.slice(0, 6);
  const ended = await createSyntheticSession(target, { field, hz: 2, name: `A11y ended ${Date.now()}`, roster: few });
  await runPhantomSquad({ target, sessionId: ended.id, roster: few, field, hz: 2, count: 30, startMs: Date.now() - 20_000 });
  expect((await request.post(`${API}/v1/sessions/${ended.id}/end`, { headers: { authorization: `Bearer ${token()}` } })).ok()).toBe(true);
  // P06-M02: the spatial view needs positions inside a window: one drill around 20 s of data.
  const spatialStart = Date.now() - 30_000;
  // Athletes other than `few`, so the athlete page checked below keeps its own history.
  const others = roster.slice(6, 12);
  const spatial = await createSyntheticSession(target, { field, hz: 2, name: `A11y spatial ${Date.now()}`, roster: others });
  await runPhantomSquad({ target, sessionId: spatial.id, roster: others, field, hz: 2, count: 40, startMs: spatialStart });
  const auth = { authorization: `Bearer ${token()}` };
  const spatialDrill = await (
    await request.post(`${API}/v1/sessions/${spatial.id}/events`, { headers: auth, data: { kind: "drill_start", label: "Spatial", t: new Date(spatialStart).toISOString() } })
  ).json();
  await request.post(`${API}/v1/sessions/${spatial.id}/events`, { headers: auth, data: { kind: "drill_end", label: "Spatial", t: new Date(spatialStart + 20_000).toISOString() } });
  expect((await request.post(`${API}/v1/sessions/${spatial.id}/end`, { headers: auth })).ok()).toBe(true);

  // P06-M03: a playbook collection with one play (offense vs defense, a route, a motion, a note) for the play editor.
  const pbDoc = newPlay("A11y play", "gun-trips", "d-425");
  const pbZ = pbDoc.players.find((x) => x.label === "Z")!;
  pbDoc.actions.push(actionFromTemplate(pbDoc, pbZ.id, ROUTES.find((r) => r.id === "post")!, pbZ));
  const pbX = pbDoc.players.find((x) => x.label === "X")!;
  pbDoc.actions.unshift({ id: "m1", playerId: pbX.id, kind: "motion", points: [{ x: -1.4, y: -4 }], speedMps: 3, delayS: 0 });
  pbDoc.notesOnField.push({ id: "n1", x: 8, y: 6, text: "Read the safety" });
  const pbCol = await (await request.post(`${API}/v1/playbook/collections`, { headers: { authorization: `Bearer ${token()}` }, data: { name: `A11y playbook ${Date.now()}` } })).json();
  const pbPlay = await (await request.post(`${API}/v1/playbook/collections/${pbCol.id}/plays`, { headers: { authorization: `Bearer ${token()}` }, data: { document: pbDoc } })).json();
  // P06-M04: synthetic athletes run a drawn play (vest-class devices, about 80 s: two reps); one rep is compared.
  const exCol = await (await request.post(`${API}/v1/playbook/collections`, { headers: auth, data: { name: `A11y plays run ${Date.now()}` } })).json();
  const exPlay = await (await request.post(`${API}/v1/playbook/collections/${exCol.id}/plays`, { headers: auth, data: { document: { ...testPlay(), name: "A11y doubles" } } })).json();
  // Own athlete ids, so the athlete page checked below keeps its own history.
  const exRoster = buildRoster(22, field, 2, "none", { scenario: "play", seed: 5, profile: "vest-gnss-10hz", play: exPlay.document }).map((r) => ({
    ...r,
    athleteId: r.athleteId.replace("syn-athlete-", "syn-play-athlete-"),
  }));
  const exStart = Date.now() - 90_000;
  const exSession = await createSyntheticSession(target, { field, hz: 2, name: `A11y plays ${Date.now()}`, roster: exRoster });
  await runPhantomSquad({ target, sessionId: exSession.id, roster: exRoster, field, hz: 2, count: 170, startMs: exStart });
  expect((await request.post(`${API}/v1/sessions/${exSession.id}/end`, { headers: auth })).ok()).toBe(true);
  const exFound: SuggestResponse = await (
    await request.post(`${API}/v1/sessions/${exSession.id}/plays/suggest`, {
      headers: auth,
      data: { playId: exPlay.id, from: new Date(exStart).toISOString(), to: new Date(exStart + 85_000).toISOString() },
    })
  ).json();
  const exSnap = exFound.snaps[0]!;
  const exRep: PlayRep = await (
    await request.post(`${API}/v1/sessions/${exSession.id}/plays`, {
      headers: auth,
      data: { playId: exPlay.id, playVersion: exFound.playVersion, label: "A11y rep", snapAt: exSnap.snapAt, spot: null, dir: null, assignments: exSnap.suggestion?.assignments ?? [] },
    })
  ).json();
  expect(exRep.id).toBeTruthy();
  // P07-M02: a team, season, roster, a game with attendance, a note and a substitution.
  const tmTeam = await (await request.post(`${API}/v1/teams`, { headers: auth, data: { name: `A11y team ${Date.now()}`, level: "Varsity", synthetic: true } })).json();
  const tmSeason = await (await request.post(`${API}/v1/teams/${tmTeam.id}/seasons`, { headers: auth, data: { name: "Fall 2026", startsOn: "2026-08-10", endsOn: "2026-11-20" } })).json();
  const tmFill = await (await request.post(`${API}/v1/seasons/${tmSeason.id}/roster/synthetic`, { headers: auth, data: { count: 11 } })).json();
  const tmGame = await (await request.post(`${API}/v1/sessions`, { headers: auth, data: { name: "Week 1", synthetic: true, field, kind: "game", seasonId: tmSeason.id, opponent: "Synthetic Rivals" } })).json();
  // P07-M03: a synthetic venue with a football field calibrated from four corners (one 3 m off) and a soccer pitch.
  const vnVenue = await (await request.post(`${API}/v1/venues`, { headers: auth, data: { name: `A11y venue ${Date.now()}`, notes: "Fictional", synthetic: true } })).json();
  const vnField = await (await request.post(`${API}/v1/venues/${vnVenue.id}/fields`, { headers: auth, data: { name: "Main field", kind: "american_football" } })).json();
  await request.post(`${API}/v1/venues/${vnVenue.id}/fields`, { headers: auth, data: { name: "Pitch", kind: "soccer" } });
  const vnPoints = CORNERS.map((corner) => ({ corner, ...fieldToGeo({ ...cornerXY(corner, DEFAULT_SIZE.american_football), ...(corner === "C" ? { y: DEFAULT_SIZE.american_football.widthM + 3 } : {}) }, field), source: "synthetic", accuracyM: corner === "A" ? 2.5 : null }));
  expect((await request.put(`${API}/v1/fields/${vnField.id}/calibration`, { headers: auth, data: { method: "corners", points: vnPoints, expectedRevision: vnField.calibrationRevision } })).status()).toBe(200);
  const [tmA, tmB] = tmFill.roster as { athleteId: string }[];
  await request.put(`${API}/v1/sessions/${tmGame.id}/attendance/${tmA!.athleteId}`, { headers: auth, data: { status: "present" } });
  await request.put(`${API}/v1/sessions/${tmGame.id}/attendance/${tmB!.athleteId}`, { headers: auth, data: { status: "late" } });
  await request.post(`${API}/v1/sessions/${tmGame.id}/notes`, { headers: auth, data: { athleteId: tmA!.athleteId, body: "Synthetic note for the accessibility check." } });
  await request.post(`${API}/v1/sessions/${tmGame.id}/substitutions`, { headers: auth, data: { inAthleteId: tmA!.athleteId, outAthleteId: tmB!.athleteId } });
  // P07-M04: consent for three athletes, one device enrolled with an invitation, one join waiting on a session code.
  const tmRoster = tmFill.roster as { athleteId: string }[];
  for (const a of tmRoster.slice(0, 3)) {
    await request.post(`${API}/v1/roster-athletes/${a.athleteId}/consents`, { headers: auth, data: { givenBy: "parent_guardian", method: "synthetic", givenOn: "2026-08-01" } });
  }
  const enDevice = { clientKind: "browser", clientLabel: "iPhone · Safari", capabilities: { position: true, speed: true, heading: true, hr: false, battery: false }, expectedIntervalS: 1 };
  const enClaim = (code: string, extra: object) => request.post(`${API}/v1/enroll/claim`, { data: { code, identityConfirmed: true, disclosureVersion: TRACKING_DISCLOSURE.version, disclosureAcknowledged: true, device: enDevice, ...extra } });
  const enInvite = await (await request.post(`${API}/v1/sessions/${tmGame.id}/enrollments`, { headers: auth, data: { kind: "invite", athleteId: tmRoster[0]!.athleteId } })).json();
  expect((await enClaim(enInvite.code, {})).status()).toBe(201);
  const enCode = await (await request.post(`${API}/v1/sessions/${tmGame.id}/enrollments`, { headers: auth, data: { kind: "session_code", ttlMinutes: 60 } })).json();
  expect((await enClaim(enCode.code, { athleteId: tmRoster[1]!.athleteId })).status()).toBe(202);

  const pbReady = async (p: Page) => {
    await expect(p.locator('[data-testid="play-player"]:visible')).toHaveCount(22, { timeout: 20_000 });
  };

  const liveReady = async (p: Page) => {
    await expect.poll(() => p.getByTestId("athlete-dot").count(), { timeout: 20_000 }).toBeGreaterThanOrEqual(12);
  };
  screens = [
    { id: "home", path: "/", themed: false, ready: async (p) => { await expect(p.getByRole("heading", { name: "Kinetics" })).toBeVisible(); } },
    { id: "live", path: `/sessions/${live.id}`, themed: true, ready: liveReady },
    {
      id: "live-selected-speed",
      path: `/sessions/${live.id}`,
      themed: true,
      ready: async (p) => {
        await liveReady(p);
        await p.getByTestId("tower-row").first().getByRole("button").click();
        await p.getByTestId("athlete-detail").getByRole("button", { name: "Compare" }).click();
        await p.getByTestId("field-modes").getByRole("radio", { name: "Speed" }).click();
        await p.getByRole("radio", { name: "1 min" }).click();
        await p.getByRole("button", { name: "Zoom in" }).click();
      },
    },
    { id: "live-ended", path: `/sessions/${ended.id}`, themed: true, ready: async (p) => { await expect(p.getByTestId("athlete-dot").first()).toBeVisible({ timeout: 20_000 }); } },
    { id: "data", path: `/sessions/${live.id}/data`, themed: false, ready: async (p) => { await expect(p.getByRole("table")).toBeVisible({ timeout: 20_000 }); } },
    { id: "replay", path: `/sessions/${ended.id}/replay`, themed: true, ready: async (p) => { await expect(p.getByRole("button", { name: /Play/ })).toBeVisible({ timeout: 20_000 }); } },
    {
      id: "replay-charts",
      path: `/sessions/${ended.id}/replay`,
      themed: true,
      ready: async (p) => {
        await expect(p.getByTestId("athlete-dot").first()).toBeVisible({ timeout: 20_000 });
        await p.getByTestId("replay-slider").fill("8000");
        await p.getByTestId("range-start").click();
        await p.getByTestId("tower-row").first().getByRole("button").click();
        await p.getByTestId("athlete-detail").getByRole("button", { name: "Compare" }).click();
        await p.getByTestId("chart-table").locator("summary").click();
        await expect(p.getByTestId("chart-row")).toHaveCount(1);
      },
    },
    { id: "metrics", path: `/sessions/${ended.id}/metrics`, themed: true, ready: async (p) => { await expect(p.getByTestId("metrics-row")).toHaveCount(6, { timeout: 20_000 }); } },
    { id: "athletes", path: "/athletes", themed: false, ready: async (p) => { await expect(p.getByTestId("athlete-item").first()).toBeVisible({ timeout: 20_000 }); } },
    { id: "athlete", path: `/athletes/${few[0]!.athleteId}`, themed: true, ready: async (p) => { await expect(p.getByTestId("history-row").first()).toBeVisible({ timeout: 20_000 }); await expect(p.getByTestId("trend-chart")).toBeVisible(); } },
    { id: "team-report", path: `/sessions/${ended.id}/team`, themed: true, ready: async (p) => { await expect(p.getByTestId("group-row").first()).toBeVisible({ timeout: 20_000 }); } },
    { id: "team-trends", path: "/team", themed: true, ready: async (p) => { await expect(p.getByTestId("trend-section")).toBeVisible({ timeout: 20_000 }); } },
    { id: "observations", path: `/sessions/${ended.id}/observations`, themed: true, ready: async (p) => { await expect(p.getByTestId("checks")).toBeVisible({ timeout: 20_000 }); } },
    { id: "spatial", path: `/sessions/${spatial.id}/spatial?window=${spatialDrill.id}`, themed: true, ready: async (p) => { await expect(p.getByTestId("heat-cell").first()).toBeVisible({ timeout: 20_000 }); } },
    {
      id: "spatial-routes",
      path: `/sessions/${spatial.id}/spatial?window=${spatialDrill.id}&mode=routes&routes=${others[0]!.deviceId},${others[1]!.deviceId}`,
      themed: true,
      ready: async (p) => {
        await expect(p.getByTestId("route")).toHaveCount(2, { timeout: 20_000 });
        await p.getByTestId("spatial-limits").locator("summary").click();
      },
    },
    { id: "playbook", path: "/playbook", themed: true, ready: async (p) => { await expect(p.getByTestId("collection-list")).toBeVisible({ timeout: 20_000 }); } },
    { id: "playbook-collection", path: `/playbook/${pbCol.id}`, themed: true, ready: async (p) => { await expect(p.getByTestId("play-tile")).toHaveCount(1, { timeout: 20_000 }); } },
    {
      id: "playbook-field",
      path: `/playbook/plays/${pbPlay.id}`,
      themed: true,
      ready: async (p) => {
        await pbReady(p);
        await expect(p.getByTestId("lane")).toHaveCount(2);
        await p.locator('[data-testid="play-player"][data-label="Z"]:visible').focus();
        await p.keyboard.press("Enter");
        await expect(p.getByTestId("inspector-action")).toHaveCount(1);
        // Keyboard focus shows the player's hover explanation, which lives outside the landmarks; the check is of the screen.
        await p.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
      },
    },
    { id: "playbook-card", path: `/playbook/plays/${pbPlay.id}?view=card`, themed: true, ready: async (p) => { await pbReady(p); await expect(p.getByTestId("assign-row")).toHaveCount(22); } },
    { id: "plays-run", path: `/sessions/${exSession.id}/plays?play=${exPlay.id}`, themed: true, ready: async (p) => { await expect(p.locator('[data-testid="rep-link"]:visible')).toHaveCount(1, { timeout: 20_000 }); } },
    { id: "rep-view", path: `/sessions/${exSession.id}/plays/${exRep.id}`, themed: true, ready: async (p) => { await expect(p.locator('[data-testid="rep-row"]:visible')).toHaveCount(22, { timeout: 20_000 }); } },
    { id: "teams", path: "/teams", themed: false, ready: async (p) => { await expect(p.getByTestId("team-item").first()).toBeVisible({ timeout: 20_000 }); } },
    { id: "team", path: `/teams/${tmTeam.id}`, themed: false, ready: async (p) => { await expect(p.getByTestId("season-item")).toHaveCount(1, { timeout: 20_000 }); } },
    { id: "season", path: `/seasons/${tmSeason.id}`, themed: false, ready: async (p) => { await expect(p.getByTestId("roster-row")).toHaveCount(11, { timeout: 20_000 }); } },
    { id: "session-sheet", path: `/sessions/${tmGame.id}/sheet`, themed: false, ready: async (p) => { await expect(p.getByTestId("attendance-row")).toHaveCount(11, { timeout: 20_000 }); await expect(p.getByTestId("sub-item")).toHaveCount(1); } },
    { id: "enroll", path: `/sessions/${tmGame.id}/enroll`, themed: false, ready: async (p) => { await expect(p.getByTestId("enroll-athlete")).toHaveCount(11, { timeout: 20_000 }); await expect(p.getByTestId("enroll-device")).toHaveCount(1); } },
    { id: "venues", path: "/venues", themed: false, ready: async (p) => { await expect(p.getByTestId("venue-item").first()).toBeVisible({ timeout: 20_000 }); } },
    { id: "venue", path: `/venues/${vnVenue.id}`, themed: false, ready: async (p) => { await expect(p.getByTestId("field-row")).toHaveCount(2, { timeout: 20_000 }); } },
    { id: "field", path: `/fields/${vnField.id}`, themed: false, ready: async (p) => { await expect(p.getByTestId("residuals")).toHaveCount(1, { timeout: 20_000 }); await expect(p.getByTestId("corner-key")).toBeVisible(); } },
    { id: "lab", path: "/lab", themed: false, ready: async (p) => { await expect(p.getByRole("heading", { name: "Simulation Lab" })).toBeVisible(); } },
    { id: "account", path: "/account", themed: false, ready: async (p) => { await expect(p.getByTestId("password-form")).toBeVisible({ timeout: 20_000 }); } },
    // P08-M02: the athlete-app concepts, each walked to a screen that holds most of its parts.
    { id: "app-refined", path: "/athlete-app/refined", themed: true, ready: async (p) => {
      const ph = p.locator('[data-testid="aa-phone"]:visible');
      await p.locator('[data-testid="aa-controls"]:visible').getByRole("radio", { name: "Searching" }).click();
      await ph.getByTestId("aa-start-scan").click();
      await ph.getByTestId("aa-simulate-scan").click();
      await ph.getByTestId("aa-confirm-identity").click();
      await ph.getByTestId("aa-agree").click();
      await ph.getByTestId("aa-perm-continue").click();
      await ph.getByTestId("aa-ios-prompt").getByRole("button", { name: "Allow While Using App" }).click();
      await ph.getByTestId("aa-start-recording").click();
      await expect(ph.getByTestId("aa-state")).toContainText("Waiting for GPS");
      // The hover hint of the last control clicked is not part of the screen: rest the pointer on the phone's status bar.
      const box = await ph.boundingBox();
      if (box) await p.mouse.move(box.x + box.width / 2, box.y + 22);
      await p.keyboard.press("Escape");
    } },
    { id: "app-guided", path: "/athlete-app/guided", themed: true, ready: async (p) => {
      const ph = p.locator('[data-testid="aa-phone"]:visible');
      await ph.getByTestId("aa-start-scan").click();
      await ph.getByTestId("aa-simulate-scan").click();
      await ph.getByTestId("aa-confirm-identity").click();
      await expect(ph.getByTestId("aa-disclosure")).toBeVisible();
      await p.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
      // The hover hint of the last control clicked is not part of the screen: rest the pointer on the phone's status bar.
      const box = await ph.boundingBox();
      if (box) await p.mouse.move(box.x + box.width / 2, box.y + 22);
      await p.keyboard.press("Escape");
    } },
    { id: "app-pass", path: "/athlete-app/pass", themed: true, ready: async (p) => {
      const ph = p.locator('[data-testid="aa-phone"]:visible');
      await ph.getByTestId("aa-start-type").click();
      await ph.getByTestId("aa-code-continue").click();
      await expect(ph.getByTestId("aa-pass")).toBeVisible();
      await p.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
      // The hover hint of the last control clicked is not part of the screen: rest the pointer on the phone's status bar.
      const box = await ph.boundingBox();
      if (box) await p.mouse.move(box.x + box.width / 2, box.y + 22);
      await p.keyboard.press("Escape");
    } },
    { id: "app-glance", path: "/athlete-app/glance", themed: true, ready: async (p) => {
      const ph = p.locator('[data-testid="aa-phone"]:visible');
      await ph.getByTestId("aa-start-scan").click();
      await ph.getByTestId("aa-simulate-scan").click();
      await ph.getByTestId("aa-confirm-identity").click();
      await ph.getByTestId("aa-next-card").click();
      await ph.getByTestId("aa-next-card").click();
      await ph.getByTestId("aa-agree").click();
      await ph.getByTestId("aa-perm-continue").click();
      await ph.getByTestId("aa-ios-prompt").getByRole("button", { name: "Allow While Using App" }).click();
      await ph.getByTestId("aa-start-recording").click();
      await p.locator('[data-testid="aa-controls"]:visible').getByRole("radio", { name: "Offline" }).click();
      await p.locator('[data-testid="aa-plus-minute"]:visible').click();
      await expect(ph.getByTestId("aa-state")).toContainText("on phone");
      await p.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
      // The hover hint of the last control clicked is not part of the screen: rest the pointer on the phone's status bar.
      const box = await ph.boundingBox();
      if (box) await p.mouse.move(box.x + box.width / 2, box.y + 22);
      await p.keyboard.press("Escape");
    } },
    { id: "admin", path: "/admin", themed: false, ready: async (p) => { await expect(p.getByTestId("audit-row").first()).toBeVisible({ timeout: 20_000 }); await expect(p.getByTestId("token-row").first()).toBeVisible(); } },
  ];
  });

  // #277: each form factor runs as its own reported test case, flushing results after every screen and attaching
  // partial progress (including any unfinished screen on timeout) in finally.
  const only = process.env.A11Y_ONLY;
  for (const ff of FORM_FACTORS) {
    test(`accessibility and layout at ${ff.id} (${ff.width}×${ff.height})`, async ({ browser }, testInfo) => {
      test.setTimeout(360_000);
      const problems: string[] = [];
      const report: unknown[] = [];
      const completed: string[] = [];
      let currentScreen: string | null = null;
      const ctx = await browser.newContext({ viewport: { width: ff.width, height: ff.height }, hasTouch: ff.touch, reducedMotion: "reduce" });
      const page = await ctx.newPage();
      const errors: string[] = [];
      page.on("pageerror", (e) => errors.push(String(e)));
      const flush = () => {
        if (!OUT) return;
        writeFileSync(join(OUT, `results-${ff.id}.json`), JSON.stringify({ formFactor: ff.id, completed, unfinished: currentScreen, problems, report }, null, 2));
        writeFileSync(join(OUT, "results.json"), JSON.stringify({ problems: [...combinedProblems, ...problems], report: [...combinedReport, ...report] }, null, 2));
      };
      try {
        for (const s of screens.filter((x) => !only || x.id.startsWith(only))) {
          for (const theme of s.themed ? THEMES : (["light"] as const)) {
            const name = `${s.id}-${ff.id}-${theme}`;
            currentScreen = name;
            await page.goto(`${s.path}${s.themed ? `${s.path.includes("?") ? "&" : "?"}theme=${theme}` : ""}`);
            await s.ready(page);
            await page.waitForTimeout(400);
            const axe = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa", "best-practice"]).analyze();
            const m = await measure(page);
            for (const v of axe.violations) problems.push(`${name}: axe ${v.id} (${v.impact}) ×${v.nodes.length}: ${v.nodes[0]?.target.join(" ")}`);
            if (ff.touch) for (const t of m.small) problems.push(`${name}: target under 44 px: ${t}`);
            if (m.overflowX > 0) problems.push(`${name}: page scrolls sideways by ${m.overflowX} px (${m.wide.join("; ")})`);
            if (m.animations > 0) problems.push(`${name}: ${m.animations} animation(s) running with reduced motion`);
            for (const e of errors.splice(0)) problems.push(`${name}: page error ${e}`);
            report.push({ name, axe: axe.violations.map((v) => ({ id: v.id, impact: v.impact, nodes: v.nodes.map((n) => n.target.join(" ")) })), ...m });
            completed.push(name);
            if (OUT) await page.screenshot({ path: join(OUT, "shots", `${name}.png`), fullPage: true });
            currentScreen = null;
            flush();
          }
        }
        combinedProblems.push(...problems);
        combinedReport.push(...report);
      } finally {
        flush();
        await testInfo.attach(`a11y-${ff.id}-results.json`, {
          body: Buffer.from(JSON.stringify({ formFactor: ff.id, completed, unfinished: currentScreen, problems, report }, null, 2)),
          contentType: "application/json",
        });
        await ctx.close();
      }
      expect(problems).toEqual([]);
    });
  }
});

test("signed-out pages (sign-in, first-run setup, device enrollment) pass the same checks at every form factor", async ({ browser, request }) => {
  const problems: string[] = [];
  // P07-M04: a session code for a synthetic session without a season (participants give their name).
  const enSession = await (await request.post(`${API}/v1/sessions`, { headers: { authorization: `Bearer ${token()}` }, data: { name: `A11y enroll ${Date.now()}`, synthetic: true, field: SYNTHETIC_DEMO_FIELD } })).json();
  const enCode = (await (await request.post(`${API}/v1/sessions/${enSession.id}/enrollments`, { headers: { authorization: `Bearer ${token()}` }, data: { kind: "session_code", ttlMinutes: 60 } })).json()).code as string;
  if (OUT) mkdirSync(join(OUT, "shots"), { recursive: true });
  for (const ff of FORM_FACTORS) {
    const ctx = await browser.newContext({ storageState: { cookies: [], origins: [] }, viewport: { width: ff.width, height: ff.height }, hasTouch: ff.touch, reducedMotion: "reduce" });
    const page = await ctx.newPage();
    for (const s of [
      { id: "signin", path: "/signin?next=%2Fplaybook", ready: async () => { await expect(page.getByTestId("signin-form")).toBeVisible(); } },
      { id: "signin-error", path: "/signin", ready: async () => {
        await page.getByLabel("Username").fill("nobody-here");
        await page.getByLabel("Password").fill("not a password anyone uses");
        await page.getByTestId("signin-submit").click();
        await expect(page.getByRole("alert").filter({ hasText: /./ })).toBeVisible();
      } },
      { id: "setup", path: "/setup", ready: async () => { await expect(page.getByRole("heading").first()).toBeVisible(); } },
      { id: "enroll-code", path: "/enroll", ready: async () => { await expect(page.getByLabel("Code from your coach")).toBeVisible(); } },
      { id: "enroll-review", path: `/enroll?check=review#${enCode}`, ready: async () => { await expect(page.getByTestId("enroll-disclosure")).toBeVisible(); } },
    ]) {
      const name = `${s.id}-${ff.id}`;
      await page.goto(s.path);
      await s.ready();
      await page.waitForTimeout(300);
      const axe = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa", "best-practice"]).analyze();
      const m = await measure(page);
      for (const v of axe.violations) problems.push(`${name}: axe ${v.id} (${v.impact}) ×${v.nodes.length}: ${v.nodes[0]?.target.join(" ")}`);
      if (ff.touch) for (const t of m.small) problems.push(`${name}: target under 44 px: ${t}`);
      if (m.overflowX > 0) problems.push(`${name}: page scrolls sideways by ${m.overflowX} px (${m.wide.join("; ")})`);
      if (OUT) await page.screenshot({ path: join(OUT, "shots", `${name}-light.png`), fullPage: true });
    }
    await ctx.close();
  }
  expect(problems).toEqual([]);
});

test("keyboard and touch efficiency: one tab stop per option group, arrow keys choose; a phone tap reaches a marker within 22 px", async ({ browser }) => {
  test.setTimeout(120_000);
  const field = SYNTHETIC_DEMO_FIELD;
  // Phone-class devices: no heart rate, so "Heart rate" is unavailable and arrow keys must skip it.
  const roster = buildRoster(14, field, 2, "none", { scenario: "passing", seed: 7, profile: "phone-gnss" });
  const session = await createSyntheticSession(target, { field, hz: 2, name: `A11y keys ${Date.now()}`, roster });
  runPhantomSquad({ target, sessionId: session.id, roster, field, hz: 2, count: 160 }).catch(() => {});

  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  const page = await ctx.newPage();
  await page.goto(`/sessions/${session.id}`);
  await expect(page.getByTestId("athlete-dot")).toHaveCount(14, { timeout: 20_000 });

  // ---- Radio groups: one tab stop (the chosen option); arrows move and choose, skipping unavailable options ----
  const modes = page.getByTestId("field-modes");
  await expect(modes.locator('[role="radio"][tabindex="0"]')).toHaveCount(1);
  await modes.getByRole("radio", { name: "Positions" }).focus();
  await page.keyboard.press("ArrowRight");
  await expect(modes.getByRole("radio", { name: "Speed" })).toHaveAttribute("aria-checked", "true");
  await expect(modes.getByRole("radio", { name: "Speed" })).toBeFocused();
  await page.keyboard.press("ArrowRight"); // Heart rate is unavailable: skipped
  await expect(modes.getByRole("radio", { name: "Coverage" })).toHaveAttribute("aria-checked", "true");
  await page.keyboard.press("Home");
  await expect(modes.getByRole("radio", { name: "Positions" })).toHaveAttribute("aria-checked", "true");
  await page.keyboard.press("ArrowLeft"); // wraps to the last available option
  await expect(modes.getByRole("radio", { name: "Positions" })).toHaveAttribute("aria-checked", "false");
  await page.keyboard.press("Home");
  // Tab leaves the group in one press.
  await page.keyboard.press("Tab");
  expect(await page.evaluate(() => document.activeElement?.closest('[data-testid="field-modes"]') === null)).toBe(true);

  // ---- A phone tap 15 px away from a small marker still selects it (the nearest athlete within 22 px) ----
  const dots = page.getByTestId("athlete-dot");
  const boxes = await dots.evaluateAll((els) => els.map((e) => { const r = e.querySelectorAll("circle")[1]!.getBoundingClientRect(); return { id: e.getAttribute("data-device")!, marker: e.textContent?.match(/\d+/)?.[0] ?? "", x: r.x + r.width / 2, y: r.y + r.height / 2, r: r.width / 2 }; }));
  // A point 15 px from one marker that is clearly nearer to it than to any other (by at least 6 px).
  let tap: { x: number; y: number; marker: string; r: number } | null = null;
  for (const m of boxes)
    for (let i = 0; i < 16 && !tap; i++) {
      const x = m.x + 15 * Math.cos((i * Math.PI) / 8);
      const y = m.y + 15 * Math.sin((i * Math.PI) / 8);
      const others = Math.min(...boxes.filter((o) => o !== m).map((o) => Math.hypot(o.x - x, o.y - y)));
      if (others >= 21) tap = { x, y, marker: m.marker, r: m.r };
    }
  expect(tap).not.toBeNull();
  expect(tap!.r).toBeLessThan(15); // the drawn marker is smaller than the reach on a phone: the tap misses it
  await page.touchscreen.tap(tap!.x, tap!.y);
  await expect(page.getByTestId("athlete-detail")).toHaveAttribute("aria-label", `Athlete #${tap!.marker}`);
  await ctx.close();
});

test("the longest valid values stay inside the page at every form factor: account, administration, first-run setup and teams (#99, #121)", async ({ browser, request }) => {
  test.setTimeout(240_000);
  const stamp = Date.now().toString(36);
  /** An unbroken value of exactly `n` characters (the hardest case for wrapping). */
  const long = (prefix: string, n: number) => (prefix + "W".repeat(n)).slice(0, n);
  const auth = { authorization: `Bearer ${token()}` };
  const post = async (path: string, data: unknown) => {
    const r = await request.post(`${API}${path}`, { headers: auth, data });
    expect(r.status(), path).toBe(201);
    return r.json();
  };
  // Teams: synthetic records at the maximum lengths, a game with a 500-character note and a substitution.
  const team = await post("/v1/teams", { name: long(`LongTeam${stamp}`, 80), level: "Varsity", synthetic: true });
  const season = await post(`/v1/teams/${team.id}/seasons`, { name: long(`Season${stamp}`, 40), startsOn: "2026-08-10", endsOn: null });
  const athlete = await post(`/v1/seasons/${season.id}/roster`, { schoolRef: long(`L${stamp}`, 32), displayName: long("Athlete", 60), jersey: "88", positions: ["WR"] });
  await post(`/v1/seasons/${season.id}/roster`, { schoolRef: `L2${stamp}`, displayName: "Synthetic Short", jersey: "1" });
  const game = await post("/v1/sessions", { name: long(`Game${stamp}`, 120), synthetic: true, field: SYNTHETIC_DEMO_FIELD, kind: "game", seasonId: season.id, opponent: long("Rivals", 80) });
  await post(`/v1/sessions/${game.id}/notes`, { athleteId: athlete.athleteId, body: long("Note", 500) });
  await post(`/v1/sessions/${game.id}/substitutions`, { inAthleteId: athlete.athleteId });

  // Account and administration: the signed-in identity and lists at their maximum lengths (mocked reads; changes go nowhere).
  const me = { id: "acc_long", username: long("u", 40), displayName: long("Name", 80), role: "admin", organization: { id: "org_long", name: long("Organization", 100) }, via: "session" };
  const accounts = [
    { id: "acc_long", username: me.username, displayName: me.displayName, role: "admin", disabled: false, createdAt: "2026-12-14T00:00:00Z" },
    { id: "acc_long2", username: long("v", 40), displayName: long("Other", 80), role: "viewer", disabled: true, createdAt: "2026-12-14T00:00:00Z" },
  ];
  const tokens = {
    tokens: [{ id: "tok_long", name: long("Token", 80), role: "coach", effectiveRole: "coach", ownerDisabled: false, hint: "abcd", account: { username: me.username }, createdAt: "2026-12-14T00:00:00Z", expiresAt: null, lastUsedAt: null, revokedAt: null, state: "active" }],
    next: null,
    counts: { active: 1, expired: 0, revoked: 0 },
  };
  const problems: string[] = [];
  for (const ff of FORM_FACTORS) {
    const ctx = await browser.newContext({ viewport: { width: ff.width, height: ff.height }, hasTouch: ff.touch, reducedMotion: "reduce" });
    const page = await ctx.newPage();
    const check = async (name: string) => {
      await page.waitForTimeout(300);
      const m = await measure(page);
      if (m.overflowX > 0) problems.push(`${name}-${ff.id}: page scrolls sideways by ${m.overflowX} px (${m.wide.join("; ")})`);
    };
    for (const s of [
      { id: "teams", path: "/teams", ready: async () => { await expect(page.getByTestId("team-item").filter({ hasText: `LongTeam${stamp}` })).toBeVisible({ timeout: 20_000 }); } },
      { id: "team", path: `/teams/${team.id}`, ready: async () => { await expect(page.getByTestId("season-item")).toHaveCount(1, { timeout: 20_000 }); } },
      { id: "season", path: `/seasons/${season.id}`, ready: async () => {
        await expect(page.getByTestId("roster-row")).toHaveCount(2, { timeout: 20_000 });
        await page.getByTestId("roster-row").filter({ hasText: "Athlete" }).getByRole("button", { name: "Edit" }).click(); // the expanded editor
        await expect(page.getByLabel("Jersey number")).toBeVisible();
      } },
      { id: "session-sheet", path: `/sessions/${game.id}/sheet`, ready: async () => { await expect(page.getByTestId("note-item")).toHaveCount(1, { timeout: 20_000 }); await expect(page.getByTestId("sub-item")).toHaveCount(1); } },
    ]) {
      await page.goto(s.path);
      await s.ready();
      await check(s.id);
    }
    await page.route("**/v1/auth/status", (r) => r.fulfill({ json: { setupRequired: false, account: me } }));
    await page.route("**/v1/admin/accounts", (r) => (r.request().method() === "GET" ? r.fulfill({ json: { accounts } }) : r.fulfill({ status: 503, body: "" })));
    await page.route("**/v1/admin/tokens?*", (r) => r.fulfill({ json: tokens }));
    await page.goto("/account");
    await expect(page.getByTestId("me-name")).toBeVisible();
    await check("account");
    await page.goto("/admin");
    await expect(page.getByTestId("account-row")).toHaveCount(2);
    await expect(page.getByTestId("token-row")).toHaveCount(1);
    await page.getByTestId("account-row").first().getByTestId("account-reset").click(); // the expanded password form
    await page.getByTestId("new-token").getByLabel("Name", { exact: true }).fill(long("Token", 80));
    await check("admin");
    await ctx.close();

    // The real pre-setup form (a mocked "setup required" status), filled with the longest values.
    const fresh = await browser.newContext({ storageState: { cookies: [], origins: [] }, viewport: { width: ff.width, height: ff.height }, hasTouch: ff.touch, reducedMotion: "reduce" });
    const sp = await fresh.newPage();
    await sp.route("**/v1/auth/status", (r) => r.fulfill({ json: { setupRequired: true, account: null } }));
    await sp.goto("/setup");
    await expect(sp.getByTestId("setup-form")).toBeVisible();
    await sp.getByLabel("Organization name").fill(long("Organization", 100));
    await sp.getByLabel("Your name").fill(long("Name", 80));
    await sp.getByLabel("Username").fill(long("u", 40));
    await sp.waitForTimeout(300);
    const m = await measure(sp);
    if (m.overflowX > 0) problems.push(`setup-${ff.id}: page scrolls sideways by ${m.overflowX} px (${m.wide.join("; ")})`);
    await fresh.close();
  }
  expect(problems).toEqual([]);
});

test("the longest valid venue, note and field names stay inside the page at every form factor, alone and together (#143)", async ({ browser, request }) => {
  test.setTimeout(300_000);
  const stamp = Date.now().toString(36);
  /** An unbroken value of exactly `n` characters (the hardest case for wrapping). */
  const long = (prefix: string, n: number) => (prefix + "W".repeat(n)).slice(0, n);
  const auth = { authorization: `Bearer ${token()}` };
  const field = SYNTHETIC_DEMO_FIELD;
  const points = CORNERS.map((corner) => ({ corner, ...fieldToGeo(cornerXY(corner, DEFAULT_SIZE.american_football), field), source: "synthetic", accuracyM: null }));
  // Synthetic venues: each maximum-length value alone, and all of them together (80-character venue, 300-character note, 60-character field).
  const cases = [
    { id: "together", name: long(`Together${stamp}`, 80), notes: long("Note", 300), field: long(`Field${stamp}`, 60) },
    { id: "name", name: long(`NameOnly${stamp}`, 80), notes: null, field: "Main field" },
    { id: "notes", name: `Notes only ${stamp}`, notes: long("Note", 300), field: "Main field" },
    { id: "field", name: `Field only ${stamp}`, notes: null, field: long(`FieldOnly${stamp}`, 60) },
  ];
  const made: { id: string; venue: string; field: string }[] = [];
  for (const c of cases) {
    const v = await request.post(`${API}/v1/venues`, { headers: auth, data: { name: c.name, notes: c.notes, synthetic: true } });
    expect(v.status()).toBe(201);
    const venue = await v.json();
    const f = await (await request.post(`${API}/v1/venues/${venue.id}/fields`, { headers: auth, data: { name: c.field, kind: "american_football" } })).json();
    expect((await request.put(`${API}/v1/fields/${f.id}/calibration`, { headers: auth, data: { method: "corners", points, expectedRevision: f.calibrationRevision } })).status()).toBe(200);
    made.push({ id: c.id, venue: venue.id, field: f.id });
  }
  const problems: string[] = [];
  for (const ff of FORM_FACTORS) {
    const ctx = await browser.newContext({ viewport: { width: ff.width, height: ff.height }, hasTouch: ff.touch, reducedMotion: "reduce" });
    const page = await ctx.newPage();
    const check = async (name: string) => {
      await page.waitForTimeout(300);
      const m = await measure(page);
      if (m.overflowX > 0) problems.push(`${name}-${ff.id}: page scrolls sideways by ${m.overflowX} px (${m.wide.join("; ")})`);
      if (m.small.length) problems.push(`${name}-${ff.id}: small targets ${m.small.join("; ")}`);
    };
    await page.goto("/venues");
    await expect(page.getByTestId("venue-item").filter({ hasText: `Together${stamp}` })).toBeVisible({ timeout: 20_000 });
    await check("venues");
    for (const m of made) {
      await page.goto(`/venues/${m.venue}`);
      await expect(page.getByTestId("field-row")).toHaveCount(1, { timeout: 20_000 });
      await check(`venue-${m.id}`);
      // Every action is reachable: the field link, the add-field form and the venue's own controls are inside the viewport's width.
      for (const name of ["Add field", "Rename or edit notes", "Delete venue"]) {
        const box = await page.getByRole("button", { name }).boundingBox();
        if (box && box.x + box.width > ff.width + 1) problems.push(`venue-${m.id}-${ff.id}: "${name}" is outside the page`);
      }
      await page.goto(`/fields/${m.field}`);
      await expect(page.getByTestId("residuals")).toHaveCount(1, { timeout: 20_000 });
      await check(`field-${m.id}`);
      const save = await page.getByRole("button", { name: "Save calibration" }).boundingBox();
      if (save && save.x + save.width > ff.width + 1) problems.push(`field-${m.id}-${ff.id}: "Save calibration" is outside the page`);
    }
    await ctx.close();
  }
  expect(problems).toEqual([]);
});
