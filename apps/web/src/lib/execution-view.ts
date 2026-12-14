import { FIELD_WIDTH_M, FIELD_LENGTH_M, YARD_M } from "@kinetics/field";
import type { ActionComparison, AttackDir, ExecutionComparison, PlacementFit, PlacementSummary, PlayerComparison, PlayRep, RepAthlete, SnapSuggestion, SuggestResponse } from "@kinetics/metrics";
import { HASH_Y_M, playTiming, positionsAt, type PlayDoc, type PlayPoint } from "@kinetics/playbook";

/*
 * P06-M04: wording and geometry of the planned-versus-executed view (docs/design/execution.md).
 * Inside: metres and seconds. On screen: yards and tenths of a second. Offsets are said from the
 * offense's point of view (downfield / upfield; the offense's left / right), never as right or wrong.
 */

const yd = (m: number) => m / YARD_M;
/** Differences smaller than this are written as "on the drawing", yd. */
const SAME_YD = 0.05;

export const fmtYd1 = (m: number | null) => (m === null ? "—" : `${yd(m).toFixed(1)} yd`);

/** "1.2 yd downfield", "0.8 yd upfield"; null "—". */
export function alongText(m: number | null): string {
  if (m === null) return "—";
  const v = yd(m);
  if (Math.abs(v) < SAME_YD) return "on the drawing";
  return `${Math.abs(v).toFixed(1)} yd ${v > 0 ? "downfield" : "upfield"}`;
}

/** "0.5 yd right", "0.5 yd left" (the offense's right and left). */
export function acrossText(m: number | null): string {
  if (m === null) return "—";
  const v = yd(m);
  if (Math.abs(v) < SAME_YD) return "on the drawing";
  return `${Math.abs(v).toFixed(1)} yd ${v > 0 ? "right" : "left"}`;
}

/** Both parts of an offset, leaving out a part that is on the drawing. */
export function offsetText(along: number | null, across: number | null): string {
  if (along === null || across === null) return "—";
  const parts = [alongText(along), acrossText(across)].filter((p) => p !== "on the drawing");
  return parts.length ? parts.join(", ") : "on the drawing";
}

/** A time difference: "0.3 s later", "0.2 s earlier", "on time". */
export function timeDiffText(d: number | null): string {
  if (d === null) return "—";
  if (Math.abs(d) < 0.05) return "as drawn";
  return `${Math.abs(d).toFixed(1)} s ${d > 0 ? "later" : "earlier"} than drawn`;
}

/** Seconds from the snap: "snap", "+1.4 s", "−0.8 s". */
export function fromSnapText(s: number): string {
  if (Math.abs(s) < 0.05) return "snap";
  return `${s > 0 ? "+" : "−"}${Math.abs(s).toFixed(1)} s`;
}

/** When a drawn route or block started, or why no start is given (#79). */
export function startText(a: Pick<ActionComparison, "kind" | "startedS" | "startEvidence" | "plannedStartS">): string {
  if (a.kind === "motion") return "—";
  if (a.startedS !== null) return `${fromSnapText(a.startedS)} (${timeDiffText(a.startedS - a.plannedStartS)})`;
  if (a.startEvidence === "moving") return "already moving at the drawn start (continuing an earlier movement): no new start to time";
  return "no start from standing within 1 s of the drawing";
}

/**
 * How many athletes started at a suggested snap, and how many of them have a position to match (#78).
 * Starts come from speed, so a device without positions can start; it cannot be matched to a drawn player.
 */
export function snapStartersText(s: Pick<SnapSuggestion, "started" | "of" | "devicesAtSnap">): string {
  if (s.started === null || s.of === null) return "your snap time";
  const base = `${s.started} of ${s.of} athletes with data started moving together`;
  const n = s.devicesAtSnap.length;
  if (n >= s.of) return base;
  if (n === 0) return `${base} (timing from speed only: none has a stored position at this moment)`;
  return `${base} (${n} of the ${s.of} ${n === 1 ? "has" : "have"} a stored position at this moment)`;
}

