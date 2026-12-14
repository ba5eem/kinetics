/*
 * P06-M03 / P08-R01 (#62): the play editor's undo history, as pure functions.
 *
 * One edit gesture is one undo step: changes that carry the same `group` key in a row (one drag, typing in
 * one field) replace each other. A group ends when the gesture ends (the field loses focus, the pointer is
 * released), on a save, on undo or redo, and when the document is replaced (loaded, discarded, a conflict
 * resolved): the next change always starts a new step, so undo after a save returns to what was saved.
 */

export const MAX_UNDO = 100;

export interface History<T> {
  past: T[];
  present: T;
  future: T[];
  /** The edit gesture the present belongs to; null when the next change starts a new undo step. */
  group: string | null;
}

/** A fresh history (a document loaded or replaced): nothing to undo or redo. */
export const startHistory = <T>(present: T): History<T> => ({ past: [], present, future: [], group: null });

/** Record a change. With the same `group` as the present's, it is part of the same undo step. */
export function record<T>(h: History<T>, next: T, group?: string): History<T> {
  if (next === h.present) return h;
  const merge = !!group && group === h.group;
  return { past: merge ? h.past : [...h.past.slice(-MAX_UNDO + 1), h.present], present: next, future: [], group: group ?? null };
}

/** End the current edit gesture: the next change is a new undo step. */
export const endGroup = <T>(h: History<T>): History<T> => (h.group === null ? h : { ...h, group: null });

export function undo<T>(h: History<T>): History<T> {
  if (!h.past.length) return endGroup(h);
  return { past: h.past.slice(0, -1), present: h.past[h.past.length - 1]!, future: [h.present, ...h.future], group: null };
}

export function redo<T>(h: History<T>): History<T> {
  if (!h.future.length) return endGroup(h);
  return { past: [...h.past, h.present], present: h.future[0]!, future: h.future.slice(1), group: null };
}

/** The present takes an equivalent form (the saved, normalised document): the steps before it stay, the gesture ends. */
export const replacePresent = <T>(h: History<T>, present: T): History<T> => ({ ...h, present, group: null });
