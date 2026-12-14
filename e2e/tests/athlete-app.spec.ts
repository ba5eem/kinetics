import { type Page } from "@playwright/test";
import { expect, test } from "./auth";

/** P08-M02: the three athlete-app design concepts walk the whole workflow in the simulated phone. */

const CONCEPTS = ["refined", "guided", "pass", "glance"] as const;

// Next keeps a previously visited route mounted but hidden, so look at the visible preview only.
const phone = (page: Page) => page.locator('[data-testid="aa-phone"]:visible');
const step = (page: Page) => page.locator('[data-testid="aa-step"]:visible');

/** Code → identity → disclosure → location, the way each concept asks. */
async function join(page: Page, concept: (typeof CONCEPTS)[number], answer = "Allow While Using App") {
  const p = phone(page);
  await p.getByTestId("aa-start-scan").click();
  await p.getByTestId("aa-simulate-scan").click();
  await expect(step(page)).toHaveText("identity");
  if (concept === "pass") {
    await expect(p.getByTestId("aa-join")).toHaveAttribute("aria-disabled", "true");
    await p.getByTestId("aa-agree-box").check();
    await p.getByTestId("aa-join").click();
  } else {
    await p.getByTestId("aa-confirm-identity").click();
    await expect(p.getByTestId("aa-disclosure").or(p.getByTestId("aa-next-card"))).toBeVisible();
    if (concept === "glance") {
      await p.getByTestId("aa-next-card").click();
      await p.getByTestId("aa-next-card").click();
    }
    await p.getByTestId("aa-agree").click();
    await p.getByTestId("aa-perm-continue").click();
  }
  const prompt = p.getByTestId("aa-ios-prompt");
  await expect(prompt).toBeVisible();
  await expect(prompt).toContainText("SIMULATED iOS PROMPT");
  await prompt.getByRole("button", { name: answer }).click();
}

