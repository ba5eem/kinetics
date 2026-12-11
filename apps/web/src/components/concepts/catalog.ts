/** The P02-M02 design concepts (plain module: usable from server and client components). */
export const CONCEPTS = [
  { id: "instrument", letter: "A", name: "Coaching instrument" },
  { id: "tactical", letter: "B", name: "Tactical board" },
  { id: "lab", letter: "C", name: "Session lab" },
] as const;
export type ConceptId = (typeof CONCEPTS)[number]["id"];
