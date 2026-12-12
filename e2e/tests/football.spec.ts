import { expect, test } from "@playwright/test";
import { SYNTHETIC_DEMO_FIELD } from "@kinetics/field";
import { SCENARIO_NAMES, buildRoster, createSyntheticSession, runPhantomSquad } from "@kinetics/simulator";
import type { TrajectoryResponse } from "@kinetics/telemetry";
import { testPlay } from "../../packages/simulator/src/football/test-play";
import { API_PORT, TOKEN } from "../playwright.config";

/** P03-M02: every football scenario runs through the production ingestion API and is stored as sent. */

const API = `http://127.0.0.1:${API_PORT}`;
const target = { baseUrl: API, token: TOKEN };
const field = SYNTHETIC_DEMO_FIELD;

for (const name of SCENARIO_NAMES) {
  test(`scenario ${name}: the whole squad's movement is ingested and stored`, async ({ request }) => {
    const roster = buildRoster(22, field, 1, "none", { scenario: name, seed: 4, minutes: 2, ...(name === "play" ? { play: testPlay() } : {}) });
    const session = await createSyntheticSession(target, { field, name: `E2E ${name} ${Date.now()}`, roster });
    const count = 90;
    const startMs = Date.now() - (count + 5) * 1000;
    // No position noise, so the stored track can be compared with the scenario's ground truth.
    const results = await runPhantomSquad({ target, sessionId: session.id, roster, field, count, startMs, noiseM: 0, sleep: async () => {} });
    for (const r of results) expect(r, r.deviceId).toMatchObject({ samplesTaken: count, samplesAccepted: count, rejectedBatches: 0, pending: 0 });

    const res = await request.get(`${API}/v1/sessions/${session.id}/trajectory`);
    expect(res.ok()).toBe(true);
    const devices = (await res.json() as TrajectoryResponse).devices;
    expect(devices).toHaveLength(roster.length);
    // A local-positioning (field x/y) device reports the ground truth exactly.
    const spec = roster.find((s) => s.positionInput === "field")!;
    const samples = devices.find((d) => d.deviceId === spec.deviceId)!.samples;
    expect(samples).toHaveLength(count);
    for (const s of samples) {
      const m = spec.motion((Date.parse(s.t) - startMs) / 1000);
      expect(s.x!).toBeCloseTo(m.x, 2);
      expect(s.y!).toBeCloseTo(m.y, 2);
      expect(s.synthetic).toBe(true);
    }
    expect(spec.athleteLabel).toMatch(/^Synthetic /);
  });
}
