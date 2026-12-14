import { randomBytes, randomInt } from "node:crypto";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { Pool, PoolClient } from "pg";
import { z } from "zod";
import {
  claimSchema,
  CODE_ALPHABET,
  codeShapeOk,
  createEnrollmentSchema,
  formatCode,
  INVITE_CODE_LENGTH,
  lookupCodeSchema,
  normalizeCode,
  pollSchema,
  recordConsentSchema,
  REQUEST_TTL_MINUTES,
  SESSION_CODE_LENGTH,
  TRACKING_DISCLOSURE,
  type ClaimedCredential,
  type CodeLookup,
  type ConsentRecord,
  type CreatedEnrollment,
  type CredentialState,
  type DeviceRegistration,
  type Enrollment,
  type EnrollmentRequest,
  type EnrollmentRosterAthlete,
  type PendingClaim,
  type PollResult,
  type RegisterDevice,
  type SessionEnrollmentView,
  type SessionDevice,
  type SessionSummary,
} from "@kinetics/telemetry";
import { memberOf, open, orgOf, ownedSession } from "./auth/access";
import { digest, newId, newSecret } from "./auth/crypto";
import * as auth from "./auth/repo";
import type { Principal } from "./auth/repo";
import type { LiveHub } from "./live-hub";
import * as repo from "./repo";

/**
 * Secure enrollment (P07-M04, D-044, docs/enrollment.md).
 *
 * A coach creates an invitation for one person (a QR code and an 8-character code, single-use, expiring) or
 * opens a session code (6 characters, expiring) whose every join waits for the coach's approval. The person's
 * device opens the code without an account, shows who it is for and what will be shared, and the person
 * confirms both. Only then is the device registered and given its credential: valid for that one device in that
 * one session, until the session ends, the coach removes the device, consent is withdrawn, or it expires.
 * Codes and polling tokens are stored only as SHA-256 digests; failed code attempts are rate-limited.
 */

type Db = Pool | PoolClient;
type Parse = <S extends z.ZodType>(schema: S, body: unknown, reply: FastifyReply) => z.output<S> | undefined;

export interface EnrollmentConfig {
  /** A device credential works for at most this many hours (and never after its session ends). */
  deviceCredentialHours: number;
  /** Failed code attempts (any code, any client) within the window before codes are refused for the rest of it. */
  attempts: { max: number; windowS: number };
}
export const DEFAULT_ENROLLMENT: EnrollmentConfig = { deviceCredentialHours: 12, attempts: { max: 60, windowS: 10 * 60 } };

interface Ctx {
  pool: Pool;
  parse: Parse;
  hub: LiveHub;
  config: EnrollmentConfig;
}

/** A random code from the alphabet, without modulo bias. */
export function newCode(length: number): string {
  let out = "";
  while (out.length < length) {
    for (const b of randomBytes(length * 2)) {
      if (b < 248 && out.length < length) out += CODE_ALPHABET[b % CODE_ALPHABET.length]; // 248 = 8 × 31
    }
  }
  return out;
}
const matchCode = () => String(randomInt(0, 10_000)).padStart(4, "0");

// ── Rows ────────────────────────────────────────────────────────────────────

interface ConsentRow {
  id: string; athlete_id: string | null; given_by: ConsentRecord["givenBy"]; method: ConsentRecord["method"]; given_on: string; expires_on: string | null;
  note: string | null; recorded_by: string; recorded_at: Date; withdrawn_at: Date | null; withdrawn_by: string | null; synthetic: boolean; current: boolean;
}
const CONSENT_SELECT = `SELECT id, athlete_id, given_by, method, to_char(given_on, 'YYYY-MM-DD') AS given_on, to_char(expires_on, 'YYYY-MM-DD') AS expires_on,
  note, recorded_by, recorded_at, withdrawn_at, withdrawn_by, synthetic,
  (withdrawn_at IS NULL AND given_on <= current_date AND (expires_on IS NULL OR expires_on >= current_date)) AS current
  FROM consent_record`;
const toConsent = (r: ConsentRow): ConsentRecord => ({
  id: r.id, athleteId: r.athlete_id, givenBy: r.given_by, method: r.method, givenOn: r.given_on, expiresOn: r.expires_on, note: r.note,
  recordedBy: r.recorded_by, recordedAt: r.recorded_at.toISOString(), withdrawnAt: r.withdrawn_at?.toISOString() ?? null, withdrawnBy: r.withdrawn_by,
  synthetic: r.synthetic, current: r.current,
});

interface EnrollmentRow {
  id: string; org_id: string; session_id: string; kind: Enrollment["kind"]; athlete_id: string | null; participant_label: string | null; participant_marker: string | null;
  created_by: string; created_at: Date; expires_at: Date; used_at: Date | null; revoked_at: Date | null; expired: boolean;
}
const ENROLLMENT_SELECT = "SELECT *, expires_at <= now() AS expired FROM enrollment";
const toEnrollment = (r: EnrollmentRow): Enrollment => ({
  id: r.id, kind: r.kind,
  status: r.revoked_at ? "revoked" : r.used_at ? "used" : r.expired ? "expired" : "open",
  athleteId: r.athlete_id, participantLabel: r.participant_label, participantMarker: r.participant_marker,
  createdBy: r.created_by, createdAt: r.created_at.toISOString(), expiresAt: r.expires_at.toISOString(),
  usedAt: r.used_at?.toISOString() ?? null, revokedAt: r.revoked_at?.toISOString() ?? null,
});

