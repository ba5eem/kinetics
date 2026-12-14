import { describe, expect, it } from "vitest";

import { newPlay, playTiming, type PlayAction, type PlayDoc } from "@kinetics/playbook";
import { MAX_TRACK_PX, TARGET_PX, TICK_GAP_PX, clampTime, laneScale, laneShift, momentText, playMoments, shiftAction, stepTime } from "./play-lanes";
import { setAssignment } from "./playbook-edit";

const mphToMps = (v: number) => (v * 1609.344) / 3600;
const base = () => newPlay("t", "gun-2x2");
const by = (d: PlayDoc, label: string) => d.players.find((p) => p.label === label)!;
const act = (d: PlayDoc, playerId: string, kind: PlayAction["kind"], dx: number, dy: number, speedMps: number, delayS = 0, id = `a${d.actions.length + 1}`): PlayDoc => {
  const p = d.players.find((x) => x.id === playerId)!;
  const mine = d.actions.filter((a) => a.playerId === playerId);
  const from = mine.length ? mine[mine.length - 1]!.points.at(-1)! : { x: p.x, y: p.y };
  return { ...d, actions: [...d.actions, { id, playerId, kind, points: [{ x: from.x + dx, y: from.y + dy }], speedMps, delayS }] };
};
const t = (d: PlayDoc, id: string) => playTiming(d).actions.find((a) => a.actionId === id)!;

describe("lane bars move only as the timing allows (P08-R01 #53)", () => {
  it("a single 6 m motion at 3 m/s is fixed: −2.0 to 0.0 s, whatever its wait", () => {
    const h = by(base(), "H");
    const d = act(base(), h.id, "motion", 0, 6, 3, 0, "m1");
    expect([t(d, "m1").startS, t(d, "m1").endS]).toEqual([-2, 0]);
    expect(laneShift(d, "m1")).toBeNull();
    const r = shiftAction(d, "m1", -0.1);
    expect(r).toMatchObject({ moved: false, fixed: true });
    expect(r.doc).toBe(d);
  });

  it("two motions: moving the first changes the wait before the second, and the bar moves exactly by that; the last still ends at the snap", () => {
    const h = by(base(), "H");
    let d = act(base(), h.id, "motion", 0, 6, 3, 0, "m1");
    d = act(d, h.id, "motion", 3, 0, 3, 0, "m2");
    const before = t(d, "m1");
    let r = shiftAction(d, "m1", -0.1);
    expect(r.moved).toBe(true);
    expect(t(r.doc, "m1").startS).toBeCloseTo(before.startS - 0.1, 6);
    expect(t(r.doc, "m1").endS).toBeCloseTo(before.endS - 0.1, 6);
    expect(t(r.doc, "m2")).toMatchObject({ startS: -1, endS: 0 });
    // The wait is drawn: from the end of m1 to the start of m2.
    expect(t(r.doc, "m2").waitS).toBeCloseTo(t(r.doc, "m1").endS, 6);
    // Later again: back to no wait; no further.
    r = shiftAction(r.doc, "m1", 0.1);
    expect(t(r.doc, "m1").startS).toBeCloseTo(before.startS, 6);
    expect(shiftAction(r.doc, "m1", 0.1)).toMatchObject({ moved: false, fixed: false, why: "It cannot start later: there is no wait left before the next motion." });
    expect(laneShift(r.doc, "m2")).toBeNull();
  });

  it("a route after the snap moves by its own wait, and so does what follows it", () => {
    const z = by(base(), "Z");
    let d = act(base(), z.id, "route", 10, 0, 5, 0, "r1");
    d = act(d, z.id, "route", 0, 5, 5, 0, "r2");
    const r = shiftAction(d, "r1", 0.5);
    expect(t(r.doc, "r1").startS).toBeCloseTo(0.5, 6);
    expect(t(r.doc, "r2").startS).toBeCloseTo(t(d, "r2").startS + 0.5, 6);
    expect(shiftAction(d, "r1", -0.1)).toMatchObject({ moved: false, fixed: false, why: "It cannot start earlier: there is no wait left before it." });
  });
});

