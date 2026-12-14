import { FIELD_WIDTH_M, YARD_M } from "@kinetics/field";

/**
 * Digital playbook (P06-M03): the play document.
 *
 * A play is the coach's *intended* movement, not a measurement. Nothing in it is
 * derived from telemetry, and its speeds are planned values set by the coach.
 *
 * Play frame (metres, SI like the rest of Kinetics; yards only at the display edge):
 * - Origin: the ball, on the line of scrimmage.
 * - +x: downfield, the direction the offense attacks. Offense lines up at x < 0, defense at x > 0.
 * - +y: the offense's right. With the offense attacking toward +x of the field frame
 *   (left to right on screen), this is the field frame's +y (down on screen).
 * A play is therefore independent of where the ball is spotted; `placePoint` puts it on the field.
 */

export const PLAY_SCHEMA = "kinetics.play/1" as const;

export type Side = "offense" | "defense";
export type ActionKind = "route" | "block" | "motion";
export type Hash = "left" | "middle" | "right";

export interface PlayPoint {
  x: number;
  y: number;
}

export interface PlayPlayer {
  id: string;
  side: Side;
  /** What the diagram shows on the player: a position or letter, 1–3 characters (QB, X, LT, M…). */
  label: string;
  x: number;
  y: number;
}

/**
 * One movement of one player. It starts where the player is when it begins (their
 * alignment, or the end of their previous action) and runs through `points`.
 * A player's actions run one after another, in the order they appear in `actions`.
 * Motions happen before the snap and end at the snap; routes and blocks start at the snap.
 */
export interface PlayAction {
  id: string;
  playerId: string;
  kind: ActionKind;
  points: PlayPoint[];
  /** Planned speed along the path, m/s. Set by the coach; not a measurement. */
  speedMps: number;
  /** Planned wait before this action starts, s. */
  delayS: number;
}

export interface PlayNote {
  id: string;
  x: number;
  y: number;
  text: string;
}

export interface PlayDoc {
  schema: typeof PLAY_SCHEMA;
  name: string;
  /** Free text for the staff: the call, coaching points. */
  notes: string;
  /** Name of the formation template it started from, kept for reference only. */
  formation: string | null;
  /** Hash the ball is placed on when the play is drawn on the field. */
  hash: Hash;
  players: PlayPlayer[];
  actions: PlayAction[];
  notesOnField: PlayNote[];
}

/** Limits of a play document. The API refuses documents outside them. */
export const PLAY_LIMITS = {
  nameChars: 60,
  notesChars: 1000,
  labelChars: 3,
  noteChars: 80,
  playersPerSide: 11,
  actions: 60,
  pointsPerAction: 40,
  notesOnField: 20,
  /** Behind the line (x) and in front of it, metres: 25 yd back, 60 yd downfield. */
  minX: -25 * YARD_M,
  maxX: 60 * YARD_M,
  /** Across: the whole field width either side of the ball, so any hash works. */
  maxAbsY: FIELD_WIDTH_M,
  speedMps: [0.5, 12] as const,
  delayS: [0, 10] as const,
} as const;

/** Default planned speeds, m/s. They are starting values for the animation only, not typical or recommended speeds. */
export const DEFAULT_SPEED_MPS: Record<ActionKind, number> = { route: 6, block: 2, motion: 3 };

export const HASH_Y_M: Record<Hash, number> = {
  // High-school hash marks: 53 ft 4 in (16.26 m) in from each sideline.
  left: 16.26,
  middle: FIELD_WIDTH_M / 2,
  right: FIELD_WIDTH_M - 16.26,
};

/** A point of the play frame on the field frame, with the line of scrimmage at `losX` (field metres) and the ball on `hash`. */
export function placePoint(p: PlayPoint, losX: number, hash: Hash): PlayPoint {
  return { x: losX + p.x, y: HASH_Y_M[hash] + p.y };
}

/** Inverse of `placePoint`. */
export function unplacePoint(p: PlayPoint, losX: number, hash: Hash): PlayPoint {
  return { x: p.x - losX, y: p.y - HASH_Y_M[hash] };
}

const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

/** Coordinates are stored to the centimetre (`roundPlay`). */
const toCm = (v: number) => Math.round(v * 100) / 100;
/** A limit moved outward to the next whole centimetre (48.768 m → 48.77 m), so a stored, rounded boundary value stays valid. */
const cmOutward = (v: number) => (v >= 0 ? Math.ceil(v * 100 - 1e-6) : Math.floor(v * 100 + 1e-6)) / 100;

/**
 * Whether a coordinate is inside the play area **as it will be stored**: the value is rounded to the
 * centimetre first and compared with the limits taken outward to the centimetre. Validation and
 * storage therefore use the same boundary: any accepted value, once normalized, is accepted again,
 * and a second normalization changes nothing. The allowance is under one centimetre (it only
 * admits values that round onto the outward boundary); anything further out is still refused.
 */