interface RequestRow {
  id: string; enrollment_id: string; session_id: string; athlete_id: string | null; label: string; marker: string; match_code: string;
  client_kind: EnrollmentRequest["clientKind"]; client_label: string; capabilities: RegisterDevice["capabilities"]; expected_interval_s: number;
  disclosure_version: string; adult_self_test: boolean; status: "pending" | "approved" | "denied" | "collected"; device_id: string | null;
  created_at: Date; expires_at: Date; expired: boolean;
}
const toRequest = (r: RequestRow): EnrollmentRequest => ({
  id: r.id, athleteId: r.athlete_id, label: r.label, marker: r.marker, matchCode: r.match_code, clientKind: r.client_kind, clientLabel: r.client_label,
  status: r.status === "pending" && r.expired ? "expired" : r.status, createdAt: r.created_at.toISOString(), expiresAt: r.expires_at.toISOString(),
});

/** Active roster athletes of the season, with their current consent and the device enrolled for them in this session. */
async function rosterFor(db: Db, seasonId: string, sessionId: string): Promise<EnrollmentRosterAthlete[]> {
  const { rows } = await db.query<{ athlete_id: string; display_name: string; jersey: string | null; synthetic: boolean; device_id: string | null; consent_id: string | null }>(
    `SELECT e.athlete_id, a.display_name, e.jersey, a.synthetic, d.device_id,
       (SELECT c.id FROM consent_record c WHERE c.athlete_id = e.athlete_id
          AND c.withdrawn_at IS NULL AND c.given_on <= current_date AND (c.expires_on IS NULL OR c.expires_on >= current_date)
          ORDER BY c.recorded_at DESC LIMIT 1) AS consent_id
     FROM roster_entry e JOIN roster_athlete a ON a.id = e.athlete_id
     LEFT JOIN session_device d ON d.session_id = $2 AND d.athlete_id = e.athlete_id
     WHERE e.season_id = $1 AND e.status = 'active'
     ORDER BY a.display_name, e.athlete_id`,
    [seasonId, sessionId],
  );
  const ids = rows.map((r) => r.consent_id).filter((x): x is string => x !== null);
  const consents = ids.length ? (await db.query<ConsentRow>(`${CONSENT_SELECT} WHERE id = ANY($1)`, [ids])).rows.map(toConsent) : [];
  const byId = new Map(consents.map((c) => [c.id, c]));
  return rows.map((r) => ({
    athleteId: r.athlete_id, displayName: r.display_name, jersey: r.jersey, synthetic: r.synthetic,
    consent: r.consent_id ? byId.get(r.consent_id) ?? null : null, enrolledDeviceId: r.device_id,
  }));
}

/** One roster athlete of the season, for an invitation or a join. */
async function rosterAthlete(db: Db, seasonId: string, athleteId: string) {
  const { rows } = await db.query<{ athlete_id: string; display_name: string; jersey: string | null; positions: string[]; device_id: string | null; synthetic: boolean; team_name: string }>(
    `SELECT e.athlete_id, a.display_name, e.jersey, e.positions, e.device_id, a.synthetic, t.name AS team_name
     FROM roster_entry e JOIN roster_athlete a ON a.id = e.athlete_id JOIN season s ON s.id = e.season_id JOIN team t ON t.id = s.team_id
     WHERE e.season_id = $1 AND e.athlete_id = $2 AND e.status = 'active'`,
    [seasonId, athleteId],
  );
  return rows[0] ?? null;
}

async function currentConsentId(db: Db, athleteId: string): Promise<string | null> {
  const { rows } = await db.query<{ id: string }>(
    `SELECT id FROM consent_record WHERE athlete_id = $1 AND withdrawn_at IS NULL AND given_on <= current_date
       AND (expires_on IS NULL OR expires_on >= current_date) ORDER BY recorded_at DESC LIMIT 1`,
    [athleteId],
  );
  return rows[0]?.id ?? null;
}

const initials = (name: string) =>
  name.split(/\s+/).filter(Boolean).map((w) => w[0]!.toUpperCase()).join("").slice(0, 3) || "?";

interface Person {
  athleteId: string | null;
  label: string;
  marker: string;
}

/**
 * Registers the device of one person in the session, with its registration record and (for a participant)
 * the consent they gave on the device. Inside the caller's transaction.
 */
