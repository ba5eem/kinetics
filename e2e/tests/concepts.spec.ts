import { expect, test } from "@playwright/test";
import { SYNTHETIC_DEMO_FIELD } from "@kinetics/field";
import { buildRoster, createSyntheticSession, runPhantomSquad } from "@kinetics/simulator";
import { API_PORT, TOKEN } from "../playwright.config";

/** P02-M02: the three design concepts are driven by the real live pipeline. */

const API = `http://127.0.0.1:${API_PORT}`;
const target = { baseUrl: API, token: TOKEN };
const field = SYNTHETIC_DEMO_FIELD;

test("all three concepts show the live squad, flag stopped athletes and switch theme", async ({ page }) => {
  // Three phantoms at 5 Hz, no injected faults.
  const roster = buildRoster(3, field, 5, "none");
  const session = await createSyntheticSession(target, { field, hz: 5, name: `E2E concepts ${Date.now()}`, roster });
  // Next keeps a previously visited route mounted but hidden, so always look at the visible concept only.
  const view = page.locator(".concept").filter({ visible: true });

  await page.goto(`/concepts/${session.id}`);
  await expect(page).toHaveURL(new RegExp(`/concepts/${session.id}/instrument`));
  await expect(view.getByTestId("concept-label")).toContainText("CONCEPT A");

  const run = runPhantomSquad({ target, sessionId: session.id, roster, field, hz: 5, count: 15 });
  await expect(view.getByTestId("athlete-dot")).toHaveCount(3, { timeout: 10_000 });
  await expect(view.getByTestId("tower-row")).toHaveCount(3);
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
  await expect(view.getByText("Phantom heart rate is a labelled test signal")).toBeVisible();

  // After the squad stops, the athletes become stale, then offline, and are flagged (not shown as live).
  await view.getByRole("link", { name: "A Coaching instrument" }).click();
  await expect(view.getByTestId("attention-strip")).toContainText("Needs attention · 3", { timeout: 15_000 });
});
