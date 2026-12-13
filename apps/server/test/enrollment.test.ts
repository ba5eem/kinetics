import { afterAll, beforeAll, describe, expect, it } from "vitest";
import pg from "pg";
import type { FastifyInstance } from "fastify";
import { SYNTHETIC_DEMO_FIELD, fieldToGeo } from "@kinetics/field";
import {
  TELEMETRY_SCHEMA_ID,
  TRACKING_DISCLOSURE,
  type ClaimedCredential,
  type CodeLookup,
  type CreatedEnrollment,
  type PendingClaim,
  type RosterEntry,
  type SeasonDetail,
  type SessionEnrollmentView,
} from "@kinetics/telemetry";
import { buildApp } from "../src/app";
import { newCode } from "../src/enrollment";
import { makeOrg, resetDb, TEST_AUTH, type Headers, type TestOrg } from "./helpers";

/** P07-M04: invitations, session codes with approval, consent records, disclosures, expiring and revocable device credentials. */
const url = process.env.TEST_DATABASE_URL ?? "postgres://kinetics:kinetics@localhost:5432/kinetics_test";

let pool: pg.Pool;
let app: FastifyInstance;
let org: TestOrg;
let other: TestOrg;
let seasonId = "";
let roster: RosterEntry[] = [];
let practice = "";
let devTest = "";

beforeAll(async () => {
  pool = new pg.Pool({ connectionString: url });
  await resetDb(pool);
  app = await buildApp({ pool, config: { WEB_ORIGIN: "http://localhost:3000", LOG_LEVEL: "silent" }, auth: TEST_AUTH, enrollment: { deviceCredentialHours: 2 } });
  org = await makeOrg(pool, "Riverside");
  other = await makeOrg(pool, "Hillcrest");
  const team = (await call("POST", "/v1/teams", org.coach, { name: "Varsity", synthetic: true })).json().id as string;
  seasonId = (await call("POST", `/v1/teams/${team}/seasons`, org.coach, { name: "Fall 2026", startsOn: "2026-08-10" })).json().id;
  await call("POST", `/v1/seasons/${seasonId}/roster/synthetic`, org.coach, { count: 4 });
  roster = ((await call("GET", `/v1/seasons/${seasonId}`, org.coach)).json() as SeasonDetail).roster;
  practice = (await call("POST", "/v1/sessions", org.coach, { name: "Tuesday practice", synthetic: true, field: SYNTHETIC_DEMO_FIELD, seasonId, kind: "practice" })).json().id;
  devTest = (await call("POST", "/v1/sessions", org.coach, {
    name: "Developer test", synthetic: false, purpose: "developer_test", adultDeveloperConsent: true, field: SYNTHETIC_DEMO_FIELD,
  })).json().id;
});

afterAll(async () => {
  await app?.close();
  await pool?.end();
});

const call = (method: "GET" | "POST" | "PUT" | "DELETE", u: string, headers: Headers, payload?: unknown) =>
  app.inject({ method, url: u, headers, ...(payload === undefined ? {} : { payload: payload as object }) });
const anon = (u: string, payload: unknown) => call("POST", u, {}, payload);

const PHONE = { clientKind: "browser", clientLabel: "iPhone · Safari", capabilities: { position: true, speed: true, heading: true, hr: false, battery: false }, expectedIntervalS: 1 };
const claimBody = (code: string, extra: Record<string, unknown> = {}) => ({
  code, identityConfirmed: true, disclosureVersion: TRACKING_DISCLOSURE.version, disclosureAcknowledged: true, device: PHONE, ...extra,
});
const send = (c: { sessionId: string; deviceId: string; credential: string }, synthetic: boolean, seq = 0) =>
  app.inject({
    method: "POST", url: "/v1/telemetry", headers: { authorization: `Bearer ${c.credential}` },
    payload: {
      schema: TELEMETRY_SCHEMA_ID, sessionId: c.sessionId, deviceId: c.deviceId,
      samples: [{ seq, t: new Date(Date.now() - 1000).toISOString(), ...fieldToGeo({ x: 40, y: 20 }, SYNTHETIC_DEMO_FIELD), hAcc: 4, synthetic }],
    },
  });
const view = async (sessionId: string) => (await call("GET", `/v1/sessions/${sessionId}/enrollment`, org.coach)).json() as SessionEnrollmentView;
const consent = (athleteId: string, headers = org.coach, body: Record<string, unknown> = {}) =>
  call("POST", `/v1/roster-athletes/${athleteId}/consents`, headers, { givenBy: "parent_guardian", method: "synthetic", givenOn: "2026-08-01", ...body });

