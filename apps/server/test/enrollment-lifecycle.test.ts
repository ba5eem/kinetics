import { afterAll, beforeAll, describe, expect, it } from "vitest";
import pg from "pg";
import type { FastifyInstance } from "fastify";
import { SYNTHETIC_DEMO_FIELD, fieldToGeo } from "@kinetics/field";
import {
  ENROLLMENT_HISTORY_PAGE,
  TELEMETRY_SCHEMA_ID,
  TRACKING_DISCLOSURE,
  type ClaimedCredential,
  type ConsentRecord,
  type CreatedEnrollment,
  type Enrollment,
  type EnrollmentHistoryPage,
  type EnrollmentRequest,
  type PendingClaim,
  type SeasonDetail,
  type SessionEnrollmentView,
} from "@kinetics/telemetry";
import { buildApp } from "../src/app";
import { makeOrg, resetDb, TEST_AUTH, type Headers, type TestOrg } from "./helpers";

/** P08-R01 audits #154, #156, #160, #162, #164: enrollment over a session's whole life. */
const url = process.env.TEST_DATABASE_URL ?? "postgres://kinetics:kinetics@localhost:5432/kinetics_test";

let pool: pg.Pool;
let app: FastifyInstance;
let org: TestOrg;

beforeAll(async () => {
  pool = new pg.Pool({ connectionString: url });
  await resetDb(pool);
  app = await buildApp({ pool, config: { WEB_ORIGIN: "http://localhost:3000", LOG_LEVEL: "silent" }, auth: TEST_AUTH, enrollment: { deviceCredentialHours: 2 } });
  org = await makeOrg(pool, "Lifecycle");
});

afterAll(async () => {
  await app?.close();
  await pool?.end();
});

type App = FastifyInstance;
const callOn = (a: App, method: "GET" | "POST" | "PUT" | "DELETE", u: string, headers: Headers, payload?: unknown) =>
  a.inject({ method, url: u, headers, ...(payload === undefined ? {} : { payload: payload as object }) });
const call = (method: "GET" | "POST" | "PUT" | "DELETE", u: string, headers: Headers, payload?: unknown) => callOn(app, method, u, headers, payload);

const PHONE = { clientKind: "browser", clientLabel: "iPhone · Safari", capabilities: { position: true, speed: true, heading: true, hr: false, battery: false }, expectedIntervalS: 1 };
const claimBody = (code: string, extra: Record<string, unknown> = {}) => ({
  code, identityConfirmed: true, disclosureVersion: TRACKING_DISCLOSURE.version, disclosureAcknowledged: true, device: PHONE, ...extra,
});
const utcDay = (offsetDays: number) => new Date(Date.now() + offsetDays * 86_400_000).toISOString().slice(0, 10);

/** A synthetic team with a season of `n` athletes, a running practice, and synthetic consent for the first `consented`. */
async function practice(a: App, o: TestOrg, name: string, n = 4, consented = n) {
  const team = (await callOn(a, "POST", "/v1/teams", o.coach, { name, synthetic: true })).json().id as string;
  const season = (await callOn(a, "POST", `/v1/teams/${team}/seasons`, o.coach, { name: "Fall", startsOn: "2026-08-10" })).json().id as string;
  await callOn(a, "POST", `/v1/seasons/${season}/roster/synthetic`, o.coach, { count: n });
  const athletes = ((await callOn(a, "GET", `/v1/seasons/${season}`, o.coach)).json() as SeasonDetail).roster.map((r) => r.athleteId);
  for (const id of athletes.slice(0, consented)) {
    expect((await callOn(a, "POST", `/v1/roster-athletes/${id}/consents`, o.coach, { givenBy: "parent_guardian", method: "synthetic", givenOn: "2026-08-01" })).statusCode).toBe(201);
  }
  const session = (await callOn(a, "POST", "/v1/sessions", o.coach, { name: `${name} practice`, synthetic: true, field: SYNTHETIC_DEMO_FIELD, seasonId: season, kind: "practice" })).json().id as string;
  return { season, session, athletes };
}
const view = async (sessionId: string, a: App = app, o: TestOrg = org) => (await callOn(a, "GET", `/v1/sessions/${sessionId}/enrollment`, o.coach)).json() as SessionEnrollmentView;
const invite = (a: App, o: TestOrg, sessionId: string, athleteId: string) =>
  callOn(a, "POST", `/v1/sessions/${sessionId}/enrollments`, o.coach, { kind: "invite", athleteId });
