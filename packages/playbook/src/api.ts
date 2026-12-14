import type { PlayDoc } from "./play";

/** Playbook API shapes (P06-M03, `GET/POST/PUT/DELETE /v1/playbook…`). */

export interface PlayCollection {
  id: string;
  name: string;
  description: string;
  playCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface StoredPlay {
  id: string;
  collectionId: string;
  position: number;
  version: number;
  document: PlayDoc;
  createdAt: string;
  updatedAt: string;
}

export interface CollectionResponse {
  collection: PlayCollection;
  plays: StoredPlay[];
}

/**
 * One play, without its drawing, for choosing a play (audit #81: `GET /v1/playbook/plays?q=&after=&limit=`). The
 * whole playbook (up to 200 collections of 300 plays) can be listed page by page (collections most recently changed
 * first, then the play order) and searched by play or collection name, without loading every collection's
 * documents; the chosen play is then read on its own.
 */
export interface PlaySummary {
  id: string;
  collectionId: string;
  collectionName: string;
  name: string;
  /** Drawn players (offense and defense). */
  players: number;
  version: number;
  updatedAt: string;
}

export interface PlaySummaryPage {
  plays: PlaySummary[];
  /** Pass as `after` for the next page; null on the last page. */
  next: string | null;
}

/** At most this many collections, and plays per collection. */
export const PLAYBOOK_LIMITS = { collections: 200, playsPerCollection: 300, collectionNameChars: 60, descriptionChars: 300, summaryPage: 200, summaryPageMax: 500 } as const;
