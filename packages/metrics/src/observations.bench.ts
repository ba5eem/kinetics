import { expect, it, vi } from "vitest";
import * as series from "./series";
import { historyEntries } from "./athlete";
import { DEFAULT_PARAMS } from "./metrics";
import { observe } from "./observations";
import { benchScenario, SESSION } from "./perf-scenario";

/*
 * Audit #21 benchmark (not part of `pnpm test`): observations for one session (every athlete in every
 * window, then the rules), as GET /v1/sessions/:id/observations computes them.
 * Run: pnpm --filter @kinetics/metrics bench
 * Each athlete: 1,200 s at 10 Hz (12,001 samples), constant 3 m/s, 130 bpm. Prints the median of five warm
 * runs and how many times a full sample series was prepared (sorted and deduplicated) per run. These are
 * computation times on the machine that runs it, not request latency.
 */
// The package is built without DOM or Node types.
declare const performance: { now(): number };
declare const console: { log(...a: unknown[]): void };

vi.mock("./series", async (importOriginal) => {
  const m = await importOriginal<typeof series>();
  return { ...m, prepare: vi.fn(m.prepare) };
});

it("observations for 1 and 10 athletes with 0, 5 and 20 drills", () => {
  const prepare = vi.mocked(series.prepare);
  const rows: string[] = [];
  for (const athletes of [1, 10]) {
    for (const drills of [0, 5, 20]) {
      const { devices, samples, windows } = benchScenario({ athletes, drills });
      const run = () => {
        const entries = devices.flatMap((device) =>
          historyEntries({ session: SESSION, device, samples: samples.get(device.deviceId)!, windows, params: DEFAULT_PARAMS, hrMaxBpm: null, truncated: false }),
        );
        return observe(entries, windows);
      };
      prepare.mockClear();
      const checks = run().checks.length;
      const preparations = prepare.mock.calls.length;
      const ms: number[] = [];
      for (let i = 0; i < 5; i++) {
        const t0 = performance.now();
        run();
        ms.push(performance.now() - t0);
      }
      ms.sort((a, b) => a - b);
      expect(checks).toBeGreaterThan(0);
      rows.push(`| ${athletes} | ${drills} | ${windows.length} | ${preparations} | ${ms[2]!.toFixed(1)} |`);
    }
  }
  console.log(["| athletes | drills | windows | full-series preparations per run | median ms (5 warm runs) |", "|---|---|---|---|---|", ...rows].join("\n"));
});
