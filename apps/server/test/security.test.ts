import { afterAll, beforeAll, describe, expect, it } from "vitest";
import pg from "pg";
import WebSocket from "ws";
import type { FastifyInstance } from "fastify";
import { SYNTHETIC_DEMO_FIELD, fieldToGeo } from "@kinetics/field";
import { ROUTES, actionFromTemplate, newPlay } from "@kinetics/playbook";
import { TELEMETRY_SCHEMA_ID, TRACKING_DISCLOSURE } from "@kinetics/telemetry";
import { buildApp } from "../src/app";
import { routePolicies } from "../src/auth/access";
import { hashPassword, passwordProblem, verifyPassword } from "../src/auth/crypto";
import { LabManager } from "../src/lab/manager";
import { makeOrg, resetDb, TEST_AUTH, TEST_PASSWORD, TEST_SCRYPT, TEST_SETUP_CODE, type Headers, type TestOrg } from "./helpers";

/**
 * P07-M01 security tests: first-run setup, sign-in, cookies, CSRF, roles, organization isolation
 * across every route, device credentials, API tokens and the access audit (docs/security.md).
 */
const url = process.env.TEST_DATABASE_URL ?? "postgres://kinetics:kinetics@localhost:5432/kinetics_test";
const WEB = "http://localhost:3000";

let pool: pg.Pool;
let app: FastifyInstance;
let baseWs: string;

beforeAll(async () => {
  pool = new pg.Pool({ connectionString: url });
  await resetDb(pool);
  // Lab routes exist with a manager; no run is started here.
  app = await buildApp({ pool, lab: new LabManager({ pool }), config: { WEB_ORIGIN: WEB, LOG_LEVEL: "silent" }, auth: { ...TEST_AUTH, lockout: { max: 5, windowS: 900 } } });
  baseWs = (await app.listen({ port: 0, host: "127.0.0.1" })).replace(/^http/, "ws");
});

afterAll(async () => {
  await app?.close();
  await pool?.end();
});

const call = (method: "GET" | "POST" | "PUT" | "DELETE", u: string, headers: Headers = {}, payload?: unknown) =>
  app.inject({ method, url: u, headers, ...(payload === undefined ? {} : { payload: payload as object }) });
const cookieOf = (res: { headers: Record<string, unknown> }) => {
  const raw = String(res.headers["set-cookie"] ?? "");
  return { raw, value: /kinetics_session=([^;]*)/.exec(raw)?.[1] ?? "" };
};
const audit = async (orgId: string | null, action: string) =>
  (await pool.query<{ outcome: string; actor_label: string; target_id: string | null; detail: Record<string, unknown> }>(
    "SELECT outcome, actor_label, target_id, detail FROM audit_event WHERE org_id IS NOT DISTINCT FROM $1 AND action = $2 ORDER BY id", [orgId, action],
  )).rows;

