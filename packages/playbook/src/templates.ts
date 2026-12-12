import { YARD_M } from "@kinetics/field";
import { DEFAULT_SPEED_MPS, PLAY_SCHEMA, nextId, type ActionKind, type PlayAction, type PlayDoc, type PlayPlayer, type PlayPoint, type Side } from "./play";

/**
 * Starting templates (P06-M03): common formation alignments and route shapes.
 *
 * They are drawing aids, like the stencils of paper playbook tools: a coach starts
 * from one and moves players to their own alignment. Depths and splits are typical
 * diagram values written in yards, not rules, and route names follow common usage;
 * teams name and number routes differently.
 */

const yd = (v: number) => v * YARD_M;
type Spot = [label: string, xYd: number, yYd: number];

export interface FormationTemplate {
  id: string;
  name: string;
  side: Side;
  description: string;
  spots: Spot[];
}

// Offensive line: center over the ball, guards and tackles at about 1⅓ yd splits, just behind the line.
const OL: Spot[] = [
  ["LT", -1, -2.7],
  ["LG", -1, -1.35],
  ["C", -0.6, 0],
  ["RG", -1, 1.35],
  ["RT", -1, 2.7],
];

export const FORMATIONS: FormationTemplate[] = [
  {
    id: "gun-2x2",
    name: "Shotgun 2×2",
    side: "offense",
    description: "Two receivers each side, quarterback 5 yd deep, one back beside him.",
    spots: [...OL, ["QB", -5, 0], ["RB", -5, 1.3], ["X", -1, -17], ["H", -1.5, -9], ["Y", -1.5, 9], ["Z", -1, 17]],
  },
  {
    id: "gun-trips",
    name: "Shotgun trips right",
    side: "offense",
    description: "Three receivers to the right, one to the left.",
    spots: [...OL, ["QB", -5, 0], ["RB", -5, -1.3], ["X", -1, -17], ["H", -1.5, 7], ["Y", -1.5, 11], ["Z", -1, 17]],
  },
  {
    id: "i-form",
    name: "I formation",
    side: "offense",
    description: "Quarterback under center, fullback and tailback in line behind him, tight end right.",
    spots: [...OL, ["QB", -1.5, 0], ["FB", -4.5, 0], ["TB", -7, 0], ["Y", -1, 4.1], ["X", -1, -15], ["Z", -1.5, 13]],
  },
  {
    id: "singleback",
    name: "Singleback",
    side: "offense",
    description: "Quarterback under center, one back, a tight end and three receivers.",
    spots: [...OL, ["QB", -1.5, 0], ["RB", -6.5, 0], ["Y", -1, 4.1], ["X", -1, -15], ["H", -1.5, -8], ["Z", -1.5, 13]],
  },
  {
    id: "empty",
    name: "Empty",
    side: "offense",
    description: "No back: five receivers spread across the field.",
    spots: [...OL, ["QB", -5, 0], ["X", -1, -17], ["H", -1.5, -10], ["F", -1.5, -5], ["Y", -1.5, 9], ["Z", -1, 17]],
  },
  {
    id: "d-43",
    name: "4-3",
    side: "defense",
    description: "Four down linemen, three linebackers, two corners, two safeties.",
    spots: [
      ["E", 1, -3.6], ["T", 1, -1.2], ["T", 1, 1.2], ["E", 1, 3.6],
      ["W", 5, -4], ["M", 5, 0], ["S", 5, 4],
      ["CB", 7, -16], ["CB", 7, 16], ["FS", 12, -5], ["SS", 12, 5],
    ],
  },
  {
    id: "d-425",
    name: "Nickel 4-2-5",
    side: "defense",
    description: "Four down linemen, two linebackers and five defensive backs.",
    spots: [
      ["E", 1, -3.6], ["T", 1, -1.2], ["T", 1, 1.2], ["E", 1, 3.6],
      ["W", 5, -2], ["M", 5, 2],
      ["CB", 7, -16], ["N", 5, 9], ["CB", 7, 16], ["FS", 12, -6], ["SS", 12, 6],
    ],
  },
  {
    id: "d-34",
    name: "3-4",
    side: "defense",
    description: "Three down linemen, four linebackers, two corners, two safeties.",
    spots: [
      ["E", 1, -2.6], ["N", 1, 0], ["E", 1, 2.6],
      ["OL", 3, -6], ["IL", 5, -2], ["IL", 5, 2], ["OL", 3, 6],
      ["CB", 7, -16], ["CB", 7, 16], ["FS", 12, -5], ["SS", 12, 5],
    ],
  },
];

