import { apiTarget, expect, test, token } from "./auth";
import { SYNTHETIC_DEMO_FIELD } from "@kinetics/field";
import { buildRoster, createSyntheticSession, runPhantomSquad, type MotionState } from "@kinetics/simulator";
import { API_PORT } from "../playwright.config";

/**
 * P05-M04: explainable observations from documented rules, each with its measurements and a link to
 * where they can be seen. Synthetic motion with a known answer: one athlete's sprint peaks fall across
 * a drill, another's stay level, and a third device never sends anything.
 */
const API = `http://127.0.0.1:${API_PORT}`;
const target = apiTarget(API);
const headers = { get authorization() { return `Bearer ${token()}`; } }; // read when used, after setup
const field = SYNTHETIC_DEMO_FIELD;

/** Back and forth along the field at `speed(t)`, with the speed reported as the device's own. */
function course(speed: (t: number) => number): (t: number) => MotionState {
  return (t) => {
    let d = 0;
    for (let s = 0; s < t; s += 0.05) d += speed(s) * Math.min(0.05, t - s);
    const lap = d % 160;
    const forward = lap < 80;
    return { x: 15 + (forward ? lap : 160 - lap), y: 25, speed: speed(t), heading: forward ? 90 : 270 };
  };
}
/** Four 3 s sprints, one every 9 s from t = 2 s, at these peaks; 1.5 m/s in between. */
const sprinting = (peaks: number[]) => (t: number) => {
  const i = Math.floor((t - 2) / 9);
  return t >= 2 && i < peaks.length && (t - 2) % 9 < 3 ? peaks[i]! : 1.5;
};

test("observations: sprint peaks falling across a drill, a silent device, evidence and links", async ({ page, request }) => {
  test.setTimeout(150_000);
  const stamp = Date.now();
  const roster = buildRoster(3, field, 10, "none", { scenario: "conditioning", seed: 4, profile: "vest-gnss-10hz" }).map((r, k) => ({ ...r, athleteId: `e2e-obs-${stamp}-${k + 1}` }));
  const s = await createSyntheticSession(target, { field, hz: 10, name: `E2E observations ${stamp}`, roster });
  const t0 = Date.now();
  // 41 s of 10 Hz data in real time; the third device sends nothing.
  await Promise.all([
    runPhantomSquad({ target, sessionId: s.id, roster: [roster[0]!], field, hz: 10, count: 410, motion: course(sprinting([8.6, 8.5, 7.6, 7.5])) }),
    runPhantomSquad({ target, sessionId: s.id, roster: [roster[1]!], field, hz: 10, count: 410, motion: course(sprinting([8.0, 8.1, 8.0, 8.1])) }),
  ]);
  const ev = (kind: string, t: number) => request.post(`${API}/v1/sessions/${s.id}/events`, { headers, data: { kind, label: "Flying 20s", t: new Date(t).toISOString() } });
  expect((await ev("drill_start", t0)).ok()).toBe(true);
  expect((await ev("drill_end", t0 + 40_000)).ok()).toBe(true);
  expect((await request.post(`${API}/v1/sessions/${s.id}/end`, { headers })).ok()).toBe(true);

  // The API: the rules, what fired and what was checked.
  const api = await (await request.get(`${API}/v1/sessions/${s.id}/observations`)).json();
  expect(api.version).toBe("p05-m04");
  const fired = api.observations.map((o: { rule: string; subject: { athleteId: string } | null }) => `${o.rule}:${o.subject?.athleteId ?? "group"}`);
  expect(fired).toContain(`sprint.peak_decline:${roster[0]!.athleteId}`);
  expect(fired).not.toContain(`sprint.peak_decline:${roster[1]!.athleteId}`);
  expect(fired).toContain(`data.none:${roster[2]!.athleteId}`);
  const sprintCheck = api.checks.find((c: { rule: string }) => c.rule === "sprint.peak_decline");
  expect(sprintCheck).toMatchObject({ checked: 2, fired: 1, notChecked: [{ reason: "no_movement_data", count: 1 }] });

  // The page.
  await page.setViewportSize({ width: 1366, height: 900 });
  await page.goto(`/sessions/${s.id}/observations`);
  const view = page.getByTestId("observations-view");
  await expect(view.getByText("SYNTHETIC DATA").first()).toBeVisible();
  const decline = view.locator('[data-testid="rule-group"][data-rule="sprint.peak_decline"]');
  await expect(decline.getByTestId("observation")).toHaveCount(1);
  await expect(decline.getByTestId("observation-text")).toContainText("Flying 20s");
  await expect(decline.getByTestId("observation-text")).toContainText("4 sprints");
  await expect(decline.getByTestId("sprint-peaks")).toBeVisible();
  // The measurements it rests on: every sprint's peak, in mph.
  await decline.getByText("Measurements").click();
  await expect(decline.getByTestId("evidence").locator("tr")).toHaveCount(9);
  await expect(decline.getByTestId("evidence")).toContainText("Sprint 4 peak");
  // Data rule: the silent device, with its coverage of 0 %.
  const none = view.locator('[data-testid="rule-group"][data-rule="data.none"]');
  await expect(none.getByTestId("observation")).toHaveCount(1);
  await expect(none.getByTestId("evidence-cell").first()).toHaveText("0 %");
  // What was checked, with reasons.
  await expect(view.locator('[data-testid="check-row"][data-rule="sprint.peak_decline"]')).toContainText("no movement data (1)");
  // The link to the supporting data opens that athlete's timeline for this session.
  await decline.getByRole("link", { name: "Timeline" }).click();
  await expect(page).toHaveURL(new RegExp(`/athletes/${roster[0]!.athleteId}\\?session=${s.id}`));
  await expect(page.getByTestId("timeline-section")).toContainText("E2E observations");
  // The metrics link opens the drill window.
  await page.goto(`/sessions/${s.id}/observations`);
  await page.locator('[data-testid="rule-group"][data-rule="sprint.peak_decline"]').getByRole("link", { name: "Metrics for this window" }).click();
  await expect(page.getByTestId("metrics-summary")).toContainText("Drill: Flying 20s");
  // Reached from the live view.
  await page.goto(`/sessions/${s.id}`);
  await page.getByRole("link", { name: "Observations" }).click();
  await expect(page).toHaveURL(new RegExp(`/sessions/${s.id}/observations`));
});
