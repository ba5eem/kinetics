import { fieldToGeo, type FieldCalibration } from "@kinetics/field";
import type { DeviceCapabilities, TelemetrySampleInput } from "@kinetics/telemetry";
import { gaussian, seededRandom, type MotionState } from "./motion";

/*
 * P03-M01 — deterministic phantom device model.
 *
 * A phantom device samples a synthetic athlete's ground-truth motion and turns
 * it into telemetry the way an imperfect real device might: sensor noise, GNSS
 * drift, a drifting clock, missing measurements, a draining battery, batching,
 * network latency, lost packets and connection outages.
 *
 * Determinism: everything here is a pure function of (profile, faults, seed,
 * start time, motion). The same inputs always produce the same samples and the
 * same transmissions in the same order. Each impairment draws from its own
 * random stream, so changing one setting (say, packet loss) does not change
 * another's numbers (say, position noise).
 *
 * The default numbers in PROFILES are illustrative settings for exercising the
 * pipeline. They are NOT measurements of any product and must not be presented
 * as the accuracy of real hardware.
 */

/** Frequencies the roadmap requires to be supported and verified (Hz). */
export const SUPPORTED_SAMPLING_HZ = [0.1, 1, 5, 10, 20] as const;
export const MAX_SAMPLING_HZ = 20;

export interface DeviceProfile {
  /** Short name, e.g. "phone-gnss". */
  name: string;
  description: string;
  capabilities: DeviceCapabilities;
  /** GNSS lat/lon, or local field x/y (a local positioning system). */
  positionInput: "geographic" | "field";
  /** Sensor sampling rate, Hz (0 < hz ≤ 20). */
  samplingHz: number;
  /** Seconds between transmissions. Samples taken in between are batched. null = send every sample. */
  transmitIntervalS: number | null;
  accuracy: {
    /** White position noise, standard deviation per axis, metres. */
    noiseM: number;
    /** Accuracy radius the device reports (hAcc), metres. null = 2 × the total simulated error SD. */
    reportedHAccM: number | null;
    /** Speed noise SD, m/s. */
    speedNoiseMps: number;
    /** Heading noise SD, degrees. */
    headingNoiseDeg: number;
  };
  /** Slowly wandering GNSS position bias (first-order Gauss–Markov per axis). null = none. */
  gpsDrift: { sigmaM: number; tauS: number } | null;
  /** Device clock: timestamps = true time + offset + elapsed × driftPpm × 1e-6. */
  clock: { offsetMs: number; driftPpm: number };
  /** null = not modelled (the device never runs out). */
  battery: { startLevel: number; drainPerHour: number; shutdownAt: number } | null;
  /** One-way network delay of each transmission. */
  latency: { meanMs: number; jitterMs: number };
  /** Probability that a transmission is lost. With retransmit, its samples go again with the next one. */
  packetLoss: { probability: number; retransmit: boolean };
  connection: {
    /** Random outages per hour of connected time. */
    failuresPerHour: number;
    /** Mean length of a random outage, seconds (exponential). */
    meanOutageS: number;
    /** Scheduled outages (seconds since start). durationS null = never reconnects. */
    outages: { atS: number; durationS: number | null }[];
  };
  /** Per-sample probability that a measurement is missing (sent as null). */
  missing: { position: number; speed: number; heading: number; hr: number; battery: number };
}

/** Legacy per-sequence fault injection (P01-M02 demo faults), still supported. */
export interface PhantomFaults {
  /** Stop transmitting from this seq (buffering samples)… */
  dropoutAtSeq?: number;
  /** …for this many samples, then resend the backlog. Omit to stay silent for good. */
  dropoutSamples?: number;
  /** Every Nth sample is held back and sent three samples later (arrives late / out of order). */
  delayEvery?: number;
  /** Every transmission also resends the previous batch (duplicates). */
  resendPrevious?: boolean;
  /** Every Nth sample (and the next two) has no position fix. */
  positionGapEvery?: number;
  /** At this seq, additionally send one malformed packet (expected to be rejected with 400). */
  invalidPacketAtSeq?: number;
}

const NO_MISSING = { position: 0, speed: 0, heading: 0, hr: 0, battery: 0 };
const PHONE_CAPS: DeviceCapabilities = { position: true, speed: true, heading: true, hr: false, battery: true };

