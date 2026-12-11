import { expect, test } from "@playwright/test";
import { SYNTHETIC_DEMO_FIELD } from "@kinetics/field";
import { buildRoster, createSyntheticSession, runPhantomSquad } from "@kinetics/simulator";
import { SYNTHETIC_HR_SOURCE, type TrajectoryResponse } from "@kinetics/telemetry";
import { API_PORT, TOKEN } from "../playwright.config";

/** P03-M03: synthetic heart rate is labelled synthetic when stored, streamed and displayed. */

const API = `http://127.0.0.1:${API_PORT}`;
const target = { baseUrl: API, token: TOKEN };
const field = SYNTHETIC_DEMO_FIELD;

test("synthetic heart rate responds to the drill, is stored with its provenance and is labelled on every view", async ({ page, request }) => {
  const roster = buildRoster(22, field, 1, "none", { scenario: "conditioning", seed: 4, minutes: 3 });
  const name = `E2E physiology ${Date.now()}`;
  const session = await createSyntheticSession(target, { field, name, roster });
  const count = 150;
  const startMs = Date.now() - (count + 5) * 1000;
  const results = await runPhantomSquad({ target, sessionId: session.id, roster, field, count, startMs, sleep: async () => {} });
  for (const r of results) expect(r, r.deviceId).toMatchObject({ samplesTaken: count, samplesAccepted: count, rejectedBatches: 0 });

  // Stored: every heart rate carries the synthetic model's provenance and matches the model.
  const res = await request.get(`${API}/v1/sessions/${session.id}/trajectory`);
  const devices = ((await res.json()) as TrajectoryResponse).devices;
  const withHr = roster.filter((s) => s.capabilities.hr);
  expect(withHr.length).toBeGreaterThan(3);
  let rises = 0;
  for (const spec of roster) {
    const samples = devices.find((d) => d.deviceId === spec.deviceId)!.samples;
    if (!spec.capabilities.hr) {
      expect(samples.every((s) => s.hr === null && s.hrSource === null)).toBe(true);
      continue;
    }
    for (const s of samples) {
      expect(s.synthetic).toBe(true);
      expect(s.hrSource).toBe(SYNTHETIC_HR_SOURCE);
      expect(s.hr).toBe(spec.heartRate!((Date.parse(s.t) - startMs) / 1000));
    }
    const hr = samples.map((s) => s.hr!);
    if (Math.max(...hr) > hr[0]! + 20) rises++;
  }
  // The gassers raise heart rate well above where it started.
  expect(rises).toBeGreaterThanOrEqual(withHr.length - 1);

  // Displayed: the live view, the replay and the refined design preview each say it is simulated.
  for (const path of [`/sessions/${session.id}`, `/sessions/${session.id}/replay`, `/concepts/${session.id}/live`]) {
    await page.goto(path);
    const note = page.getByTestId("hr-disclaimer");
    await expect(note, path).toBeVisible();
    await expect(note).toContainText("SIMULATED HEART RATE");
    await expect(note).toContainText("never use it for medical, clinical or safety decisions");
  }
  // On the live view (streamed state), heart-rate values carry the "sim" tag.
  await page.goto(`/sessions/${session.id}/data`);
  const row = page.locator(`[data-testid="athlete-row"][data-device="${withHr[0]!.deviceId}"]`);
  await expect(row.getByTestId("hr")).toContainText(/\d+ bpm/);
  await expect(row.getByTestId("hr-tag")).toHaveText(/sim/i);
});
