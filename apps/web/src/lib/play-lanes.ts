import { PLAY_LIMITS, type PlayDoc, type PlayTiming } from "@kinetics/playbook";
import { fmtPlayTime } from "./playbook-edit";

/*
 * P06-M03 / P08-R01: the timing lanes and the playback clock of the play editor, as pure functions.
 *
 * #53 What a bar's ← → (and a drag) change. `playTiming` anchors a player's motions so the last one ends
 * at the snap. A route or block starts after its own wait, so its wait moves it. A motion's own wait comes
 * before it and cannot move it (the motions after it still end at the snap): a motion that is followed by
 * another moves when the wait before that next motion changes, and the last motion is fixed.
 *
 * #54 One clock: the time shown, the slider, the moments and the drawn positions all use the same value,
 * kept inside the play (first motion to end); the snap and both ends can be reached exactly.
 *
 * #55 The lanes' scale: wide enough that the shortest movement is a 44 px target when that fits within a
 * bounded width (the lanes then scroll sideways), with ruler labels at least 40 px apart.
 */

export interface LaneShift {
  /** The action whose wait changes. */
  targetId: string;
  /** +1: a longer wait moves the bar later; −1: a longer wait moves it earlier. */
  sign: 1 | -1;
}

/** How a bar moves in time, or null when it cannot (the last motion of a player ends at the snap). */
export function laneShift(doc: PlayDoc, actionId: string): LaneShift | null {
  const a = doc.actions.find((x) => x.id === actionId);
  if (!a) return null;
  if (a.kind !== "motion") return { targetId: a.id, sign: 1 };
  const motions = doc.actions.filter((x) => x.playerId === a.playerId && x.kind === "motion");
  const next = motions[motions.indexOf(a) + 1];
  return next ? { targetId: next.id, sign: -1 } : null;
}

const round01 = (v: number) => Math.round(v * 10) / 10;

/** The wait that puts a bar `dt` seconds later (negative: earlier) than its wait `d0` allows, within the limits. */
export const shiftedWait = (s: LaneShift, d0: number, dt: number) => round01(Math.min(PLAY_LIMITS.delayS[1], Math.max(PLAY_LIMITS.delayS[0], d0 + s.sign * dt)));

/**
 * Move a bar `dt` seconds later (negative: earlier). `moved` is false when it cannot move (a fixed motion)
 * or a limit is reached (no wait left, or the longest wait).
 */
export function shiftAction(doc: PlayDoc, actionId: string, dt: number): { doc: PlayDoc; moved: boolean; fixed: boolean; why: string | null } {
  const s = laneShift(doc, actionId);
  if (!s) return { doc, moved: false, fixed: true, why: "This motion ends at the snap, so it cannot move: change its planned speed to change when it starts." };
  const target = doc.actions.find((x) => x.id === s.targetId)!;
  const v = shiftedWait(s, target.delayS, dt);
  if (v === target.delayS) {
    const way = dt < 0 ? "earlier" : "later";
    const atMin = target.delayS + s.sign * dt < PLAY_LIMITS.delayS[0];
    const why = atMin
      ? `It cannot start ${way}: there is no wait left ${s.targetId === actionId ? "before it" : "before the next motion"}.`
      : `It cannot start ${way}: the wait ${s.targetId === actionId ? "before it" : "before the next motion"} is at its longest (${PLAY_LIMITS.delayS[1]} s).`;
    return { doc, moved: false, fixed: false, why };
  }
  return { doc: { ...doc, actions: doc.actions.map((x) => (x.id === target.id ? { ...x, delayS: v } : x)) }, moved: true, fixed: false, why: null };
}

/* ---- the clock (#54) ---- */

const EPS = 1e-6;
export const sameTime = (a: number | null, b: number | null) => a !== null && b !== null && Math.abs(a - b) < EPS;

/** The time to show: null (the alignment) stays null; otherwise kept within the play. A play where nothing moves has no time. */
export function clampTime(t: number | null, timing: Pick<PlayTiming, "startS" | "endS">): number | null {
  if (t === null || timing.endS - timing.startS <= 0) return null;
  return Math.min(timing.endS, Math.max(timing.startS, t));
}

export interface Moment {
  id: string;
  label: string;
  t: number;
}

