import { describe, expect, it } from "vitest";
import { RULES, type Observation } from "@kinetics/metrics";
import { DASH } from "./format";
import { NOT_CHECKED_TEXT, RULE_TEXT, fmtEvidence, fmtNotChecked, observationLinks, observationText } from "./observation-view";

const obs = (o: Partial<Observation> & Pick<Observation, "rule" | "evidence">): Observation => ({
  id: `${o.rule}/session/dev-1`,
  ruleVersion: "v1",
  kind: o.rule === "sprint.peak_decline" ? "performance" : "data",
  sessionId: "ses_1",
  window: { id: "session", kind: "session", label: null, from: "2026-12-12T10:00:00.000Z", to: "2026-12-12T11:00:00.000Z" },
  subject: { athleteId: "ath 1", deviceId: "dev-1", marker: "7", athleteLabel: "Synthetic WR (#7)" },
  ...o,
});

describe("observation text (P05-M04)", () => {
  it("formats evidence in display units", () => {
    expect(fmtEvidence({ value: 0.684, unit: "fraction" })).toBe("68 %");
    expect(fmtEvidence({ value: 125, unit: "s" })).toBe("2:05");
    expect(fmtEvidence({ value: 1, unit: "Hz" })).toBe("1.0 Hz");
    expect(fmtEvidence({ value: 8, unit: "m/s" })).toBe("17.9 mph");
    expect(fmtEvidence({ value: 1, unit: "boolean" })).toBe("yes");
    expect(fmtEvidence({ value: 4, unit: "count" })).toBe("4");
    expect(fmtEvidence({ value: null, unit: "fraction" })).toBe(DASH);
  });

  it("describes each rule's finding without a cause", () => {
    const decline = obs({
      rule: "sprint.peak_decline",
      window: { id: "d1", kind: "drill", label: "Gassers", from: "", to: "" },
      evidence: [
        { key: "earlier", label: "", value: 8, unit: "m/s" },
        { key: "later", label: "", value: 7.5, unit: "m/s" },
        { key: "dropShare", label: "", value: 0.0625, unit: "fraction" },
        { key: "reps", label: "", value: 6, unit: "count" },
      ],
    });
    expect(observationText(decline)).toBe("In the drill “Gassers”, the median peak speed of the later sprints was 6 % lower than that of the earlier ones (17.9 mph → 16.8 mph, 6 sprints).");
    const partial = (gaps: number) =>
      observationText(
        obs({
          rule: "data.partial",
          evidence: [
            { key: "coverage", label: "", value: 0.7, unit: "fraction" },
            { key: "gaps", label: "", value: gaps, unit: "count" },
            { key: "longestGap", label: "", value: 300, unit: "s" },
          ],
        }),
      );
    expect(partial(2)).toContain("70 % of the session (2 breaks, the longest 5:00)");
    expect(partial(0)).toContain("the missing time is at the start or the end");
    expect(observationText(obs({ rule: "data.none", evidence: [] }))).toContain("unknown, not zero");
    const group = obs({
      rule: "group.few_full",
      subject: null,
      evidence: [
        { key: "registered", label: "", value: 28, unit: "count" },
        { key: "full", label: "", value: 12, unit: "count" },
      ],
    });
    expect(observationText(group)).toContain("12 of 28 athletes");
    // No wording that suggests a cause or a diagnosis.
    for (const r of RULES) expect(`${RULE_TEXT[r.id].short} ${RULE_TEXT[r.id].when}`).not.toMatch(/fatigue|tired|injur|risk|because/i);
  });

  it("links an athlete's observation to their timeline and the window's metrics, and a group's to the team report", () => {
    const o = obs({ rule: "data.none", evidence: [] });
    expect(observationLinks(o, "dark").map((l) => l.href)).toEqual(["/athletes/ath%201?session=ses_1&window=session&theme=dark", "/sessions/ses_1/metrics?window=session&theme=dark", "/sessions/ses_1/replay?focus=dev-1&theme=dark"]);
    expect(observationLinks({ ...o, window: { ...o.window, id: "evt_9" } }, "light")[2]!.href).toBe("/sessions/ses_1/replay?drill=evt_9&focus=dev-1&theme=light");
    expect(observationLinks({ ...o, subject: null }, "light").map((l) => l.href)).toEqual(["/sessions/ses_1/metrics?window=session&theme=light", "/sessions/ses_1/team?theme=light"]);
  });

  it("explains what was not checked", () => {
    expect(fmtNotChecked([])).toBe("none");
    expect(fmtNotChecked([{ reason: "low_rate", count: 3 }])).toBe(`${NOT_CHECKED_TEXT.low_rate} (3)`);
  });
});
