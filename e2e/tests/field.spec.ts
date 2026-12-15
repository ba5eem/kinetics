import { type Locator, type Page } from "@playwright/test";
import { apiTarget, expect, test } from "./auth";
import { SYNTHETIC_DEMO_FIELD } from "@kinetics/field";
import type { SessionDevice } from "@kinetics/telemetry";
import { buildRoster, createSyntheticSession, runPhantomSquad } from "@kinetics/simulator";
import { API_PORT } from "../playwright.config";

/**
 * P04-M02: field interactions on the live view, driven by the real pipeline
 * (phantoms → ingestion API → PostgreSQL → WebSocket → browser). Each
 * interaction is exercised with the mouse, touch and the keyboard.
 */

const API = `http://127.0.0.1:${API_PORT}`;
const target = apiTarget(API);
const field = SYNTHETIC_DEMO_FIELD;

// A touch-capable browser (tap on markers) that also has a mouse and keyboard.
test.use({ hasTouch: true });

const zoomOf = async (surface: Locator) => Number(await surface.getAttribute("data-zoom"));

/** Touch pointers sent to the field surface (Playwright has no multi-touch API; React reads pointer events). */
async function touch(page: Page, steps: { type: "pointerdown" | "pointermove" | "pointerup"; id: number; x: number; y: number }[]) {
  await page.getByTestId("field-surface").evaluate((el, steps) => {
    for (const s of steps)
      el.dispatchEvent(new PointerEvent(s.type, { pointerId: s.id, pointerType: "touch", clientX: s.x, clientY: s.y, bubbles: true, isPrimary: s.id === 1, button: 0 }));
  }, steps);
}