/** True when a distance is no larger than its possible error. */
export const withinError = (m: number | null, u: number | null) => m !== null && u !== null && Math.abs(m) <= u;

/** Where the ball was, from the offense's point of view: "own 35", "50", "opponent 20". */
export function spotLineText(spot: PlayPoint, dir: AttackDir): string {
  const fromOwnGoal = dir === 1 ? yd(spot.x) - 10 : 110 - yd(spot.x);
  const r = Math.round(fromOwnGoal);
  if (r <= 0) return "own goal line";
  if (r >= 100) return "opponent's goal line";
  if (r === 50) return "50";
  return r < 50 ? `own ${r}` : `opponent ${100 - r}`;
}

/** Across the field, from the offense's point of view: "left hash", "middle", "2 yd right of the right hash". */
export function spotAcrossText(spot: PlayPoint, dir: AttackDir): string {
  // + = the offense's right. Field +y is the offense's right when it attacks toward +x.
  const v = dir * (spot.y - FIELD_WIDTH_M / 2);
  const hash = FIELD_WIDTH_M / 2 - HASH_Y_M.left;
  const near = (a: number, b: number) => Math.abs(a - b) < YARD_M * 0.75;
  if (near(v, 0)) return "middle";
  if (near(v, hash)) return "right hash";
  if (near(v, -hash)) return "left hash";
  const side = v > 0 ? "right" : "left";
  if (Math.abs(v) > hash) return `${yd(Math.abs(v) - hash).toFixed(0)} yd outside the ${side} hash`;
  if (Math.abs(v) < hash / 2) return `${yd(Math.abs(v)).toFixed(0)} yd ${side} of the middle`;
  return `${yd(hash - Math.abs(v)).toFixed(0)} yd inside the ${side} hash`;
}

export const dirText = (dir: AttackDir) => (dir === 1 ? "attacking the right end zone (→)" : "attacking the left end zone (←)");

export function statusText(p: PlayerComparison, params: { compareMaxAccuracyM: number }): string {
  switch (p.status) {
    case "untracked":
      return "Not tracked: no device assigned. Nothing is shown for this player.";
    case "no-data":
      return "No stored positions around this rep.";
    case "accuracy":
      return p.medianAccM === null
        ? "Not compared: the device mostly did not report its accuracy."
        : `Not compared: typical accuracy ${p.medianAccM.toFixed(1)} m is worse than ${params.compareMaxAccuracyM} m. The path is drawn with its band.`;
    case "spot":
      return "Not compared: the ball spot was fitted from devices that did not all report their accuracy at the snap, so its possible error is unknown. Place the ball by hand to compare.";
    default:
      return "";
  }
}

export const athleteText = (a: RepAthlete | undefined) => (a ? `#${a.marker} ${a.athleteLabel}` : "—");

/** A rep's name in lists: its label, or the play's name. */
export const repName = (rep: Pick<PlayRep, "label" | "document">) => rep.label ?? rep.document.name;

/** A field point of the play frame placed by a rep. */
export const placed = (q: PlayPoint, rep: Pick<PlayRep, "spot" | "dir">): PlayPoint => ({ x: rep.spot.x + rep.dir * q.x, y: rep.spot.y + rep.dir * q.y });

/** The drawing on the field: every player's drawn position at time t (s from the snap). */
export function drawnAt(doc: PlayDoc, rep: Pick<PlayRep, "spot" | "dir">, t: number): Map<string, PlayPoint> {
  const pos = positionsAt(doc, playTiming(doc), t);
  return new Map([...pos].map(([id, q]) => [id, placed(q, rep)]));
}

