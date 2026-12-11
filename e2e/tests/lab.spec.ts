import { readFile } from "node:fs/promises";
import { expect, test } from "@playwright/test";
import type { LabRun, TrajectoryResponse } from "@kinetics/telemetry";
import { API_PORT } from "../playwright.config";

/**
 * P03-M04 Simulation Lab, through the browser: a virtual team, a configured run,
 * pause / speed / disconnect while it runs, CSV export, and a reproduction whose
 * stored telemetry is identical.
 */

const API = `http://127.0.0.1:${API_PORT}`;

test.setTimeout(150_000);

test("Simulation Lab: team, run with controls and failures, export, reproduction", async ({ page, request }) => {
  const stamp = Date.now();
  await page.goto("/lab");
  await expect(page.getByRole("heading", { name: "Simulation Lab" })).toBeVisible();
  await expect(page.getByTestId("lab-notice")).toContainText("SYNTHETIC DATA ONLY");

  // A virtual team, edited: a set characteristic replaces the drawn one.
  const teamName = `E2E Hawks ${stamp}`;
  await page.getByLabel("New team name", { exact: true }).fill(teamName);
  await page.getByRole("button", { name: "Create a synthetic team" }).click();
  await page.waitForURL(/\/lab\/teams\/team_/);
  await expect(page.getByTestId("team-member")).toHaveCount(28);
  await page.getByLabel("Row 1 name", { exact: true }).fill("E2E Synthetic QB");
  await page.getByLabel(/Row 1 Top speed/).fill("7.5");
  await page.getByRole("button", { name: "Save team" }).click();
  await expect(page.getByRole("status")).toContainText("Saved");

  // A run: team, scenario, seed, devices, speed, a planned outage.
  await page.goto("/lab");
  await page.getByLabel("Simulation name", { exact: true }).fill(`E2E lab ${stamp}`);
  await page.getByLabel("Virtual team", { exact: true }).selectOption({ label: `${teamName} (28)` });
  await page.getByLabel("Scenario", { exact: true }).selectOption({ label: "Receiver routes on air" });
  await page.getByLabel("Length (minutes)", { exact: true }).fill("1");
  await page.getByLabel("Seed", { exact: true }).fill("321");
  await page.getByLabel("Device profile", { exact: true }).selectOption("watch-gnss-hr");
  await page.getByLabel("Packet loss (%)", { exact: true }).fill("3");
  await expect(page.getByTestId("lab-preview")).toContainText("8 synthetic athletes");
  await page.getByLabel("Simulation speed", { exact: true }).selectOption("10");
  await page.getByRole("button", { name: "Add a failure" }).click();
  await page.locator("#fail-dev-0").selectOption({ index: 2 });
  await page.locator("#fail-at-0").fill("25");
  await page.locator("#fail-for-0").fill("6");
  await page.getByRole("button", { name: "Start simulation" }).click();
  await page.waitForURL(/\/lab\/runs\/run_/);
  const runId = page.url().split("/").pop()!;

  // Controls while running.
  await expect(page.getByTestId("run-status").locator("visible=true")).toHaveText(/Running/);
  await expect(page.getByTestId("run-seed")).toHaveText("321");
  await expect(page.getByTestId("run-device").filter({ hasText: "E2E Synthetic QB" })).toHaveCount(1);
  await expect(page.getByTestId("run-device").filter({ hasText: "Connection outage" })).toHaveCount(1);
  await page.getByRole("button", { name: "Pause" }).click();
  await expect(page.getByTestId("run-status").locator("visible=true")).toHaveText(/Paused/);
  const frozen = await page.getByTestId("run-clock").textContent();
  await page.waitForTimeout(1200);
  await expect(page.getByTestId("run-clock")).toHaveText(frozen!);
  await page.getByRole("group", { name: "Simulation speed" }).getByRole("button", { name: "4×" }).click();
  await expect(page.getByTestId("run-rate")).toHaveText("4×");
  await page.getByRole("button", { name: "Resume" }).click();
  await expect(page.getByTestId("run-status").locator("visible=true")).toHaveText(/Running/);
  await page.getByLabel("Disconnect a device now", { exact: true }).selectOption({ index: 0 });
  await page.getByLabel("Duration", { exact: true }).selectOption({ label: "for 10 s" });
  await page.getByRole("button", { name: "Disconnect", exact: true }).click();
  await expect(page.getByTestId("run-injections")).toContainText("for 10 s");
  await page.getByRole("group", { name: "Simulation speed" }).getByRole("button", { name: "10×" }).click();
  await expect(page.getByTestId("run-status").locator("visible=true")).toHaveText(/Completed/, { timeout: 60_000 });
  await expect(page.getByTestId("run-result")).toContainText("accepted");

  // Export: every row synthetic.
  const [download] = await Promise.all([page.waitForEvent("download"), page.getByTestId("export-csv").click()]);
  expect(download.suggestedFilename()).toMatch(/-SYNTHETIC\.csv$/);
  const csv = (await readFile((await download.path())!, "utf8")).trim().split("\n");
  const head = csv[0]!.split(",");
  expect(head).toContain("hr_source");
  const syn = head.indexOf("synthetic");
  expect(csv.length).toBeGreaterThan(100);
  expect(csv.slice(1).every((l) => l.split(",")[syn] === "true")).toBe(true);

  // Reproduce: a new session with identical stored telemetry (receive times aside).
  await page.getByRole("button", { name: "Reproduce this run" }).click();
  await page.waitForURL((u) => /\/lab\/runs\/run_/.test(u.pathname) && !u.pathname.endsWith(runId));
  await expect(page.getByText("Reproduces")).toBeVisible();
  await expect(page.getByTestId("run-status").locator("visible=true")).toHaveText(/Completed/, { timeout: 60_000 });
  const reproId = page.url().split("/").pop()!;
  const run = async (id: string) => (await (await request.get(`${API}/v1/lab/runs/${id}`)).json()) as LabRun;
  const a = await run(runId);
  const b = await run(reproId);
  expect(b.reproducedFrom).toBe(a.id);
  expect(b.simStart).toBe(a.simStart);
  const telemetry = async (sessionId: string) => {
    const t = (await (await request.get(`${API}/v1/sessions/${sessionId}/trajectory`)).json()) as TrajectoryResponse;
    return t.devices.map((d) => ({ deviceId: d.deviceId, samples: d.samples.map((s) => ({ ...s, receivedAt: "" })) }));
  };
  const [ta, tb] = [await telemetry(a.sessionId), await telemetry(b.sessionId)];
  expect(ta.reduce((n, d) => n + d.samples.length, 0)).toBeGreaterThan(300);
  expect(tb).toEqual(ta);

  // The run's session is an ordinary synthetic session: live view and replay work.
  await page.getByRole("link", { name: "Replay" }).click();
  await expect(page.getByText("SYNTHETIC").first()).toBeVisible();
});
