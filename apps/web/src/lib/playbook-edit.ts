import { YARD_M } from "@kinetics/field";
import {
  DEFAULT_SPEED_MPS,
  PLAY_LIMITS,
  ROUTES,
  actionFromTemplate,
  actionStart,
  nextId,
  routePoints,
  type ActionKind,
  type PlayAction,
  type PlayDoc,
  type PlayPlayer,
  type PlayPoint,
  type RouteTemplate,
} from "@kinetics/playbook";

/*
 * P06-M03: editing operations shared by the three playbook concepts. Pure functions on
 * the play document (packages/playbook); every concept saves the same document.
 */

/** Drawing grid: half a yard. */
export const SNAP_M = YARD_M / 2;
export const snap = (v: number, step = SNAP_M) => Math.round(v / step) * step;
export const snapPoint = (p: PlayPoint): PlayPoint => ({ x: snap(p.x), y: snap(p.y) });

const shift = (p: PlayPoint, dx: number, dy: number): PlayPoint => ({ x: p.x + dx, y: p.y + dy });
const motionsFirst = (doc: PlayDoc, playerId: string) => {
  const mine = doc.actions.filter((a) => a.playerId === playerId);
  return [...mine.filter((a) => a.kind === "motion"), ...mine.filter((a) => a.kind !== "motion")];
};

/** Move a player's alignment; their whole plan moves with them. */
export function movePlayer(doc: PlayDoc, playerId: string, to: PlayPoint): PlayDoc {
  const p = doc.players.find((x) => x.id === playerId);
  if (!p) return doc;
  const dx = to.x - p.x;
  const dy = to.y - p.y;
  return {
    ...doc,
    players: doc.players.map((x) => (x.id === playerId ? { ...x, x: to.x, y: to.y } : x)),
    actions: doc.actions.map((a) => (a.playerId === playerId ? { ...a, points: a.points.map((q) => shift(q, dx, dy)) } : a)),
  };
}

export function updatePlayer(doc: PlayDoc, playerId: string, patch: Partial<Pick<PlayPlayer, "label">>): PlayDoc {
  return { ...doc, players: doc.players.map((x) => (x.id === playerId ? { ...x, ...patch } : x)) };
}

/** Where a player's routes and blocks start: their alignment, or the end of their motion. */
export function snapStart(doc: PlayDoc, playerId: string): PlayPoint {
  const p = doc.players.find((x) => x.id === playerId)!;
  const motions = doc.actions.filter((a) => a.playerId === playerId && a.kind === "motion");
  const last = motions[motions.length - 1];
  return last ? last.points[last.points.length - 1]! : { x: p.x, y: p.y };
}

/** Re-anchor the player's routes and blocks after their snap position moved from `before`. */
function reanchor(doc: PlayDoc, playerId: string, before: PlayPoint): PlayDoc {
  const after = snapStart(doc, playerId);
  const dx = after.x - before.x;
  const dy = after.y - before.y;
  if (!dx && !dy) return doc;
  const post = doc.actions.filter((a) => a.playerId === playerId && a.kind !== "motion");
  // A single template route is drawn again from the new start (its outside may have changed); anything drawn by hand moves as it is.
  const t = post.length === 1 ? ROUTES.find((r) => r.kind === post[0]!.kind && r.kind !== "motion" && samePath(routePoints(r, before), post[0]!.points)) : undefined;
  return {
    ...doc,
    actions: doc.actions.map((a) =>
      a.playerId !== playerId || a.kind === "motion" ? a : t ? { ...a, points: routePoints(t, after) } : { ...a, points: a.points.map((q) => shift(q, dx, dy)) },
    ),
  };
}

/** Insert an action, keeping a player's motions before their routes and blocks. */
export function addAction(doc: PlayDoc, playerId: string, kind: ActionKind, points: PlayPoint[], speedMps = DEFAULT_SPEED_MPS[kind]): { doc: PlayDoc; id: string } {
  const id = nextId(doc, "a");
  const a: PlayAction = { id, playerId, kind, points, speedMps, delayS: 0 };
  if (kind !== "motion") return { doc: { ...doc, actions: [...doc.actions, a] }, id };
  const before = snapStart(doc, playerId);
  const firstPost = doc.actions.findIndex((x) => x.playerId === playerId && x.kind !== "motion");
  const actions = [...doc.actions];
  actions.splice(firstPost === -1 ? actions.length : firstPost, 0, a);
  return { doc: reanchor({ ...doc, actions }, playerId, before), id };
}