for (const concept of CONCEPTS) {
  test(`concept ${concept}: invitation → record → offline → stop → upload → done`, async ({ page }) => {
    await page.goto(`/athlete-app/${concept}`);
    await expect(page.locator('[data-testid="athlete-app-preview"]:visible')).toHaveAttribute("data-concept", concept);
    await expect(page.locator(".concept").filter({ visible: true }).getByText("SYNTHETIC DATA")).toBeVisible();
    await join(page, concept);
    await expect(step(page)).toHaveText("joined");
    await phone(page).getByTestId("aa-start-recording").click();
    await expect(step(page)).toHaveText("recording");
    await expect(phone(page).getByTestId("aa-state").first()).toContainText("Recording");

    // Offline: readings wait on the phone.
    await page.locator('[data-testid="aa-controls"]:visible').getByRole("radio", { name: "Offline" }).click();
    await page.locator('[data-testid="aa-plus-minute"]:visible').click();
    await expect(phone(page)).toContainText(/6\d readings|on phone/);

    // The Lock Screen shows the Live Activity, never location or heart rate.
    await page.locator('[data-testid="aa-lock-toggle"]:visible').click();
    await expect(phone(page).getByTestId("aa-activity")).toBeVisible();
    await expect(phone(page).getByTestId("aa-activity")).not.toContainText(/bpm|lat|°/);
    await phone(page).getByTestId("aa-unlock").click();

    // Stop needs one confirmation; what is left uploads once back online.
    await phone(page).getByTestId("aa-stop").click();
    await expect(phone(page).getByRole("alertdialog")).toContainText("Stop sharing?");
    await phone(page).getByTestId("aa-confirm-stop").click();
    await expect(step(page)).toHaveText("stopped");
    await expect(phone(page).getByRole("progressbar")).toBeVisible();
    await page.locator('[data-testid="aa-controls"]:visible').getByRole("radio", { name: "Online" }).click();
    await expect(step(page)).toHaveText("done", { timeout: 5000 });
    await expect(phone(page).getByTestId("aa-summary")).toContainText("You stopped sharing");
  });

  test(`concept ${concept}: session code waits for the coach's match; problems are shown`, async ({ page }) => {
    await page.goto(`/athlete-app/${concept}`);
    const controls = page.locator('[data-testid="aa-controls"]:visible');
    // A wrong code stops before anything is shown.
    await controls.getByRole("radio", { name: "Wrong" }).click();
    await phone(page).getByTestId("aa-start-type").click();
    await phone(page).getByTestId("aa-code-continue").click();
    await expect(phone(page).getByRole("alert")).toContainText("Check the letters");

    // Session code: pick a name, deny precise location, fix it, show the number, coach approves.
    await controls.getByRole("radio", { name: "Session code" }).click();
    const p = phone(page);
    await p.getByTestId("aa-start-type").click();
    await expect(p.getByTestId("aa-code")).toHaveValue("H4T-9WM");
    await p.getByTestId("aa-code-continue").click();
    await p.getByText("Jordan Lee").click();
    if (concept === "pass") {
      await p.getByTestId("aa-agree-box").check();
      await p.getByTestId("aa-join").click();
    } else {
      await p.getByTestId("aa-confirm-identity").click();
      if (concept === "glance") {
        await p.getByTestId("aa-next-card").click();
        await p.getByTestId("aa-next-card").click();
      }
      await p.getByTestId("aa-agree").click();
      await p.getByTestId("aa-perm-continue").click();
    }
    await p.getByTestId("aa-ios-prompt").getByRole("button", { name: "Precise: On" }).click();
    await p.getByTestId("aa-ios-prompt").getByRole("button", { name: "Allow While Using App" }).click();
    await expect(p.getByRole("alert")).toContainText("Precise location is off");
    await p.getByTestId("aa-fix-settings").click();
    await expect(p.getByTestId("aa-match")).toHaveText("3852");
    await controls.getByTestId("aa-coach-approve").click();
    await p.getByTestId("aa-start-recording").click();
    await page.locator('[data-testid="aa-plus-minute"]:visible').click();

    // The coach removes the phone while it is offline: what it held is deleted, not uploaded.
    await controls.getByRole("radio", { name: "Offline" }).click();
    await page.locator('[data-testid="aa-plus-minute"]:visible').click();
    await controls.getByTestId("aa-coach-remove").click();
    await expect(step(page)).toHaveText("done");
    await expect(p.getByTestId("aa-summary")).toContainText("Deleted without upload");
    await expect(p.getByTestId("aa-summary")).toContainText("Your coach removed this phone");
  });
}

test("athlete app previews switch concept and keep the theme", async ({ page }) => {
  await page.goto("/athlete-app?theme=outdoor");
  await expect(page).toHaveURL(/\/athlete-app\/refined/);
  await expect(page.locator(".concept").first()).toHaveAttribute("data-theme", "outdoor");
  await page.getByRole("link", { name: "B · Session pass" }).click();
  await expect(page).toHaveURL(/\/athlete-app\/pass\?theme=outdoor/);
  await expect(page.locator('[data-testid="athlete-app-preview"]:visible')).toHaveAttribute("data-concept", "pass");
});

test("refined direction: nothing is recorded while the phone waits for GPS; the Lock Screen says so", async ({ page }) => {
  await page.goto("/athlete-app/refined");
  const controls = page.locator('[data-testid="aa-controls"]:visible');
  await controls.getByRole("radio", { name: "Searching" }).click();
  await join(page, "refined");
  await expect(phone(page).getByTestId("aa-invitee")).toHaveCount(0); // identity has passed
  await phone(page).getByTestId("aa-start-recording").click();
  await expect(phone(page).getByTestId("aa-state")).toContainText("Waiting for GPS");
  await page.locator('[data-testid="aa-plus-minute"]:visible').click();
  await expect(page.locator('[data-testid="aa-controls"]:visible')).toContainText("recorded 0");
  await page.locator('[data-testid="aa-lock-toggle"]:visible').click();
  await expect(phone(page).getByTestId("aa-activity")).toContainText("Nothing recorded until GPS is back");
  await phone(page).getByTestId("aa-unlock").click();
  await controls.getByRole("radio", { name: "Position" }).click();
  await expect(phone(page).getByTestId("aa-state")).toHaveText(/● Recording$/);
  await page.locator('[data-testid="aa-plus-minute"]:visible').click();
  await expect(controls).toContainText("recorded 60");
});


