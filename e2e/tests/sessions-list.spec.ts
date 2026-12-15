import { SYNTHETIC_DEMO_FIELD } from "@kinetics/field";
import type { SessionListPage } from "@kinetics/telemetry";
import { expect, test } from "./auth";

/**
 * Audit #278: every session of the organization can be reached from the start page. Sessions in progress have
 * their own list, whatever their age; ended sessions follow, newest first, a page at a time to the end. The e2e
 * database holds many sessions from other tests, so this test creates its own and looks for them.
 */
test("an active session older than twenty ended ones stays on the start page, and every ended one can be reached (#278)", async ({ page, request }) => {
  test.setTimeout(120_000);
  const stamp = Date.now().toString(36);
  const ids: string[] = [];
  for (let i = 0; i < 21; i++) {
    const r = await request.post("/v1/sessions", { data: { name: `E2E list ${stamp} #${String(i).padStart(2, "0")}`, synthetic: true, field: SYNTHETIC_DEMO_FIELD } });
    expect(r.status()).toBe(201);
    ids.push((await r.json()).id as string);
  }
  for (const id of ids.slice(1)) expect((await request.post(`/v1/sessions/${id}/end`)).status()).toBe(200);

  // The API: the old active session is in the active list, never on the first page of ended ones.
  const active = (await (await request.get("/v1/sessions?state=active&limit=100")).json()) as SessionListPage;
  expect(active.sessions.map((s) => s.id)).toContain(ids[0]);
  const ended = (await (await request.get("/v1/sessions?state=ended")).json()) as SessionListPage;
  expect(ended.sessions.map((s) => s.id)).not.toContain(ids[0]);
  expect(ended.sessions.map((s) => s.id).slice(0, 20)).toEqual([...ids.slice(1)].reverse());

  await page.goto("/");
  const inProgress = page.getByTestId("sessions-active");
  const endedList = page.getByTestId("sessions-ended");
  // Shown as in progress (loading more of the active list if this database has many), and openable.
  const oldest = inProgress.getByTestId("session-item").filter({ hasText: `E2E list ${stamp} #00` });
  for (let i = 0; i < 20 && (await oldest.count()) === 0; i++) {
    const more = inProgress.getByTestId("sessions-active-more");
    if ((await more.count()) === 0) break;
    const before = await inProgress.getByTestId("session-item").count();
    await more.click();
    await expect(inProgress.getByTestId("session-item")).not.toHaveCount(before);
  }
  await expect(oldest).toHaveCount(1);
  await expect(oldest.getByRole("link", { name: "Live" })).toHaveAttribute("href", `/sessions/${ids[0]}`);
  // Ended sessions: twenty on the first page; each session appears once on the page.
  for (const i of [1, 20]) await expect(endedList.getByTestId("session-item").filter({ hasText: `E2E list ${stamp} #${String(i).padStart(2, "0")}` })).toHaveCount(1);
  await expect(endedList.getByTestId("session-item")).toHaveCount(20);
  await expect(endedList.getByTestId("session-item").filter({ hasText: `E2E list ${stamp} #00` })).toHaveCount(0);
  // Older ended sessions (from other tests) load below, without repeating any; otherwise the list says it ended.
  const olderExist = ended.next !== null;
  if (olderExist) {
    await endedList.getByTestId("sessions-ended-more").click();
    await expect(endedList.getByTestId("session-item")).not.toHaveCount(20);
  } else {
    await expect(endedList.getByTestId("sessions-ended-end")).toContainText("all 20 ended sessions shown");
    await expect(endedList.getByTestId("sessions-ended-more")).toHaveCount(0);
  }
  const hrefs = await endedList.getByRole("link", { name: "Open" }).evaluateAll((els) => els.map((e) => e.getAttribute("href")));
  expect(new Set(hrefs).size).toBe(hrefs.length);

  // Ending the previously hidden session moves it to the ended list (below the twenty newer ones).
  expect((await request.post(`/v1/sessions/${ids[0]}/end`)).status()).toBe(200);
  await page.reload();
  await expect(page.getByTestId("sessions-active").getByTestId("session-item").filter({ hasText: `E2E list ${stamp} #00` })).toHaveCount(0);
  const endedNow = page.getByTestId("sessions-ended");
  const zero = endedNow.getByTestId("session-item").filter({ hasText: `E2E list ${stamp} #00` });
  await expect(endedNow.getByTestId("session-item").first()).toBeVisible();
  for (let i = 0; i < 20 && (await zero.count()) === 0; i++) {
    const more = endedNow.getByTestId("sessions-ended-more");
    if ((await more.count()) === 0) break;
    const before = await endedNow.getByTestId("session-item").count();
    await more.click();
    await expect(endedNow.getByTestId("session-item")).not.toHaveCount(before);
  }
  await expect(zero).toHaveCount(1);
});
