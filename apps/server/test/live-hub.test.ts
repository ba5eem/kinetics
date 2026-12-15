import { describe, expect, it } from "vitest";
import type { DeviceCounters, LiveDeviceUpdate, LiveMessage, StoredSample } from "@kinetics/telemetry";
import { LIVE_CLOCK_TOLERANCE_MS, LiveHub, type LiveGrant } from "../src/live-hub";

const sample = (seq: number, tMs: number): StoredSample => ({
  seq, t: new Date(tMs).toISOString(), receivedAt: new Date(tMs).toISOString(),
  lat: null, lon: null, positionInput: "field", x: seq, y: 0,
  hAcc: null, speed: null, heading: null, hr: null, hrSource: null, battery: null, synthetic: true,
});
const counters = (accepted = 1, duplicates = 0, late = 0): DeviceCounters => ({ accepted, duplicates, late });
const snapshot: Extract<LiveMessage, { type: "snapshot" }> = { type: "snapshot", sessionId: "s", endedAt: null, devices: [], events: [] };

function setup(flushMs = 0) {
  // The server clock starts where the fixtures' device time does (device clocks in step with the server).
  let clock = 1_000;
  const hub = new LiveHub({ now: () => clock, flushMs });
  const got: LiveMessage[] = [];
  hub.subscribe("s", { send: (d) => got.push(JSON.parse(d)) }, snapshot);
  got.length = 0;
  const updates = (): LiveDeviceUpdate[] => got.flatMap((m) => (m.type === "updates" ? m.updates : []));
  return { hub, got, updates, advance: (ms: number) => { clock += ms; } };
}