/** A device with no impairments except 1.5 m position noise (the P01 phantom). */
export function idealProfile(samplingHz = 1): DeviceProfile {
  return {
    name: "ideal",
    description: "No impairments except 1.5 m position noise; sends every sample at once.",
    capabilities: PHONE_CAPS,
    positionInput: "geographic",
    samplingHz,
    transmitIntervalS: null,
    accuracy: { noiseM: 1.5, reportedHAccM: null, speedNoiseMps: 0, headingNoiseDeg: 0 },
    gpsDrift: null,
    clock: { offsetMs: 0, driftPpm: 0 },
    battery: { startLevel: 0.95, drainPerHour: 0.36, shutdownAt: 0 },
    latency: { meanMs: 0, jitterMs: 0 },
    packetLoss: { probability: 0, retransmit: true },
    connection: { failuresPerHour: 0, meanOutageS: 0, outages: [] },
    missing: NO_MISSING,
  };
}

/**
 * Illustrative device classes. The numbers are chosen to exercise the pipeline
 * across a plausible range; they are assumptions, not measured specifications.
 */
export const PROFILES: Record<string, (overrides?: Partial<DeviceProfile>) => DeviceProfile> = {
  ideal: (o) => ({ ...idealProfile(o?.samplingHz), ...o }),
  "phone-gnss": (o) => ({
    ...idealProfile(1),
    name: "phone-gnss",
    description: "Phone-class GNSS at 1 Hz, sent every second; drifting position, some loss and latency. Illustrative.",
    accuracy: { noiseM: 2.5, reportedHAccM: null, speedNoiseMps: 0.2, headingNoiseDeg: 8 },
    gpsDrift: { sigmaM: 2, tauS: 60 },
    clock: { offsetMs: 40, driftPpm: 20 },
    battery: { startLevel: 0.9, drainPerHour: 0.12, shutdownAt: 0.02 },
    latency: { meanMs: 150, jitterMs: 80 },
    packetLoss: { probability: 0.01, retransmit: true },
    connection: { failuresPerHour: 2, meanOutageS: 8, outages: [] },
    missing: { position: 0.01, speed: 0.02, heading: 0.02, hr: 0, battery: 0 },
    ...o,
  }),
  "watch-gnss-hr": (o) => ({
    ...idealProfile(1),
    name: "watch-gnss-hr",
    description: "Watch-class GNSS + heart rate at 1 Hz, batched every 5 s. Illustrative.",
    capabilities: { ...PHONE_CAPS, hr: true },
    transmitIntervalS: 5,
    accuracy: { noiseM: 3, reportedHAccM: null, speedNoiseMps: 0.3, headingNoiseDeg: 10 },
    gpsDrift: { sigmaM: 2.5, tauS: 90 },
    clock: { offsetMs: -120, driftPpm: 35 },
    battery: { startLevel: 0.8, drainPerHour: 0.15, shutdownAt: 0.05 },
    latency: { meanMs: 400, jitterMs: 250 },
    packetLoss: { probability: 0.02, retransmit: true },
    connection: { failuresPerHour: 3, meanOutageS: 15, outages: [] },
    missing: { position: 0.02, speed: 0.03, heading: 0.03, hr: 0.03, battery: 0 },
    ...o,
  }),
  "vest-gnss-10hz": (o) => ({
    ...idealProfile(10),
    name: "vest-gnss-10hz",
    description: "Dedicated GNSS tracker at 10 Hz, batched every second. Illustrative.",
    transmitIntervalS: 1,
    accuracy: { noiseM: 1, reportedHAccM: null, speedNoiseMps: 0.1, headingNoiseDeg: 4 },
    gpsDrift: { sigmaM: 1, tauS: 120 },
    clock: { offsetMs: 5, driftPpm: 5 },
    battery: { startLevel: 1, drainPerHour: 0.1, shutdownAt: 0.03 },
    latency: { meanMs: 60, jitterMs: 30 },
    packetLoss: { probability: 0.005, retransmit: true },
    connection: { failuresPerHour: 1, meanOutageS: 5, outages: [] },
    missing: { position: 0.005, speed: 0.005, heading: 0.005, hr: 0, battery: 0 },
    ...o,
  }),
  "lps-20hz": (o) => ({
    ...idealProfile(20),
    name: "lps-20hz",
    description: "Local positioning system at 20 Hz in field coordinates, batched every 0.5 s. Illustrative.",
    positionInput: "field",
    transmitIntervalS: 0.5,
    accuracy: { noiseM: 0.3, reportedHAccM: 0.5, speedNoiseMps: 0.05, headingNoiseDeg: 2 },
    gpsDrift: null,
    clock: { offsetMs: 0, driftPpm: 1 },
    battery: null,
    latency: { meanMs: 20, jitterMs: 10 },
    packetLoss: { probability: 0.002, retransmit: false },
    connection: { failuresPerHour: 0.5, meanOutageS: 3, outages: [] },
    missing: { position: 0.01, speed: 0, heading: 0, hr: 0, battery: 0 },
    ...o,
  }),
};