describe("codes", () => {
  it("draws codes from the unambiguous alphabet without bias toward early letters", () => {
    const counts = new Map<string, number>();
    for (let i = 0; i < 2000; i++) for (const ch of newCode(8)) counts.set(ch, (counts.get(ch) ?? 0) + 1);
    expect([...counts.keys()].every((c) => "23456789ABCDEFGHJKMNPQRSTUVWXYZ".includes(c))).toBe(true);
    expect(counts.size).toBe(31);
    const expected = 16000 / 31;
    for (const n of counts.values()) expect(Math.abs(n - expected)).toBeLessThan(expected * 0.25);
  });
});

describe("consent records", () => {
  it("records, lists and checks consent; a synthetic athlete's consent is synthetic", async () => {
    const a = roster[0]!;
    expect((await consent(a.athleteId, org.coach, { method: "paper_form" })).json().error).toBe("synthetic_mismatch");
    expect((await consent(a.athleteId, org.coach, { givenOn: "2026-08-01", expiresOn: "2026-07-01" })).statusCode).toBe(400);
    expect((await consent(a.athleteId, org.viewer)).statusCode).toBe(403);
    expect((await consent(a.athleteId, other.coach)).statusCode).toBe(404);
    const r = await consent(a.athleteId);
    expect(r.statusCode).toBe(201);
    expect(r.json()).toMatchObject({ athleteId: a.athleteId, givenBy: "parent_guardian", method: "synthetic", synthetic: true, current: true, withdrawnAt: null });
    // A consent that has not started yet, or has expired, is not current.
    const future = await consent(roster[1]!.athleteId, org.coach, { givenOn: "2099-01-01" });
    expect(future.json().current).toBe(false);
    const list = (await call("GET", `/v1/roster-athletes/${a.athleteId}/consents`, org.coach)).json().consents;
    expect(list).toHaveLength(1);
    const v = await view(practice);
    expect(v.mode).toBe("roster");
    expect(v.roster.find((x) => x.athleteId === a.athleteId)!.consent!.current).toBe(true);
    expect(v.roster.find((x) => x.athleteId === roster[1]!.athleteId)!.consent).toBeNull();
  });
});

