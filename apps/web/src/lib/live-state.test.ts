import { describe, expect, it } from "vitest";
import type { LiveDeviceState, StoredSample } from "@kinetics/telemetry";
import { coverageOf, trailRuns } from "./field-modes";
import { HISTORY_LIMIT, HISTORY_WINDOW_MS, ageOf, attentionOf, countStates, initialLiveState, insertEvent, liveReducer, mergeBackfill, streamNote, type LiveState } from "./live-state";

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

  // #9: three minutes of history at 1, 10 and 20 Hz, with a thinned backfill (2 Hz, as on page load), live
  // batches of 20 samples and a 10 s recording gap.
  describe.each([1, 10, 20])("three-minute history at %i Hz (#9)", (hz) => {
    const T = Date.UTC(2026, 11, 11, 10, 0, 0);
    const at = (ms: number, seq: number) => {
      const iso = new Date(T + ms).toISOString();
      // Moves 0.3 m/s along the field, so positions encode time.
      return sample(seq, 0, { t: iso, receivedAt: iso, x: 10 + (ms / 1000) * 0.3, y: 20 });
    };
    const build = () => {
      let st = snap([device("1", at(60_000, 600))]);
      // Backfill: 0–60 s at 2 Hz.
      const back = Array.from({ length: 121 }, (_, i) => at(i * 500, i));
      st = liveReducer(st, { type: "backfill", devices: [{ deviceId: "1", samples: back }] });
      // Live: 60–180 s at `hz`, nothing from 100 s to 110 s, in batches of 20.
      const step = 1000 / hz;
      const live: StoredSample[] = [];
      for (let ms = 60_000 + step, k = 1000; ms <= 180_000 + 1e-6; ms += step, k++) if (ms <= 100_000 || ms >= 110_000) live.push(at(Math.round(ms), k));
      for (let i = 0; i < live.length; i += 20) {
        const batch = live.slice(i, i + 20);
        st = liveReducer(st, { type: "updates", sessionId: "s", updates: [{ deviceId: "1", sample: batch[batch.length - 1]!, recent: batch, counters: { accepted: 0, duplicates: 0, late: 0 }, lastReceivedAt: batch[batch.length - 1]!.receivedAt }] });
      }
      return st;
    };

    it("keeps every position of the window until it really expires, within the storage bound", () => {
      const st = build();
      const h = st.history["1"]!;
      expect(h[0]!.t).toBe(T); // the earliest backfilled point is still exactly inside the 3-minute window
      expect(h[h.length - 1]!.t).toBe(T + 180_000);
      expect(h.length).toBeLessThanOrEqual(HISTORY_LIMIT);
      // Coverage over 3 minutes counts the whole span except the gap: 60 + 40 + 70 s.
      const c = coverageOf([h], T + 180_000, HISTORY_WINDOW_MS);
      expect(c.totalS).toBeCloseTo(170, 0);
      // One more second of data: the first second expires, and only it.
      const next = [at(180_500, 5000), at(181_000, 5001)];
      const st2 = liveReducer(st, { type: "updates", sessionId: "s", updates: [{ deviceId: "1", sample: next[1]!, recent: next, counters: { accepted: 0, duplicates: 0, late: 0 }, lastReceivedAt: next[1]!.receivedAt }] });
      expect(st2.history["1"]![0]!.t).toBe(T + 1000);
    });

    it("never draws a trail across the gap", () => {
      const h = build().history["1"]!;
      const runs = trailRuns(h, T + 180_000, HISTORY_WINDOW_MS, null, null);
      expect(runs.length).toBeGreaterThan(1);
      // Consecutive drawn points are never more than the 3 s gap limit apart (0.9 m at 0.3 m/s); the gap is 3 m.
      for (const r of runs) for (let i = 2; i < r.pts.length; i += 2) expect(r.pts[i]! - r.pts[i - 2]!).toBeLessThanOrEqual(0.9 + 1e-9);
      const xs = runs.flatMap((r) => r.pts.filter((_, i) => i % 2 === 0));
      expect(Math.min(...xs)).toBeCloseTo(10, 5); // early positions still drawn
    });
  });

  it("bounds the storage of a device faster than the supported rate", () => {
    let st = snap([device("1", null)]);
    const T = Date.UTC(2026, 11, 11, 10, 0, 0);
    for (let b = 0; b < 100; b++) {
      const batch = Array.from({ length: 100 }, (_, i) => sample(b * 100 + i, 0, { t: new Date(T + (b * 100 + i) * 10).toISOString() })); // 100 Hz
      st = liveReducer(st, { type: "updates", sessionId: "s", updates: [{ deviceId: "1", sample: batch[99]!, recent: batch, counters: { accepted: 0, duplicates: 0, late: 0 }, lastReceivedAt: batch[99]!.receivedAt }] });
    }
    expect(st.history["1"]).toHaveLength(HISTORY_LIMIT);
    expect(st.history["1"]![HISTORY_LIMIT - 1]!.t).toBe(T + 9999 * 10);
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

describe("receipt versus measurement freshness (audit #274)", () => {
  // A one-second device: the coach's socket stays connected throughout.
  const T = (sec: number) => new Date(Date.UTC(2026, 11, 11, 10, 0, sec)).toISOString();
  it("keeps a drained backlog and duplicate-only receipts historical; a fresh in-order fix restores live", () => {
    let st = snap([{ ...device("1", sample(0, 0)), measuredAt: T(0) }]);
    // 12 s of silence: the server says offline.
    st = liveReducer(st, { type: "connection", sessionId: "s", deviceId: "1", state: "offline", lastReceivedAt: T(0), measuredAt: T(0) });
    // At 132 s the phone's queue drains: received now, measured at 10 s. The server keeps it offline (no connection
    // message) and sends the measurement time with the update.
    const old = sample(10, 10, { receivedAt: T(132) });
    st = liveReducer(st, { type: "updates", sessionId: "s", updates: [{ deviceId: "1", sample: old, recent: [old], counters: { accepted: 2, duplicates: 0, late: 0 }, lastReceivedAt: T(132), measuredAt: T(10) }] });
    const now = Date.parse(T(132));
    let d = st.devices["1"]!;
    expect(d.state).toBe("offline");
    expect(attentionOf(d)).toBe("offline");
    expect(d.lastFix).toMatchObject({ t: T(10) }); // drawn where it was last known, as last known
    expect(ageOf(d, now)).toBe(122);
    expect(countStates([d])).toMatchObject({ live: 0, offline: 1 });
    // A retry carrying only duplicates: nothing new, nothing refreshed.
    st = liveReducer(st, { type: "updates", sessionId: "s", updates: [{ deviceId: "1", sample: null, recent: [], counters: { accepted: 2, duplicates: 1, late: 0 }, lastReceivedAt: T(133), measuredAt: T(10) }] });
    d = st.devices["1"]!;
    expect([d.state, d.measuredAt, ageOf(d, Date.parse(T(133)))]).toEqual(["offline", T(10), 123]);
    // A fresh fix: the server sends live first, then the update.
    const fresh = sample(133, 133);
    st = liveReducer(st, { type: "connection", sessionId: "s", deviceId: "1", state: "live", lastReceivedAt: T(133), measuredAt: T(133) });
    st = liveReducer(st, { type: "updates", sessionId: "s", updates: [{ deviceId: "1", sample: fresh, recent: [fresh], counters: { accepted: 3, duplicates: 1, late: 0 }, lastReceivedAt: T(133), measuredAt: T(133) }] });
    d = st.devices["1"]!;
    expect([d.state, attentionOf(d), ageOf(d, Date.parse(T(133)))]).toEqual(["live", null, 0]);
  });

  it("falls back to the receipt time from a server that does not send the measurement time", () => {
    expect(ageOf({ lastReceivedAt: T(5), measuredAt: undefined }, Date.parse(T(8)))).toBe(3);
    expect(ageOf({ lastReceivedAt: null, measuredAt: null }, Date.parse(T(8)))).toBeNull();
  });
});

describe("ended sessions stay terminal (audit #276)", () => {
  it("forces devices offline on an ended snapshot and ignores subsequent connection messages", () => {
    const endedAt = "2026-12-11T10:05:00.000Z";
    let st = liveReducer(initialLiveState, {
      type: "snapshot",
      sessionId: "s",
      endedAt,
      devices: [device("1", sample(0, 0), "live")],
      events: [],
    });
    expect(st.devices["1"]!.state).toBe("offline");
    expect(countStates(Object.values(st.devices))).toMatchObject({ live: 0, stale: 0, offline: 1 });
    st = liveReducer(st, {
      type: "connection",
      sessionId: "s",
      deviceId: "1",
      state: "stale",
      lastReceivedAt: endedAt,
      measuredAt: endedAt,
    });
    expect(st.devices["1"]!.state).toBe("offline");
    expect(countStates(Object.values(st.devices))).toMatchObject({ live: 0, stale: 0, offline: 1 });
  });
});

describe("reconnect gap history backfill (audit #275)", () => {
  it("restores mid-window samples between 0 s and 15 s without duplicating or overwriting live points", () => {
    let st = snap([device("1", sample(0, 0))]);
    // Simulate a reconnect snapshot at 15 s (leaving a 1..14 s gap in local history).
    st = liveReducer(st, {
      type: "snapshot",
      sessionId: "s",
      endedAt: null,
      devices: [device("1", sample(15, 15, { speed: 7.5 }))],
      events: [],
    });
    expect(st.history["1"]!.length).toBe(2);
    // Backfill arrives with all 16 one-second samples (including an older speed value at 15 s).
    const full = Array.from({ length: 16 }, (_, i) => sample(i, i, { speed: i === 15 ? 4.0 : 2.0 }));
    st = liveReducer(st, { type: "backfill", devices: [{ deviceId: "1", samples: full }] });
    const base = Date.parse(sample(0, 0).t);
    expect(st.history["1"]!.map((p) => (p.t - base) / 1000)).toEqual(Array.from({ length: 16 }, (_, i) => i));
    // Live point at 15 s (speed 7.5) is preserved on timestamp collision.
    expect(st.history["1"]!.at(-1)!.speed).toBe(7.5);
  });
});



