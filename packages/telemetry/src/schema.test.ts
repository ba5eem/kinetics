import { describe, expect, it } from "vitest";
import { TELEMETRY_SCHEMA_ID, telemetryBatchSchema } from "./schema";

const base = {
  schema: TELEMETRY_SCHEMA_ID,
  sessionId: "ses_abc",
  deviceId: "dev_1",
  samples: [{ seq: 1, t: "2026-12-11T15:04:05.123Z", lat: 39.0, lon: -95.0, synthetic: true }],
};

describe("telemetryBatchSchema", () => {
  it("accepts a minimal batch and normalises missing measurements to null, never 0", () => {
    const r = telemetryBatchSchema.parse(base);
    const s = r.samples[0]!;
    expect(s.hAcc).toBeNull();
    expect(s.speed).toBeNull();
    expect(s.hr).toBeNull();
    expect(s.battery).toBeNull();
    expect(s.source).toEqual({ position: null, hr: null });
  });

  it("preserves explicit zero as a real measurement", () => {
    const r = telemetryBatchSchema.parse({ ...base, samples: [{ ...base.samples[0], speed: 0 }] });
    expect(r.samples[0]!.speed).toBe(0);
  });

  it("accepts a sample with unknown position", () => {
    const r = telemetryBatchSchema.parse({ ...base, samples: [{ ...base.samples[0], lat: null, lon: null }] });
    expect(r.samples[0]!.lat).toBeNull();
  });

  it("rejects half a position", () => {
    expect(telemetryBatchSchema.safeParse({ ...base, samples: [{ ...base.samples[0], lon: null }] }).success).toBe(false);
  });

  it("rejects timestamps without a timezone and wrong schema ids", () => {
    expect(telemetryBatchSchema.safeParse({ ...base, samples: [{ ...base.samples[0], t: "2026-12-11 15:04:05" }] }).success).toBe(false);
    expect(telemetryBatchSchema.safeParse({ ...base, schema: "other/1" }).success).toBe(false);
  });

  it("rejects out-of-range values, unknown fields and empty batches", () => {
    expect(telemetryBatchSchema.safeParse({ ...base, samples: [{ ...base.samples[0], lat: 91 }] }).success).toBe(false);
    expect(telemetryBatchSchema.safeParse({ ...base, samples: [{ ...base.samples[0], heading: 360 }] }).success).toBe(false);
    expect(telemetryBatchSchema.safeParse({ ...base, samples: [{ ...base.samples[0], extra: 1 }] }).success).toBe(false);
    expect(telemetryBatchSchema.safeParse({ ...base, samples: [] }).success).toBe(false);
    expect(telemetryBatchSchema.safeParse({ ...base, deviceId: "bad id!" }).success).toBe(false);
  });

  it("requires the synthetic flag on every sample", () => {
    const { synthetic: _s, ...noFlag } = base.samples[0]!;
    expect(telemetryBatchSchema.safeParse({ ...base, samples: [noFlag] }).success).toBe(false);
  });
});
