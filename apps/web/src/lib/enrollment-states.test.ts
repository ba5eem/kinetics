import { describe, expect, it } from "vitest";
import type { ConsentRecord } from "@kinetics/telemetry";
import { consentRecordedText, consentText, pollClosedMessage, rosterDeviceText } from "./enrollment";

/** P08-R01 audits #154, #156, #162: what the coach and the joining device are told. */
const record = (over: Partial<ConsentRecord>): ConsentRecord => ({
  id: "cns_1", athleteId: "ath_1", givenBy: "parent_guardian", method: "paper_form", givenOn: "2026-08-01", expiresOn: null, note: null,
  recordedBy: "Coach A", recordedAt: "2026-08-01T10:00:00.000Z", withdrawnAt: null, withdrawnBy: null, supersededAt: null, supersededBy: null,
  synthetic: false, current: true, endsAt: null, state: "current", ...over,
});

describe("consent states (audit #162)", () => {
  it("gives missing, scheduled, expired, withdrawn, replaced and current records distinct text", () => {
    const texts = [
      consentText(null),
      consentText(record({ state: "current", expiresOn: "2027-06-30" })),
      consentText(record({ state: "scheduled", current: false, givenOn: "2027-01-01" })),
      consentText(record({ state: "expired", current: false, expiresOn: "2026-09-30" })),
      consentText(record({ state: "withdrawn", current: false, withdrawnAt: "2026-10-02T08:00:00.000Z", withdrawnBy: "Coach B" })),
      consentText(record({ state: "superseded", current: false })),
    ];
    expect(texts.map((t) => t.text)).toEqual([
      "None on record",
      "Current · parent or guardian · paper form · since 2026-08-01 to 2027-06-30",
      "Scheduled: takes effect on 2027-01-01 until withdrawn · parent or guardian · paper form · not current yet",
      "Expired: last day was 2026-09-30 · parent or guardian · paper form",
      "Withdrawn on 2026-10-02 by Coach B · was 2026-08-01 until withdrawn",
      "Replaced by a newer record · was 2026-08-01 until withdrawn",
    ]);
    // Non-color indicators differ too.
    expect(new Set(texts.map((t) => t.code)).size).toBe(texts.length);
    // Only the current record reads as current.
    expect(texts.filter((t) => t.text.startsWith("Current"))).toHaveLength(1);
  });

  it("says right after recording whether the record is current, scheduled or already expired", () => {
    expect(consentRecordedText(record({ state: "current" }), "Ann #4")).toBe("Consent recorded for Ann #4: current, devices can be enrolled.");
    expect(consentRecordedText(record({ state: "scheduled", givenOn: "2027-01-01" }), "Ann #4")).toMatch(/scheduled, it takes effect on 2027-01-01\. Until then no device/);
    expect(consentRecordedText(record({ state: "expired", expiresOn: "2026-09-30" }), "Ann #4")).toMatch(/last day \(2026-09-30\) has passed: it is on record as expired/);
  });
});

describe("a removed device (audit #154)", () => {
  it("shows the device in use, or the removed one that a new invitation replaces", () => {
    expect(rosterDeviceText({ enrolledDeviceId: "dev_b", removedDeviceId: null })).toBe("dev_b");
    expect(rosterDeviceText({ enrolledDeviceId: null, removedDeviceId: "dev_a" })).toBe("dev_a (removed; invite again to replace it)");
    expect(rosterDeviceText({ enrolledDeviceId: null, removedDeviceId: null })).toBe("—");
  });
});

describe("a join that ends without a credential (audit #156)", () => {
  it("names the session's end, and keeps the other endings", () => {
    expect(pollClosedMessage({ status: "expired", reason: "session_ended" })).toMatch(/ended this session before your join was completed.*You do not need to wait/);
    expect(pollClosedMessage({ status: "expired" })).toMatch(/expired before it was completed/);
    expect(pollClosedMessage({ status: "expired" })).not.toMatch(/ended this session/);
    expect(pollClosedMessage({ status: "denied" })).toMatch(/did not approve/);
    expect(pollClosedMessage({ status: "cancelled" })).toMatch(/cancelled/);
    expect(pollClosedMessage({ status: "collected" })).toMatch(/already completed/);
  });
});