/** Checks a profile and returns the problems (empty = valid). */
export function validateProfile(p: DeviceProfile): string[] {
  const e: string[] = [];
  const prob = (v: number, name: string) => (v >= 0 && v <= 1 ? null : e.push(`${name} must be a probability in [0, 1]`));
  if (!(p.samplingHz > 0 && p.samplingHz <= MAX_SAMPLING_HZ)) e.push(`samplingHz must be in (0, ${MAX_SAMPLING_HZ}]`);
  if (p.transmitIntervalS !== null && !(p.transmitIntervalS > 0)) e.push("transmitIntervalS must be > 0 or null");
  if (p.accuracy.noiseM < 0 || p.accuracy.speedNoiseMps < 0 || p.accuracy.headingNoiseDeg < 0) e.push("noise must be ≥ 0");
  if (p.gpsDrift && !(p.gpsDrift.sigmaM >= 0 && p.gpsDrift.tauS > 0)) e.push("gpsDrift needs sigmaM ≥ 0 and tauS > 0");
  if (Math.abs(p.clock.offsetMs) > 4 * 60_000) e.push("clock offset beyond ±4 min would be refused by the server (5 min limit)");
  if (p.battery && !(p.battery.startLevel <= 1 && p.battery.startLevel > p.battery.shutdownAt && p.battery.drainPerHour >= 0))
    e.push("battery needs startLevel ≤ 1, startLevel > shutdownAt and drainPerHour ≥ 0");
  if (p.latency.meanMs < 0 || p.latency.jitterMs < 0) e.push("latency must be ≥ 0");
  prob(p.packetLoss.probability, "packetLoss.probability");
  if (p.connection.failuresPerHour < 0 || p.connection.meanOutageS < 0) e.push("connection rates must be ≥ 0");
  for (const o of p.connection.outages)
    if (!(o.atS >= 0) || (o.durationS !== null && !(o.durationS > 0))) e.push("each outage needs atS ≥ 0 and durationS > 0 (or null)");
  for (const [k, v] of Object.entries(p.missing)) prob(v, `missing.${k}`);
  return e;
}

/** Deterministic seed for an independent random stream of one device. */
const stream = (seed: number, name: string) => {
  let h = seed >>> 0;
  for (const c of name) h = Math.imul(h ^ c.charCodeAt(0), 0x9e3779b1) >>> 0;
  return seededRandom(h);
};

/** A transmission the device made. `lost` ones never reach the server. */
export interface Transmission {
  /** True (simulation) time the device sent it, ms since epoch. */
  sendAtMs: number;
  /** When it reaches the server (sendAt + latency); null when lost. */
  arriveAtMs: number | null;
  samples: TelemetrySampleInput[];
  /** Deliberately malformed packet (legacy fault), expected to be refused. */
  invalid?: boolean;
}

export type StopReason = "battery";

export interface PhantomDeviceInit {
  profile: DeviceProfile;
  faults?: PhantomFaults;
  seed: number;
  /** True time of the first sample, ms since epoch. */
  startMs: number;
  field: FieldCalibration;
  motion: (tSeconds: number) => MotionState;
  /** Heart rate (bpm) at a time since the first sample; null = no reading. */
  hrSignal?: (tSeconds: number) => number | null;
  /** Provenance written into `source.hr` (default: the P01 test signal's label). */
  hrSource?: string;
}

/**
 * The device state machine. Call `tick()` once per sampling interval, in order;
 * it returns the transmissions the device made at that moment (usually zero or
 * one). Pure given its init: no clock, no network, no global randomness.
 */
