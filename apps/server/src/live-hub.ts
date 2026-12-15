import { LIVE_RECENT_LIMIT, type ConnectionState, type DeviceCounters, type LiveDeviceUpdate, type LiveMessage, type StoredSample } from "@kinetics/telemetry";

/** Anything that can receive a serialised message (a WebSocket in production, a fake in tests). */
export interface Subscriber {
  send(data: string): void;
  /** Ends the connection (a WebSocket's close); called when the subscription's access ends (audit #269). */
  close?(code: number, reason: string): void;
}

/**
 * What a live subscription was authorized with (audit #269). The hub delivers nothing after `expiresAt`, and
 * re-checks the authorization (`check`) when one of its `keys` changes and periodically, so a sign-out, a disabled
 * account, a password reset, a revoked token or an expiry ends the subscription, including updates already queued.
 */
export interface LiveGrant {
  /** Keys that name the authorization, e.g. "account:<id>", "token:<id>", "signin:<digest>". */
  keys: string[];
  /** Server time (ms) the authorization lapses unless re-checked (sign-in lifetime or idle limit, token expiry); null: never. */
  expiresAt: number | null;
  /** Reads the authorization again without extending it: its current deadline, or null when it no longer holds. */
  check: () => Promise<{ expiresAt: number | null } | null>;
}

/** A subscription being set up (audit #3): messages are held from `open` until `ready` sends the snapshot. */
export interface PendingSubscription {
  /** Sends the snapshot, then everything published since `open` that it does not already contain, exactly once. */
  ready(snapshot: Extract<LiveMessage, { type: "snapshot" }>): void;
  /** Removes the subscription (a disconnect during setup, or later). Safe to call more than once. */
  cancel(): void;
}

/** WebSocket close codes the hub uses when it ends a subscription. */
export const LIVE_CLOSE = { accessEnded: 4401, overflow: 1013 } as const;
/** Most messages held for one subscriber while its snapshot is read or its access is re-checked. */
export const LIVE_HELD_LIMIT = 10_000;
/**
 * Clock tolerance for measurement freshness (audit #274), ms. A device's clock may be behind the server's by up to
 * this much and its newest fix still counts as current; equally, a queued fix that is the first the hub sees from a
 * device can look at most this much younger than it is. Device clocks ahead of the server are measured, not assumed.
 */
export const LIVE_CLOCK_TOLERANCE_MS = 10_000;

/** A Simulation Lab run's clock, for sessions whose device time is simulated (audit #274). */
export type SimClockLookup = (sessionId: string) => { nowMs: number; rate: number } | null;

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
  /** Simulated clocks of Simulation Lab sessions (their device time is backdated and runs at the run's speed). */
  simClock?: SimClockLookup;
}

/** How many ended sessions a hub remembers, to ignore late publications for them (audit #227). */
const ENDED_REMEMBERED = 10_000;

interface DeviceState {
  expectedIntervalS: number;
  /** Device time (ms) and seq of the newest sample broadcast as "current". */
  lastT: number | null;
  lastSeq: number;
  /** Server time of the last receipt (connectivity), whether or not it carried a newer measurement. */
  lastReceivedAt: number | null;
  /**
   * Estimated server-minus-device clock offset (ms): the smallest receipt-minus-measurement time seen. A queued (old)
   * fix has a larger difference than a fresh one, so it does not move it. For real devices it is never more than
   * LIVE_CLOCK_TOLERANCE_MS; synthetic data may be deliberately backdated, so there the first receipt sets it.
   * Null until the first sample.
   */
  offsetMs: number | null;
  state: ConnectionState;
}

interface SubState {
  sub: Subscriber;
  grant: LiveGrant | null;
  /** The snapshot was sent. */
  ready: boolean;
  /** Access re-checks in progress. */
  checking: number;
  /** Messages held while not ready or while checking (null when delivering directly). */
  held: LiveMessage[] | null;
}

