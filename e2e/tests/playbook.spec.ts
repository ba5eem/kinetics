import { YARD_M } from "@kinetics/field";
import { ROUTES, actionFromTemplate, newPlay, type StoredPlay } from "@kinetics/playbook";
import { type Page } from "@playwright/test";
import { expect, test, token } from "./auth";
import { API_PORT } from "../playwright.config";

/**
 * P06-M03 digital playbook: the play editor (D-039) — the Field view (whiteboard with the
 * timing lanes under it) and the Card view (assignment table, printable card) edit and save
 * the same play document through the production API.
 */
const API = `http://127.0.0.1:${API_PORT}`;
const auth = { get authorization() { return `Bearer ${token()}`; } }; // read when used, after setup

async function stored(page: Page, id: string): Promise<StoredPlay> {
  return (await page.request.get(`/v1/playbook/plays/${id}`)).json();
}
const save = async (page: Page) => {
  await page.getByTestId("save").click();
  await expect(page.getByTestId("save-state")).toContainText("Saved");
};
/** Centre of an element on screen. */
async function centre(page: Page, sel: string) {
  const b = (await page.locator(sel).first().boundingBox())!;
  return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
}

test("collections and plays: create in the app, open in both views, reorder, delete", async ({ page }) => {
  await page.goto("/playbook");
  await page.getByTestId("collection-name").fill(`E2E install ${Date.now()}`);
  await page.getByTestId("collection-create").click();
  await expect(page.getByTestId("playbook-collection")).toBeVisible();
  for (const [name, off] of [["Doubles go", "gun-2x2"], ["I power", "i-form"]] as const) {
    await page.getByTestId("play-name").fill(name);
    await page.getByTestId("play-offense").selectOption(off);
    await page.getByTestId("play-create").click();
    await expect(page.locator(`[data-testid="play-tile"][data-name="${name}"]`)).toBeVisible();
  }
  await expect(page.getByTestId("play-tile")).toHaveCount(2);
  // Reorder: the second play moves first.
  await page.getByRole("button", { name: "Move I power earlier" }).click();
  await expect(page.getByTestId("play-tile").first()).toHaveAttribute("data-name", "I power");
  // Both views open the same play.
  for (const c of ["field", "card"]) {
    await page.getByTestId("play-tile").first().getByTestId(`open-${c}`).click();
    await expect(page.locator('[data-testid="play-title"]:visible')).toHaveText("I power");
    // Pages left are kept alive (hidden): count what is visible.
    await expect(page.locator('[data-testid="play-player"]:visible')).toHaveCount(11);
    await page.goBack();
  }
  // Delete asks first.
  await page.getByTestId("play-tile").first().getByTestId("play-delete").click();
  await page.getByTestId("play-delete-confirm").click();
  await expect(page.getByTestId("play-tile")).toHaveCount(1);
});

test("a stale delete confirmation keeps a play that was moved or edited elsewhere (audit #51)", async ({ page, browser }) => {
  const mk = async (name: string) => (await page.request.post(`/v1/playbook/collections`, { headers: auth, data: { name: `${name} ${Date.now()}` } })).json();
  const a = await mk("E2E stale A");
  const b = await mk("E2E stale B");
  const p: StoredPlay = await (await page.request.post(`/v1/playbook/collections/${a.id}/plays`, { headers: auth, data: { document: newPlay("Stale spot", "gun-2x2", "d-43") } })).json();
  const tile = page.locator('[data-testid="play-tile"][data-name="Stale spot"]');
  // A second coach, in another browser context, with the organization's coach token.
  const other = await browser.newContext();
  const second = await other.newPage();

  // 1. Edited elsewhere between the prompt and the confirmation.
  await page.goto(`/playbook/${a.id}`);
  await tile.getByTestId("play-delete").click();
  await expect(tile.getByTestId("play-delete-confirm")).toBeVisible();
  const edit = await second.request.put(`${API}/v1/playbook/plays/${p.id}`, { headers: auth, data: { document: { ...p.document, formation: null }, version: 1 } });
  expect(edit.status()).toBe(200);
  await tile.getByTestId("play-delete-confirm").click();
  await expect(page.getByRole("alert").filter({ hasText: "Not deleted" })).toContainText("now version 2");
  // The tile is refreshed and asks again.
  await expect(tile).toContainText("version 2");
  await expect(tile.getByTestId("play-delete")).toBeVisible();
  expect((await page.request.get(`/v1/playbook/plays/${p.id}`)).status()).toBe(200);

  // 2. Moved elsewhere between the prompt and the confirmation.
  await tile.getByTestId("play-delete").click();
  expect((await second.request.post(`${API}/v1/playbook/plays/${p.id}/move`, { headers: auth, data: { collectionId: b.id } })).status()).toBe(200);
  await tile.getByTestId("play-delete-confirm").click();
  await expect(page.getByRole("alert").filter({ hasText: "moved to another collection" })).toBeVisible();
  await expect(tile).toHaveCount(0);
  expect(await (await page.request.get(`/v1/playbook/plays/${p.id}`)).json()).toMatchObject({ collectionId: b.id, version: 2 });

  // 3. The unchanged, confirmed play still deletes.
  await page.goto(`/playbook/${b.id}`);
  await tile.getByTestId("play-delete").click();
  await tile.getByTestId("play-delete-confirm").click();
  await expect(tile).toHaveCount(0);
  expect((await page.request.get(`/v1/playbook/plays/${p.id}`)).status()).toBe(404);
  await other.close();
});

async function newStoredPlay(page: Page, doc = newPlay("Test play", "gun-2x2", "d-43")) {
  const c = await (await page.request.post(`/v1/playbook/collections`, { headers: auth, data: { name: `E2E ${Date.now()}` } })).json();
  const p: StoredPlay = await (await page.request.post(`/v1/playbook/collections/${c.id}/plays`, { headers: auth, data: { document: doc } })).json();
  return p;
}