export function updateAction(doc: PlayDoc, actionId: string, patch: Partial<Pick<PlayAction, "speedMps" | "delayS" | "points">>): PlayDoc {
  const a = doc.actions.find((x) => x.id === actionId);
  if (!a) return doc;
  const before = snapStart(doc, a.playerId);
  const next = { ...doc, actions: doc.actions.map((x) => (x.id === actionId ? { ...x, ...patch } : x)) };
  return a.kind === "motion" ? reanchor(next, a.playerId, before) : next;
}

export function deleteAction(doc: PlayDoc, actionId: string): PlayDoc {
  const a = doc.actions.find((x) => x.id === actionId);
  if (!a) return doc;
  const before = snapStart(doc, a.playerId);
  const next = { ...doc, actions: doc.actions.filter((x) => x.id !== actionId) };
  return a.kind === "motion" ? reanchor(next, a.playerId, before) : next;
}

/** Replace a player's routes and blocks with a template (or none). */
export function setAssignment(doc: PlayDoc, playerId: string, templateId: string | null): PlayDoc {
  const rest = { ...doc, actions: doc.actions.filter((a) => a.playerId !== playerId || a.kind === "motion") };
  const t = ROUTES.find((r) => r.id === templateId && r.kind !== "motion");
  if (!t) return rest;
  const a = actionFromTemplate(rest, playerId, t, snapStart(rest, playerId));
  return { ...rest, actions: [...rest.actions, a] };
}

/** Replace a player's motions with a template (or none); their routes move with the new snap position. */
export function setMotion(doc: PlayDoc, playerId: string, templateId: string | null): PlayDoc {
  const before = snapStart(doc, playerId);
  const p = doc.players.find((x) => x.id === playerId)!;
  let next: PlayDoc = { ...doc, actions: doc.actions.filter((a) => a.playerId !== playerId || a.kind !== "motion") };
  const t = ROUTES.find((r) => r.id === templateId && r.kind === "motion");
  if (t) {
    // A motion across the formation goes toward the middle: outside is the player's own side.
    const out = p.y < 0 ? -1 : 1;
    const a: PlayAction = { id: nextId(next, "a"), playerId, kind: "motion", points: routePoints(t, p, out as 1 | -1), speedMps: DEFAULT_SPEED_MPS.motion, delayS: 0 };
    const firstPost = next.actions.findIndex((x) => x.playerId === playerId);
    const actions = [...next.actions];
    actions.splice(firstPost === -1 ? actions.length : firstPost, 0, a);
    next = { ...next, actions };
  }
  return reanchor(next, playerId, before);
}

/** The route template a player's routes and blocks match exactly (to the centimetre), "custom" when drawn, null when none. */
export function assignmentOf(doc: PlayDoc, playerId: string): string | null {
  const post = doc.actions.filter((a) => a.playerId === playerId && a.kind !== "motion");
  if (post.length === 0) return null;
  if (post.length > 1) return "custom";
  const a = post[0]!;
  const start = actionStart(doc, a.id)!;
  const match = ROUTES.find((t) => t.kind === a.kind && t.kind !== "motion" && samePath(routePoints(t, start), a.points));
  return match?.id ?? "custom";
}

export function motionOf(doc: PlayDoc, playerId: string): string | null {
  const m = doc.actions.filter((a) => a.playerId === playerId && a.kind === "motion");
  if (m.length === 0) return null;
  if (m.length > 1) return "custom";
  const p = doc.players.find((x) => x.id === playerId)!;
  const t = ROUTES.find((r) => r.kind === "motion" && samePath(routePoints(r, p, p.y < 0 ? -1 : 1), m[0]!.points));
  return t?.id ?? "custom";
}

const samePath = (a: PlayPoint[], b: PlayPoint[]) => a.length === b.length && a.every((p, i) => Math.abs(p.x - b[i]!.x) < 0.011 && Math.abs(p.y - b[i]!.y) < 0.011);

export function routesFor(side: PlayPlayer["side"], kind?: "motion" | "post"): RouteTemplate[] {
  return ROUTES.filter((r) => r.side === side && (kind === undefined || (kind === "motion" ? r.kind === "motion" : r.kind !== "motion")));
}

export function addNote(doc: PlayDoc, at: PlayPoint, text: string): { doc: PlayDoc; id: string } {
  const id = nextId(doc, "n");
  return { doc: { ...doc, notesOnField: [...doc.notesOnField, { id, x: at.x, y: at.y, text }] }, id };
}

