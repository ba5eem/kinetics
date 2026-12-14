import { describe, expect, it } from "vitest";
import { createSessionEventSchema, registerDeviceSchema, TELEMETRY_SCHEMA_ID, telemetryBatchSchema } from "./schema";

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

  it("is versioned", () => {
    expect(TELEMETRY_SCHEMA_ID).toBe("kinetics.telemetry/1");
  });

  it("accepts local field coordinates instead of geographic ones", () => {
    const r = telemetryBatchSchema.parse({ ...base, samples: [{ seq: 1, t: base.samples[0]!.t, x: 10, y: 5, synthetic: true }] });
    expect(r.samples[0]).toMatchObject({ x: 10, y: 5, lat: null, lon: null });
  });

  it("rejects both coordinate kinds at once, and half a local coordinate", () => {
    expect(telemetryBatchSchema.safeParse({ ...base, samples: [{ ...base.samples[0], x: 1, y: 1 }] }).success).toBe(false);
    const t = base.samples[0]!.t;
    expect(telemetryBatchSchema.safeParse({ ...base, samples: [{ seq: 1, t, y: 1, synthetic: true }] }).success).toBe(false);
  });
});

describe("registerDeviceSchema", () => {
  const reg = {
    deviceId: "dev_1", athleteId: "ath_1", athleteLabel: "Phantom 1", marker: "12",
    capabilities: { position: true, speed: true, heading: true, hr: false, battery: true },
    expectedIntervalS: 1, synthetic: true,
  };
  it("binds a device to an opaque athlete id and a short marker", () => {
    expect(registerDeviceSchema.parse(reg)).toMatchObject({ athleteId: "ath_1", marker: "12" });
  });
  it("rejects missing athlete ids, long markers and personal-data-shaped ids", () => {
    const { athleteId: _a, ...noAthlete } = reg;
    expect(registerDeviceSchema.safeParse(noAthlete).success).toBe(false);
    expect(registerDeviceSchema.safeParse({ ...reg, marker: "1234" }).success).toBe(false);
    expect(registerDeviceSchema.safeParse({ ...reg, athleteId: "jane@school.edu" }).success).toBe(false);
  });
});

describe("P04-M01: team, position and session events", () => {
  const reg = {
    deviceId: "d1", athleteId: "a1", athleteLabel: "Synthetic 1", marker: "7", expectedIntervalS: 1, synthetic: true,
    capabilities: { position: true, speed: true, heading: true, hr: false, battery: true },
  };
  it("team and playing position are optional and default to null (not given, never guessed)", () => {
    expect(registerDeviceSchema.parse(reg)).toMatchObject({ team: null, playingPosition: null });
    expect(registerDeviceSchema.parse({ ...reg, team: " Offense ", playingPosition: "QB" })).toMatchObject({ team: "Offense", playingPosition: "QB" });
    expect(registerDeviceSchema.safeParse({ ...reg, playingPosition: "123456789" }).success).toBe(false);
  });

  it("validates events: drills need a name, only marks name an athlete, coach by default", () => {
    expect(createSessionEventSchema.parse({ kind: "mark" })).toEqual({ kind: "mark", label: null, deviceId: null, source: "coach" });
    expect(createSessionEventSchema.safeParse({ kind: "drill_start" }).success).toBe(false);
    expect(createSessionEventSchema.safeParse({ kind: "drill_end", deviceId: "d1" }).success).toBe(false);
    expect(createSessionEventSchema.safeParse({ kind: "mark", t: "yesterday" }).success).toBe(false);
    expect(createSessionEventSchema.safeParse({ kind: "pause" }).success).toBe(false);
    expect(createSessionEventSchema.parse({ kind: "drill_start", label: "7-on-7", t: "2026-01-11T15:00:00Z", source: "simulator" })).toMatchObject({ source: "simulator" });
  });
});