test("Field view: draw a route by taps, drag and key-move a player, add a note, animate, save and reload", async ({ page }) => {
  const play = await newStoredPlay(page);
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.setViewportSize({ width: 1366, height: 900 });
  await page.goto(`/playbook/plays/${play.id}`);
  await expect(page.getByTestId("play-player")).toHaveCount(22);

  // Route: tap Z, two points downfield, then the last point again to finish.
  await page.getByRole("radio", { name: "Route" }).click();
  const z = await centre(page, '[data-testid="play-player"][data-label="Z"]');
  await page.mouse.click(z.x, z.y);
  // Clear of the defenders (a corner lines up 7 yd in front of Z).
  await page.mouse.click(z.x + 40, z.y);
  await page.mouse.click(z.x + 40, z.y - 90);
  await page.mouse.click(z.x + 40, z.y - 90);
  await expect(page.getByTestId("play-action")).toHaveCount(1);
  await expect(page.getByTestId("inspector-action")).toHaveCount(1);

  // Drag H with the Move tool: its alignment changes.
  await page.getByRole("radio", { name: "Move" }).click();
  const hSel = '[data-testid="play-player"][data-label="H"]';
  const hx0 = Number(await page.locator(hSel).getAttribute("data-x"));
  const h = await centre(page, hSel);
  await page.mouse.move(h.x, h.y);
  await page.mouse.down();
  await page.mouse.move(h.x - 30, h.y, { steps: 5 });
  await page.mouse.move(h.x - 60, h.y, { steps: 5 });
  await page.mouse.up();
  expect(Number(await page.locator(hSel).getAttribute("data-x"))).toBeLessThan(hx0 - 1);

  // Keyboard: the focused player moves half a yard per arrow press.
  const ySel = '[data-testid="play-player"][data-label="Y"]';
  const yx0 = Number(await page.locator(ySel).getAttribute("data-x"));
  await page.locator(ySel).focus();
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("ArrowRight");
  await expect.poll(async () => Number(await page.locator(ySel).getAttribute("data-x"))).toBeCloseTo(yx0 + YARD_M, 1);

  // Note: tap the field, type, add.
  await page.getByRole("radio", { name: "Note" }).click();
  await page.mouse.click(z.x + 250, z.y - 40);
  await page.getByTestId("note-text").fill("Hot read");
  await page.getByTestId("note-add").click();
  await expect(page.getByTestId("play-note")).toHaveCount(1);

  // Animate to the end: Z ends where its route ends.
  await page.getByTestId("play-button").click();
  await expect(page.getByTestId("play-button")).toHaveText("▶ Play", { timeout: 15_000 });
  await expect(page.getByTestId("playback-time")).not.toHaveText("alignment");

  // Undo and redo the note.
  await page.getByTestId("undo").click();
  await expect(page.getByTestId("play-note")).toHaveCount(0);
  await page.getByTestId("redo").click();
  await expect(page.getByTestId("play-note")).toHaveCount(1);

  await save(page);
  const s = await stored(page, play.id);
  expect(s.version).toBe(2);
  expect(s.document.actions).toHaveLength(1);
  expect(s.document.actions[0]!.points).toHaveLength(2);
  expect(s.document.notesOnField[0]!.text).toBe("Hot read");
  await page.reload();
  await expect(page.getByTestId("play-action")).toHaveCount(1);
  await expect(page.getByTestId("play-note")).toHaveCount(1);
  expect(errors).toEqual([]);
});

test("Card view: assignments, alignment and motion from the table; the Field view keeps the unsaved changes", async ({ page }) => {
  const play = await newStoredPlay(page, newPlay("Card play", "gun-2x2"));
  await page.goto(`/playbook/plays/${play.id}?view=card`);
  await expect(page.getByTestId("assign-row")).toHaveCount(11);
  const row = (l: string) => page.locator(`[data-testid="assign-row"][data-label="${l}"]`);
  await row("X").getByTestId("assign-select").selectOption("out");
  await row("Z").getByTestId("assign-select").selectOption("post");
  await row("H").getByTestId("motion-select").selectOption("motion-across");
  await row("H").getByTestId("assign-select").selectOption("flat");
  // QB 7 yd deep, typed.
  await row("QB").getByTestId("depth").fill("7");
  await row("QB").getByTestId("depth").press("Enter");
  await expect(page.getByTestId("play-action")).toHaveCount(4);
  await expect(page.locator('[data-testid="play-action"][data-kind="motion"]')).toHaveCount(1);
  // Switching views keeps the unsaved play: the field shows the same four movements, and a lane each.
  await page.getByRole("radio", { name: "Field" }).click();
  await expect(page).toHaveURL(new RegExp(`/playbook/plays/${play.id}$`));
  await expect(page.getByTestId("play-action")).toHaveCount(4);
  // X, Z and H move; QB (the row last edited, still chosen) has a lane too.
  await expect(page.getByTestId("lane")).toHaveCount(4);
  await expect(page.getByTestId("save-state")).toContainText("Unsaved");
  await page.getByRole("radio", { name: "Card" }).click();
  await expect(page).toHaveURL(/view=card/);
  await save(page);
  const s = await stored(page, play.id);
  const qb = s.document.players.find((p) => p.label === "QB")!;
  expect(qb.x).toBeCloseTo(-7 * YARD_M, 1);
  const h = s.document.players.find((p) => p.label === "H")!;
  expect(s.document.actions.filter((a) => a.playerId === h.id).map((a) => a.kind)).toEqual(["motion", "route"]);
  // Flip swaps the sides of the routes.
  await expect(row("X").getByTestId("assign-select")).toHaveValue("out");
  await page.getByTestId("mirror").click();
  await expect(row("X").locator("select").first()).toHaveValue("right");
});

test("timing lanes: a lane per moving player; keys shift a movement in time; moments; a stale save is refused", async ({ page, browser }) => {
  const doc = newPlay("Timeline play", "gun-trips");
  const play = await newStoredPlay(page, doc);
  await page.goto(`/playbook/plays/${play.id}?view=card`);
  const row = (l: string) => page.locator(`[data-testid="assign-row"][data-label="${l}"]`);
  await row("Z").getByTestId("assign-select").selectOption("go");
  await row("Y").getByTestId("assign-select").selectOption("curl");
  await save(page);

  await page.getByRole("radio", { name: "Field" }).click();
  await expect(page.getByTestId("lane")).toHaveCount(2);
  await page.getByTestId("lanes-all").click();
  await expect(page.getByTestId("lane")).toHaveCount(11);
  const bar = page.getByTestId("lane-bar").first();
  const s0 = Number(await bar.getAttribute("data-start"));
  await bar.focus();
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("ArrowRight");
  await expect.poll(async () => Number(await bar.getAttribute("data-start"))).toBeCloseTo(s0 + 0.2, 2);
  await expect(page.getByTestId("action-delay")).toHaveValue("0.2");
  await page.getByTestId("moment-Snap").click();
  await expect(page.getByTestId("playback-time")).toHaveText("snap");
  await page.getByTestId("moment-+1 s").click();
  await expect(page.getByTestId("playback-time")).toHaveText("+1.0 s");

  // Another editor saves first: this save is refused, nothing is overwritten.
  const other = await browser.newPage();
  await other.goto(`http://localhost:${new URL(page.url()).port}/playbook/plays/${play.id}?view=card`);
  await other.locator('[data-testid="assign-row"][data-label="X"]').getByTestId("assign-select").selectOption("slant");
  await other.getByTestId("save").click();
  await expect(other.getByTestId("save-state")).toContainText("Saved");
  await page.getByTestId("save").click();
  await expect(page.getByTestId("editor-message")).toContainText("changed elsewhere");
  const s = await stored(page, play.id);
  expect(s.document.actions.map((a) => a.delayS)).not.toContain(0.2);
  await page.getByRole("button", { name: "Load the saved version" }).click();
  await expect(page.getByTestId("lane")).toHaveCount(11);
  await expect(page.getByTestId("lane-bar")).toHaveCount(3);
  await other.close();
});

