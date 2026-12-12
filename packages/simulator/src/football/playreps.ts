import { YARD_M } from "@kinetics/field";
import { HASH_Y_M, playTiming, type PlayDoc, type PlayPlayer, type PlayPoint } from "@kinetics/playbook";
import { seededRandom } from "../motion";
import { physiologyFor } from "../physiology";
import { JOG_MPS, REACTION_S, WALK_MPS, physiqueFor } from "./params";
import type { Position } from "./plays";
import { clampToField, yardLineX } from "./geometry";
import { applyMember, castSlots } from "./team";
import { World, type Order, type P } from "./world";
import type { Scenario, ScenarioAthlete, ScenarioEvent, ScenarioOptions } from "./scenarios";

/*
 * P06-M04: SYNTHETIC reps of a play drawn in the playbook, for testing the comparison of planned and
 * recorded movement. Every drawn player is a synthetic athlete who lines up near their drawn spot and,
 * at the snap, runs their drawn actions with the movement model of docs/football-movement.md §2
 * (acceleration from rest, braking and turning limits, capped at the athlete's top speed).
 *
 * The differences from the drawing are made on purpose and are ASSUMPTIONS, not findings:
 *   - alignment: each athlete lines up within about ±0.4 m (SD) of the drawn spot in each direction;
 *   - start: offense 0–0.25 s after the snap, defense 0.3–0.5 s (the scenarios' reaction delay);
 *   - path: every drawn point is moved by about ±0.5 m (SD) in each direction;
 *   - speed: the planned speed, or 95 % of the athlete's top speed if lower; athletes accelerate
 *     from rest and slow into breaks, so they are later than the drawing's constant speed.
 * There is no ball, contact or defense reacting to the offense: nothing is decided in these reps.
 */

const gaussian = (r: () => number) => Math.sqrt(-2 * Math.log(1 - r())) * Math.cos(2 * Math.PI * r());

/** Simulator position of a drawn player, for their physique: from the label, or the alignment for the defense. */
export function positionOfDrawn(p: Pick<PlayPlayer, "side" | "label" | "x" | "y">): Position {
  const l = p.label.toUpperCase();
  if (p.side === "offense") {
    if (["LT", "LG", "C", "RG", "RT", "G", "T", "OL"].includes(l)) return "OL";
    if (l === "QB") return "QB";
    if (["RB", "TB", "HB"].includes(l)) return "RB";
    if (l === "FB") return "FB";
    if (["Y", "TE"].includes(l)) return "TE";
    return "WR";
  }
  if (p.x <= 2 * YARD_M) return "DL";
  if (Math.abs(p.y) >= 12 * YARD_M) return "CB";
  if (p.x >= 10 * YARD_M) return "S";
  return "LB";
}

export interface PlayRepsOptions extends ScenarioOptions {
  play: PlayDoc;
}

export function playReps(o: PlayRepsOptions): Scenario {
  const doc = o.play;
  if (doc.players.length === 0) throw new Error("the play has no players");
  const rand = seededRandom(o.seed * 7919 + 11);
  const timing = playTiming(doc);
  const positions = doc.players.map(positionOfDrawn);
  const members = o.cast ? castSlots(positions, o.cast) : positions.map(() => null);
  const seen = new Map<string, number>();
  const counts = new Map<string, number>(doc.players.map((p) => [p.label, doc.players.filter((q) => q.label === p.label).length]));
  const athletes: ScenarioAthlete[] = doc.players.map((p, i) => {
    const k = (seen.get(p.label) ?? 0) + 1;
    seen.set(p.label, k);
    const name = counts.get(p.label)! > 1 ? `${p.label} ${k}` : p.label;
    const m = members[i];
    const acts = doc.actions.filter((a) => a.playerId === p.id).length;
    const role = `${name}: ${acts ? `${acts} drawn action${acts > 1 ? "s" : ""}` : "stands (nothing drawn)"}`;
    return m
      ? { position: positions[i]!, label: m.name, role, number: m.number, side: p.side }
      : { position: positions[i]!, label: `Synthetic ${name} (${positions[i]})`, role, side: p.side, ...(o.cast ? { filler: true } : {}) };
  });
  const physiques = positions.map((p) => physiqueFor(p, rand));
  const prand = seededRandom(Math.floor(rand() * 2 ** 31) + 1);
  positions.forEach((p, i) => {
    physiques[i]!.physiology = physiologyFor(p === "OL" || p === "DL", prand);
    const m = members[i];
    if (m) physiques[i] = applyMember(physiques[i]!, m);
  });

  // The ball on the offense's own 35, on the drawn hash; the offense attacks toward +x.
  const ball: P = { x: yardLineX(35), y: HASH_Y_M[doc.hash] };
  const onField = (q: PlayPoint): P => clampToField({ x: ball.x + q.x, y: ball.y + q.y }, 0.5);
  const align = doc.players.map((p) => onField(p));
  const w = new World(align.map((at, i) => ({ at, phys: physiques[i]! })));
  const events: ScenarioEvent[] = [];
  const offense = doc.players.flatMap((p, i) => (p.side === "offense" ? [i] : []));
  const defense = doc.players.flatMap((p, i) => (p.side === "defense" ? [i] : []));
  const go = (to: P, speed: number, stop: boolean): Order => ({ kind: "go", to, speed, stop });
  w.run(5);
  while (w.t < o.durationS) {
    // Line up: walk back to about the drawn spot (jog if it is far), then stand.
    const spots = align.map((a) => clampToField({ x: a.x + gaussian(rand) * 0.4, y: a.y + gaussian(rand) * 0.4 }, 0.5));
    spots.forEach((s, i) => {
      const p = w.pos(i);
      w.order(i, go(s, Math.hypot(s.x - p.x, s.y - p.y) > 25 ? JOG_MPS : WALK_MPS, true));
    });
    w.settle(60);
    // Standing still before the snap (and before any motion): 3–5 s.
    const snapT = w.t + Math.max(0, -timing.startS) + 3 + 2 * rand();
    doc.players.forEach((p, i) => {
      const start = p.side === "offense" ? 0.25 * rand() : REACTION_S[0] + (REACTION_S[1] - REACTION_S[0]) * rand();
      const orders: Order[] = [];
      const mine = timing.actions.filter((a) => a.playerId === p.id);
      for (const a of mine) {
        const action = doc.actions.find((x) => x.id === a.actionId)!;
        const speed = Math.min(action.speedMps, 0.95 * physiques[i]!.vmax);
        // Motions start when drawn (before the snap); routes and blocks after the athlete's start.
        orders.push({ kind: "wait", until: snapT + a.startS + (a.kind === "motion" ? 0 : start) });
        action.points.forEach((q, k) => {
          const jit = { x: q.x + gaussian(rand) * 0.5, y: q.y + gaussian(rand) * 0.5 };
          orders.push(go(onField(jit), speed, k === action.points.length - 1));
        });
      }
      w.order(i, ...orders);
    });
    events.push({ t: snapT, kind: "snap", play: doc.name, ball, offense, defense });
    w.runUntil(() => w.t >= snapT + timing.endS + 2, 120);
    w.settle(15);
    // The huddle: 5–10 s before walking back to line up.
    w.run(5 + 5 * rand());
  }
  return { name: "play", athletes, physiques, world: w, events, bench: [] };
}
