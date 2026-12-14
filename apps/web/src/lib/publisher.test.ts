import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { telemetryBatchSchema } from "@kinetics/telemetry";
import { batch, classifySendFailure, Outbox, positionToSample, randomId, sendResult, type PositionLike } from "./publisher";

const fix = (coords: Partial<PositionLike["coords"]> = {}, timestamp = Date.UTC(2026, 0, 1, 15, 0, 0, 250)): PositionLike => ({
  timestamp,
  coords: { latitude: 21.3, longitude: -157.85, accuracy: 4.8, speed: 3.1, heading: 87, ...coords },
});

describe("positionToSample", () => {
  it("maps a full fix and keeps the device timestamp (UTC)", () => {
    const s = positionToSample(fix(), 7)!;
    expect(s).toMatchObject({ seq: 7, t: "2026-01-01T15:00:00.250Z", lat: 21.3, lon: -157.85, hAcc: 4.8, speed: 3.1, heading: 87, synthetic: false });
    expect(telemetryBatchSchema.safeParse(batch("ses_x", "dev_x", [s])).success).toBe(true);
  });
  it("sends unavailable speed and heading as null, never 0", () => {
    const s = positionToSample(fix({ speed: null, heading: null }), 1)!;
    expect(s.speed).toBeNull();
    expect(s.heading).toBeNull();
    const nan = positionToSample(fix({ speed: Number.NaN, heading: Number.NaN }), 2)!;
    expect(nan.speed).toBeNull();
    expect(nan.heading).toBeNull();
    expect(positionToSample(fix({ speed: -1 }), 3)!.speed).toBeNull(); // iOS uses -1 for "invalid" in native APIs
  });
  it("drops heading when stationary (course undefined) but keeps a real zero speed", () => {
    const s = positionToSample(fix({ speed: 0, heading: 0 }), 4)!;
    expect(s.speed).toBe(0);
    expect(s.heading).toBeNull();
  });
  it("rejects unusable fixes", () => {
    expect(positionToSample(fix({ latitude: Number.NaN }), 0)).toBeNull();
    expect(positionToSample(fix({ longitude: 200 }), 0)).toBeNull();
    expect(positionToSample(fix({}, Number.NaN), 0)).toBeNull();
  });
  it("never reports heart rate or battery from a browser", () => {
    const s = positionToSample(fix(), 0)!;
    expect(s.hr).toBeNull();
    expect(s.battery).toBeNull();
  });
});

describe("classifySendFailure", () => {
  it("retries transient failures, drops invalid batches, stops on auth or session problems", () => {
    expect(classifySendFailure(null)).toBe("retry");
    expect(classifySendFailure(503)).toBe("retry");
    expect(classifySendFailure(400)).toBe("drop");
    expect(classifySendFailure(422)).toBe("drop");
    expect(classifySendFailure(401)).toBe("stop-unauthorized");
    expect(classifySendFailure(403)).toBe("stop-unauthorized");
    expect(classifySendFailure(409)).toBe("stop-session");
  });

  // #180: the decision table shared with the iPhone app. The web side must answer as the table says, and any case
  // where the app reacts differently must carry a documented native-specific policy.
  it("follows the decision table shared with the iPhone app", () => {
    const table = JSON.parse(
      readFileSync(new URL("../../../../ios/KineticsCore/Tests/KineticsCoreTests/Fixtures/send-outcomes.json", import.meta.url), "utf8"),
    ) as {
      equivalent: Record<string, string>;
      cases: { name: string; status: number | null; web: string; native: string; nativePolicy?: string }[];
    };
    const statuses = new Set(table.cases.map((c) => c.status));
    for (const required of [null, 400, 413, 422, 401, 403, 404, 409, 429, 500, 503]) expect(statuses.has(required)).toBe(true);
    for (const c of table.cases) {
      expect(classifySendFailure(c.status), c.name).toBe(c.web);
      if (table.equivalent[c.web] !== c.native) expect(c.nativePolicy?.length ?? 0, c.name).toBeGreaterThan(20);
    }
  });
});

