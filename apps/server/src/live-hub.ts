import { LIVE_RECENT_LIMIT, type ConnectionState, type DeviceCounters, type LiveDeviceUpdate, type LiveMessage, type StoredSample } from "@kinetics/telemetry";

/** Anything that can receive a serialised message (a WebSocket in production, a fake in tests). */
export interface Subscriber {
  send(data: string): void;
}

export interface LiveHubOptions {
  now?: () => number;
  /** A device is "stale" after this many expected intervals without data (assumption: 3). */
  staleFactor?: number;
  /** A device is "offline" after this many expected intervals without data (assumption: 10). */
  offlineFactor?: number;
  tickMs?: number;
  /**
   * Updates are coalesced per device and flushed at this interval (assumption:
   * 100 ms ≈ 10 updates/s per subscriber, regardless of athlete count or
   * sensor rate). 0 flushes immediately (tests).
   */
  flushMs?: number;
}

/** How many ended sessions a hub remembers, to ignore late publications for them (audit #227). */
const ENDED_REMEMBERED = 10_000;

interface DeviceState {
  expectedIntervalS: number;
  /** Device time (ms) and seq of the newest sample broadcast as "current". */
  lastT: number | null;
  lastSeq: number;
  lastReceivedAt: number | null;
  state: ConnectionState;
}

interface SessionState {
  subs: Set<Subscriber>;
  devices: Map<string, DeviceState>;
  /** Coalesced, not yet broadcast updates (newest per device). */
  pending: Map<string, LiveDeviceUpdate>;
}

/**
 * In-process fan-out of live telemetry to WebSocket subscribers.
 *
 * - Only the newest sample per device (by device time, then seq) is pushed as
 *   current; late or out-of-order samples are persisted but not shown as live.
 * - Connection state (live / stale / offline) is derived from receive time and
 *   the device's expected transmission interval.
 * Single process by design (DECISIONS.md D-003); no broker until measured need.
 */
export class LiveHub {
  private readonly sessions = new Map<string, SessionState>();
  private readonly now: () => number;
  private readonly staleFactor: number;
  private readonly offlineFactor: number;
  private readonly tickMs: number;
  private readonly flushMs: number;
  private timer: NodeJS.Timeout | null = null;
  private flushTimer: NodeJS.Timeout | null = null;

  constructor(opts: LiveHubOptions = {}) {
    this.now = opts.now ?? Date.now;
    this.staleFactor = opts.staleFactor ?? 3;
    this.offlineFactor = opts.offlineFactor ?? 10;
    this.tickMs = opts.tickMs ?? 500;
    this.flushMs = opts.flushMs ?? 100;
  }

  classify(lastReceivedAt: number | null, expectedIntervalS: number): ConnectionState {
    if (lastReceivedAt === null) return "offline";
    const age = this.now() - lastReceivedAt;
    if (age > this.offlineFactor * expectedIntervalS * 1000) return "offline";
    if (age > this.staleFactor * expectedIntervalS * 1000) return "stale";
    return "live";
  }

  /** Sessions this hub was told have ended (insertion order). */
  private readonly ended = new Set<string>();

  private session(id: string): SessionState {
    let s = this.sessions.get(id);
    if (!s) {
      s = { subs: new Set(), devices: new Map(), pending: new Map() };
      this.sessions.set(id, s);
    }
    return s;
  }

  /** Seeds device state (e.g. from the database when a subscriber connects after a restart). */
  ensureDevice(
    sessionId: string,
    deviceId: string,
    expectedIntervalS: number,
    seed?: { latest: StoredSample | null; lastReceivedAt: number | null },
  ): DeviceState {
    const s = this.session(sessionId);
    let d = s.devices.get(deviceId);
    if (!d) {
      const lastReceivedAt = seed?.lastReceivedAt ?? null;
      d = {
        expectedIntervalS,
        lastT: seed?.latest ? Date.parse(seed.latest.t) : null,
        lastSeq: seed?.latest ? seed.latest.seq : -1,
        lastReceivedAt,
        state: this.classify(lastReceivedAt, expectedIntervalS),
      };
      s.devices.set(deviceId, d);
    }
    return d;
  }

  deviceState(sessionId: string, deviceId: string): ConnectionState | null {
    return this.sessions.get(sessionId)?.devices.get(deviceId)?.state ?? null;
  }

  subscribe(sessionId: string, sub: Subscriber, snapshot: LiveMessage): () => void {
    const s = this.session(sessionId);
    try {
      this.sendTo(sub, snapshot);
    } catch {
      return () => {};
    }
    s.subs.add(sub);
    return () => {
      s.subs.delete(sub);
    };
  }

  subscriberCount(sessionId: string): number {
    return this.sessions.get(sessionId)?.subs.size ?? 0;
  }

