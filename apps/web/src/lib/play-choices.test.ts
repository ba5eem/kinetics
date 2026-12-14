import { describe, expect, it } from "vitest";
import type { PlaySummary } from "@kinetics/playbook";
import { pagedFailed, pagedLoaded, pagedMore, pagedStart } from "./paged";
import { choicePrompt, chosenText, groupPlays } from "./play-choices";

const play = (id: string, collectionId: string, collectionName = collectionId): PlaySummary => ({
  id, collectionId, collectionName, name: `Play ${id}`, players: 22, version: 1, updatedAt: "2026-12-14T00:00:00Z",
});

describe("choosing a play from the whole playbook (audit #81)", () => {
  it("groups plays by collection in the order listed, across 51+ collections", () => {
    const plays = Array.from({ length: 60 }, (_, i) => play(`p${i}`, `c${Math.floor(i / 1)}`)).concat(play("late", "c59"));
    const groups = groupPlays(plays);
    expect(groups).toHaveLength(60);
    expect(groups.at(-1)!.plays.map((p) => p.id)).toEqual(["p59", "late"]);
  });

  it("tells loading, failure, an empty playbook and an empty search apart", () => {
    const start = pagedStart<PlaySummary>("");
    expect(choicePrompt(start)).toBe("Loading the playbook…");
    expect(choicePrompt(pagedFailed(start, "", "", "503"))).toBe("The playbook could not be loaded");
    expect(choicePrompt(pagedLoaded(start, "", "", { rows: [], next: null }))).toBe("The playbook has no plays yet");
    const search = pagedStart<PlaySummary>("doubles");
    expect(choicePrompt(pagedLoaded(search, "doubles", "", { rows: [], next: null }))).toBe("No play matches “doubles”");
    expect(choicePrompt(pagedLoaded(start, "", "", { rows: [play("a", "c")], next: null }))).toBe("Choose a play…");
  });

  it("a failed later page keeps the plays already loaded (partial failure is not 'empty')", () => {
    let s = pagedLoaded(pagedStart<PlaySummary>(""), "", "", { rows: [play("a", "c1"), play("b", "c2")], next: "n" });
    s = pagedFailed(pagedMore(s)!, "", "n", "500 Internal Server Error");
    expect(s.rows).toHaveLength(2);
    expect(choicePrompt(s)).toBe("Choose a play…");
    expect(s.error).toBe("500 Internal Server Error");
  });

  it("says when the chosen play is gone or could not be read", () => {
    expect(chosenText("missing", null)).toMatch(/no longer in the playbook/);
    expect(chosenText("error", "503 Service Unavailable")).toMatch(/could not be loaded \(503/);
    expect(chosenText("ready", null)).toBeNull();
    expect(chosenText("loading", null)).toBeNull();
  });
});