describe("first-run setup and sign-in", () => {
  let cookie = "";

  it("needs setup until the first administrator exists, and needs the setup code", async () => {
    expect((await call("GET", "/v1/auth/status")).json()).toEqual({ setupRequired: true, account: null });
    const body = { code: "WRONG-CODE-0000", organizationName: "Riverside High", username: "ad.min", displayName: "A. Admin", password: TEST_PASSWORD };
    const wrong = await call("POST", "/v1/auth/setup", {}, body);
    expect(wrong.statusCode).toBe(403);
    expect(wrong.json().error).toBe("invalid_setup_code");
    expect((await audit(null, "auth.setup"))[0]).toMatchObject({ outcome: "failed" });
    const weak = await call("POST", "/v1/auth/setup", {}, { ...body, code: TEST_SETUP_CODE, password: "short" });
    expect(weak.json().error).toBe("weak_password");
    const ok = await call("POST", "/v1/auth/setup", {}, { ...body, code: TEST_SETUP_CODE.toLowerCase() });
    expect(ok.statusCode).toBe(201);
    expect(ok.json().account).toMatchObject({ username: "ad.min", role: "admin", organization: { name: "Riverside High" }, via: "session" });
    cookie = cookieOf(ok).value;
    expect(cookie).toMatch(/^ks_/);
    // Only once.
    expect((await call("POST", "/v1/auth/setup", {}, { ...body, code: TEST_SETUP_CODE, username: "second" })).json().error).toBe("already_set_up");
    expect((await call("GET", "/v1/auth/status")).json().setupRequired).toBe(false);
  });

  it("stores only a scrypt hash of the password and a digest of the sign-in token", async () => {
    const { rows } = await pool.query<{ password_hash: string }>("SELECT password_hash FROM account WHERE username = 'ad.min'");
    expect(rows[0]!.password_hash).toMatch(/^scrypt\$10\$8\$1\$/);
    expect(rows[0]!.password_hash).not.toContain(TEST_PASSWORD);
    const sessions = await pool.query<{ token_hash: Buffer }>("SELECT token_hash FROM auth_session");
    expect(sessions.rows.every((r) => r.token_hash.length === 32 && !r.token_hash.toString("utf8").includes(cookie))).toBe(true);
  });

  it("sets an HttpOnly, SameSite=Lax cookie, Secure behind HTTPS, and answers who is signed in", async () => {
    const plain = await call("POST", "/v1/auth/signin", {}, { username: "ad.min", password: TEST_PASSWORD });
    expect(plain.statusCode).toBe(200);
    const c = cookieOf(plain).raw;
    expect(c).toContain("HttpOnly");
    expect(c).toContain("SameSite=Lax");
    expect(c).toContain("Path=/");
    expect(c).not.toContain("Secure");
    const tls = await call("POST", "/v1/auth/signin", { "x-forwarded-proto": "https" }, { username: "AD.MIN", password: TEST_PASSWORD });
    expect(cookieOf(tls).raw).toContain("; Secure");
    const status = await call("GET", "/v1/auth/status", { cookie: `kinetics_session=${cookieOf(tls).value}` });
    expect(status.json().account).toMatchObject({ username: "ad.min", role: "admin" });
  });

  it("gives the same answer for an unknown username and a wrong password, and audits both", async () => {
    const unknown = await call("POST", "/v1/auth/signin", {}, { username: "nobody", password: TEST_PASSWORD });
    const wrong = await call("POST", "/v1/auth/signin", {}, { username: "ad.min", password: "not the password at all" });
    expect([unknown.statusCode, wrong.statusCode]).toEqual([401, 401]);
    expect(unknown.json()).toEqual(wrong.json());
    const rows = await pool.query<{ outcome: string; target_id: string }>("SELECT outcome, target_id FROM audit_event WHERE action = 'auth.signin' AND outcome = 'failed' ORDER BY id");
    expect(rows.rows.map((r) => r.target_id)).toEqual(["nobody", "ad.min"]);
  });

  it("pauses a username after the default 10 failures in 15 minutes, reports the time left, and recovers when the oldest failure leaves the window (audit #92)", async () => {
    // A second app on the same database with a controlled clock, a day ahead: its events are in the future for the
    // main app's clock (the lockout only counts events up to its own now), so no audit record is deleted.
    const clock = { t: Date.now() + 86_400_000 };
    const timed = await buildApp({ pool, config: { WEB_ORIGIN: WEB, LOG_LEVEL: "silent" }, auth: TEST_AUTH, now: () => new Date(clock.t) });
    try {
      const signin = (username: string, password: string) => timed.inject({ method: "POST", url: "/v1/auth/signin", payload: { username, password } });
      const t0 = clock.t;
      for (let i = 0; i < 10; i++) {
        clock.t = t0 + i * 60_000;
        expect((await signin("ad.min", "still not the password")).statusCode).toBe(401);
      }
      // Ten failures: paused, and the right password does not help. The wait runs to t0 + 15 min.
      clock.t = t0 + 600_000;
      const locked = await signin("ad.min", TEST_PASSWORD);
      expect(locked.statusCode).toBe(429);
      expect(locked.json()).toEqual({ error: "too_many_attempts", scope: "username", retryAfterS: 300 });
      expect(locked.headers["retry-after"]).toBe("300");
      // Refused requests during the pause do not extend it.
      for (let i = 0; i < 5; i++) expect((await signin("ad.min", TEST_PASSWORD)).statusCode).toBe(429);
      clock.t = t0 + 900_000 - 1;
      expect((await signin("ad.min", TEST_PASSWORD)).json().retryAfterS).toBe(1);
      // At the boundary the first failure leaves the 15-minute window: nine remain, one attempt is allowed.
      clock.t = t0 + 900_000;
      expect((await signin("ad.min", TEST_PASSWORD)).statusCode).toBe(200);
      // Another failure makes ten within the window again; it frees when the second failure (t0 + 1 min) leaves.
      clock.t = t0 + 900_500;
      expect((await signin("ad.min", "wrong again, still wrong")).statusCode).toBe(401);
      expect((await signin("ad.min", TEST_PASSWORD)).json()).toMatchObject({ retryAfterS: 60 });
      clock.t = t0 + 960_000;
      expect((await signin("ad.min", TEST_PASSWORD)).statusCode).toBe(200);
      // An unknown username is paused exactly like a known one (no hint which exist).
      clock.t = t0 + 2 * 86_400_000;
      for (let i = 0; i < 10; i++) expect((await signin("no.such.user", "whatever whatever")).statusCode).toBe(401);
      expect((await signin("no.such.user", "whatever whatever")).json()).toEqual({ error: "too_many_attempts", scope: "username", retryAfterS: 900 });
      // Other usernames are not affected.
      expect((await signin("ad.min", TEST_PASSWORD)).statusCode).toBe(200);
      // Every attempt is kept in the audit: failures and refusals alike.
      const rows = await pool.query<{ outcome: string; target_id: string }>(
        "SELECT outcome, target_id FROM audit_event WHERE action = 'auth.signin' AND at >= $1 ORDER BY id", [new Date(t0)],
      );
      const count = (u: string, o: string) => rows.rows.filter((r) => r.target_id === u && r.outcome === o).length;
      expect([count("ad.min", "failed"), count("ad.min", "denied"), count("ad.min", "ok")]).toEqual([11, 8, 3]);
      expect([count("no.such.user", "failed"), count("no.such.user", "denied")]).toEqual([10, 1]);
    } finally {
      await timed.close();
    }
    // The main app's clock is a day behind: none of those events are in its window.
    expect((await call("POST", "/v1/auth/signin", {}, { username: "ad.min", password: TEST_PASSWORD })).statusCode).toBe(200);
  });

  it("refuses cookie-authenticated changes from another site's page (CSRF), and allows our own", async () => {
    const h = { cookie: `kinetics_session=${cookie}` };
    const body = { name: "CSRF test", synthetic: true, field: SYNTHETIC_DEMO_FIELD };
    const evil = await call("POST", "/v1/sessions", { ...h, origin: "https://evil.example" }, body);
    expect(evil.statusCode).toBe(403);
    expect(evil.json().error).toBe("origin_not_allowed");
    expect((await call("POST", "/v1/sessions", { ...h, origin: "null" }, body)).statusCode).toBe(403);
    expect((await call("POST", "/v1/sessions", { ...h, origin: WEB }, body)).statusCode).toBe(201);
    // Through the web server: the Origin is the host the browser addressed.
    expect((await call("POST", "/v1/sessions", { ...h, origin: "https://192.168.1.20:8443", "x-forwarded-host": "192.168.1.20:8443" }, body)).statusCode).toBe(201);
    // Server-side calls from the web server send no Origin.
    expect((await call("POST", "/v1/sessions", h, body)).statusCode).toBe(201);
    expect((await audit((await call("GET", "/v1/auth/status", h)).json().account.organization.id, "access.denied")).filter((r) => r.detail.reason === "origin")).toHaveLength(2);
  });

  it("ends the sign-in on sign-out, and every other sign-in on a password change", async () => {
    const a = cookieOf(await call("POST", "/v1/auth/signin", {}, { username: "ad.min", password: TEST_PASSWORD })).value;
    const b = cookieOf(await call("POST", "/v1/auth/signin", {}, { username: "ad.min", password: TEST_PASSWORD })).value;
    const out = await call("POST", "/v1/auth/signout", { cookie: `kinetics_session=${a}` });
    expect(out.statusCode).toBe(204);
    expect(cookieOf(out).raw).toContain("Max-Age=0");
    expect((await call("GET", "/v1/sessions", { cookie: `kinetics_session=${a}` })).statusCode).toBe(401);
    expect((await call("GET", "/v1/sessions", { cookie: `kinetics_session=${b}` })).statusCode).toBe(200);
    const next = "a different long passphrase here";
    expect((await call("POST", "/v1/account/password", { cookie: `kinetics_session=${cookie}` }, { current: "wrong wrong wrong wrong", next })).statusCode).toBe(403);
    expect((await call("POST", "/v1/account/password", { cookie: `kinetics_session=${cookie}` }, { current: TEST_PASSWORD, next: "tooshort" })).json().error).toBe("weak_password");
    expect((await call("POST", "/v1/account/password", { cookie: `kinetics_session=${cookie}` }, { current: TEST_PASSWORD, next })).statusCode).toBe(204);
    expect((await call("GET", "/v1/sessions", { cookie: `kinetics_session=${b}` })).statusCode).toBe(401);
    expect((await call("GET", "/v1/sessions", { cookie: `kinetics_session=${cookie}` })).statusCode).toBe(200);
    expect((await call("POST", "/v1/auth/signin", {}, { username: "ad.min", password: next })).statusCode).toBe(200);
  });

  it("ends a sign-in that has been idle too long, or is past its lifetime", async () => {
    const pw = "a different long passphrase here";
    const fresh = async () => cookieOf(await call("POST", "/v1/auth/signin", {}, { username: "ad.min", password: pw })).value;
    const hashOf = async (c: string) => (await import("../src/auth/crypto")).digest(c);
    const idle = await fresh();
    await pool.query("UPDATE auth_session SET last_seen_at = now() - interval '25 hours' WHERE token_hash = $1", [await hashOf(idle)]);
    expect((await call("GET", "/v1/sessions", { cookie: `kinetics_session=${idle}` })).statusCode).toBe(401);
    const old = await fresh();
    expect((await call("GET", "/v1/sessions", { cookie: `kinetics_session=${old}` })).statusCode).toBe(200);
    await pool.query("UPDATE auth_session SET expires_at = now() - interval '1 second' WHERE token_hash = $1", [await hashOf(old)]);
    expect((await call("GET", "/v1/sessions", { cookie: `kinetics_session=${old}` })).statusCode).toBe(401);
  });
});

describe("passwords", () => {
  it("follows NIST SP 800-63B-4: at least 15 characters, no composition rules, common and derived values refused", () => {
    expect(passwordProblem("fourteen chars")).toMatch(/15/);
    expect(passwordProblem("correct horse battery staple")).toBeNull();
    expect(passwordProblem("alllowercasenodigits")).toBeNull();
    expect(passwordProblem("aaaaaaaaaaaaaaaaaaaa")).toMatch(/repeats/);
    expect(passwordProblem("1234567890123456")).toMatch(/sequence/);
    expect(passwordProblem("password12345678")).toMatch(/common/);
    expect(passwordProblem("riversidehigh2026!", ["Riverside High"])).toMatch(/organization/);
    expect(passwordProblem("x".repeat(129))).toMatch(/128/);
  });
  it("verifies scrypt hashes with the parameters stored in them", async () => {
    const h = await hashPassword("correct horse battery staple", TEST_SCRYPT);
    expect(await verifyPassword("correct horse battery staple", h)).toBe(true);
    expect(await verifyPassword("correct horse battery stapl", h)).toBe(false);
    expect(await verifyPassword("anything", "plain-text")).toBe(false);
  });
});

/** Organization A's records, which organization B must never reach. */
interface Fixture {
  a: TestOrg;
  b: TestOrg;
  sessionId: string;
  deviceCredential: string;
  collectionId: string;
  playId: string;
  teamId: string;
  runId: string;
  tokenId: string;
  rosterTeamId: string;
  seasonId: string;
  athleteId: string;
  noteId: string;
  subId: string;
  venueId: string;
  fieldId: string;
  consentId: string;
  enrollmentId: string;
  requestId: string;
}
let fx: Fixture;

