/** P08-M02: the athlete-app design concepts (plain module: usable from server and client components). */
export const APP_CONCEPTS = [
  {
    id: "refined",
    letter: "A+",
    name: "Refined direction",
    idea: "The owner's choice (2026-12-13): A's guided steps, B's pass card for identity, joining, the receipt and the Lock Screen, and C's full-screen recording state; adds waiting for GPS.",
  },
  {
    id: "guided",
    letter: "A",
    name: "Guided steps",
    idea: "One question per screen with a numbered step bar; recording is a calm status screen with a large timer and a list of what is working.",
  },
  {
    id: "pass",
    letter: "B",
    name: "Session pass",
    idea: "The session is a pass card: one review screen holds who, where and what is shared; the same card shows the live state, and becomes a receipt at the end.",
  },
  {
    id: "glance",
    letter: "C",
    name: "Glance",
    idea: "Very large words for sunlight and arm's length; the disclosure as three short cards; recording is one full-screen state that changes as a whole.",
  },
] as const;
export type AppConceptId = (typeof APP_CONCEPTS)[number]["id"];
