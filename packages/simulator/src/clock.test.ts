import { describe, expect, it } from "vitest";
import { SimClock, type Timers } from "./clock";

/** A manual wall clock with timers, so the tests do not depend on real time. */
function fakeTimers() {
  let wall = 1_000_000;
  let next = 1;
  const pending = new Map<number, { at: number; fn: () => void }>();
  const t: Timers & { advance: (ms: number) => Promise<void>; wall: () => number } = {
    now: () => wall,
    setTimeout: (fn, ms) => {
      const id = next++;
      pending.set(id, { at: wall + Math.max(0, ms), fn });
      return id;
    },
    clearTimeout: (id) => void pending.delete(id as number),
    wall: () => wall,
    async advance(ms) {
      const end = wall + ms;
      for (;;) {
        const due = [...pending.entries()].filter(([, p]) => p.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
        if (!due) break;
        wall = due[1].at;
        pending.delete(due[0]);
        due[1].fn();
        await Promise.resolve();
      }
      wall = end;
      await Promise.resolve();
    },
  };
  return t;
}

describe("SimClock (P03-M04)", () => {
  it("runs simulated time at the chosen speed, continuously across speed changes", () => {
    const t = fakeTimers();
    const c = new SimClock({ startMs: 0, rate: 2, timers: t });
    void t.advance(1000);
    expect(c.now()).toBe(2000);
    c.setRate(10);
    expect(c.now()).toBe(2000);
    void t.advance(500);
    expect(c.now()).toBe(7000);
    c.setRate(0.5);
    void t.advance(1000);
    expect(c.now()).toBe(7500);
  });

  it("pauses and resumes without jumping", () => {
    const t = fakeTimers();
    const c = new SimClock({ startMs: 5000, timers: t });
    void t.advance(1000);
    c.pause();
    expect(c.paused).toBe(true);
    void t.advance(60_000);
    expect(c.now()).toBe(6000);
    c.resume();
    void t.advance(1000);
    expect(c.now()).toBe(7000);
  });

  it("sleep waits simulated time: shorter at higher speed, held while paused, re-timed on a speed change", async () => {
    const t = fakeTimers();
    const c = new SimClock({ startMs: 0, rate: 4, timers: t });
    let done = false;
    void c.sleep(1000).then(() => (done = true));
    await t.advance(249);
    expect(done).toBe(false);
    await t.advance(1);
    expect(done).toBe(true);

    done = false;
    void c.sleep(1000).then(() => (done = true));
    await t.advance(125); // half way (500 ms simulated)
    c.pause();
    await t.advance(10_000);
    expect(done).toBe(false);
    c.resume();
    c.setRate(1);
    await t.advance(499);
    expect(done).toBe(false);
    await t.advance(1);
    expect(done).toBe(true);
    expect(c.now()).toBe(2000);
  });

  it("an aborted or released sleep resolves at once", async () => {
    const t = fakeTimers();
    const c = new SimClock({ startMs: 0, timers: t });
    const ac = new AbortController();
    let a = false;
    let b = false;
    void c.sleep(10_000, ac.signal).then(() => (a = true));
    void c.sleep(10_000).then(() => (b = true));
    ac.abort();
    await Promise.resolve();
    expect(a).toBe(true);
    expect(b).toBe(false);
    c.releaseAll();
    await Promise.resolve();
    expect(b).toBe(true);
  });

  it("refuses speeds outside 0.5×–10×", () => {
    expect(() => new SimClock({ startMs: 0, rate: 0.25 })).toThrow(/speed/);
    const c = new SimClock({ startMs: 0 });
    expect(() => c.setRate(11)).toThrow(/speed/);
    expect(() => c.setRate(Number.NaN)).toThrow(/speed/);
  });
});