async function fixture(): Promise<Fixture> {
  if (fx) return fx;
  const a = await makeOrg(pool, "Org A");
  const b = await makeOrg(pool, "Org B");
  const s = await call("POST", "/v1/sessions", a.coach, { name: "A practice", synthetic: true, field: SYNTHETIC_DEMO_FIELD });
  const sessionId = s.json().id as string;
  const d = await call("POST", `/v1/sessions/${sessionId}/devices`, a.coach, {
    deviceId: "dev-1", athleteId: "ath-a1", athleteLabel: "A athlete", marker: "1", team: "A varsity", expectedIntervalS: 1, synthetic: true,
    capabilities: { position: true, speed: true, heading: false, hr: false, battery: false },
  });
  expect(d.statusCode).toBe(201);
  const deviceCredential = d.json().credential as string;
  expect(deviceCredential).toMatch(/^kd_/);
  const t = await call("POST", "/v1/telemetry", { authorization: `Bearer ${deviceCredential}` }, {
    schema: TELEMETRY_SCHEMA_ID, sessionId, deviceId: "dev-1",
    samples: [0, 1, 2].map((i) => ({ seq: i, t: new Date(Date.UTC(2026, 0, 11, 15, 0, i)).toISOString(), ...fieldToGeo({ x: 40 + i, y: 20 }, SYNTHETIC_DEMO_FIELD), hAcc: 3, synthetic: true })),
  });
  expect(t.statusCode).toBe(202);
  const collectionId = (await call("POST", "/v1/playbook/collections", a.coach, { name: "A plays" })).json().id as string;
  const doc = newPlay("A secret play", "gun-2x2");
  const z = doc.players.find((p) => p.label === "Z")!;
  doc.actions.push(actionFromTemplate(doc, z.id, ROUTES.find((r) => r.id === "go")!, z));
  const playId = (await call("POST", `/v1/playbook/collections/${collectionId}/plays`, a.coach, { document: doc })).json().id as string;
  const team = await call("POST", "/v1/lab/teams", a.coach, { name: "A lab team", generate: { seed: 3 } });
  expect(team.statusCode).toBe(201);
  // A recorded Lab run of organization A (written directly: no run is started in these tests).
  const runSession = (await call("POST", "/v1/sessions", a.coach, { name: "A run", synthetic: true, field: SYNTHETIC_DEMO_FIELD })).json().id as string;
  const runId = "run_security_a";
  await pool.query(
    `INSERT INTO lab_run (id, name, session_id, spec, team, sim_start, duration_s, devices, rate, status) VALUES ($1, 'A run', $2, $3, NULL, now(), 60, '[]', 1, 'completed')`,
    [runId, runSession, JSON.stringify({ scenario: "routes", minutes: 1, athletes: 2, seed: 1, team: null, device: { profile: "ideal" }, failures: [] })],
  );
  const tok = await call("POST", "/v1/admin/tokens", a.admin, { name: "A script", role: "coach" });
  // P07-M02: a team, season and roster athlete, and a game with a note and a substitution.
  const rosterTeamId = (await call("POST", "/v1/teams", a.coach, { name: "A roster team", synthetic: true })).json().id as string;
  const seasonId = (await call("POST", `/v1/teams/${rosterTeamId}/seasons`, a.coach, { name: "A fall", startsOn: "2026-08-01" })).json().id as string;
  const entry = await call("POST", `/v1/seasons/${seasonId}/roster`, a.coach, { schoolRef: "A-0001", displayName: "A rostered athlete", jersey: "12" });
  expect(entry.statusCode).toBe(201);
  const athleteId = entry.json().athleteId as string;
  const game = await call("POST", "/v1/sessions", a.coach, { name: "A game", synthetic: true, field: SYNTHETIC_DEMO_FIELD, kind: "game", seasonId, opponent: "A rival" });
  expect(game.statusCode).toBe(201);
  const noteId = (await call("POST", `/v1/sessions/${game.json().id}/notes`, a.coach, { body: "A private note" })).json().id as string;
  const subId = (await call("POST", `/v1/sessions/${game.json().id}/substitutions`, a.coach, { inAthleteId: athleteId })).json().id as string;
  // P07-M03: a venue with a calibrated field.
  const venueId = (await call("POST", "/v1/venues", a.coach, { name: "A home stadium", synthetic: true })).json().id as string;
  const fieldId = (await call("POST", `/v1/venues/${venueId}/fields`, a.coach, { name: "A main field", kind: "american_football" })).json().id as string;
  const calibrated = await call("PUT", `/v1/fields/${fieldId}/calibration`, a.coach, { method: "manual", ...SYNTHETIC_DEMO_FIELD, source: "synthetic", expectedRevision: 0 });
  expect(calibrated.statusCode).toBe(200);
  // P07-M04: a consent record, an invitation and a join waiting for approval.
  const consent = await call("POST", `/v1/roster-athletes/${athleteId}/consents`, a.coach, { givenBy: "parent_guardian", method: "synthetic", givenOn: "2026-08-01" });
  expect(consent.statusCode).toBe(201);
  const invite = await call("POST", `/v1/sessions/${game.json().id}/enrollments`, a.coach, { kind: "invite", athleteId });
  expect(invite.statusCode).toBe(201);
  const code = (await call("POST", `/v1/sessions/${sessionId}/enrollments`, a.coach, { kind: "session_code" })).json().code as string;
  const join = await call("POST", "/v1/enroll/claim", {}, {
    code, identityConfirmed: true, disclosureVersion: TRACKING_DISCLOSURE.version, disclosureAcknowledged: true, participant: { label: "A joiner", marker: "J" },
    device: { clientKind: "browser", clientLabel: "Phone", capabilities: { position: true, speed: false, heading: false, hr: false, battery: false }, expectedIntervalS: 1 },
  });
  expect(join.statusCode).toBe(202);
  fx = {
    a, b, sessionId, deviceCredential, collectionId, playId, teamId: team.json().id, runId, tokenId: tok.json().token.id, rosterTeamId, seasonId, athleteId, noteId, subId, venueId, fieldId,
    consentId: consent.json().id, enrollmentId: invite.json().enrollment.id, requestId: join.json().requestId,
  };
  return fx;
}

/** Routes whose parameter names a record that the handler itself filters by organization (no `owner`). */
const FILTERED_IN_HANDLER = new Set(["/v1/athletes/:id/history", "/v1/admin/accounts/:id", "/v1/admin/accounts/:id/password", "/v1/admin/tokens/:id"]);

function urlFor(route: string, f: Fixture): string {
  const id = route.startsWith("/v1/sessions/") ? f.sessionId
    : route.startsWith("/v1/lab/teams/") ? f.teamId
    : route.startsWith("/v1/lab/runs/") ? f.runId
    : route.startsWith("/v1/playbook/collections/") ? f.collectionId
    : route.startsWith("/v1/playbook/plays/") ? f.playId
    : route.startsWith("/v1/athletes/") ? "ath-a1"
    : route.startsWith("/v1/admin/accounts/") ? f.a.accounts.coach.id
    : route.startsWith("/v1/admin/tokens/") ? f.tokenId
    : route.startsWith("/v1/teams/") ? f.rosterTeamId
    : route.startsWith("/v1/seasons/") ? f.seasonId
    : route.startsWith("/v1/roster-athletes/") ? f.athleteId
    : route.startsWith("/v1/venues/") ? f.venueId
    : route.startsWith("/v1/fields/") ? f.fieldId
    : route.startsWith("/v1/enrollments/") ? f.enrollmentId
    : route.startsWith("/v1/consents/") ? f.consentId
    : "";
  return route.replace(":id", id).replace(":sessionId", f.sessionId).replace(":deviceId", "dev-1").replace(":rep", "rep_none")
    .replace(":athleteId", f.athleteId).replace(":noteId", f.noteId).replace(":subId", f.subId).replace(":requestId", f.requestId);
}