  /**
   * Called after samples are persisted. `samples` are the newly stored ones
   * (duplicates excluded); `counters` are the device's totals after this batch.
   * The update is coalesced with others for the same device until the next flush.
   */
  publish(
    sessionId: string,
    deviceId: string,
    expectedIntervalS: number,
    samples: StoredSample[],
    counters: DeviceCounters,
  ): void {
    // A publication that arrives after the session was ended (its batch committed just before the end) must not
    // bring a device back to "live" (audit #227).
    if (this.ended.has(sessionId)) return;
    const d = this.ensureDevice(sessionId, deviceId, expectedIntervalS);
    d.lastReceivedAt = this.now();
    const lastReceivedAt = new Date(d.lastReceivedAt).toISOString();
    if (d.state !== "live") {
      d.state = "live";
      this.broadcast(sessionId, { type: "connection", sessionId, deviceId, state: "live", lastReceivedAt });
    }
    // Samples newer than the last one shown, in device-time order: late / out-of-order
    // samples are persisted but never shown as current.
    const last = d.lastT === null ? null : { t: new Date(d.lastT).toISOString(), seq: d.lastSeq };
    const fresh = samples.filter((x) => last === null || isNewer(x, last)).sort((a, b) => (isNewer(a, b) ? 1 : -1));
    const current = fresh[fresh.length - 1] ?? null;
    if (current) {
      d.lastT = Date.parse(current.t);
      d.lastSeq = current.seq;
    }
    const s = this.session(sessionId);
    const prev = s.pending.get(deviceId);
    const recent = [...(prev?.recent ?? []), ...fresh];
    s.pending.set(deviceId, {
      deviceId,
      sample: current ?? prev?.sample ?? null,
      recent: recent.length > LIVE_RECENT_LIMIT ? recent.slice(recent.length - LIVE_RECENT_LIMIT) : recent,
      counters,
      lastReceivedAt,
    });
    if (this.flushMs === 0) this.flush();
  }

  /** Sends all coalesced updates, one message per session. */
  flush(): void {
    for (const [sessionId, s] of this.sessions) {
      if (s.pending.size === 0) continue;
      const updates = [...s.pending.values()];
      s.pending.clear();
      this.broadcast(sessionId, { type: "updates", sessionId, updates });
    }
  }

  /** Tells subscribers about a newly registered device or a new session event. */
  announce(msg: Extract<LiveMessage, { type: "device_registered" | "event" }>): void {
    this.broadcast(msg.sessionId, msg);
  }

  /** Re-evaluates connection states and broadcasts changes. */
  tick(): void {
    for (const [sessionId, s] of this.sessions) {
      for (const [deviceId, d] of s.devices) {
        const state = this.classify(d.lastReceivedAt, d.expectedIntervalS);
        if (state !== d.state) {
          d.state = state;
          this.broadcast(sessionId, {
            type: "connection", sessionId, deviceId, state,
            lastReceivedAt: d.lastReceivedAt === null ? null : new Date(d.lastReceivedAt).toISOString(),
          });
        }
      }
      if (s.subs.size === 0 && [...s.devices.values()].every((d) => d.state === "offline")) {
        this.sessions.delete(sessionId);
      }
    }
  }

  endSession(sessionId: string, endedAt: string): void {
    this.ended.add(sessionId);
    // Bounded memory: the oldest ended sessions are forgotten first (a publication for one of those is still
    // refused by the caller, which reads the end under the session lock).
    if (this.ended.size > ENDED_REMEMBERED) this.ended.delete(this.ended.values().next().value!);
    this.flush();
    this.broadcast(sessionId, { type: "session_ended", sessionId, endedAt });
    this.sessions.get(sessionId)?.devices.clear();
  }

  start(): void {
    if (!this.timer) this.timer = setInterval(() => this.tick(), this.tickMs);
    this.timer.unref?.();
    if (this.flushMs > 0 && !this.flushTimer) {
      this.flushTimer = setInterval(() => this.flush(), this.flushMs);
      this.flushTimer.unref?.();
    }
  }

  stop(): void {
    this.flush();
    if (this.timer) clearInterval(this.timer);
    if (this.flushTimer) clearInterval(this.flushTimer);
    this.timer = null;
    this.flushTimer = null;
  }

  private broadcast(sessionId: string, msg: LiveMessage): void {
    const s = this.sessions.get(sessionId);
    if (!s) return;
    const data = JSON.stringify(msg);
    for (const sub of s.subs) {
      try {
        sub.send(data);
      } catch {
        s.subs.delete(sub);
      }
    }
  }

  private sendTo(sub: Subscriber, msg: LiveMessage): void {
    sub.send(JSON.stringify(msg));
  }
}

/** Newer by device time, ties broken by sequence number. */
function isNewer(a: Pick<StoredSample, "t" | "seq">, b: Pick<StoredSample, "t" | "seq">): boolean {
  const ta = Date.parse(a.t), tb = Date.parse(b.t);
  return ta > tb || (ta === tb && a.seq > b.seq);
}
