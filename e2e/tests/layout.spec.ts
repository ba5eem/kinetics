import { type Page } from "@playwright/test";
import { apiTarget, expect, test } from "./auth";
import { SYNTHETIC_DEMO_FIELD } from "@kinetics/field";
import { buildRoster, createSyntheticSession, runPhantomSquad } from "@kinetics/simulator";
import { API_PORT } from "../playwright.config";

/**
 * P05-M02 revision 3 (D-034): a resizable field (drag handle, keyboard, presets, remembered in this
 * browser), one toolbar above the field and one information panel below it, and hover explanations
 * on mouse hover, keyboard focus and touch long press.
 */

const API = `http://127.0.0.1:${API_PORT}`;
const target = apiTarget(API);
const field = SYNTHETIC_DEMO_FIELD;

async function liveSession(name: string) {
  const roster = buildRoster(14, field, 2, "none", { scenario: "passing", seed: 11 });
  const session = await createSyntheticSession(target, { field, hz: 2, name: `${name} ${Date.now()}`, roster });
  runPhantomSquad({ target, sessionId: session.id, roster, field, hz: 2, count: 120 }).catch(() => {});
  return { id: session.id, n: roster.length };
}

const fieldWidth = async (page: Page) => (await page.getByTestId("field-surface").boundingBox())!.width;

test("field size: drag handle, keyboard, presets, remembered after a reload", async ({ page }) => {
  test.setTimeout(60_000);
  const { id, n } = await liveSession("E2E layout");
  await page.setViewportSize({ width: 1366, height: 900 });
  await page.goto(`/sessions/${id}`);
  await expect(page.getByTestId("athlete-dot")).toHaveCount(n, { timeout: 15_000 });

  // The toolbar is above the field and the information panel below it, each in one place.
  const toolbar = (await page.getByTestId("field-toolbar").boundingBox())!;
  const surface = (await page.getByTestId("field-surface").boundingBox())!;
  const info = (await page.getByTestId("field-info").boundingBox())!;
  expect(toolbar.y + toolbar.height).toBeLessThanOrEqual(surface.y);
  expect(surface.y + surface.height).toBeLessThanOrEqual(info.y);
  for (const t of ["field-legend", "accuracy-summary", "not-on-field", "hidden-labels"]) await expect(page.getByTestId("field-info").getByTestId(t)).toBeVisible();

  const handle = page.getByRole("separator", { name: "Field and roster size" });
  await expect(handle).toHaveAttribute("aria-valuenow", "380");
  const standard = await fieldWidth(page);

  // Presets.
  await page.getByRole("radio", { name: "Large" }).click();
  await expect(handle).toHaveAttribute("aria-valuenow", "300");
  expect(await fieldWidth(page)).toBeGreaterThan(standard + 50);
  await page.getByRole("radio", { name: "Compact" }).click();
  await expect(handle).toHaveAttribute("aria-valuenow", "480");
  expect(await fieldWidth(page)).toBeLessThan(standard - 50);

  // Drag: the handle follows the pointer; the field grows as the roster narrows.
  const box = (await handle.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + 200);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 + 120, box.y + 200, { steps: 6 });
  await page.mouse.up();
  const dragged = Number(await handle.getAttribute("aria-valuenow"));
  expect(dragged).toBeGreaterThan(340);
  expect(dragged).toBeLessThan(380);
  await expect(page.getByTestId("live-grid")).toHaveAttribute("data-size", "custom");

  // Keyboard: arrows move the handle 20 px; End makes the roster as narrow as it goes.
  await handle.focus();
  await page.keyboard.press("ArrowLeft");
  await expect(handle).toHaveAttribute("aria-valuenow", String(dragged + 20));
  await page.keyboard.press("End");
  await expect(handle).toHaveAttribute("aria-valuenow", "300");

  // Remembered in this browser.
  await page.reload();
  await expect(page.getByTestId("athlete-dot")).toHaveCount(n, { timeout: 15_000 });
  await expect(page.getByRole("separator", { name: "Field and roster size" })).toHaveAttribute("aria-valuenow", "300");
  await expect(page.getByTestId("live-grid")).toHaveAttribute("data-size", "custom");
  await page.getByRole("radio", { name: "Standard" }).click();
  await expect(page.getByRole("separator", { name: "Field and roster size" })).toHaveAttribute("aria-valuenow", "380");
});

test("hover explanations: mouse hover, keyboard focus and touch long press", async ({ page, browser }) => {
  test.setTimeout(60_000);
  const { id, n } = await liveSession("E2E hints");
  await page.goto(`/sessions/${id}`);
  await expect(page.getByTestId("athlete-dot")).toHaveCount(n, { timeout: 15_000 });
  const hint = page.getByTestId("hint");
  await expect(hint).toBeHidden();

  // Mouse: after a short pause on the control; the control is described by it; Escape closes it.
  const coverage = page.getByTestId("field-modes").getByRole("radio", { name: "Coverage" });
  await coverage.hover();
  await expect(hint).toBeVisible();
  await expect(hint).toHaveText(/^Coverage: shade the five-yard squares/);
  await expect(coverage).toHaveAccessibleDescription(/shade the five-yard squares/);
  await page.keyboard.press("Escape");
  await expect(hint).toBeHidden();

  // A title attribute never shows the browser's own tooltip as well: it becomes the explanation.
  await page.mouse.move(0, 0);
  await expect(page.locator("[data-testid=live-view] button[title]")).toHaveCount(0);

  // Keyboard: as soon as the control has visible focus.
  await page.getByRole("button", { name: "Zoom in" }).focus();
  await page.keyboard.press("Shift+Tab");
  await page.keyboard.press("Tab");
  await expect(page.getByRole("button", { name: "Zoom in" })).toBeFocused();
  await expect(hint).toBeVisible();
  await expect(hint).toHaveText(/^Zoom in/);

  // Touch: a long press shows it and does not also choose the option.
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  const phone = await ctx.newPage();
  await phone.goto(`/sessions/${id}`);
  await expect(phone.getByTestId("athlete-dot").first()).toBeVisible({ timeout: 15_000 });
  const option = phone.getByRole("radiogroup", { name: "Movement history" }).getByRole("radio", { name: "1 min" });
  await option.scrollIntoViewIfNeeded();
  const b = (await option.boundingBox())!;
  const cdp = await ctx.newCDPSession(phone);
  const pt = { x: b.x + b.width / 2, y: b.y + b.height / 2 };
  await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [pt] });
  await phone.waitForTimeout(800);
  await expect(phone.getByTestId("hint")).toBeVisible();
  await expect(phone.getByTestId("hint")).toHaveText(/^1 min: draw a trail/);
  await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  await phone.waitForTimeout(300);
  await expect(option).toHaveAttribute("aria-checked", "false");
  // A plain tap still chooses it.
  await option.tap();
  await expect(option).toHaveAttribute("aria-checked", "true");
  await ctx.close();
});