export class PhantomDevice {
  readonly p: DeviceProfile;
  private readonly f: PhantomFaults;
  private readonly rNoise: () => number;
  private readonly rDrift: () => number;
  private readonly rMissing: () => number;
  private readonly rLoss: () => number;
  private readonly rLatency: () => number;
  private readonly rOutage: () => number;
  private seq = 0;
  private bias = { x: 0, y: 0 };
  private pending: TelemetrySampleInput[] = [];
  private delayed: { releaseAtSeq: number; sample: TelemetrySampleInput }[] = [];
  private previousBatch: TelemetrySampleInput[] = [];
  private outageUntilS: number | null = null; // Infinity = for good
  /** Outages added while running (Simulation Lab "disconnect now"); checked after the profile's own. */
  private readonly addedOutages: { atS: number; durationS: number | null }[] = [];
  /**
   * Elapsed time of the last transmission, s. The next one is due a transmission interval later, on the
   * simulated clock, whether or not a sample is taken at that moment (audit #16).
   */
  private lastTransmitS: number;
  /** Whether the device was connected at its last sample; between samples the connection does not change. */
  private online = true;
  stopped: StopReason | null = null;
  readonly stats = { taken: 0, transmissions: 0, lost: 0, droppedByLoss: 0, outages: 0 };

  constructor(private readonly init: PhantomDeviceInit) {
    this.p = init.profile;
    const problems = validateProfile(this.p);
    if (problems.length) throw new Error(`invalid device profile ${this.p.name}: ${problems.join("; ")}`);
    this.f = init.faults ?? {};
    // The first transmission goes once a full interval of samples has been taken.
    this.lastTransmitS = -1 / this.p.samplingHz;
    this.rNoise = stream(init.seed, "noise");
    this.rDrift = stream(init.seed, "drift");
    this.rMissing = stream(init.seed, "missing");
    this.rLoss = stream(init.seed, "loss");
    this.rLatency = stream(init.seed, "latency");
    this.rOutage = stream(init.seed, "outage");
  }

  get intervalMs() {
    return 1000 / this.p.samplingHz;
  }
  /** Seconds between transmissions in practice (for the server's stale threshold). */
  get expectedIntervalS() {
    return Math.max(1 / this.p.samplingHz, this.p.transmitIntervalS ?? 0);
  }
  /** Samples taken but not (yet) delivered. */
  get unsent() {
    return this.pending.length + this.delayed.length;
  }
  /** True time of the next sample. */
  get nextSampleMs() {
    return this.init.startMs + this.seq * this.intervalMs;
  }

  /**
   * True time of the next transmission due strictly between this sample and the next (Infinity when none):
   * a transmission interval that is not a whole number of sampling intervals (1 Hz sent every 1.5 s) sends
   * on its own schedule, not at the next sample (audit #16). Due only while connected with samples waiting.
   */
  get nextTransmitMs(): number {
    const every = this.p.transmitIntervalS;
    if (every === null || this.stopped || !this.online || this.pending.length === 0) return Infinity;
    const dueS = this.lastTransmitS + every;
    return dueS < (this.nextSampleMs - this.init.startMs) / 1000 - 1e-9 ? this.init.startMs + dueS * 1000 : Infinity;
  }

  /**
   * Makes the transmissions due between samples (see `nextTransmitMs`), in order. `tick()` makes any that
   * are still due before it takes its sample, so callers that only tick get the same telemetry; a runner
   * calls this at `nextTransmitMs` to send them at the right moment.
   */
  transmitDue(): Transmission[] {
    const out: Transmission[] = [];
    for (let at = this.nextTransmitMs; at !== Infinity; at = this.nextTransmitMs)
      this.transmit(out, at, this.lastTransmitS + this.p.transmitIntervalS!, true);
    return out;
  }

  /**
   * Disconnects the device from its next sample on, for `durationS` seconds (null = for good).
   * Returns the outage as a schedule entry: adding the same entry to the profile's
   * `connection.outages` from the start gives exactly the same telemetry (reproducible).
   */
  addOutage(durationS: number | null): { atS: number; durationS: number | null } {
    if (durationS !== null && !(durationS > 0)) throw new Error("outage duration must be > 0 s (or null)");
    const o = { atS: (this.nextSampleMs - this.init.startMs) / 1000, durationS };
    this.addedOutages.push(o);
    return o;
  }