describe("LiveHub", () => {
  it("sends the snapshot first on subscribe", () => {
    const hub = new LiveHub();
    const got: string[] = [];
    hub.subscribe("s", { send: (d) => got.push(d) }, snapshot);
    expect(JSON.parse(got[0]!).type).toBe("snapshot");
  });

  it("broadcasts the newest sample of a batch as current, every new one in order as recent, with the device counters", () => {
    const { hub, updates } = setup();
    hub.publish("s", "d", 1, [sample(3, 3000), sample(5, 5000), sample(4, 4000)], counters(3, 1, 0));
    expect(updates()).toHaveLength(1);
    expect(updates()[0]!.sample!.seq).toBe(5);
    expect(updates()[0]!.recent.map((x) => x.seq)).toEqual([3, 4, 5]);
    expect(updates()[0]!.counters).toEqual(counters(3, 1, 0));
  });

  it("ignores a publication that arrives after the session was ended (audit #227)", () => {
    const { hub, got } = setup();
    hub.publish("s", "d", 1, [sample(1, 1000)], counters(1));
    hub.endSession("s", new Date(2000).toISOString());
    got.length = 0;
    hub.publish("s", "d", 1, [sample(2, 1500)], counters(2));
    expect(got).toEqual([]);
    expect(hub.deviceState("s", "d")).toBeNull();
  });

  it("does not show late (out-of-order) samples as current, but still reports counters", () => {
    const { hub, updates } = setup();
    hub.publish("s", "d", 1, [sample(10, 10_000)], counters(1));
    hub.publish("s", "d", 1, [sample(7, 7000)], counters(2, 0, 1));
    const u = updates();
    expect(u).toHaveLength(2);
    expect(u[1]!.sample).toBeNull();
    expect(u[1]!.recent).toEqual([]);
    expect(u[1]!.counters.late).toBe(1);
  });

  it("coalesces updates per device until flushed (one message for many devices)", () => {
    const { hub, got } = setup(100);
    for (let i = 0; i < 22; i++) hub.publish("s", `d${i}`, 1, [sample(1, 1000)], counters());
    hub.publish("s", "d0", 1, [sample(2, 2000)], counters(2));
    hub.publish("s", "d0", 1, [sample(1, 1500)], counters(3, 0, 1)); // late: must not replace seq 2
    expect(got.filter((m) => m.type === "updates")).toHaveLength(0);
    hub.flush();
    const msgs = got.filter((m) => m.type === "updates");
    expect(msgs).toHaveLength(1);
    const u = msgs[0]!.type === "updates" ? msgs[0]!.updates : [];
    expect(u).toHaveLength(22);
    const d0 = u.find((x) => x.deviceId === "d0")!;
    expect(d0.sample!.seq).toBe(2);
    expect(d0.recent.map((x) => x.seq)).toEqual([1, 2]); // the late seq 1 (1.5 s) is not in it
    expect(d0.counters).toEqual(counters(3, 0, 1));
  });

  it("caps recent samples per update", () => {
    const { hub, got } = setup(100);
    for (let i = 0; i < 80; i++) hub.publish("s", "d", 1, [sample(i, 1000 + i * 100)], counters(i + 1));
    hub.flush();
    const u = got.flatMap((m) => (m.type === "updates" ? m.updates : []))[0]!;
    expect(u.recent).toHaveLength(50);
    expect(u.recent[0]!.seq).toBe(30);
    expect(u.sample!.seq).toBe(79);
  });

  it("marks a device stale after 3 intervals and offline after 10, then live again on data", () => {
    const { hub, got, advance } = setup();
    hub.publish("s", "d", 1, [sample(1, 1000)], counters());
    expect(got.find((m) => m.type === "connection")).toMatchObject({ state: "live" });
    advance(2500); hub.tick();
    expect(hub.deviceState("s", "d")).toBe("live");
    advance(1000); hub.tick();
    expect(hub.deviceState("s", "d")).toBe("stale");
    advance(7000); hub.tick();
    expect(hub.deviceState("s", "d")).toBe("offline");
    // A new measurement taken now (the device's clock reads 11.5 s, like the server's).
    hub.publish("s", "d", 1, [sample(2, 11_500)], counters(2));
    expect(hub.deviceState("s", "d")).toBe("live");
    const states = got.filter((m) => m.type === "connection").map((m) => m.type === "connection" && m.state);
    expect(states).toEqual(["live", "stale", "offline", "live"]);
  });

  it("stops delivering to unsubscribed and failing subscribers", () => {
    const hub = new LiveHub({ flushMs: 0 });
    const a: string[] = [];
    const unsub = hub.subscribe("s", { send: (d) => a.push(d) }, snapshot);
    let calls = 0;
    hub.subscribe("s", { send: () => { if (++calls > 1) throw new Error("closed"); } }, snapshot);
    expect(hub.subscriberCount("s")).toBe(2);
    unsub();
    hub.publish("s", "d", 1, [sample(1, 1000)], counters());
    expect(a).toHaveLength(1);
    expect(hub.subscriberCount("s")).toBe(0);
  });

  it("flushes pending updates before announcing session end", () => {
    const { hub, got } = setup(100);
    hub.publish("s", "d", 1, [sample(1, 1000)], counters());
    hub.endSession("s", "2026-12-11T00:00:00.000Z");
    expect(got.map((m) => m.type)).toEqual(["connection", "updates", "session_ended"]);
    expect(got.at(-1)).toEqual({ type: "session_ended", sessionId: "s", endedAt: "2026-12-11T00:00:00.000Z" });
  });
});

/** A sample measured at device time `tMs` (ms), with real-clock receipt metadata left to the hub. */
const at = (seq: number, tMs: number, synthetic = false): StoredSample => ({ ...sample(seq, tMs), synthetic });
const connections = (got: LiveMessage[]) => got.flatMap((m) => (m.type === "connection" ? [m.state] : []));

