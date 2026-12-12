import { TELEMETRY_SCHEMA_ID, type TelemetrySampleInput } from "@kinetics/telemetry";

/**
 * Pure helpers for the phone location publisher (P01-M04). The browser
 * Geolocation API reports what the device provides; anything it does not
 * provide is sent as null (unknown), never 0 (D-008).
 */

/** The subset of GeolocationPosition the publisher reads (structural, so tests need no browser). */
export interface PositionLike {
  timestamp: number;
  coords: {
    latitude: number;
    longitude: number;
    accuracy: number | null;
    speed: number | null;
    heading: number | null;
  };
}

const finite = (v: number | null | undefined): v is number => typeof v === "number" && Number.isFinite(v);

/** Converts one browser position fix into a telemetry sample, or null if the fix is unusable. */
export function positionToSample(pos: PositionLike, seq: number, source = "browser.geolocation"): TelemetrySampleInput | null {
  const { latitude, longitude, accuracy, speed, heading } = pos.coords;
  if (!finite(latitude) || !finite(longitude) || Math.abs(latitude) > 90 || Math.abs(longitude) > 180) return null;
  if (!finite(pos.timestamp)) return null;
  const spd = finite(speed) && speed >= 0 && speed <= 100 ? speed : null;
  // Course is undefined when stationary; browsers report NaN or null then.
  const hdg = finite(heading) && heading >= 0 && heading < 360 && spd !== 0 ? heading : null;
  return {
    seq,
    t: new Date(pos.timestamp).toISOString(),
    lat: latitude,
    lon: longitude,
    hAcc: finite(accuracy) && accuracy >= 0 && accuracy <= 100_000 ? accuracy : null,
    speed: spd,
    speedAcc: null, // not exposed by the Geolocation API
    heading: hdg,
    headingAcc: null,
    hr: null, // no heart-rate source in a browser
    battery: null, // Safari has no Battery Status API
    source: { position: source, hr: null },
    synthetic: false,
  };
}

/** What to do after a failed send. */
export type SendOutcome = "retry" | "drop" | "stop-unauthorized" | "stop-session";

export function classifySendFailure(status: number | null): SendOutcome {
  if (status === 400 || status === 422 || status === 413) return "drop"; // can never succeed if resent
  if (status === 401 || status === 403) return "stop-unauthorized"; // credential revoked, replaced or for another device
  if (status === 404 || status === 409) return "stop-session"; // ended or unknown session
  return "retry"; // network error, 5xx, proxy trouble
}

/**
 * Samples waiting to be sent. Kept in order; a batch is removed only after the
 * server accepted (or definitively rejected) it, so nothing is lost on a
 * dropped connection. Resends are safe: the server deduplicates by seq.
 */
export class Outbox {
  private items: TelemetrySampleInput[] = [];
  /** Samples discarded because the queue was full (oldest first). */
  overflowed = 0;
  constructor(private readonly capacity = 3600) {}
  push(s: TelemetrySampleInput) {
    this.items.push(s);
    if (this.items.length > this.capacity) {
      this.items.splice(0, this.items.length - this.capacity);
      this.overflowed++;
    }
  }
  peek(max = 100): TelemetrySampleInput[] {
    return this.items.slice(0, max);
  }
  /** Removes the first `n` items (the batch that was just sent). */
  ack(n: number) {
    this.items.splice(0, n);
  }
  get size() {
    return this.items.length;
  }
}

export function batch(sessionId: string, deviceId: string, samples: TelemetrySampleInput[]) {
  return { schema: TELEMETRY_SCHEMA_ID, sessionId, deviceId, samples };
}

/** A short random identifier (device / athlete ids are opaque; no personal data). */
export function randomId(prefix: string, bytes = 6): string {
  const a = new Uint8Array(bytes);
  crypto.getRandomValues(a);
  return `${prefix}-${Array.from(a, (b) => b.toString(16).padStart(2, "0")).join("")}`;
}