  /** Puts samples back (a real network failure, not a simulated one): they go with the next transmission. */
  requeue(samples: TelemetrySampleInput[]) {
    const have = new Set(this.pending.map((s) => s.seq));
    this.pending.unshift(...samples.filter((s) => !have.has(s.seq)));
  }

  batteryAt(elapsedS: number): number | null {
    const b = this.p.battery;
    return b ? Math.max(0, b.startLevel - (b.drainPerHour * elapsedS) / 3600) : null;
  }

  private connected(elapsedS: number, dtS: number): boolean {
    const c = this.p.connection;
    if (this.outageUntilS !== null) {
      if (elapsedS < this.outageUntilS) return false;
      this.outageUntilS = null;
    }
    for (const o of [...c.outages, ...this.addedOutages]) {
      if (elapsedS >= o.atS && elapsedS < o.atS + (o.durationS ?? Infinity)) {
        this.outageUntilS = o.atS + (o.durationS ?? Infinity);
        this.stats.outages++;
        return false;
      }
    }
    // Random outages: two draws per connected tick whatever the rate, so the stream does not depend on it.
    const u = this.rOutage();
    const len = -Math.log(Math.max(this.rOutage(), Number.EPSILON)) * c.meanOutageS;
    if (c.failuresPerHour > 0 && u < 1 - Math.exp((-c.failuresPerHour * dtS) / 3600)) {
      this.outageUntilS = elapsedS + len;
      this.stats.outages++;
      return false;
    }
    const f = this.f;
    if (f.dropoutAtSeq !== undefined && this.seq >= f.dropoutAtSeq && (f.dropoutSamples === undefined || this.seq < f.dropoutAtSeq + f.dropoutSamples))
      return false;
    return true;
  }

  private sample(elapsedS: number, trueMs: number): TelemetrySampleInput {
    const p = this.p;
    const m = this.init.motion(elapsedS);
    const dt = 1 / p.samplingHz;
    // Draw every random number every time (fixed count per sample) so streams stay aligned.
    const n = [gaussian(this.rNoise), gaussian(this.rNoise), gaussian(this.rNoise), gaussian(this.rNoise)];
    const d = [gaussian(this.rDrift), gaussian(this.rDrift)];
    const miss = [this.rMissing(), this.rMissing(), this.rMissing(), this.rMissing(), this.rMissing()];
    if (p.gpsDrift) {
      const a = Math.exp(-dt / p.gpsDrift.tauS);
      const s = p.gpsDrift.sigmaM * Math.sqrt(1 - a * a);
      this.bias = { x: this.bias.x * a + s * d[0]!, y: this.bias.y * a + s * d[1]! };
    }
    const gap = (this.f.positionGapEvery !== undefined && this.seq % this.f.positionGapEvery < 3 && this.seq >= this.f.positionGapEvery) || miss[0]! < p.missing.position || !p.capabilities.position;
    const px = m.x + this.bias.x + n[0]! * p.accuracy.noiseM;
    const py = m.y + this.bias.y + n[1]! * p.accuracy.noiseM;
    const position = gap ? { lat: null, lon: null, x: null, y: null } : p.positionInput === "field" ? { x: px, y: py } : fieldToGeo({ x: px, y: py }, this.init.field);
    const errSd = Math.hypot(p.accuracy.noiseM, p.gpsDrift?.sigmaM ?? 0);
    const speed = !p.capabilities.speed || miss[1]! < p.missing.speed ? null : Math.max(0, m.speed + n[2]! * p.accuracy.speedNoiseMps);
    const heading =
      !p.capabilities.heading || m.heading === null || miss[2]! < p.missing.heading
        ? null
        : (((m.heading + n[3]! * p.accuracy.headingNoiseDeg) % 360) + 360) % 360;
    const battery = !p.capabilities.battery || miss[4]! < p.missing.battery ? null : this.batteryAt(elapsedS);
    const hrValue = p.capabilities.hr && this.init.hrSignal && miss[3]! >= p.missing.hr ? this.init.hrSignal(elapsedS) : null;
    const hrOk = hrValue !== null;
    const deviceMs = trueMs + p.clock.offsetMs + elapsedS * 1000 * p.clock.driftPpm * 1e-6;
    return {
      seq: this.seq,
      t: new Date(Math.round(deviceMs)).toISOString(),
      ...position,
      hAcc: gap ? null : Math.round((p.accuracy.reportedHAccM ?? 2 * errSd) * 10) / 10,
      speed,
      heading: heading === null ? null : heading >= 360 ? 0 : heading,
      battery,
      hr: hrValue,
      source: {
        position: gap ? null : `phantom.${p.positionInput === "field" ? "local" : "gnss"}`,
        hr: hrOk ? (this.init.hrSource ?? "phantom.test-signal") : null,
      },
      synthetic: true,
    };
  }