async function enrollDevice(
  c: PoolClient,
  e: {
    session: SessionSummary; orgId: string; person: Person; method: "invite" | "session_code"; enrollmentId: string;
    device: { clientKind: string; clientLabel: string; capabilities: RegisterDevice["capabilities"]; expectedIntervalS: number };
    disclosureVersion: string; acknowledgedAt: Date; approvedBy: string | null;
  },
): Promise<{ device: SessionDevice; deviceId: string } | { error: string; status: number }> {
  const s = e.session;
  let reg: RegisterDevice;
  let consentId: string | null = null;
  if (e.person.athleteId !== null) {
    if (!s.team) return { status: 422, error: "not_a_season_session" };
    const a = await rosterAthlete(c, s.team.seasonId, e.person.athleteId);
    if (!a) return { status: 404, error: "athlete_not_on_roster" };
    if (a.synthetic !== s.synthetic) return { status: 422, error: "synthetic_mismatch" };
    consentId = await currentConsentId(c, a.athlete_id);
    if (!consentId) return { status: 422, error: "consent_missing" };
    // The device the roster assigns, unless another device already uses that id in this session.
    const assigned = a.device_id && !(await repo.getDevice(c, s.id, a.device_id)) ? a.device_id : null;
    reg = {
      deviceId: assigned ?? `dev_${randomBytes(6).toString("base64url")}`,
      athleteId: a.athlete_id, athleteLabel: a.display_name, marker: a.jersey ?? initials(a.display_name),
      team: a.team_name, playingPosition: a.positions[0] ?? null,
      capabilities: e.device.capabilities, expectedIntervalS: e.device.expectedIntervalS, synthetic: s.synthetic,
    };
  } else {
    // A participant in a session without a season gives consent on the device; the record carries the session's synthetic flag.
    consentId = newId("cns");
    await c.query(
      `INSERT INTO consent_record (id, org_id, athlete_id, given_by, method, given_on, recorded_by, synthetic, note)
       VALUES ($1, $2, NULL, 'participant', 'on_device', current_date, $3, $4, $5)`,
      [consentId, e.orgId, `device (${e.device.clientLabel.slice(0, 40)})`, s.synthetic, s.synthetic ? "Synthetic session" : "Adult developer test: participant confirmed they are an adult testing on themselves"],
    );
    reg = {
      deviceId: `dev_${randomBytes(6).toString("base64url")}`,
      athleteId: `participant_${randomBytes(6).toString("base64url")}`, athleteLabel: e.person.label, marker: e.person.marker,
      team: null, playingPosition: null,
      capabilities: e.device.capabilities, expectedIntervalS: e.device.expectedIntervalS, synthetic: s.synthetic,
    };
  }
  const r = await repo.registerDevice(c, s.id, reg, e.person.athleteId !== null ? s.team!.id : null);
  if ("conflict" in r) return { status: 409, error: r.conflict === "athlete" ? "athlete_already_registered" : "device_already_registered" };
  await c.query(
    `INSERT INTO device_registration (session_id, device_id, method, enrollment_id, client_kind, client_label, disclosure_version,
       disclosure_acknowledged_at, identity_confirmed_at, consent_id, approved_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $8, $9, $10)`,
    [s.id, reg.deviceId, e.method, e.enrollmentId, e.device.clientKind, e.device.clientLabel, e.disclosureVersion, e.acknowledgedAt, consentId, e.approvedBy],
  );
  return { device: r.device, deviceId: reg.deviceId };
}

async function tx<T>(pool: Pool, fn: (c: PoolClient) => Promise<T>): Promise<T> {
  const c = await pool.connect();
  try {
    await c.query("BEGIN");
    const out = await fn(c);
    await c.query("COMMIT");
    return out;
  } catch (e) {
    await c.query("ROLLBACK").catch(() => {});
    throw e;
  } finally {
    c.release();
  }
}

/** Rolls the transaction back with an HTTP answer. */
class Refusal extends Error {
  constructor(readonly status: number, readonly code: string) {
    super(code);
  }
}

export async function sessionEnrollment(pool: Pool, session: SessionSummary, credentialHours: number): Promise<SessionEnrollmentView> {
  const id = session.id;
  const [enrollments, requests, devices, roster] = await Promise.all([
    pool.query<EnrollmentRow>(`${ENROLLMENT_SELECT} WHERE session_id = $1 ORDER BY created_at DESC LIMIT 200`, [id]),
    pool.query<RequestRow>("SELECT *, expires_at <= now() AS expired FROM enrollment_request WHERE session_id = $1 ORDER BY created_at DESC LIMIT 200", [id]),
    pool.query<{
      device_id: string; athlete_id: string; athlete_label: string; athlete_marker: string; method: DeviceRegistration["method"] | null;
      client_kind: DeviceRegistration["clientKind"]; client_label: string | null; disclosure_version: string | null; disclosure_acknowledged_at: Date | null;
      identity_confirmed_at: Date | null; consent_id: string | null; approved_by: string | null; enrolled_at: Date | null; registered_at: Date;
      cred_revoked: Date | null; cred_expires: Date | null; cred_expired: boolean | null;
    }>(
      `SELECT d.device_id, d.athlete_id, d.athlete_label, d.athlete_marker, d.registered_at, r.method, r.client_kind, r.client_label, r.disclosure_version,
         r.disclosure_acknowledged_at, r.identity_confirmed_at, r.consent_id, r.approved_by, r.enrolled_at,
         k.revoked_at AS cred_revoked, k.expires_at AS cred_expires, k.expires_at <= now() AS cred_expired
       FROM session_device d
       LEFT JOIN device_registration r ON r.session_id = d.session_id AND r.device_id = d.device_id
       LEFT JOIN LATERAL (SELECT revoked_at, expires_at FROM device_credential c WHERE c.session_id = d.session_id AND c.device_id = d.device_id
                          ORDER BY created_at DESC LIMIT 1) k ON true
       WHERE d.session_id = $1 ORDER BY d.registered_at, d.device_id`,
      [id],
    ),
    session.team ? rosterFor(pool, session.team.seasonId, id) : Promise.resolve([]),
  ]);
  return {
    sessionId: id, sessionName: session.name, synthetic: session.synthetic, ended: session.endedAt !== null,
    mode: session.team ? "roster" : "participants",
    disclosureVersion: TRACKING_DISCLOSURE.version, credentialHours,
    enrollments: enrollments.rows.map(toEnrollment),
    requests: requests.rows.map(toRequest),
    devices: devices.rows.map((d) => {
      const credential: CredentialState = d.cred_expires === null ? "none" : d.cred_revoked ? "revoked" : d.cred_expired || session.endedAt ? "expired" : "active";
      return {
        deviceId: d.device_id, athleteId: d.athlete_id, label: d.athlete_label, marker: d.athlete_marker, method: d.method ?? "coach",
        clientKind: d.client_kind, clientLabel: d.client_label, disclosureVersion: d.disclosure_version,
        disclosureAcknowledgedAt: d.disclosure_acknowledged_at?.toISOString() ?? null, identityConfirmedAt: d.identity_confirmed_at?.toISOString() ?? null,
        consentId: d.consent_id, approvedBy: d.approved_by, enrolledAt: (d.enrolled_at ?? d.registered_at).toISOString(),
        credential, credentialExpiresAt: credential === "active" ? d.cred_expires!.toISOString() : null,
      };
    }),
    roster,
  };
}

