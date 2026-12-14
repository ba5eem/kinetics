import { describe, expect, it } from "vitest";
import { fmtDuration, fmtMetric, hrMaxParam, mphToMps, parseHrMax } from "./metrics-view";

const mv = (value: number | null, unit: string) => ({ id: "x", version: "v0", value, unit, reason: value === null ? ("no_movement_data" as const) : null, flags: [] });

describe("metrics display (P05-M01)", () => {
  it("converts SI to football units only for display; unknown is a dash, never 0", () => {
    expect(fmtMetric(mv(914.4, "m"))).toBe("1,000");
    expect(fmtMetric(mv(8.9408, "m/s"))).toBe("20.0");
    expect(fmtMetric(mv(272, "s"))).toBe("4:32");
    expect(fmtMetric(mv(151.6, "bpm"))).toBe("152");
    expect(fmtMetric(mv(null, "m"))).toBe("—");
    expect(fmtMetric(undefined)).toBe("—");
    expect(fmtDuration(3730)).toBe("1:02:10");
  });

  it("max heart rates: only valid pairs are kept, and round-trip", () => {
    const m = parseHrMax("phantom-01:200,bad,phantom-02:90,phantom-03:241,x y:200,phantom-04:185");
    expect(m).toEqual({ "phantom-01": 200, "phantom-04": 185 });
    expect(parseHrMax(hrMaxParam(m))).toEqual(m);
    expect(parseHrMax(null)).toEqual({});
  });

  it("mph to m/s", () => {
    expect(mphToMps(20)).toBeCloseTo(8.9408, 4);
  });
});
