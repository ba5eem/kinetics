import { describe, expect, it } from "vitest";
import { SYNTHETIC_DEMO_FIELD } from "@kinetics/field";
import { telemetryBatchSchema, type TelemetryBatch } from "@kinetics/telemetry";
import { PROFILES, PhantomDevice, SUPPORTED_SAMPLING_HZ, idealProfile, validateProfile, type DeviceProfile, type Transmission } from "./device";
import type { MotionState } from "./motion";
import { buildRoster, runPhantomDevice } from "./phantom";

const field = SYNTHETIC_DEMO_FIELD;
const START = Date.UTC(2026, 0, 1, 12);
/** Standing still at a known point, in local field coordinates (so errors can be measured directly). */
const still = (): MotionState => ({ x: 50, y: 25, speed: 2, heading: 90 });

function profile(o: Partial<DeviceProfile> = {}): DeviceProfile {
  return { ...idealProfile(1), positionInput: "field", accuracy: { noiseM: 0, reportedHAccM: null, speedNoiseMps: 0, headingNoiseDeg: 0 }, battery: null, ...o };
}

/** Runs the pure device model for n ticks; returns every sample taken and every transmission. */
function simulate(p: DeviceProfile, n: number, seed = 7, extra: Partial<ConstructorParameters<typeof PhantomDevice>[0]> = {}) {
  const d = new PhantomDevice({ profile: p, seed, startMs: START, field, motion: still, hrSignal: () => 120, ...extra });
  const txs: Transmission[] = [];
  for (let i = 0; i < n; i++) txs.push(...d.tick());
  const sent = txs.filter((t) => t.arriveAtMs !== null && !t.invalid).flatMap((t) => t.samples);
  return { d, txs, sent };
}

const sd = (xs: number[]) => {
  const m = xs.reduce((a, b) => a + b, 0) / xs.length;
  return Math.sqrt(xs.reduce((a, b) => a + (b - m) ** 2, 0) / xs.length);
};

/** In-memory POST /v1/telemetry with the real wire schema; records every accepted request body in order. */
function recorder() {
  const bodies: string[] = [];
  const stored = new Map<number, TelemetryBatch["samples"][number]>();
  const fetchImpl = (async (_u: URL, init?: RequestInit) => {
    const parsed = telemetryBatchSchema.safeParse(JSON.parse(String(init!.body)));
    if (!parsed.success) return new Response("{}", { status: 400 });
    bodies.push(String(init!.body));
    let accepted = 0;
    for (const s of parsed.data.samples) if (!stored.has(s.seq)) (stored.set(s.seq, s), accepted++);
    return new Response(JSON.stringify({ accepted, duplicates: parsed.data.samples.length - accepted }), { status: 202 });
  }) as typeof fetch;
  return { fetchImpl, bodies, stored };
}

async function runOnce(seed: number, startMs = START, p = PROFILES["phone-gnss"]!({ connection: { failuresPerHour: 60, meanOutageS: 5, outages: [] } })) {
  const [spec] = buildRoster(1, field, null, "none", { profile: p, seed });
  const rec = recorder();
  const r = await runPhantomDevice({ target: { baseUrl: "http://fake", token: "t", fetchImpl: rec.fetchImpl }, sessionId: "ses_x", spec: spec!, field, count: 300, startMs, now: () => 0, sleep: async () => {} });
  return { rec, r };
}

describe("determinism (same seed ⇒ identical telemetry)", () => {
  it("the same seed and start give byte-identical requests, in the same order, with every impairment on", async () => {
    const a = await runOnce(5);
    const b = await runOnce(5);
    expect(a.rec.bodies.length).toBeGreaterThan(100);
    expect(b.rec.bodies).toEqual(a.rec.bodies);
    expect(b.r).toEqual(a.r);
    expect(a.r.lostTransmissions + a.r.outages).toBeGreaterThan(0); // impairments really happened
  });

  it("a different seed gives a different stream", async () => {
    const a = await runOnce(5);
    const c = await runOnce(6);
    expect(c.rec.bodies).not.toEqual(a.rec.bodies);
  });

  it("a different start time shifts the timestamps only", async () => {
    const a = await runOnce(5);
    const b = await runOnce(5, START + 3_600_000);
    expect(b.rec.stored.size).toBe(a.rec.stored.size);
    for (const [seq, s] of a.rec.stored) {
      const t = b.rec.stored.get(seq)!;
      expect(Date.parse(t.t) - Date.parse(s.t)).toBe(3_600_000);
      expect({ ...t, t: 0 }).toEqual({ ...s, t: 0 });
    }
  });

  it("each impairment has its own random stream: changing packet loss does not change position noise", () => {
    const base = profile({ accuracy: { noiseM: 2, reportedHAccM: null, speedNoiseMps: 0, headingNoiseDeg: 0 } });
    const a = simulate(base, 200).sent;
    const b = simulate({ ...base, packetLoss: { probability: 0.4, retransmit: false } }, 200).sent;
    expect(b.length).toBeLessThan(a.length);
    const byA = new Map(a.map((s) => [s.seq, s]));
    for (const s of b) expect(s.x).toBe(byA.get(s.seq)!.x);
  });
});