export function inPlayArea(p: PlayPoint): boolean {
  const L = PLAY_LIMITS;
  const x = toCm(p.x);
  const y = toCm(p.y);
  return x >= cmOutward(L.minX) && x <= cmOutward(L.maxX) && Math.abs(y) <= cmOutward(L.maxAbsY);
}

const ID_RE = /^[A-Za-z0-9_-]{1,24}$/;

/** Every problem with a document, as short sentences; empty when it is valid. */
export function validatePlay(doc: unknown): string[] {
  const out: string[] = [];
  if (!doc || typeof doc !== "object") return ["The play is not an object."];
  const d = doc as Partial<PlayDoc>;
  const L = PLAY_LIMITS;
  if (d.schema !== PLAY_SCHEMA) out.push(`schema must be "${PLAY_SCHEMA}".`);
  if (typeof d.name !== "string" || d.name.trim().length < 1 || d.name.length > L.nameChars) out.push(`name must be 1–${L.nameChars} characters.`);
  if (typeof d.notes !== "string" || d.notes.length > L.notesChars) out.push(`notes must be at most ${L.notesChars} characters.`);
  if (!(d.formation === null || (typeof d.formation === "string" && d.formation.length <= 40))) out.push("formation must be null or at most 40 characters.");
  if (!(d.hash === "left" || d.hash === "middle" || d.hash === "right")) out.push("hash must be left, middle or right.");
  const point = (p: unknown, where: string) => {
    const q = p as PlayPoint;
    if (!q || !isNum(q.x) || !isNum(q.y)) return out.push(`${where}: x and y must be numbers.`);
    if (!inPlayArea(q)) out.push(`${where}: outside the play area.`);
  };
  const ids = new Set<string>();
  const players = Array.isArray(d.players) ? d.players : (out.push("players must be a list."), []);
  const perSide = { offense: 0, defense: 0 };
  players.forEach((p, i) => {
    const w = `players[${i}]`;
    if (!p || typeof p !== "object") return out.push(`${w}: not an object.`);
    if (typeof p.id !== "string" || !ID_RE.test(p.id)) out.push(`${w}: id must be 1–24 letters, digits, - or _.`);
    else if (ids.has(p.id)) out.push(`${w}: id ${p.id} is used twice.`);
    else ids.add(p.id);
    if (p.side !== "offense" && p.side !== "defense") out.push(`${w}: side must be offense or defense.`);
    else perSide[p.side]++;
    if (typeof p.label !== "string" || p.label.trim().length < 1 || p.label.length > L.labelChars) out.push(`${w}: label must be 1–${L.labelChars} characters.`);
    point(p, w);
  });
  if (perSide.offense > L.playersPerSide || perSide.defense > L.playersPerSide) out.push(`At most ${L.playersPerSide} players per side.`);
  const actions = Array.isArray(d.actions) ? d.actions : (out.push("actions must be a list."), []);
  if (actions.length > L.actions) out.push(`At most ${L.actions} actions.`);
  const actionIds = new Set<string>();
  const postSnap = new Set<string>();
  actions.forEach((a, i) => {
    const w = `actions[${i}]`;
    if (!a || typeof a !== "object") return out.push(`${w}: not an object.`);
    if (typeof a.id !== "string" || !ID_RE.test(a.id) || actionIds.has(a.id)) out.push(`${w}: id missing, invalid or used twice.`);
    else actionIds.add(a.id);
    if (!ids.has(a.playerId)) out.push(`${w}: playerId is not a player of this play.`);
    if (a.kind !== "route" && a.kind !== "block" && a.kind !== "motion") out.push(`${w}: kind must be route, block or motion.`);
    if (a.kind === "motion" && postSnap.has(a.playerId)) out.push(`${w}: a motion must come before the player's routes and blocks.`);
    if (a.kind !== "motion") postSnap.add(a.playerId);
    if (!Array.isArray(a.points) || a.points.length < 1 || a.points.length > L.pointsPerAction) out.push(`${w}: 1–${L.pointsPerAction} points.`);
    else a.points.forEach((p, j) => point(p, `${w}.points[${j}]`));
    if (!isNum(a.speedMps) || a.speedMps < L.speedMps[0] || a.speedMps > L.speedMps[1]) out.push(`${w}: planned speed must be ${L.speedMps[0]}–${L.speedMps[1]} m/s.`);
    if (!isNum(a.delayS) || a.delayS < L.delayS[0] || a.delayS > L.delayS[1]) out.push(`${w}: delay must be ${L.delayS[0]}–${L.delayS[1]} s.`);
  });
  const notes = Array.isArray(d.notesOnField) ? d.notesOnField : (out.push("notesOnField must be a list."), []);
  if (notes.length > L.notesOnField) out.push(`At most ${L.notesOnField} notes on the field.`);
  const noteIds = new Map<string, number>();
  notes.forEach((n, i) => {
    const w = `notesOnField[${i}]`;
    if (!n || typeof n !== "object") return out.push(`${w}: not an object.`);
    if (typeof n.id !== "string" || !ID_RE.test(n.id)) out.push(`${w}: invalid id.`);
    else if (noteIds.has(n.id)) out.push(`${w}: id ${n.id} is already used by notesOnField[${noteIds.get(n.id)}]; give each note its own id.`);
    else noteIds.set(n.id, i);
    if (typeof n.text !== "string" || n.text.trim().length < 1 || n.text.length > L.noteChars) out.push(`${w}: text must be 1–${L.noteChars} characters.`);
    point(n, w);
  });
  return out;
}

