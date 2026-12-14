import { YARD_M } from "@kinetics/field";
import { newPlay, type StoredPlay } from "@kinetics/playbook";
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
