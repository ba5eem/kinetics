import { apiTarget, expect, test, token } from "./auth";
import { SYNTHETIC_DEMO_FIELD } from "@kinetics/field";
import type { SessionDevice, SessionEvent } from "@kinetics/telemetry";
import { buildRoster, createSyntheticSession, postSessionEvent, runPhantomSquad } from "@kinetics/simulator";
import { API_PORT } from "../playwright.config";

/**
 * P04-M01: the production live coaching view, driven by the real pipeline
 * (phantoms → ingestion API → PostgreSQL → WebSocket → browser).
 */

const API = `http://127.0.0.1:${API_PORT}`;
const target = apiTarget(API);
const field = SYNTHETIC_DEMO_FIELD;

test("live view: teams, direction, drill, inspection, filters, comparison, event marking, stale vs live", async ({ page, request }) => {
  test.setTimeout(90_000);
  // 7-on-7: 14 synthetic athletes on two sides (Offense / Defense) with playing positions; 5 Hz.
  const roster = buildRoster(14, field, 5, "none", { scenario: "passing", seed: 4 });
  const session = await createSyntheticSession(target, { field, hz: 5, name: `E2E live ${Date.now()}`, roster });
  await postSessionEvent(target, session.id, { kind: "drill_start", label: "7-on-7 passing (synthetic)", source: "simulator" });
  const devices = ((await (await request.get(`${API}/v1/sessions/${session.id}`)).json()) as { devices: SessionDevice[] }).devices;
  const qb = devices.find((d) => d.playingPosition === "QB")!;
  const cb = devices.filter((d) => d.playingPosition === "CB");
  expect(qb.team).toBe("Offense");

  await page.goto(`/sessions/${session.id}`);
  const view = page.getByTestId("live-view");
  await expect(view.getByTestId("drill-info")).toContainText("7-on-7 passing (synthetic)");
  await expect(view.getByTestId("event")).toHaveCount(1);

  // 12 s of movement. Everything below while the phantoms are live.
  const run = runPhantomSquad({ target, sessionId: session.id, roster, field, hz: 5, count: 60 });
  const dots = view.getByTestId("athlete-dot");
  await expect(dots).toHaveCount(14, { timeout: 10_000 });
  await expect(view.getByTestId("tower-row")).toHaveCount(14);
  await expect(view.getByTestId("attention-strip")).toContainText("All 14 athletes live");

  // Team membership: two marker styles, named in the legend; positions in the roster.
  await expect(view.getByTestId("field-legend")).toContainText("Defense");
  await expect(view.getByTestId("field-legend")).toContainText("Offense");
  await expect(view.locator('[data-testid=athlete-dot][data-team-style="light"]')).toHaveCount(7);
  await expect(view.locator(`[data-testid=tower-row][data-device="${qb.deviceId}"]`)).toContainText("QB");
  // Movement direction: drawn from the devices' reported headings while they move.
  await expect(view.getByTestId("direction").first()).toBeAttached({ timeout: 10_000 });

  // Inspection: the quarterback's detail.
  await view.getByRole("button", { name: new RegExp(`^#${qb.marker} `) }).click();
  const detail = view.getByTestId("athlete-detail");
  await expect(detail).toContainText(`#${qb.marker}`);
  await expect(detail.getByTestId("detail-group")).toHaveText("Offense · QB");
  await expect(detail.getByTestId("detail-status")).toContainText("live");
  await expect(detail.getByTestId("detail-counters")).toContainText(/\d+ stored · \d+ late · \d+ repeats/);
  await expect(detail.getByTestId("detail-direction")).toHaveText(/^(\d+° [NESW]{1,2}|— standing or slow|— no reading)$/);
  await expect(view.getByTestId("selected-plate")).toContainText(`#${qb.marker}`);
  // Accuracy: the selected athlete's ring, then everyone's.
  await expect(view.getByTestId("accuracy-ring")).toHaveCount(1);
  await view.getByRole("radio", { name: "Accuracy: all" }).click();
  await expect.poll(() => view.getByTestId("accuracy-ring").count()).toBeGreaterThan(1);

  // Group filtering: by team, by position, then everyone again. Others are dimmed on the field.
  const filter = view.getByTestId("group-filter");
  await filter.getByRole("radio", { name: "Defense" }).click();
  await expect(view.getByTestId("tower-row")).toHaveCount(7);
  await expect(view.getByTestId("roster-filter-note")).toContainText("Showing 7 of 14 · Defense");
  await expect(view.locator('[data-testid=athlete-dot][data-dim="true"]')).toHaveCount(7);
  await filter.getByLabel("Position").selectOption("CB");
  await expect(view.getByTestId("tower-row")).toHaveCount(cb.length);
  await expect(view.getByTestId("roster-filter-note")).toContainText("Defense · CB");
  await view.getByRole("button", { name: "Show everyone" }).click();
  await expect(view.getByTestId("tower-row")).toHaveCount(14);
  await expect(view.locator('[data-testid=athlete-dot][data-dim="true"]')).toHaveCount(0);

  // Comparison: the QB and a corner, side by side on shared scales; then remove one.
  await detail.getByRole("button", { name: "Compare" }).click();
  await view.getByRole("button", { name: new RegExp(`^#${cb[0]!.marker} `) }).click();
  await expect(detail).toContainText(`#${cb[0]!.marker}`);
  await detail.getByRole("button", { name: "Compare" }).click();
  const rows = view.getByTestId("compare-row");
  await expect(rows).toHaveCount(2);
  await expect(rows.nth(0)).toContainText(`#${qb.marker}`);
  await expect(rows.nth(1)).toContainText(`#${cb[0]!.marker}`);
  await expect(view.getByTestId("comparison")).toContainText("not a ranking");
  await view.getByRole("button", { name: `Remove #${qb.marker} from the comparison` }).click();
  await expect(rows).toHaveCount(1);

  // Event marking: a mark about the selected corner, then the coach ends the drill and starts another.
  await detail.getByRole("button", { name: `Mark #${cb[0]!.marker}` }).click();
  await expect(view.getByLabel("Note for the mark (optional)")).toBeFocused();
  await page.keyboard.type("Good break on the ball");
  await view.getByRole("button", { name: "Mark moment" }).click();
  await expect(view.getByTestId("event").first()).toContainText(`Marked: Good break on the ball · #${cb[0]!.marker}`);
  await view.getByRole("button", { name: "End drill" }).click();
  await expect(view.getByTestId("drill-info")).toHaveText("No drill running");
  await view.getByLabel("Drill name").fill("Team period");
  await view.getByRole("button", { name: "Start drill" }).click();
  await expect(view.getByTestId("drill-info")).toContainText("Team period");
  await expect(view.getByTestId("event")).toHaveCount(4);

  // Stored through the API, on the data timeline, from the coach.
  const events = ((await (await request.get(`${API}/v1/sessions/${session.id}/events`)).json()) as { events: SessionEvent[] }).events;
  const mark = events.find((e) => e.kind === "mark")!;
  expect(mark).toMatchObject({ label: "Good break on the ball", deviceId: cb[0]!.deviceId, source: "coach" });
  expect(events.map((e) => e.kind)).toEqual(["drill_start", "mark", "drill_end", "drill_start"]);
  const lastSample = Date.now();
  expect(Date.parse(mark.t)).toBeLessThanOrEqual(lastSample);

  // Stale vs live: when the phantoms stop, every marker turns to "last known" (hollow, no direction).
  await run;
  await expect(view.getByTestId("attention-strip")).toContainText("Needs attention · 14", { timeout: 15_000 });
  await expect(view.locator('[data-testid=athlete-dot][data-state="live"]')).toHaveCount(0);
  await expect(view.getByTestId("direction")).toHaveCount(0);
  await expect(detail.getByTestId("detail-status")).toContainText(/stale|offline/);
  await expect(detail.getByTestId("detail-direction")).toHaveText("— not live");

  // After the session ends nothing more can be recorded.
  await request.post(`${API}/v1/sessions/${session.id}/end`, { headers: { authorization: `Bearer ${token()}` } });
  await expect(view.getByTestId("session-clock")).toContainText("ENDED");
  await expect(view.getByRole("button", { name: "Mark moment" })).toBeDisabled();
  await expect(view.getByTestId("session-log")).toContainText("The session has ended");
});

