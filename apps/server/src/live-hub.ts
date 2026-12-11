import type { ConnectionState, LiveMessage, StoredSample } from "@kinetics/telemetry";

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
}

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
  private timer: NodeJS.Timeout | null = null;

  constructor(opts: LiveHubOptions = {}) {
    this.now = opts.now ?? Date.now;
    this.staleFactor = opts.staleFactor ?? 3;
    this.offlineFactor = opts.offlineFactor ?? 10;
    this.tickMs = opts.tickMs ?? 500;
  }

  classify(lastReceivedAt: number | null, expectedIntervalS: number): ConnectionState {
    if (lastReceivedAt === null) return "offline";
    const age = this.now() - lastReceivedAt;
    if (age > this.offlineFactor * expectedIntervalS * 1000) return "offline";
    if (age > this.staleFactor * expectedIntervalS * 1000) return "stale";
    return "live";
  }

  private session(id: string): SessionState {
    let s = this.sessions.get(id);
    if (!s) {
      s = { subs: new Set(), devices: new Map() };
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

  /** Called after samples are persisted. `samples` are the newly stored ones (duplicates excluded). */
  publish(sessionId: string, deviceId: string, expectedIntervalS: number, samples: StoredSample[]): void {
    const d = this.ensureDevice(sessionId, deviceId, expectedIntervalS);
    d.lastReceivedAt = this.now();
    if (d.state !== "live") {
      d.state = "live";
      this.broadcast(sessionId, {
        type: "connection", sessionId, deviceId, state: "live",
        lastReceivedAt: new Date(d.lastReceivedAt).toISOString(),
      });
    }
    let newest: StoredSample | null = null;
    for (const s of samples) {
      const t = Date.parse(s.t);
      const nt = newest ? Date.parse(newest.t) : null;
      if (newest === null || t > nt! || (t === nt && s.seq > newest.seq)) newest = s;
    }
    if (!newest) return;
    const t = Date.parse(newest.t);
    if (d.lastT !== null && (t < d.lastT || (t === d.lastT && newest.seq <= d.lastSeq))) return; // late sample
    d.lastT = t;
    d.lastSeq = newest.seq;
    this.broadcast(sessionId, { type: "sample", sessionId, deviceId, sample: newest });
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
    this.broadcast(sessionId, { type: "session_ended", sessionId, endedAt });
    this.sessions.get(sessionId)?.devices.clear();
  }

  start(): void {
    if (!this.timer) this.timer = setInterval(() => this.tick(), this.tickMs);
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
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