export function registerEnrollmentRoutes(app: FastifyInstance, ctx: Ctx) {
  const { pool, parse, hub, config } = ctx;
  const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
  const audit = auth.audit.bind(null, pool);
  const coachOwnedEnrollment = { config: { access: "coach" as const, owner: { kind: "enrollment" as const, param: "id", error: "enrollment_not_found" } } };
  const coachOwnedConsent = { config: { access: "coach" as const, owner: { kind: "consent" as const, param: "id", error: "consent_not_found" } } };
  const coachOwnedAthlete = { config: { access: "coach" as const, owner: { kind: "roster_athlete" as const, param: "id", error: "athlete_not_found" } } };

  const sessionOf = async (req: FastifyRequest, reply: FastifyReply): Promise<SessionSummary | undefined> => {
    const id = (req.params as { id?: string }).id ?? "";
    if (!ID_RE.test(id)) return void reply.code(400).send({ error: "invalid_session_id" });
    const s = await repo.getSession(pool, id);
    if (!s) return void reply.code(404).send({ error: "session_not_found" });
    return s;
  };

  // ── Coach: the session's enrollment ────────────────────────────────────────

  app.get("/v1/sessions/:id/enrollment", ownedSession("coach"), async (req, reply) => {
    const s = await sessionOf(req, reply);
    if (!s) return;
    return sessionEnrollment(pool, s, config.deviceCredentialHours);
  });

  app.post("/v1/sessions/:id/enrollments", ownedSession("coach"), async (req, reply) => {
    const body = parse(createEnrollmentSchema, req.body, reply);
    if (!body) return;
    const s = await sessionOf(req, reply);
    if (!s) return;
    if (s.endedAt) return reply.code(409).send({ error: "session_ended" });
    const p = memberOf(req);
    let athleteId: string | null = null;
    let participant: { label: string; marker: string } | null = null;
    if (body.kind === "invite") {
      if (body.athleteId !== undefined) {
        if (!s.team) return reply.code(422).send({ error: "not_a_season_session" });
        const a = await rosterAthlete(pool, s.team.seasonId, body.athleteId);
        if (!a) return reply.code(404).send({ error: "athlete_not_on_roster" });
        if (!(await currentConsentId(pool, a.athlete_id))) return reply.code(422).send({ error: "consent_missing" });
        const { rows } = await pool.query("SELECT 1 FROM session_device WHERE session_id = $1 AND athlete_id = $2", [s.id, a.athlete_id]);
        if (rows.length) return reply.code(409).send({ error: "athlete_already_registered" });
        athleteId = a.athlete_id;
      } else {
        // Named participants join sessions without a season; a season's practices and games use the roster.
        if (s.team) return reply.code(422).send({ error: "use_the_roster" });
        participant = body.participant!;
      }
    }
    const code = newCode(body.kind === "invite" ? INVITE_CODE_LENGTH : SESSION_CODE_LENGTH);
    const id = newId("enr");
    const { rows } = await pool.query<EnrollmentRow>(
      `INSERT INTO enrollment (id, org_id, session_id, kind, code_hash, athlete_id, participant_label, participant_marker, created_by, expires_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, now() + make_interval(mins => $10)) RETURNING *, false AS expired`,
      [id, p.orgId, s.id, body.kind, digest(code), athleteId, participant?.label ?? null, participant?.marker ?? null, auth.actorLabel(p), body.ttlMinutes],
    );
    await audit({
      orgId: p.orgId, actor: p, action: body.kind === "invite" ? "enroll.invite" : "enroll.session_code", outcome: "ok", targetType: "session", targetId: s.id,
      detail: { enrollment: id, minutes: body.ttlMinutes, ...(athleteId ? { athlete: athleteId } : {}) },
    });
    const out: CreatedEnrollment = { enrollment: toEnrollment(rows[0]!), code: formatCode(code), path: `/enroll#${formatCode(code)}` };
    return reply.code(201).send(out);
  });

  app.post("/v1/enrollments/:id/revoke", coachOwnedEnrollment, async (req, reply) => {
    const id = (req.params as { id: string }).id;
    if (!ID_RE.test(id)) return reply.code(400).send({ error: "invalid_enrollment_id" });
    const p = memberOf(req);
    const { rows } = await pool.query<EnrollmentRow>(
      `UPDATE enrollment SET revoked_at = COALESCE(revoked_at, now()) WHERE id = $1 AND org_id = $2 RETURNING *, expires_at <= now() AS expired`,
      [id, p.orgId],
    );
    if (!rows[0]) return reply.code(404).send({ error: "enrollment_not_found" });
    // Joins still waiting on this code are refused with it.
    await pool.query("UPDATE enrollment_request SET status = 'denied', decided_by = $2, decided_at = now() WHERE enrollment_id = $1 AND status = 'pending'", [id, auth.actorLabel(p)]);
    await audit({ orgId: p.orgId, actor: p, action: "enroll.revoke", outcome: "ok", targetType: "enrollment", targetId: id });
    return toEnrollment(rows[0]);
  });

  const decide = (approve: boolean) => async (req: FastifyRequest, reply: FastifyReply) => {
    const s = await sessionOf(req, reply);
    if (!s) return;
    const requestId = (req.params as { requestId: string }).requestId;
    if (!ID_RE.test(requestId)) return reply.code(400).send({ error: "invalid_request_id" });
    const p = memberOf(req);
    try {
      const out = await tx(pool, async (c) => {
        const { rows } = await c.query<RequestRow>(
          "SELECT *, expires_at <= now() AS expired FROM enrollment_request WHERE id = $1 AND session_id = $2 FOR UPDATE",
          [requestId, s.id],
        );
        const r = rows[0];
        if (!r) throw new Refusal(404, "request_not_found");
        if (r.status !== "pending") throw new Refusal(409, `request_${r.status}`);
        if (r.expired) throw new Refusal(410, "request_expired");
        if (!approve) {
          await c.query("UPDATE enrollment_request SET status = 'denied', decided_by = $2, decided_at = now() WHERE id = $1", [r.id, auth.actorLabel(p)]);
          return { request: { ...toRequest(r), status: "denied" as const }, device: null };
        }
        if (s.endedAt) throw new Refusal(409, "session_ended");
        const e = await enrollDevice(c, {
          session: s, orgId: p.orgId, person: { athleteId: r.athlete_id, label: r.label, marker: r.marker }, method: "session_code", enrollmentId: r.enrollment_id,
          device: { clientKind: r.client_kind, clientLabel: r.client_label, capabilities: r.capabilities, expectedIntervalS: r.expected_interval_s },
          disclosureVersion: r.disclosure_version, acknowledgedAt: r.created_at, approvedBy: auth.actorLabel(p),
        });
        if ("error" in e) throw new Refusal(e.status, e.error);
        await c.query("UPDATE enrollment_request SET status = 'approved', device_id = $2, decided_by = $3, decided_at = now() WHERE id = $1", [r.id, e.deviceId, auth.actorLabel(p)]);
        return { request: { ...toRequest(r), status: "approved" as const }, device: e.device };
      });
      if (out.device) hub.announce({ type: "device_registered", sessionId: s.id, device: out.device });
      await audit({ orgId: p.orgId, actor: p, action: approve ? "enroll.approve" : "enroll.deny", outcome: "ok", targetType: "session", targetId: s.id, detail: { request: requestId, ...(out.device ? { device: out.device.deviceId } : {}) } });
      return out.request;
    } catch (e) {
      if (e instanceof Refusal) return reply.code(e.status).send({ error: e.code });
      throw e;
    }
  };
  app.post("/v1/sessions/:id/enrollment-requests/:requestId/approve", ownedSession("coach"), decide(true));
  app.post("/v1/sessions/:id/enrollment-requests/:requestId/deny", ownedSession("coach"), decide(false));

  // Removes a device from tracking: its credentials stop working at once. Its data and registration stay.
  app.post("/v1/sessions/:id/devices/:deviceId/revoke", ownedSession("coach"), async (req, reply) => {
    const s = await sessionOf(req, reply);
    if (!s) return;
    const deviceId = (req.params as { deviceId: string }).deviceId;
    if (!ID_RE.test(deviceId)) return reply.code(400).send({ error: "invalid_device_id" });
    if (!(await repo.getDevice(pool, s.id, deviceId))) return reply.code(404).send({ error: "device_not_registered" });
    const n = await auth.revokeDeviceCredentials(pool, s.id, deviceId);
    const p = memberOf(req);
    await audit({ orgId: p.orgId, actor: p, action: "device.revoke", outcome: "ok", targetType: "device", targetId: `${s.id}/${deviceId}`, detail: { credentials: n } });
    return { deviceId, revoked: n };
  });

  // ── Coach: consent records of roster athletes ──────────────────────────────

  app.get("/v1/roster-athletes/:id/consents", coachOwnedAthlete, async (req, reply) => {
    const id = (req.params as { id: string }).id;
    if (!ID_RE.test(id)) return reply.code(400).send({ error: "invalid_athlete_id" });
    const { rows: a } = await pool.query("SELECT 1 FROM roster_athlete WHERE id = $1 AND org_id = $2", [id, orgOf(req)]);
    if (!a.length) return reply.code(404).send({ error: "athlete_not_found" });
    const { rows } = await pool.query<ConsentRow>(`${CONSENT_SELECT} WHERE athlete_id = $1 ORDER BY recorded_at DESC LIMIT 100`, [id]);
    return { consents: rows.map(toConsent) };
  });

  app.post("/v1/roster-athletes/:id/consents", coachOwnedAthlete, async (req, reply) => {
    const id = (req.params as { id: string }).id;
    if (!ID_RE.test(id)) return reply.code(400).send({ error: "invalid_athlete_id" });
    const body = parse(recordConsentSchema, req.body, reply);
    if (!body) return;
    const p = memberOf(req);
    const { rows: a } = await pool.query<{ synthetic: boolean }>("SELECT synthetic FROM roster_athlete WHERE id = $1 AND org_id = $2", [id, p.orgId]);
    if (!a[0]) return reply.code(404).send({ error: "athlete_not_found" });
    // A synthetic athlete's consent is synthetic, and only a synthetic athlete's can be.
    if (a[0].synthetic !== (body.method === "synthetic")) return reply.code(422).send({ error: "synthetic_mismatch" });
    const cid = newId("cns");
    const { rows } = await pool.query<ConsentRow>(
      `WITH ins AS (INSERT INTO consent_record (id, org_id, athlete_id, given_by, method, given_on, expires_on, note, recorded_by, synthetic)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING *)
       ${CONSENT_SELECT.replace("FROM consent_record", "FROM ins")}`,
      [cid, p.orgId, id, body.givenBy, body.method, body.givenOn, body.expiresOn, body.note, auth.actorLabel(p), a[0].synthetic],
    );
    await audit({ orgId: p.orgId, actor: p, action: "consent.record", outcome: "ok", targetType: "roster_athlete", targetId: id, detail: { consent: cid, givenBy: body.givenBy, method: body.method } });
    return reply.code(201).send(toConsent(rows[0]!));
  });

  // Withdrawing consent stops that athlete's devices in every session still running.
  app.post("/v1/consents/:id/withdraw", coachOwnedConsent, async (req, reply) => {
    const id = (req.params as { id: string }).id;
    if (!ID_RE.test(id)) return reply.code(400).send({ error: "invalid_consent_id" });
    const p = memberOf(req);
    const out = await tx(pool, async (c) => {
      const { rows } = await c.query<{ athlete_id: string | null }>(
        "UPDATE consent_record SET withdrawn_at = COALESCE(withdrawn_at, now()), withdrawn_by = COALESCE(withdrawn_by, $3) WHERE id = $1 AND org_id = $2 RETURNING athlete_id",
        [id, p.orgId, auth.actorLabel(p)],
      );
      if (!rows[0]) return null;
      // A participant's on-device consent covers the device registered with it; an athlete's covers all their devices.
      const r = await c.query(
        `UPDATE device_credential k SET revoked_at = now()
         FROM session_device d JOIN session s ON s.id = d.session_id
         LEFT JOIN device_registration g ON g.session_id = d.session_id AND g.device_id = d.device_id
         WHERE k.session_id = d.session_id AND k.device_id = d.device_id AND k.revoked_at IS NULL AND s.ended_at IS NULL
           AND (($2::text IS NOT NULL AND d.athlete_id = $2) OR g.consent_id = $1)`,
        [id, rows[0].athlete_id],
      );
      return { revoked: r.rowCount ?? 0 };
    });
    if (!out) return reply.code(404).send({ error: "consent_not_found" });
    await audit({ orgId: p.orgId, actor: p, action: "consent.withdraw", outcome: "ok", targetType: "consent", targetId: id, detail: { credentialsRevoked: out.revoked } });
    const { rows } = await pool.query<ConsentRow>(`${CONSENT_SELECT} WHERE id = $1`, [id]);
    return { consent: toConsent(rows[0]!), credentialsRevoked: out.revoked };
  });

  // ── Devices: opening a code, enrolling, waiting for approval ──────────────

  /** Too many failed code attempts recently (any code, any client): refuse for the rest of the window. */
  const throttled = async (reply: FastifyReply): Promise<boolean> => {
    const { rows } = await pool.query<{ n: string }>(
      "SELECT count(*) AS n FROM audit_event WHERE action = 'enroll.attempt' AND outcome <> 'ok' AND at > now() - make_interval(secs => $1)",
      [config.attempts.windowS],
    );
    if (Number(rows[0]!.n) < config.attempts.max) return false;
    void reply.code(429).header("retry-after", String(config.attempts.windowS)).send({ error: "too_many_attempts", retryAfterS: config.attempts.windowS });
    return true;
  };
  const failedAttempt = (reason: string) => audit({ orgId: null, actor: null, action: "enroll.attempt", outcome: "failed", detail: { reason } });

  /** The enrollment a code opens, or the answer to send. Counts unknown codes as failed attempts. */
  async function findCode(db: Db, raw: string, lock: boolean): Promise<{ e: EnrollmentRow; session: SessionSummary } | { status: number; error: string }> {
    if (!codeShapeOk(raw)) {
      await failedAttempt("shape");
      return { status: 404, error: "code_not_found" };
    }
    const { rows } = await db.query<EnrollmentRow>(`${ENROLLMENT_SELECT} WHERE code_hash = $1${lock ? " FOR UPDATE" : ""}`, [digest(normalizeCode(raw))]);
    const e = rows[0];
    if (!e) {
      await failedAttempt("unknown");
      return { status: 404, error: "code_not_found" };
    }
    if (e.revoked_at) return { status: 410, error: "code_revoked" };
    if (e.used_at) return { status: 410, error: "code_used" };
    if (e.expired) return { status: 410, error: "code_expired" };
    const session = await repo.getSession(pool, e.session_id);
    if (!session) return { status: 404, error: "code_not_found" };
    if (session.endedAt) return { status: 409, error: "session_ended" };
    return { e, session };
  }

  app.post("/v1/enroll/lookup", open, async (req, reply) => {
    const body = parse(lookupCodeSchema, req.body, reply);
    if (!body || (await throttled(reply))) return;
    const f = await findCode(pool, body.code, false);
    if ("error" in f) return reply.code(f.status).send({ error: f.error });
    const { e, session } = f;
    const org = await auth.getOrganization(pool, e.org_id);
    let invitee: CodeLookup["invitee"] = null;
    if (e.kind === "invite") {
      if (e.athlete_id && session.team) {
        const a = await rosterAthlete(pool, session.team.seasonId, e.athlete_id);
        invitee = a ? { label: a.display_name, marker: a.jersey ?? initials(a.display_name) } : null;
        if (!a) return reply.code(410).send({ error: "code_revoked" });
      } else {
        invitee = { label: e.participant_label!, marker: e.participant_marker! };
      }
    }
    // A session code for a season's session lists who may join: consent recorded, not yet enrolled. Names and jerseys only.
    const choices =
      e.kind === "session_code" && session.team
        ? (await rosterFor(pool, session.team.seasonId, session.id))
            .filter((a) => a.consent && !a.enrolledDeviceId)
            .map((a) => ({ athleteId: a.athleteId, label: a.displayName, jersey: a.jersey }))
        : [];
    const out: CodeLookup = {
      kind: e.kind, organization: org?.name ?? "", sessionName: session.name, teamName: session.team?.name ?? null, synthetic: session.synthetic,
      mode: session.team ? "roster" : "participants", expiresAt: e.expires_at.toISOString(), invitee, choices, disclosure: TRACKING_DISCLOSURE,
    };
    return out;
  });

  app.post("/v1/enroll/claim", open, async (req, reply) => {
    const body = parse(claimSchema, req.body, reply);
    if (!body || (await throttled(reply))) return;
    if (body.disclosureVersion !== TRACKING_DISCLOSURE.version) return reply.code(409).send({ error: "disclosure_changed" });
    try {
      const out = await tx(pool, async (c) => {
        const f = await findCode(c, body.code, true);
        if ("error" in f) throw new Refusal(f.status, f.error);
        const { e, session } = f;
        // Sessions without a season are adult developer tests (or synthetic): the participant confirms they are an adult testing on themselves.
        if (!session.team && !session.synthetic && !body.adultSelfTest) throw new Refusal(422, "adult_self_test_required");
        const ack = new Date();
        if (e.kind === "invite") {
          const person: Person = e.athlete_id
            ? { athleteId: e.athlete_id, label: "", marker: "" }
            : { athleteId: null, label: e.participant_label!, marker: e.participant_marker! };
          const r = await enrollDevice(c, {
            session, orgId: e.org_id, person, method: "invite", enrollmentId: e.id, device: body.device,
            disclosureVersion: body.disclosureVersion, acknowledgedAt: ack, approvedBy: null,
          });
          if ("error" in r) throw new Refusal(r.status, r.error);
          await c.query("UPDATE enrollment SET used_at = now() WHERE id = $1", [e.id]);
          const cred = await auth.issueDeviceCredential(c, { orgId: e.org_id, sessionId: session.id, deviceId: r.deviceId, issuedBy: `enrollment:${e.id}`, hours: config.deviceCredentialHours });
          const d = r.device;
          const claimed: ClaimedCredential = {
            status: "enrolled", sessionId: session.id, sessionName: session.name, deviceId: r.deviceId, label: d.athleteLabel, marker: d.marker,
            synthetic: session.synthetic, credential: cred.credential, expiresAt: cred.expiresAt,
          };
          return { kind: "enrolled" as const, claimed, device: d, orgId: e.org_id, enrollmentId: e.id };
        }
        // A session code: the person chose themselves (or gave their name); the coach approves the join.
        let person: Person;
        if (session.team) {
          if (!body.athleteId) throw new Refusal(400, "athlete_required");
          const a = await rosterAthlete(c, session.team.seasonId, body.athleteId);
          if (!a || !(await currentConsentId(c, a.athlete_id))) throw new Refusal(422, "athlete_not_available");
          const { rows } = await c.query("SELECT 1 FROM session_device WHERE session_id = $1 AND athlete_id = $2", [session.id, a.athlete_id]);
          if (rows.length) throw new Refusal(409, "athlete_already_registered");
          person = { athleteId: a.athlete_id, label: a.display_name, marker: a.jersey ?? initials(a.display_name) };
        } else {
          if (!body.participant) throw new Refusal(400, "participant_required");
          person = { athleteId: null, ...body.participant };
        }
        const token = newSecret("kr");
        const requestId = newId("erq");
        const code = matchCode();
        const { rows } = await c.query<{ expires_at: Date }>(
          `INSERT INTO enrollment_request (id, enrollment_id, session_id, athlete_id, label, marker, poll_hash, match_code, client_kind, client_label,
             capabilities, expected_interval_s, disclosure_version, adult_self_test, expires_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, now() + make_interval(mins => $15)) RETURNING expires_at`,
          [requestId, e.id, session.id, person.athleteId, person.label, person.marker, digest(token), code, body.device.clientKind, body.device.clientLabel,
            JSON.stringify(body.device.capabilities), body.device.expectedIntervalS, body.disclosureVersion, body.adultSelfTest, REQUEST_TTL_MINUTES],
        );
        const pending: PendingClaim = { status: "pending", requestId, token, matchCode: code, expiresAt: rows[0]!.expires_at.toISOString() };
        return { kind: "pending" as const, pending, orgId: e.org_id, enrollmentId: e.id, sessionId: session.id };
      });
      if (out.kind === "enrolled") {
        hub.announce({ type: "device_registered", sessionId: out.claimed.sessionId, device: out.device });
        await audit({ orgId: out.orgId, actor: null, label: `device:${out.claimed.deviceId}`, action: "enroll.claim", outcome: "ok", targetType: "device", targetId: `${out.claimed.sessionId}/${out.claimed.deviceId}`, detail: { enrollment: out.enrollmentId, client: body.device.clientKind } });
        return reply.code(201).send(out.claimed);
      }
      await audit({ orgId: out.orgId, actor: null, label: "device (waiting for approval)", action: "enroll.request", outcome: "ok", targetType: "session", targetId: out.sessionId, detail: { enrollment: out.enrollmentId, request: out.pending.requestId, client: body.device.clientKind } });
      return reply.code(202).send(out.pending);
    } catch (e) {
      if (e instanceof Refusal) return reply.code(e.status).send({ error: e.code });
      throw e;
    }
  });

  app.post("/v1/enroll/poll", open, async (req, reply) => {
    const body = parse(pollSchema, req.body, reply);
    if (!body) return;
    const out = await tx(pool, async (c): Promise<{ result: PollResult; orgId?: string; deviceId?: string; sessionId?: string } | null> => {
      const { rows } = await c.query<RequestRow & { org_id: string }>(
        `SELECT r.*, r.expires_at <= now() AS expired, e.org_id FROM enrollment_request r JOIN enrollment e ON e.id = r.enrollment_id
         WHERE r.poll_hash = $1 FOR UPDATE OF r`,
        [digest(body.token)],
      );
      const r = rows[0];
      if (!r) return null;
      if (r.status === "pending") return { result: r.expired ? { status: "expired" } : { status: "pending", expiresAt: r.expires_at.toISOString(), matchCode: r.match_code } };
      if (r.status !== "approved") return { result: { status: r.status } };
      // Approved: the credential is issued to this poll, once.
      const session = await repo.getSession(pool, r.session_id);
      if (!session || session.endedAt || !r.device_id) return { result: { status: "expired" } };
      const cred = await auth.issueDeviceCredential(c, { orgId: r.org_id, sessionId: r.session_id, deviceId: r.device_id, issuedBy: `enrollment:${r.enrollment_id}`, hours: config.deviceCredentialHours });
      await c.query("UPDATE enrollment_request SET status = 'collected' WHERE id = $1", [r.id]);
      return {
        orgId: r.org_id, deviceId: r.device_id, sessionId: r.session_id,
        result: {
          status: "enrolled", sessionId: r.session_id, sessionName: session.name, deviceId: r.device_id, label: r.label, marker: r.marker,
          synthetic: session.synthetic, credential: cred.credential, expiresAt: cred.expiresAt,
        },
      };
    });
    if (!out) return reply.code(404).send({ error: "request_not_found" });
    if (out.deviceId) {
      await audit({ orgId: out.orgId!, actor: null, label: `device:${out.deviceId}`, action: "enroll.collect", outcome: "ok", targetType: "device", targetId: `${out.sessionId}/${out.deviceId}` });
    }
    return out.result;
  });
}

/** For the coach registration route: records that a coach registered this device. */
export async function recordCoachRegistration(pool: Pool | PoolClient, sessionId: string, deviceId: string, by: Principal) {
  await pool.query(
    "INSERT INTO device_registration (session_id, device_id, method, approved_by) VALUES ($1, $2, 'coach', $3) ON CONFLICT DO NOTHING",
    [sessionId, deviceId, auth.actorLabel(by)],
  );
}