describe("sampling and transmission frequencies", () => {
  for (const hz of SUPPORTED_SAMPLING_HZ) {
    it(`${hz} Hz: samples are exactly ${1000 / hz} ms apart on the device clock`, () => {
      const { sent } = simulate(profile({ samplingHz: hz }), 30);
      expect(sent).toHaveLength(30);
      for (let i = 1; i < sent.length; i++) expect(Date.parse(sent[i]!.t) - Date.parse(sent[i - 1]!.t)).toBe(1000 / hz);
    });
  }

  it("sampling and transmission rates are independent: 10 Hz batched every 1 s → 10 samples per transmission", () => {
    const { txs, d } = simulate(profile({ samplingHz: 10, transmitIntervalS: 1 }), 100);
    expect(txs).toHaveLength(10);
    expect(txs.every((t) => t.samples.length === 10)).toBe(true);
    for (let i = 1; i < txs.length; i++) expect(txs[i]!.sendAtMs - txs[i - 1]!.sendAtMs).toBe(1000);
    expect(d.expectedIntervalS).toBe(1);
  });

  describe("a transmission interval that is not a whole number of samples (audit #16)", () => {
    const at = (t: Transmission) => t.sendAtMs - START;
    it("1 Hz sent every 1.5 s keeps a 1.5 s schedule on the simulated clock, without drift", () => {
      const { txs, sent, d } = simulate(profile({ samplingHz: 1, transmitIntervalS: 1.5 }), 11);
      expect(txs.map(at)).toEqual([500, 2000, 3500, 5000, 6500, 8000, 9500]);
      expect(txs.map((t) => t.samples.map((x) => x.seq))).toEqual([[0], [1, 2], [3], [4, 5], [6], [7, 8], [9]]);
      expect(sent.map((x) => x.seq)).toEqual([...Array(10).keys()]); // each once, in order
      expect(d.unsent).toBe(1); // sample 10 waits for 11 s
      expect(d.expectedIntervalS).toBe(1.5);
      // An hour later the n-th transmission is still exactly on its schedule.
      const long = simulate(profile({ samplingHz: 1, transmitIntervalS: 1.5 }), 3601);
      long.txs.forEach((t, n) => expect(at(t)).toBe(500 + 1500 * n));
      expect(long.sent).toHaveLength(3600);
      expect(new Set(long.sent.map((x) => x.seq)).size).toBe(3600);
      expect(long.d.unsent).toBe(1);
    });

    it("control: when the rates align, transmissions are at samples, every 2 s with 2 samples each", () => {
      const { txs, d } = simulate(profile({ samplingHz: 1, transmitIntervalS: 2 }), 11);
      expect(txs.map(at)).toEqual([1000, 3000, 5000, 7000, 9000]);
      expect(txs.every((t) => t.samples.length === 2)).toBe(true);
      expect(d.expectedIntervalS).toBe(2);
    });

    it("the runner sends between samples at the scheduled time; the final flush neither loses nor repeats samples", async () => {
      const [spec] = buildRoster(1, field, null, "none", { profile: profile({ samplingHz: 1, transmitIntervalS: 1.5 }) });
      const rec = recorder();
      let clock = START;
      const sentAt: number[] = [];
      const fetchImpl = (async (u: URL, init?: RequestInit) => (sentAt.push(clock - START), rec.fetchImpl(u, init))) as typeof fetch;
      const r = await runPhantomDevice({
        target: { baseUrl: "http://fake", token: "t", fetchImpl }, sessionId: "ses_x", spec: spec!, field, count: 10, startMs: START,
        now: () => clock, sleep: async (ms: number) => void (clock += ms),
      });
      expect(r).toMatchObject({ samplesTaken: 10, samplesAccepted: 10, duplicates: 0, pending: 0 });
      expect(sentAt).toEqual([500, 2000, 3500, 5000, 6500, 8000, 9000]); // the last is the flush at the last sample
      const bodies = rec.bodies.map((b) => (JSON.parse(b) as TelemetryBatch).samples.map((x) => x.seq));
      expect(bodies).toEqual([[0], [1, 2], [3], [4, 5], [6], [7, 8], [9]]);
    });
  });

  it("when the recording ends between transmissions, the rest is sent once more (flush)", async () => {
    const [spec] = buildRoster(1, field, null, "none", { profile: profile({ samplingHz: 10, transmitIntervalS: 1 }) });
    const rec = recorder();
    const r = await runPhantomDevice({ target: { baseUrl: "http://fake", token: "t", fetchImpl: rec.fetchImpl }, sessionId: "ses_x", spec: spec!, field, count: 15, startMs: START, now: () => 0, sleep: async () => {} });
    expect(r).toMatchObject({ samplesTaken: 15, samplesAccepted: 15, pending: 0 });
    expect(rec.bodies.map((b) => JSON.parse(b).samples.length)).toEqual([10, 5]);
  });

  it("without a transmission interval, every sample is sent at once", () => {
    const { txs } = simulate(profile({ samplingHz: 5 }), 20);
    expect(txs).toHaveLength(20);
  });

  it("refuses rates outside (0, 20] Hz", () => {
    expect(validateProfile(profile({ samplingHz: 25 }))).not.toEqual([]);
    expect(validateProfile(profile({ samplingHz: 0 }))).not.toEqual([]);
  });
});

