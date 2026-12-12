import { ROUTES, actionFromTemplate, newPlay, type PlayDoc } from "@kinetics/playbook";

/* For tests only (not exported from the package). */

/** A drawn play for the "play" scenario: gun 2×2 against a 4-3, four routes, a motion and a drop. */
export function testPlay(): PlayDoc {
  const doc = newPlay("Test play", "gun-2x2", "d-43");
  const add = (label: string, route: string) => {
    const p = doc.players.find((x) => x.label === label)!;
    doc.actions.push(actionFromTemplate(doc, p.id, ROUTES.find((r) => r.id === route)!, p));
  };
  add("H", "motion-across");
  add("X", "go");
  add("Z", "slant");
  add("Y", "out");
  add("RB", "flat");
  add("M", "drop");
  return doc;
}
