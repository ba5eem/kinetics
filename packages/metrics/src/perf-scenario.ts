import type { SessionDevice, SessionSummary, StoredSample } from "@kinetics/telemetry";
import type { MetricsWindow } from "./session";
import { gen, T0 } from "./test-helpers";

/*
 * Synthetic sessions for the observations benchmark and the parity test (audit #21). Tests and benchmarks
 * only; not exported from the package.
 */

const CAPS = { position: true, speed: true, heading: true, hr: true, battery: true };

export const SESSION: SessionSummary = {
  id: "s1", name: "Practice", sport: "american_football", synthetic: true, purpose: "synthetic_demo", startedAt: new Date(T0).toISOString(),
  endedAt: null, field: { originLat: 0, originLon: 0, bearingDeg: 0 }, kind: "other", opponent: null, team: null, venueField: null,
};

export const deviceOf = (i: number, o: Partial<SessionDevice> = {}): SessionDevice => ({
  deviceId: `d${i}`, athleteId: `a${i}`, athleteLabel: `Synthetic ${i}`, marker: String(i), team: i % 2 ? "Offense" : "Defense", playingPosition: "WR",
  capabilities: CAPS, expectedIntervalS: 0.1, synthetic: true, counters: { accepted: 0, duplicates: 0, late: 0 }, ...o,
});

export const windowAt = (id: string, kind: "session" | "drill", fromS: number, toS: number): MetricsWindow => ({
  id, kind, label: kind === "drill" ? `Drill ${id}` : null,
  from: new Date(T0 + fromS * 1000).toISOString(), to: new Date(T0 + toS * 1000).toISOString(), open: false,
});

/**
 * The audit's case: `athletes` athletes at 10 Hz for `durationS` (constant 3 m/s, 130 bpm), the whole session
 * and `drills` non-overlapping drills of equal length.
 */
export function benchScenario(o: { athletes: number; drills: number; durationS?: number }) {
  const durationS = o.durationS ?? 1200;
  const devices = Array.from({ length: o.athletes }, (_, i) => deviceOf(i + 1));
  const samples = new Map<string, StoredSample[]>(
    devices.map((d, i) => [d.deviceId, gen({ hz: 10, durationS, speed: () => 3, deviceSpeed: true, hr: () => 130, seed: i + 1 })]),
  );
  const span = o.drills ? durationS / o.drills : 0;
  const windows = [windowAt("session", "session", 0, durationS), ...Array.from({ length: o.drills }, (_, k) => windowAt(`w${k + 1}`, "drill", k * span, (k + 1) * span))];
  return { devices, samples, windows };
}

/**
 * Harder data for parity: sprints, gaps at and inside window edges, low and unknown accuracy, duplicates,
 * out-of-order samples, heart-rate gaps and a recovery after a drill, a 1 Hz device without device speed,
 * a device without data, drills that share an edge, end in a gap or run past the data.
 */
export function parityScenario() {
  // Every 40 s: 2 s at 3 m/s² up to a sprint of 5 s, then 2 s down (acceleration efforts).
  const sprint = (t: number) => {
    if (t > 560) return 0.2;
    const u = t % 40;
    return u >= 8 && u < 10 ? 2.5 + 3 * (u - 8) : u >= 10 && u < 15 ? 8.5 + (t % 7) / 10 : u >= 15 && u < 17 ? 8.5 - 3 * (u - 15) : 2.5;
  };
  const a = gen({
    hz: 10, durationS: 620, speed: sprint, deviceSpeed: true, noiseM: 0.3, jitter: 0.2, seed: 11,
    hr: (t) => (t >= 200 && t < 230 ? null : 120 + 40 * Math.sin(t / 50)),
    skip: (t) => (t >= 120 && t < 126) || (t >= 299.5 && t < 303),
  });
  // Accuracy: some worse than the limit, some not reported.
  a.forEach((s, i) => {
    if (i % 97 === 0) s.hAcc = 40;
    else if (i % 131 === 0) s.hAcc = null;
  });
  // Duplicates and out-of-order arrival.
  a.splice(500, 0, { ...a[499]! });
  a.splice(800, 0, { ...a[650]!, seq: 1_000_000 });
  const swap = a[1200]!;
  a[1200] = a[1210]!;
  a[1210] = swap;
  const b = gen({ hz: 1, durationS: 500, speed: (t) => (t < 100 ? 1 : 4), deviceSpeed: false, noiseM: 1, hAcc: 3, seed: 12, skip: (t) => t >= 250 && t < 256 });
  // Heart rate from a measuring strap ("test-strap", samples not flagged synthetic): the reference was written when the
  // metrics ignored the sample's synthetic flag (audit #273), so the parity data is the measured case it described.
  for (const s of [...a, ...b]) s.synthetic = false;
  const devices = [deviceOf(1), deviceOf(2, { expectedIntervalS: 1, capabilities: { ...CAPS, hr: false } }), deviceOf(3)];
  const samples = new Map<string, StoredSample[]>([["d1", a], ["d2", b], ["d3", []]]);
  const windows = [
    windowAt("session", "session", 0, 650),
    windowAt("w1", "drill", 0, 60),
    windowAt("w2", "drill", 60, 120),
    windowAt("w3", "drill", 120.05, 300),
    windowAt("w4", "drill", 300, 301.5),
    windowAt("w5", "drill", 400, 560),
    windowAt("w6", "drill", 560, 650),
    windowAt("w7", "drill", 700, 760),
  ];
  return { devices, samples, windows };
}