/** A blank play, optionally starting from a formation (offense) and a defensive front. */
export function newPlay(name: string, offense: string | null, defense: string | null = null): PlayDoc {
  const doc: PlayDoc = { schema: PLAY_SCHEMA, name, notes: "", formation: null, hash: "middle", players: [], actions: [], notesOnField: [] };
  const names: string[] = [];
  for (const id of [offense, defense]) {
    const f = FORMATIONS.find((x) => x.id === id);
    if (!f) continue;
    names.push(f.name);
    for (const [label, x, y] of f.spots) {
      const p: PlayPlayer = { id: nextId(doc, f.side === "offense" ? "o" : "d"), side: f.side, label, x: yd(x), y: yd(y) };
      doc.players.push(p);
    }
  }
  doc.formation = names.length ? names.join(" vs ") : null;
  return doc;
}

export interface RouteTemplate {
  id: string;
  name: string;
  kind: ActionKind;
  /** Who the template is drawn for. */
  side: Side;
  description: string;
  /** Points relative to the start, in yards: x along the play frame (+ downfield for the offense), y toward the player's own sideline ("outside"). */
  shape: [number, number][];
}

/**
 * Route shapes in yards. "Outside" is toward the sideline nearest the player
 * (from the ball's side of the field), "inside" toward the middle.
 */
export const ROUTES: RouteTemplate[] = [
  { id: "go", name: "Go", kind: "route", side: "offense", description: "Straight downfield.", shape: [[25, 0]] },
  { id: "hitch", name: "Hitch", kind: "route", side: "offense", description: "5 yd, turn back toward the ball.", shape: [[5, 0], [4, -0.5]] },
  { id: "slant", name: "Slant", kind: "route", side: "offense", description: "3 yd, then on a diagonal inside.", shape: [[3, 0], [10, -7]] },
  { id: "out", name: "Out", kind: "route", side: "offense", description: "10 yd, then square to the sideline.", shape: [[10, 0], [10, 8]] },
  { id: "in", name: "In", kind: "route", side: "offense", description: "12 yd, then square inside.", shape: [[12, 0], [12, -10]] },
  { id: "curl", name: "Curl", kind: "route", side: "offense", description: "12 yd, then back inside toward the ball.", shape: [[12, 0], [10, -1.5]] },
  { id: "post", name: "Post", kind: "route", side: "offense", description: "12 yd, then deep toward the middle.", shape: [[12, 0], [30, -10]] },
  { id: "corner", name: "Corner", kind: "route", side: "offense", description: "12 yd, then deep toward the sideline.", shape: [[12, 0], [25, 10]] },
  { id: "flat", name: "Flat", kind: "route", side: "offense", description: "Short and wide toward the sideline.", shape: [[2, 5], [3, 12]] },
  { id: "wheel", name: "Wheel", kind: "route", side: "offense", description: "Toward the sideline, then up it.", shape: [[1, 6], [20, 8]] },
  { id: "block", name: "Block", kind: "block", side: "offense", description: "Step forward and block.", shape: [[1.5, 0]] },
  { id: "pass-set", name: "Pass set", kind: "block", side: "offense", description: "Step back to protect.", shape: [[-1.5, 0]] },
  { id: "drop", name: "Drop", kind: "route", side: "defense", description: "Drop 7 yd into coverage.", shape: [[7, 0]] },
  { id: "rush", name: "Rush", kind: "route", side: "defense", description: "Rush toward the quarterback.", shape: [[-5, 0]] },
  { id: "motion-across", name: "Motion across", kind: "motion", side: "offense", description: "Before the snap, move inside across the formation.", shape: [[-0.5, -10]] },
];

/** The points of a route template drawn from `start` (play frame). `outsideSign` is +1 when outside is +y. */
export function routePoints(template: RouteTemplate, start: PlayPoint, outsideSign?: 1 | -1): PlayPoint[] {
  const out = outsideSign ?? (start.y < 0 ? -1 : 1);
  // x is in the play frame for both sides: a defensive rush is −x (toward the offense), a drop +x.
  return template.shape.map(([x, y]) => ({ x: start.x + yd(x), y: start.y + out * yd(y) }));
}

/** An action of `template` for a player, starting at `start` (their alignment or previous end). */
export function actionFromTemplate(doc: PlayDoc, playerId: string, template: RouteTemplate, start: PlayPoint): PlayAction {
  return {
    id: nextId(doc, "a"),
    playerId,
    kind: template.kind,
    points: routePoints(template, start),
    speedMps: DEFAULT_SPEED_MPS[template.kind],
    delayS: 0,
  };
}