describe("impairments", () => {
  it("accuracy: position noise has the configured spread; hAcc reports 2 × the total error SD", () => {
    const { sent } = simulate(profile({ accuracy: { noiseM: 1.5, reportedHAccM: null, speedNoiseMps: 0.3, headingNoiseDeg: 5 } }), 4000);
    expect(sd(sent.map((s) => s.x! - 50))).toBeCloseTo(1.5, 1);
    expect(sd(sent.map((s) => s.speed!))).toBeCloseTo(0.3, 1);
    expect(sent.every((s) => s.hAcc === 3)).toBe(true);
    expect(sent.every((s) => s.speed! >= 0 && s.heading! >= 0 && s.heading! < 360)).toBe(true);
  });

  it("GPS drift: a slowly wandering bias with the configured size and correlation time", () => {
    const { sent } = simulate(profile({ gpsDrift: { sigmaM: 2, tauS: 30 } }), 20_000);
    const e = sent.map((s) => s.x! - 50);
    expect(sd(e)).toBeGreaterThan(1.6);
    expect(sd(e)).toBeLessThan(2.4);
    // lag-1 correlation of a first-order Gauss–Markov process = exp(-dt/tau)
    const m = e.reduce((a, b) => a + b, 0) / e.length;
    let num = 0, den = 0;
    for (let i = 1; i < e.length; i++) (num += (e[i]! - m) * (e[i - 1]! - m), den += (e[i - 1]! - m) ** 2);
    expect(num / den).toBeCloseTo(Math.exp(-1 / 30), 2);
    expect(sent[0]!.hAcc).toBe(4); // 2 × hypot(0, 2)
  });

  it("clock: timestamps carry the configured offset and drift", () => {
    const { sent } = simulate(profile({ clock: { offsetMs: 250, driftPpm: 1000 } }), 101);
    expect(Date.parse(sent[0]!.t) - START).toBe(250);
    expect(Date.parse(sent[100]!.t) - (START + 100_000)).toBe(250 + 100); // 100 s × 1000 ppm = 100 ms
  });

  it("battery: drains at the configured rate and the device stops at the shutdown level", () => {
    const { sent, d } = simulate(profile({ battery: { startLevel: 0.5, drainPerHour: 36, shutdownAt: 0.1 } }), 100);
    expect(sent[0]!.battery).toBe(0.5);
    expect(sent[10]!.battery).toBeCloseTo(0.4, 6); // 36/h = 0.01 per second
    expect(sent).toHaveLength(40);
    expect(d.stopped).toBe("battery");
    expect(simulate(profile({ capabilities: { ...idealProfile().capabilities, battery: false }, battery: { startLevel: 1, drainPerHour: 0, shutdownAt: 0 } }), 3).sent.every((s) => s.battery === null)).toBe(true);
  });

  it("latency: each transmission arrives after the configured delay, and jitter can reorder arrivals", () => {
    const { txs } = simulate(profile({ samplingHz: 20, latency: { meanMs: 200, jitterMs: 80 } }), 2000);
    const lat = txs.map((t) => t.arriveAtMs! - t.sendAtMs);
    expect(lat.every((l) => l >= 0)).toBe(true);
    expect(lat.reduce((a, b) => a + b, 0) / lat.length).toBeCloseTo(200, -1);
    const reordered = txs.filter((t, i) => i > 0 && t.arriveAtMs! < txs[i - 1]!.arriveAtMs!);
    expect(reordered.length).toBeGreaterThan(0);
  });

  it("packet loss with retransmission: lost samples go again, nothing is missing", () => {
    const { d, sent, txs } = simulate(profile({ packetLoss: { probability: 0.3, retransmit: true } }), 1000);
    expect(d.stats.lost / d.stats.transmissions).toBeCloseTo(0.3, 1);
    expect(new Set(sent.map((s) => s.seq)).size + d.unsent).toBe(1000);
    expect(txs.some((t) => t.samples.length > 1)).toBe(true); // a backlog went in one transmission
  });

  it("packet loss without retransmission: lost samples are gone and counted", () => {
    const { d, sent } = simulate(profile({ packetLoss: { probability: 0.3, retransmit: false } }), 1000);
    expect(d.stats.droppedByLoss).toBeGreaterThan(200);
    expect(sent.length + d.stats.droppedByLoss + d.unsent).toBe(1000);
  });

  it("connection: a scheduled outage stops transmissions, then the backlog is sent on reconnect", () => {
    const { txs } = simulate(profile({ connection: { failuresPerHour: 0, meanOutageS: 0, outages: [{ atS: 10, durationS: 10 }] } }), 40);
    const at = (t: Transmission) => (t.sendAtMs - START) / 1000;
    expect(txs.filter((t) => at(t) >= 10 && at(t) < 20)).toHaveLength(0);
    const back = txs.find((t) => at(t) === 20)!;
    expect(back.samples.map((s) => s.seq)).toEqual([10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20]);
  });

  it("connection: a permanent outage keeps samples on the device; random failures happen at the configured rate", () => {
    const gone = simulate(profile({ connection: { failuresPerHour: 0, meanOutageS: 0, outages: [{ atS: 5, durationS: null }] } }), 30);
    expect(gone.sent).toHaveLength(5);
    expect(gone.d.unsent).toBe(25);
    const random = simulate(profile({ connection: { failuresPerHour: 360, meanOutageS: 2, outages: [] } }), 3600);
    // 360 per connected hour ≈ 0.1 per second; with ~2 s outages, roughly 300 outages in an hour of ticks
    expect(random.d.stats.outages).toBeGreaterThan(200);
    expect(random.d.stats.outages).toBeLessThan(400);
  });

  it("missing measurements are sent as null (never 0) at the configured rate, with null provenance", () => {
    const p = profile({ capabilities: { ...idealProfile().capabilities, hr: true }, missing: { position: 0.2, speed: 0.1, heading: 0.1, hr: 0.3, battery: 0 } });
    const { sent } = simulate(p, 3000);
    const frac = (f: (s: (typeof sent)[number]) => boolean) => sent.filter(f).length / sent.length;
    expect(frac((s) => s.x === null)).toBeCloseTo(0.2, 1);
    expect(frac((s) => s.speed === null)).toBeCloseTo(0.1, 1);
    expect(frac((s) => s.hr === null)).toBeCloseTo(0.3, 1);
    for (const s of sent) {
      if (s.x === null) expect(s.hAcc === null && s.source!.position === null).toBe(true);
      if (s.hr === null) expect(s.source!.hr).toBeNull();
      expect(s.speed).not.toBe(0);
    }
  });

  it("capabilities: a device without a sensor never sends that measurement", () => {
    const p = profile({ capabilities: { position: true, speed: false, heading: false, hr: false, battery: false } });
    expect(simulate(p, 20).sent.every((s) => s.speed === null && s.heading === null && s.hr === null && s.battery === null)).toBe(true);
  });
});