/** Holds the editor's save (a server action POST to the play page) for `ms` before it is sent. */
async function delaySaves(page: Page, playId: string, ms: number) {
  await page.route((u) => u.pathname === `/playbook/plays/${playId}`, async (route) => {
    if (route.request().method() === "POST" && route.request().headers()["next-action"]) await new Promise((r) => setTimeout(r, ms));
    await route.fallback();
  });
}

test("edits made while a save is in flight survive it, unsaved, and are saved next (#48)", async ({ page }) => {
  const play = await newStoredPlay(page, newPlay("Race play", "gun-2x2"));
  await page.goto(`/playbook/plays/${play.id}?view=card`);
  const notes = page.getByTestId("play-notes");
  const row = (l: string) => page.locator(`[data-testid="assign-row"][data-label="${l}"]`);
  await delaySaves(page, play.id, 1500);

  // Plain path first: nothing changes during the save.
  await notes.fill("A");
  await save(page);
  expect((await stored(page, play.id)).document.notes).toBe("A");

  // Edit the notes and an assignment while the save is held.
  await notes.fill("AB");
  await page.getByTestId("save").click();
  await expect(page.getByTestId("save-state")).toHaveText("Saving…");
  await notes.fill("ABC");
  await row("X").getByTestId("assign-select").selectOption("out");
  await expect(page.getByTestId("editor-message")).toContainText("not saved yet");
  await expect(notes).toHaveValue("ABC");
  await expect(row("X").getByTestId("assign-select")).toHaveValue("out");
  await expect(page.getByTestId("save-state")).toContainText("Unsaved");
  const mid = await stored(page, play.id);
  expect(mid.document.notes).toBe("AB");
  // The next save builds on the version just returned (no conflict), and a reload has both changes.
  await save(page);
  expect((await stored(page, play.id)).version).toBe(mid.version + 1);
  await page.reload();
  await expect(notes).toHaveValue("ABC");
  await expect(row("X").getByTestId("assign-select")).toHaveValue("out");

  // Undo during a pending save: the undone document stays, unsaved; redo returns to what was saved.
  await notes.fill("ABCD");
  await page.getByTestId("save").click();
  await expect(page.getByTestId("save-state")).toHaveText("Saving…");
  await page.getByTestId("undo").click();
  const undone = await notes.inputValue();
  expect(undone).not.toBe("ABCD");
  await expect(page.getByTestId("editor-message")).toContainText("not saved yet");
  await expect(notes).toHaveValue(undone);
  await expect(page.getByTestId("save-state")).toContainText("Unsaved");
  await page.getByTestId("redo").click();
  await expect(notes).toHaveValue("ABCD");
  await expect(page.getByTestId("save-state")).toContainText("Saved");
  expect((await stored(page, play.id)).document.notes).toBe("ABCD");
});

test("keyboard Save keeps a typed number without leaving the field; a value that is not a number is not saved (#49)", async ({ page }) => {
  const play = await newStoredPlay(page, newPlay("Typed play", "gun-2x2"));
  await page.goto(`/playbook/plays/${play.id}?view=card`);
  const row = (l: string) => page.locator(`[data-testid="assign-row"][data-label="${l}"]`);
  await row("X").getByTestId("assign-select").selectOption("go");
  await save(page);
  const qbOf = async () => (await stored(page, play.id)).document.players.find((p) => p.label === "QB")!;
  const xAction = async () => {
    const s = await stored(page, play.id);
    const x = s.document.players.find((p) => p.label === "X")!;
    return s.document.actions.find((a) => a.playerId === x.id && a.kind !== "motion")!;
  };
  const cases: [string, string, string, () => Promise<void>][] = [
    ["QB", "depth", "Control+s", async () => expect((await qbOf()).x).toBeCloseTo(-8 * YARD_M, 2)],
    ["QB", "split", "Meta+s", async () => expect(Math.abs((await qbOf()).y)).toBeCloseTo(2 * YARD_M, 2)],
    ["X", "speed", "Control+s", async () => expect((await xAction()).speedMps).toBeCloseTo((12 * 1609.344) / 3600, 2)],
    ["X", "delay", "Meta+s", async () => expect((await xAction()).delayS).toBeCloseTo(0.5, 3)],
  ];
  const values: Record<string, string> = { depth: "8", split: "2", speed: "12", delay: "0.5" };
  for (const [label, field, keys, check] of cases) {
    const input = row(label).getByTestId(field);
    await input.fill(values[field]!);
    await expect(page.getByTestId("save-state")).toContainText("Unsaved");
    await input.press(keys);
    await expect(page.getByTestId("save-state")).toContainText("Saved");
    await expect(input).toBeFocused();
    await expect(input).toHaveValue(values[field]!);
    await check();
  }
  // A reload shows 8 yd off the line (about −7.32 m stored for an offensive player).
  await page.reload();
  await expect(row("QB").getByTestId("depth")).toHaveValue("8");
  expect((await qbOf()).x).toBeCloseTo(-7.315, 2);

  // Not a number: it stays visible, the save is refused with a message, nothing is stored.
  const before = await stored(page, play.id);
  const depth = row("QB").getByTestId("depth");
  await depth.fill("");
  await depth.press("Control+s");
  await expect(page.getByTestId("editor-message")).toContainText("Not saved");
  await expect(page.getByTestId("save-state")).toContainText("Unsaved");
  await expect(depth).toHaveValue("");
  await expect(depth).toHaveAttribute("aria-invalid", "true");
  expect((await stored(page, play.id)).version).toBe(before.version);
  await depth.press("Escape");
  await expect(depth).toHaveValue("8");
  await expect(page.getByTestId("save-state")).toContainText("Saved");
});