const sessionCode = async (a: App, o: TestOrg, sessionId: string) =>
  ((await callOn(a, "POST", `/v1/sessions/${sessionId}/enrollments`, o.coach, { kind: "session_code" })).json() as CreatedEnrollment).code;
const send = (c: { sessionId: string; deviceId: string; credential: string }, seq = 0) =>
  app.inject({
    method: "POST", url: "/v1/telemetry", headers: { authorization: `Bearer ${c.credential}` },
    payload: {
      schema: TELEMETRY_SCHEMA_ID, sessionId: c.sessionId, deviceId: c.deviceId,
      samples: [{ seq, t: new Date(Date.now() - 1000).toISOString(), ...fieldToGeo({ x: 40, y: 20 }, SYNTHETIC_DEMO_FIELD), hAcc: 4, synthetic: true }],
    },
  });

describe("the transaction's own connection (audit #164)", () => {
  let small: pg.Pool;
  let one: App;
  beforeAll(async () => {
    // One connection in all: any read that asks the pool for a second client while a transaction holds the first waits forever.
    small = new pg.Pool({ connectionString: url, max: 1, connectionTimeoutMillis: 5000 });
    one = await buildApp({ pool: small, config: { WEB_ORIGIN: "http://localhost:3000", LOG_LEVEL: "silent" }, auth: TEST_AUTH, enrollment: { deviceCredentialHours: 2 } });
  });
  afterAll(async () => {
    await one?.close();
    await small?.end();
  });
  const within = <T>(p: Promise<T>, ms = 8000) =>
    Promise.race([p, new Promise<never>((_, rej) => setTimeout(() => rej(new Error(`no answer within ${ms} ms`)), ms))]);

  it("completes an invitation and an approved join with a one-connection pool", async () => {
    const o = await makeOrg(pool, "One connection");
    const p = await practice(one, o, "One conn");
    const code = ((await invite(one, o, p.session, p.athletes[0]!)).json() as CreatedEnrollment).code;
    const claimed = await within(callOn(one, "POST", "/v1/enroll/claim", {}, claimBody(code)));
    expect(claimed.statusCode).toBe(201);
    expect((claimed.json() as ClaimedCredential).status).toBe("enrolled");

    const sc = await sessionCode(one, o, p.session);
    const pending = await within(callOn(one, "POST", "/v1/enroll/claim", {}, claimBody(sc, { athleteId: p.athletes[1] })));
    expect(pending.statusCode).toBe(202);
    const req = (await view(p.session, one, o)).requests.find((r) => r.status === "pending")!;
    expect((await within(callOn(one, "POST", `/v1/sessions/${p.session}/enrollment-requests/${req.id}/approve`, o.coach))).statusCode).toBe(200);
    const polled = await within(callOn(one, "POST", "/v1/enroll/poll", {}, { token: (pending.json() as PendingClaim).token }));
    expect(polled.json().status).toBe("enrolled");
  });

  it("refuses unknown codes and ended sessions with a one-connection pool, rolls back, and counts the failed attempt", async () => {
    const o = await makeOrg(pool, "One connection refusals");
    const p = await practice(one, o, "One conn refusals");
    const attempts = async () => (await small.query("SELECT count(*)::int AS n FROM audit_event WHERE action = 'enroll.attempt' AND outcome = 'failed'")).rows[0].n as number;
    const before = await attempts();
    const unknown = await within(callOn(one, "POST", "/v1/enroll/claim", {}, claimBody("ZZZZ-ZZZZ")));
    expect(unknown.statusCode).toBe(404);
    expect(await attempts()).toBe(before + 1);
    const code = ((await invite(one, o, p.session, p.athletes[0]!)).json() as CreatedEnrollment).code;
    await callOn(one, "POST", `/v1/sessions/${p.session}/end`, o.coach);
    const ended = await within(callOn(one, "POST", "/v1/enroll/claim", {}, claimBody(code)));
    expect(ended.statusCode).toBe(409);
    expect(ended.json().error).toBe("session_ended");
    // Rolled back: the invitation is not used and no device was registered.
    expect((await small.query("SELECT used_at FROM enrollment WHERE session_id = $1", [p.session])).rows[0].used_at).toBeNull();
    expect((await small.query("SELECT count(*)::int AS n FROM session_device WHERE session_id = $1", [p.session])).rows[0].n).toBe(0);
  });

  it("finishes concurrent claims without leaking a client or leaving a transaction open", async () => {
    const o = await makeOrg(pool, "One connection, concurrent");
    const p = await practice(one, o, "One conn concurrent");
    const codes = [];
    for (const a of p.athletes) codes.push(((await invite(one, o, p.session, a)).json() as CreatedEnrollment).code);
    const out = await within(Promise.all([...codes, codes[0]!].map((c) => callOn(one, "POST", "/v1/enroll/claim", {}, claimBody(c)))), 15_000);
    expect(out.map((r) => r.statusCode).sort()).toEqual([201, 201, 201, 201, 410]);
    expect(small.totalCount).toBeLessThanOrEqual(1);
    expect(small.idleCount).toBe(small.totalCount);
    const open = await pool.query("SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND state LIKE 'idle in transaction%'");
    expect(open.rows[0].n).toBe(0);
  });
});

