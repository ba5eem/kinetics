import { afterAll, beforeAll, describe, expect, it } from "vitest";
import pg from "pg";
import type { FastifyInstance } from "fastify";
import { SYNTHETIC_DEMO_FIELD, fieldToGeo } from "@kinetics/field";
import {
  TELEMETRY_SCHEMA_ID,
  TRACKING_DISCLOSURE,
  type ClaimedCredential,
  type ConsentRecord,
  type EnrollmentRequest,
  type CodeLookup,
  type CreatedEnrollment,
  type PendingClaim,
  type RosterEntry,
  type SeasonDetail,
  type SessionEnrollmentView,
} from "@kinetics/telemetry";
import { buildApp } from "../src/app";
import { newCode } from "../src/enrollment";
import { failAudit, makeOrg, resetDb, TEST_AUTH, type Headers, type TestOrg } from "./helpers";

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

  it("the coach's view carries school ID and positions to tell same-name athletes apart; the device's list never does (#159)", async () => {
    const v = await view(practice);
    const entry = v.roster.find((a) => a.athleteId === roster[2]!.athleteId)!;
    expect(entry).toMatchObject({ schoolRef: roster[2]!.schoolRef, positions: roster[2]!.positions, jersey: roster[2]!.jersey });
    const l = (await anon("/v1/enroll/lookup", { code })).json() as CodeLookup;
    expect(l.choices).toEqual([{ athleteId: roster[2]!.athleteId, label: roster[2]!.displayName, jersey: roster[2]!.jersey }]);
    expect(JSON.stringify(l)).not.toContain(roster[2]!.schoolRef);
    // The request the coach approves names the chosen entry and its number.
    expect(v.requests.find((q) => q.id === pending.requestId)).toMatchObject({ athleteId: roster[2]!.athleteId, marker: roster[2]!.jersey ?? expect.any(String) });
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

// ── Audit fixes (P08-R01) ────────────────────────────────────────────────────

/** A UTC calendar date `days` from today. */
const utcDay = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);
/** The instant a consent whose last day is `day` stops covering: 24:00 UTC that day. */
const endOfUtcDay = (day: string) => new Date(Date.parse(`${day}T00:00:00Z`) + 86_400_000).toISOString();

/** A fresh synthetic season with `n` athletes and a running practice, so these tests do not depend on the ones above. */
async function freshSeason(n: number, name: string) {
  const team = (await call("POST", "/v1/teams", org.coach, { name, synthetic: true })).json().id as string;
  const season = (await call("POST", `/v1/teams/${team}/seasons`, org.coach, { name: "Fall 2026", startsOn: "2026-08-10" })).json().id as string;
  await call("POST", `/v1/seasons/${season}/roster/synthetic`, org.coach, { count: n });
  const athletes = ((await call("GET", `/v1/seasons/${season}`, org.coach)).json() as SeasonDetail).roster;
  const session = (await call("POST", "/v1/sessions", org.coach, { name: `${name} practice`, synthetic: true, field: SYNTHETIC_DEMO_FIELD, seasonId: season, kind: "practice" })).json().id as string;
  return { season, athletes, session };
}
const invite = (sessionId: string, athleteId: string) =>
  call("POST", `/v1/sessions/${sessionId}/enrollments`, org.coach, { kind: "invite", athleteId });
const sessionCode = async (sessionId: string) =>
  ((await call("POST", `/v1/sessions/${sessionId}/enrollments`, org.coach, { kind: "session_code", ttlMinutes: 60 })).json() as CreatedEnrollment).code;
const join = async (code: string, athleteId: string) => (await anon("/v1/enroll/claim", claimBody(code, { athleteId }))).json() as PendingClaim;
const decideReq = (sessionId: string, requestId: string, what: "approve" | "deny" | "cancel") =>
  call("POST", `/v1/sessions/${sessionId}/enrollment-requests/${requestId}/${what}`, org.coach);
const poll = async (token: string) => (await anon("/v1/enroll/poll", { token })).json();
const consentsOf = async (athleteId: string) => (await call("GET", `/v1/roster-athletes/${athleteId}/consents`, org.coach)).json().consents as ConsentRecord[];

describe("consent periods (audit #150)", () => {
  let s: Awaited<ReturnType<typeof freshSeason>>;
  beforeAll(async () => {
    s = await freshSeason(6, "Consent periods");
  });

  it("refuses a duplicate or overlapping grant and shows the record it overlaps", async () => {
    const a = s.athletes[0]!.athleteId;
    const first = await consent(a, org.coach, { givenOn: utcDay(-10) });
    expect(first.statusCode).toBe(201);
    const dup = await consent(a, org.coach, { givenOn: utcDay(-10) });
    expect(dup.statusCode).toBe(409);
    expect(dup.json()).toMatchObject({ error: "consent_overlaps", current: [{ id: first.json().id }] });
    // A future grant overlaps an open-ended one too.
    expect((await consent(a, org.coach, { givenOn: utcDay(30) })).json().error).toBe("consent_overlaps");
    expect(await consentsOf(a)).toHaveLength(1);
  });

  it("stores exactly one of two concurrent submissions", async () => {
    const a = s.athletes[1]!.athleteId;
    const both = await Promise.all([consent(a, org.coach, { givenOn: utcDay(-1) }), consent(a, org.coach, { givenOn: utcDay(-1) })]);
    expect(both.map((r) => r.statusCode).sort()).toEqual([201, 409]);
    expect(await consentsOf(a)).toHaveLength(1);
  });

  it("records a renewal that starts after the current one ends; supersedes only when asked", async () => {
    const a = s.athletes[2]!.athleteId;
    const now = (await consent(a, org.coach, { givenOn: utcDay(-30), expiresOn: utcDay(5) })).json() as ConsentRecord;
    const renewal = await consent(a, org.coach, { givenOn: utcDay(6) });
    expect(renewal.statusCode).toBe(201);
    expect(renewal.json().current).toBe(false);
    // The renewal does not hide the current record: it is still the one in force.
    expect((await view(s.session)).roster.find((x) => x.athleteId === a)!.consent!.id).toBe(now.id);
    // A correction that overlaps both replaces them, deliberately.
    const correction = await consent(a, org.coach, { givenOn: utcDay(-30), supersede: true });
    expect(correction.statusCode).toBe(201);
    const list = await consentsOf(a);
    for (const old of [now.id, renewal.json().id]) {
      expect(list.find((x) => x.id === old)).toMatchObject({ current: false, supersededBy: correction.json().id });
    }
    expect((await view(s.session)).roster.find((x) => x.athleteId === a)!.consent!.id).toBe(correction.json().id);
  });

  it("withdrawal is athlete-wide: no other record takes over, and a session code no longer offers the athlete", async () => {
    const a = s.athletes[3]!.athleteId;
    const current = (await consent(a, org.coach, { givenOn: utcDay(-3), expiresOn: utcDay(3) })).json() as ConsentRecord;
    const next = (await consent(a, org.coach, { givenOn: utcDay(4) })).json() as ConsentRecord;
    const code = await sessionCode(s.session);
    expect(((await anon("/v1/enroll/lookup", { code })).json() as CodeLookup).choices.map((c) => c.athleteId)).toContain(a);
    const w = await call("POST", `/v1/consents/${current.id}/withdraw`, org.coach);
    expect(w.statusCode).toBe(200);
    expect(w.json().withdrawnRecords.sort()).toEqual([current.id, next.id].sort());
    expect((await consentsOf(a)).every((x) => x.withdrawnAt !== null && !x.current)).toBe(true);
    expect((await view(s.session)).roster.find((x) => x.athleteId === a)!.consent).toBeNull();
    expect(((await anon("/v1/enroll/lookup", { code })).json() as CodeLookup).choices.map((c) => c.athleteId)).not.toContain(a);
    expect((await anon("/v1/enroll/claim", claimBody(code, { athleteId: a }))).json().error).toBe("athlete_not_available");
    expect((await invite(s.session, a)).json().error).toBe("consent_missing");
  });
});

describe("credentials bounded by consent (audit #151)", () => {
  // A long credential lifetime so the consent, not the hours, is the limit. The database session runs in a zone whose
  // calendar date differs from UTC's right now, so a check that used the local date would disagree with these.
  const zone = new Date().getUTCHours() >= 12 ? "Pacific/Kiritimati" : "Pacific/Pago_Pago";
  let tzPool: pg.Pool;
  let longApp: FastifyInstance;
  let s: Awaited<ReturnType<typeof freshSeason>>;
  const HOURS = 24 * 30;
  const claimOn = async (code: string) => (await longApp.inject({ method: "POST", url: "/v1/enroll/claim", payload: claimBody(code) })).json() as ClaimedCredential;
  const reissue = (sessionId: string, deviceId: string) =>
    longApp.inject({ method: "POST", url: `/v1/sessions/${sessionId}/devices/${deviceId}/credential`, headers: org.coach });

  beforeAll(async () => {
    tzPool = new pg.Pool({ connectionString: url, options: `-c timezone=${zone}` });
    longApp = await buildApp({ pool: tzPool, config: { WEB_ORIGIN: "http://localhost:3000", LOG_LEVEL: "silent" }, auth: TEST_AUTH, enrollment: { deviceCredentialHours: HOURS } });
    s = await freshSeason(5, "Consent bounds");
  });
  afterAll(async () => {
    await longApp?.close();
    await tzPool?.end();
  });

  it("decides 'current' by the UTC date and ends a record at 24:00 UTC of its last day", async () => {
    const lastToday = (await consent(s.athletes[0]!.athleteId, org.coach, { givenOn: utcDay(-5), expiresOn: utcDay(0) })).json() as ConsentRecord;
    expect(lastToday.current).toBe(true);
    expect(lastToday.endsAt).toBe(endOfUtcDay(utcDay(0)));
    const startsTomorrow = (await consent(s.athletes[1]!.athleteId, org.coach, { givenOn: utcDay(1) })).json() as ConsentRecord;
    expect(startsTomorrow.current).toBe(false);
    expect(startsTomorrow.endsAt).toBeNull();
    // Through the zoned connection, eligibility agrees.
    const r = await longApp.inject({ method: "GET", url: `/v1/sessions/${s.session}/enrollment`, headers: org.coach });
    const roster = (r.json() as SessionEnrollmentView).roster;
    expect(roster.find((x) => x.athleteId === s.athletes[0]!.athleteId)!.consent?.id).toBe(lastToday.id);
    expect(roster.find((x) => x.athleteId === s.athletes[1]!.athleteId)!.consent).toBeNull();
  });

  it("a credential issued at enrollment never outlives the consent's last day", async () => {
    const a = s.athletes[0]!.athleteId; // consent ends tonight, 24:00 UTC
    const c = await claimOn((await invite(s.session, a)).json().code);
    expect(c.status).toBe("enrolled");
    expect(c.expiresAt).toBe(endOfUtcDay(utcDay(0)));
    expect((await send(c, true)).statusCode).toBe(202);
  });

  it("an open-ended consent leaves the configured lifetime; a participant's on-device consent does too", async () => {
    const a = s.athletes[2]!.athleteId;
    await consent(a, org.coach, { givenOn: utcDay(-1) });
    const c = await claimOn((await invite(s.session, a)).json().code);
    const hours = (Date.parse(c.expiresAt) - Date.now()) / 3_600_000;
    expect(hours).toBeGreaterThan(HOURS - 0.1);
    expect(hours).toBeLessThanOrEqual(HOURS);
    const dev = (await call("POST", "/v1/sessions", org.coach, {
      name: "Adult test (consent bounds)", synthetic: false, purpose: "developer_test", adultDeveloperConsent: true, field: SYNTHETIC_DEMO_FIELD,
    })).json().id as string;
    const pc = (await call("POST", `/v1/sessions/${dev}/enrollments`, org.coach, { kind: "invite", participant: { label: "Adult", marker: "A" } })).json() as CreatedEnrollment;
    const p = (await longApp.inject({ method: "POST", url: "/v1/enroll/claim", payload: claimBody(pc.code, { adultSelfTest: true }) })).json() as ClaimedCredential;
    expect((Date.parse(p.expiresAt) - Date.now()) / 3_600_000).toBeGreaterThan(HOURS - 0.1);
    // Withdrawn on-device consent: no new credential for that device.
    const consentId = (await view(dev)).devices.find((d) => d.deviceId === p.deviceId)!.consentId!;
    expect((await call("POST", `/v1/consents/${consentId}/withdraw`, org.coach)).json().credentialsRevoked).toBe(1);
    expect((await reissue(dev, p.deviceId)).json().error).toBe("consent_missing");
  });

  it("after the consent ends, a new credential needs a renewal, and the renewal does not revive the old one", async () => {
    const a = s.athletes[3]!.athleteId;
    const first = (await consent(a, org.coach, { givenOn: utcDay(-20), expiresOn: utcDay(2) })).json() as ConsentRecord;
    const c = await claimOn((await invite(s.session, a)).json().code);
    expect(c.expiresAt).toBe(endOfUtcDay(utcDay(2)));
    // The clock moves past the consent's end: shift the stored dates and the credential's expiry back three days.
    await pool.query("UPDATE consent_record SET given_on = given_on - 3, expires_on = expires_on - 3 WHERE id = $1", [first.id]);
    await pool.query("UPDATE device_credential SET expires_at = expires_at - interval '3 days' WHERE session_id = $1 AND device_id = $2", [s.session, c.deviceId]);
    expect((await send(c, true, 1)).statusCode).toBe(401);
    expect((await reissue(s.session, c.deviceId)).json().error).toBe("consent_missing");
    // Renewed from today: a reissued credential is bounded by the renewal; the old one stays expired.
    const renewal = (await consent(a, org.coach, { givenOn: utcDay(0), expiresOn: utcDay(10) })).json() as ConsentRecord;
    expect(renewal.current).toBe(true);
    expect((await send(c, true, 2)).statusCode).toBe(401);
    const fresh = await reissue(s.session, c.deviceId);
    expect(fresh.statusCode).toBe(201);
    expect(fresh.json().credentialExpiresAt).toBe(endOfUtcDay(utcDay(10)));
  });
});

describe("approved joins awaiting collection (audit #152)", () => {
  let s: Awaited<ReturnType<typeof freshSeason>>;
  beforeAll(async () => {
    s = await freshSeason(5, "Collection");
    for (const a of s.athletes) await consent(a.athleteId, org.coach, { givenOn: utcDay(-1) });
  });
  const requestOf = async (sessionId: string, id: string) => (await view(sessionId)).requests.find((r) => r.id === id) as EnrollmentRequest;
  const deviceFor = async (sessionId: string, athleteId: string) => (await view(sessionId)).devices.find((d) => d.athleteId === athleteId);

  it("shows an approved join as awaiting collection, with its deadline; the credential is collected once", async () => {
    const a = s.athletes[0]!.athleteId;
    const p = await join(await sessionCode(s.session), a);
    const approved = (await decideReq(s.session, p.requestId, "approve")).json() as EnrollmentRequest;
    expect(approved.status).toBe("approved");
    const left = Date.parse(approved.collectBy!) - Date.now();
    expect(left).toBeGreaterThan(9 * 60_000);
    expect(left).toBeLessThanOrEqual(10 * 60_000 + 2000);
    expect((await requestOf(s.session, p.requestId)).collectBy).toBe(approved.collectBy);
    const c = (await poll(p.token)) as ClaimedCredential;
    expect(c.status).toBe("enrolled");
    expect(await poll(p.token)).toEqual({ status: "collected" });
    expect((await requestOf(s.session, p.requestId)).collectBy).toBeNull();
  });

  it("the coach cancels a pending or approved join; the kept registration is released and the athlete can retry", async () => {
    const a = s.athletes[1]!.athleteId;
    const code = await sessionCode(s.session);
    const pending = await join(code, a);
    expect((await decideReq(s.session, pending.requestId, "cancel")).json().status).toBe("cancelled");
    expect((await decideReq(s.session, pending.requestId, "cancel")).json().error).toBe("request_cancelled");
    expect(await poll(pending.token)).toEqual({ status: "cancelled" });
    const p = await join(code, a);
    await decideReq(s.session, p.requestId, "approve");
    expect(await deviceFor(s.session, a)).toBeDefined();
    expect((await decideReq(s.session, p.requestId, "cancel")).json().status).toBe("cancelled");
    expect(await deviceFor(s.session, a)).toBeUndefined();
    expect(await poll(p.token)).toEqual({ status: "cancelled" });
    const retry = await join(code, a);
    expect((await decideReq(s.session, retry.requestId, "approve")).json().status).toBe("approved");
    expect(((await poll(retry.token)) as ClaimedCredential).status).toBe("enrolled");
  });

  it("an abandoned approval expires and releases its place, so a retry works", async () => {
    const a = s.athletes[2]!.athleteId;
    const code = await sessionCode(s.session);
    const p = await join(code, a);
    await decideReq(s.session, p.requestId, "approve");
    // Before the deadline, the athlete cannot join twice.
    expect((await anon("/v1/enroll/claim", claimBody(code, { athleteId: a }))).json().error).toBe("athlete_already_registered");
    await pool.query("UPDATE enrollment_request SET collect_by = now() - interval '1 second' WHERE id = $1", [p.requestId]);
    expect((await requestOf(s.session, p.requestId)).status).toBe("expired");
    expect(await deviceFor(s.session, a)).toBeUndefined();
    expect(await poll(p.token)).toEqual({ status: "expired" });
    const retry = await join(code, a);
    await decideReq(s.session, retry.requestId, "approve");
    expect(((await poll(retry.token)) as ClaimedCredential).status).toBe("enrolled");
  });

  it("issues nothing if consent was withdrawn after approval, or the session ended", async () => {
    const a = s.athletes[3]!.athleteId;
    const p = await join(await sessionCode(s.session), a);
    await decideReq(s.session, p.requestId, "approve");
    const consentId = (await view(s.session)).roster.find((x) => x.athleteId === a)!.consent!.id;
    await call("POST", `/v1/consents/${consentId}/withdraw`, org.coach);
    expect(await poll(p.token)).toEqual({ status: "cancelled" });
    expect(await deviceFor(s.session, a)).toBeUndefined();

    const b = s.athletes[4]!.athleteId;
    const other = (await call("POST", "/v1/sessions", org.coach, { name: "Collection 2", synthetic: true, field: SYNTHETIC_DEMO_FIELD, seasonId: s.season, kind: "practice" })).json().id as string;
    const q = await join(await sessionCode(other), b);
    await decideReq(other, q.requestId, "approve");
    await call("POST", `/v1/sessions/${other}/end`, org.coach);
    // Audit #156: the device is told the join ended with the session.
    expect(await poll(q.token)).toEqual({ status: "expired", reason: "session_ended" });
    expect(await deviceFor(other, b)).toBeUndefined();
  });
});

describe("devices after the session ends (audit #268)", () => {
  it("shows an upload-only permission with its expiry, and the coach or a withdrawal can still remove it", async () => {
    const s = await freshSeason(2, "After the end");
    for (const a of s.athletes) await consent(a.athleteId, org.coach, { givenOn: utcDay(-1) });
    const c0 = (await anon("/v1/enroll/claim", claimBody((await invite(s.session, s.athletes[0]!.athleteId)).json().code))).json() as ClaimedCredential;
    const c1 = (await anon("/v1/enroll/claim", claimBody((await invite(s.session, s.athletes[1]!.athleteId)).json().code))).json() as ClaimedCredential;
    await call("POST", `/v1/sessions/${s.session}/end`, org.coach);
    const v = await view(s.session);
    expect(v.devices.find((d) => d.deviceId === c0.deviceId)).toMatchObject({ credential: "upload_only", credentialExpiresAt: c0.expiresAt });
    // The coach removes one device after the end.
    expect((await call("POST", `/v1/sessions/${s.session}/devices/${c0.deviceId}/revoke`, org.coach)).json().revoked).toBe(1);
    expect((await view(s.session)).devices.find((d) => d.deviceId === c0.deviceId)!.credential).toBe("revoked");
    expect((await send(c0, true, 3)).statusCode).toBe(401);
    // Consent withdrawn after the end: the other device's upload-only permission goes too.
    const consentId = v.roster.find((x) => x.athleteId === s.athletes[1]!.athleteId)!.consent!.id;
    expect((await call("POST", `/v1/consents/${consentId}/withdraw`, org.coach)).json().credentialsRevoked).toBe(1);
    expect((await view(s.session)).devices.find((d) => d.deviceId === c1.deviceId)!.credential).toBe("revoked");
    expect((await send(c1, true, 3)).statusCode).toBe(401);
  });
});

describe("enrollment changes commit with their audit event (audit #87)", () => {
  it("rolls each change back when its audit event cannot be written", async () => {
    const s = await freshSeason(4, "Atomic enrollment");
    const [a0, a1, a2, a3] = s.athletes.map((a) => a.athleteId) as [string, string, string, string];
    const count = async (sql: string, args: unknown[]) => Number((await pool.query<{ n: string }>(sql, args)).rows[0]!.n);
    const state = async () =>
      JSON.stringify(await Promise.all([
        count("SELECT count(*) AS n FROM consent_record WHERE athlete_id = ANY($1)", [s.athletes.map((a) => a.athleteId)]),
        count("SELECT count(*) AS n FROM consent_record WHERE athlete_id = ANY($1) AND withdrawn_at IS NULL", [s.athletes.map((a) => a.athleteId)]),
        count("SELECT count(*) AS n FROM enrollment WHERE session_id = $1", [s.session]),
        count("SELECT count(*) AS n FROM enrollment WHERE session_id = $1 AND (used_at IS NOT NULL OR revoked_at IS NOT NULL)", [s.session]),
        pool.query("SELECT status FROM enrollment_request WHERE session_id = $1 ORDER BY id", [s.session]).then((r) => r.rows.map((x) => x.status).join()),
        count("SELECT count(*) AS n FROM session_device WHERE session_id = $1", [s.session]),
        count("SELECT count(*) AS n FROM device_credential WHERE session_id = $1 AND revoked_at IS NULL", [s.session]),
      ]));
    const expectAtomic = async (action: string, attempt: () => Promise<{ statusCode: number }>) => {
      const before = await state();
      await failAudit(pool, action);
      try {
        expect((await attempt()).statusCode, action).toBe(500);
      } finally {
        await failAudit(pool, null);
      }
      expect(await state(), action).toBe(before);
    };
    try {
      await expectAtomic("consent.record", () => consent(a0, org.coach, { givenOn: utcDay(-1) }));
      for (const a of [a0, a1, a2, a3]) await consent(a, org.coach, { givenOn: utcDay(-1) });
      await expectAtomic("enroll.invite", () => invite(s.session, a0));
      await expectAtomic("enroll.session_code", () => call("POST", `/v1/sessions/${s.session}/enrollments`, org.coach, { kind: "session_code" }));
      const inv = (await invite(s.session, a0)).json() as CreatedEnrollment;
      await expectAtomic("enroll.revoke", () => call("POST", `/v1/enrollments/${inv.enrollment.id}/revoke`, org.coach));
      await expectAtomic("enroll.claim", () => anon("/v1/enroll/claim", claimBody(inv.code)));
      const c0 = (await anon("/v1/enroll/claim", claimBody(inv.code))).json() as ClaimedCredential;
      const code = await sessionCode(s.session);
      await expectAtomic("enroll.request", () => anon("/v1/enroll/claim", claimBody(code, { athleteId: a1 })));
      const p1 = await join(code, a1);
      await expectAtomic("enroll.deny", () => decideReq(s.session, p1.requestId, "deny"));
      await expectAtomic("enroll.approve", () => decideReq(s.session, p1.requestId, "approve"));
      await expectAtomic("enroll.cancel", () => decideReq(s.session, p1.requestId, "cancel"));
      await decideReq(s.session, p1.requestId, "approve");
      await expectAtomic("enroll.collect", () => anon("/v1/enroll/poll", { token: p1.token }));
      expect(((await poll(p1.token)) as ClaimedCredential).status).toBe("enrolled");
      await expectAtomic("device.revoke", () => call("POST", `/v1/sessions/${s.session}/devices/${c0.deviceId}/revoke`, org.coach));
      const consentId = (await view(s.session)).roster.find((x) => x.athleteId === a0)!.consent!.id;
      await expectAtomic("consent.withdraw", () => call("POST", `/v1/consents/${consentId}/withdraw`, org.coach));
      // Superseding (which can revoke credentials) is one change too.
      await expectAtomic("consent.record", () => consent(a0, org.coach, { givenOn: utcDay(5), supersede: true }));
    } finally {
      await failAudit(pool, null);
    }
  });
});

describe("Unicode roster initials (audit #166)", () => {
  it("produces valid grapheme-aware markers for supplementary-plane and emoji names on review, claim, and registration", async () => {
    const s = await freshSeason(0, "Unicode Initials");
    const add = async (ref: string, name: string) =>
      (await call("POST", `/v1/seasons/${s.season}/roster`, org.coach, { schoolRef: ref, displayName: name })).json().athleteId as string;

    const runner = await add("UNI-1", "🏃 Runner");
    const deseret = await add("UNI-2", "𐐀lpha 𐐁eta");
    const combining = await add("UNI-3", "e\u0301clair Smith");
    const family = await add("UNI-4", "👨‍👩‍👧‍👦 Runner");

    for (const [id, expected] of [
      [runner, "🏃R"],
      [deseret, "𐐀𐐁"],
      [combining, "E\u0301S"],
      [family, "R"],
    ] as const) {
      await consent(id, org.coach, { givenOn: utcDay(-1) });
      const inv = (await invite(s.session, id)).json() as CreatedEnrollment;
      const lookup = (await anon("/v1/enroll/lookup", { code: inv.code })).json();
      expect(lookup.invitee.marker).toBe(expected);
      expect(lookup.invitee.marker).not.toContain("\uFFFD");
      const claimed = (await anon("/v1/enroll/claim", claimBody(inv.code))).json() as ClaimedCredential;
      expect(claimed.marker).toBe(expected);
      const reg = (await view(s.session)).devices.find((d) => d.deviceId === claimed.deviceId);
      expect(reg?.marker).toBe(expected);
    }
  });
});