test("leaving a play with unsaved changes asks first; history returns to the draft (#50)", async ({ page }) => {
  test.setTimeout(90_000);
  const play = await newStoredPlay(page, newPlay("Leave play", "gun-2x2"));
  const vis = (id: string) => page.locator(`[data-testid="${id}"]:visible`);
  const notes = vis("play-notes");
  const link = (name: string) => page.locator('[data-testid="play-editor"]:visible').getByRole("link", { name, exact: true });
  let prompts = 0;
  let answer = false;
  page.on("dialog", async (d) => {
    // A full page load (page.goto) with unsaved changes meets the browser's own leave prompt: leave.
    if (d.type() === "beforeunload") return d.accept();
    prompts++;
    expect(d.message()).toContain("unsaved changes");
    if (answer) await d.accept();
    else await d.dismiss();
  });

  // Open the play from its collection, so history has the collection before it.
  await page.goto(`/playbook/${play.collectionId}`);
  await page.locator('[data-testid="play-tile"][data-name="Leave play"]').getByTestId("open-card").click();
  await expect(notes).toBeVisible();

  // A clean play leaves without asking; switching views never asks.
  await page.getByRole("radio", { name: "Field" }).click();
  await page.getByRole("radio", { name: "Card" }).click();
  await link("Playbook").click();
  await expect(vis("playbook-collection")).toBeVisible();
  expect(prompts).toBe(0);
  await page.goBack();
  await expect(notes).toBeVisible();

  // Unsaved: both header links ask; Cancel keeps the draft and the undo history.
  await notes.fill("Draft one");
  await page.getByRole("radio", { name: "Field" }).click();
  await page.getByRole("radio", { name: "Card" }).click();
  expect(prompts).toBe(0);
  for (const name of ["Playbook", "Kinetics"]) {
    await link(name).click();
    await expect.poll(() => prompts).toBe(1);
    prompts = 0;
    await expect(page).toHaveURL(new RegExp(`/playbook/plays/${play.id}`));
    await expect(notes).toHaveValue("Draft one");
    await expect(vis("save-state")).toContainText("Unsaved");
  }
  await vis("undo").click();
  await expect(notes).not.toHaveValue("Draft one");
  await vis("redo").click();
  await expect(notes).toHaveValue("Draft one");

  // Browser Back (no prompt: the page is kept) and Forward return to the same draft.
  await page.goBack();
  await expect(vis("playbook-collection")).toBeVisible();
  await page.goForward();
  await expect(notes).toHaveValue("Draft one");
  await expect(vis("save-state")).toContainText("Unsaved");

  // A full page load elsewhere and Back: the draft of this tab is restored, and can be discarded.
  await page.goto("/playbook");
  await page.goBack();
  await expect(notes).toHaveValue("Draft one");
  await expect(vis("editor-message")).toContainText("restored");
  await vis("discard-draft").click();
  await expect(notes).toHaveValue("");
  await expect(vis("save-state")).toContainText("Saved");

  // Leaving with OK discards: coming back shows the saved play.
  await notes.fill("Draft two");
  answer = true;
  await link("Playbook").click();
  await expect(vis("playbook-collection")).toBeVisible();
  expect(prompts).toBe(1);
  await page.goBack();
  await expect(notes).toHaveValue("");
  await expect(vis("save-state")).toContainText("Saved");
  expect((await stored(page, play.id)).document.notes).toBe("");
});

test("undo after a save returns to the saved version; gestures and a loaded conflict start new undo steps (#62)", async ({ page, browser }) => {
  const play = await newStoredPlay(page, newPlay("Undo play", "gun-2x2"));
  await page.goto(`/playbook/plays/${play.id}?view=card`);
  const notes = page.getByTestId("play-notes");
  const state = page.getByTestId("save-state");
  const row = (l: string) => page.locator(`[data-testid="assign-row"][data-label="${l}"]`);

  // Notes: the first edit after a save is its own undo step; undo shows the saved version as Saved; redo restores it.
  await notes.fill("before");
  await save(page);
  await notes.fill("before after");
  await expect(state).toContainText("Unsaved");
  await page.getByTestId("undo").click();
  await expect(notes).toHaveValue("before");
  await expect(state).toContainText("Saved");
  await page.getByTestId("redo").click();
  await expect(notes).toHaveValue("before after");
  await expect(state).toContainText("Unsaved");
  await save(page);

  // A label: same rule across a save.
  const label = row("X").getByLabel("Label of X");
  await label.fill("XA");
  await save(page);
  await page.getByLabel("Label of XA").fill("XB");
  await page.getByTestId("undo").click();
  await expect(page.getByLabel("Label of XA")).toBeVisible();
  await expect(state).toContainText("Saved");

  // A lane adjustment: same rule across a save.
  await row("XA").getByTestId("assign-select").selectOption("go");
  await save(page);
  await page.getByRole("radio", { name: "Field" }).click();
  const bar = page.getByTestId("lane-bar").first();
  await bar.focus();
  await page.keyboard.press("ArrowRight");
  await expect(bar).toHaveAttribute("data-start", "0.10");
  await save(page);
  await bar.focus();
  await page.keyboard.press("ArrowRight");
  await expect(bar).toHaveAttribute("data-start", "0.20");
  await page.getByTestId("undo").click();
  await expect(bar).toHaveAttribute("data-start", "0.10");
  await expect(state).toContainText("Saved");

  // A conflict: after loading the other editor's version, the first edit is undoable back to it.
  const other = await browser.newPage();
  await other.goto(`http://localhost:${new URL(page.url()).port}/playbook/plays/${play.id}?view=card`);
  await other.getByTestId("play-notes").fill("theirs");
  await other.getByTestId("save").click();
  await expect(other.getByTestId("save-state")).toContainText("Saved");
  await other.close();
  await page.getByRole("radio", { name: "Card" }).click();
  await notes.fill("mine");
  await page.getByTestId("save").click();
  await expect(page.getByTestId("editor-message")).toContainText("changed elsewhere");
  await page.getByRole("button", { name: "Load the saved version" }).click();
  await expect(notes).toHaveValue("theirs");
  await notes.fill("theirs, edited");
  await page.getByTestId("undo").click();
  await expect(notes).toHaveValue("theirs");
  await expect(state).toContainText("Saved");
});