export function updateNote(doc: PlayDoc, id: string, patch: Partial<{ x: number; y: number; text: string }>): PlayDoc {
  return { ...doc, notesOnField: doc.notesOnField.map((n) => (n.id === id ? { ...n, ...patch } : n)) };
}

export function deleteNote(doc: PlayDoc, id: string): PlayDoc {
  return { ...doc, notesOnField: doc.notesOnField.filter((n) => n.id !== id) };
}

export function actionsOf(doc: PlayDoc, playerId: string): PlayAction[] {
  return motionsFirst(doc, playerId);
}

/* ---- display text (yards at the display edge) ---- */

const yd1 = (m: number) => {
  const v = Math.round((m / YARD_M) * 10) / 10;
  return Number.isInteger(v) ? String(v) : v.toFixed(1);
};

/** Depth from the line of scrimmage, on the player's own side. */
export function depthText(p: Pick<PlayPlayer, "side" | "x">): string {
  const d = p.side === "offense" ? -p.x : p.x;
  if (Math.abs(d) < 0.05) return "on the line";
  return d > 0 ? `${yd1(d)} yd off the line` : `${yd1(-d)} yd past the line`;
}

/** Split from the ball, toward the offense's left or right. */
export function splitText(y: number): string {
  if (Math.abs(y) < 0.05) return "over the ball";
  return `${yd1(Math.abs(y))} yd ${y < 0 ? "left" : "right"}`;
}

export const KIND_TEXT: Record<ActionKind, string> = { route: "Route", block: "Block", motion: "Motion" };

export function actionText(doc: PlayDoc, a: PlayAction): string {
  const t = a.kind === "motion" ? motionOf(doc, a.playerId) : assignmentOf(doc, a.playerId);
  const name = ROUTES.find((r) => r.id === t)?.name;
  return `${KIND_TEXT[a.kind]}${name ? ` (${name})` : ""}`;
}

/** Spoken description of a player and their plan, for screen readers and the play card table. */
export function playerSummary(doc: PlayDoc, p: PlayPlayer): string {
  const acts = actionsOf(doc, p.id);
  const plan = acts.length
    ? acts.map((a) => `${actionText(doc, a)} of ${yd1(pathLen(doc, a))} yd${a.delayS ? ` after ${a.delayS} s` : ""}`).join(", then ")
    : "no movement";
  return `${p.side === "offense" ? "Offense" : "Defense"} ${p.label}, ${depthText(p)}, ${splitText(p.y)}: ${plan}.`;
}

function pathLen(doc: PlayDoc, a: PlayAction): number {
  const s = actionStart(doc, a.id)!;
  let L = 0;
  let q = s;
  for (const p of a.points) {
    L += Math.hypot(p.x - q.x, p.y - q.y);
    q = p;
  }
  return L;
}

export const fmtPlayTime = (t: number) => `${t < 0 ? "−" : t > 0 ? "+" : ""}${Math.abs(t).toFixed(1)} s`;

/** Add a player on a free spot near the ball (3 yd behind the line for offense, 4 yd beyond it for defense). Null when the side is full. */
export function addPlayer(doc: PlayDoc, side: PlayPlayer["side"], label: string): { doc: PlayDoc; id: string } | null {
  if (doc.players.filter((p) => p.side === side).length >= 11) return null;
  const x = (side === "offense" ? -3 : 4) * YARD_M;
  let y = 0;
  for (let k = 0; k < 40; k++) {
    y = (k % 2 ? 1 : -1) * Math.ceil(k / 2) * 2 * YARD_M;
    if (!doc.players.some((p) => Math.hypot(p.x - x, p.y - y) < 1.5 * YARD_M)) break;
  }
  const id = nextId(doc, side === "offense" ? "o" : "d");
  return { doc: { ...doc, players: [...doc.players, { id, side, label, x, y }] }, id };
}

/** Where a new action of `kind` for a player starts: after their motions (motion), or after all their actions (route, block). */
export function drawStart(doc: PlayDoc, playerId: string, kind: ActionKind): PlayPoint {
  const acts = actionsOf(doc, playerId);
  const prior = kind === "motion" ? acts.filter((a) => a.kind === "motion") : acts;
  const last = prior[prior.length - 1];
  if (last) return last.points[last.points.length - 1]!;
  const p = doc.players.find((x) => x.id === playerId)!;
  return { x: p.x, y: p.y };
}

