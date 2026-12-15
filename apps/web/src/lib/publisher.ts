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
 * What one send's answer means for its batch (audit #236). A `202` is accepted; after the session ended
 * (`sessionEnded`), the server stored only what was measured before the end and refused the rest (`afterEnd`, and
 * `beforeStart` for samples before this device's interval), so `sent + refused` is always the batch size. Any other
 * answer is classified by `classifySendFailure`.
 */
export type SendResult =
  | { kind: "accepted"; sent: number; refused: number; ended: boolean }
  | { kind: SendOutcome };
export function sendResult(status: number | null, body: unknown, batchSize: number): SendResult {
  if (status === 202) {
    const b = (body && typeof body === "object" ? body : {}) as { sessionEnded?: unknown; afterEnd?: unknown; beforeStart?: unknown };
    const count = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? Math.max(0, Math.floor(v)) : 0);
    const ended = b.sessionEnded === true;
    const refused = ended ? Math.min(batchSize, count(b.afterEnd) + count(b.beforeStart)) : 0;
    return { kind: "accepted", sent: batchSize - refused, refused, ended };
  }
  return { kind: classifySendFailure(status) };
}

/**
 * Samples waiting to be sent. Kept in order; a sample is removed only after the
 * server accepted (or definitively rejected) the batch it was sent in, so nothing
 * is lost on a dropped connection. Resends are safe: the server deduplicates by seq.
 *
 * A batch is taken with `take`, then settled with `ack` (accepted or definitively
 * rejected) or `retry` (to be sent again). It is settled by the exact samples it
 * carried (#6), never by a count: while it is in flight new fixes arrive, and a full
 * queue evicts its oldest samples, so "the first n" would remove unsent fixes.
 * A sample evicted while in flight counts as lost only if its batch is not accepted.
 */
export class Outbox {
  private items: TelemetrySampleInput[] = [];
  private inFlight = new Set<TelemetrySampleInput>();
  /** In-flight samples evicted by overflow: delivered if their batch is accepted, lost otherwise. */
  private evictedInFlight = new Set<TelemetrySampleInput>();
  /** Samples discarded, never delivered, because the queue was full (oldest first). */
  overflowed = 0;
  constructor(private readonly capacity = 3600) {}
  push(s: TelemetrySampleInput) {
    this.items.push(s);
    if (this.items.length > this.capacity) {
      for (const old of this.items.splice(0, this.items.length - this.capacity)) {
        if (this.inFlight.has(old)) this.evictedInFlight.add(old);
        else this.overflowed++;
      }
    }
  }
  peek(max = 100): TelemetrySampleInput[] {
    return this.items.slice(0, max);
  }
  /** The next batch to send (oldest first), marked as in flight until `ack` or `retry`. */
  take(max = 100): TelemetrySampleInput[] {
    const batch = this.peek(max);
    this.inFlight = new Set(batch);
    this.evictedInFlight.clear();
    return batch;
  }
  /** The batch was accepted or definitively rejected: its samples leave the queue; samples added since stay. */
  ack(sent: readonly TelemetrySampleInput[]) {
    const done = new Set(sent);
    this.items = this.items.filter((s) => !done.has(s));
    this.settle(sent, false);
  }
  /** The batch will be sent again: its samples stay queued, except those the queue evicted meanwhile, now lost. */
  retry(sent: readonly TelemetrySampleInput[]) {
    this.settle(sent, true);
  }
  private settle(sent: readonly TelemetrySampleInput[], failed: boolean) {
    for (const s of sent) {
      if (this.evictedInFlight.delete(s) && failed) this.overflowed++;
      this.inFlight.delete(s);
    }
  }
  get size() {
    return this.items.length;
  }
  /**
   * Sending has ended for good (the credential or session was refused): every sample still queued can never be
   * delivered. They leave the queue and their number is returned, to be reported (audit #236). Call it only when no
   * batch is in flight.
   */
  discardAll(): number {
    const n = this.items.length;
    this.items = [];
    this.inFlight.clear();
    this.evictedInFlight.clear();
    return n;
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