test("work in progress survives view switches; undoing its player cancels it safely (#52)", async ({ page }) => {
  // Offense only, so defenders can be added.
  const play = await newStoredPlay(page, newPlay("WIP play", "gun-2x2"));
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.setViewportSize({ width: 1366, height: 900 });
  await page.goto(`/playbook/plays/${play.id}`);
  await expect(page.getByTestId("play-player")).toHaveCount(11);

  // A partial route: Field → Card (said, not lost) → Field, then finished.
  await page.getByRole("radio", { name: "Route" }).click();
  const z = await centre(page, '[data-testid="play-player"][data-label="Z"]');
  await page.mouse.click(z.x, z.y);
  await page.mouse.click(z.x + 40, z.y);
  await expect(page.getByTestId("draft-status")).toContainText("1 point");
  await page.getByRole("radio", { name: "Card" }).click();
  await expect(page.getByTestId("pending-work")).toContainText("a route for Z (1 point)");
  await page.getByRole("radio", { name: "Field" }).click();
  await expect(page.getByTestId("draft-status")).toContainText("1 point");
  await expect(page.getByTestId("play-draft")).toHaveAttribute("data-points", "1");
  await page.mouse.click(z.x + 40, z.y - 90);
  await page.getByTestId("draft-done").click();
  await expect(page.getByTestId("play-action")).toHaveCount(1);

  // A note being typed: kept across the switch, or discarded from the Card view.
  await page.getByRole("radio", { name: "Note" }).click();
  await page.mouse.click(z.x + 250, z.y - 40);
  await page.getByTestId("note-text").fill("Read the safety");
  await page.getByRole("radio", { name: "Card" }).click();
  await expect(page.getByTestId("pending-work")).toContainText("Read the safety");
  await page.getByRole("radio", { name: "Field" }).click();
  await expect(page.getByTestId("note-text")).toHaveValue("Read the safety");
  await page.getByRole("radio", { name: "Card" }).click();
  await page.getByTestId("pending-discard").click();
  await expect(page.getByTestId("pending-work")).toHaveCount(0);
  await page.getByRole("radio", { name: "Field" }).click();
  await expect(page.getByTestId("note-form")).toHaveCount(0);

  // A motion for a new defender; undoing the defender cancels the path. Done never reaches a missing player.
  await page.getByTestId("add-defense").click();
  await page.getByRole("radio", { name: "Motion" }).click();
  const d = page.locator('[data-testid="play-player"][data-label="D"]');
  const dc = await centre(page, '[data-testid="play-player"][data-label="D"]');
  await page.mouse.click(dc.x, dc.y);
  await page.mouse.click(dc.x + 40, dc.y + 20);
  await expect(page.getByTestId("draft-status")).toContainText("Drawing a motion for D: 1 point");
  await page.getByTestId("undo").click();
  await expect(d).toHaveCount(0);
  await expect(page.getByTestId("draft-status")).toHaveCount(0);
  await expect(page.getByTestId("draft-done")).toHaveCount(0);
  // The same id comes back with a new defender: no path is attached to it.
  await page.getByTestId("add-defense").click();
  await expect(d).toHaveCount(1);
  await expect(page.getByTestId("play-draft")).toHaveCount(0);
  await expect(page.getByTestId("play-action")).toHaveCount(1);
  expect(errors).toEqual([]);
});

test("keyboard alone: a two-turn route, a cancelled draft, and a field note added, edited, moved and removed (#58)", async ({ page }) => {
  const play = await newStoredPlay(page);
  await page.setViewportSize({ width: 1366, height: 900 });
  await page.goto(`/playbook/plays/${play.id}`);
  await expect(page.getByTestId("play-player")).toHaveCount(22);
  const player = (l: string) => page.locator(`[data-testid="play-player"][data-label="${l}"]`);
  const status = page.getByTestId("draft-status");

  // Route tool by keyboard (arrow keys choose in the tool group).
  await page.getByRole("radio", { name: "Move" }).focus();
  await page.keyboard.press("ArrowRight");
  await expect(page.getByRole("radio", { name: "Route" })).toHaveAttribute("aria-checked", "true");
  const zx = await player("Z").getAttribute("data-x");
  const zy = await player("Z").getAttribute("data-y");
  await player("Z").focus();
  await page.keyboard.press("Enter");
  await expect(status).toContainText("Drawing a route for Z: 0 points");
  await page.keyboard.press("Shift+ArrowRight");
  await page.keyboard.press("Shift+ArrowRight");
  // Z lines up 1 yd off the line: 10 yd downfield of Z is 9 yd past the line.
  await expect(status).toContainText("Cursor 9 yd past the line");
  // The alignment does not move while the cursor does.
  await expect(player("Z")).toHaveAttribute("data-x", zx!);
  await page.keyboard.press("Enter");
  await expect(status).toContainText("1 point");
  await page.keyboard.press("Shift+ArrowUp");
  await page.keyboard.press("Enter");
  await expect(status).toContainText("2 points");
  await expect(page.getByTestId("draft-cursor")).toBeAttached();
  await page.keyboard.press("Enter"); // Enter on the last point finishes
  await expect(page.getByTestId("play-action")).toHaveCount(1);
  await expect(page.getByTestId("field-said")).toContainText("Added: a route for Z with 2 points");
  await expect(player("Z")).toHaveAttribute("data-x", zx!);
  await expect(player("Z")).toHaveAttribute("data-y", zy!);

  // A draft cancelled with Escape adds nothing.
  await player("Y").focus();
  await page.keyboard.press("Enter");
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("Enter");
  await expect(status).toContainText("1 point");
  await page.keyboard.press("Escape");
  await expect(status).toHaveCount(0);
  await expect(page.getByTestId("play-action")).toHaveCount(1);

  // A note by keyboard: text and place typed, then edited, moved and removed.
  await page.getByRole("radio", { name: "Route" }).focus();
  await page.keyboard.press("ArrowRight"); // Block
  await page.keyboard.press("ArrowRight"); // Motion
  await page.keyboard.press("ArrowRight"); // Note
  await expect(page.getByRole("radio", { name: "Note" })).toHaveAttribute("aria-checked", "true");
  await page.getByTestId("note-new").focus();
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("note-text")).toBeFocused();
  await page.keyboard.type("Hot read on the blitz");
  await page.getByTestId("new-note-along").fill("8");
  await page.getByTestId("new-note-side").selectOption("left");
  await page.getByTestId("new-note-across").fill("3");
  await page.keyboard.press("Tab");
  await page.getByTestId("note-add").focus();
  await page.keyboard.press("Enter");
  const note = page.getByTestId("play-note");
  await expect(note).toHaveCount(1);
  expect(Number(await note.getAttribute("data-x"))).toBeCloseTo(8 * YARD_M, 1);
  expect(Number(await note.getAttribute("data-y"))).toBeCloseTo(-3 * YARD_M, 1);
  await expect(note).toHaveAttribute("aria-label", /^Note: Hot read on the blitz\. 8 yd past the line, 3 yd left\./);
  // Edit: Enter on the note opens it; its full text is in the field.
  await note.focus();
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("note-edit-text")).toHaveValue("Hot read on the blitz");
  await page.getByTestId("note-edit-text").fill("Hot read: blitz from the boundary side");
  await expect(note).toHaveAttribute("aria-label", /Hot read: blitz from the boundary side/);
  // Move: arrow keys on the note.
  await note.focus();
  await page.keyboard.press("Shift+ArrowRight");
  await expect.poll(async () => Number(await note.getAttribute("data-x"))).toBeCloseTo(13 * YARD_M, 1);
  // Remove, and Undo brings it back.
  await note.focus();
  await page.keyboard.press("Delete");
  await expect(note).toHaveCount(0);
  await page.getByTestId("undo").focus();
  await page.keyboard.press("Enter");
  await expect(note).toHaveCount(1);

  await page.getByTestId("save").focus();
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("save-state")).toContainText("Saved");
  const s = await stored(page, play.id);
  expect(s.document.actions).toHaveLength(1);
  expect(s.document.actions[0]!.points).toHaveLength(2);
  expect(s.document.notesOnField[0]).toMatchObject({ text: "Hot read: blitz from the boundary side" });
  expect(s.document.notesOnField[0]!.x).toBeCloseTo(13 * YARD_M, 1);
  await page.reload();
  await expect(page.getByTestId("play-action")).toHaveCount(1);
  await expect(page.getByTestId("play-note")).toHaveAttribute("aria-label", /blitz from the boundary side/);
});