describe("ending a session closes what is waiting (audit #156)", () => {
  it("expires open codes and waiting joins at the end, and tells the waiting phone why", async () => {
    const p = await practice(app, org, "Ending");
    const inv = (await invite(app, org, p.session, p.athletes[0]!)).json() as CreatedEnrollment;
    const sc = await sessionCode(app, org, p.session);
    const waiting = (await call("POST", "/v1/enroll/claim", {}, claimBody(sc, { athleteId: p.athletes[1] }))).json() as PendingClaim;
    const before = await view(p.session);
    expect(before.enrollments.filter((e) => e.status === "open")).toHaveLength(2);
    expect(before.requests.filter((r) => r.status === "pending")).toHaveLength(1);

    const endedAt = (await call("POST", `/v1/sessions/${p.session}/end`, org.coach)).json().endedAt as string;
    const after = await view(p.session);
    expect(after.ended).toBe(true);
    // No active code or actionable join remains; the history stays readable.
    expect(after.enrollments.map((e) => e.status)).toEqual(["expired", "expired"]);
    for (const e of after.enrollments) expect(Date.parse(e.expiresAt)).toBeLessThanOrEqual(Date.parse(endedAt));
    expect(after.enrollments.map((e) => e.id).sort()).toEqual([inv.enrollment.id, ...before.enrollments.filter((e) => e.id !== inv.enrollment.id).map((e) => e.id)].sort());
    expect(after.requests.map((r) => r.status)).toEqual(["expired"]);
    // The phone stops waiting and is told why; asking again gives the same answer.
    const poll = async () => (await call("POST", "/v1/enroll/poll", {}, { token: waiting.token })).json();
    expect(await poll()).toEqual({ status: "expired", reason: "session_ended" });
    expect(await poll()).toEqual({ status: "expired", reason: "session_ended" });
    // The codes themselves are refused as before.
    expect((await call("POST", "/v1/enroll/lookup", {}, { code: inv.code })).json().error).toBe("session_ended");
    expect((await call("POST", "/v1/enroll/claim", {}, claimBody(sc, { athleteId: p.athletes[2] }))).json().error).toBe("session_ended");
  });
});

