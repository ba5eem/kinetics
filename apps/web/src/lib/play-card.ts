import { FIELD_WIDTH_M, YARD_M } from "@kinetics/field";
import { HASH_Y_M, actionStart, type PlayDoc } from "@kinetics/playbook";

/*
 * P06-M03 play card geometry and print layout (#56, #57).
 *
 * Card coordinates (metres): the ball at (0, 0); x across the field, + toward the
 * offense's right; y up the page is −downfield (so the offense attacks up). The
 * same mapping as the diagram's projector: card = { x: play.y, y: −play.x }.
 */

export interface CardBox {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** Room left around the plan for markers, arrow heads and note keys. */
export const CARD_PAD_M = 2 * YARD_M;

/**
 * The card's view: at least 40 yd across centred on the ball and 9 yd behind to 22 yd
 * beyond the line, grown to hold every player, every point of every movement and every
 * field note, with padding. A Post from 1 yd off the line ends 29 yd downfield: the card
 * grows to hold it instead of cutting it off (#56). Scale and orientation do not change:
 * the drawing keeps 1 m = 1 unit, so the printed card only gets taller or wider.
 */
export function cardViewFor(doc: PlayDoc, halfWidthYd = 20, behindYd = 9, aheadYd = 22): CardBox {
  let x0 = -halfWidthYd * YARD_M;
  let x1 = halfWidthYd * YARD_M;
  let y0 = -aheadYd * YARD_M;
  let y1 = behindYd * YARD_M;
  const take = (p: { x: number; y: number }) => {
    const cx = p.y;
    const cy = -p.x;
    x0 = Math.min(x0, cx - CARD_PAD_M);
    x1 = Math.max(x1, cx + CARD_PAD_M);
    y0 = Math.min(y0, cy - CARD_PAD_M);
    y1 = Math.max(y1, cy + CARD_PAD_M);
  };
  doc.players.forEach(take);
  for (const a of doc.actions) {
    const s = actionStart(doc, a.id);
    if (s) take(s);
    a.points.forEach(take);
  }
  doc.notesOnField.forEach(take);
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

/**
 * Where the field's hash marks and sidelines are on the card, across the field from the
 * ball (#56). The ball is on the chosen hash: on the left hash the left hash line runs
 * through the ball and the right one is 16.25 m to its right; in the middle they are
 * 8.13 m either side. Flipping the play flips the hash too, so the marks mirror with it.
 */
export function cardGuides(hash: PlayDoc["hash"]): { hashes: [number, number]; sidelines: [number, number] } {
  const at = HASH_Y_M[hash];
  return { hashes: [HASH_Y_M.left - at, HASH_Y_M.right - at], sidelines: [-at, FIELD_WIDTH_M - at] };
}

/** Yard lines every 5 yd from the line of scrimmage inside the view (the line itself is drawn apart). */
export function cardYardLines(view: CardBox): number[] {
  const out: number[] = [];
  const first = Math.ceil(-(view.y + view.h) / YARD_M / 5) * 5;
  for (let yd = first; -yd * YARD_M >= view.y; yd += 5) if (yd !== 0) out.push(yd);
  return out;
}

/*
 * Print layout (#57). A Letter page in portrait holds the card (header, the drawing at
 * most PRINT_DIAGRAM_IN tall, the key line and the field-note legend) and some lines of
 * coaching notes. The estimate below is deliberately conservative: when the coaching
 * notes may not fit under the card, they start on a second page, and the card says so.
 */

/** Printed drawing height limit (CSS `max-height`, inches); globals.css uses the same number. */
export const PRINT_DIAGRAM_IN = 5.5;
/** Lines left on the first page under a card of the largest drawing, at the printed text size. */
export const PRINT_LINES_FIRST_PAGE = 14;
/** Characters on one printed line of notes (about 7.5 in of 10 pt text). */
export const PRINT_LINE_CHARS = 90;

const linesOf = (text: string) => text.split("\n").reduce((n, line) => n + Math.max(1, Math.ceil(line.length / PRINT_LINE_CHARS)), 0);

export interface PrintLayout {
  /** Printed lines of the field-note legend (one note per line or more). */
  legendLines: number;
  /** Printed lines of the coaching notes (0 without notes). */
  notesLines: number;
  /** The coaching notes start on a second page. */
  notesOnNextPage: boolean;
}

export function printLayout(doc: PlayDoc): PrintLayout {
  const legendLines = doc.notesOnField.reduce((n, note, i) => n + linesOf(`${i + 1}. ${note.text}`), 0);
  const notes = doc.notes.trim();
  const notesLines = notes ? linesOf(doc.notes.trimEnd()) + 1 : 0;
  return { legendLines, notesLines, notesOnNextPage: notesLines > 0 && legendLines + notesLines > PRINT_LINES_FIRST_PAGE };
}

/** What the Print button says it prints: true to the layout above. */
export function printTip(doc: PlayDoc): string {
  return printLayout(doc).notesOnNextPage
    ? "Print the play card, black on white: the card on one page; these coaching notes are long, so they continue on the next page"
    : "Print the play card, black on white, on one page";
}
