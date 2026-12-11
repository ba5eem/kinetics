import { describe, expect, it } from "vitest";
import type { LiveMessage, StoredSample } from "@kinetics/telemetry";
import { LiveHub } from "../src/live-hub";

const sample = (seq: number, tMs: number): StoredSample => ({
  seq, t: new Date(tMs).toISOString(), receivedAt: new Date(tMs).toISOString(),
  lat: null, lon: null, x: seq, y: 0, hAcc: null, speed: null, heading: null, hr: null, battery: null, synthetic: true,
});

function setup() {
  let clock = 1_000_000;
  const hub = new LiveHub({ now: () => clock });
  const got: LiveMessage[] = [];
  hub.subscribe("s", { send: (d) => got.push(JSON.parse(d)) }, { type: "snapshot", sessionId: "s", endedAt: null, devices: [] });
  got.length = 0;
  return { hub, got, advance: (ms: number) => { clock += ms; } };
}

describe("LiveHub", () => {
  it("sends the snapshot first on subscribe", () => {
    const hub = new LiveHub();
    const got: string[] = [];
    hub.subscribe("s", { send: (d) => got.push(d) }, { type: "snapshot", sessionId: "s", endedAt: null, devices: [] });
    expect(JSON.parse(got[0]!).type).toBe("snapshot");
  });

  it("broadcasts only the newest sample of a batch", () => {
    const { hub, got } = setup();
    hub.publish("s", "d", 1, [sample(3, 3000), sample(5, 5000), sample(4, 4000)]);
    const samples = got.filter((m) => m.type === "sample");
    expect(samples).toHaveLength(1);
    expect(samples[0]!.type === "sample" && samples[0]!.sample.seq).toBe(5);
  });

  it("does not show late (out-of-order) samples as current", () => {
    const { hub, got } = setup();
    hub.publish("s", "d", 1, [sample(10, 10_000)]);
    hub.publish("s", "d", 1, [sample(7, 7000)]);
    expect(got.filter((m) => m.type === "sample")).toHaveLength(1);
  });

  it("marks a device stale after 3 intervals and offline after 10, then live again on data", () => {
    const { hub, got, advance } = setup();
    hub.publish("s", "d", 1, [sample(1, 1000)]);
    expect(got.find((m) => m.type === "connection")).toMatchObject({ state: "live" });
    advance(2500); hub.tick();
    expect(hub.deviceState("s", "d")).toBe("live");
    advance(1000); hub.tick();
    expect(hub.deviceState("s", "d")).toBe("stale");
    advance(7000); hub.tick();
    expect(hub.deviceState("s", "d")).toBe("offline");
    hub.publish("s", "d", 1, [sample(2, 2000)]);
    expect(hub.deviceState("s", "d")).toBe("live");
    const states = got.filter((m) => m.type === "connection").map((m) => m.type === "connection" && m.state);
    expect(states).toEqual(["live", "stale", "offline", "live"]);
  });

  it("stops delivering to unsubscribed and failing subscribers", () => {
    const hub = new LiveHub();
    const a: string[] = [];
    const unsub = hub.subscribe("s", { send: (d) => a.push(d) }, { type: "snapshot", sessionId: "s", endedAt: null, devices: [] });
    let calls = 0;
    hub.subscribe("s", { send: () => { if (++calls > 1) throw new Error("closed"); } }, { type: "snapshot", sessionId: "s", endedAt: null, devices: [] });
    expect(hub.subscriberCount("s")).toBe(2);
    unsub();
    hub.publish("s", "d", 1, [sample(1, 1000)]);
    expect(a).toHaveLength(1);
    expect(hub.subscriberCount("s")).toBe(0);
  });

  it("announces session end", () => {
    const { hub, got } = setup();
    hub.endSession("s", "2026-12-11T00:00:00.000Z");
    expect(got.at(-1)).toEqual({ type: "session_ended", sessionId: "s", endedAt: "2026-12-11T00:00:00.000Z" });
  });
});
