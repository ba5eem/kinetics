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

  it("keeps movement apart from heart rate and states flags only when the metrics carry them (#20)", () => {
    const none = (movementSamples: number | null, hrSummaries: number | null) =>
      observationText(
        obs({
          rule: "data.none",
          evidence: [
            { key: "coverage", label: "", value: 0, unit: "fraction" },
            ...(movementSamples === null ? [] : [{ key: "movementSamples", label: "", value: movementSamples, unit: "count" }]),
            { key: "hrSummaries", label: "", value: hrSummaries, unit: "boolean" },
          ],
        }),
      );
    // Heart-rate-only session: movement unknown, heart rate available; never "every value is unknown".
    const hrOnly = none(0, 1);
    expect(hrOnly).toBe("No movement data arrived in this session. Distance, speed and the other movement values are unknown, not zero. Heart-rate values are available and shown separately.");
    expect(hrOnly).not.toMatch(/every value/i);
    expect(none(1, 0)).toBe("1 sample with a position or speed arrived, but no stretch of movement could be measured from it. Distance, speed and the other movement values are unknown, not zero.");
    expect(none(5, null)).toContain("5 samples with a position or speed arrived");
    expect(none(0, 0)).toBe("No movement data arrived in this session. Distance, speed and the other movement values are unknown, not zero.");
    const hr = (cov: number, summaries: number, flagged: number) =>
      observationText(
        obs({
          rule: "hr.partial",
          evidence: [
            { key: "hrCoverage", label: "", value: cov, unit: "fraction" },
            { key: "hrSummaries", label: "", value: summaries, unit: "boolean" },
            { key: "hrFlaggedPartial", label: "", value: flagged, unit: "boolean" },
          ],
        }),
      );
    expect(hr(0, 0, 0)).toBe("Heart rate for 0 % of the session: too few readings for a heart-rate mean or maximum, so they are unknown, not zero.");
    expect(hr(0, 0, 0)).not.toContain("PARTIAL");
    expect(hr(0.4, 1, 1)).toBe("Heart rate for 40 % of the session. Heart-rate summaries describe only the part with readings and are flagged PARTIAL.");
    // Descriptive, non-diagnostic wording.
    for (const t of [hrOnly, none(1, 0), hr(0, 0, 0), hr(0.4, 1, 1)]) expect(t).not.toMatch(/fatigue|tired|injur|risk|because|health/i);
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

  it("shows enough precision to distinguish values on opposite sides of a rule threshold (audit #22)", () => {
    expect(fmtEvidence({ value: 0.8975, unit: "fraction" })).toBe("89.75 %");
    expect(fmtEvidence({ value: 0.9, unit: "fraction" })).toBe("90 %");
    expect(fmtEvidence({ value: 4.99, unit: "Hz" })).toBe("4.99 Hz");
    expect(fmtEvidence({ value: 5, unit: "Hz" })).toBe("5.0 Hz");

    const partial = observationText(
      obs({
        rule: "data.partial",
        evidence: [
          { key: "coverage", label: "", value: 0.8975, unit: "fraction" },
          { key: "gaps", label: "", value: 1, unit: "count" },
          { key: "longestGap", label: "", value: 4.1, unit: "s" },
        ],
      }),
    );
    expect(partial).toContain("89.75 %");
    expect(partial).not.toContain("90 %");

    const lowRate = observationText(
      obs({
        rule: "data.low_rate",
        evidence: [{ key: "effectiveHz", label: "", value: 4.99, unit: "Hz" }],
      }),
    );
    expect(lowRate).toContain("4.99 Hz");
    expect(lowRate).not.toContain("5.0 Hz");
  });
});