describe("LiveHub: receipt versus measurement freshness (audit #274)", () => {
  function fake(start = 1_000_000, opts: ConstructorParameters<typeof LiveHub>[0] = {}) {
    let clock = start;
    const hub = new LiveHub({ now: () => clock, flushMs: 0, ...opts });
    const got: LiveMessage[] = [];
    hub.subscribe("s", { send: (d) => got.push(JSON.parse(d)) }, snapshot);
    got.length = 0;
    return { hub, got, advance: (ms: number) => { clock += ms; }, now: () => clock };
  }

  it("a queued fix 120 s old, the first the hub sees, is not shown as live", () => {
    const { hub, got, now } = fake();
    hub.publish("s", "d", 1, [at(1, now() - 120_000)], counters());
    expect(hub.deviceState("s", "d")).toBe("offline");
    expect(connections(got)).toEqual([]);
    const u = got.find((m) => m.type === "updates");
    expect(u?.type === "updates" && u.updates[0]!.measuredAt).toBe(new Date(now() - 120_000 + LIVE_CLOCK_TOLERANCE_MS).toISOString());
  });

  it("after a silence, a receipt that stored nothing (duplicates only) does not restore live; a fresh fix does", () => {
    const { hub, got, advance, now } = fake();
    hub.publish("s", "d", 1, [at(1, now())], counters());
    expect(hub.deviceState("s", "d")).toBe("live");
    advance(12_000); hub.tick();
    expect(hub.deviceState("s", "d")).toBe("offline");
    const measured = hub.measuredAt("s", "d");
    hub.publish("s", "d", 1, [], counters(1, 1));
    expect(hub.deviceState("s", "d")).toBe("offline");
    expect(hub.measuredAt("s", "d")).toBe(measured);
    // An older (out-of-order) batch does not refresh it either.
    hub.publish("s", "d", 1, [at(0, now() - 13_000)], counters(2, 1, 1));
    expect(hub.deviceState("s", "d")).toBe("offline");
    expect(hub.measuredAt("s", "d")).toBe(measured);
    hub.publish("s", "d", 1, [at(2, now())], counters(3, 1, 1));
    expect(hub.deviceState("s", "d")).toBe("live");
    expect(connections(got)).toEqual(["live", "offline", "live"]);
  });

  it("an offline queue drained while the coach stays connected stays historical until its newest fix is recent", () => {
    const { hub, advance, now } = fake();
    hub.publish("s", "d", 1, [at(1, now())], counters());
    advance(130_000); hub.tick();
    const t0 = now() - 130_000;
    // The phone comes back and sends what it measured meanwhile, oldest first, in batches.
    hub.publish("s", "d", 1, [2, 3, 4].map((i) => at(i, t0 + i * 1000)), counters(4));
    expect(hub.deviceState("s", "d")).toBe("offline");
    hub.publish("s", "d", 1, [at(118, t0 + 118_000)], counters(5));
    expect(hub.deviceState("s", "d")).toBe("offline"); // 12 s old: still offline at 1 Hz
    hub.publish("s", "d", 1, [at(126, t0 + 126_000)], counters(6));
    expect(hub.deviceState("s", "d")).toBe("stale"); // 4 s old
    hub.publish("s", "d", 1, [at(130, now())], counters(7));
    expect(hub.deviceState("s", "d")).toBe("live");
  });

  it("tolerates a device clock a few seconds behind, and learns a clock that runs ahead", () => {
    const behind = fake();
    behind.hub.publish("s", "d", 1, [at(1, behind.now() - 4_000)], counters());
    expect(behind.hub.deviceState("s", "d")).toBe("live");
    const ahead = fake();
    ahead.hub.publish("s", "d", 1, [at(1, ahead.now() + 60_000)], counters());
    expect(ahead.hub.deviceState("s", "d")).toBe("live");
    ahead.advance(15_000); ahead.hub.tick();
    expect(ahead.hub.deviceState("s", "d")).toBe("offline");
    // A queued fix from 14 s ago (on the device's own clock, 60 s ahead): still not current.
    ahead.hub.publish("s", "d", 1, [at(2, ahead.now() + 60_000 - 14_000)], counters(2));
    expect(ahead.hub.deviceState("s", "d")).toBe("offline");
    ahead.hub.publish("s", "d", 1, [at(3, ahead.now() + 60_000)], counters(3));
    expect(ahead.hub.deviceState("s", "d")).toBe("live");
  });

  it("synthetic data may be backdated on purpose: its first receipt sets the clock offset, later backlogs still age", () => {
    const { hub, advance, now } = fake();
    const back = 30 * 86_400_000; // a phantom replaying a month-old timeline
    hub.publish("s", "d", 1, [at(1, now() - back, true)], counters());
    expect(hub.deviceState("s", "d")).toBe("live");
    advance(20_000); hub.tick();
    expect(hub.deviceState("s", "d")).toBe("offline");
    hub.publish("s", "d", 1, [at(2, now() - back - 15_000, true)], counters(2));
    expect(hub.deviceState("s", "d")).toBe("offline");
    hub.publish("s", "d", 1, [at(3, now() - back, true)], counters(3));
    expect(hub.deviceState("s", "d")).toBe("live");
  });

  it("judges a Simulation Lab session by its simulated clock (backdated, at the run's speed)", () => {
    let sim = { nowMs: 5_000, rate: 4 };
    const lab = fake(1_000_000, { simClock: (id) => (id === "s" ? sim : null) });
    // Device time is the simulated time, far behind the wall clock by design.
    lab.hub.publish("s", "d", 1, [at(1, 5_000, true)], counters());
    expect(lab.hub.deviceState("s", "d")).toBe("live");
    // 42 simulated seconds pass (10.5 wall seconds at 4x) and the device sends a fix from 41 simulated s ago.
    lab.advance(10_500);
    sim = { nowMs: 47_000, rate: 4 };
    lab.hub.publish("s", "d", 1, [at(2, 6_000, true)], counters(2));
    expect(lab.hub.deviceState("s", "d")).toBe("offline"); // 41 sim s at 4x = 10.25 wall s old
    lab.hub.publish("s", "d", 1, [at(3, 46_500, true)], counters(3));
    expect(lab.hub.deviceState("s", "d")).toBe("live");
  });

  it("seeds measurement freshness from the stored newest sample when a viewer connects after a restart", () => {
    const clock = 1_000_000;
    const hub = new LiveHub({ now: () => clock, flushMs: 0 });
    const old = { ...at(5, clock - 120_000), receivedAt: new Date(clock - 1_000).toISOString() };
    hub.ensureDevice("s", "d", 1, { latest: old, lastReceivedAt: clock - 1_000 });
    expect(hub.deviceState("s", "d")).toBe("offline");
  });
});