/** The stored position nearest t (s from the snap) within `withinS`, or null: never interpolated. */
export function recordedAt(rec: PlayerComparison["recorded"], t: number, withinS = 0.5): { x: number; y: number } | null {
  let best: (typeof rec)[number] | null = null;
  for (const p of rec) if (Math.abs(p.t - t) <= withinS && (!best || Math.abs(p.t - t) < Math.abs(best.t - t))) best = p;
  return best ? { x: best.x, y: best.y } : null;
}

/**
 * The stored positions to draw as a player's trail at time `t` (seconds from the snap): from half a
 * second before their first drawn movement up to `t`. Players with nothing drawn get no trail (their
 * nearest position is still shown), so standing jitter does not hide the routes.
 */
export function trailOf(rec: PlayerComparison["recorded"], firstStartS: number | null, t: number): PlayerComparison["recorded"] {
  if (firstStartS === null) return [];
  const from = firstStartS - 0.5;
  return rec.filter((p) => p.t >= from && p.t <= t);
}

/**
 * The part of the field to show: everything drawn and recorded in the window, with 4 m around it,
 * at least 40 m × 25 m, within the field and its surround.
 */
export function viewBoxOf(doc: PlayDoc, rep: Pick<PlayRep, "spot" | "dir">, c: ExecutionComparison | null): { x: number; y: number; w: number; h: number } {
  const pts: PlayPoint[] = [...doc.players.map((p) => placed(p, rep)), ...doc.actions.flatMap((a) => a.points.map((q) => placed(q, rep)))];
  for (const p of c?.players ?? []) for (const r of p.recorded) pts.push(r);
  let x0 = Math.min(...pts.map((p) => p.x)) - 4;
  let x1 = Math.max(...pts.map((p) => p.x)) + 4;
  let y0 = Math.min(...pts.map((p) => p.y)) - 4;
  let y1 = Math.max(...pts.map((p) => p.y)) + 4;
  const grow = (a: number, b: number, min: number) => {
    const extra = Math.max(0, min - (b - a)) / 2;
    return [a - extra, b + extra] as const;
  };
  [x0, x1] = grow(x0, x1, 40);
  [y0, y1] = grow(y0, y1, 25);
  const PAD = 4;
  x0 = Math.max(-PAD, x0);
  x1 = Math.min(FIELD_LENGTH_M + PAD, x1);
  y0 = Math.max(-PAD, y0);
  y1 = Math.min(FIELD_WIDTH_M + PAD, y1);
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

/** Local clock time with tenths: "15:02:13.4". */
export function clockText(iso: string): string {
  const d = new Date(iso);
  const p = (n: number, w = 2) => String(n).padStart(w, "0");
  return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}.${Math.floor(d.getMilliseconds() / 100)}`;
}

/** Query of the plays page: a time range or a moment from the replay. */
export function parsePlaysQuery(search: string): { from: number | null; to: number | null; at: number | null } {
  const q = new URLSearchParams(search);
  const num = (k: string) => {
    const v = q.get(k);
    const n = v === null ? NaN : Number(v);
    return Number.isFinite(n) && n > 0 ? n : null;
  };
  const from = num("from");
  const to = num("to");
  const ok = from !== null && to !== null && to > from;
  return { from: ok ? from : null, to: ok ? to : null, at: num("at") };
}

/** The finder's distance between drawing and recording: only from devices accurate enough, with its possible error (#69). */
export function matchDistanceText(sg: NonNullable<SnapSuggestion["suggestion"]>): string {
  if (sg.meanDistanceM === null)
    return sg.meanDistanceUnavailable === "accuracy_unknown"
      ? "distance from the drawing not shown (a device's accuracy is not reported)"
      : "distance from the drawing not shown (device accuracy worse than 5 m)";
  const part = sg.excluded.length ? ` (${sg.meanDistanceOf} of ${sg.assignments.length} matched devices; ${sg.excluded.length} left out for accuracy)` : "";
  return `on average ${fmtYd1(sg.meanDistanceM)} ± ${fmtYd1(sg.meanDistanceUncertaintyM)} from the drawing${part}`;
}

type DrawnPlayer = { id: string; side: "offense" | "defense" };

/** Defenders matched to a device with no recorded side: tracked only once the coach confirms (#70). */
export const unconfirmedDefenders = (s: SnapSuggestion, players: readonly DrawnPlayer[]) =>
  (s.suggestion?.sideUnknown ?? []).filter((id) => players.find((p) => p.id === id)?.side === "defense");

export function assignmentsToSave(s: SnapSuggestion, players: readonly DrawnPlayer[], confirmed: boolean) {
  const pending = new Set(confirmed ? [] : unconfirmedDefenders(s, players));
  return (s.suggestion?.assignments ?? []).filter((a) => !pending.has(a.playerId));
}

/**
 * The fitted spot and direction that saving `assignmentsToSave` gives: the suggestion's own fit, or its
 * fit without the unconfirmed defenders when they are left out. This is what the finder shows and what
 * the save asks the API to confirm (#71). Null when nothing would be fitted.
 */
export function placementToSave(s: SnapSuggestion, players: readonly DrawnPlayer[], confirmed: boolean): PlacementSummary | null {
  const sg = s.suggestion;
  if (!sg) return null;
  const leftOut = !confirmed && unconfirmedDefenders(s, players).length > 0;
  if (!leftOut) return { spot: sg.spot, dir: sg.dir, dirFrom: sg.dirFrom, uncertaintyM: sg.spotUncertaintyM };
  return assignmentsToSave(s, players, false).length ? sg.withoutUnconfirmed : null;
}

/** How the direction was decided, for the finder; empty when the data decided it clearly. */
export function dirFromText(from: PlacementFit["dirFrom"]): string {
  switch (from) {
    case "none":
      return " (not determined by the positions: check it in the comparison)";
    case "coach":
      return " (as you chose)";
    default:
      return "";
  }
}

/** The ball and direction of a fit, as the finder writes them. */
export const placementText = (p: Pick<PlacementSummary, "spot" | "dir" | "dirFrom">) =>
  `ball ${spotLineText(p.spot, p.dir)}, ${spotAcrossText(p.spot, p.dir)}, ${dirText(p.dir)}${dirFromText(p.dirFrom)}`;

/** Why a snap has no automatic match, and what the coach can do (#76). */
export function noMatchText(s: SnapSuggestion): string {
  if (s.devicesAtSnap.length === 0)
    return "No athlete has a stored position at this moment, so nothing can be matched or compared. Choose another window, or another moment in the replay.";
  return `${s.devicesAtSnap.length === 1 ? "Only 1 device has" : `${s.devicesAtSnap.length} devices have`} a position at this moment: not enough to match athletes to drawn players automatically. Choose who wore ${s.devicesAtSnap.length === 1 ? "it" : "them"} and the direction below.`;
}

/**
 * What a snap search found, in words (audit #82): a search that stopped early says where, why, and what to do,
 * so a full list of 40 never reads as the whole window.
 */
export function findStatus(r: Pick<SuggestResponse, "snaps" | "minStarted" | "truncated" | "moreSnaps" | "searchedTo" | "continueFrom" | "from">): string {
  const n = r.snaps.length;
  const found = `${n} snap${n === 1 ? "" : "s"} suggested`;
  if (r.moreSnaps) {
    const why = r.truncated ? "the window holds more telemetry than one search reads" : `at most ${n} snaps are listed at a time`;
    if (!r.continueFrom) {
      return `${n ? `${found}, but the` : "The"} search could not cover this window: ${why}. Choose a shorter range in the replay.`;
    }
    const upTo = r.searchedTo ? ` up to ${clockText(r.searchedTo)}` : "";
    return `${n ? found : "No snap found"}${upTo}. The search stopped there because ${why}: more snaps may follow. Use “Find the next snaps” to continue.`;
  }
  return n
    ? `${found}.`
    : `No snap found: no moment when at least ${r.minStarted} athletes started moving together after standing. Choose another window, or a moment in the replay.`;
}