describe("profiles", () => {
  it("every built-in profile is valid and passes the real wire schema", async () => {
    for (const [name, make] of Object.entries(PROFILES)) {
      const p = make();
      expect(validateProfile(p), name).toEqual([]);
      const [spec] = buildRoster(1, field, null, "none", { profile: name, seed: 3 });
      const rec = recorder();
      const r = await runPhantomDevice({ target: { baseUrl: "http://fake", token: "t", fetchImpl: rec.fetchImpl }, sessionId: "ses_x", spec: spec!, field, count: 50, startMs: START, now: () => 0, sleep: async () => {} });
      expect(r.rejectedBatches, name).toBe(0);
      expect(rec.stored.size, name).toBeGreaterThan(30);
    }
  });

  it("validation explains bad settings", () => {
    const bad = profile({ packetLoss: { probability: 2, retransmit: true }, clock: { offsetMs: 600_000, driftPpm: 0 } });
    expect(validateProfile(bad).join(" ")).toMatch(/probability.*clock|clock.*probability/s);
    expect(() => new PhantomDevice({ profile: bad, seed: 1, startMs: START, field, motion: still })).toThrow(/invalid device profile/);
    const badOutage = profile({ connection: { failuresPerHour: 0, meanOutageS: 0, outages: [{ atS: 5, durationS: 0 }] } });
    expect(validateProfile(badOutage).join(" ")).toMatch(/outage/);
    const forever = profile({ connection: { failuresPerHour: 0, meanOutageS: 0, outages: [{ atS: 5, durationS: null }] } });
    expect(validateProfile(forever)).toEqual([]);
  });
});
