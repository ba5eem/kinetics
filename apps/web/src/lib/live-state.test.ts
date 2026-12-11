import { describe, expect, it } from "vitest";
import type { LiveDeviceState, StoredSample } from "@kinetics/telemetry";
import { HISTORY_LIMIT, attentionOf, initialLiveState, liveReducer, type LiveState } from "./live-state";

const sample = (seq: number, sec: number, over: Partial<StoredSample> = {}): StoredSample => ({
  seq,
  t: new Date(Date.UTC(2026, 11, 11, 10, 0, sec)).toISOString(),
  receivedAt: new Date(Date.UTC(2026, 11, 11, 10, 0, sec)).toISOString(),
  lat: null,
  lon: null,
  positionInput: "field",
  x: 10 + sec,
  y: 20,
  hAcc: 3,
  speed: 2,
  heading: null,
  hr: null,
  hrSource: null,
  battery: null,
  synthetic: true,
  ...over,
});

const device = (id: string, latest: StoredSample | null, state: LiveDeviceState["state"] = "live"): LiveDeviceState => ({
  deviceId: id,
  athleteId: `a-${id}`,
  athleteLabel: `Synthetic athlete ${id}`,
  marker: id,
  capabilities: { position: true, speed: true, heading: true, hr: false, battery: false },
  expectedIntervalS: 1,
  synthetic: true,
  counters: { accepted: 0, duplicates: 0, late: 0 },
  state,
  lastReceivedAt: latest?.receivedAt ?? null,
  latest,
});

const snap = (devices: LiveDeviceState[]): LiveState =>
  liveReducer(initialLiveState, { type: "snapshot", sessionId: "s", endedAt: null, devices });

const update = (st: LiveState, id: string, s: StoredSample) =>
  liveReducer(st, { type: "updates", sessionId: "s", updates: [{ deviceId: id, sample: s, counters: { accepted: s.seq + 1, duplicates: 0, late: 0 }, lastReceivedAt: s.receivedAt }] });

describe("liveReducer", () => {
  it("builds per-device history from newer samples only", () => {
    let st = snap([device("1", sample(0, 0))]);
    st = update(st, "1", sample(1, 1));
    st = update(st, "1", sample(2, 2));
    st = update(st, "1", sample(1, 1)); // late or duplicate: not drawn into the live history
    expect(st.history["1"]!.map((h) => h.t - Date.UTC(2026, 11, 11, 10, 0, 0))).toEqual([0, 1000, 2000]);
    expect(st.devices["1"]!.latest!.seq).toBe(2);
    expect(st.updates).toBe(3);
  });

  it("keeps unknown values null in history and keeps the last position fix", () => {
    let st = snap([device("1", sample(0, 0))]);
    st = update(st, "1", sample(1, 1, { x: null, y: null, speed: null }));
    const h = st.history["1"]!;
    expect(h[1]).toMatchObject({ speed: null, x: null, y: null });
    expect(st.devices["1"]!.lastFix).toMatchObject({ x: 10, y: 20 });
    expect(attentionOf(st.devices["1"]!)).toBe("no-fix");
  });

  it("caps history at the limit, keeping the newest samples", () => {
    let st = snap([device("1", null)]);
    for (let i = 0; i < HISTORY_LIMIT + 20; i++) st = update(st, "1", sample(i, i));
    expect(st.history["1"]).toHaveLength(HISTORY_LIMIT);
    expect(st.history["1"]![0]!.t).toBe(Date.parse(sample(20, 20).t));
  });

  it("does not duplicate history when a reconnect snapshot repeats the latest sample", () => {
    let st = snap([device("1", sample(0, 0))]);
    st = update(st, "1", sample(1, 1));
    st = liveReducer(st, { type: "snapshot", sessionId: "s", endedAt: null, devices: [device("1", sample(1, 1))] });
    expect(st.history["1"]).toHaveLength(2);
  });

  it("marks every device offline when the session ends", () => {
    let st = snap([device("1", sample(0, 0)), device("2", sample(0, 0))]);
    st = liveReducer(st, { type: "session_ended", sessionId: "s", endedAt: "2026-12-11T10:05:00.000Z" });
    expect(Object.values(st.devices).map((d) => d.state)).toEqual(["offline", "offline"]);
    expect(attentionOf(st.devices["1"]!)).toBe("offline");
  });
});

describe("attentionOf", () => {
  it("is null only for a live device with a position", () => {
    expect(attentionOf({ ...device("1", sample(0, 0)), lastFix: null })).toBeNull();
    expect(attentionOf({ ...device("1", sample(0, 0), "stale"), lastFix: null })).toBe("stale");
    expect(attentionOf({ ...device("1", null, "offline"), lastFix: null })).toBe("waiting");
  });
});