describe("Outbox", () => {
  it("keeps order until acknowledged and caps its size, counting overflow", () => {
    const o = new Outbox(3);
    for (let i = 0; i < 5; i++) o.push(positionToSample(fix(), i)!);
    expect(o.size).toBe(3);
    expect(o.overflowed).toBe(2);
    const sent = o.take(2);
    expect(sent.map((s) => s.seq)).toEqual([2, 3]);
    o.ack(sent);
    expect(o.peek().map((s) => s.seq)).toEqual([4]);
  });

  // #6: queue 1, 2, 3 (capacity 3), send 1 and 2, push 4 before the response.
  const interleave = () => {
    const o = new Outbox(3);
    for (const i of [1, 2, 3]) o.push(positionToSample(fix(), i)!);
    const sent = o.take(2);
    expect(sent.map((s) => s.seq)).toEqual([1, 2]);
    o.push(positionToSample(fix(), 4)!); // evicts 1, which is in flight
    expect(o.peek().map((s) => s.seq)).toEqual([2, 3, 4]);
    return { o, sent };
  };

  it("after an accepted batch, fixes taken while it was in flight stay queued and nothing is counted lost (#6)", () => {
    const { o, sent } = interleave();
    o.ack(sent);
    expect(o.peek().map((s) => s.seq)).toEqual([3, 4]);
    expect(o.overflowed).toBe(0); // 1 was delivered before it was evicted
  });

  it("a retry keeps every unacknowledged fix within capacity and counts the evicted one as lost (#6)", () => {
    const { o, sent } = interleave();
    o.retry(sent);
    expect(o.peek().map((s) => s.seq)).toEqual([2, 3, 4]);
    expect(o.overflowed).toBe(1);
    // The next attempt sends what is left, oldest first, and succeeds.
    const again = o.take(2);
    expect(again.map((s) => s.seq)).toEqual([2, 3]);
    o.ack(again);
    expect(o.peek().map((s) => s.seq)).toEqual([4]);
    expect(o.overflowed).toBe(1);
  });

  it("a definitively rejected batch leaves only its own samples (#6)", () => {
    const { o, sent } = interleave();
    o.push(positionToSample(fix(), 5)!); // evicts 2 (in flight) as well
    expect(o.peek().map((s) => s.seq)).toEqual([3, 4, 5]);
    o.ack(sent);
    expect(o.peek().map((s) => s.seq)).toEqual([3, 4, 5]);
    expect(o.overflowed).toBe(0);
    // An eviction of a sample that was never sent is a loss.
    o.push(positionToSample(fix(), 6)!);
    expect(o.overflowed).toBe(1);
    expect(o.peek().map((s) => s.seq)).toEqual([4, 5, 6]);
  });
});

describe("an ended-session answer (#236)", () => {
  it("a mixed 202 splits the batch into sent and refused; together they are always the batch", () => {
    expect(sendResult(202, { accepted: 3, sessionEnded: true, afterEnd: 1, beforeStart: 0 }, 4)).toEqual({ kind: "accepted", sent: 3, refused: 1, ended: true });
    expect(sendResult(202, { sessionEnded: true, afterEnd: 2, beforeStart: 1 }, 4)).toEqual({ kind: "accepted", sent: 1, refused: 3, ended: true });
    // Never more refused than sent, never negative, nothing refused while the session runs.
    expect(sendResult(202, { sessionEnded: true, afterEnd: 50, beforeStart: -3 }, 4)).toEqual({ kind: "accepted", sent: 0, refused: 4, ended: true });
    expect(sendResult(202, { accepted: 4, afterEnd: 2 }, 4)).toEqual({ kind: "accepted", sent: 4, refused: 0, ended: false });
    expect(sendResult(202, null, 4)).toEqual({ kind: "accepted", sent: 4, refused: 0, ended: false });
  });
  it("other answers follow the shared classification", () => {
    expect(sendResult(409, { error: "session_ended" }, 4)).toEqual({ kind: "stop-session" });
    expect(sendResult(401, null, 4)).toEqual({ kind: "stop-unauthorized" });
    expect(sendResult(null, null, 4)).toEqual({ kind: "retry" });
    expect(sendResult(422, null, 4)).toEqual({ kind: "drop" });
  });
  it("a queue of more than 100 drains batch by batch; a terminal answer resolves the rest, counted", () => {
    const o = new Outbox();
    for (let i = 0; i < 250; i++) o.push(positionToSample(fix({}, Date.UTC(2026, 0, 1, 15, 0, i)), i)!);
    let sent = 0;
    let refused = 0;
    const first = o.take(100);
    const r1 = sendResult(202, { sessionEnded: true, afterEnd: 40, beforeStart: 0 }, first.length);
    o.ack(first);
    if (r1.kind === "accepted") ({ sent, refused } = { sent: sent + r1.sent, refused: refused + r1.refused });
    expect(o.size).toBe(150); // the rest is still there to be sent, not stranded
    const second = o.take(100);
    expect(sendResult(409, { error: "session_ended" }, second.length).kind).toBe("stop-session");
    o.ack(second);
    refused += second.length;
    const unsent = o.discardAll();
    expect({ sent, refused, unsent, queued: o.size }).toEqual({ sent: 60, refused: 140, unsent: 50, queued: 0 });
    expect(sent + refused + unsent).toBe(250);
    expect(o.take(100)).toEqual([]);
  });
});

it("randomId gives opaque, schema-valid ids", () => {
  const id = randomId("iphone");
  expect(id).toMatch(/^iphone-[0-9a-f]{12}$/);
  expect(id).not.toBe(randomId("iphone"));
});
