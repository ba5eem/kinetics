import { apiTarget, expect, test } from "./auth";
import { SYNTHETIC_DEMO_FIELD } from "@kinetics/field";
import { buildRoster, createSyntheticSession, runPhantomSquad } from "@kinetics/simulator";
import { API_PORT } from "../playwright.config";

/** P02-M02: the three design concepts are driven by the real live pipeline. */

const API = `http://127.0.0.1:${API_PORT}`;
const target = apiTarget(API);
const field = SYNTHETIC_DEMO_FIELD;

test("design previews (refined A+B and concepts A–C) show the live squad, flag stopped athletes and switch theme", async ({ page }) => {
  // Three phantoms at 5 Hz, no injected faults.
  const roster = buildRoster(3, field, 5, "none");
  const session = await createSyntheticSession(target, { field, hz: 5, name: `E2E concepts ${Date.now()}`, roster });
  // Next keeps a previously visited route mounted but hidden, so always look at the visible concept only.
  const view = page.locator(".concept").filter({ visible: true });

  // The documented walkthrough (docs/design/concepts.md, live-session.md): home page → in-progress session → Design preview.
  await page.goto("/");
  await page.getByTestId("session-item").filter({ hasText: session.name }).getByRole("link", { name: "Design preview" }).click();
  await expect(page).toHaveURL(new RegExp(`/concepts/${session.id}/live`));
  await expect(view.getByTestId("concept-label")).toContainText("A+B REFINED");
  // /concepts/<session> opens the same refined preview.
  await page.goto(`/concepts/${session.id}`);
  await expect(page).toHaveURL(new RegExp(`/concepts/${session.id}/live`));
  await expect(view.getByTestId("concept-label")).toContainText("A+B REFINED");

  const run = runPhantomSquad({ target, sessionId: session.id, roster, field, hz: 5, count: 15 });
  await expect(view.getByTestId("athlete-dot")).toHaveCount(3, { timeout: 10_000 });
  await expect(view.getByTestId("tower-row")).toHaveCount(3);

  // P02-M03 refined preview: roster selection, plate on the field, keyboard, trails.
  await view.getByTestId("tower-row").first().click();
  await expect(view.getByTestId("athlete-detail")).toContainText("#1");
  await expect(view.getByTestId("selected-plate")).toContainText("#1");
  await view.getByRole("button", { name: /^#1 / }).focus();
  await page.keyboard.press("ArrowDown");
  await expect(view.getByTestId("athlete-detail")).toContainText("#2");
  await page.keyboard.press("Escape");
  await expect(view.getByTestId("athlete-detail")).toHaveCount(0);
  await expect(view.getByTestId("trail")).toHaveCount(0); // trails start off
  await view.getByRole("radio", { name: "Trails 10 s" }).click();
  await expect(view.getByTestId("trail").first()).toBeAttached();
  await view.locator('[data-testid=athlete-dot][data-device="phantom-03"]').click();
  await expect(view.getByTestId("athlete-detail")).toContainText("#3");

  // Concept A (P02-M02) still works.
  await view.getByRole("link", { name: "A Coaching instrument" }).click();
  await expect(view.getByTestId("concept-label")).toContainText("CONCEPT A");
  await expect(view.getByTestId("athlete-dot")).toHaveCount(3);
  await view.getByTestId("tower-row").first().click();
  await expect(view.getByTestId("athlete-detail")).toContainText("#1");
  await run;

  // Theme switch is real and kept in the address.
  await view.getByRole("radio", { name: "Outdoor" }).click();
  await expect(view).toHaveAttribute("data-theme", "outdoor");
  await expect(page).toHaveURL(/theme=outdoor/);

  // Concept B keeps the theme, draws trails and opens one athlete's card.
  await view.getByRole("link", { name: "B Tactical board" }).click();
  await expect(view.getByTestId("concept-label")).toContainText("CONCEPT B");
  await expect(view).toHaveAttribute("data-theme", "outdoor");
  await expect(view.getByTestId("athlete-dot")).toHaveCount(3);
  await view.locator('[data-testid=athlete-dot][data-device="phantom-02"]').click();
  await expect(view.getByTestId("athlete-detail")).toContainText("#2");

  // Concept C: one card per athlete.
  await view.getByRole("link", { name: "C Session lab" }).click();
  await expect(view.getByTestId("lab-card")).toHaveCount(3);
  await view.getByRole("radio", { name: "Heart rate" }).click();
  await expect(view.getByText("Phantom heart rate is simulated by a model")).toBeVisible();

  // The footer leads back to the refined preview of the same session.
  await view.getByRole("link", { name: "A+B Refined live session" }).click();
  await expect(page).toHaveURL(new RegExp(`/concepts/${session.id}/live`));
  await expect(view.getByTestId("concept-label")).toContainText("A+B REFINED");

  // After the squad stops, the athletes become stale, then offline, and are flagged (not shown as live).
  await view.getByRole("link", { name: "A Coaching instrument" }).click();
  await expect(view.getByTestId("attention-strip")).toContainText("Needs attention · 3", { timeout: 15_000 });
});