describe("active work beyond 200 records (audit #160)", () => {
  it("keeps every open code and pending join actionable, and pages the history without gaps or repeats", async () => {
    const p = await practice(app, org, "Busy");
    const openInvite = (await invite(app, org, p.session, p.athletes[0]!)).json() as CreatedEnrollment;
    const sc = await sessionCode(app, org, p.session);
    const scId = (await view(p.session)).enrollments.find((e) => e.kind === "session_code")!.id;
    const waiting = (await call("POST", "/v1/enroll/claim", {}, claimBody(sc, { athleteId: p.athletes[1] }))).json() as PendingClaim;
    // 250 newer cancelled codes and 250 newer denied joins (some with equal creation times, to exercise the tie-break).
    await pool.query(
      `INSERT INTO enrollment (id, org_id, session_id, kind, code_hash, created_by, created_at, expires_at, revoked_at)
       SELECT 'enr_old_' || lpad(g::text, 3, '0'), $2, $1, 'session_code', decode(md5('code' || $1 || g), 'hex'), 'test',
              now() + make_interval(secs => g / 2), now() + interval '1 hour', now()
       FROM generate_series(1, 250) g`,
      [p.session, org.orgId],
    );
    await pool.query(
      `INSERT INTO enrollment_request (id, enrollment_id, session_id, label, marker, poll_hash, match_code, client_kind, client_label,
         capabilities, expected_interval_s, disclosure_version, status, created_at, expires_at)
       SELECT 'erq_old_' || lpad(g::text, 3, '0'), $2, $1, 'Someone', 'S', decode(md5('poll' || $1 || g), 'hex'), '1234', 'browser', 'Phone',
              '{}'::jsonb, 1, 'x', 'denied', now() + make_interval(secs => g / 2), now() + interval '10 minutes'
       FROM generate_series(1, 250) g`,
      [p.session, scId],
    );
    const res = await call("GET", `/v1/sessions/${p.session}/enrollment`, org.coach);
    const v = res.json() as SessionEnrollmentView;
    expect(v.enrollments.filter((e) => e.status === "open").map((e) => e.id).sort()).toEqual([openInvite.enrollment.id, scId].sort());
    expect(v.requests.filter((r) => r.status === "pending")).toHaveLength(1);
    expect(v.enrollments).toHaveLength(2 + ENROLLMENT_HISTORY_PAGE);
    expect(v.requests).toHaveLength(1 + ENROLLMENT_HISTORY_PAGE);
    expect(v.history.codes.total).toBe(250);
    expect(v.history.requests.total).toBe(250);
    // The refresh payload stays bounded (a few hundred bytes per row, not every historical row).
    expect(res.body.length).toBeLessThan(80_000);
    // The pending join is actionable.
    const pendingId = v.requests.find((r) => r.status === "pending")!.id;
    expect((await call("POST", `/v1/sessions/${p.session}/enrollment-requests/${pendingId}/approve`, org.coach)).statusCode).toBe(200);
    expect((await call("POST", "/v1/enroll/poll", {}, { token: waiting.token })).json().status).toBe("enrolled");

    for (const list of ["codes", "requests"] as const) {
      const seen: string[] = [];
      let next: string | null = null;
      let total = -1;
      do {
        const page = (await call("GET", `/v1/sessions/${p.session}/enrollment/history?list=${list}&limit=40${next ? `&after=${next}` : ""}`, org.coach))
          .json() as EnrollmentHistoryPage<Enrollment | EnrollmentRequest>;
        seen.push(...page.items.map((x) => x.id));
        next = page.next;
        total = page.total;
      } while (next);
      expect(new Set(seen).size).toBe(seen.length);
      expect(seen.length).toBe(total);
      // Newest first: the generated rows come back in descending creation order.
      const old = seen.filter((id) => id.includes("_old_"));
      expect(old).toHaveLength(250);
      expect(old).toEqual([...old].sort().reverse());
    }
    expect((await call("GET", `/v1/sessions/${p.session}/enrollment/history?list=other`, org.coach)).statusCode).toBe(400);
  });
});

