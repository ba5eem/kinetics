/** The design previews (plain module: usable from server and client components). */
export const CONCEPTS = [
  { id: "instrument", letter: "A", name: "Coaching instrument", label: "CONCEPT A · COACHING INSTRUMENT · PREVIEW" },
  { id: "tactical", letter: "B", name: "Tactical board", label: "CONCEPT B · TACTICAL BOARD · PREVIEW" },
  { id: "lab", letter: "C", name: "Session lab", label: "CONCEPT C · SESSION LAB · PREVIEW" },
  /** P02-M03: the owner's selection (A + B), refined. */
  { id: "live", letter: "A+B", name: "Refined live session", label: "A+B REFINED · PREVIEW" },
] as const;
export type ConceptId = (typeof CONCEPTS)[number]["id"];