describe("organization isolation and roles, route by route", () => {
  it("has an access policy on every route; routes naming a record check its organization", () => {
    const routes = routePolicies(app);
    expect(routes.length).toBeGreaterThan(60);
    for (const r of routes) {
      if (!r.url.includes(":")) continue;
      expect(r.owner !== null || FILTERED_IN_HANDLER.has(r.url), `${r.method} ${r.url}`).toBe(true);
    }
    const open = routes.filter((r) => r.access === "public").map((r) => `${r.method} ${r.url}`);
    expect(open.sort()).toEqual(["GET /health", "GET /v1/auth/status", "HEAD /health", "HEAD /v1/auth/status", "POST /v1/auth/setup", "POST /v1/auth/signin", "POST /v1/auth/signout",
      "POST /v1/enroll/claim", "POST /v1/enroll/lookup", "POST /v1/enroll/poll"]);
    expect(routes.filter((r) => r.access === "device").map((r) => `${r.method} ${r.url}`).sort())
      .toEqual(["GET /v1/device/session", "HEAD /v1/device/session", "POST /v1/telemetry"]);
  });

  it("refuses every non-public route without credentials", async () => {
    const f = await fixture();
    for (const r of routePolicies(app).filter((x) => x.access !== "public" && x.method !== "HEAD")) {
      const res = await call(r.method as "GET", urlFor(r.url, f), {}, r.method === "GET" ? undefined : {});
      expect(res.statusCode, `${r.method} ${r.url}`).toBe(401);
    }
  });

  it("answers organization B's administrator on organization A's records exactly as if they did not exist, and changes nothing", async () => {
    const f = await fixture();
    const secrets = [f.sessionId, f.collectionId, f.playId, f.teamId, f.runId, f.tokenId, "A secret play", "A athlete", "ath-a1", f.a.accounts.coach.username,
      f.rosterTeamId, f.seasonId, f.athleteId, "A rostered athlete", "A-0001", "A private note", "A rival", f.venueId, f.fieldId, "A home stadium", "A main field",
      f.consentId, f.enrollmentId, f.requestId, "A joiner"];
    for (const r of routePolicies(app).filter((x) => x.url.includes(":") && x.method !== "HEAD")) {
      const res = await call(r.method as "GET", urlFor(r.url, f), f.b.admin, r.method === "GET" || r.method === "DELETE" ? undefined : {});
      const where = `${r.method} ${r.url}`;
      expect(res.statusCode, where).toBeGreaterThanOrEqual(400);
      if (r.owner) expect(res.statusCode, where).toBe(404);
      else expect([400, 404], where).toContain(res.statusCode);
      for (const s of secrets) expect(res.body.includes(s), `${where} leaks ${s}`).toBe(false);
    }
    // Organization A's records are untouched.
    const a = f.a.coach;
    expect((await call("GET", `/v1/sessions/${f.sessionId}`, a)).json().session.endedAt).toBeNull();
    expect((await call("GET", `/v1/playbook/plays/${f.playId}`, a)).statusCode).toBe(200);
    expect((await call("GET", `/v1/lab/teams/${f.teamId}`, a)).statusCode).toBe(200);
    const season = (await call("GET", `/v1/seasons/${f.seasonId}`, a)).json();
    expect(season.roster.map((e: { athleteId: string }) => e.athleteId)).toEqual([f.athleteId]);
    expect((await call("GET", `/v1/teams/${f.rosterTeamId}`, a)).json().team.name).toBe("A roster team");
    const venue = (await call("GET", `/v1/venues/${f.venueId}`, a)).json();
    expect(venue.fields.map((x: { id: string; calibration: { bearingDeg: number } }) => [x.id, x.calibration.bearingDeg])).toEqual([[f.fieldId, SYNTHETIC_DEMO_FIELD.bearingDeg]]);
    expect((await call("GET", "/v1/admin/tokens", f.a.admin)).json().tokens.find((t: { id: string }) => t.id === f.tokenId).revokedAt).toBeNull();
    expect((await call("GET", "/v1/admin/accounts", f.a.admin)).json().accounts.every((x: { disabled: boolean }) => !x.disabled)).toBe(true);
    // Every attempt on an owned record is in B's audit, none in A's.
    const crossB = await audit(f.b.orgId, "access.other_organization");
    expect(crossB.length).toBe(routePolicies(app).filter((x) => x.owner && x.method !== "HEAD").length);
    expect(await audit(f.a.orgId, "access.other_organization")).toHaveLength(0);
  });

  it("lists only the caller's organization", async () => {
    const f = await fixture();
    const lists = ["/v1/sessions", "/v1/teams", "/v1/venues", "/v1/fields", "/v1/athletes", "/v1/team/sessions", "/v1/playbook", "/v1/lab/teams", "/v1/lab/runs", "/v1/admin/accounts", "/v1/admin/tokens", "/v1/admin/audit"];
    for (const l of lists) {
      const res = await call("GET", l, f.b.admin);
      expect(res.statusCode, l).toBe(200);
      // B's audit names the ids B itself tried (above); it must hold nothing else of A's.
      const ids = l === "/v1/admin/audit" ? [] : [f.sessionId, f.collectionId, f.teamId, f.runId, f.tokenId, "ath-a1", f.rosterTeamId, f.seasonId, f.athleteId, f.venueId, f.fieldId];
      for (const s of [...ids, "A home stadium", "A main field", "A roster team", "A rostered athlete", "A-0001", "A varsity", "A practice", "A secret play", f.a.accounts.admin.username]) {
        expect(res.body.includes(s), `${l} leaks ${s}`).toBe(false);
      }
      expect((await call("GET", l, f.a.admin)).statusCode).toBe(200);
    }
    expect((await call("GET", "/v1/sessions", f.a.viewer)).json().sessions.map((s: { id: string }) => s.id)).toContain(f.sessionId);
  });

  it("refuses the live connection without credentials or from another organization", async () => {
    const f = await fixture();
    const open = (headers: Headers) =>
      new Promise<number>((resolve) => {
        const ws = new WebSocket(`${baseWs}/v1/sessions/${f.sessionId}/live`, { headers });
        ws.on("open", () => {
          ws.close();
          resolve(101);
        });
        ws.on("unexpected-response", (_req, res) => resolve(res.statusCode ?? 0));
        ws.on("error", () => resolve(-1));
      });
    expect(await open({})).toBe(401);
    expect(await open(f.b.viewer)).toBe(404);
    expect(await open({ ...f.a.viewer })).toBe(101);
  });

  it("gives each role what it needs and no more", async () => {
    const f = await fixture();
    const s = { name: "Role test", synthetic: true, field: SYNTHETIC_DEMO_FIELD };
    expect((await call("POST", "/v1/sessions", f.a.viewer, s)).statusCode).toBe(403);
    expect((await call("GET", `/v1/sessions/${f.sessionId}/export`, f.a.viewer)).statusCode).toBe(403);
    expect((await call("GET", `/v1/sessions/${f.sessionId}/metrics`, f.a.viewer)).statusCode).toBe(200);
    expect((await call("GET", "/v1/admin/accounts", f.a.coach)).statusCode).toBe(403);
    expect((await call("GET", "/v1/admin/audit", f.a.viewer)).statusCode).toBe(403);
    expect((await call("POST", "/v1/sessions", f.a.coach, s)).statusCode).toBe(201);
    expect((await call("GET", "/v1/admin/audit", f.a.admin)).statusCode).toBe(200);
    const denied = await audit(f.a.orgId, "access.denied");
    expect(denied.some((d) => d.detail.needs === "admin" && d.detail.role === "coach")).toBe(true);
  });
});