describe("invitations", () => {
  let created: CreatedEnrollment;

  it("invites one roster athlete with consent; refuses athletes without it, viewers and other organizations", async () => {
    expect((await call("POST", `/v1/sessions/${practice}/enrollments`, org.coach, { kind: "invite", athleteId: roster[1]!.athleteId })).json().error).toBe("consent_missing");
    expect((await call("POST", `/v1/sessions/${practice}/enrollments`, org.coach, { kind: "invite", participant: { label: "X", marker: "X" } })).json().error).toBe("use_the_roster");
    expect((await call("POST", `/v1/sessions/${practice}/enrollments`, org.viewer, { kind: "invite", athleteId: roster[0]!.athleteId })).statusCode).toBe(403);
    expect((await call("POST", `/v1/sessions/${practice}/enrollments`, other.coach, { kind: "invite", athleteId: roster[0]!.athleteId })).statusCode).toBe(404);
    expect((await call("POST", `/v1/sessions/${practice}/enrollments`, org.coach, { kind: "invite", athleteId: roster[0]!.athleteId, ttlMinutes: 7 })).statusCode).toBe(400);
    const r = await call("POST", `/v1/sessions/${practice}/enrollments`, org.coach, { kind: "invite", athleteId: roster[0]!.athleteId, ttlMinutes: 5 });
    expect(r.statusCode).toBe(201);
    created = r.json();
    expect(created.code).toMatch(/^[2-9A-HJKMNP-Z]{4}-[2-9A-HJKMNP-Z]{4}$/);
    expect(created.path).toBe(`/enroll#${created.code}`);
    expect(created.enrollment).toMatchObject({ kind: "invite", status: "open", athleteId: roster[0]!.athleteId });
    const ms = Date.parse(created.enrollment.expiresAt) - Date.now();
    expect(ms).toBeGreaterThan(4 * 60_000);
    expect(ms).toBeLessThanOrEqual(5 * 60_000 + 2000);
    // The code itself is never stored.
    const { rows } = await pool.query("SELECT code_hash FROM enrollment WHERE id = $1", [created.enrollment.id]);
    expect(rows[0].code_hash).toBeInstanceOf(Buffer);
    expect(JSON.stringify((await view(practice)).enrollments)).not.toContain(created.code.replace("-", ""));
  });

  it("shows the device who it is for and what will be shared, without an account", async () => {
    const r = await anon("/v1/enroll/lookup", { code: created.code.toLowerCase().replace("-", " ") });
    expect(r.statusCode).toBe(200);
    const l = r.json() as CodeLookup;
    expect(l).toMatchObject({ kind: "invite", organization: "Riverside", sessionName: "Tuesday practice", teamName: "Varsity", synthetic: true, mode: "roster" });
    expect(l.invitee).toEqual({ label: roster[0]!.displayName, marker: roster[0]!.jersey });
    expect(l.disclosure.version).toBe(TRACKING_DISCLOSURE.version);
    expect(l.choices).toEqual([]);
  });

  it("enrolls only after identity is confirmed and the current disclosure acknowledged", async () => {
    expect((await anon("/v1/enroll/claim", claimBody(created.code, { identityConfirmed: false }))).statusCode).toBe(400);
    expect((await anon("/v1/enroll/claim", claimBody(created.code, { disclosureAcknowledged: false }))).statusCode).toBe(400);
    expect((await anon("/v1/enroll/claim", claimBody(created.code, { disclosureVersion: "2020-01-01" }))).json().error).toBe("disclosure_changed");
    const r = await anon("/v1/enroll/claim", claimBody(created.code));
    expect(r.statusCode).toBe(201);
    const c = r.json() as ClaimedCredential;
    // Bound to the roster athlete and the device the roster assigns.
    expect(c).toMatchObject({ status: "enrolled", sessionId: practice, deviceId: roster[0]!.deviceId, label: roster[0]!.displayName, synthetic: true });
    expect(c.credential).toMatch(/^kd_/);
    const hours = (Date.parse(c.expiresAt) - Date.now()) / 3_600_000;
    expect(hours).toBeGreaterThan(1.9);
    expect(hours).toBeLessThanOrEqual(2);
    expect((await send(c, true)).statusCode).toBe(202);
    // Single use.
    expect((await anon("/v1/enroll/claim", claimBody(created.code))).json().error).toBe("code_used");
    expect((await anon("/v1/enroll/lookup", { code: created.code })).json().error).toBe("code_used");
    const v = await view(practice);
    const d = v.devices.find((x) => x.deviceId === c.deviceId)!;
    expect(d).toMatchObject({ method: "invite", clientKind: "browser", clientLabel: "iPhone · Safari", disclosureVersion: TRACKING_DISCLOSURE.version, credential: "active" });
    expect(d.identityConfirmedAt).not.toBeNull();
    expect(d.consentId).toBe(v.roster.find((x) => x.athleteId === roster[0]!.athleteId)!.consent!.id);
    expect(v.enrollments.find((e) => e.id === created.enrollment.id)!.status).toBe("used");
    // An athlete already in the session cannot be invited again.
    expect((await call("POST", `/v1/sessions/${practice}/enrollments`, org.coach, { kind: "invite", athleteId: roster[0]!.athleteId })).json().error).toBe("athlete_already_registered");
  });

  it("refuses revoked and expired codes; a revoked invitation cannot be claimed", async () => {
    await consent(roster[2]!.athleteId);
    const r = (await call("POST", `/v1/sessions/${practice}/enrollments`, org.coach, { kind: "invite", athleteId: roster[2]!.athleteId })).json() as CreatedEnrollment;
    expect((await call("POST", `/v1/enrollments/${r.enrollment.id}/revoke`, other.coach)).statusCode).toBe(404);
    expect((await call("POST", `/v1/enrollments/${r.enrollment.id}/revoke`, org.coach)).json().status).toBe("revoked");
    expect((await anon("/v1/enroll/claim", claimBody(r.code))).json().error).toBe("code_revoked");
    const x = (await call("POST", `/v1/sessions/${practice}/enrollments`, org.coach, { kind: "invite", athleteId: roster[2]!.athleteId })).json() as CreatedEnrollment;
    await pool.query("UPDATE enrollment SET expires_at = now() - interval '1 second' WHERE id = $1", [x.enrollment.id]);
    expect((await anon("/v1/enroll/lookup", { code: x.code })).json().error).toBe("code_expired");
    expect((await anon("/v1/enroll/claim", claimBody(x.code))).json().error).toBe("code_expired");
    expect((await anon("/v1/enroll/lookup", { code: "ZZZZ-ZZZZ" })).statusCode).toBe(404);
  });

  it("enrolls a named participant in an adult developer test only when they confirm it", async () => {
    expect((await call("POST", `/v1/sessions/${devTest}/enrollments`, org.coach, { kind: "invite", athleteId: roster[2]!.athleteId })).json().error).toBe("not_a_season_session");
    const r = (await call("POST", `/v1/sessions/${devTest}/enrollments`, org.coach, { kind: "invite", participant: { label: "Dev tester", marker: "D" } })).json() as CreatedEnrollment;
    const l = (await anon("/v1/enroll/lookup", { code: r.code })).json() as CodeLookup;
    expect(l).toMatchObject({ mode: "participants", synthetic: false, invitee: { label: "Dev tester", marker: "D" } });
    expect((await anon("/v1/enroll/claim", claimBody(r.code))).json().error).toBe("adult_self_test_required");
    const c = (await anon("/v1/enroll/claim", claimBody(r.code, { adultSelfTest: true }))).json() as ClaimedCredential;
    expect(c).toMatchObject({ status: "enrolled", label: "Dev tester", marker: "D", synthetic: false });
    expect((await send(c, false)).statusCode).toBe(202);
    // Their consent was given on the device and is recorded.
    const v = await view(devTest);
    const d = v.devices.find((x) => x.deviceId === c.deviceId)!;
    const { rows } = await pool.query("SELECT given_by, method, synthetic FROM consent_record WHERE id = $1", [d.consentId]);
    expect(rows[0]).toEqual({ given_by: "participant", method: "on_device", synthetic: false });
  });
});

