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

/** At most this many collections, and plays per collection. */
export const PLAYBOOK_LIMITS = { collections: 200, playsPerCollection: 300, collectionNameChars: 60, descriptionChars: 300 } as const;
