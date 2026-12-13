import { describe, expect, it } from "vitest";
import { MAX_SAMPLES_PER_BATCH, TELEMETRY_SCHEMA_ID, telemetryBatchSchema } from "./schema";
import contract from "../../../ios/KineticsCore/Tests/KineticsCoreTests/Fixtures/contract.json";
import batch from "../../../ios/KineticsCore/Tests/KineticsCoreTests/Fixtures/batch.json";
import claimInvite from "../../../ios/KineticsCore/Tests/KineticsCoreTests/Fixtures/claim-invite.json";
import claimSessionCode from "../../../ios/KineticsCore/Tests/KineticsCoreTests/Fixtures/claim-session-code.json";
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
});