describe("device credentials", () => {
  it("are valid for one device in one session only, can only send telemetry, and stop when the session ends", async () => {
    const f = await fixture();
    const cred = { authorization: `Bearer ${f.deviceCredential}` };
    const batch = (sessionId: string, deviceId = "dev-1", seq = 10) => ({
      schema: TELEMETRY_SCHEMA_ID, sessionId, deviceId, samples: [{ seq, t: new Date(Date.UTC(2026, 0, 11, 15, 0, 10)).toISOString(), x: 10, y: 10, synthetic: true }],
    });
    expect((await call("POST", "/v1/telemetry", cred, batch(f.sessionId))).statusCode).toBe(202);
    // P08-R01 (#204): the device may ask about its own session, and only that.
    const status = await call("GET", "/v1/device/session", cred);
    expect(status.statusCode).toBe(200);
    expect(status.json()).toEqual({ sessionId: f.sessionId, deviceId: "dev-1", state: "active" });
    expect((await call("GET", "/v1/device/session", f.a.admin)).statusCode).toBe(403);
    expect((await call("GET", "/v1/device/session", {})).statusCode).toBe(401);
    expect((await call("POST", "/v1/telemetry", cred, batch(f.sessionId, "dev-2"))).statusCode).toBe(403);
    const other = (await call("POST", "/v1/sessions", f.a.coach, { name: "Other", synthetic: true, field: SYNTHETIC_DEMO_FIELD })).json().id as string;
    expect((await call("POST", "/v1/telemetry", cred, batch(other))).statusCode).toBe(403);
    // Coaches and administrators cannot send telemetry; devices cannot read.
    expect((await call("POST", "/v1/telemetry", f.a.admin, batch(f.sessionId))).statusCode).toBe(403);
    expect((await call("GET", `/v1/sessions/${f.sessionId}`, cred)).statusCode).toBe(403);
    expect((await call("GET", "/v1/sessions", { authorization: "Bearer kd_not-a-credential" })).statusCode).toBe(401);
    // A new credential replaces the old one.
    const re = await call("POST", `/v1/sessions/${f.sessionId}/devices/dev-1/credential`, f.a.coach);
    expect(re.statusCode).toBe(201);
    expect((await call("POST", "/v1/telemetry", cred, batch(f.sessionId, "dev-1", 11))).statusCode).toBe(401);
    expect((await call("GET", "/v1/device/session", cred)).statusCode).toBe(401);
    const fresh = { authorization: `Bearer ${re.json().credential}` };
    expect((await call("POST", "/v1/telemetry", fresh, batch(f.sessionId, "dev-1", 12))).statusCode).toBe(202);
    // Tracking ends with the session.
    expect((await call("POST", `/v1/sessions/${other}/end`, f.a.coach)).statusCode).toBe(200);
    const d = await call("POST", `/v1/sessions/${other}/devices`, f.a.coach, {
      deviceId: "dev-9", athleteId: "ath-9", athleteLabel: "Nine", marker: "9", expectedIntervalS: 1, synthetic: true,
      capabilities: { position: true, speed: false, heading: false, hr: false, battery: false },
    });
    expect(d.statusCode).toBe(409);
    expect((await call("POST", `/v1/sessions/${f.sessionId}/end`, f.a.coach)).statusCode).toBe(200);
    // Measured after the end: refused. (Measured before the end, a late upload is still taken: api.test.ts.)
    const afterEnd = batch(f.sessionId, "dev-1", 13);
    afterEnd.samples[0]!.t = new Date(Date.now() + 60_000).toISOString();
    expect((await call("POST", "/v1/telemetry", fresh, afterEnd)).statusCode).toBe(409);
    const ended = await call("GET", "/v1/device/session", fresh);
    expect(ended.statusCode).toBe(409);
    expect(ended.json()).toEqual({ error: "session_ended" });
    expect((await call("POST", `/v1/sessions/${f.sessionId}/devices/dev-1/credential`, f.a.coach)).statusCode).toBe(409);
    const authorized = await audit(f.a.orgId, "device.authorize");
    expect(authorized.length).toBeGreaterThanOrEqual(2);
  });
});

describe("API tokens and accounts", () => {
  it("shows a token's secret once, never stores it, and stops it when revoked", async () => {
    const f = await fixture();
    const r = await call("POST", "/v1/admin/tokens", f.a.admin, { name: "Simulator", role: "coach", expiresInDays: 30 });
    expect(r.statusCode).toBe(201);
    const { token, secret } = r.json() as { token: { id: string; hint: string }; secret: string };
    expect(secret).toMatch(/^kt_/);
    expect(secret.endsWith(token.hint)).toBe(true);
    const list = await call("GET", "/v1/admin/tokens", f.a.admin);
    expect(list.body.includes(secret)).toBe(false);
    const h = { authorization: `Bearer ${secret}` };
    expect((await call("GET", "/v1/sessions", h)).statusCode).toBe(200);
    expect((await call("POST", "/v1/admin/tokens", f.a.coach, { name: "x", role: "admin" })).statusCode).toBe(403);
    expect((await call("DELETE", `/v1/admin/tokens/${token.id}`, f.a.admin)).statusCode).toBe(204);
    expect((await call("GET", "/v1/sessions", h)).statusCode).toBe(401);
  });

  it("lists each token's effective state and role, matching what the server allows (audit #101)", async () => {
    const f = await fixture();
    const acc = await call("POST", "/v1/admin/accounts", f.a.admin, { username: "inv.owner", displayName: "Inventory owner", role: "admin", password: TEST_PASSWORD });
    expect(acc.statusCode).toBe(201);
    const owner = cookieOf(await call("POST", "/v1/auth/signin", {}, { username: "inv.owner", password: TEST_PASSWORD })).value;
    const made = await call("POST", "/v1/admin/tokens", { cookie: `kinetics_session=${owner}` }, { name: "Inventory tool", role: "admin", expiresInDays: 30 });
    expect(made.statusCode).toBe(201);
    const { token, secret } = made.json() as { token: { id: string }; secret: string };
    const h = { authorization: `Bearer ${secret}` };
    const listed = async () => {
      const page = (await call("GET", "/v1/admin/tokens?state=all&limit=200", f.a.admin)).json();
      expect(Date.parse(page.serverTime)).not.toBeNaN();
      return page.tokens.find((t: { id: string }) => t.id === token.id) as { state: string; role: string; effectiveRole: string; ownerDisabled: boolean; usable: boolean };
    };
    const works = async () => (await call("GET", "/v1/admin/accounts", h)).statusCode;
    expect(await listed()).toMatchObject({ state: "active", role: "admin", effectiveRole: "admin", ownerDisabled: false, usable: true });
    expect(await works()).toBe(200);
    // Role lowered: the token is capped, in the inventory as on the server.
    expect((await call("PUT", `/v1/admin/accounts/${acc.json().id}`, f.a.admin, { role: "viewer" })).statusCode).toBe(200);
    expect(await listed()).toMatchObject({ role: "admin", effectiveRole: "viewer", usable: true });
    expect(await works()).toBe(403);
    expect((await call("GET", "/v1/sessions", h)).statusCode).toBe(200);
    // Disabled: not usable, whatever its own state.
    expect((await call("PUT", `/v1/admin/accounts/${acc.json().id}`, f.a.admin, { disabled: true })).statusCode).toBe(200);
    expect(await listed()).toMatchObject({ state: "active", ownerDisabled: true, usable: false });
    expect((await call("GET", "/v1/sessions", h)).statusCode).toBe(401);
    // Re-enabled and given back the role: usable again with its own role.
    expect((await call("PUT", `/v1/admin/accounts/${acc.json().id}`, f.a.admin, { disabled: false, role: "admin" })).statusCode).toBe(200);
    expect(await listed()).toMatchObject({ effectiveRole: "admin", ownerDisabled: false, usable: true });
    expect(await works()).toBe(200);
    // Expiry boundary: at expires_at the token is expired (the server's rule is expires_at > now()).
    await pool.query("UPDATE api_token SET expires_at = now() + interval '1 hour' WHERE id = $1", [token.id]);
    expect((await listed()).usable).toBe(true);
    await pool.query("UPDATE api_token SET expires_at = now() WHERE id = $1", [token.id]);
    expect(await listed()).toMatchObject({ state: "expired", usable: false });
    expect((await call("GET", "/v1/sessions", h)).statusCode).toBe(401);
    expect(JSON.stringify(await listed())).not.toContain(secret);
  });

  it("caps a token at its account's current role, and disabling an account stops its tokens and sign-ins", async () => {
    const f = await fixture();
    const acc = await call("POST", "/v1/admin/accounts", f.a.admin, { username: "asst.coach", displayName: "Assistant", role: "coach", password: TEST_PASSWORD });
    expect(acc.statusCode).toBe(201);
    expect((await call("POST", "/v1/admin/accounts", f.a.admin, { username: "asst.coach", displayName: "Again", role: "coach", password: TEST_PASSWORD })).statusCode).toBe(409);
    const id = acc.json().id as string;
    const signin = await call("POST", "/v1/auth/signin", {}, { username: "asst.coach", password: TEST_PASSWORD });
    const cookie = { cookie: `kinetics_session=${cookieOf(signin).value}` };
    const tok = (await pool.query<{ id: string }>("SELECT id FROM account WHERE username = 'asst.coach'")).rows[0]!.id;
    expect(tok).toBe(id);
    const { secret } = await (await import("../src/auth/repo")).createApiToken(pool, { orgId: f.a.orgId, accountId: id, name: "asst", role: "coach", expiresAt: null });
    const h = { authorization: `Bearer ${secret}` };
    const s = { name: "x", synthetic: true, field: SYNTHETIC_DEMO_FIELD };
    expect((await call("POST", "/v1/sessions", h, s)).statusCode).toBe(201);
    expect((await call("PUT", `/v1/admin/accounts/${id}`, f.a.admin, { role: "viewer" })).statusCode).toBe(200);
    expect((await call("POST", "/v1/sessions", h, s)).statusCode).toBe(403);
    expect((await call("POST", "/v1/sessions", cookie, s)).statusCode).toBe(403);
    expect((await call("PUT", `/v1/admin/accounts/${id}`, f.a.admin, { disabled: true })).statusCode).toBe(200);
    expect((await call("GET", "/v1/sessions", h)).statusCode).toBe(401);
    expect((await call("GET", "/v1/sessions", cookie)).statusCode).toBe(401);
    expect((await call("POST", "/v1/auth/signin", {}, { username: "asst.coach", password: TEST_PASSWORD })).statusCode).toBe(401);
    const updates = await audit(f.a.orgId, "account.update");
    expect(updates.map((u) => u.detail)).toEqual(expect.arrayContaining([expect.objectContaining({ role: { from: "coach", to: "viewer" } }), expect.objectContaining({ disabled: true })]));
  });

  it("never leaves an organization without an active administrator, and lets an administrator reset a password", async () => {
    const f = await fixture();
    const admins = (await call("GET", "/v1/admin/accounts", f.b.admin)).json().accounts.filter((a: { role: string }) => a.role === "admin");
    expect(admins).toHaveLength(1);
    expect((await call("PUT", `/v1/admin/accounts/${admins[0].id}`, f.b.admin, { role: "coach" })).json().error).toBe("last_admin");
    expect((await call("PUT", `/v1/admin/accounts/${admins[0].id}`, f.b.admin, { disabled: true })).json().error).toBe("last_admin");
    const target = f.b.accounts.viewer;
    const before = cookieOf(await call("POST", "/v1/auth/signin", {}, { username: target.username, password: TEST_PASSWORD })).value;
    expect((await call("POST", `/v1/admin/accounts/${target.id}/password`, f.b.admin, { password: "a brand new temporary passphrase" })).statusCode).toBe(204);
    expect((await call("GET", "/v1/sessions", { cookie: `kinetics_session=${before}` })).statusCode).toBe(401);
    expect((await call("POST", "/v1/auth/signin", {}, { username: target.username, password: "a brand new temporary passphrase" })).statusCode).toBe(200);
  });
});

