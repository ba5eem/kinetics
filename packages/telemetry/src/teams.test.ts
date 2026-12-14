import { describe, expect, it } from "vitest";
import { createSessionSchema } from "./schema";
import { addRosterSchema, createSubstitutionSchema, createTeamSchema, seasonSchema } from "./teams";

describe("P07-M02 team schemas", () => {
  it("accepts school-controlled identifiers and refuses email addresses", () => {
    expect(addRosterSchema.parse({ schoolRef: " S-1001 ", displayName: "A" })).toMatchObject({ schoolRef: "S-1001", jersey: null, positions: [], deviceId: null });
    for (const bad of ["a@b.org", "", "-x", "a b", "x".repeat(33)]) expect(addRosterSchema.safeParse({ schoolRef: bad, displayName: "A" }).success, bad).toBe(false);
  });

  it("stores positions upper-case, at most four, without repeats; jersey is 1–3 digits", () => {
    expect(addRosterSchema.parse({ schoolRef: "s1", displayName: "A", positions: ["qb", "p"], jersey: "0" })).toMatchObject({ positions: ["QB", "P"], jersey: "0" });
    expect(addRosterSchema.safeParse({ schoolRef: "s1", displayName: "A", positions: ["QB", "qb"] }).success).toBe(false);
    expect(addRosterSchema.safeParse({ schoolRef: "s1", displayName: "A", positions: ["A", "B", "C", "D", "E"] }).success).toBe(false);
    expect(addRosterSchema.safeParse({ schoolRef: "s1", displayName: "A", jersey: "1000" }).success).toBe(false);
    expect(addRosterSchema.safeParse({ schoolRef: "s1", displayName: "A", jersey: "7a" }).success).toBe(false);
  });

  it("only synthetic teams until real student data is authorized", () => {
    expect(createTeamSchema.safeParse({ name: "V", synthetic: false }).success).toBe(false);
    expect(createTeamSchema.parse({ name: "V", synthetic: true })).toEqual({ name: "V", level: null, synthetic: true });
  });

  it("validates season dates and substitutions", () => {
    expect(seasonSchema.safeParse({ name: "F", startsOn: "2026-08-10", endsOn: "2026-08-09" }).success).toBe(false);
    expect(seasonSchema.parse({ name: "F", startsOn: "2026-08-10" }).endsOn).toBeNull();
    expect(createSubstitutionSchema.safeParse({}).success).toBe(false);
    expect(createSubstitutionSchema.safeParse({ inAthleteId: "a", outAthleteId: "a" }).success).toBe(false);
    expect(createSubstitutionSchema.parse({ outAthleteId: "a" })).toEqual({ inAthleteId: null, outAthleteId: "a" });
  });

  it("a season's session is a practice or game; only games have opponents", () => {
    const base = { name: "S", synthetic: true, field: { originLat: 0, originLon: 0, bearingDeg: 0 } };
    expect(createSessionSchema.parse(base)).toMatchObject({ kind: "other", seasonId: null, opponent: null });
    expect(createSessionSchema.safeParse({ ...base, seasonId: "sea_1" }).success).toBe(false);
    expect(createSessionSchema.safeParse({ ...base, kind: "practice", opponent: "X" }).success).toBe(false);
    expect(createSessionSchema.parse({ ...base, kind: "game", seasonId: "sea_1", opponent: "X" })).toMatchObject({ kind: "game", opponent: "X" });
  });

  it("every kind and season combination (audit #118)", () => {
    const base = { name: "S", synthetic: true, field: { originLat: 0, originLon: 0, bearingDeg: 0 } };
    const ok = (kind: string, seasonId: string | null) => createSessionSchema.safeParse({ ...base, kind, seasonId }).success;
    expect([ok("other", null), ok("other", "sea_1")]).toEqual([true, false]);
    expect([ok("practice", null), ok("practice", "sea_1")]).toEqual([false, true]);
    expect([ok("game", null), ok("game", "sea_1")]).toEqual([false, true]);
    const r = createSessionSchema.safeParse({ ...base, kind: "game" });
    expect(r.success ? null : r.error.issues.map((i) => i.message)).toContain("a practice or game needs a season");
  });
});