/** A play with hand-made actions (play frame metres): each moves from where the player's previous one ended. */
function planned(acts: { label: string; id: string; kind: "route" | "block" | "motion"; dx: number; dy: number; speedMps: number; delayS?: number }[]) {
  const doc = newPlay("Timing play", "gun-2x2");
  for (const a of acts) {
    const p = doc.players.find((x) => x.label === a.label)!;
    const mine = doc.actions.filter((x) => x.playerId === p.id);
    const from = mine.length ? mine[mine.length - 1]!.points.at(-1)! : { x: p.x, y: p.y };
    doc.actions.push({ id: a.id, playerId: p.id, kind: a.kind, points: [{ x: from.x + a.dx, y: from.y + a.dy }], speedMps: a.speedMps, delayS: a.delayS ?? 0 });
  }
  return doc;
}
const barOf = (page: Page, i: number) => page.getByTestId("lane-bar").nth(i);
const startOf = async (page: Page, i: number) => Number(await barOf(page, i).getAttribute("data-start"));

test("lane bars move only where the timing allows: one motion, two motions, a route after the snap (#53)", async ({ page }) => {
  // H: two motions (6 m, then 3 m, at 3 m/s: −3 to −1 s and −1 to 0 s); Z: a route after the snap.
  const play = await newStoredPlay(
    page,
    planned([
      { label: "H", id: "m1", kind: "motion", dx: 0, dy: 6, speedMps: 3 },
      { label: "H", id: "m2", kind: "motion", dx: 3, dy: 0, speedMps: 3 },
      { label: "Z", id: "r1", kind: "route", dx: 12, dy: 0, speedMps: 6 },
    ]),
  );
  await page.setViewportSize({ width: 1366, height: 900 });
  await page.goto(`/playbook/plays/${play.id}`);
  await expect(page.getByTestId("lane-bar")).toHaveCount(3);
  const said = page.getByTestId("lanes-said");
  // Bars in lane order: H m1, H m2, Z r1.
  await expect(barOf(page, 1)).toHaveAttribute("data-fixed", "1");
  await expect(barOf(page, 1)).toHaveAttribute("data-end", "0.00");
  await expect(barOf(page, 0)).not.toHaveAttribute("data-fixed", "1");

  // The last motion is fixed: keys and drag change nothing, and it says why.
  await barOf(page, 1).focus();
  await page.keyboard.press("ArrowLeft");
  await expect(said).toContainText("ends at the snap");
  await expect(barOf(page, 1)).toHaveAttribute("data-start", "-1.00");
  await expect(page.getByTestId("save-state")).toContainText("Saved");
  await expect(barOf(page, 1)).toHaveAttribute("aria-label", /Fixed: the last motion ends at the snap/);

  // The first motion moves earlier by exactly 0.1 s per press (the wait before the next motion grows); the last still ends at the snap.
  const m1 = await startOf(page, 0);
  await barOf(page, 0).focus();
  await page.keyboard.press("ArrowLeft");
  await expect.poll(() => startOf(page, 0)).toBeCloseTo(m1 - 0.1, 2);
  await expect(barOf(page, 1)).toHaveAttribute("data-end", "0.00");
  await expect(barOf(page, 1)).toHaveAttribute("data-start", "-1.00");
  await expect(page.getByTestId("lane-wait")).toHaveCount(1);
  await page.keyboard.press("ArrowRight");
  await expect.poll(() => startOf(page, 0)).toBeCloseTo(m1, 2);
  await page.keyboard.press("ArrowRight");
  await expect(said).toContainText("cannot start later");

  // The route after the snap: keys and a drag move it by its own wait.
  await barOf(page, 2).focus();
  await page.keyboard.press("ArrowRight");
  await expect(barOf(page, 2)).toHaveAttribute("data-start", "0.10");
  const pxPerS = Number(await page.getByTestId("lanes").getAttribute("data-px-per-s"));
  const b = (await barOf(page, 2).boundingBox())!;
  await page.mouse.move(b.x + 10, b.y + b.height / 2);
  await page.mouse.down();
  await page.mouse.move(b.x + 10 + pxPerS * 0.25, b.y + b.height / 2, { steps: 4 });
  await page.mouse.move(b.x + 10 + pxPerS * 0.5, b.y + b.height / 2, { steps: 4 });
  await page.mouse.up();
  await expect(barOf(page, 2)).toHaveAttribute("data-start", "0.60");
  // A drag on the fixed motion changes nothing.
  const f = (await barOf(page, 1).boundingBox())!;
  await page.mouse.move(f.x + f.width / 2, f.y + f.height / 2);
  await page.mouse.down();
  await page.mouse.move(f.x + f.width / 2 - 60, f.y + f.height / 2, { steps: 4 });
  await page.mouse.up();
  await expect(barOf(page, 1)).toHaveAttribute("data-start", "-1.00");
  // The animation agrees with the bars: at the first motion's start, H has not moved yet.
  await page.getByTestId("moment-First motion").click();
  await expect(page.getByTestId("playback-time")).toContainText("first motion");
});