for (const size of [{ width: 320, height: 568 }, { width: 390, height: 844 }]) {
  for (const input of ["pointer", "keyboard"] as const) {
    test(`refined, session code at ${size.width}×${size.height} (${input}): each step opens at its beginning, focus on its heading (#187)`, async ({ page }) => {
      await page.setViewportSize(size);
      await page.goto("/athlete-app/refined");
      await page.locator('[data-testid="aa-controls"]:visible').getByRole("radio", { name: "Session code" }).click();
      const p = phone(page);
      const scroller = p.getByTestId("aa-scroll");
      const scrollTop = () => scroller.evaluate((el) => el.scrollTop);
      /** Scroll the phone as far down as it goes, like a person reading to the bottom. */
      const scrollDown = () => scroller.evaluate((el) => { el.scrollTop = el.scrollHeight; });
      const headingFocused = () => p.evaluate((el) => document.activeElement?.tagName === "H2" && el.contains(document.activeElement));
      const press = async (testid: string) => {
        const b = p.getByTestId(testid);
        if (input === "keyboard") {
          await b.focus();
          await page.keyboard.press("Enter");
        } else await b.click();
      };

      await press("aa-start-scan");
      await scrollDown();
      await press("aa-simulate-scan");
      await expect(step(page)).toHaveText("identity");
      expect(await scrollTop()).toBe(0);

      // Choose Jordan Lee (after scrolling down to the list), then confirm.
      await scrollDown();
      const jordan = p.getByRole("radio", { name: /Jordan Lee/ });
      if (input === "keyboard") {
        await jordan.focus();
        await page.keyboard.press("Space");
      } else await p.getByText("Jordan Lee", { exact: true }).click();
      await expect(jordan).toBeChecked();
      await scrollDown();
      await press("aa-confirm-identity");
      await expect(step(page)).toHaveText("disclosure");

      // The disclosure opens at its beginning: heading and first item on screen, focus on the heading.
      expect(await scrollTop()).toBe(0);
      expect(await headingFocused()).toBe(true);
      const box = (await scroller.boundingBox())!;
      const heading = (await p.getByRole("heading", { level: 2 }).first().boundingBox())!;
      const items = p.getByTestId("aa-disclosure").locator("li");
      await expect(items).toHaveCount(5);
      const firstItem = (await items.first().boundingBox())!;
      expect(heading.y).toBeGreaterThanOrEqual(box.y);
      expect(firstItem.y).toBeGreaterThanOrEqual(box.y);
      expect(firstItem.y).toBeLessThan(box.y + box.height);
      // All five items can be scrolled into view above the actions.
      await scrollDown();
      // The sticky bar that holds the actions (its top padding hides what is under it too).
      const actions = (await p.getByTestId("aa-agree").locator("xpath=..").boundingBox())!;
      const last = (await items.last().boundingBox())!;
      expect(last.y + last.height).toBeLessThanOrEqual(actions.y);

      // On to the match step: it opens at its beginning too.
      await press("aa-agree");
      await press("aa-perm-continue");
      await p.getByTestId("aa-ios-prompt").getByRole("button", { name: "Allow While Using App" }).click();
      await expect(step(page)).toHaveText("waiting");
      expect(await scrollTop()).toBe(0);
      await expect(p.getByTestId("aa-match")).toBeInViewport();
    });
  }
}