describe("LiveHub: subscription set-up without a gap (audit #3)", () => {
  const snap = (latest: StoredSample | null, events: { id: string }[] = []): Extract<LiveMessage, { type: "snapshot" }> => ({
    type: "snapshot", sessionId: "s", endedAt: null, events: events as never,
    devices: [{ deviceId: "d", state: "live", lastReceivedAt: null, latest } as never],
  });

  it("holds what is published while the snapshot is read and sends it after, without what the snapshot holds", () => {
    const hub = new LiveHub({ now: () => 1_000, flushMs: 0 });
    const got: LiveMessage[] = [];
    const p = hub.open("s", { send: (d) => got.push(JSON.parse(d)) });
    // Published (and therefore persisted) while the snapshot reads run: 1 before the read of the latest, 2 after.
    hub.publish("s", "d", 1, [at(1, 1_000)], counters(1));
    hub.publish("s", "d", 1, [at(2, 1_500)], counters(2));
    hub.announce({ type: "event", sessionId: "s", event: { id: "7" } as never });
    hub.endSession("s", new Date(2_000).toISOString());
    expect(got).toEqual([]);
    p.ready(snap(at(1, 1_000), [{ id: "7" }]));
    expect(got[0]!.type).toBe("snapshot");
    const samples = got.flatMap((m) => (m.type === "updates" ? m.updates.flatMap((u) => u.recent.map((x) => x.seq)) : []));
    expect(samples).toEqual([2]); // seq 1 is in the snapshot: sent exactly once
    expect(got.filter((m) => m.type === "event")).toEqual([]);
    expect(got.at(-1)).toEqual({ type: "session_ended", sessionId: "s", endedAt: new Date(2_000).toISOString() });
  });

  it("a viewer who disconnects during set-up leaves no subscription", () => {
    const hub = new LiveHub({ flushMs: 0 });
    const got: string[] = [];
    const p = hub.open("s", { send: (d) => got.push(d) });
    expect(hub.subscriberCount("s")).toBe(1);
    p.cancel();
    expect(hub.subscriberCount("s")).toBe(0);
    p.ready(snap(null));
    expect(got).toEqual([]);
    expect(hub.subscriberCount("s")).toBe(0);
  });
});