/** The moments to jump to: only those inside the play, each once. None when nothing moves. */
export function playMoments(timing: Pick<PlayTiming, "startS" | "endS">): Moment[] {
  if (timing.endS - timing.startS <= 0) return [];
  const out: Moment[] = [];
  if (timing.startS < 0) out.push({ id: "First motion", label: "First motion", t: timing.startS });
  out.push({ id: "Snap", label: timing.endS === 0 ? "Snap (end)" : "Snap", t: 0 });
  for (const s of [1, 2, 3]) if (s < timing.endS - EPS) out.push({ id: `+${s} s`, label: `+${s} s`, t: s });
  if (timing.endS > 0) out.push({ id: "End", label: "End", t: timing.endS });
  return out;
}

const fmtExact = (t: number) => (Math.abs(t * 10 - Math.round(t * 10)) < 1e-6 ? fmtPlayTime(t) : `${t < 0 ? "−" : "+"}${(Math.round(Math.abs(t) * 100) / 100).toFixed(2)} s`);

/** The time shown under the slider and given to screen readers. */
export function momentText(t: number | null, timing: Pick<PlayTiming, "startS" | "endS">): string {
  if (t === null) return "alignment";
  if (Math.abs(t) < EPS) return timing.endS === 0 ? "snap (end)" : "snap";
  if (sameTime(t, timing.endS)) return `end, ${fmtExact(t)}`;
  if (sameTime(t, timing.startS)) return `first motion, ${fmtExact(t)}`;
  return fmtExact(t);
}

/**
 * The time after a key on the slider: ← → and ↑ ↓ step 0.1 s on a grid that includes the snap, Page Up and
 * Page Down 1 s, Home and End the first and last moment. From the alignment, a step starts at the first moment.
 */
export function stepTime(t: number | null, key: string, timing: Pick<PlayTiming, "startS" | "endS">): number | null {
  if (timing.endS - timing.startS <= 0) return null;
  const cur = t ?? timing.startS;
  const grid = (v: number, step: number, dir: 1 | -1) => (dir > 0 ? (Math.floor(v / step + EPS) + 1) * step : (Math.ceil(v / step - EPS) - 1) * step);
  let next: number;
  switch (key) {
    case "ArrowRight":
    case "ArrowUp":
      next = t === null ? timing.startS : grid(cur, 0.1, 1);
      break;
    case "ArrowLeft":
    case "ArrowDown":
      next = t === null ? timing.startS : grid(cur, 0.1, -1);
      break;
    case "PageUp":
      next = grid(cur, 1, 1);
      break;
    case "PageDown":
      next = grid(cur, 1, -1);
      break;
    case "Home":
      next = timing.startS;
      break;
    case "End":
      next = timing.endS;
      break;
    default:
      return t;
  }
  return clampTime(Math.round(next * 1e6) / 1e6, timing);
}

/* ---- the lanes' scale (#55) ---- */

/** Smallest touch target, px (CLAUDE.md). */
export const TARGET_PX = 44;
/** Least space between ruler labels, px. */
export const TICK_GAP_PX = 40;
/** Widest the lanes grow to make short movements tappable, px; past that they stay narrower (keys and the details panel still adjust them). */
export const MAX_TRACK_PX = 6000;
const TICK_STEPS = [0.5, 1, 2, 5, 10, 15, 30, 60];

export interface LaneScale {
  t0: number;
  t1: number;
  pxPerS: number;
  /** Width of the time axis, px (wider than the space given when the lanes scroll sideways). */
  trackPx: number;
  ticks: { t: number; label: string }[];
  /** True when the lanes are wider than the space given. */
  scrolls: boolean;
}

/** The ruler always shows at least 3 s before the snap and 5 s after it. */
export function laneScale(availPx: number, timing: PlayTiming): LaneScale {
  const t0 = Math.min(-3, Math.floor(timing.startS));
  const t1 = Math.max(5, Math.ceil(timing.endS + 0.5));
  const span = t1 - t0;
  const avail = Math.max(1, availPx);
  const fit = avail / span;
  const durations = timing.actions.map((a) => a.endS - a.startS).filter((d) => d > 0);
  const need = durations.length ? TARGET_PX / Math.min(...durations) : 0;
  const pxPerS = Math.max(fit, Math.min(need, MAX_TRACK_PX / span));
  const step = TICK_STEPS.find((s) => s * pxPerS >= TICK_GAP_PX) ?? TICK_STEPS[TICK_STEPS.length - 1]!;
  const ticks: LaneScale["ticks"] = [];
  for (let k = Math.ceil(t0 / step - EPS); k * step <= t1 + EPS; k++) {
    const t = Math.round(k * step * 10) / 10;
    ticks.push({ t, label: t === 0 ? "snap" : t > 0 ? `+${t}` : `−${-t}` });
  }
  return { t0, t1, pxPerS, trackPx: pxPerS * span, ticks, scrolls: pxPerS * span > avail + 0.5 };
}
