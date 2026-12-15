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

/** One organization's records (synthetic), which another organization must never reach. */
interface Records {
  sessionId: string;
  /** The opaque athlete id its device was registered with (athlete history). */
  deviceAthleteId: string;
  deviceCredential: string;
  collectionId: string;
  playId: string;
  repId: string;
  teamId: string;
  runId: string;
  tokenId: string;
  rosterTeamId: string;
  seasonId: string;
  gameId: string;
  athleteId: string;
  noteId: string;
  subId: string;
  venueId: string;
  fieldId: string;
  consentId: string;
  enrollmentId: string;
  requestId: string;
}
/** Organization A's records, and organization B (the outsider). */
interface Fixture extends Records {
  a: TestOrg;
  b: TestOrg;
}
let fx: Fixture;

/** Every kind of record, owned by `o`, with names prefixed by `tag` (synthetic data only). */
async function records(o: TestOrg, tag: string): Promise<Records> {
  const s = await call("POST", "/v1/sessions", o.coach, { name: `${tag} practice`, synthetic: true, field: SYNTHETIC_DEMO_FIELD });
  const sessionId = s.json().id as string;
  const d = await call("POST", `/v1/sessions/${sessionId}/devices`, o.coach, {
    deviceId: "dev-1", athleteId: `ath-${tag.toLowerCase()}1`, athleteLabel: `${tag} athlete`, marker: "1", team: `${tag} varsity`, expectedIntervalS: 1, synthetic: true,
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
  const collectionId = (await call("POST", "/v1/playbook/collections", o.coach, { name: `${tag} plays` })).json().id as string;
  const doc = newPlay(`${tag} secret play`, "gun-2x2");
  const z = doc.players.find((p) => p.label === "Z")!;
  doc.actions.push(actionFromTemplate(doc, z.id, ROUTES.find((r) => r.id === "go")!, z));
  const playId = (await call("POST", `/v1/playbook/collections/${collectionId}/plays`, o.coach, { document: doc })).json().id as string;
  // A real rep (audit #90: not a made-up id), at an explicit spot so no fit is needed.
  const rep = await call("POST", `/v1/sessions/${sessionId}/plays`, o.coach, {
    playId, playVersion: 1, snapAt: new Date(Date.UTC(2026, 0, 11, 15, 0, 1)).toISOString(), spot: { x: 40, y: 26.65 }, dir: 1, assignments: [],
  });
  expect(rep.statusCode, rep.body).toBe(201);
  const team = await call("POST", "/v1/lab/teams", o.coach, { name: `${tag} lab team`, generate: { seed: 3 } });
  expect(team.statusCode).toBe(201);
  // A recorded Lab run (written directly: no run is started in these tests).
  const runSession = (await call("POST", "/v1/sessions", o.coach, { name: `${tag} run`, synthetic: true, field: SYNTHETIC_DEMO_FIELD })).json().id as string;
  const runId = `run_security_${tag.toLowerCase()}`;
  await pool.query(
    `INSERT INTO lab_run (id, name, session_id, spec, team, sim_start, duration_s, devices, rate, status) VALUES ($1, $2, $3, $4, NULL, now(), 60, '[]', 1, 'completed')`,
    [runId, `${tag} run`, runSession, JSON.stringify({ scenario: "routes", minutes: 1, athletes: 2, seed: 1, team: null, device: { profile: "ideal" }, failures: [] })],
  );
  const tok = await call("POST", "/v1/admin/tokens", o.admin, { name: `${tag} script`, role: "coach" });
  // P07-M02: a team, season and roster athlete, and a game with a note and a substitution.
  const rosterTeamId = (await call("POST", "/v1/teams", o.coach, { name: `${tag} roster team`, synthetic: true })).json().id as string;
  const seasonId = (await call("POST", `/v1/teams/${rosterTeamId}/seasons`, o.coach, { name: `${tag} fall`, startsOn: "2026-08-01" })).json().id as string;
  const entry = await call("POST", `/v1/seasons/${seasonId}/roster`, o.coach, { schoolRef: `${tag}-0001`, displayName: `${tag} rostered athlete`, jersey: "12" });
  expect(entry.statusCode).toBe(201);
  const athleteId = entry.json().athleteId as string;
  const game = await call("POST", "/v1/sessions", o.coach, { name: `${tag} game`, synthetic: true, field: SYNTHETIC_DEMO_FIELD, kind: "game", seasonId, opponent: `${tag} rival` });
  expect(game.statusCode).toBe(201);
  const gameId = game.json().id as string;
  const noteId = (await call("POST", `/v1/sessions/${gameId}/notes`, o.coach, { body: `${tag} private note` })).json().id as string;
  const subId = (await call("POST", `/v1/sessions/${gameId}/substitutions`, o.coach, { inAthleteId: athleteId })).json().id as string;
  // P07-M03: a venue with a calibrated field.
  const venueId = (await call("POST", "/v1/venues", o.coach, { name: `${tag} home stadium`, synthetic: true })).json().id as string;
  const fieldId = (await call("POST", `/v1/venues/${venueId}/fields`, o.coach, { name: `${tag} main field`, kind: "american_football" })).json().id as string;
  const calibrated = await call("PUT", `/v1/fields/${fieldId}/calibration`, o.coach, { method: "manual", ...SYNTHETIC_DEMO_FIELD, source: "synthetic", expectedRevision: 0 });
  expect(calibrated.statusCode).toBe(200);
  // P07-M04: a consent record, an invitation and a join waiting for approval.
  const consent = await call("POST", `/v1/roster-athletes/${athleteId}/consents`, o.coach, { givenBy: "parent_guardian", method: "synthetic", givenOn: "2026-08-01" });
  expect(consent.statusCode).toBe(201);
  const invite = await call("POST", `/v1/sessions/${gameId}/enrollments`, o.coach, { kind: "invite", athleteId });
  expect(invite.statusCode).toBe(201);
  const code = (await call("POST", `/v1/sessions/${sessionId}/enrollments`, o.coach, { kind: "session_code" })).json().code as string;
  const join = await call("POST", "/v1/enroll/claim", {}, {
    code, identityConfirmed: true, disclosureVersion: TRACKING_DISCLOSURE.version, disclosureAcknowledged: true, participant: { label: `${tag} joiner`, marker: "J" },
    device: { clientKind: "browser", clientLabel: "Phone", capabilities: { position: true, speed: false, heading: false, hr: false, battery: false }, expectedIntervalS: 1 },
  });
  expect(join.statusCode).toBe(202);
  return {
    sessionId, deviceAthleteId: `ath-${tag.toLowerCase()}1`, deviceCredential, collectionId, playId, repId: rep.json().id, teamId: team.json().id, runId, tokenId: tok.json().token.id, rosterTeamId, seasonId, gameId,
    athleteId, noteId, subId, venueId, fieldId, consentId: consent.json().id, enrollmentId: invite.json().enrollment.id, requestId: join.json().requestId,
  };
}

async function fixture(): Promise<Fixture> {
  if (fx) return fx;
  const a = await makeOrg(pool, "Org A");
  const b = await makeOrg(pool, "Org B");
  fx = { a, b, ...(await records(a, "A")) };
  return fx;
}

/** The URL of a route for `r`'s records; `o` names the coach account in an account route. */
function urlFor(route: string, r: Records, o: TestOrg): string {
  const id = route.startsWith("/v1/sessions/:id/sheet") || route.startsWith("/v1/sessions/:id/notes") || route.startsWith("/v1/sessions/:id/substitutions")
      || route.startsWith("/v1/sessions/:id/participants") || route.startsWith("/v1/sessions/:id/attendance") ? r.gameId
    : route.startsWith("/v1/sessions/") ? r.sessionId
    : route.startsWith("/v1/lab/teams/") ? r.teamId
    : route.startsWith("/v1/lab/runs/") ? r.runId
    : route.startsWith("/v1/playbook/collections/") ? r.collectionId
    : route.startsWith("/v1/playbook/plays/") ? r.playId
    : route.startsWith("/v1/athletes/") ? r.deviceAthleteId
    : route.startsWith("/v1/admin/accounts/") ? o.accounts.coach.id
    : route.startsWith("/v1/admin/tokens/") ? r.tokenId
    : route.startsWith("/v1/teams/") ? r.rosterTeamId
    : route.startsWith("/v1/seasons/") ? r.seasonId
    : route.startsWith("/v1/roster-athletes/") ? r.athleteId
    : route.startsWith("/v1/venues/") ? r.venueId
    : route.startsWith("/v1/fields/") ? r.fieldId
    : route.startsWith("/v1/enrollments/") ? r.enrollmentId
    : route.startsWith("/v1/consents/") ? r.consentId
    : "";
  return route.replace(":id", id).replace(":sessionId", r.sessionId).replace(":deviceId", "dev-1").replace(":rep", r.repId)
    .replace(":athleteId", r.athleteId).replace(":noteId", r.noteId).replace(":subId", r.subId).replace(":requestId", r.requestId);
}

/**
 * Audit #90: the isolation matrix. Every registered method and path is listed here with its disposition; a route
 * that is missing (or listed but gone) fails the first test, so a new route cannot ship without a case.
 *  - `record`: names a record in its path (checked by `owner`, or filtered in the handler). Another organization's
 *    administrator gets 404, exactly as for a record that does not exist, and nothing changes; the record's own
 *    organization gets an answer that is not 400/401/403/404 with the same request (the positive control).
 *  - `list`: reads a collection; another organization's records never appear in it.
 *  - `create`: creates in the caller's organization (from the credential, never from the request). `refs` are
 *    requests whose body or query names another organization's records: they are refused or ignored.
 *  - `public`, `device`, `identity`, `live`: covered by their own tests, named in `why`.
 *  - HEAD routes are Fastify's automatic twins of GET: `HEAD` is asserted to answer like its GET (below).
 * Request bodies are valid, built from the target organization's own records (`req`), so a refusal is never a
 * validation error. Positive controls run in this order on a fresh copy of the records, so the deletions are last.
 */
type Req = { body?: unknown; query?: string };
type Case =
  | { d: "record"; req?: (r: Records, h: Headers) => Promise<Req> | Req; positive?: false; why?: string }
  | { d: "list" }
  | { d: "create"; req: (r: Records, h: Headers) => Promise<Req> | Req; refs?: (a: Records, b: Records) => { method?: "GET" | "POST" | "PUT"; url: string; body?: unknown }[] }
  | { d: "public" | "device" | "identity" | "live"; why: string };

const get = async (u: string, h: Headers) => (await call("GET", u, h)).json();
const MATRIX: [string, Case][] = [
  ["GET /health", { d: "public", why: "liveness, no data" }],
  ["GET /v1/auth/status", { d: "public", why: "whether setup is needed; the caller's own account only (first-run setup tests)" }],
  ["POST /v1/auth/setup", { d: "public", why: "first run only (first-run setup tests)" }],
  ["POST /v1/auth/signin", { d: "public", why: "sign-in (lockout and uniform answer tests)" }],
  ["POST /v1/auth/signout", { d: "public", why: "ends the caller's own sign-in only" }],
  ["POST /v1/enroll/lookup", { d: "public", why: "bound to a code, not an organization (enrollment.test.ts)" }],
  ["POST /v1/enroll/claim", { d: "public", why: "bound to a code, not an organization (enrollment.test.ts)" }],
  ["POST /v1/enroll/poll", { d: "public", why: "bound to a polling token (enrollment.test.ts)" }],
  ["POST /v1/telemetry", { d: "device", why: "a device credential for its own session and device ('device credentials' tests)" }],
  ["GET /v1/device/session", { d: "device", why: "the credential's own session ('device credentials' tests)" }],
  ["GET /v1/sessions/:id/live", { d: "live", why: "WebSocket: 401 without credentials, 404 across organizations, 101 for the owner (test below; live-access.test.ts)" }],
  ["POST /v1/account/password", { d: "identity", why: "changes the caller's own password; names no record (sign-in tests)" }],

  ["GET /v1/sessions", { d: "list" }],
  ["GET /v1/admin/accounts", { d: "list" }],
  ["GET /v1/admin/tokens", { d: "list" }],
  ["GET /v1/admin/audit", { d: "list" }],
  ["GET /v1/athletes", { d: "list" }],
  ["GET /v1/team/sessions", { d: "list" }],
  ["GET /v1/playbook", { d: "list" }],
  ["GET /v1/playbook/plays", { d: "list" }],
  ["GET /v1/teams", { d: "list" }],
  ["GET /v1/venues", { d: "list" }],
  ["GET /v1/fields", { d: "list" }],
  ["GET /v1/lab/catalog", { d: "list" }],
  ["GET /v1/lab/teams", { d: "list" }],
  ["GET /v1/lab/runs", { d: "list" }],

  ["POST /v1/sessions", {
    d: "create", req: () => ({ body: { name: "Matrix session", synthetic: true, field: SYNTHETIC_DEMO_FIELD } }),
    refs: (a) => [
      { url: "/v1/sessions", body: { name: "Matrix game", synthetic: true, field: SYNTHETIC_DEMO_FIELD, kind: "game", seasonId: a.seasonId } },
      { url: "/v1/sessions", body: { name: "Matrix session", synthetic: true, fieldId: a.fieldId } },
    ],
  }],
  ["POST /v1/admin/accounts", { d: "create", req: () => ({ body: { username: `matrix.${Date.now().toString(36)}`, displayName: "Matrix", role: "viewer", password: TEST_PASSWORD } }) }],
  ["POST /v1/admin/tokens", { d: "create", req: () => ({ body: { name: "Matrix token", role: "viewer" } }) }],
  ["POST /v1/playbook/collections", { d: "create", req: () => ({ body: { name: "Matrix collection" } }) }],
  ["POST /v1/teams", { d: "create", req: () => ({ body: { name: `Matrix team ${Date.now().toString(36)}`, synthetic: true } }) }],
  ["POST /v1/venues", { d: "create", req: () => ({ body: { name: `Matrix venue ${Date.now().toString(36)}`, synthetic: true } }) }],
  ["POST /v1/venues/demo", { d: "create", req: () => ({ body: {} }) }],
  ["POST /v1/lab/teams", { d: "create", req: () => ({ body: { name: "Matrix lab team", generate: { seed: 4 } } }) }],
  ["POST /v1/lab/preview", {
    d: "create", req: () => ({ body: { teamId: null, playId: null, scenario: "routes", minutes: 1, athletes: 2, seed: 1, device: { profile: "ideal", samplingHz: 1 }, failures: [] } }),
    refs: (a) => [
      { url: "/v1/lab/preview", body: { teamId: a.teamId, playId: null, scenario: "routes", minutes: 1, athletes: null, seed: 1, device: { profile: "ideal", samplingHz: 1 }, failures: [] } },
      { url: "/v1/lab/preview", body: { teamId: null, playId: a.playId, scenario: "play", minutes: 1, athletes: 2, seed: 1, device: { profile: "ideal", samplingHz: 1 }, failures: [] } },
    ],
  }],
  ["POST /v1/lab/runs", {
    // Not created in the positive phase (it starts a simulation; lab.test.ts runs them): only the references are tested.
    d: "create", req: () => ({}),
    refs: (a) => [{ url: "/v1/lab/runs", body: { name: "Matrix run", teamId: a.teamId, playId: null, rate: 1, scenario: "routes", minutes: 1, athletes: null, seed: 1, device: { profile: "ideal", samplingHz: 1 }, failures: [] } }],
  }],

  // Records. Reads first, then changes, then deletions (positive controls run in this order).
  ["GET /v1/sessions/:id", { d: "record" }],
  ["GET /v1/sessions/:id/events", { d: "record" }],
  ["GET /v1/sessions/:id/trajectory", { d: "record" }],
  ["GET /v1/sessions/:id/metrics", { d: "record" }],
  ["GET /v1/sessions/:id/export", { d: "record" }],
  ["GET /v1/sessions/:id/team", { d: "record" }],
  ["GET /v1/sessions/:id/observations", { d: "record" }],
  ["GET /v1/sessions/:id/replay", { d: "record" }],
  ["GET /v1/sessions/:id/spatial", { d: "record" }],
  ["GET /v1/sessions/:id/plays", { d: "record" }],
  ["GET /v1/sessions/:id/plays/:rep", { d: "record" }],
  ["GET /v1/sessions/:id/sheet", { d: "record" }],
  ["GET /v1/sessions/:id/enrollment", { d: "record" }],
  ["GET /v1/sessions/:id/enrollment/history", { d: "record", req: () => ({ query: "list=codes" }) }],
  ["GET /v1/athletes/:id/history", { d: "record" }],
  ["GET /v1/athletes/:id/sessions/:sessionId/timeline", { d: "record" }],
  ["GET /v1/playbook/collections/:id", { d: "record" }],
  ["GET /v1/playbook/plays/:id", { d: "record" }],
  ["GET /v1/teams/:id", { d: "record" }],
  ["GET /v1/seasons/:id", { d: "record" }],
  ["GET /v1/seasons/:id/sessions", { d: "record" }],
  ["GET /v1/venues/:id", { d: "record" }],
  ["GET /v1/fields/:id", { d: "record" }],
  ["GET /v1/roster-athletes/:id/consents", { d: "record" }],
  ["GET /v1/lab/teams/:id", { d: "record" }],
  ["GET /v1/lab/runs/:id", { d: "record" }],

  ["POST /v1/sessions/:id/events", { d: "record", req: () => ({ body: { kind: "mark", label: "Matrix mark" } }) }],
  ["POST /v1/sessions/:id/devices", {
    d: "record", req: () => ({ body: { deviceId: "dev-m", athleteId: "ath-m", athleteLabel: "Matrix athlete", marker: "M", expectedIntervalS: 1, synthetic: true, capabilities: { position: true, speed: false, heading: false, hr: false, battery: false } } }),
  }],
  ["POST /v1/sessions/:id/devices/:deviceId/credential", { d: "record" }],
  ["POST /v1/sessions/:id/plays/suggest", { d: "record", req: (r) => ({ body: { playId: r.playId, at: new Date(Date.UTC(2026, 0, 11, 15, 0, 1)).toISOString() } }) }],
  ["POST /v1/sessions/:id/plays", {
    d: "record", req: (r) => ({ body: { playId: r.playId, playVersion: 1, snapAt: new Date(Date.UTC(2026, 0, 11, 15, 0, 2)).toISOString(), spot: { x: 41, y: 26.65 }, dir: 1, assignments: [] } }),
  }],
  ["PUT /v1/sessions/:id/plays/:rep", {
    d: "record",
    req: async (r, h) => ({ body: { snapAt: new Date(Date.UTC(2026, 0, 11, 15, 0, 1)).toISOString(), spot: { x: 40, y: 26.65 }, dir: 1, assignments: [], label: "Matrix rep", version: (await get(`/v1/sessions/${r.sessionId}/plays/${r.repId}`, h)).rep.version } }),
  }],
  ["PUT /v1/admin/accounts/:id", { d: "record", req: () => ({ body: { displayName: "Matrix coach" } }) }],
  ["POST /v1/admin/accounts/:id/password", { d: "record", req: () => ({ body: { password: "a brand new temporary passphrase" } }) }],
  ["PUT /v1/playbook/collections/:id", { d: "record", req: () => ({ body: { name: "Matrix renamed" } }) }],
  ["PUT /v1/playbook/collections/:id/order", { d: "record", req: (r) => ({ body: { playIds: [r.playId] } }) }],
  ["POST /v1/playbook/collections/:id/plays", { d: "record", req: () => ({ body: { document: newPlay("Matrix play", "gun-2x2") } }) }],
  ["PUT /v1/playbook/plays/:id", {
    d: "record", req: async (r, h) => { const p = await get(`/v1/playbook/plays/${r.playId}`, h); return { body: { document: p.document, version: p.version } }; },
  }],
  ["POST /v1/playbook/plays/:id/move", { d: "record", req: (r) => ({ body: { collectionId: r.collectionId } }) }],
  ["PUT /v1/teams/:id", { d: "record", req: () => ({ body: { name: `Matrix roster team ${Date.now().toString(36)}`, level: null } }) }],
  ["POST /v1/teams/:id/seasons", { d: "record", req: () => ({ body: { name: `Matrix spring ${Date.now().toString(36)}`, startsOn: "2027-02-01" } }) }],
  ["PUT /v1/seasons/:id", { d: "record", req: () => ({ body: { name: `Matrix fall ${Date.now().toString(36)}`, startsOn: "2026-08-01" } }) }],
  ["POST /v1/seasons/:id/roster", { d: "record", req: () => ({ body: { schoolRef: `MX-${Date.now().toString(36)}`, displayName: "Matrix rostered" } }) }],
  ["POST /v1/seasons/:id/roster/synthetic", { d: "record", req: () => ({ body: { count: 1 } }) }],
  ["PUT /v1/seasons/:id/roster/:athleteId", {
    d: "record",
    req: async (r, h) => {
      const e = (await get(`/v1/seasons/${r.seasonId}`, h)).roster.find((x: { athleteId: string }) => x.athleteId === r.athleteId);
      return { body: { version: e.version, jersey: "13", positions: ["WR"], deviceId: null, status: "active" } };
    },
  }],
  ["POST /v1/sessions/:id/participants/:athleteId", { d: "record" }],
  ["PUT /v1/sessions/:id/attendance/:athleteId", { d: "record", req: () => ({ body: { status: "present" } }) }],
  ["POST /v1/sessions/:id/notes", { d: "record", req: (r) => ({ body: { athleteId: r.athleteId, body: "Matrix note" } }) }],
  ["POST /v1/sessions/:id/substitutions", { d: "record", req: (r) => ({ body: { outAthleteId: r.athleteId } }) }],
  ["PUT /v1/venues/:id", { d: "record", req: () => ({ body: { name: `Matrix venue renamed ${Date.now().toString(36)}` } }) }],
  ["POST /v1/venues/:id/fields", { d: "record", req: () => ({ body: { name: `Matrix field ${Date.now().toString(36)}`, kind: "american_football" } }) }],
  ["PUT /v1/fields/:id", { d: "record", req: () => ({ body: { name: `Matrix field renamed ${Date.now().toString(36)}` } }) }],
  ["PUT /v1/fields/:id/calibration", {
    d: "record", req: async (r, h) => ({ body: { method: "manual", ...SYNTHETIC_DEMO_FIELD, source: "synthetic", expectedRevision: (await get(`/v1/fields/${r.fieldId}`, h)).calibrationRevision } }),
  }],
  ["POST /v1/sessions/:id/enrollments", { d: "record", req: () => ({ body: { kind: "session_code" } }) }],
  ["POST /v1/sessions/:id/enrollment-requests/:requestId/approve", { d: "record" }],
  ["POST /v1/sessions/:id/enrollment-requests/:requestId/deny", { d: "record" }],
  ["POST /v1/sessions/:id/enrollment-requests/:requestId/cancel", { d: "record" }],
  ["POST /v1/roster-athletes/:id/consents", { d: "record", req: () => ({ body: { givenBy: "parent_guardian", method: "synthetic", givenOn: "2027-01-01", supersede: true } }) }],
  ["PUT /v1/lab/teams/:id", {
    d: "record", req: async (r, h) => { const t = await get(`/v1/lab/teams/${r.teamId}`, h); return { body: { name: "Matrix lab team renamed", members: t.members } }; },
  }],
  ["POST /v1/lab/runs/:id/control", { d: "record", req: () => ({ body: { action: "pause" } }) }],
  ["POST /v1/lab/runs/:id/disconnect", { d: "record", req: () => ({ body: { device: 0, durationS: 5 } }) }],
  ["POST /v1/lab/runs/:id/reproduce", { d: "record", req: () => ({ body: {} }), positive: false, why: "starts a new simulation (lab.test.ts reproduces runs)" }],

  ["POST /v1/enrollments/:id/revoke", { d: "record" }],
  ["POST /v1/sessions/:id/devices/:deviceId/revoke", { d: "record" }],
  ["POST /v1/consents/:id/withdraw", { d: "record" }],
  ["DELETE /v1/sessions/:id/plays/:rep", { d: "record", req: async (r, h) => ({ query: `version=${(await get(`/v1/sessions/${r.sessionId}/plays/${r.repId}`, h)).rep.version}` }) }],
  ["DELETE /v1/sessions/:id/notes/:noteId", { d: "record" }],
  ["DELETE /v1/sessions/:id/substitutions/:subId", { d: "record" }],
  ["POST /v1/sessions/:id/end", { d: "record" }],
  ["DELETE /v1/admin/tokens/:id", { d: "record" }],
  ["DELETE /v1/playbook/plays/:id", {
    d: "record", req: async (r, h) => ({ query: `collectionId=${r.collectionId}&version=${(await get(`/v1/playbook/plays/${r.playId}`, h)).version}` }),
  }],
  ["DELETE /v1/playbook/collections/:id", { d: "record" }],
  ["DELETE /v1/seasons/:id/roster/:athleteId", {
    d: "record",
    req: async (r, h) => ({ query: `version=${(await get(`/v1/seasons/${r.seasonId}`, h)).roster.find((x: { athleteId: string }) => x.athleteId === r.athleteId).version}` }),
  }],
  ["DELETE /v1/roster-athletes/:id", { d: "record" }],
  ["DELETE /v1/seasons/:id", { d: "record", req: async (r, h) => ({ query: `revision=${(await get(`/v1/seasons/${r.seasonId}`, h)).season.revision}` }) }],
  ["DELETE /v1/teams/:id", { d: "record", req: async (r, h) => ({ query: `revision=${(await get(`/v1/teams/${r.rosterTeamId}`, h)).team.revision}` }) }],
  ["DELETE /v1/fields/:id", { d: "record", req: async (r, h) => ({ query: `revision=${(await get(`/v1/fields/${r.fieldId}`, h)).calibrationRevision}` }) }],
  ["DELETE /v1/venues/:id", { d: "record", req: async (r, h) => ({ query: `revision=${(await get(`/v1/venues/${r.venueId}`, h)).revision}` }) }],
  ["DELETE /v1/lab/teams/:id", { d: "record" }],
];
const CASES = new Map(MATRIX);
/** A digest of every table's rows except the audit and credential bookkeeping, to show nothing changed. */
const stateDigest = async () => {
  const { rows } = await pool.query<{ tablename: string }>("SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename NOT IN ('audit_event', 'auth_session', 'api_token', 'device_credential', 'schema_migrations') ORDER BY tablename");
  const out: Record<string, string> = {};
  for (const { tablename } of rows) out[tablename] = (await pool.query(`SELECT md5(coalesce(string_agg(t::text, '|' ORDER BY t::text), '')) AS d FROM "${tablename}" t`)).rows[0].d;
  return out;
};
const send = (method: string, url: string, h: Headers, req: Req) =>
  call(method as "GET", req.query ? `${url}${url.includes("?") ? "&" : "?"}${req.query}` : url, h, method === "GET" || method === "DELETE" ? undefined : (req.body ?? {}));
const secretsOf = (f: Fixture) => [f.sessionId, f.gameId, f.collectionId, f.playId, f.repId, f.teamId, f.runId, f.tokenId, "A secret play", "A athlete", "ath-a1", f.a.accounts.coach.username,
  f.rosterTeamId, f.seasonId, f.athleteId, "A rostered athlete", "A-0001", "A private note", "A rival", f.venueId, f.fieldId, "A home stadium", "A main field",
  f.consentId, f.enrollmentId, f.requestId, "A joiner"];

describe("organization isolation and roles, route by route", () => {
  it("has a case in the isolation matrix for every registered method and path, and an access policy on each (audit #90)", () => {
    const routes = routePolicies(app);
    expect(routes.length).toBeGreaterThan(60);
    const registered = new Set(routes.filter((r) => r.method !== "HEAD").map((r) => `${r.method} ${r.url}`));
    const missing = [...registered].filter((k) => !CASES.has(k));
    const stale = [...CASES.keys()].filter((k) => !registered.has(k));
    expect(missing, "routes without an isolation case: add them to MATRIX").toEqual([]);
    expect(stale, "cases for routes that no longer exist").toEqual([]);
    expect(MATRIX.length, "a route listed twice").toBe(CASES.size);
    // Every HEAD route is the automatic twin of a GET route (asserted to answer alike below).
    for (const r of routes.filter((x) => x.method === "HEAD")) expect(registered.has(`GET ${r.url}`), `HEAD ${r.url}`).toBe(true);
    for (const r of routes) {
      const c = CASES.get(`${r.method === "HEAD" ? "GET" : r.method} ${r.url}`)!;
      if (c.d === "record") expect(r.url.includes(":"), `${r.method} ${r.url} is a record route without a parameter`).toBe(true);
      if (c.d === "public") expect(r.access, `${r.method} ${r.url}`).toBe("public");
      if (r.access === "public") expect(c.d, `${r.method} ${r.url}`).toBe("public");
      if (c.d === "device") expect(r.access).toBe("device");
    }
    const open = routes.filter((r) => r.access === "public").map((r) => `${r.method} ${r.url}`);
    expect(open.sort()).toEqual(["GET /health", "GET /v1/auth/status", "HEAD /health", "HEAD /v1/auth/status", "POST /v1/auth/setup", "POST /v1/auth/signin", "POST /v1/auth/signout",
      "POST /v1/enroll/claim", "POST /v1/enroll/lookup", "POST /v1/enroll/poll"]);
    expect(routes.filter((r) => r.access === "device").map((r) => `${r.method} ${r.url}`).sort())
      .toEqual(["GET /v1/device/session", "HEAD /v1/device/session", "POST /v1/telemetry"]);
  });

  it("refuses every non-public route without credentials, HEAD included", async () => {
    const f = await fixture();
    for (const r of routePolicies(app).filter((x) => x.access !== "public")) {
      const res = await app.inject({ method: r.method as "GET", url: urlFor(r.url, f, f.a), ...(r.method === "GET" || r.method === "HEAD" || r.method === "DELETE" ? {} : { payload: {} }) });
      expect(res.statusCode, `${r.method} ${r.url}`).toBe(401);
    }
  });

  it("answers organization B's administrator on organization A's records exactly as if they did not exist (valid requests, HEAD included), and changes nothing", async () => {
    const f = await fixture();
    const secrets = secretsOf(f);
    const before = await stateDigest();
    const auditBefore = (await audit(f.b.orgId, "access.other_organization")).length;
    let owned = 0;
    for (const r of routePolicies(app).filter((x) => x.url.includes(":"))) {
      const c = CASES.get(`${r.method === "HEAD" ? "GET" : r.method} ${r.url}`)!;
      if (c.d !== "record") continue;
      const req: Req = c.req ? await c.req(f, f.a.admin) : {};
      const res = r.method === "HEAD"
        ? await app.inject({ method: "HEAD", url: urlFor(r.url, f, f.a), headers: f.b.admin })
        : await send(r.method, urlFor(r.url, f, f.a), f.b.admin, req);
      const where = `${r.method} ${r.url}`;
      expect(res.statusCode, `${where}: ${res.body}`).toBe(404);
      if (r.owner) owned++;
      for (const s of secrets) expect(res.body.includes(s), `${where} leaks ${s}`).toBe(false);
    }
    // Nothing of A's (or anyone's) changed.
    expect(await stateDigest()).toEqual(before);
    const a = f.a.coach;
    expect((await call("GET", `/v1/sessions/${f.sessionId}`, a)).json().session.endedAt).toBeNull();
    expect((await call("GET", "/v1/admin/tokens", f.a.admin)).json().tokens.find((t: { id: string }) => t.id === f.tokenId).revokedAt).toBeNull();
    expect((await call("GET", "/v1/admin/accounts", f.a.admin)).json().accounts.every((x: { disabled: boolean }) => !x.disabled)).toBe(true);
    // Every attempt on an owned record, HEAD included, is in B's audit, none in A's.
    const crossB = await audit(f.b.orgId, "access.other_organization");
    expect(crossB.length - auditBefore).toBe(owned);
    expect(await audit(f.a.orgId, "access.other_organization")).toHaveLength(0);
  });

  it("refuses or ignores another organization's records named in a request body or query, and creates nothing for them", async () => {
    const f = await fixture();
    const bRecords = await records(f.b, "B");
    const secrets = secretsOf(f);
    const before = await stateDigest();
    for (const [key, c] of MATRIX) {
      if (c.d !== "create" || !c.refs) continue;
      for (const ref of c.refs(f, bRecords)) {
        const res = await call(ref.method ?? "POST", ref.url, f.b.coach, ref.body);
        expect([404, 422], `${key} ${JSON.stringify(ref.body)}: ${res.body}`).toContain(res.statusCode);
        for (const s of secrets) expect(res.body.includes(s), `${key} leaks ${s}`).toBe(false);
      }
    }
    expect(await stateDigest()).toEqual(before);
    // Body-linked operations on B's own records that name A's records.
    const linked: [string, "POST" | "PUT", string, unknown][] = [
      ["move into A's collection", "POST", `/v1/playbook/plays/${bRecords.playId}/move`, { collectionId: f.collectionId }],
      ["rep of A's play", "POST", `/v1/sessions/${bRecords.sessionId}/plays`, { playId: f.playId, playVersion: 1, snapAt: new Date(Date.UTC(2026, 0, 11, 15, 0, 1)).toISOString(), spot: { x: 40, y: 26.65 }, dir: 1, assignments: [] }],
      ["snap search for A's play", "POST", `/v1/sessions/${bRecords.sessionId}/plays/suggest`, { playId: f.playId, at: new Date(Date.UTC(2026, 0, 11, 15, 0, 1)).toISOString() }],
      ["order with A's play", "PUT", `/v1/playbook/collections/${bRecords.collectionId}/order`, { playIds: [f.playId] }],
      ["note about A's athlete", "POST", `/v1/sessions/${bRecords.gameId}/notes`, { athleteId: f.athleteId, body: "x" }],
      ["substitution of A's athlete", "POST", `/v1/sessions/${bRecords.gameId}/substitutions`, { inAthleteId: f.athleteId }],
      ["invitation for A's athlete", "POST", `/v1/sessions/${bRecords.gameId}/enrollments`, { kind: "invite", athleteId: f.athleteId }],
      ["attendance of A's athlete", "PUT", `/v1/sessions/${bRecords.gameId}/attendance/${f.athleteId}`, { status: "present" }],
      ["A's athlete on B's roster", "PUT", `/v1/seasons/${bRecords.seasonId}/roster/${f.athleteId}`, { version: 1, jersey: null, positions: [], deviceId: null, status: "active" }],
      ["A's athlete into B's session record", "POST", `/v1/sessions/${bRecords.gameId}/participants/${f.athleteId}`, {}],
    ];
    for (const [what, method, url, body] of linked) {
      const res = await call(method, url, f.b.coach, body);
      expect([400, 404, 409, 422], `${what}: ${res.statusCode} ${res.body}`).toContain(res.statusCode);
      expect(res.statusCode, what).not.toBe(200);
      for (const s of secrets) expect(res.body.includes(s), `${what} leaks ${s}`).toBe(false);
    }
    expect(await stateDigest()).toEqual(before);
    // A school ID A uses names a new athlete of B's, never A's athlete.
    const added = await call("POST", `/v1/seasons/${bRecords.seasonId}/roster`, f.b.coach, { schoolRef: "A-0001", displayName: "B athlete" });
    expect(added.statusCode).toBe(201);
    expect(added.json().athleteId).not.toBe(f.athleteId);
    expect(added.body.includes("A rostered athlete")).toBe(false);
    // A query naming A's team gives B nothing of A's.
    const team = await call("GET", `/v1/team/sessions?teamId=${f.rosterTeamId}`, f.b.admin);
    // (The id B sent may be echoed back; nothing else of A's may appear.)
    for (const s of secrets.filter((x) => x !== f.rosterTeamId)) expect(team.body.includes(s), `team sessions leaks ${s}`).toBe(false);
  });

  it("answers each record route for its own organization with the same requests (positive controls; HEAD like GET)", async () => {
    const c = await makeOrg(pool, "Org C");
    const r = await records(c, "C");
    for (const [key, cs] of MATRIX) {
      if (cs.d !== "record" || cs.positive === false) continue;
      const [method, route] = key.split(" ") as [string, string];
      const url = urlFor(route, r, c);
      const req = cs.req ? await cs.req(r, c.admin) : {};
      const res = await send(method, url, c.admin, req);
      expect([400, 401, 403, 404], `${key}: ${res.statusCode} ${res.body.slice(0, 200)}`).not.toContain(res.statusCode);
      if (method === "GET") {
        // The same request as the GET, query included.
        const head = await app.inject({ method: "HEAD", url: req.query ? `${url}?${req.query}` : url, headers: c.admin });
        expect(head.statusCode, `HEAD ${route}`).toBe(res.statusCode);
      }
    }
  });

  it("lists only the caller's organization, for every list route in the matrix", async () => {
    const f = await fixture();
    const lists = MATRIX.filter(([, c]) => c.d === "list").map(([k]) => k.split(" ")[1]!);
    expect(lists.length).toBeGreaterThanOrEqual(14);
    for (const l of lists) {
      const res = await call("GET", l, f.b.admin);
      expect(res.statusCode, l).toBe(200);
      // B's audit names the ids B itself tried (above); it must hold nothing else of A's.
      const ids = l === "/v1/admin/audit" ? [] : [f.sessionId, f.collectionId, f.teamId, f.runId, f.tokenId, "ath-a1", f.rosterTeamId, f.seasonId, f.athleteId, f.venueId, f.fieldId];
      for (const s of [...ids, "A home stadium", "A main field", "A roster team", "A rostered athlete", "A-0001", "A varsity", "A practice", "A secret play", f.a.accounts.admin.username]) {
        expect(res.body.includes(s), `${l} leaks ${s}`).toBe(false);
      }
      // Positive control: A sees its own.
      expect((await call("GET", l, f.a.admin)).statusCode).toBe(200);
      const head = await app.inject({ method: "HEAD", url: l, headers: f.b.admin });
      expect(head.statusCode, `HEAD ${l}`).toBe(200);
    }
    expect((await call("GET", "/v1/sessions", f.a.viewer)).json().sessions.map((s: { id: string }) => s.id)).toContain(f.sessionId);
    expect((await call("GET", "/v1/playbook/plays", f.a.viewer)).body).toContain(f.playId);
    expect((await call("GET", "/v1/venues", f.a.viewer)).body).toContain(f.venueId);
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

describe("bounded filtered access-audit queries (audit #105)", () => {
  it("uses keyset and category indexes on multi-organization history without full sequential scans", async () => {
    const a = await makeOrg(pool, "Audit Scale A");
    const b = await makeOrg(pool, "Audit Scale B");
    // Seed 12,000 unrelated session events across both orgs plus 3 rare account events in A and 2 in B.
    await pool.query(
      `INSERT INTO audit_event (org_id, actor_label, action, outcome, target_type, target_id, detail)
       SELECT CASE WHEN g % 2 = 0 THEN $1 ELSE $2 END, 'coach', 'session.start', 'ok', 'session', 'ses_' || g, '{}'
       FROM generate_series(1, 12000) g`,
      [a.orgId, b.orgId],
    );
    await pool.query(
      `INSERT INTO audit_event (org_id, actor_label, action, outcome, target_type, target_id, detail)
       VALUES
         ($1, 'admin', 'account.create', 'ok', 'account', 'acc_1', '{}'),
         ($2, 'admin', 'account.create', 'ok', 'account', 'acc_b1', '{}'),
         ($1, 'admin', 'account.update', 'ok', 'account', 'acc_1', '{}'),
         ($2, 'admin', 'account.update', 'ok', 'account', 'acc_b1', '{}'),
         ($1, 'admin', 'account.password_reset', 'ok', 'account', 'acc_1', '{}')`,
      [a.orgId, b.orgId],
    );
    await pool.query("ANALYZE audit_event");

    // Functional check: rare category pages cleanly in descending ID order, scoped strictly to org A.
    const p1 = (await call("GET", "/v1/admin/audit?action=account.&limit=2", a.admin)).json();
    expect(p1.events.map((e: { action: string }) => e.action)).toEqual(["account.password_reset", "account.update"]);
    expect(p1.next).toBe(p1.events[1].id);
    const p2 = (await call("GET", `/v1/admin/audit?action=account.&limit=2&before=${p1.next}`, a.admin)).json();
    expect(p2.events.map((e: { action: string }) => e.action)).toEqual(["account.create"]);
    expect(p2.next).toBeNull();

    // Planner check: neither unfiltered nor rare category queries fall back to a Seq Scan.
    const explainText = async (sql: string, params: unknown[]) => {
      const r = await pool.query<{ "QUERY PLAN": string }>(`EXPLAIN ${sql}`, params);
      return r.rows.map((row) => row["QUERY PLAN"]).join("\n");
    };
    const unfilteredPlan = await explainText(
      "SELECT id, at, actor_label, action, outcome, target_type, target_id, detail FROM audit_event WHERE org_id = $1 ORDER BY id DESC LIMIT $2",
      [a.orgId, 50],
    );
    expect(unfilteredPlan).not.toMatch(/Seq Scan/);
    expect(unfilteredPlan).toMatch(/Index Scan/);

    const filteredFirstPlan = await explainText(
      "SELECT id, at, actor_label, action, outcome, target_type, target_id, detail FROM audit_event WHERE org_id = $1 AND split_part(action, '.', 1) = $2 ORDER BY id DESC LIMIT $3",
      [a.orgId, "account", 50],
    );
    expect(filteredFirstPlan).not.toMatch(/Seq Scan/);
    expect(filteredFirstPlan).toMatch(/audit_event_org_category_id/);

    const filteredNextPlan = await explainText(
      "SELECT id, at, actor_label, action, outcome, target_type, target_id, detail FROM audit_event WHERE org_id = $1 AND id < $2::bigint AND split_part(action, '.', 1) = $3 ORDER BY id DESC LIMIT $4",
      [a.orgId, p1.next, "account", 50],
    );
    expect(filteredNextPlan).not.toMatch(/Seq Scan/);
    expect(filteredNextPlan).toMatch(/audit_event_org_category_id/);
  });
});