describe("consent states (audit #162)", () => {
  it("tells missing, scheduled, expired, withdrawn and current records apart; only current ones allow invitations", async () => {
    const p = await practice(app, org, "Consent states", 5, 0);
    const [missing, scheduled, expired, withdrawn, lastDay] = p.athletes as [string, string, string, string, string];
    const record = (id: string, body: Record<string, unknown>) =>
      call("POST", `/v1/roster-athletes/${id}/consents`, org.coach, { givenBy: "parent_guardian", method: "synthetic", ...body });
    // Immediate feedback: the answer to recording says what the record is.
    expect((await record(scheduled, { givenOn: utcDay(1) })).json()).toMatchObject({ state: "scheduled", current: false });
    expect((await record(expired, { givenOn: "2026-01-01", expiresOn: utcDay(-1) })).json()).toMatchObject({ state: "expired", current: false });
    const w = (await record(withdrawn, { givenOn: "2026-01-01" })).json() as ConsentRecord;
    expect((await call("POST", `/v1/consents/${w.id}/withdraw`, org.coach)).statusCode).toBe(200);
    // Date boundary: a record whose last day is today (UTC) is current until 24:00 UTC.
    expect((await record(lastDay, { givenOn: "2026-01-01", expiresOn: utcDay(0) })).json()).toMatchObject({ state: "current", current: true });

    const roster = new Map((await view(p.session)).roster.map((a) => [a.athleteId, a]));
    expect(roster.get(missing)).toMatchObject({ consent: null, scheduledConsent: null, pastConsent: null });
    expect(roster.get(scheduled)).toMatchObject({ consent: null, pastConsent: null, scheduledConsent: { state: "scheduled", givenOn: utcDay(1) } });
    expect(roster.get(expired)).toMatchObject({ consent: null, scheduledConsent: null, pastConsent: { state: "expired", expiresOn: utcDay(-1) } });
    expect(roster.get(withdrawn)).toMatchObject({ consent: null, scheduledConsent: null, pastConsent: { state: "withdrawn" } });
    expect(roster.get(lastDay)).toMatchObject({ consent: { state: "current" }, pastConsent: null });
    for (const id of [missing, scheduled, expired, withdrawn]) expect((await invite(app, org, p.session, id)).json().error).toBe("consent_missing");
    expect((await invite(app, org, p.session, lastDay)).statusCode).toBe(201);
  });

  it("lets a coach inspect and withdraw a scheduled entry alone, and keeps the current one", async () => {
    const p = await practice(app, org, "Scheduled withdrawal", 1);
    const a = p.athletes[0]!;
    const current = (await view(p.session)).roster[0]!.consent!;
    // The current record ends today; a renewal is scheduled from tomorrow (recorded with the wrong year, say).
    await pool.query("UPDATE consent_record SET expires_on = $2 WHERE id = $1", [current.id, utcDay(0)]);
    const renewal = (await call("POST", `/v1/roster-athletes/${a}/consents`, org.coach, { givenBy: "parent_guardian", method: "synthetic", givenOn: utcDay(1), expiresOn: utcDay(400) })).json() as ConsentRecord;
    expect(renewal.state).toBe("scheduled");
    const list = (await call("GET", `/v1/roster-athletes/${a}/consents`, org.coach)).json().consents as ConsentRecord[];
    expect(list.map((c) => c.state).sort()).toEqual(["current", "scheduled"]);
    expect((await call("GET", `/v1/roster-athletes/${a}/consents`, org.viewer)).statusCode).toBe(403);

    const code = ((await invite(app, org, p.session, a)).json() as CreatedEnrollment).code;
    const device = (await call("POST", "/v1/enroll/claim", {}, claimBody(code))).json() as ClaimedCredential;
    // A current record cannot be withdrawn as "scheduled": that would leave its devices running unseen.
    expect((await call("POST", `/v1/consents/${current.id}/withdraw`, org.coach, { scope: "scheduled_record" })).json().error).toBe("consent_not_scheduled");
    const w = await call("POST", `/v1/consents/${renewal.id}/withdraw`, org.coach, { scope: "scheduled_record" });
    expect(w.statusCode).toBe(200);
    expect(w.json()).toMatchObject({ consent: { state: "withdrawn" }, credentialsRevoked: 0, withdrawnRecords: [renewal.id] });
    const row = (await view(p.session)).roster[0]!;
    expect(row.consent).toMatchObject({ id: current.id, state: "current" });
    expect(row.scheduledConsent).toBeNull();
    // The device keeps sending: ending device permission and withdrawing a scheduled entry are different things.
    expect((await send(device)).statusCode).toBe(202);
    // Withdrawing it again, or an already withdrawn one, is refused.
    expect((await call("POST", `/v1/consents/${renewal.id}/withdraw`, org.coach, { scope: "scheduled_record" })).json().error).toBe("consent_not_scheduled");
    expect((await call("POST", `/v1/consents/${renewal.id}/withdraw`, org.coach, { scope: "everything" })).statusCode).toBe(400);
  });
});

