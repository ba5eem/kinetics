import { describe, expect, it } from "vitest";
import { hrProvenance } from "@kinetics/telemetry";
import { historyEntries } from "./athlete";
import { DEFAULT_PARAMS } from "./metrics";
import { deviceOf, SESSION, windowAt } from "./perf-scenario";
import { summarize } from "./team";
import { gen } from "./test-helpers";

/**
 * Audit #273: one heart-rate provenance policy from the stored sample to the individual history and the team report,
 * the same as live and replay (`hrProvenance`). The iOS Simulator's strap stores `simulated.hrs`.
 */
const windows = [windowAt("session", "session", 0, 60)];
type Sample = ReturnType<typeof gen>[number] & { synthetic: boolean };
const recording = (src: string, synthetic: boolean, n = 60): Sample[] =>
  gen({ hz: 1, durationS: n, speed: () => 2, hr: () => 130 }).map((s) => ({ ...s, hrSource: src, synthetic }));
const entriesOf = (marker: number, samples: Sample[], synthetic: boolean) =>
  historyEntries({
    session: { ...SESSION, synthetic }, device: deviceOf(marker, { expectedIntervalS: 1, synthetic }), samples, windows,
    params: DEFAULT_PARAMS, hrMaxBpm: null, truncated: false,
  });

describe("heart-rate provenance, live to history (audit #273)", () => {
  it("labels the same simulated strap recording simulated live and in the history and team comparison", () => {
    const s = recording("simulated.hrs", true);
    // Live and replay label each sample with hrProvenance.
    expect(new Set(s.map((x) => hrProvenance(x)))).toEqual(new Set(["synthetic"]));
    const [e] = entriesOf(1, s, true);
    expect(e!.quality.hrProvenance).toBe("synthetic");
    const [g] = summarize([e!], "hr.mean", "team");
    expect(g!.splits.map((x) => x.comparisonLabel)).toEqual(["Synthetic · heart rate simulated"]);
    // The stored source string is untouched.
    expect(s.every((x) => x.hrSource === "simulated.hrs")).toBe(true);
  });

  it("keeps measured straps measured, separates them from simulated ones, and reports mixed and missing heart rate", () => {
    const measured = entriesOf(2, recording("ble.hrs", false), false)[0]!;
    expect(measured.quality.hrProvenance).toBe("measured");
    expect(hrProvenance({ hr: 120, hrSource: "ble.hrs", synthetic: false })).toBe("measured");
    const simulated = entriesOf(3, recording("simulated.hrs", true), true)[0]!;
    const half = recording("simulated.hrs", true).map((x, i) => (i < 30 ? x : { ...x, hrSource: "ble.hrs", synthetic: false }));
    const mixed = entriesOf(4, half, true)[0]!;
    expect(mixed.quality.hrProvenance).toBe("mixed");
    const none = entriesOf(5, recording("ble.hrs", false).map((x) => ({ ...x, hr: null, hrSource: null })), false)[0]!;
    expect(none.quality.hrProvenance).toBeNull();
    const [g] = summarize([measured, simulated, mixed], "hr.mean", "team");
    // Never pooled: one comparison group per source.
    expect(g!.splits.map((x) => x.comparisonLabel).sort()).toEqual(["Synthetic · heart rate mixed sources", "Synthetic · heart rate simulated", "heart rate measured"]);
  });
});
