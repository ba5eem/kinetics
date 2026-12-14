import { describe, expect, it } from "vitest";
import { SYNTHETIC_DEMO_FIELD } from "@kinetics/field";
import { validateTeam, type TeamMember } from "./football";
import { buildLabRoster, validateLabSpec, type LabRunSpec } from "./lab";
import { buildRoster, phantomAthleteId } from "./phantom";

/** Audit #272: synthetic athlete ids come from stable member ids or the run's lineage, never from position alone. */
const field = SYNTHETIC_DEMO_FIELD;
const spec = (o: Partial<LabRunSpec> = {}): LabRunSpec => ({
  scenario: "warmup", minutes: 1, athletes: null, seed: 7, team: null,
  device: { profile: "watch-gnss-hr", samplingHz: 1, packetLoss: null, latencyMs: null, failuresPerHour: null, missing: null, noiseM: null },
  failures: [], ...o,
});
const member = (id: string | undefined, number: number, name: string, position: TeamMember["position"]): TeamMember => ({
  ...(id ? { id } : {}), number, name, position, topSpeedMps: null, accelMps2: null, hrMaxBpm: null, hrRestBpm: null, vo2max: null,
});
const squad = (prefix: string) => [member(`${prefix}-qb`, 7, "QB", "QB"), member(`${prefix}-wr`, 11, "WR", "WR"), member(`${prefix}-te`, 84, "TE", "TE")];
const ids = (s: LabRunSpec) => buildLabRoster(s, field).roster.map((r) => r.athleteId);
const byLabel = (s: LabRunSpec) => new Map(buildLabRoster(s, field).roster.map((r) => [r.athleteLabel.replace(/ \(#\d+\)$/, ""), r.athleteId]));

describe("synthetic athlete identity (audit #272)", () => {
  it("names athletes by member id, else by position within a scope; without one as before", () => {
    expect(phantomAthleteId(0, "mbr_x", "lin_a")).toBe("syn-m-mbr_x");
    expect(phantomAthleteId(0, undefined, "lin_a")).toBe("syn-lin_a-01");
    expect(phantomAthleteId(11, undefined, undefined)).toBe("syn-athlete-12");
    expect(buildRoster(2, field, 1, "none").map((r) => r.athleteId)).toEqual(["syn-athlete-01", "syn-athlete-02"]);
  });

  it("two teams with the same numbers and positions give different athletes", () => {
    const east = ids(spec({ team: squad("east"), lineage: "lin_1" }));
    const west = ids(spec({ team: squad("west"), lineage: "lin_2" }));
    expect(east.filter((id) => west.includes(id))).toEqual([]);
  });

  it("a reordered or renamed member keeps their identity, and the run stays deterministic", () => {
    const team = squad("t");
    const before = byLabel(spec({ team, lineage: "lin_1" }));
    const edited = [team[2]!, { ...team[0]!, name: "QB renamed", number: 1 }, team[1]!];
    const after = byLabel(spec({ team: edited, lineage: "lin_9" }));
    expect(after.get("QB renamed")).toBe(before.get("QB"));
    expect(after.get("WR")).toBe(before.get("WR"));
    expect(after.get("TE")).toBe(before.get("TE"));
    // Same spec, same roster (ids, movement seeds and labels).
    const s = spec({ team, lineage: "lin_1" });
    expect(buildLabRoster(s, field).roster.map((r) => [r.athleteId, r.seed, r.athleteLabel])).toEqual(buildLabRoster(structuredClone(s), field).roster.map((r) => [r.athleteId, r.seed, r.athleteLabel]));
  });

  it("athletes without a member id are scoped to the lineage: unrelated runs differ, reproductions agree", () => {
    const a = ids(spec({ scenario: "conditioning", athletes: 4, lineage: "lin_a" }));
    const b = ids(spec({ scenario: "conditioning", athletes: 4, lineage: "lin_b" }));
    expect(a.filter((id) => b.includes(id))).toEqual([]);
    expect(ids(spec({ scenario: "conditioning", athletes: 4, lineage: "lin_a" }))).toEqual(a);
    // A team without ids (made before them): fillers and members alike follow the lineage.
    const legacy = ids(spec({ team: squad("x").map(({ id: _, ...m }) => m), lineage: "lin_a" }));
    expect(legacy.every((id) => id.startsWith("syn-lin_a-"))).toBe(true);
  });

  it("validates member ids and lineages", () => {
    expect(validateTeam([member("bad id", 1, "A", "QB")]).join()).toMatch(/id must be/);
    expect(validateTeam([member("same", 1, "A", "QB"), member("same", 2, "B", "WR")]).join()).toMatch(/member id same is used twice/);
    expect(validateLabSpec(spec({ lineage: "no spaces" })).join()).toMatch(/lineage/);
    expect(validateLabSpec(spec({ lineage: "lin_ok" }))).toEqual([]);
  });
});