describe("access audit", () => {
  it("records a history read that failed as failed, and one that completed as ok (audit #94)", async () => {
    const f = await fixture();
    let broken = false;
    const failing = await buildApp({
      pool, config: { WEB_ORIGIN: WEB, LOG_LEVEL: "silent" }, auth: TEST_AUTH,
      now: () => {
        if (broken) throw new Error("injected failure while computing");
        return new Date();
      },
    });
    try {
      const read = () => failing.inject({ method: "GET", url: "/v1/athletes/ath-a1/history", headers: f.a.viewer });
      const before = (await audit(f.a.orgId, "athlete.history_read")).length;
      broken = true;
      expect((await read()).statusCode).toBe(500);
      broken = false;
      expect((await read()).statusCode).toBe(200);
      const after = (await audit(f.a.orgId, "athlete.history_read")).slice(before);
      expect(after.map((e) => [e.outcome, e.detail.reason ?? null])).toEqual([["failed", "error"], ["ok", null]]);
      expect(after.every((e) => e.target_id === "ath-a1" && !JSON.stringify(e.detail).includes("A athlete"))).toBe(true);
    } finally {
      await failing.close();
    }
  });

  it("records exports, reads of athlete history and administrative changes, and never a secret", async () => {
    const f = await fixture();
    expect((await call("GET", `/v1/sessions/${f.sessionId}/export?format=json`, f.a.coach)).statusCode).toBe(200);
    expect((await call("GET", "/v1/athletes/ath-a1/history", f.a.viewer)).statusCode).toBe(200);
    const page = await call("GET", "/v1/admin/audit?limit=500", f.a.admin);
    const events = page.json().events as { action: string; actor: string; targetId: string | null }[];
    const actions = new Set(events.map((e) => e.action));
    for (const a of ["session.create", "device.authorize", "session.export", "athlete.history_read", "token.create", "account.create", "account.update", "access.denied"]) {
      expect(actions.has(a), a).toBe(true);
    }
    expect(events.find((e) => e.action === "athlete.history_read")).toMatchObject({ actor: "token:test viewer", targetId: "ath-a1" });
    // Audit #94: an export is recorded as started and, separately, as sent (same exportId).
    const exp = events.filter((e) => e.action.startsWith("session.export")).reverse();
    expect(exp.map((e) => e.action)).toEqual(["session.export", "session.export_end"]);
    const all = (await pool.query<{ row: string }>("SELECT row_to_json(a)::text AS row FROM audit_event a")).rows.map((r) => r.row).join("\n");
    expect(all).not.toMatch(/k[tds]_[A-Za-z0-9_-]{20,}/);
    expect(all).not.toContain(TEST_PASSWORD);
    // Filtered and paged.
    const signins = (await call("GET", "/v1/admin/audit?action=auth.&limit=2", f.a.admin)).json();
    expect(signins.events.every((e: { action: string }) => e.action.startsWith("auth."))).toBe(true);
    expect((await call("GET", "/v1/admin/audit?limit=9999", f.a.admin)).statusCode).toBe(400);
  });
});