test("field interactions: pan and zoom, selection, isolation, history, speed, coverage, spacing, accuracy; HR mode off without HR", async ({ page, request }) => {
  test.setTimeout(120_000);
  // 7-on-7 on phone-class devices: position, speed, heading and accuracy, no heart rate.
  const roster = buildRoster(14, field, 5, "none", { scenario: "passing", seed: 7, profile: "phone-gnss" });
  const session = await createSyntheticSession(target, { field, hz: 5, name: `E2E field ${Date.now()}`, roster });
  const devices = ((await (await request.get(`${API}/v1/sessions/${session.id}`)).json()) as { devices: SessionDevice[] }).devices;
  expect(devices.every((d) => !d.capabilities.hr)).toBe(true);
  const run = runPhantomSquad({ target, sessionId: session.id, roster, field, hz: 5, count: 100 });

  await page.setViewportSize({ width: 1194, height: 834 });
  await page.goto(`/sessions/${session.id}`);
  const view = page.getByTestId("live-view");
  const surface = view.getByTestId("field-surface");
  await expect(view.getByTestId("athlete-dot")).toHaveCount(14, { timeout: 15_000 });

  // ---- Modes are enabled only when their measurements exist ----
  const modes = view.getByTestId("field-modes");
  const hr = modes.getByRole("radio", { name: /^Heart rate/ });
  await expect(hr).toHaveAttribute("aria-disabled", "true");
  await expect(hr).toHaveAccessibleName("Heart rate (not available: No device in this session reports heart rate.)");
  await expect(view.getByTestId("mode-unavailable")).toContainText("Heart rate: No device in this session reports heart rate");
  await hr.click({ force: true }); // it says why and does nothing
  await expect(modes.getByRole("radio", { name: "Positions" })).toHaveAttribute("aria-checked", "true");

  // ---- Zoom and pan: buttons (mouse) ----
  expect(await zoomOf(surface)).toBe(1);
  await view.getByRole("button", { name: "Zoom in" }).click();
  await view.getByRole("button", { name: "Zoom in" }).click();
  await expect.poll(() => zoomOf(surface)).toBeCloseTo(2.25, 1);
  await expect(view.getByTestId("zoom-level")).toHaveText("2.3×");
  // Mouse drag pans when zoomed (the view box moves).
  const vb = () => surface.locator("svg").first().getAttribute("viewBox");
  const before = await vb();
  const box = (await surface.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 - 120, box.y + box.height / 2 - 30, { steps: 6 });
  await page.mouse.up();
  await expect.poll(vb).not.toBe(before);
  // Ctrl + wheel zooms at the pointer; a plain wheel does not.
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.keyboard.down("Control");
  await page.mouse.wheel(0, -100);
  await page.keyboard.up("Control");
  await expect.poll(() => zoomOf(surface)).toBeGreaterThan(2.3);
  const z = await zoomOf(surface);
  await page.mouse.wheel(0, 100);
  expect(await zoomOf(surface)).toBe(z);
  await view.getByRole("button", { name: "Whole field" }).click();
  await expect.poll(() => zoomOf(surface)).toBe(1);

  // ---- Zoom and pan: touch (pinch out, one-finger drag) ----
  const cx = box.x + box.width / 2;
  const cy = box.y + box.height / 2;
  await touch(page, [
    { type: "pointerdown", id: 1, x: cx - 40, y: cy },
    { type: "pointerdown", id: 2, x: cx + 40, y: cy },
    { type: "pointermove", id: 1, x: cx - 80, y: cy },
    { type: "pointermove", id: 2, x: cx + 80, y: cy },
    { type: "pointerup", id: 1, x: cx - 80, y: cy },
    { type: "pointerup", id: 2, x: cx + 80, y: cy },
  ]);
  await expect.poll(() => zoomOf(surface)).toBeCloseTo(2, 1);
  const pinched = await vb();
  await touch(page, [
    { type: "pointerdown", id: 3, x: cx, y: cy },
    { type: "pointermove", id: 3, x: cx + 100, y: cy + 20 },
    { type: "pointerup", id: 3, x: cx + 100, y: cy + 20 },
  ]);
  await expect.poll(vb).not.toBe(pinched);

  // ---- Zoom, pan and select: keyboard ----
  await surface.focus();
  await page.keyboard.press("0");
  await expect.poll(() => zoomOf(surface)).toBe(1);
  await page.keyboard.press("+");
  await expect.poll(() => zoomOf(surface)).toBeCloseTo(1.5, 1);
  const k0 = await vb();
  await page.keyboard.press("ArrowRight");
  await expect.poll(vb).not.toBe(k0);
  await page.keyboard.press("-");
  await expect.poll(() => zoomOf(surface)).toBe(1);
  // ] selects the next athlete; the detail and a screen-reader announcement follow.
  await page.keyboard.press("]");
  const detail = view.getByTestId("athlete-detail");
  await expect(detail).toBeVisible();
  await expect(view.getByTestId("field-announce")).toContainText("Selected #");
  const first = (await detail.locator("div").first().textContent())!;
  await page.keyboard.press("]");
  await expect(detail.locator("div").first()).not.toHaveText(first);
  await page.keyboard.press("[");
  await expect(detail.locator("div").first()).toHaveText(first);
  await page.keyboard.press("c");
  await expect.poll(() => zoomOf(surface)).toBe(2);
  await expect(view.getByRole("button", { name: /^Centre on #/ })).toBeVisible();
  await page.keyboard.press("0");

  // ---- Selection by touch: a tap on a marker selects it; a drag does not ----
  await page.keyboard.press("Escape");
  await expect(detail).toHaveCount(0);
  // Tap the athlete standing farthest from anyone else, so the tap cannot land on a neighbour.
  const spots = await view.getByTestId("athlete-dot").evaluateAll((els) =>
    els.map((e) => {
      const r = e.querySelector("circle:last-of-type")!.getBoundingClientRect();
      return { id: e.getAttribute("data-device")!, x: r.x + r.width / 2, y: r.y + r.height / 2 };
    }),
  );
  const lonely = spots
    .map((a) => ({ ...a, gap: Math.min(...spots.filter((b) => b !== a).map((b) => Math.hypot(a.x - b.x, a.y - b.y))) }))
    .sort((a, b) => b.gap - a.gap)[0]!;
  const id = lonely.id;
  await page.touchscreen.tap(lonely.x, lonely.y);
  await expect(detail).toBeVisible();
  await expect(view.locator(`[data-testid=tower-row][data-device="${id}"] button`)).toHaveAttribute("aria-pressed", "true");

  // ---- Position-group filtering ----
  const filter = view.getByTestId("group-filter");
  await filter.getByTestId("position-filter").selectOption({ label: "Defensive backs (CB, S)" });
  const dbs = devices.filter((d) => d.playingPosition === "CB" || d.playingPosition === "S");
  await expect(view.getByTestId("tower-row")).toHaveCount(dbs.length);
  await expect(view.getByTestId("roster-filter-note")).toContainText("Defensive backs");
  await expect(view.locator('[data-testid=athlete-dot][data-dim="true"]')).toHaveCount(14 - dbs.length);
  // Others hidden instead of dimmed (keyboard).
  await filter.getByRole("radio", { name: "Others hidden" }).focus();
  await page.keyboard.press("Enter");
  // The filtered group stays (plus the selected athlete, if outside it); everyone else is gone, not dimmed.
  await expect.poll(() => view.getByTestId("athlete-dot").count()).toBeLessThanOrEqual(dbs.length + 1);
  await expect(view.locator('[data-testid=athlete-dot][data-dim="true"]')).toHaveCount((await view.getByTestId("athlete-dot").count()) - dbs.length);
  await filter.getByRole("radio", { name: "Others dimmed" }).click();
  await view.getByTestId("roster").getByRole("button", { name: "Show everyone" }).click();
  await expect(view.getByTestId("athlete-dot")).toHaveCount(14);

  // ---- Athlete isolation ----
  await detail.getByRole("button", { name: "Isolate" }).click();
  await expect(view.getByTestId("athlete-dot")).toHaveCount(1);
  await expect(view.getByTestId("isolation-note")).toContainText("Isolated:");
  await view.getByTestId("isolation-note").getByRole("button", { name: "Show everyone" }).click();
  await expect(view.getByTestId("athlete-dot")).toHaveCount(14);

  // ---- Movement history: 10 s, 1 min ----
  const history = view.getByRole("radiogroup", { name: "Movement history" });
  await history.getByRole("radio", { name: "1 min" }).click();
  await expect.poll(() => view.getByTestId("trail").count()).toBeGreaterThan(0);
  await expect(view.getByTestId("field-legend")).toContainText("the last minute of received positions");

  // ---- Speed: bands on the history, speed labels, a legend that does not rely on colour ----
  await modes.getByRole("radio", { name: "Speed" }).click();
  await expect(view.getByTestId("band-legend")).toContainText("Display bands, not training zones");
  await expect(view.getByTestId("band-legend")).toContainText("Thicker = higher");
  await expect.poll(() => view.locator("[data-testid=trail][data-band]").count()).toBeGreaterThan(0);
  await expect.poll(() => view.getByTestId("speed-label").count()).toBeGreaterThan(0);

  // ---- Coverage ----
  await modes.getByRole("radio", { name: "Coverage" }).click();
  await expect.poll(() => view.getByTestId("coverage-cell").count()).toBeGreaterThan(0);
  await expect(view.getByTestId("mode-summary")).toContainText(/Coverage · 14 athletes, last 1 min: time in \d+ of 264 five-yard squares/);

  // ---- Formation spacing: one team at a time, with the accuracy it implies ----
  await modes.getByRole("radio", { name: "Spacing" }).click();
  await expect(view.getByTestId("mode-summary")).toContainText("Spacing measures one team");
  await filter.getByRole("radio", { name: "Offense" }).click();
  await expect(view.getByTestId("spacing")).toBeAttached();
  await expect(view.getByTestId("mode-summary")).toContainText(/Spacing · [3-7] live athletes on the playing surface \(the sideline and team area are left out\): width \d+\.\d yd across the field, depth \d+\.\d yd along it/);
  await expect(view.getByTestId("mode-summary")).toContainText("can be off by up to about");
  await expect(view.getByTestId("spacing-width")).toHaveText(/\d+\.\d yd/);

  // ---- Accuracy indicators ----
  await expect(view.getByTestId("accuracy-summary")).toContainText(/median ±\d+\.\d m · best ±\d+\.\d m \(#\d+\) · worst ±\d+\.\d m \(#\d+\)/);

  // When the athletes stop, spacing is no longer available and the view falls back to positions.
  await run;
  await expect(modes.getByRole("radio", { name: /^Spacing/ })).toHaveAttribute("aria-disabled", "true", { timeout: 20_000 });
  await expect(modes.getByRole("radio", { name: "Positions" })).toHaveAttribute("aria-checked", "true");
});

test("heart-rate mode with heart-rate devices; history loaded from storage on open", async ({ page, request }) => {
  test.setTimeout(90_000);
  const roster = buildRoster(4, field, 2, "none", { profile: "watch-gnss-hr", seed: 3 });
  const session = await createSyntheticSession(target, { field, hz: 2, name: `E2E field HR ${Date.now()}`, roster });
  // The first 20 s of samples are dated in the past and sent at once; the rest arrive live.
  const run = runPhantomSquad({ target, sessionId: session.id, roster, field, hz: 2, count: 70, startMs: Date.now() - 20_000 });
  await expect
    .poll(async () => ((await (await request.get(`${API}/v1/sessions/${session.id}/trajectory`)).json()) as { devices: { samples: unknown[] }[] }).devices[0]?.samples.length ?? 0)
    .toBeGreaterThanOrEqual(40);

  await page.goto(`/sessions/${session.id}`);
  const view = page.getByTestId("live-view");
  await expect(view.getByTestId("athlete-dot")).toHaveCount(4, { timeout: 15_000 });
  // History from storage: right after opening, a 1-minute trail holds the stored 20 s (about 40 points per athlete at 2 Hz),
  // far more than the few samples that arrived live since.
  await view.getByRole("radiogroup", { name: "Movement history" }).getByRole("radio", { name: "1 min" }).click();
  const points = () =>
    view.getByTestId("trail").evaluateAll((els) => {
      const byDot = els.map((e) => (e.getAttribute("points") ?? "").trim().split(/\s+/).length / 2);
      return byDot.reduce((s, n) => s + n, 0);
    });
  await expect.poll(points, { timeout: 5000 }).toBeGreaterThan(4 * 30);

  const modes = view.getByTestId("field-modes");
  const hr = modes.getByRole("radio", { name: "Heart rate" });
  await expect(hr).not.toHaveAttribute("aria-disabled", "true");
  await hr.click();
  await expect(hr).toHaveAttribute("aria-checked", "true");
  await expect(view.getByTestId("band-legend")).toContainText("Heart rate along the movement history");
  await expect(view.getByTestId("band-legend")).toContainText("160–189 bpm");
  // Simulated heart rate is labelled wherever bpm is drawn.
  await expect(view.getByTestId("hr-sim-note")).toContainText("SIMULATED");
  await expect.poll(() => view.getByTestId("hr-label").count()).toBeGreaterThan(0);
  await expect(view.getByTestId("hr-label").first()).toHaveText(/^(\d+|—)$/);
  await run;
});
