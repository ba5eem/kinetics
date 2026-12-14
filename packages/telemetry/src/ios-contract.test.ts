import { describe, expect, it } from "vitest";
import { z } from "zod";
import { MAX_SAMPLES_PER_BATCH, TELEMETRY_SCHEMA_ID, sampleSchema, telemetryBatchSchema } from "./schema";
import contract from "../../../ios/KineticsCore/Tests/KineticsCoreTests/Fixtures/contract.json";
import batch from "../../../ios/KineticsCore/Tests/KineticsCoreTests/Fixtures/batch.json";
import claimInvite from "../../../ios/KineticsCore/Tests/KineticsCoreTests/Fixtures/claim-invite.json";
import claimSessionCode from "../../../ios/KineticsCore/Tests/KineticsCoreTests/Fixtures/claim-session-code.json";
import times from "../../../ios/KineticsCore/Tests/KineticsCoreTests/Fixtures/times.json";
import samples from "../../../ios/KineticsCore/Tests/KineticsCoreTests/Fixtures/samples.json";
import sources from "../../../ios/KineticsCore/Tests/KineticsCoreTests/Fixtures/sources.json";
import participants from "../../../ios/KineticsCore/Tests/KineticsCoreTests/Fixtures/participants.json";
import { claimSchema, CODE_ALPHABET, INVITE_CODE_LENGTH, SESSION_CODE_LENGTH, TRACKING_DISCLOSURE } from "./enrollment";

/**
 * The iPhone app's wire format (P08-M01, D-045). The Swift package's tests encode its models and compare them with
 * these fixtures; here the same fixtures go through the server's own schemas. A change on either side fails one of
 * the two suites. Swift tests: ios/KineticsCore/Tests/KineticsCoreTests/ContractTests.swift.
 */
const fixtures: Record<string, unknown> = { contract, batch, "claim-invite": claimInvite, "claim-session-code": claimSessionCode };
const fixture = (name: string): unknown => fixtures[name];