interface SessionState {
  subs: Map<Subscriber, SubState>;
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
  /** Simulation Lab clocks (set by the app when the Lab is enabled). */
  simClock: SimClockLookup | null;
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
    this.simClock = opts.simClock ?? null;
  }

  classify(lastAt: number | null, expectedIntervalS: number): ConnectionState {
    if (lastAt === null) return "offline";
    const age = this.now() - lastAt;
    if (age > this.offlineFactor * expectedIntervalS * 1000) return "offline";
    if (age > this.staleFactor * expectedIntervalS * 1000) return "stale";
    return "live";
  }

  /** Sessions this hub was told have ended (insertion order). */
  private readonly ended = new Set<string>();

  private session(id: string): SessionState {
    let s = this.sessions.get(id);
    if (!s) {
      s = { subs: new Map(), devices: new Map(), pending: new Map() };
      this.sessions.set(id, s);
    }
    return s;
  }

  /** Marks a session ended without broadcasting (e.g. when a viewer opens an already-ended session, audit #276). */
  markEnded(sessionId: string): void {
    this.ended.add(sessionId);
    if (this.ended.size > ENDED_REMEMBERED) this.ended.delete(this.ended.values().next().value!);
    this.sessions.get(sessionId)?.devices.clear();
  }

  /** Seeds device state (e.g. from the database when a subscriber connects after a restart). */
  ensureDevice(
    sessionId: string,
    deviceId: string,
    expectedIntervalS: number,
    seed?: { latest: StoredSample | null; lastReceivedAt: number | null },
  ): DeviceState {
    if (this.ended.has(sessionId)) {
      const latest = seed?.latest ?? null;
      return {
        expectedIntervalS,
        lastT: latest ? Date.parse(latest.t) : null,
        lastSeq: latest ? latest.seq : -1,
        lastReceivedAt: seed?.lastReceivedAt ?? null,
        offsetMs: null,
        state: "offline",
      };
    }
    const s = this.session(sessionId);
    let d = s.devices.get(deviceId);
    if (!d) {
      const latest = seed?.latest ?? null;
      d = {
        expectedIntervalS,
        lastT: latest ? Date.parse(latest.t) : null,
        lastSeq: latest ? latest.seq : -1,
        lastReceivedAt: seed?.lastReceivedAt ?? null,
        offsetMs: null,
        state: "offline",
      };
      if (latest) this.observe(d, Date.parse(latest.receivedAt), latest);
      d.state = this.classify(this.effectiveAt(sessionId, d), expectedIntervalS);
      s.devices.set(deviceId, d);
    }
    return d;
  }

  deviceState(sessionId: string, deviceId: string): ConnectionState | null {
    return this.sessions.get(sessionId)?.devices.get(deviceId)?.state ?? null;
  }

  /**
   * When the device's newest current measurement was taken, on the server clock (audit #274), or null when unknown.
   * Separate from the last receipt: a queued backlog or a retry of duplicates is a receipt, not a fresh measurement.
   */
  measuredAt(sessionId: string, deviceId: string): string | null {
    const d = this.sessions.get(sessionId)?.devices.get(deviceId);
    const at = d ? this.measuredAtMs(sessionId, d) : null;
    return at === null ? null : new Date(at).toISOString();
  }

  private observe(d: DeviceState, receivedAt: number, x: Pick<StoredSample, "t" | "synthetic">) {
    const t = Date.parse(x.t);
    if (!Number.isFinite(receivedAt) || !Number.isFinite(t)) return;
    d.offsetMs = Math.min(d.offsetMs ?? (x.synthetic ? Infinity : LIVE_CLOCK_TOLERANCE_MS), receivedAt - t);
  }

  private measuredAtMs(sessionId: string, d: DeviceState): number | null {
    if (d.lastT === null) return null;
    // A Simulation Lab session runs on a simulated, backdated clock: the measurement's age is its distance from
    // the run's clock now, in wall time at the run's speed (frozen while paused; the receipts stop then anyway).
    const sim = this.simClock?.(sessionId) ?? null;
    if (sim) return this.now() - Math.max(0, sim.nowMs - d.lastT) / Math.max(sim.rate, 1e-6);
    return d.lastT + (d.offsetMs ?? LIVE_CLOCK_TOLERANCE_MS);
  }

  /** What the state is judged by: the older of the last receipt and the newest measurement (audit #274). */
  private effectiveAt(sessionId: string, d: DeviceState): number | null {
    const m = this.measuredAtMs(sessionId, d);
    if (m === null || d.lastReceivedAt === null) return null;
    return Math.min(m, d.lastReceivedAt);
  }

  /** Subscribes with the snapshot at once (no setup gap to cover, no access lifetime). */
  subscribe(sessionId: string, sub: Subscriber, snapshot: Extract<LiveMessage, { type: "snapshot" }>, grant: LiveGrant | null = null): () => void {
    const p = this.open(sessionId, sub, grant);
    p.ready(snapshot);
    return p.cancel;
  }

  /**
   * Registers a subscriber BEFORE its snapshot is read (audit #3): whatever is published meanwhile is held and,
   * once `ready` sends the snapshot, delivered without what the snapshot already holds.
   */
  open(sessionId: string, sub: Subscriber, grant: LiveGrant | null = null): PendingSubscription {
    const s = this.session(sessionId);
    const st: SubState = { sub, grant, ready: false, checking: 0, held: [] };
    s.subs.set(sub, st);
    let cancelled = false;
    const cancel = () => {
      cancelled = true;
      if (s.subs.get(sub) === st) s.subs.delete(sub);
    };
    return {
      cancel,
      ready: (snapshot) => {
        if (cancelled || s.subs.get(sub) !== st) return;
        if (this.lapsed(st)) return this.drop(s, st, "access_expired");
        try {
          this.sendTo(sub, snapshot);
        } catch {
          return cancel();
        }
        st.ready = true;
        const held = (st.held ?? []).map((m) => withoutSnapshot(m, snapshot)).filter((m): m is LiveMessage => m !== null);
        st.held = st.checking > 0 ? held : null;
        if (st.held === null) for (const m of held) if (!this.deliver(s, st, m)) return;
      },
    };
  }

  subscriberCount(sessionId: string): number {
    return this.sessions.get(sessionId)?.subs.size ?? 0;
  }

  /**
   * Re-checks the authorization of every subscription named by `key` (audit #269). From the call on, nothing is
   * delivered to them until the check is done; with `change` (the database change that may end the access), the
   * hold starts before it and the check runs after it, so no update slips through in between. Subscriptions whose
   * access no longer holds are closed and their held updates discarded; the others receive what was held.
   */
  async revalidate<T>(key: string, change?: () => Promise<T>): Promise<T | undefined> {
    return this.recheck((g) => g.keys.includes(key), change);
  }

  /** Re-checks every subscription with a grant (periodically: catches changes made outside this process). */
  async revalidateAll(): Promise<void> {
    await this.recheck(() => true);
  }

  private async recheck<T>(match: (g: LiveGrant) => boolean, change?: () => Promise<T>): Promise<T | undefined> {
    const held: [SessionState, SubState][] = [];
    for (const s of this.sessions.values()) {
      for (const st of s.subs.values()) {
        if (!st.grant || !match(st.grant)) continue;
        st.checking++;
        st.held ??= [];
        held.push([s, st]);
      }
    }
    let out: T | undefined;
    try {
      if (change) out = await change();
    } finally {
      await Promise.all(held.map(async ([s, st]) => {
        let r: { expiresAt: number | null } | null = null;
        try {
          r = await st.grant!.check();
        } catch {
          r = null; // cannot confirm the access: end the subscription (the viewer reconnects and is checked again)
        }
        st.checking--;
        if (s.subs.get(st.sub) !== st) return;
        if (r === null) return this.drop(s, st, "access_revoked");
        st.grant!.expiresAt = r.expiresAt;
        if (st.checking === 0 && st.ready) {
          const queued = st.held ?? [];
          st.held = null;
          for (const m of queued) if (!this.deliver(s, st, m)) return;
        }
      }));
    }
    return out;
  }

  private lapsed(st: SubState): boolean {
    return st.grant !== null && st.grant.expiresAt !== null && this.now() >= st.grant.expiresAt;
  }

  private drop(s: SessionState, st: SubState, reason: string) {
    if (s.subs.get(st.sub) === st) s.subs.delete(st.sub);
    st.held = null;
    try {
      st.sub.close?.(LIVE_CLOSE.accessEnded, reason);
    } catch {
      // already closed
    }
  }

  /** Delivers or holds one message; false when the subscriber was removed. */
  private deliver(s: SessionState, st: SubState, msg: LiveMessage, data?: string): boolean {
    if (this.lapsed(st)) {
      this.drop(s, st, "access_expired");
      return false;
    }
    if (st.held) {
      if (st.held.length >= LIVE_HELD_LIMIT) {
        s.subs.delete(st.sub);
        st.held = null;
        try {
          st.sub.close?.(LIVE_CLOSE.overflow, "too_many_updates_reconnect");
        } catch {
          // already closed
        }
        return false;
      }
      st.held.push(msg);
      return true;
    }
    try {
      st.sub.send(data ?? JSON.stringify(msg));
      return true;
    } catch {
      s.subs.delete(st.sub);
      return false;
    }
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
    for (const x of samples) this.observe(d, d.lastReceivedAt, x);
    // Samples newer than the last one shown, in device-time order: late / out-of-order
    // samples are persisted but never shown as current.
    const last = d.lastT === null ? null : { t: new Date(d.lastT).toISOString(), seq: d.lastSeq };
    const fresh = samples.filter((x) => last === null || isNewer(x, last)).sort((a, b) => (isNewer(a, b) ? 1 : -1));
    const current = fresh[fresh.length - 1] ?? null;
    if (current) {
      d.lastT = Date.parse(current.t);
      d.lastSeq = current.seq;
    }
    // A receipt alone is not freshness (audit #274): a drained offline queue or a retry of duplicates keeps the
    // device stale or offline until a recent enough measurement arrives.
    const state = this.classify(this.effectiveAt(sessionId, d), d.expectedIntervalS);
    const measuredAt = this.measuredAt(sessionId, deviceId);
    if (state !== d.state) {
      d.state = state;
      this.broadcast(sessionId, { type: "connection", sessionId, deviceId, state, lastReceivedAt, measuredAt });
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
      measuredAt,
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
      // An expired access ends its subscription even when nothing is being sent (audit #269).
      for (const st of [...s.subs.values()]) if (this.lapsed(st)) this.drop(s, st, "access_expired");
      for (const [deviceId, d] of s.devices) {
        const state = this.classify(this.effectiveAt(sessionId, d), d.expectedIntervalS);
        if (state !== d.state) {
          d.state = state;
          this.broadcast(sessionId, {
            type: "connection", sessionId, deviceId, state,
            lastReceivedAt: d.lastReceivedAt === null ? null : new Date(d.lastReceivedAt).toISOString(),
            measuredAt: this.measuredAt(sessionId, deviceId),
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
    for (const st of [...s.subs.values()]) this.deliver(s, st, msg, data);
  }

  private sendTo(sub: Subscriber, msg: LiveMessage): void {
    sub.send(JSON.stringify(msg));
  }
}

/**
 * A message held during setup, without what the snapshot already contains (audit #3): samples not newer than the
 * snapshot's latest for their device, events and devices it lists. Null when nothing is left.
 */
function withoutSnapshot(m: LiveMessage, snap: Extract<LiveMessage, { type: "snapshot" }>): LiveMessage | null {
  switch (m.type) {
    case "updates": {
      const latest = new Map(snap.devices.map((d) => [d.deviceId, d.latest]));
      const updates = m.updates.map((u) => {
        const shown = latest.get(u.deviceId) ?? null;
        if (shown === null) return u;
        const recent = u.recent.filter((x) => isNewer(x, shown));
        const sample = u.sample && isNewer(u.sample, shown) ? u.sample : (recent[recent.length - 1] ?? null);
        return { ...u, recent, sample };
      });
      return { ...m, updates };
    }
    case "event":
      return snap.events.some((e) => e.id === m.event.id) ? null : m;
    case "device_registered":
      return snap.devices.some((d) => d.deviceId === m.device.deviceId) ? null : m;
    default:
      return m;
  }
}

/** Newer by device time, ties broken by sequence number. */
function isNewer(a: Pick<StoredSample, "t" | "seq">, b: Pick<StoredSample, "t" | "seq">): boolean {
  const ta = Date.parse(a.t), tb = Date.parse(b.t);
  return ta > tb || (ta === tb && a.seq > b.seq);
}
