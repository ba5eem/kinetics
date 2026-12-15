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
    // The invitation's athlete must confirm explicitly (#188).
    await expect(p.getByTestId("aa-join")).toHaveAttribute("aria-disabled", "true");
    await p.getByTestId("aa-confirm-box").check();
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
    // #198: the review names the school, team and session and says what the coach receives before it is sent.
    await expect(p.getByTestId("aa-team").first()).toHaveText("Varsity football (synthetic)");
    await expect(p.getByTestId("aa-join-request-note")).toContainText("your coach gets a join request");
    await expect(p.getByTestId("aa-join-request-note")).toContainText("No location is recorded or sent until your coach approves");
    if (concept === "pass") {
      await p.getByTestId("aa-confirm-box").check();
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
    // #198: waiting says the coach already sees the request; nothing is recorded or sent before Start.
    await expect(p.getByTestId("aa-waiting-note")).toContainText(/sees? (your name|this join request)/);
    await expect(p).not.toContainText("Nothing is shared");
    await expect(controls).toContainText("recorded 0 · uploaded 0 · on phone 0");
    await controls.getByTestId("aa-coach-approve").click();
    await expect(controls).toContainText("recorded 0 · uploaded 0 · on phone 0");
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

/* #188: the chosen name, the disclosure progress and the agreement belong to one join attempt. */
test("session pass: changing the athlete clears the confirmation and the agreement; Not me starts a clean attempt (#188)", async ({ page }) => {
  await page.goto("/athlete-app/pass");
  const controls = page.locator('[data-testid="aa-controls"]:visible');
  await controls.getByRole("radio", { name: "Session code" }).click();
  const p = phone(page);
  await p.getByTestId("aa-start-type").click();
  await p.getByTestId("aa-code-continue").click();
  await p.getByText("Jordan Lee").click();
  await p.getByTestId("aa-confirm-box").check();
  await p.getByTestId("aa-agree-box").check();
  await expect(p.getByTestId("aa-join")).not.toHaveAttribute("aria-disabled", "true");
  // Another athlete: nothing of Jordan's consent carries over.
  await p.getByText("Alex Kim").click();
  await expect(p.getByTestId("aa-agree-box")).not.toBeChecked();
  await expect(p.getByTestId("aa-confirm-box")).not.toBeChecked();
  await expect(p.getByTestId("aa-confirm-box").locator("..")).toContainText("I am Alex Kim");
  await expect(p.getByTestId("aa-join")).toHaveAttribute("aria-disabled", "true");
  await p.getByTestId("aa-agree-box").check();
  await expect(p.getByTestId("aa-join")).toHaveAttribute("aria-disabled", "true"); // Alex has not confirmed yet
  await p.getByTestId("aa-confirm-box").check();
  await expect(p.getByTestId("aa-join")).not.toHaveAttribute("aria-disabled", "true");
  // Not me: back to the start; a new code finds nothing chosen or agreed.
  await p.getByRole("button", { name: "Not me · don’t join" }).click();
  await expect(step(page)).toHaveText("start");
  await p.getByTestId("aa-start-scan").click();
  await p.getByTestId("aa-simulate-scan").click();
  await expect(step(page)).toHaveText("identity");
  await expect(p.getByRole("radio", { checked: true })).toHaveCount(0);
  await expect(p.getByTestId("aa-agree-box")).not.toBeChecked();
  await expect(p.getByTestId("aa-confirm-box")).toHaveCount(0); // no name chosen yet
  await expect(p.getByTestId("aa-join")).toHaveAttribute("aria-disabled", "true");
  // Denying location, then Don't join: again a clean attempt.
  await p.getByText("Jordan Lee").click();
  await p.getByTestId("aa-confirm-box").check();
  await p.getByTestId("aa-agree-box").check();
  await p.getByTestId("aa-join").click();
  await p.getByTestId("aa-ios-prompt").getByRole("button", { name: "Don’t Allow" }).click();
  await expect(p.getByRole("alert")).toContainText("Location is off for Kinetics");
  await p.getByRole("button", { name: "Don't join" }).click();
  await expect(step(page)).toHaveText("start");
  await p.getByTestId("aa-start-scan").click();
  await p.getByTestId("aa-simulate-scan").click();
  await expect(p.getByRole("radio", { checked: true })).toHaveCount(0);
  await expect(p.getByTestId("aa-agree-box")).not.toBeChecked();
});

test("glance: declining on the last card and starting again opens card 1 (#188)", async ({ page }) => {
  await page.goto("/athlete-app/glance");
  const p = phone(page);
  await p.getByTestId("aa-start-scan").click();
  await p.getByTestId("aa-simulate-scan").click();
  await p.getByTestId("aa-confirm-identity").click();
  await p.getByTestId("aa-next-card").click();
  await p.getByTestId("aa-next-card").click();
  await expect(p.getByText("3 OF 3 · BEFORE YOU JOIN")).toBeVisible();
  await expect(p.getByTestId("aa-agree")).toBeVisible();
  await p.getByRole("button", { name: "Don’t join" }).click();
  await expect(step(page)).toHaveText("start");
  await p.getByTestId("aa-start-scan").click();
  await p.getByTestId("aa-simulate-scan").click();
  await p.getByTestId("aa-confirm-identity").click();
  await expect(p.getByText("1 OF 3 · BEFORE YOU JOIN")).toBeVisible();
  await expect(p.getByTestId("aa-agree")).toHaveCount(0);
});

for (const concept of ["refined", "guided", "glance"] as const) {
  test(`concept ${concept}: no name chosen in an earlier attempt survives Not me, Don't join or a denied location (#188)`, async ({ page }) => {
    await page.goto(`/athlete-app/${concept}`);
    await page.locator('[data-testid="aa-controls"]:visible').getByRole("radio", { name: "Session code" }).click();
    const p = phone(page);
    const toIdentity = async () => {
      await p.getByTestId("aa-start-scan").click();
      await p.getByTestId("aa-simulate-scan").click();
      await expect(step(page)).toHaveText("identity");
    };
    const clean = async () => {
      await expect(p.getByRole("radio", { checked: true })).toHaveCount(0);
      await expect(p.getByTestId("aa-confirm-identity")).toHaveAttribute("aria-disabled", "true");
    };
    await toIdentity();
    await p.getByText("Jordan Lee").click();
    await p.getByRole("button", { name: /^(No, this isn’t me|Not me)$/ }).click();
    await expect(step(page)).toHaveText("start");
    await toIdentity();
    await clean();
    // Declining the disclosure.
    await p.getByText("Alex Kim").click();
    await p.getByTestId("aa-confirm-identity").click();
    await p.getByRole("button", { name: "Don’t join" }).click();
    await toIdentity();
    await clean();
    // Denying location.
    await p.getByText("Jordan Lee").click();
    await p.getByTestId("aa-confirm-identity").click();
    if (concept === "glance") {
      await p.getByTestId("aa-next-card").click();
      await p.getByTestId("aa-next-card").click();
    }
    await p.getByTestId("aa-agree").click();
    await p.getByTestId("aa-perm-continue").click();
    await p.getByTestId("aa-ios-prompt").getByRole("button", { name: "Don’t Allow" }).click();
    await p.getByRole("button", { name: "Don't join" }).click();
    await toIdentity();
    await clean();
  });
}

/* ---- Audit batch web-06 (#189–#197). ---- */

const controls = (page: Page) => page.locator('[data-testid="aa-controls"]:visible');
const plusMinute = (page: Page) => page.locator('[data-testid="aa-plus-minute"]:visible').click();
const lockToggle = (page: Page) => page.locator('[data-testid="aa-lock-toggle"]:visible').click();

/** Session code → Jordan Lee → disclosure → location (any concept). */
async function joinAsJordan(page: Page, concept: (typeof CONCEPTS)[number]) {
  const p = phone(page);
  await p.getByTestId("aa-start-scan").click();
  await p.getByTestId("aa-simulate-scan").click();
  await p.getByText("Jordan Lee", { exact: true }).click();
  if (concept === "pass") {
    await p.getByTestId("aa-confirm-box").check();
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
  await p.getByTestId("aa-ios-prompt").getByRole("button", { name: "Allow While Using App" }).click();
}

/** Stop sharing, with its confirmation. */
async function stopSharing(page: Page) {
  await phone(page).getByTestId("aa-stop").click();
  await phone(page).getByTestId("aa-confirm-stop").click();
}

for (const concept of ["refined", "pass"] as const) {
  test(`concept ${concept}: the confirmed athlete survives locking; a stop while locked keeps the receipt behind Unlock (#189)`, async ({ page }) => {
    await page.goto(`/athlete-app/${concept}`);
    await controls(page).getByRole("radio", { name: "Session code" }).click();
    await joinAsJordan(page, concept);
    await controls(page).getByTestId("aa-coach-approve").click();
    await phone(page).getByTestId("aa-start-recording").click();
    for (let i = 0; i < 3; i++) {
      await lockToggle(page);
      await expect(phone(page).getByTestId("aa-lock")).toBeVisible();
      await phone(page).getByTestId("aa-unlock").click();
    }
    if (concept === "pass") await expect(phone(page).getByTestId("aa-pass")).toContainText("Jordan Lee");
    // The coach removes the phone while it is locked: the Lock Screen stays, with no receipt.
    await lockToggle(page);
    await controls(page).getByTestId("aa-coach-remove").click();
    await expect(step(page)).toHaveText("done");
    await expect(phone(page).getByTestId("aa-lock")).toBeVisible();
    await expect(phone(page).getByTestId("aa-activity-ended")).toBeVisible();
    await expect(phone(page).getByTestId("aa-summary")).toHaveCount(0);
    await expect(phone(page)).not.toContainText("Jordan Lee");
    await phone(page).getByTestId("aa-unlock").click();
    await expect(phone(page).getByTestId("aa-summary")).toBeVisible();
    await expect(phone(page).getByTestId("aa-pass")).toContainText("Jordan Lee");
    await expect(phone(page).getByTestId("aa-pass")).toContainText("22");
    await expect(phone(page).getByTestId("aa-pass")).not.toContainText("Choose below");

    // An invitation: the coach ends the session while locked; the receipt names the invited athlete after Unlock.
    await controls(page).getByRole("radio", { name: "Invitation" }).click();
    await join(page, concept);
    await phone(page).getByTestId("aa-start-recording").click();
    await lockToggle(page);
    await controls(page).getByTestId("aa-coach-end").click();
    await expect(step(page)).toHaveText("done");
    await expect(phone(page).getByTestId("aa-activity-ended")).toBeVisible();
    await phone(page).getByTestId("aa-unlock").click();
    await expect(phone(page).getByTestId("aa-pass")).toContainText("Sam Rivera");
    // A new session: nobody is named yet.
    await phone(page).getByTestId("aa-again").click();
    await controls(page).getByRole("radio", { name: "Session code" }).click();
    await phone(page).getByTestId("aa-start-scan").click();
    await phone(page).getByTestId("aa-simulate-scan").click();
    await expect(phone(page).getByRole("radio", { checked: true })).toHaveCount(0);
    await expect(phone(page)).not.toContainText("Jordan Lee #22");
  });
}

test("refined: stopping offline with nothing left to upload goes straight to the receipt (#190, #195)", async ({ page }) => {
  await page.goto("/athlete-app/refined");
  // No fix at all.
  await controls(page).getByRole("radio", { name: "Searching" }).click();
  await join(page, "refined");
  await phone(page).getByTestId("aa-start-recording").click();
  await controls(page).getByRole("radio", { name: "Offline" }).click();
  await plusMinute(page);
  await expect(phone(page).getByTestId("aa-timer")).toHaveAttribute("aria-label", /not recording: waiting for GPS/);
  await stopSharing(page);
  await expect(step(page)).toHaveText("done");
  await expect(phone(page).getByTestId("aa-summary-recorded")).toHaveText("Nothing (no GPS position)");
  await expect(phone(page).getByTestId("aa-summary-sent")).toHaveText("0 readings");
  await expect(phone(page).getByTestId("aa-summary-elapsed")).toHaveText(/^1:0\d$/);

  // Everything acknowledged, then offline.
  await phone(page).getByTestId("aa-again").click();
  await controls(page).getByRole("radio", { name: "Online" }).click();
  await controls(page).getByRole("radio", { name: "Position" }).click();
  await join(page, "refined");
  await phone(page).getByTestId("aa-start-recording").click();
  await plusMinute(page);
  await controls(page).getByRole("radio", { name: "Offline" }).click();
  await stopSharing(page);
  await expect(step(page)).toHaveText("done");
  await expect(phone(page).getByTestId("aa-summary-recorded")).toHaveText(/^6\d readings · 1:0\d with GPS$/);

  // A non-empty offline queue still waits for a connection.
  await phone(page).getByTestId("aa-again").click();
  await controls(page).getByRole("radio", { name: "Online" }).click();
  await join(page, "refined");
  await phone(page).getByTestId("aa-start-recording").click();
  await controls(page).getByRole("radio", { name: "Offline" }).click();
  await plusMinute(page);
  await stopSharing(page);
  await expect(step(page)).toHaveText("stopped");
});

test("refined: once the pass runs out, reconnecting uploads nothing more and the receipt counts every reading (#191)", async ({ page }) => {
  await page.goto("/athlete-app/refined");
  await join(page, "refined");
  await phone(page).getByTestId("aa-start-recording").click();
  await controls(page).getByRole("radio", { name: "Offline" }).click();
  await plusMinute(page);
  await controls(page).getByTestId("aa-pass-expires").click();
  await expect(step(page)).toHaveText("done");
  await controls(page).getByRole("radio", { name: "Online" }).click();
  await expect(phone(page).getByTestId("aa-summary-lapsed")).toHaveText(/^6\d readings$/);
  const sent = (await phone(page).getByTestId("aa-summary-sent").textContent())!;
  await page.waitForTimeout(1500);
  await expect(phone(page).getByTestId("aa-summary-sent")).toHaveText(sent);
  expect(Number(sent.split(" ")[0])).toBeLessThan(5);
  await expect(phone(page).getByTestId("aa-summary")).toContainText("This phone's permission to join ran out");
});

test("refined: typed codes are checked, and each resolves only to its own case (#192)", async ({ page }) => {
  await page.goto("/athlete-app/refined");
  const p = phone(page);
  await p.getByTestId("aa-start-type").click();
  for (const bad of ["0000000", "7KQM-4XP", "7KQM-4XPDD", "7KQM-4XP!", "H4T-9WM"]) {
    await p.getByTestId("aa-code").fill(bad);
    await p.getByTestId("aa-code").press("Enter");
    await expect(step(page)).toHaveText("type");
    await expect(p.getByTestId("aa-code-problem")).toBeVisible();
    // Continue is marked unavailable; pressing it anyway does nothing.
    await expect(p.getByTestId("aa-code-continue")).toHaveAttribute("aria-disabled", "true");
    await p.getByTestId("aa-code-continue").click({ force: true });
    await expect(step(page)).toHaveText("type");
  }
  await expect(p.getByTestId("aa-code-problem")).toContainText("uses the code 7KQM-4XPD");
  await p.getByTestId("aa-code").fill("7kqm 4xpd");
  await p.getByTestId("aa-server").fill("other.school.example");
  await p.getByTestId("aa-code-continue").click({ force: true });
  await expect(p.getByTestId("aa-code-problem")).toContainText("one simulated school server");
  await expect(step(page)).toHaveText("type");
  await p.getByTestId("aa-server").fill("https://kinetics.school.example/");
  await p.getByTestId("aa-code-continue").click();
  await expect(step(page)).toHaveText("identity");
  await expect(p.getByTestId("aa-invitee")).toContainText("Sam Rivera");
  await expect(p.getByTestId("aa-pass")).toContainText("kinetics.school.example");

  // The session code always needs the coach's match.
  await controls(page).getByRole("radio", { name: "Session code" }).click();
  await p.getByTestId("aa-start-type").click();
  await p.getByTestId("aa-code").fill("7KQM-4XPD");
  await p.getByTestId("aa-code-continue").click({ force: true });
  await expect(step(page)).toHaveText("type");
  await p.getByTestId("aa-code").fill("h4t9wm");
  await p.getByTestId("aa-code-continue").click();
  await expect(step(page)).toHaveText("identity");
  await p.getByText("Alex Kim", { exact: true }).click();
  await p.getByTestId("aa-confirm-identity").click();
  await p.getByTestId("aa-agree").click();
  await p.getByTestId("aa-perm-continue").click();
  await p.getByTestId("aa-ios-prompt").getByRole("button", { name: "Allow While Using App" }).click();
  await expect(step(page)).toHaveText("waiting");
});

test("refined: no connection while looking up, joining or waiting for the coach (#193)", async ({ page }) => {
  await page.goto("/athlete-app/refined");
  const p = phone(page);
  await controls(page).getByRole("radio", { name: "Offline" }).click();
  await p.getByTestId("aa-start-scan").click();
  await p.getByTestId("aa-simulate-scan").click();
  await expect(step(page)).toHaveText("noConnection");
  await expect(p.getByTestId("aa-invitee")).toHaveCount(0);
  await p.getByTestId("aa-retry").click();
  await expect(p.getByTestId("aa-still-offline")).toContainText("1 try");
  await controls(page).getByRole("radio", { name: "Online" }).click();
  await p.getByTestId("aa-retry").click();
  await expect(step(page)).toHaveText("identity");

  // Approval while the phone is offline reaches it only when it reconnects.
  await controls(page).getByRole("radio", { name: "Session code" }).click();
  await joinAsJordan(page, "refined");
  await expect(step(page)).toHaveText("waiting");
  await controls(page).getByRole("radio", { name: "Offline" }).click();
  await expect(p.getByTestId("aa-waiting-offline")).toBeVisible();
  await controls(page).getByTestId("aa-coach-approve").click();
  await expect(step(page)).toHaveText("waiting");
  await expect(p.getByTestId("aa-start-recording")).toHaveCount(0);
  await expect(controls(page).getByTestId("aa-coach-approve")).toHaveAttribute("aria-disabled", "true");
  await controls(page).getByRole("radio", { name: "Online" }).click();
  await expect(step(page)).toHaveText("joined");
  await expect(p.getByTestId("aa-start-recording")).toBeVisible();

  // Cancelling while offline: back to the start, nothing joined.
  await controls(page).getByTestId("aa-restart").click();
  await joinAsJordan(page, "refined");
  await controls(page).getByRole("radio", { name: "Offline" }).click();
  await controls(page).getByTestId("aa-coach-approve").click();
  await p.getByRole("button", { name: "Cancel" }).click();
  await controls(page).getByRole("radio", { name: "Online" }).click();
  await expect(step(page)).toHaveText("start");
});

for (const concept of CONCEPTS) {
  test(`concept ${concept}: while GPS searches, neither the app nor the Lock Screen claims recording, precision or delivery (#194)`, async ({ page }) => {
    await page.goto(`/athlete-app/${concept}`);
    await controls(page).getByRole("radio", { name: "Searching" }).click();
    await join(page, concept);
    await phone(page).getByTestId("aa-start-recording").click();
    await plusMinute(page);
    await expect(phone(page).getByTestId("aa-state").first()).toContainText("Waiting for GPS");
    await expect(phone(page)).not.toContainText("Sent to your coach");
    await expect(phone(page)).not.toContainText("Location precise");
    await lockToggle(page);
    await expect(phone(page).getByTestId("aa-activity")).toContainText(/Waiting for GPS|Nothing recorded until GPS is back/);
    await expect(phone(page).getByTestId("aa-activity")).not.toContainText("All readings sent");
    await phone(page).getByTestId("aa-unlock").click();
    // A position: recording again.
    await controls(page).getByRole("radio", { name: "Position" }).click();
    await plusMinute(page);
    await expect(phone(page).getByTestId("aa-state").first()).toContainText("Recording");
    // Lost again with a backlog offline: both the interruption and the backlog are said.
    await controls(page).getByRole("radio", { name: "Offline" }).click();
    await plusMinute(page);
    await controls(page).getByRole("radio", { name: "Searching" }).click();
    await expect(phone(page).getByTestId("aa-state").first()).toContainText("Waiting for GPS");
    await lockToggle(page);
    await expect(phone(page).getByTestId("aa-activity")).toContainText(/6\d readings/);
    if (concept !== "pass") await expect(phone(page).getByTestId("aa-activity")).toContainText("Nothing recorded until GPS is back");
  });
}

/** Text or boxes inside the phone that run past its inner edges, or content clipped by an element (#196). */
async function phoneOverflow(page: Page): Promise<string[]> {
  return phone(page).getByTestId("aa-scroll").evaluate((root) => {
    const box = root.getBoundingClientRect();
    const left = box.left + root.clientLeft;
    const right = left + root.clientWidth;
    const out: string[] = [];
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const el = n.parentElement;
      const text = n.textContent?.trim() ?? "";
      if (!el || !text || el.closest(".sr-only")) continue;
      const range = document.createRange();
      range.selectNodeContents(n);
      for (const r of Array.from(range.getClientRects())) {
        if (r.width > 0 && (r.left < left - 1 || r.right > right + 1)) out.push(`“${text.slice(0, 30)}” ${Math.round(r.left - left)}…${Math.round(r.right - left)} of ${Math.round(right - left)}`);
      }
    }
    for (const el of Array.from(root.querySelectorAll<HTMLElement>("*"))) {
      if (el.closest(".sr-only")) continue; // visually hidden on purpose
      const ox = getComputedStyle(el).overflowX;
      if (ox !== "visible" && el.scrollWidth > el.clientWidth + 1) out.push(`clipped in <${el.tagName.toLowerCase()} class="${String(el.className).slice(0, 50)}">`);
    }
    return out;
  });
}

for (const size of [{ width: 320, height: 568 }, { width: 390, height: 844 }]) {
  for (const concept of CONCEPTS) {
    test(`concept ${concept} at ${size.width}×${size.height}: the pass, the match number and an hour-long timer fit inside the phone (#196)`, async ({ page }) => {
      await page.setViewportSize(size);
      for (const theme of ["dark", "outdoor"]) {
        await page.goto(`/athlete-app/${concept}?theme=${theme}`);
        await controls(page).getByRole("radio", { name: "Session code" }).click();
        await joinAsJordan(page, concept);
        await expect(phone(page).getByTestId("aa-match")).toBeVisible();
        expect(await phoneOverflow(page), `${theme}: match view`).toEqual([]);
        await controls(page).getByTestId("aa-coach-approve").click();
        expect(await phoneOverflow(page), `${theme}: joined`).toEqual([]);
        await phone(page).getByTestId("aa-start-recording").click();
        for (let i = 0; i < 60; i++) await plusMinute(page);
        await expect(phone(page).getByTestId("aa-timer")).toHaveText(/^1:0\d:\d\d$/);
        expect(await phoneOverflow(page), `${theme}: an hour of recording`).toEqual([]);
        await lockToggle(page);
        expect(await phoneOverflow(page), `${theme}: Lock Screen`).toEqual([]);
        await phone(page).getByTestId("aa-unlock").click();
        await controls(page).getByTestId("aa-coach-end").click();
        expect(await phoneOverflow(page), `${theme}: receipt`).toEqual([]);
      }
    });
  }
}

for (const concept of CONCEPTS) {
  test(`concept ${concept}: keyboard focus stays in the stop sheet; Escape keeps recording and returns to Stop (#197)`, async ({ page }) => {
    await page.goto(`/athlete-app/${concept}`);
    await join(page, concept);
    await phone(page).getByTestId("aa-start-recording").click();
    const inDialog = () => page.evaluate(() => !!document.activeElement?.closest('[role="alertdialog"]'));
    await phone(page).getByTestId("aa-stop").focus();
    await page.keyboard.press("Enter");
    const sheet = phone(page).getByRole("alertdialog");
    await expect(sheet).toBeVisible();
    await expect(sheet.getByRole("button", { name: "Keep recording" })).toBeFocused();
    for (let i = 0; i < 4; i++) {
      await page.keyboard.press("Tab");
      expect(await inDialog()).toBe(true);
    }
    for (let i = 0; i < 4; i++) {
      await page.keyboard.press("Shift+Tab");
      expect(await inDialog()).toBe(true);
    }
    // The scenario controls behind it cannot be reached.
    expect(await controls(page).evaluate((el) => !!el.closest("[inert]"))).toBe(true);
    await page.keyboard.press("Escape");
    await expect(sheet).toHaveCount(0);
    await expect(step(page)).toHaveText("recording");
    await expect(phone(page).getByTestId("aa-stop")).toBeFocused();
    expect(await controls(page).evaluate((el) => !!el.closest("[inert]"))).toBe(false);
    // Keep recording does the same; Stop stops.
    await page.keyboard.press("Enter");
    await sheet.getByRole("button", { name: "Keep recording" }).press("Enter");
    await expect(phone(page).getByTestId("aa-stop")).toBeFocused();
    await page.keyboard.press("Enter");
    await sheet.getByTestId("aa-confirm-stop").focus();
    await page.keyboard.press("Enter");
    await expect(step(page)).not.toHaveText("recording");
  });
}

test("refined: the location prompt keeps focus, and Escape neither closes it nor answers it (#197)", async ({ page }) => {
  await page.goto("/athlete-app/refined");
  const p = phone(page);
  await p.getByTestId("aa-start-scan").click();
  await p.getByTestId("aa-simulate-scan").click();
  await p.getByTestId("aa-confirm-identity").click();
  await p.getByTestId("aa-agree").click();
  await p.getByTestId("aa-perm-continue").click();
  const prompt = p.getByTestId("aa-ios-prompt");
  await expect(prompt.getByRole("button", { name: "Allow Once" })).toBeFocused();
  for (const key of ["Shift+Tab", "Shift+Tab", "Shift+Tab", "Tab", "Tab", "Tab", "Tab", "Tab"]) {
    await page.keyboard.press(key);
    expect(await page.evaluate(() => !!document.activeElement?.closest('[data-testid="aa-ios-prompt"]'))).toBe(true);
  }
  await page.keyboard.press("Escape");
  await expect(prompt).toBeVisible();
  await expect(step(page)).toHaveText("permissions");
  await prompt.getByRole("button", { name: "Don’t Allow" }).focus();
  await page.keyboard.press("Enter");
  await expect(prompt).toHaveCount(0);
  await expect(p.getByRole("alert")).toContainText("Location is off for Kinetics");
  // Focus is on the new screen's heading, not behind it.
  expect(await p.evaluate((el) => el.contains(document.activeElement))).toBe(true);
});

test("refined: pending request times out after 10 minutes, ignores late approval, and allows a fresh attempt (#199)", async ({ page }) => {
  await page.goto("/athlete-app/refined");
  await controls(page).getByRole("radio", { name: "Session code" }).click();
  const p = phone(page);
  await p.getByTestId("aa-start-scan").click();
  await p.getByTestId("aa-simulate-scan").click();
  await p.getByText("Alex Kim", { exact: true }).click();
  await p.getByTestId("aa-confirm-identity").click();
  await p.getByTestId("aa-agree").click();
  await p.getByTestId("aa-perm-continue").click();
  await p.getByTestId("aa-ios-prompt").getByRole("button", { name: "Allow While Using App" }).click();
  await expect(step(page)).toHaveText("waiting");

  // Advancing 9 minutes leaves the request pending; the 10th minute expires it.
  for (let i = 0; i < 9; i++) await plusMinute(page);
  await expect(step(page)).toHaveText("waiting");
  await plusMinute(page);
  await expect(step(page)).toHaveText("requestExpired");
  await expect(p.getByTestId("aa-request-expired")).toContainText("10 minutes");

  // Late approval cannot join an expired request.
  await expect(controls(page).getByTestId("aa-coach-approve")).toHaveAttribute("aria-disabled", "true");
  await controls(page).getByTestId("aa-coach-approve").click({ force: true });
  await expect(step(page)).toHaveText("requestExpired");

  // Starting again creates a fresh attempt that can be approved.
  await p.getByTestId("aa-request-expired-again").click();
  await expect(step(page)).toHaveText("start");
  await p.getByTestId("aa-start-scan").click();
  await p.getByTestId("aa-simulate-scan").click();
  await p.getByText("Alex Kim", { exact: true }).click();
  await p.getByTestId("aa-confirm-identity").click();
  await p.getByTestId("aa-agree").click();
  await p.getByTestId("aa-perm-continue").click();
  await p.getByTestId("aa-ios-prompt").getByRole("button", { name: "Allow While Using App" }).click();
  await expect(step(page)).toHaveText("waiting");
  await controls(page).getByTestId("aa-coach-approve").click();
  await expect(step(page)).toHaveText("joined");
});

for (const concept of ["refined", "glance"] as const) {
  test(`concept ${concept}: per-second timer and offline queue ticks do not mutate aria-live regions; state transitions announce concisely (#200)`, async ({ page }) => {
    await page.goto(`/athlete-app/${concept}`);
    await join(page, concept);
    await phone(page).getByTestId("aa-start-recording").click();
    await expect(step(page)).toHaveText("recording");
    await expect(page.getByTestId("aa-live-status")).toHaveText("Recording. Sending to your coach.");

    // Observe every aria-live region in the preview across several online ticks.
    await page.evaluate(() => {
      const root = document.querySelector('[data-testid="athlete-app-preview"]')!;
      const log: string[] = [];
      (window as unknown as { __liveMutations: string[] }).__liveMutations = log;
      const obs = new MutationObserver((records) => {
        for (const r of records) {
          const el = (r.target instanceof Element ? r.target : r.target.parentElement)?.closest("[aria-live]");
          if (el) log.push(el.textContent?.trim() ?? "");
        }
      });
      obs.observe(root, { subtree: true, childList: true, characterData: true });
      (window as unknown as { __liveObs: MutationObserver }).__liveObs = obs;
    });

    const beforeTimer = await phone(page).getByTestId("aa-timer").textContent();
    await plusMinute(page);
    await plusMinute(page);
    await plusMinute(page);
    await expect(phone(page).getByTestId("aa-timer")).not.toHaveText(beforeTimer ?? "");
    const onlineMutations = await page.evaluate(() => (window as unknown as { __liveMutations: string[] }).__liveMutations.slice());
    expect(onlineMutations).toEqual([]);

    // Transition to offline: exactly one concise announcement, then further ticks add queued readings without mutating aria-live.
    await controls(page).getByRole("radio", { name: "Offline" }).click();
    await expect(page.getByTestId("aa-live-status")).toContainText("No connection");
    await page.evaluate(() => {
      (window as unknown as { __liveMutations: string[] }).__liveMutations.length = 0;
    });
    await plusMinute(page);
    await plusMinute(page);
    const offlineTickMutations = await page.evaluate(() => (window as unknown as { __liveMutations: string[] }).__liveMutations.slice());
    expect(offlineTickMutations).toEqual([]);

    // GPS loss, GPS recovery, and stop produce concise status announcements.
    await controls(page).getByRole("radio", { name: "Searching" }).click();
    await expect(page.getByTestId("aa-live-status")).toContainText("Position lost");
    await controls(page).getByRole("radio", { name: "Position" }).click();
    await expect(page.getByTestId("aa-live-status")).toContainText("Recording on phone");
    await phone(page).getByTestId("aa-stop").click();
    await phone(page).getByTestId("aa-confirm-stop").click();
    await expect(page.getByTestId("aa-live-status")).toContainText("You stopped sharing");

    await page.evaluate(() => (window as unknown as { __liveObs: MutationObserver }).__liveObs.disconnect());
  });
}