/** A new id not used by any player, action or note of the document. */
export function nextId(doc: PlayDoc, prefix: string): string {
  const used = new Set([...doc.players.map((p) => p.id), ...doc.actions.map((a) => a.id), ...doc.notesOnField.map((n) => n.id)]);
  for (let i = 1; ; i++) if (!used.has(`${prefix}${i}`)) return `${prefix}${i}`;
}

/**
 * Give every field note its own id. Documents saved before note ids were checked for uniqueness
 * may hold two notes with one id; the first keeps it and each later duplicate gets a new id
 * (`nextId`). Text and positions are never changed or dropped. Returns the same object when
 * nothing needed repair.
 */
export function repairNoteIds(doc: PlayDoc): PlayDoc {
  const seen = new Set<string>();
  let dup = false;
  for (const n of doc.notesOnField) {
    if (seen.has(n.id)) dup = true;
    seen.add(n.id);
  }
  if (!dup) return doc;
  const kept = new Set<string>();
  let out: PlayDoc = { ...doc, notesOnField: [] };
  for (const n of doc.notesOnField) {
    // Ids still to come are reserved too, so a repaired id never collides with a later note.
    const reserve: PlayDoc = { ...out, notesOnField: [...out.notesOnField, ...doc.notesOnField] };
    const id = kept.has(n.id) ? nextId(reserve, "n") : n.id;
    kept.add(id);
    out = { ...out, notesOnField: [...out.notesOnField, { ...n, id }] };
  }
  return out;
}

/** The play flipped left ↔ right (the same play run to the other side). */
export function mirrorPlay(doc: PlayDoc): PlayDoc {
  const f = <T extends PlayPoint>(p: T): T => ({ ...p, y: p.y === 0 ? 0 : -p.y });
  const hash: Hash = doc.hash === "left" ? "right" : doc.hash === "right" ? "left" : "middle";
  return {
    ...doc,
    hash,
    players: doc.players.map(f),
    actions: doc.actions.map((a) => ({ ...a, points: a.points.map(f) })),
    notesOnField: doc.notesOnField.map(f),
  };
}

/** Remove a player and everything they do. */
export function removePlayer(doc: PlayDoc, playerId: string): PlayDoc {
  return { ...doc, players: doc.players.filter((p) => p.id !== playerId), actions: doc.actions.filter((a) => a.playerId !== playerId) };
}

/** Round every coordinate to the centimetre (what is stored). */
export function roundPlay(doc: PlayDoc): PlayDoc {
  const r = toCm;
  const f = <T extends PlayPoint>(p: T): T => ({ ...p, x: r(p.x), y: r(p.y) });
  return {
    ...doc,
    players: doc.players.map(f),
    actions: doc.actions.map((a) => ({ ...a, points: a.points.map(f), speedMps: r(a.speedMps), delayS: r(a.delayS) })),
    notesOnField: doc.notesOnField.map(f),
  };
}

/** Only the known fields of a valid document (unknown keys dropped), rounded to the centimetre. Call after `validatePlay` returned no problems. */
export function normalizePlay(doc: PlayDoc): PlayDoc {
  return roundPlay({
    schema: PLAY_SCHEMA,
    name: doc.name.trim(),
    notes: doc.notes,
    formation: doc.formation,
    hash: doc.hash,
    players: doc.players.map((p) => ({ id: p.id, side: p.side, label: p.label.trim(), x: p.x, y: p.y })),
    actions: doc.actions.map((a) => ({
      id: a.id,
      playerId: a.playerId,
      kind: a.kind,
      points: a.points.map((q) => ({ x: q.x, y: q.y })),
      speedMps: a.speedMps,
      delayS: a.delayS,
    })),
    notesOnField: doc.notesOnField.map((n) => ({ id: n.id, x: n.x, y: n.y, text: n.text.trim() })),
  });
}