describe("one clock for the moments, the slider and the positions (P08-R01 #54)", () => {
  // A motion from −2 s to the snap and a route ending at +0.485 s.
  const h = by(base(), "H");
  let d = act(base(), h.id, "motion", 0, 6, 3, 0, "m1");
  d = act(d, h.id, "route", 2.91, 0, 6, 0, "r1");
  const timing = playTiming(d);

  it("offers only moments inside the play", () => {
    expect(timing.endS).toBeCloseTo(0.485, 3);
    expect(playMoments(timing).map((m) => m.id)).toEqual(["First motion", "Snap", "End"]);
    expect(playMoments({ startS: -2, endS: 0 }).map((m) => m.label)).toEqual(["First motion", "Snap (end)"]);
    expect(playMoments({ startS: 0, endS: 0 })).toEqual([]);
    expect(playMoments({ startS: 0, endS: 3 }).map((m) => m.id)).toEqual(["Snap", "+1 s", "+2 s", "End"]);
    expect(playMoments({ startS: 0, endS: 3.2 }).map((m) => m.id)).toEqual(["Snap", "+1 s", "+2 s", "+3 s", "End"]);
  });

  it("keeps the time inside the play; a play that shrank brings it to the new end; nothing moving shows the alignment", () => {
    expect(clampTime(3, timing)).toBe(timing.endS);
    expect(clampTime(-5, timing)).toBe(timing.startS);
    expect(clampTime(null, timing)).toBeNull();
    expect(clampTime(1, { startS: 0, endS: 0 })).toBeNull();
    // Removing the route: the play now ends at the snap.
    const shorter = playTiming({ ...d, actions: d.actions.filter((a) => a.id !== "r1") });
    expect(clampTime(timing.endS, shorter)).toBe(0);
  });

  it("the keys reach the snap and both ends exactly, on a 0.1 s grid", () => {
    let v: number | null = null;
    v = stepTime(v, "ArrowRight", timing);
    expect(v).toBe(timing.startS);
    for (let i = 0; i < 20; i++) v = stepTime(v, "ArrowRight", timing);
    expect(v).toBe(0);
    for (let i = 0; i < 5; i++) v = stepTime(v, "ArrowRight", timing);
    expect(v).toBe(timing.endS);
    expect(stepTime(0.25, "ArrowLeft", timing)).toBeCloseTo(0.2, 9);
    expect(stepTime(0.2, "ArrowLeft", timing)).toBeCloseTo(0.1, 9);
    expect(stepTime(0.3, "End", timing)).toBe(timing.endS);
    expect(stepTime(0.3, "Home", timing)).toBe(timing.startS);
    expect(stepTime(-1.5, "PageUp", timing)).toBe(-1);
    expect(stepTime(0, "PageUp", timing)).toBe(timing.endS);
    expect(stepTime(null, "End", { startS: 0, endS: 0 })).toBeNull();
  });

  it("says the moment as the slider holds it", () => {
    expect(momentText(null, timing)).toBe("alignment");
    expect(momentText(0, timing)).toBe("snap");
    expect(momentText(timing.endS, timing)).toBe("end, +0.49 s");
    expect(momentText(-2, timing)).toBe("first motion, −2.0 s");
    expect(momentText(0.3, timing)).toBe("+0.3 s");
    expect(momentText(0, { startS: -2, endS: 0 })).toBe("snap (end)");
  });
});

describe("lane scale (P08-R01 #55)", () => {
  it("at 390 px two consecutive movements of 0.15 s and more are each a 44 px target, side by side", () => {
    const z = by(base(), "Z");
    let d = act(base(), z.id, "route", 0.9, 0, 6, 0, "r1"); // 0.15 s
    d = act(d, z.id, "route", 6, 0, 6, 0, "r2");
    const timing = playTiming(d);
    const s = laneScale(390 - 32 - 72, timing);
    const w = (id: string) => (t(d, id).endS - t(d, id).startS) * s.pxPerS;
    expect(w("r1")).toBeGreaterThanOrEqual(TARGET_PX - 1e-9);
    expect(w("r2")).toBeGreaterThanOrEqual(TARGET_PX);
    // Their left edges are as far apart as the first one is long: no overlap.
    expect((t(d, "r2").startS - t(d, "r1").startS) * s.pxPerS).toBeCloseTo(w("r1"), 6);
    expect(s.scrolls).toBe(true);
    expect(s.trackPx).toBeLessThanOrEqual(MAX_TRACK_PX);
  });

  it("ruler labels stay at least 40 px apart for a slow Go route, and their count follows the width", () => {
    let d = setAssignment(base(), by(base(), "Z").id, "go");
    d = { ...d, actions: d.actions.map((a) => ({ ...a, speedMps: mphToMps(1.2) })) };
    const timing = playTiming(d);
    expect(timing.endS).toBeGreaterThan(40);
    const phone = laneScale(390 - 32 - 72, timing);
    const desktop = laneScale(1300, timing);
    for (const s of [phone, desktop]) {
      const gaps = s.ticks.slice(1).map((k, i) => (k.t - s.ticks[i]!.t) * s.pxPerS);
      expect(Math.min(...gaps)).toBeGreaterThanOrEqual(TICK_GAP_PX);
      expect(s.ticks.length).toBeLessThanOrEqual(Math.floor(s.trackPx / TICK_GAP_PX) + 1);
    }
    expect(phone.ticks.length).toBeLessThan(desktop.ticks.length);
    expect(phone.scrolls).toBe(false);
  });

  it("a play without movement fits the width with the default ruler", () => {
    const s = laneScale(800, playTiming(base()));
    expect([s.t0, s.t1]).toEqual([-3, 5]);
    expect(s.trackPx).toBeCloseTo(800);
    expect(s.ticks.map((k) => k.label)).toContain("snap");
  });
});