test("moments, slider, time and positions share one clock inside the play (#54)", async ({ page }) => {
  // H: a 6 m motion at 3 m/s (−2 s to the snap), then a 2.91 m route at 6 m/s (ends at +0.485 s).
  const play = await newStoredPlay(
    page,
    planned([
      { label: "H", id: "m1", kind: "motion", dx: 0, dy: 6, speedMps: 3 },
      { label: "H", id: "r1", kind: "route", dx: 2.91, dy: 0, speedMps: 6 },
    ]),
  );
  await page.setViewportSize({ width: 1366, height: 900 });
  await page.goto(`/playbook/plays/${play.id}`);
  const time = page.getByTestId("playback-time");
  const slider = page.getByTestId("playback-slider");
  const h = page.locator('[data-testid="play-player"][data-label="H"]');
  // Only moments inside the play.
  await expect(page.getByTestId("moment-+1 s")).toHaveCount(0);
  await expect(page.getByTestId("moment-End")).toBeVisible();
  await page.getByTestId("moment-End").click();
  await expect(time).toHaveText("end, +0.49 s");
  await expect(slider).toHaveAttribute("data-t", "0.485");
  await expect(slider).toHaveAttribute("max", "0.485");
  await expect(slider).toHaveAttribute("aria-valuetext", "end, +0.49 s from the snap");
  const endX = await h.getAttribute("data-x");
  // Keys: Home is the first motion, arrows step 0.1 s and reach the snap exactly, End the end.
  await slider.focus();
  await page.keyboard.press("Home");
  await expect(time).toHaveText("first motion, −2.0 s");
  for (let i = 0; i < 20; i++) await page.keyboard.press("ArrowRight");
  await expect(time).toHaveText("snap");
  await page.keyboard.press("End");
  await expect(time).toHaveText("end, +0.49 s");
  await expect(h).toHaveAttribute("data-x", endX!);

  // Removing the route at the end: the time is the new end (the snap); nothing stale.
  await h.focus();
  await page.keyboard.press("Enter");
  await page.getByTestId("inspector-action").nth(1).getByTestId("action-delete").click();
  await expect(time).toHaveText("snap (end)");
  await expect(page.getByTestId("moment-End")).toHaveCount(0);
  await expect(page.getByTestId("moment-Snap")).toHaveText("Snap (end)");
  // A blank play: no time, no moments, the slider off.
  await page.getByTestId("inspector-action").first().getByTestId("action-delete").click();
  await expect(time).toHaveText("alignment");
  await expect(slider).toBeDisabled();
  await expect(page.locator('[data-testid^="moment-"]')).toHaveCount(0);
  // Undo brings the motion back; the time stays valid.
  await page.getByTestId("undo").click();
  await page.getByTestId("moment-Snap").click();
  await expect(time).toHaveText("snap (end)");
  // A change during playback keeps the clock inside the play.
  await page.getByTestId("undo").click();
  await page.getByTestId("play-button").click();
  await page.getByTestId("redo").click();
  await expect(page.getByTestId("play-button")).toHaveText("▶ Play", { timeout: 10_000 });
  await expect(time).toHaveText("snap (end)");
});

test("at 390 px short consecutive movements are separate 44 px targets; ruler labels stay legible (#55)", async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  const page = await ctx.newPage();
  // Z: a 0.15 s movement (0.9 m at 6 m/s), then a 1 s one.
  const play = await newStoredPlay(
    page,
    planned([
      { label: "Z", id: "r1", kind: "route", dx: 0.9, dy: 0, speedMps: 6 },
      { label: "Z", id: "r2", kind: "route", dx: 6, dy: 0, speedMps: 6 },
    ]),
  );
  await page.goto(`/playbook/plays/${play.id}`);
  await expect(page.getByTestId("lane-bar")).toHaveCount(2);
  const boxes = await Promise.all([0, 1].map(async (i) => (await barOf(page, i).boundingBox())!));
  for (const b of boxes) expect(b.width).toBeGreaterThanOrEqual(43.5);
  expect(boxes[1]!.x - boxes[0]!.x).toBeGreaterThanOrEqual(boxes[0]!.width - 0.5);
  // Each one is hit where it is drawn, and a tap chooses it.
  for (const i of [0, 1]) {
    await barOf(page, i).scrollIntoViewIfNeeded();
    const b = (await barOf(page, i).boundingBox())!;
    const hit = await page.evaluate(([x, y]) => (document.elementFromPoint(x!, y!) as HTMLElement | null)?.closest('[data-testid="lane-bar"]')?.getAttribute("data-start"), [b.x + b.width / 2, b.y + b.height / 2]);
    expect(hit).toBe(await barOf(page, i).getAttribute("data-start"));
    await page.touchscreen.tap(b.x + b.width / 2, b.y + b.height / 2);
    await expect(barOf(page, i)).toHaveAttribute("data-chosen", "1");
  }
  // Keys still move each one independently.
  await barOf(page, 1).focus();
  await page.keyboard.press("ArrowRight");
  await expect(barOf(page, 1)).toHaveAttribute("data-start", "0.25");
  await expect(barOf(page, 0)).toHaveAttribute("data-start", "0.00");

  // A slow Go route (1.2 mph): ruler labels do not overlap, and there are fewer than one per second.
  const slow = newPlay("Slow go", "gun-2x2");
  const z = slow.players.find((p) => p.label === "Z")!;
  slow.actions.push({ ...actionFromTemplate(slow, z.id, ROUTES.find((r) => r.id === "go")!, z), speedMps: (1.2 * 1609.344) / 3600 });
  const p2 = await newStoredPlay(page, slow);
  await page.goto(`/playbook/plays/${p2.id}`);
  await expect(page.getByTestId("lane-bar")).toHaveCount(1);
  const ticks = await page.getByTestId("lane-tick").evaluateAll((els) => els.map((e) => e.getBoundingClientRect()).map((r) => ({ l: r.left, r: r.right })));
  for (let i = 1; i < ticks.length; i++) expect(ticks[i]!.l).toBeGreaterThan(ticks[i - 1]!.r + 4);
  expect(ticks.length).toBeLessThan(20);
  await ctx.close();
});