/* ---- work in progress in the Field view (P08-R01 #52, #58) ---- */

/** A path being drawn: its points start at the player's drawing start; `cursor` is where the keyboard would add the next point. */
export interface PathDraft {
  playerId: string;
  kind: ActionKind;
  points: PlayPoint[];
  cursor: PlayPoint;
}

const samePoint = (a: PlayPoint, b: PlayPoint) => Math.abs(a.x - b.x) < 0.011 && Math.abs(a.y - b.y) < 0.011;

/** A new path for a player, starting where their next action of `kind` would start. */
export function startDraft(doc: PlayDoc, playerId: string, kind: ActionKind): PathDraft {
  const s = drawStart(doc, playerId, kind);
  return { playerId, kind, points: [s], cursor: s };
}

/**
 * Whether a path being drawn still belongs to the play (#52): its player exists (an undo or a delete can
 * remove them, and a new player can later take the same id) and the path still starts where that player's
 * next action would. A draft that does not fit is cancelled, never committed to another player.
 */
export function draftFits(doc: PlayDoc, d: PathDraft): boolean {
  if (!doc.players.some((p) => p.id === d.playerId)) return false;
  const first = d.points[0];
  return !!first && samePoint(first, drawStart(doc, d.playerId, d.kind));
}

/** The action a draft adds, or null when it cannot be added (fewer than two points, or no longer fits the play). */
export function commitDraft(doc: PlayDoc, d: PathDraft): { doc: PlayDoc; id: string } | null {
  if (d.points.length < 2 || !draftFits(doc, d)) return null;
  return addAction(doc, d.playerId, d.kind, d.points.slice(1));
}

/** A point kept inside the play area. */
export function clampPoint(p: PlayPoint): PlayPoint {
  const L = PLAY_LIMITS;
  return { x: Math.min(L.maxX, Math.max(L.minX, p.x)), y: Math.max(-L.maxAbsY, Math.min(L.maxAbsY, p.y)) };
}

/**
 * A key pressed while a path is drawn (#58). Arrow keys move the cursor half a yard (5 yd with Shift) on the
 * field as drawn (→ downfield, ↓ the offense's right); Enter or Space adds the cursor as a point, or finishes
 * when the cursor is on the last point; Backspace removes the last point. The player never moves.
 */
export function draftKey(d: PathDraft, key: string, shift: boolean): { draft: PathDraft; finish?: boolean } | null {
  const step = (shift ? 5 : 0.5) * YARD_M;
  const dir = ({ ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] } as Record<string, [number, number]>)[key];
  if (dir) return { draft: { ...d, cursor: clampPoint({ x: d.cursor.x + dir[0] * step, y: d.cursor.y + dir[1] * step }) } };
  const last = d.points[d.points.length - 1]!;
  if (key === "Enter" || key === " ") {
    if (samePoint(d.cursor, last)) return { draft: d, finish: d.points.length > 1 };
    if (d.points.length > PLAY_LIMITS.pointsPerAction) return { draft: d, finish: true };
    return { draft: { ...d, points: [...d.points, d.cursor] } };
  }
  if (key === "Backspace" && d.points.length > 1) {
    const points = d.points.slice(0, -1);
    return { draft: { ...d, points, cursor: points[points.length - 1]! } };
  }
  return null;
}

/** Where a point is, from the ball: "3 yd past the line, 2 yd right". */
export function pointText(p: PlayPoint): string {
  const along = Math.abs(p.x) < 0.05 ? "on the line" : `${yd1(Math.abs(p.x))} yd ${p.x > 0 ? "past" : "behind"} the line`;
  return `${along}, ${splitText(p.y)}`;
}

/** The selection, without what is no longer in the play (after an undo, a delete or a reload). */
export function liveSelection<S extends { playerId?: string | null; actionId?: string | null; noteId?: string | null }>(doc: PlayDoc, s: S): S {
  const player = s.playerId && doc.players.some((p) => p.id === s.playerId) ? s.playerId : null;
  const action = s.actionId && doc.actions.some((a) => a.id === s.actionId && a.playerId === player) ? s.actionId : null;
  const note = s.noteId && doc.notesOnField.some((n) => n.id === s.noteId) ? s.noteId : null;
  if (player === (s.playerId ?? null) && action === (s.actionId ?? null) && note === (s.noteId ?? null)) return s;
  return { ...s, playerId: player, actionId: action, noteId: note };
}
