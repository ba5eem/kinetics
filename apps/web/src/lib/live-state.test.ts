import { describe, expect, it } from "vitest";
import type { LiveDeviceState, StoredSample } from "@kinetics/telemetry";
import { HISTORY_LIMIT, HISTORY_WINDOW_MS, attentionOf, initialLiveState, insertEvent, liveReducer, mergeBackfill, streamNote, type LiveState } from "./live-state";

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
  team: null,
  playingPosition: null,
  capabilities: { position: true, speed: true, heading: true, hr: false, battery: false },
  expectedIntervalS: 1,
  synthetic: true,
  counters: { accepted: 0, duplicates: 0, late: 0 },
  state,
  lastReceivedAt: latest?.receivedAt ?? null,
  latest,
});

const snap = (devices: LiveDeviceState[]): LiveState =>
  liveReducer(initialLiveState, { type: "snapshot", sessionId: "s", endedAt: null, devices, events: [] });

const update = (st: LiveState, id: string, s: StoredSample) =>
  liveReducer(st, { type: "updates", sessionId: "s", updates: [{ deviceId: id, sample: s, recent: [s], counters: { accepted: s.seq + 1, duplicates: 0, late: 0 }, lastReceivedAt: s.receivedAt }] });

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

  it("keeps the last 3 minutes of device time, and at most HISTORY_LIMIT samples", () => {
    let st = snap([device("1", null)]);
    for (let i = 0; i < 200; i++) st = update(st, "1", sample(i, i)); // 1 Hz
    expect(st.history["1"]).toHaveLength(181); // t − 180 s … t
    expect(st.history["1"]![0]!.t).toBe(Date.parse(sample(19, 19).t));
    const fast = (k: number) => sample(k, 0, { t: new Date(Date.UTC(2026, 11, 11, 10, 0, 0) + k * 50).toISOString() }); // 20 Hz
    let f = snap([device("2", null)]);
    for (let i = 0; i < HISTORY_LIMIT + 50; i++) f = update(f, "2", fast(i));
    expect(f.history["2"]).toHaveLength(HISTORY_LIMIT);
    expect(f.history["2"]![0]!.t).toBe(Date.parse(fast(50).t));
  });

  it("does not duplicate history when a reconnect snapshot repeats the latest sample", () => {
    let st = snap([device("1", sample(0, 0))]);
    st = update(st, "1", sample(1, 1));
    st = liveReducer(st, { type: "snapshot", sessionId: "s", endedAt: null, devices: [device("1", sample(1, 1))], events: [] });
    expect(st.history["1"]).toHaveLength(2);
  });

  it("marks every device offline when the session ends", () => {
    let st = snap([device("1", sample(0, 0)), device("2", sample(0, 0))]);
    st = liveReducer(st, { type: "session_ended", sessionId: "s", endedAt: "2026-12-11T10:05:00.000Z" });
    expect(Object.values(st.devices).map((d) => d.state)).toEqual(["offline", "offline"]);
    expect(attentionOf(st.devices["1"]!)).toBe("offline");
  });
});

describe("viewer stream freshness (#8)", () => {
  it("marks shown data last known from a lost stream until the next snapshot, not on reconnect alone", () => {
    let st = snap([device("1", sample(0, 0)), device("2", sample(0, 0))]);
    expect(st.stream).toEqual({ status: "current", lostAt: null });
    expect(streamNote(st.stream, true, 0)).toBeNull();
    st = liveReducer(st, { type: "stream_lost", at: 1_000 });
    expect(st.stream).toEqual({ status: "lost", lostAt: 1_000 });
    // Devices keep their own (server) state: the viewer being cut off is not a device going offline.
    expect(Object.values(st.devices).map((d) => d.state)).toEqual(["live", "live"]);
    expect(streamNote(st.stream, false, 13_400)).toBe("⚠ Live connection lost 12 s ago. Positions and values shown are last known, not current.");
    // A second close (failed retry) keeps the first time.
    st = liveReducer(st, { type: "stream_lost", at: 5_000 });
    expect(st.stream.lostAt).toBe(1_000);
    // The socket reopened but no snapshot yet: still last known, and an update alone does not clear it.
    st = update(st, "1", sample(1, 1));
    expect(streamNote(st.stream, true, 20_000)).toMatch(/^⚠ Reconnected, waiting for current data/);
    st = liveReducer(st, { type: "snapshot", sessionId: "s", endedAt: null, devices: [device("1", sample(2, 2)), device("2", sample(2, 2))], events: [] });
    expect(st.stream).toEqual({ status: "current", lostAt: null });
    expect(streamNote(st.stream, true, 20_000)).toBeNull();
  });

  it("treats a close before the first snapshot as lost, and ignores one after the session ended", () => {
    expect(liveReducer(initialLiveState, { type: "stream_lost", at: 1 }).stream.status).toBe("lost");
    let st = snap([device("1", sample(0, 0))]);
    st = liveReducer(st, { type: "session_ended", sessionId: "s", endedAt: "2026-12-11T10:05:00.000Z" });
    st = liveReducer(st, { type: "stream_lost", at: 1 });
    expect(st.stream.status).toBe("current");
  });
});

