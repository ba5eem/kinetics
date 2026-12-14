import { describe, expect, it } from "vitest";
import type { DeviceCounters, LiveDeviceUpdate, LiveMessage, StoredSample } from "@kinetics/telemetry";
import { LiveHub } from "../src/live-hub";

const sample = (seq: number, tMs: number): StoredSample => ({
  seq, t: new Date(tMs).toISOString(), receivedAt: new Date(tMs).toISOString(),
  lat: null, lon: null, positionInput: "field", x: seq, y: 0,
  hAcc: null, speed: null, heading: null, hr: null, hrSource: null, battery: null, synthetic: true,
});
const counters = (accepted = 1, duplicates = 0, late = 0): DeviceCounters => ({ accepted, duplicates, late });
const snapshot: LiveMessage = { type: "snapshot", sessionId: "s", endedAt: null, devices: [], events: [] };

function setup(flushMs = 0) {
  let clock = 1_000_000;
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
    hub.publish("s", "d", 1, [sample(2, 2000)], counters(2));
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