describe("session codes", () => {
  let code = "";
  let pending: PendingClaim;

  it("lists only athletes with consent who are not yet enrolled; joins wait for the coach", async () => {
    const r = (await call("POST", `/v1/sessions/${practice}/enrollments`, org.coach, { kind: "session_code" })).json() as CreatedEnrollment;
    code = r.code;
    expect(code).toMatch(/^[2-9A-HJKMNP-Z]{3}-[2-9A-HJKMNP-Z]{3}$/);
    const l = (await anon("/v1/enroll/lookup", { code })).json() as CodeLookup;
    expect(l.kind).toBe("session_code");
    // roster[0] is enrolled, roster[1]'s consent starts in 2099, roster[3] has none: only roster[2].
    expect(l.choices.map((c) => c.athleteId)).toEqual([roster[2]!.athleteId]);
    expect((await anon("/v1/enroll/claim", claimBody(code, { athleteId: roster[1]!.athleteId }))).json().error).toBe("athlete_not_available");
    expect((await anon("/v1/enroll/claim", claimBody(code))).json().error).toBe("athlete_required");
    const p = await anon("/v1/enroll/claim", claimBody(code, { athleteId: roster[2]!.athleteId }));
    expect(p.statusCode).toBe(202);
    pending = p.json();
    expect(pending).toMatchObject({ status: "pending" });
    expect(pending.matchCode).toMatch(/^\d{4}$/);
    expect(pending.token).toMatch(/^kr_/);
    expect((await anon("/v1/enroll/poll", { token: pending.token })).json()).toMatchObject({ status: "pending", matchCode: pending.matchCode });
    expect((await anon("/v1/enroll/poll", { token: "kr_" + "x".repeat(43) })).statusCode).toBe(404);
    // The coach sees the request with the same match code; nothing is registered yet.
    const v = await view(practice);
    expect(v.requests.find((q) => q.id === pending.requestId)).toMatchObject({ status: "pending", matchCode: pending.matchCode, label: roster[2]!.displayName });
    expect(v.devices.some((d) => d.athleteId === roster[2]!.athleteId)).toBe(false);
  });

  it("issues the credential to the waiting device once after approval", async () => {
    expect((await call("POST", `/v1/sessions/${practice}/enrollment-requests/${pending.requestId}/approve`, org.viewer)).statusCode).toBe(403);
    expect((await call("POST", `/v1/sessions/${practice}/enrollment-requests/${pending.requestId}/approve`, other.coach)).statusCode).toBe(404);
    expect((await call("POST", `/v1/sessions/${devTest}/enrollment-requests/${pending.requestId}/approve`, org.coach)).statusCode).toBe(404);
    const a = await call("POST", `/v1/sessions/${practice}/enrollment-requests/${pending.requestId}/approve`, org.coach);
    expect(a.json().status).toBe("approved");
    expect((await call("POST", `/v1/sessions/${practice}/enrollment-requests/${pending.requestId}/approve`, org.coach)).json().error).toBe("request_approved");
    const c = (await anon("/v1/enroll/poll", { token: pending.token })).json() as ClaimedCredential;
    expect(c).toMatchObject({ status: "enrolled", label: roster[2]!.displayName });
    expect((await send(c, true)).statusCode).toBe(202);
    expect((await anon("/v1/enroll/poll", { token: pending.token })).json()).toEqual({ status: "collected" });
    const d = (await view(practice)).devices.find((x) => x.deviceId === c.deviceId)!;
    expect(d).toMatchObject({ method: "session_code", approvedBy: expect.stringContaining("token:"), credential: "active" });
  });

  it("a denied or expired join gets nothing; revoking the code refuses waiting joins", async () => {
    const dev = (await call("POST", `/v1/sessions/${devTest}/enrollments`, org.coach, { kind: "session_code", ttlMinutes: 60 })).json() as CreatedEnrollment;
    expect((await anon("/v1/enroll/claim", claimBody(dev.code, { adultSelfTest: true }))).json().error).toBe("participant_required");
    const p1 = (await anon("/v1/enroll/claim", claimBody(dev.code, { adultSelfTest: true, participant: { label: "Someone", marker: "S" } }))).json() as PendingClaim;
    expect((await call("POST", `/v1/sessions/${devTest}/enrollment-requests/${p1.requestId}/deny`, org.coach)).json().status).toBe("denied");
    expect((await anon("/v1/enroll/poll", { token: p1.token })).json()).toEqual({ status: "denied" });
    const p2 = (await anon("/v1/enroll/claim", claimBody(dev.code, { adultSelfTest: true, participant: { label: "Late", marker: "L" } }))).json() as PendingClaim;
    await pool.query("UPDATE enrollment_request SET expires_at = now() - interval '1 second' WHERE id = $1", [p2.requestId]);
    expect((await anon("/v1/enroll/poll", { token: p2.token })).json()).toEqual({ status: "expired" });
    expect((await call("POST", `/v1/sessions/${devTest}/enrollment-requests/${p2.requestId}/approve`, org.coach)).json().error).toBe("request_expired");
    const p3 = (await anon("/v1/enroll/claim", claimBody(dev.code, { adultSelfTest: true, participant: { label: "Third", marker: "T" } }))).json() as PendingClaim;
    await call("POST", `/v1/enrollments/${dev.enrollment.id}/revoke`, org.coach);
    expect((await anon("/v1/enroll/poll", { token: p3.token })).json()).toEqual({ status: "denied" });
  });
});

