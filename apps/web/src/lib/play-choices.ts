import type { PlaySummary } from "@kinetics/playbook";
import type { PagedList } from "./paged";

/**
 * Choosing a play from the whole playbook (audit #81), shared by Plays run and the Simulation Lab. The list comes
 * from `GET /v1/playbook/plays` (summaries, a page at a time, searchable); the chosen play is read on its own with
 * `GET /v1/playbook/plays/:id`, so a linked play is found wherever it is. Pure: unit-tested in play-choices.test.ts.
 */

export interface PlayGroup {
  collectionId: string;
  collectionName: string;
  plays: PlaySummary[];
}

/** Plays grouped by collection, in the order listed (the API orders by collection name, then play order). */
export function groupPlays(plays: readonly PlaySummary[]): PlayGroup[] {
  const out: PlayGroup[] = [];
  for (const p of plays) {
    const last = out.at(-1);
    if (last && last.collectionId === p.collectionId) last.plays.push(p);
    else out.push({ collectionId: p.collectionId, collectionName: p.collectionName, plays: [p] });
  }
  return out;
}

/**
 * The text of the empty choice: says whether the list is loading, failed, empty, or has nothing matching the
 * search, so an empty playbook is never confused with one that could not be read.
 */
export function choicePrompt(list: Pick<PagedList<PlaySummary>, "key" | "rows" | "pending" | "error">): string {
  if (list.rows === null) return list.error ? "The playbook could not be loaded" : "Loading the playbook…";
  if (list.rows.length === 0) return list.key ? `No play matches “${list.key}”` : "The playbook has no plays yet";
  return "Choose a play…";
}

/** The chosen play as read on its own: the states a screen tells apart. */
export type ChosenState = "none" | "loading" | "ready" | "missing" | "error";

/** What to say about the chosen play when it cannot be used. */
export function chosenText(state: ChosenState, error: string | null): string | null {
  if (state === "missing") return "This play is no longer in the playbook (it, or its collection, was deleted). Choose another play.";
  if (state === "error") return `The chosen play could not be loaded${error ? ` (${error})` : ""}. Try again, or choose another play.`;
  return null;
}