describe("LiveHub: subscriptions end with their access (audit #269)", () => {
  function two(flushMs = 100) {
    let clock = 1_000;
    const hub = new LiveHub({ now: () => clock, flushMs });
    const mk = (keys: string[], expiresAt: number | null) => {
      const got: LiveMessage[] = [];
      const closed: number[] = [];
      let valid: { expiresAt: number | null } | null = { expiresAt };
      const grant: LiveGrant = { keys, expiresAt, check: async () => valid };
      hub.subscribe("s", { send: (d) => got.push(JSON.parse(d)), close: (code) => closed.push(code) }, snapshot, grant);
      got.length = 0;
      return { got, closed, grant, revoke: () => { valid = null; } };
    };
    return { hub, mk, advance: (ms: number) => { clock += ms; }, now: () => clock };
  }

  it("delivers nothing after the access expires, not even updates already queued", () => {
    const { hub, mk, advance, now } = two();
    const a = mk(["account:a"], now() + 5_000);
    const b = mk(["account:b"], null);
    hub.publish("s", "d", 1, [at(1, now())], counters());
    advance(5_000);
    hub.flush();
    expect(a.got.filter((m) => m.type === "updates")).toEqual([]);
    expect(a.closed).toEqual([4401]);
    expect(b.got.filter((m) => m.type === "updates")).toHaveLength(1);
    expect(hub.subscriberCount("s")).toBe(1);
  });

  it("an idle expired subscription is closed at the next tick", () => {
    const { hub, mk, advance, now } = two();
    const a = mk(["account:a"], now() + 5_000);
    advance(5_001); hub.tick();
    expect(a.closed).toEqual([4401]);
    expect(hub.subscriberCount("s")).toBe(0);
  });

  it("a revoked access ends its subscriptions, discarding what was held; others keep receiving", async () => {
    const { hub, mk, now } = two(0);
    const a = mk(["account:a", "token:t1"], null);
    const b = mk(["account:b", "token:t2"], null);
    await hub.revalidate("token:t1", async () => {
      a.revoke(); // the change commits
      hub.publish("s", "d", 1, [at(1, now())], counters()); // published while it commits
    });
    expect(a.got.filter((m) => m.type === "updates")).toEqual([]);
    expect(a.closed).toEqual([4401]);
    expect(b.got.filter((m) => m.type === "updates")).toHaveLength(1);
    hub.publish("s", "d", 1, [at(2, now())], counters(2));
    expect(a.got.filter((m) => m.type === "updates")).toEqual([]);
    expect(b.got.filter((m) => m.type === "updates")).toHaveLength(2);
  });

  it("a change that leaves the access valid delivers what was held, in order, with the new deadline", async () => {
    const { hub, mk, now } = two(0);
    const a = mk(["account:a"], now() + 1_000);
    a.grant.check = async () => ({ expiresAt: now() + 60_000 });
    await hub.revalidate("account:a", async () => {
      hub.publish("s", "d", 1, [at(1, now())], counters());
      expect(a.got).toEqual([]);
    });
    expect(a.got.filter((m) => m.type === "updates")).toHaveLength(1);
    expect(a.grant.expiresAt).toBe(now() + 60_000);
    expect(a.closed).toEqual([]);
  });

  it("a failed change still re-checks (and here keeps) the subscriptions it held", async () => {
    const { hub, mk, now } = two(0);
    const a = mk(["account:a"], null);
    await expect(hub.revalidate("account:a", async () => {
      hub.publish("s", "d", 1, [at(1, now())], counters());
      throw new Error("rolled back");
    })).rejects.toThrow("rolled back");
    expect(a.got.filter((m) => m.type === "updates")).toHaveLength(1);
  });

  it("never seeds or emits heartbeat transitions for an already-ended session (audit #276)", () => {
    let clock = Date.UTC(2026, 0, 1, 10, 0, 10);
    const hub = new LiveHub({ now: () => clock, flushMs: 0 });
    const received: LiveMessage[] = [];
    const sub = { send: (d: string) => received.push(JSON.parse(d)) };

    // Viewer reopens a session that ended 1 s ago, with a very recent receipt (e.g. just ended or late upload).
    hub.markEnded("s-ended");
    const seeded = hub.ensureDevice("s-ended", "d1", 1, {
      latest: {
        seq: 5,
        t: new Date(clock - 1000).toISOString(),
        receivedAt: new Date(clock - 500).toISOString(),
        x: 10,
        y: 10,
        lat: null,
        lon: null,
        positionInput: "field",
        hAcc: 2,
        speed: 3,
        heading: 90,
        hr: null,
        battery: 0.9,
        hrSource: null,
        synthetic: true,
      },
      lastReceivedAt: clock - 500,
    });
    expect(seeded.state).toBe("offline");
    hub.subscribe("s-ended", sub, {
      type: "snapshot",
      sessionId: "s-ended",
      endedAt: new Date(clock - 1000).toISOString(),
      devices: [],
      events: [],
    });

    // Advance past stale (4 s) and offline (15 s) thresholds: no connection transitions should ever fire.
    clock += 4_000;
    hub.tick();
    clock += 15_000;
    hub.tick();
    expect(received.filter((m) => m.type === "connection")).toEqual([]);
  });
});