describe("credentials", () => {
  it("stop when the coach removes the device, when consent is withdrawn, when they expire and when the session ends", async () => {
    await consent(roster[3]!.athleteId);
    const inv = (n: number) => call("POST", `/v1/sessions/${practice}/enrollments`, org.coach, { kind: "invite", athleteId: roster[n]!.athleteId });
    const c3 = (await anon("/v1/enroll/claim", claimBody((await inv(3)).json().code))).json() as ClaimedCredential;
    expect((await send(c3, true)).statusCode).toBe(202);
    // Removed by the coach.
    expect((await call("POST", `/v1/sessions/${practice}/devices/${c3.deviceId}/revoke`, org.viewer)).statusCode).toBe(403);
    expect((await call("POST", `/v1/sessions/${practice}/devices/${c3.deviceId}/revoke`, other.coach)).statusCode).toBe(404);
    expect((await call("POST", `/v1/sessions/${practice}/devices/${c3.deviceId}/revoke`, org.coach)).json().revoked).toBe(1);
    expect((await send(c3, true, 1)).statusCode).toBe(401);
    expect((await view(practice)).devices.find((d) => d.deviceId === c3.deviceId)!.credential).toBe("revoked");

    // Consent withdrawn: the athlete's devices stop at once.
    const v = await view(practice);
    const a0 = v.roster.find((x) => x.athleteId === roster[0]!.athleteId)!;
    const dev0 = v.devices.find((d) => d.athleteId === roster[0]!.athleteId)!;
    const fresh = (await call("POST", `/v1/sessions/${practice}/devices/${dev0.deviceId}/credential`, org.coach)).json();
    expect(fresh.credentialExpiresAt).toBeTruthy();
    const c0 = { sessionId: practice, deviceId: dev0.deviceId, credential: fresh.credential as string };
    expect((await send(c0, true, 5)).statusCode).toBe(202);
    expect((await call("POST", `/v1/consents/${a0.consent!.id}/withdraw`, other.coach)).statusCode).toBe(404);
    const w = await call("POST", `/v1/consents/${a0.consent!.id}/withdraw`, org.coach);
    expect(w.json()).toMatchObject({ credentialsRevoked: 1, consent: { current: false } });
    expect((await send(c0, true, 6)).statusCode).toBe(401);
    expect((await view(practice)).roster.find((x) => x.athleteId === roster[0]!.athleteId)!.consent).toBeNull();

    // Expired.
    const roster2Device = (await view(practice)).devices.find((d) => d.athleteId === roster[2]!.athleteId)!;
    const c2 = (await call("POST", `/v1/sessions/${practice}/devices/${roster2Device.deviceId}/credential`, org.coach)).json();
    const cred2 = { sessionId: practice, deviceId: roster2Device.deviceId, credential: c2.credential as string };
    expect((await send(cred2, true, 10)).statusCode).toBe(202);
    await pool.query("UPDATE device_credential SET expires_at = now() - interval '1 second' WHERE session_id = $1 AND device_id = $2 AND revoked_at IS NULL", [practice, roster2Device.deviceId]);
    expect((await send(cred2, true, 11)).statusCode).toBe(401);
    expect((await view(practice)).devices.find((d) => d.deviceId === roster2Device.deviceId)!.credential).toBe("expired");

    // Session ended: no new codes, and open codes stop working.
    const open = (await call("POST", `/v1/sessions/${devTest}/enrollments`, org.coach, { kind: "invite", participant: { label: "After", marker: "A" } })).json() as CreatedEnrollment;
    await call("POST", `/v1/sessions/${devTest}/end`, org.coach);
    expect((await anon("/v1/enroll/lookup", { code: open.code })).json().error).toBe("session_ended");
    expect((await call("POST", `/v1/sessions/${devTest}/enrollments`, org.coach, { kind: "session_code" })).json().error).toBe("session_ended");
  });

  it("audits enrollment without codes, tokens or credentials", async () => {
    const { rows } = await pool.query<{ action: string; detail: unknown }>("SELECT action, detail FROM audit_event WHERE action LIKE 'enroll.%' OR action LIKE 'consent.%' OR action = 'device.revoke'");
    const actions = new Set(rows.map((r) => r.action));
    for (const a of ["enroll.invite", "enroll.session_code", "enroll.claim", "enroll.request", "enroll.approve", "enroll.deny", "enroll.collect", "enroll.revoke", "enroll.attempt", "consent.record", "consent.withdraw", "device.revoke"]) {
      expect(actions.has(a), a).toBe(true);
    }
    const text = JSON.stringify(rows);
    expect(text).not.toMatch(/kd_|kr_|[2-9A-HJKMNP-Z]{4}-[2-9A-HJKMNP-Z]{4}/);
  });
});

describe("rate limit", () => {
  it("refuses codes for the rest of the window after too many failed attempts", async () => {
    const limited = await buildApp({ pool, config: { WEB_ORIGIN: "http://localhost:3000", LOG_LEVEL: "silent" }, auth: TEST_AUTH, enrollment: { attempts: { max: 5, windowS: 600 } } });
    try {
      await pool.query("DELETE FROM audit_event WHERE action = 'enroll.attempt'");
      const r = (await call("POST", `/v1/sessions/${practice}/enrollments`, org.coach, { kind: "session_code" })).json() as CreatedEnrollment;
      const look = (code: string) => limited.inject({ method: "POST", url: "/v1/enroll/lookup", payload: { code } });
      for (let i = 0; i < 5; i++) expect((await look(`2222-22${i + 2}2`)).statusCode).toBe(404);
      const blocked = await look(r.code);
      expect(blocked.statusCode).toBe(429);
      expect(blocked.headers["retry-after"]).toBe("600");
      // A good code does not count; the limit lifts when the window passes.
      await pool.query("UPDATE audit_event SET at = at - interval '11 minutes' WHERE action = 'enroll.attempt'");
      expect((await look(r.code)).statusCode).toBe(200);
    } finally {
      await limited.close();
    }
  });
});
