import { END_ZONE_M, FIELD_LENGTH_M, FIELD_WIDTH_M, YARD_M } from "@kinetics/field";
import type { P } from "./world";

/**
 * Field geometry for the football scenarios, in the platform's field frame
 * (metres; +x along the length from the left end line, +y across the width).
 * The offense in every scenario moves toward +x.
 */
export const yd = (n: number) => n * YARD_M;

/** Goal lines. */
export const GOAL_LEFT_X = END_ZONE_M;
export const GOAL_RIGHT_X = FIELD_LENGTH_M - END_ZONE_M;

/** NFHS hash marks: 53 ft 4 in (16.256 m) in from each sideline (docs/football-movement.md §1). */
export const HASH_INSET_M = (53 + 4 / 12) * 0.3048;
export const HASH_NEAR_Y = HASH_INSET_M;
export const HASH_FAR_Y = FIELD_WIDTH_M - HASH_INSET_M;
export const MIDDLE_Y = FIELD_WIDTH_M / 2;

/** The x of the yard line `n` yards from the offense's own goal line (offense moves toward +x). */
export const yardLineX = (n: number) => GOAL_LEFT_X + yd(n);

/** Where the ball is spotted for the next play: between the hashes. */
export const spotY = (y: number) => Math.min(HASH_FAR_Y, Math.max(HASH_NEAR_Y, y));

/**
 * A point relative to the ball, in yards: `back` behind the line of scrimmage
 * (positive = offense's backfield, negative = defense's side), `across` toward +y.
 */
export const rel = (ball: P, back: number, across: number): P => ({ x: ball.x - yd(back), y: ball.y + yd(across) });

/** Keep a point inside the field with a margin (metres). */
export const clampToField = (p: P, margin = 1): P => ({
  x: Math.min(FIELD_LENGTH_M - margin, Math.max(margin, p.x)),
  y: Math.min(FIELD_WIDTH_M - margin, Math.max(margin, p.y)),
});

/** The team area beside the near sideline (y < 0), where substitutes stand. Illustrative. */
export const benchSpot = (k: number): P => ({ x: FIELD_LENGTH_M / 2 - yd(12) + (k % 12) * yd(2), y: -3 - Math.floor(k / 12) * 1.5 });

export { FIELD_LENGTH_M, FIELD_WIDTH_M, YARD_M };