describe("iOS contract fixtures", () => {
  it("pin the same constants as the server", () => {
    expect(fixture("contract")).toMatchObject({
      telemetrySchemaID: TELEMETRY_SCHEMA_ID,
      maxSamplesPerBatch: MAX_SAMPLES_PER_BATCH,
      disclosureVersion: TRACKING_DISCLOSURE.version,
      codeAlphabet: CODE_ALPHABET,
      inviteLength: INVITE_CODE_LENGTH,
      sessionCodeLength: SESSION_CODE_LENGTH,
    });
  });

  // #212: the disclosure the app checks (and shows, from the lookup) is the server's, word for word, and names
  // every measurement the iPhone sends, battery included, and what a join request shares.
  it("pins the tracking disclosure the iPhone checks", () => {
    expect(contract.disclosure).toEqual(TRACKING_DISCLOSURE);
    const text = [TRACKING_DISCLOSURE.title, ...TRACKING_DISCLOSURE.items].join(" ").toLowerCase();
    for (const word of ["location", "accuracy", "speed", "heading", "heart rate", "battery", "asking to join"]) {
      expect(text).toContain(word);
    }
  });

  it("the app's telemetry batch is valid and keeps unknown values null", () => {
    const r = telemetryBatchSchema.safeParse(fixture("batch"));
    expect(r.success, JSON.stringify(r.error?.issues)).toBe(true);
    expect(r.data!.samples[1]).toMatchObject({ speed: null, heading: null, battery: null, hr: 142 });
  });

  it.each(["claim-invite", "claim-session-code"])("the app's %s is a valid claim", (name) => {
    const r = claimSchema.safeParse(fixture(name));
    expect(r.success, JSON.stringify(r.error?.issues)).toBe(true);
    expect(r.data!.device.clientKind).toBe("ios_app");
  });

  // #176: the Swift parser accepts exactly these strings; the server's schema must agree.
  it.each(times.valid)("accepts the wire time %s", (t) => {
    expect(z.iso.datetime({ offset: true }).safeParse(t).success).toBe(true);
    expect(sampleSchema.shape.t.safeParse(t).success).toBe(true);
  });
  it.each(times.invalid)("refuses the wire time %j", (t) => {
    expect(sampleSchema.shape.t.safeParse(t).success).toBe(false);
  });

  // #177, #179: sequence bounds and coordinate pairs, the same cases the Swift model decodes or refuses.
  it.each(Object.entries(samples.valid))("accepts the %s sample", (_, sample) => {
    const r = sampleSchema.safeParse(sample);
    expect(r.success, JSON.stringify(r.error?.issues)).toBe(true);
  });
  it.each(Object.entries(samples.invalid))("refuses the %s sample", (_, sample) => {
    expect(sampleSchema.safeParse(sample).success).toBe(false);
  });
  it("agrees on the sequence bounds", () => {
    expect(samples.valid.largestSafeSeq.seq).toBe(Number.MAX_SAFE_INTEGER);
    expect(samples.valid.geographic.seq).toBe(0);
    expect(samples.invalid.seqAboveSafe.seq).toBe(Number.MAX_SAFE_INTEGER + 1);
    expect(samples.invalid.negativeSeq.seq).toBe(-1);
  });

  // #184: the labels the Swift mapper emits (SampleSource.label) all pass the server's schema; the raw overlong
  // ones would not. zod 4.6 counts Unicode code points, so a label is measured the same way on both sides.
  const withSource = (hr: string | null) => ({ ...samples.valid.geographic, hr: hr === null ? null : 140, source: { position: "ios.corelocation", hr } });
  it.each(sources.cases.map((c) => [c.name, c.emitted] as const))("accepts the emitted %s heart-rate label", (_, emitted) => {
    const r = sampleSchema.safeParse(withSource(emitted));
    expect(r.success, JSON.stringify(r.error?.issues)).toBe(true);
    if (emitted !== null) expect([...emitted].length).toBeLessThanOrEqual(sources.maxLength);
  });
  it.each(sources.overlong.map((s) => [[...s].length, s] as const))("refuses an overlong label (%i code points)", (_, label) => {
    expect(sampleSchema.safeParse(withSource(label)).success).toBe(false);
  });
  it("pins the label limit at the boundary", () => {
    expect(sampleSchema.safeParse(withSource("a".repeat(sources.maxLength))).success).toBe(true);
    expect(sampleSchema.safeParse(withSource("a".repeat(sources.maxLength + 1))).success).toBe(false);
    // An astral character is one code point for the server (two UTF-16 units), as in Swift's unicodeScalars.
    expect(sampleSchema.safeParse(withSource("a".repeat(sources.maxLength - 1) + "\u{1F3C8}")).success).toBe(true);
  });

  // #219: the participant name and marker the iPhone checks before Continue (ParticipantFields) are exactly the
  // ones the claim schema accepts.
  const withParticipant = (label: string, marker: string) => ({ ...claimSessionCode, participant: { label, marker } });
  it.each(participants.valid.map((c) => [c.name, c] as const))("accepts the %s participant", (_, c) => {
    const r = claimSchema.safeParse(withParticipant(c.label, c.marker));
    expect(r.success, JSON.stringify(r.error?.issues)).toBe(true);
    expect(r.data!.participant).toEqual({ label: c.label.trim(), marker: c.marker.trim() });
  });
  it.each(participants.invalid.map((c) => [c.name, c] as const))("refuses the %s participant", (_, c) => {
    const r = claimSchema.safeParse(withParticipant(c.label, c.marker));
    expect(r.success).toBe(false);
    expect(r.error!.issues.map((i) => i.path.join("."))).toEqual([`participant.${c.field}`]);
    expect(r.error!.issues[0]!.code).toBe(c.problem === "blank" ? "too_small" : "too_big");
  });
});