describe("administrators under concurrent changes (audit #86)", () => {
  const audited = (orgId: string) => () => ({ orgId, actor: null, action: "account.update", outcome: "ok" as const });
  const enabledAdmins = async (orgId: string) =>
    Number((await pool.query("SELECT count(*) FROM account WHERE org_id = $1 AND role = 'admin' AND NOT disabled", [orgId])).rows[0].count);

  it("keeps an enabled administrator when two are demoted or disabled at the same time", async () => {
    const authRepo = await import("../src/auth/repo");
    for (let i = 0; i < 8; i++) {
      const o = await makeOrg(pool, `Race ${i}`);
      const second = await call("POST", "/v1/admin/accounts", o.admin, { username: `second.${i}.${Date.now().toString(36)}`, displayName: "Second", role: "admin", password: TEST_PASSWORD });
      expect(second.statusCode).toBe(201);
      // On separate connections: demote the first, disable the second.
      const [x, y] = await Promise.all([
        authRepo.updateAccountGuarded(pool, o.orgId, o.accounts.admin.id, { role: "coach" }, audited(o.orgId)),
        authRepo.updateAccountGuarded(pool, o.orgId, second.json().id, { disabled: true }, audited(o.orgId)),
      ]);
      const outcomes = [x, y].map((r) => ("conflict" in r ? r.conflict : "ok")).sort();
      expect(outcomes).toEqual(["last_admin", "ok"]);
      expect(await enabledAdmins(o.orgId)).toBe(1);
    }
  });

  it("answers the losing request through the API with an actionable conflict", async () => {
    const o = await makeOrg(pool, "Race API");
    const s = (await call("POST", "/v1/admin/accounts", o.admin, { username: `second.api.${Date.now().toString(36)}`, displayName: "Second", role: "admin", password: TEST_PASSWORD })).json();
    const third = (await call("POST", "/v1/admin/accounts", o.admin, { username: `third.api.${Date.now().toString(36)}`, displayName: "Third", role: "coach", password: TEST_PASSWORD })).json();
    // Re-enabling and promoting count: disable the second, enable it again, then promote the third.
    expect((await call("PUT", `/v1/admin/accounts/${s.id}`, o.admin, { disabled: true })).statusCode).toBe(200);
    expect((await call("PUT", `/v1/admin/accounts/${s.id}`, o.admin, { disabled: false })).statusCode).toBe(200);
    expect((await call("PUT", `/v1/admin/accounts/${third.id}`, o.admin, { role: "admin" })).statusCode).toBe(200);
    const rs = await Promise.all([s.id, third.id, o.accounts.admin.id].map((id) => call("PUT", `/v1/admin/accounts/${id}`, o.admin, { disabled: true })));
    // The caller's own account may be among those disabled first: then its later request is no longer an administrator's.
    const codes = rs.map((r) => r.statusCode);
    expect(codes.filter((c) => c === 200).length).toBeGreaterThanOrEqual(1);
    expect(codes.filter((c) => c === 200).length).toBeLessThanOrEqual(2);
    expect(codes.every((c) => c === 200 || c === 409 || c === 401 || c === 403)).toBe(true);
    for (const r of rs.filter((x) => x.statusCode === 409)) expect(r.json()).toMatchObject({ error: "last_admin", message: expect.stringContaining("another account") });
    expect(await enabledAdmins(o.orgId)).toBeGreaterThanOrEqual(1);
    // One success event per committed change, none for refused ones.
    const events = Number((await pool.query("SELECT count(*) FROM audit_event WHERE org_id = $1 AND action = 'account.update' AND detail ? 'disabled' AND (detail->>'disabled')::boolean", [o.orgId])).rows[0].count);
    expect(events).toBe(1 + codes.filter((c) => c === 200).length); // + the first disable above
  });

  it("serializes changes per organization only: another organization's changes do not wait", async () => {
    const authRepo = await import("../src/auth/repo");
    const x = await makeOrg(pool, "Locked X");
    const y = await makeOrg(pool, "Free Y");
    const held = await pool.connect();
    try {
      await held.query("BEGIN");
      await held.query("SELECT id FROM organization WHERE id = $1 FOR UPDATE", [x.orgId]);
      const inY = authRepo.updateAccountGuarded(pool, y.orgId, y.accounts.coach.id, { role: "viewer" }, audited(y.orgId));
      const inX = authRepo.updateAccountGuarded(pool, x.orgId, x.accounts.coach.id, { role: "viewer" }, audited(x.orgId));
      const later = (ms: number) => new Promise((r) => setTimeout(() => r("waiting"), ms));
      expect(await Promise.race([inY.then(() => "done"), later(2_000)])).toBe("done");
      expect(await Promise.race([inX.then(() => "done"), later(300)])).toBe("waiting");
      await held.query("COMMIT");
      expect(await inX).toMatchObject({ after: { role: "viewer" } });
    } finally {
      held.release();
    }
  });
});

describe("administrative changes and their audit events commit together (audit #87)", () => {
  /** Makes writing the audit event of `action` fail, as a full disk or a lost connection would. */
  const failAudit = async (action: string | null) => {
    await pool.query("CREATE TABLE IF NOT EXISTS audit_fail (action text PRIMARY KEY)");
    await pool.query(`CREATE OR REPLACE FUNCTION audit_fail_fn() RETURNS trigger AS $$
      BEGIN IF EXISTS (SELECT 1 FROM audit_fail WHERE action = NEW.action) THEN RAISE EXCEPTION 'injected audit failure'; END IF; RETURN NEW; END $$ LANGUAGE plpgsql`);
    await pool.query("DROP TRIGGER IF EXISTS audit_fail_tr ON audit_event");
    await pool.query("CREATE TRIGGER audit_fail_tr BEFORE INSERT ON audit_event FOR EACH ROW EXECUTE FUNCTION audit_fail_fn()");
    await pool.query("DELETE FROM audit_fail");
    if (action) await pool.query("INSERT INTO audit_fail (action) VALUES ($1)", [action]);
  };
  const events = async (orgId: string, action: string) =>
    (await pool.query<{ target_id: string | null; detail: Record<string, unknown> }>("SELECT target_id, detail FROM audit_event WHERE org_id = $1 AND action = $2", [orgId, action])).rows;
  afterAll(async () => {
    await pool.query("DROP TRIGGER IF EXISTS audit_fail_tr ON audit_event");
  });

  it("an account is created only with its event; a retry records it once", async () => {
    const o = await makeOrg(pool, "Audit accounts");
    const username = `fail.acc.${Date.now().toString(36)}`;
    const body = { username, displayName: "Failing", role: "coach", password: TEST_PASSWORD };
    await failAudit("account.create");
    expect((await call("POST", "/v1/admin/accounts", o.admin, body)).statusCode).toBe(500);
    expect((await pool.query("SELECT 1 FROM account WHERE username = $1", [username])).rowCount).toBe(0);
    await failAudit(null);
    const ok = await call("POST", "/v1/admin/accounts", o.admin, body);
    expect(ok.statusCode).toBe(201);
    expect((await events(o.orgId, "account.create")).filter((e) => e.target_id === ok.json().id)).toHaveLength(1);
    // A role change and a password reset likewise.
    await failAudit("account.update");
    expect((await call("PUT", `/v1/admin/accounts/${ok.json().id}`, o.admin, { role: "viewer" })).statusCode).toBe(500);
    expect((await pool.query("SELECT role FROM account WHERE id = $1", [ok.json().id])).rows[0].role).toBe("coach");
    await failAudit("account.password_reset");
    const hash = (await pool.query("SELECT password_hash FROM account WHERE id = $1", [ok.json().id])).rows[0].password_hash;
    expect((await call("POST", `/v1/admin/accounts/${ok.json().id}/password`, o.admin, { password: "another temporary passphrase" })).statusCode).toBe(500);
    expect((await pool.query("SELECT password_hash FROM account WHERE id = $1", [ok.json().id])).rows[0].password_hash).toBe(hash);
    await failAudit(null);
  });

  it("a token exists only with its event, a revocation is recorded once, and no event holds a secret", async () => {
    const o = await makeOrg(pool, "Audit tokens");
    await failAudit("token.create");
    expect((await call("POST", "/v1/admin/tokens", o.admin, { name: "Failing token", role: "coach", expiresInDays: 1 })).statusCode).toBe(500);
    expect((await pool.query("SELECT 1 FROM api_token WHERE org_id = $1 AND name = 'Failing token'", [o.orgId])).rowCount).toBe(0);
    await failAudit(null);
    const ok = await call("POST", "/v1/admin/tokens", o.admin, { name: "Failing token", role: "coach", expiresInDays: 1 });
    expect(ok.statusCode).toBe(201);
    const { token, secret } = ok.json() as { token: { id: string }; secret: string };
    expect((await events(o.orgId, "token.create")).filter((e) => e.target_id === token.id)).toHaveLength(1);

    await failAudit("token.revoke");
    expect((await call("DELETE", `/v1/admin/tokens/${token.id}`, o.admin)).statusCode).toBe(500);
    expect((await call("GET", "/v1/sessions", { authorization: `Bearer ${secret}` })).statusCode).toBe(200); // still works: nothing changed
    await failAudit(null);
    expect((await call("DELETE", `/v1/admin/tokens/${token.id}`, o.admin)).statusCode).toBe(204);
    expect((await call("DELETE", `/v1/admin/tokens/${token.id}`, o.admin)).statusCode).toBe(204); // repeated: no second event
    expect((await events(o.orgId, "token.revoke")).filter((e) => e.target_id === token.id)).toHaveLength(1);
    const all = (await pool.query<{ row: string }>("SELECT row_to_json(a)::text AS row FROM audit_event a WHERE org_id = $1", [o.orgId])).rows.map((r) => r.row).join("\n");
    expect(all).not.toContain(secret);
  });

  it("a device is registered and authorized only with its event; the coach can simply retry", async () => {
    const o = await makeOrg(pool, "Audit devices");
    const sid = (await call("POST", "/v1/sessions", o.coach, { name: "Audit practice", synthetic: true, field: SYNTHETIC_DEMO_FIELD })).json().id as string;
    const dev = { deviceId: "dev-audit", athleteId: "ath-audit", athleteLabel: "Synthetic", marker: "9", expectedIntervalS: 1, synthetic: true, capabilities: { position: true, speed: true, heading: false, hr: false, battery: false } };
    await failAudit("device.authorize");
    expect((await call("POST", `/v1/sessions/${sid}/devices`, o.coach, dev)).statusCode).toBe(500);
    expect((await pool.query("SELECT 1 FROM session_device WHERE session_id = $1", [sid])).rowCount).toBe(0);
    expect((await pool.query("SELECT 1 FROM device_credential WHERE session_id = $1", [sid])).rowCount).toBe(0);
    await failAudit(null);
    const ok = await call("POST", `/v1/sessions/${sid}/devices`, o.coach, dev);
    expect(ok.statusCode).toBe(201);
    expect((await events(o.orgId, "device.authorize")).filter((e) => e.target_id === `${sid}/dev-audit`)).toHaveLength(1);
    // A new credential: the earlier one keeps working when its event cannot be written.
    await failAudit("device.authorize");
    expect((await call("POST", `/v1/sessions/${sid}/devices/dev-audit/credential`, o.coach)).statusCode).toBe(500);
    expect((await pool.query("SELECT count(*)::int AS n FROM device_credential WHERE session_id = $1 AND revoked_at IS NULL", [sid])).rows[0].n).toBe(1);
    await failAudit(null);
  });

  it("a deletion happens only with its event", async () => {
    const o = await makeOrg(pool, "Audit deletions");
    const col = (await call("POST", "/v1/playbook/collections", o.coach, { name: "To delete" })).json();
    const p = (await call("POST", `/v1/playbook/collections/${col.id}/plays`, o.coach, { document: newPlay("Doomed", "gun-2x2") })).json();
    await failAudit("playbook.play_delete");
    expect((await call("DELETE", `/v1/playbook/plays/${p.id}?collectionId=${col.id}&version=1`, o.coach)).statusCode).toBe(500);
    expect((await call("GET", `/v1/playbook/plays/${p.id}`, o.coach)).statusCode).toBe(200);
    await failAudit("playbook.collection_delete");
    expect((await call("DELETE", `/v1/playbook/collections/${col.id}`, o.coach)).statusCode).toBe(500);
    expect((await call("GET", `/v1/playbook/collections/${col.id}`, o.coach)).statusCode).toBe(200);
    await failAudit(null);
    expect((await call("DELETE", `/v1/playbook/plays/${p.id}?collectionId=${col.id}&version=1`, o.coach)).statusCode).toBe(204);
    expect((await call("DELETE", `/v1/playbook/collections/${col.id}`, o.coach)).statusCode).toBe(204);
    expect(await events(o.orgId, "playbook.play_delete")).toHaveLength(1);
    expect(await events(o.orgId, "playbook.collection_delete")).toHaveLength(1);
  });
});

