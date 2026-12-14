import { describe, expect, it, vi } from "vitest";
import * as series from "./series";
import { historyEntries } from "./athlete";
import { athleteMetrics, DEFAULT_PARAMS } from "./metrics";
import { observe } from "./observations";
import { parityScenario, SESSION } from "./perf-scenario";
import reference from "./__fixtures__/observations-reference.json";

/*
 * Audit #21: every window of a device is computed from one preparation of its samples, with indexed
 * ranges, and gives exactly the values of the previous per-window computation.
 *
 * __fixtures__/observations-reference.json was written by the implementation before this change
 * (commit 053e6ce, where each window prepared the whole series again) from `parityScenario()`: every
 * entry (all rules' inputs: quality, metrics, sprints, zones), every observation with its evidence and
 * every check, with and without max heart rate, truncation and a cut at a drill's end.
 */
vi.mock("./series", async (importOriginal) => {
  const m = await importOriginal<typeof series>();
  return { ...m, prepare: vi.fn(m.prepare) };
});

function compute() {
  const { devices, samples, windows } = parityScenario();
  const out: unknown[] = [];
  for (const hrMaxBpm of [null, 195]) {
    for (const truncated of [false, true]) {
      const entries = devices.flatMap((device) =>
        historyEntries({ session: SESSION, device, samples: samples.get(device.deviceId)!, windows, params: { ...DEFAULT_PARAMS, vHsr: 5 }, hrMaxBpm, truncated }),
      );
      out.push({ hrMaxBpm, truncated, entries, observe: observe(entries, windows), cut: observe(entries, windows, { completeBefore: windows[4]!.to }) });
    }
  }
  return out;
}

describe("observations from one preparation per device (audit #21)", () => {
  it("gives exactly the previous values: entries, observations, evidence and checks, including boundary gaps", () => {
    const now = JSON.parse(JSON.stringify(compute())) as unknown[];
    const ref = reference as unknown[];
    expect(now).toHaveLength(ref.length);
    for (let i = 0; i < ref.length; i++) expect(now[i]).toEqual(ref[i]);
  });

  it("each window equals the single-window computation on the same samples", () => {
    const { devices, samples, windows } = parityScenario();
    for (const device of devices.slice(0, 2)) {
      const s = samples.get(device.deviceId)!;
      const es = historyEntries({ session: SESSION, device, samples: s, windows, params: DEFAULT_PARAMS, hrMaxBpm: 190, truncated: false });
      es.forEach((e, k) => {
        const m = athleteMetrics({ samples: s, from: Date.parse(windows[k]!.from), to: Date.parse(windows[k]!.to), expectedIntervalS: device.expectedIntervalS, hrCapable: device.capabilities.hr, hrMaxBpm: 190, params: DEFAULT_PARAMS });
        expect({ quality: e.quality, metrics: e.metrics, sprints: e.sprints, hrZones: e.hrZones }).toEqual({ quality: m.quality, metrics: m.metrics, sprints: m.sprints, hrZones: m.hrZones });
      });
    }
  });

  it("prepares each device's series once, whatever the number of windows", () => {
    const prepare = vi.mocked(series.prepare);
    const { devices, samples, windows } = parityScenario();
    prepare.mockClear();
    for (const device of devices) historyEntries({ session: SESSION, device, samples: samples.get(device.deviceId)!, windows, params: DEFAULT_PARAMS, hrMaxBpm: null, truncated: false });
    expect(windows).toHaveLength(8);
    expect(prepare).toHaveBeenCalledTimes(devices.length);
  });
});