describe("attentionOf", () => {
  it("is null only for a live device with a position", () => {
    expect(attentionOf({ ...device("1", sample(0, 0)), lastFix: null })).toBeNull();
    expect(attentionOf({ ...device("1", sample(0, 0), "stale"), lastFix: null })).toBe("stale");
    expect(attentionOf({ ...device("1", null, "offline"), lastFix: null })).toBe("waiting");
  });
});

describe("session events (P04-M01)", () => {
  const ev = (id: string, sec: number) => ({
    id, sessionId: "s", kind: "mark" as const, t: new Date(Date.UTC(2026, 0, 11, 15, 0, sec)).toISOString(), label: null, deviceId: null,
    source: "coach" as const, createdAt: "2026-01-11T15:10:00.000Z",
  });
  it("keeps events in timeline order, ignores repeats, and replaces them on a new snapshot", () => {
    let st = liveReducer(initialLiveState, { type: "snapshot", sessionId: "s", endedAt: null, devices: [], events: [ev("1", 10)] });
    st = liveReducer(st, { type: "event", sessionId: "s", event: ev("3", 30) });
    st = liveReducer(st, { type: "event", sessionId: "s", event: ev("2", 5) }); // marked late, earlier on the timeline
    st = liveReducer(st, { type: "event", sessionId: "s", event: ev("3", 30) });
    expect(st.events.map((e) => e.id)).toEqual(["2", "1", "3"]);
    expect(insertEvent([ev("1", 10)], ev("4", 10)).map((e) => e.id)).toEqual(["1", "4"]);
    st = liveReducer(st, { type: "snapshot", sessionId: "s", endedAt: null, devices: [], events: [ev("9", 1)] });
    expect(st.events.map((e) => e.id)).toEqual(["9"]);
  });
});

describe("batched transmissions (P04-M01)", () => {
  it("adds every recent sample to the history in order, skipping ones already shown", () => {
    let st = snap([device("1", sample(0, 0))]);
    const batch = [sample(1, 1), sample(2, 2), sample(3, 3)];
    st = liveReducer(st, { type: "updates", sessionId: "s", updates: [{ deviceId: "1", sample: batch[2]!, recent: [sample(0, 0), ...batch], counters: { accepted: 4, duplicates: 0, late: 0 }, lastReceivedAt: batch[2]!.receivedAt }] });
    expect(st.history["1"]!.map((h) => h.t)).toEqual([0, 1, 2, 3].map((k) => Date.parse(sample(k, k).t)));
    expect(st.devices["1"]!.latest!.seq).toBe(3);
  });
});

describe("history loaded from storage (P04-M02)", () => {
  it("adds stored samples older than the live history, in order and without repeats", () => {
    let st = snap([device("1", sample(10, 10))]);
    st = update(st, "1", sample(11, 11));
    const stored = [sample(5, 5), sample(3, 3), sample(10, 10), sample(11, 11), sample(4, 4), sample(4, 4)];
    st = liveReducer(st, { type: "backfill", devices: [{ deviceId: "1", samples: stored }, { deviceId: "unknown", samples: stored }] });
    expect(st.history["1"]!.map((h) => (h.t - Date.parse(sample(0, 0).t)) / 1000)).toEqual([3, 4, 5, 10, 11]);
    expect(st.history["unknown"]).toBeUndefined();
  });

  it("keeps only the history window", () => {
    const base = Date.parse(sample(0, 0).t);
    const h = mergeBackfill([{ t: base + 200_000, speed: 1, hr: null, x: 1, y: 1 }], [sample(0, 0), sample(1, 100)]);
    expect(HISTORY_WINDOW_MS).toBe(180_000);
    expect(h.map((p) => p.t - base)).toEqual([100_000, 200_000]);
  });
});