describe("replacing a removed device (audit #154)", () => {
  it("re-invites the athlete after removal; the new device joins the same athlete and the old one stays stopped", async () => {
    const p = await practice(app, org, "Replacement", 2);
    const a = p.athletes[0]!;
    const first = (await call("POST", "/v1/enroll/claim", {}, claimBody(((await invite(app, org, p.session, a)).json() as CreatedEnrollment).code))).json() as ClaimedCredential;
    expect((await send(first, 0)).statusCode).toBe(202);
    // While the device works, the athlete cannot be invited twice.
    expect((await invite(app, org, p.session, a)).json().error).toBe("athlete_already_registered");

    expect((await call("POST", `/v1/sessions/${p.session}/devices/${first.deviceId}/revoke`, org.coach)).statusCode).toBe(200);
    let row = (await view(p.session)).roster.find((x) => x.athleteId === a)!;
    expect(row).toMatchObject({ enrolledDeviceId: null, removedDeviceId: first.deviceId });

    const again = await invite(app, org, p.session, a);
    expect(again.statusCode).toBe(201);
    const second = (await call("POST", "/v1/enroll/claim", {}, claimBody((again.json() as CreatedEnrollment).code))).json() as ClaimedCredential;
    expect(second.status).toBe("enrolled");
    expect(second.deviceId).not.toBe(first.deviceId);
    expect((await send(second, 0)).statusCode).toBe(202);
    row = (await view(p.session)).roster.find((x) => x.athleteId === a)!;
    expect(row).toMatchObject({ enrolledDeviceId: second.deviceId, removedDeviceId: null });

    // One identity: both devices belong to the athlete, the earlier samples stay with them.
    const devices = await pool.query("SELECT device_id, athlete_id, replaced_at IS NOT NULL AS replaced, replaced_by FROM session_device WHERE session_id = $1 ORDER BY registered_at", [p.session]);
    expect(devices.rows).toEqual([
      { device_id: first.deviceId, athlete_id: a, replaced: true, replaced_by: second.deviceId },
      { device_id: second.deviceId, athlete_id: a, replaced: false, replaced_by: null },
    ]);
    expect((await pool.query("SELECT count(*)::int AS n FROM telemetry_sample WHERE session_id = $1 AND device_id = $2", [p.session, first.deviceId])).rows[0].n).toBe(1);
    // The superseded device stays stopped: its old permission is refused and it cannot be given a new one.
    expect((await send(first, 1)).statusCode).toBe(401);
    expect((await call("POST", `/v1/sessions/${p.session}/devices/${first.deviceId}/credential`, org.coach)).json().error).toBe("device_replaced");
    const audit = await pool.query("SELECT detail FROM audit_event WHERE action = 'enroll.claim' AND target_id = $1", [`${p.session}/${second.deviceId}`]);
    expect(audit.rows[0].detail.replaces).toBe(first.deviceId);
  });

  it("replaces a device whose permission expired, through a session code too; never without current consent", async () => {
    const p = await practice(app, org, "Replacement expiry", 2);
    const a = p.athletes[1]!;
    const first = (await call("POST", "/v1/enroll/claim", {}, claimBody(((await invite(app, org, p.session, a)).json() as CreatedEnrollment).code))).json() as ClaimedCredential;
    await pool.query("UPDATE device_credential SET expires_at = now() - interval '1 second' WHERE session_id = $1 AND device_id = $2", [p.session, first.deviceId]);
    expect((await view(p.session)).roster.find((x) => x.athleteId === a)!.removedDeviceId).toBe(first.deviceId);
    // The session code offers the athlete again.
    const sc = await sessionCode(app, org, p.session);
    expect((await call("POST", "/v1/enroll/lookup", {}, { code: sc })).json().choices.map((c: { athleteId: string }) => c.athleteId)).toContain(a);
    const pending = (await call("POST", "/v1/enroll/claim", {}, claimBody(sc, { athleteId: a }))).json() as PendingClaim;
    const req = (await view(p.session)).requests.find((r) => r.status === "pending")!;
    expect((await call("POST", `/v1/sessions/${p.session}/enrollment-requests/${req.id}/approve`, org.coach)).statusCode).toBe(200);
    const got = (await call("POST", "/v1/enroll/poll", {}, { token: pending.token })).json() as ClaimedCredential;
    expect(got.status).toBe("enrolled");
    expect((await view(p.session)).roster.find((x) => x.athleteId === a)!.enrolledDeviceId).toBe(got.deviceId);

    // Missing consent: withdrawal stops the new device, and no replacement can be invited.
    const consentId = (await view(p.session)).roster.find((x) => x.athleteId === a)!.consent!.id;
    expect((await call("POST", `/v1/consents/${consentId}/withdraw`, org.coach)).statusCode).toBe(200);
    expect((await invite(app, org, p.session, a)).json().error).toBe("consent_missing");
  });
});