test("a viewer cut off from the live stream sees last known data until a fresh snapshot (#8)", async ({ page }) => {
  test.setTimeout(120_000);
  const roster = buildRoster(3, field, 5, "none");
  const session = await createSyntheticSession(target, { field, hz: 5, name: `E2E viewer disconnect ${Date.now()}`, roster });
  // Only the viewer's WebSocket is cut: "block" refuses it, "hold" connects but keeps the server's messages back.
  type Route = Parameters<Parameters<typeof page.routeWebSocket>[1]>[0];
  let mode: "pass" | "block" | "hold" = "pass";
  let current: Route | null = null;
  const held: (string | Buffer)[] = [];
  await page.routeWebSocket(/\/v1\/sessions\/[^/]+\/live$/, (ws) => {
    if (mode === "block") return void ws.close({ code: 1011, reason: "test: viewer cut off" });
    current = ws;
    const server = ws.connectToServer();
    server.onMessage((m) => (mode === "hold" ? held.push(m) : ws.send(m)));
  });
  await page.goto(`/sessions/${session.id}`);
  const view = page.getByTestId("live-view");
  // The devices keep sending throughout (about 40 s at 5 Hz).
  const run = runPhantomSquad({ target, sessionId: session.id, roster, field, hz: 5, count: 200 });
  await expect(view.getByTestId("attention-strip")).toContainText("All 3 athletes live", { timeout: 15_000 });
  await expect(view.getByTestId("stream-note")).toHaveCount(0);

  mode = "block";
  await current!.close({ code: 1011, reason: "test: viewer cut off" });
  await expect(view.getByTestId("stream-note")).toContainText("Live connection lost");
  await expect(view.getByTestId("attention-strip")).not.toContainText("All 3 athletes live");
  await expect(view.getByTestId("roster-stream-note")).toContainText("last known");
  await expect(view.getByTestId("roster-status").first()).toHaveText("⚠ last known");
  await expect(view.getByTestId("field-stream-note")).toContainText("Field shows last known positions");
  await view.getByTestId("tower-row").first().click();
  await expect(view.getByTestId("detail-status")).toContainText("last known");

  // Reconnected, but no snapshot yet: still last known.
  mode = "hold";
  await expect(view.getByTestId("socket-state")).toHaveText("connected", { timeout: 30_000 });
  await expect(view.getByTestId("stream-note")).toContainText("Reconnected, waiting for current data");
  await expect(view.getByTestId("attention-strip")).not.toContainText("All 3 athletes live");

  // The snapshot arrives: the normal state returns.
  mode = "pass";
  for (const m of held.splice(0)) current!.send(m);
  await expect(view.getByTestId("stream-note")).toHaveCount(0);
  await expect(view.getByTestId("attention-strip")).toContainText("All 3 athletes live");
  await expect(view.getByTestId("roster-stream-note")).toHaveCount(0);
  await expect(view.getByTestId("detail-status")).toContainText("live");
  await run;
});