  /** One transmission opportunity. Loss and latency are drawn every time, so their streams stay aligned. */
  private transmit(out: Transmission[], trueMs: number, elapsedS: number, go: boolean) {
    const p = this.p;
    const f = this.f;
    const lossDraw = this.rLoss();
    const latency = Math.max(0, p.latency.meanMs + gaussian(this.rLatency) * p.latency.jitterMs);
    if (!go || this.pending.length === 0) return;
    this.lastTransmitS = elapsedS;
    const batch = this.pending.slice(0, 500);
    const samples = f.resendPrevious ? [...this.previousBatch, ...batch].slice(-500) : batch;
    this.stats.transmissions++;
    if (lossDraw < p.packetLoss.probability) {
      this.stats.lost++;
      out.push({ sendAtMs: trueMs, arriveAtMs: null, samples });
      if (!p.packetLoss.retransmit) {
        this.pending.splice(0, batch.length);
        this.stats.droppedByLoss += batch.length;
      }
    } else {
      this.pending.splice(0, batch.length);
      this.previousBatch = batch;
      out.push({ sendAtMs: trueMs, arriveAtMs: trueMs + Math.round(latency), samples });
    }
  }

  /**
   * The recording ends (sample count reached): send what is still waiting for the
   * next transmission interval, if the device is connected. Same loss and latency
   * rules as any transmission.
   */
  flush(): Transmission[] {
    const out: Transmission[] = [];
    if (this.stopped) return out;
    const trueMs = this.init.startMs + Math.max(0, this.seq - 1) * this.intervalMs;
    const elapsedS = (trueMs - this.init.startMs) / 1000;
    const f = this.f;
    const inDropout = f.dropoutAtSeq !== undefined && this.seq - 1 >= f.dropoutAtSeq && (f.dropoutSamples === undefined || this.seq - 1 < f.dropoutAtSeq + f.dropoutSamples);
    const online = this.outageUntilS === null && !inDropout;
    this.transmit(out, trueMs, elapsedS, online);
    return out;
  }

  /** Takes the next sample and returns any transmissions made at that moment. */
  tick(): Transmission[] {
    if (this.stopped) return [];
    const p = this.p;
    // Transmissions due since the last sample go first, at their own times (audit #16).
    const out: Transmission[] = this.transmitDue();
    const trueMs = this.nextSampleMs;
    const elapsedS = (trueMs - this.init.startMs) / 1000;
    const level = this.batteryAt(elapsedS);
    if (p.battery && level !== null && level <= p.battery.shutdownAt + 1e-9) {
      this.stopped = "battery";
      return out;
    }
    const s = this.sample(elapsedS, trueMs);
    this.stats.taken++;
    const f = this.f;
    if (f.delayEvery !== undefined && this.seq > 0 && this.seq % f.delayEvery === 0) this.delayed.push({ releaseAtSeq: this.seq + 3, sample: s });
    else this.pending.push(s);
    for (let i = this.delayed.length - 1; i >= 0; i--) if (this.delayed[i]!.releaseAtSeq <= this.seq) this.pending.push(this.delayed.splice(i, 1)[0]!.sample);

    if (f.invalidPacketAtSeq === this.seq) {
      out.push({ sendAtMs: trueMs, arriveAtMs: trueMs, samples: [{ ...s, seq: this.seq + 1_000_000, lat: 200, lon: 0, x: undefined, y: undefined }], invalid: true });
    }

    const online = this.connected(elapsedS, 1 / p.samplingHz);
    this.online = online;
    const due = p.transmitIntervalS === null || elapsedS - this.lastTransmitS >= p.transmitIntervalS - 1e-9;
    this.transmit(out, trueMs, elapsedS, online && due);
    this.seq++;
    return out;
  }
}