describe("API token inventory (audit #88)", () => {
  /** `n` token records of the organization's admin, created in this order; the first is the oldest. */
  const seed = async (o: TestOrg, n: number, opts: { sameTime?: boolean; expiredEvery?: number } = {}) => {
    const ids: string[] = [];
    for (let i = 0; i < n; i++) {
      const id = `tok_inv_${o.orgId}_${String(i).padStart(4, "0")}`;
      const at = opts.sameTime ? "2026-01-01T00:00:00Z" : new Date(Date.UTC(2026, 0, 1) + i * 1000).toISOString();
      const expired = opts.expiredEvery && i % opts.expiredEvery === 0;
      await pool.query(
        `INSERT INTO api_token (id, org_id, account_id, name, role, token_hash, hint, created_at, expires_at)
         VALUES ($1, $2, $3, $4, 'coach', sha256(convert_to($1, 'UTF8')), 'abcd', $5, $6)`,
        [id, o.orgId, o.accounts.admin.id, `Fixture ${i}`, at, expired ? "2026-01-02T00:00:00Z" : null],
      );
      ids.push(id);
    }
    return ids;
  };
  const page = (o: TestOrg, q: string) => call("GET", `/v1/admin/tokens?${q}`, o.admin);
  const all = async (o: TestOrg, state: string, limit = 200) => {
    const seen: string[] = [];
    let after: string | null = null;
    for (;;) {
      const r = await page(o, `state=${state}&limit=${limit}${after ? `&after=${after}` : ""}`);
      expect(r.statusCode).toBe(200);
      const b = r.json() as { tokens: { id: string }[]; next: string | null };
      seen.push(...b.tokens.map((t) => t.id));
      if (!b.next) return seen;
      after = b.next;
    }
  };

  it("pages past 200 entries: the oldest active token can be found and revoked", async () => {
    for (const n of [200, 201]) {
      const o = await makeOrg(pool, `Inventory ${n}`);
      const ids = await seed(o, n - 3); // + the admin's, coach's and viewer's own test tokens
      const first = (await page(o, "state=active")).json();
      expect(first.tokens).toHaveLength(100);
      expect(first.counts).toEqual({ active: n, expired: 0, revoked: 0 });
      const listed = await all(o, "active");
      expect(listed).toHaveLength(n);
      expect(new Set(listed).size).toBe(n);
      expect(listed).toContain(ids[0]); // the oldest fixture
      expect((await all(o, "active", 200)).length).toBe(n);
      const firstOf200 = (await page(o, "state=active&limit=200")).json();
      expect(firstOf200.next === null).toBe(n === 200);
      expect((await call("DELETE", `/v1/admin/tokens/${ids[0]}`, o.admin)).statusCode).toBe(204);
      expect((await all(o, "revoked"))).toEqual([ids[0]]);
      expect((await all(o, "active"))).not.toContain(ids[0]);
    }
  });

  it("identical creation times, expired entries and revocations while paging lose and repeat nothing", async () => {
    const o = await makeOrg(pool, "Inventory ties");
    const ids = await seed(o, 30, { sameTime: true, expiredEvery: 4 });
    const expected = (await all(o, "all")).slice().sort();
    expect(expected).toHaveLength(33);
    // Page through everything 7 at a time, revoking tokens on pages already seen and not yet seen.
    const seen: string[] = [];
    let after: string | null = null;
    let round = 0;
    for (;;) {
      const r = (await page(o, `state=all&limit=7${after ? `&after=${after}` : ""}`)).json() as { tokens: { id: string; state: string }[]; next: string | null };
      seen.push(...r.tokens.map((t) => t.id));
      await call("DELETE", `/v1/admin/tokens/${ids[round * 3]}`, o.admin);
      round++;
      if (!r.next) break;
      after = r.next;
    }
    expect(seen.slice().sort()).toEqual(expected);
    expect(new Set(seen).size).toBe(seen.length);
    // States: expired is reported, revoked wins over expired.
    const states = (await page(o, "state=all&limit=200")).json().tokens as { id: string; state: string }[];
    ids.forEach((id, i) => {
      const want = i % 3 === 0 && i / 3 < round ? "revoked" : i % 4 === 0 ? "expired" : "active";
      expect(states.find((t) => t.id === id)!.state, id).toBe(want);
    });
    expect((await all(o, "expired")).slice().sort()).toEqual(states.filter((t) => t.state === "expired").map((t) => t.id).sort());
  });

  it("validates the request, keeps Lab tokens and other organizations out, and never returns a secret", async () => {
    const o = await makeOrg(pool, "Inventory checks");
    const other = await makeOrg(pool, "Inventory other");
    const authRepo = await import("../src/auth/repo");
    const lab = await authRepo.createApiToken(pool, { orgId: o.orgId, accountId: o.accounts.coach.id, name: "Lab run", role: "coach", expiresAt: null, internal: true });
    const r = await page(o, "state=all");
    const body = r.body;
    expect(r.json().tokens.map((t: { name: string }) => t.name)).not.toContain("Lab run");
    expect(body).not.toContain(lab.secret);
    expect(body).not.toMatch(/kt_[A-Za-z0-9_-]{20,}/);
    expect(Object.keys(r.json().tokens[0]).sort()).toEqual(["account", "createdAt", "effectiveRole", "expiresAt", "hint", "id", "lastUsedAt", "name", "ownerDisabled", "revokedAt", "role", "state", "usable"]);
    expect((await page(o, "state=bogus")).statusCode).toBe(400);
    expect((await page(o, "limit=201")).statusCode).toBe(400);
    expect((await page(o, `after=${lab.token.id}`)).json().error).toBe("invalid_after");
    const theirs = (await page(other, "state=all")).json().tokens[0].id as string;
    expect((await page(o, `after=${theirs}`)).statusCode).toBe(400);
  });
});