/** Shapes drawn in a diagram that fall outside its view box (#56): movements, player markers and note keys. */
async function outsideView(page: Page, testid: string) {
  return page
    .getByTestId(testid)
    .locator("svg")
    .first()
    .evaluate((svg: SVGSVGElement) => {
      const vb = svg.viewBox.baseVal;
      const out: string[] = [];
      for (const g of Array.from(svg.querySelectorAll('[data-testid$="play-action"], [data-testid$="play-player"], [data-testid$="play-note"]'))) {
        for (const el of Array.from(g.querySelectorAll("path, line, circle, polygon"))) {
          if (el.getAttribute("stroke") === "transparent" || el.getAttribute("fill") === "transparent" || el.classList.contains("focus-ring")) continue;
          const b = (el as SVGGraphicsElement).getBBox();
          if (b.x < vb.x - 1e-3 || b.y < vb.y - 1e-3 || b.x + b.width > vb.x + vb.width + 1e-3 || b.y + b.height > vb.y + vb.height + 1e-3)
            out.push(`${g.getAttribute("data-testid")} ${g.getAttribute("data-action") ?? g.getAttribute("data-label") ?? g.getAttribute("data-note")}`);
        }
      }
      return out;
    });
}
const pdfPages = (pdf: Buffer) => (pdf.toString("latin1").match(/\/Type\s*\/Page(?![a-z])/g) ?? []).length;
/** The page on Letter paper as the browser prints it: print media (page.pdf() uses whatever media is emulated), then screen again. */
async function printPdf(page: Page): Promise<Buffer> {
  await page.emulateMedia({ media: "print" });
  const pdf = await page.pdf({ format: "Letter" });
  await page.emulateMedia({ media: "screen" });
  return pdf;
}

test("the play card holds the whole plan, hash marks follow the ball, and paper shows the plan with full notes (#56, #57)", async ({ page }) => {
  test.setTimeout(90_000);
  // A Post from 1 yd off the line (ends near 30 yd), a Go, a Corner, a Wheel, a wide split and a far note of 80 characters.
  let doc = newPlay("Card fit", "gun-2x2");
  const id = (l: string) => doc.players.find((p) => p.label === l)!.id;
  doc = { ...doc, players: doc.players.map((p) => (p.label === "Z" ? { ...p, x: -1 * YARD_M } : p.label === "X" ? { ...p, y: -25 * YARD_M } : p)) };
  for (const [label, route] of [["Z", "post"], ["X", "go"], ["Y", "corner"], ["H", "wheel"]] as const) {
    const p = doc.players.find((x) => x.id === id(label))!;
    doc = { ...doc, actions: [...doc.actions, actionFromTemplate(doc, p.id, ROUTES.find((r) => r.id === route)!, { x: p.x, y: p.y })] };
  }
  const noteText = "Read the safety and make the call at the line; check to the flat if he rotates.".padEnd(80, ".");
  expect(noteText).toHaveLength(80);
  doc = { ...doc, notesOnField: [{ id: "n1", x: 31 * YARD_M, y: 22 * YARD_M, text: noteText }] };
  const play = await newStoredPlay(page, doc);
  await page.setViewportSize({ width: 1366, height: 900 });
  await page.goto(`/playbook/plays/${play.id}?view=card`);
  await expect(page.getByTestId("assign-row")).toHaveCount(11);

  // #56: every path, end and marker is inside the card, on screen and on paper.
  expect(await outsideView(page, "play-diagram")).toEqual([]);
  await page.emulateMedia({ media: "print" });
  await expect(page.getByTestId("print-diagram")).toBeVisible();
  expect(await outsideView(page, "print-diagram")).toEqual([]);
  await page.emulateMedia({ media: "screen" });

  // #56: hash marks come from the ball placement; Flip mirrors them with the play.
  const guides = page.getByTestId("card-guides");
  await expect(guides).toHaveAttribute("data-hash-left", "-8.12");
  await expect(guides).toHaveAttribute("data-hash-right", "8.12");
  await page.getByRole("radio", { name: "Left hash" }).click();
  await expect(guides).toHaveAttribute("data-hash-left", "0.00");
  await expect(guides).toHaveAttribute("data-hash-right", "16.25");
  const z = page.locator('[data-testid="play-player"][data-label="Z"]');
  const zx = Number(await z.getAttribute("data-x"));
  await page.getByTestId("mirror").click();
  await expect(guides).toHaveAttribute("data-hash-left", "-16.25");
  await expect(guides).toHaveAttribute("data-hash-right", "0.00");
  await expect(z).toHaveAttribute("data-x", (-zx).toFixed(2));
  await page.getByTestId("mirror").click();
  await page.getByRole("radio", { name: "Middle" }).click();

  // #57: the printed alignment is the plan's, before playback, paused and at the end, without the selection.
  const printedZ = page.locator('[data-testid="print-play-player"][data-label="Z"]');
  await page.emulateMedia({ media: "print" });
  await expect(printedZ).toHaveAttribute("data-y", "0.91");
  await page.emulateMedia({ media: "screen" });
  const slider = page.getByTestId("playback-slider");
  await slider.focus();
  await page.keyboard.press("End");
  await expect(z).not.toHaveAttribute("data-y", "0.91");
  await page.locator('[data-testid="assign-row"][data-label="Z"]').getByTestId("assign-select").focus();
  await page.emulateMedia({ media: "print" });
  await expect(printedZ).toHaveAttribute("data-y", "0.91");
  await expect(page.getByTestId("print-diagram").locator('[stroke-width="0.35"]')).toHaveCount(0);
  await expect(page.getByTestId("play-diagram")).toBeHidden();
  // The field note is a numbered key with its full text in the legend.
  await expect(page.getByTestId("card-note-item")).toContainText(noteText);
  await expect(page.getByTestId("card-note-item")).toBeVisible();
  await page.emulateMedia({ media: "screen" });

  // #57: short coaching notes print under the card on one page; the button says so.
  const notes = page.getByTestId("play-notes");
  await notes.fill("Snap on two. Z: read the safety.");
  await expect(page.getByTestId("print")).toHaveAttribute("data-tip", "Print the play card, black on white, on one page");
  // The printed notes are hidden on screen (page.getByTestId finds visible elements only): read them in the visible card.
  const card = page.getByTestId("playbook-card");
  await expect(card.locator('[data-testid="print-notes"]')).toHaveAttribute("data-next-page", "false");
  await expect(card.locator('[data-testid="print-continued"]')).toHaveCount(0);
  // page.pdf() renders the emulated media: emulated "screen" would print the screen layout, so paper is printed as print.
  expect(pdfPages(await printPdf(page))).toBe(1);

  // A long note with line breaks (969 characters): the card says the notes continue, and they start page 2.
  const line = "Coaching point: the read, the leverage and the landmark for this route.";
  let long = "";
  while ((long + line + "\n").length <= 969) long += line + "\n";
  long = long.padEnd(969, ".");
  await notes.fill(long);
  await expect(page.getByTestId("print")).toHaveAttribute("data-tip", /continue on the next page/);
  await expect(card.locator('[data-testid="print-notes"]')).toHaveAttribute("data-next-page", "true");
  await page.emulateMedia({ media: "print" });
  await expect(page.getByTestId("print-continued")).toBeVisible();
  await expect(page.getByTestId("print-notes")).toContainText("(continued)");
  await page.emulateMedia({ media: "screen" });
  expect(pdfPages(await printPdf(page))).toBe(2);
});
