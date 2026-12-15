import { randomBytes, randomInt } from "node:crypto";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { Pool, PoolClient } from "pg";
import { z } from "zod";
import {
  claimSchema,
  CODE_ALPHABET,
  COLLECT_TTL_MINUTES,
  codeShapeOk,
  createEnrollmentSchema,
  ENROLLMENT_HISTORY_PAGE,
  enrollmentHistoryQuerySchema,
  formatCode,
  INVITE_CODE_LENGTH,
  lookupCodeSchema,
  normalizeCode,
  pollSchema,
  recordConsentSchema,
  REQUEST_TTL_MINUTES,
  SESSION_CODE_LENGTH,
  TRACKING_DISCLOSURE,
  withdrawConsentSchema,
  type ClaimedCredential,
  type CodeLookup,
  type ConsentRecord,
  type CreatedEnrollment,
  type CredentialState,
  type DeviceRegistration,
  type Enrollment,
  type EnrollmentHistoryPage,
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
import { tx } from "./db";
import * as repo from "./repo";
import { rosterInitials } from "./teams";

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

/**
 * Consent dates are calendar dates in UTC (audit #151): "today" is the UTC date, and a record covers its last day
 * until 24:00 UTC. The same rule decides eligibility (current), the end of device permissions, and what screens show,
 * whatever the database session's time zone.
 */
const TODAY = "(now() AT TIME ZONE 'UTC')::date";
/** SQL: whether the consent record (columns of alias `c`, or unqualified with "") is current. */
const isCurrent = (c: string) => {
  const p = c ? `${c}.` : "";
  return `(${p}withdrawn_at IS NULL AND ${p}superseded_at IS NULL AND ${p}given_on <= ${TODAY} AND (${p}expires_on IS NULL OR ${p}expires_on >= ${TODAY}))`;
};
/** SQL: the instant a record's last covered day ends (null when open-ended). */
const endsAt = (c: string) => `((${c ? `${c}.` : ""}expires_on + 1)::timestamp AT TIME ZONE 'UTC')`;

interface ConsentRow {
  id: string; athlete_id: string | null; given_by: ConsentRecord["givenBy"]; method: ConsentRecord["method"]; given_on: string; expires_on: string | null;
  note: string | null; recorded_by: string; recorded_at: Date; withdrawn_at: Date | null; withdrawn_by: string | null; synthetic: boolean; current: boolean;
  superseded_at: Date | null; superseded_by: string | null; ends_at: Date | null; state: ConsentRecord["state"];
}
const CONSENT_SELECT = `SELECT id, athlete_id, given_by, method, to_char(given_on, 'YYYY-MM-DD') AS given_on, to_char(expires_on, 'YYYY-MM-DD') AS expires_on,
  note, recorded_by, recorded_at, withdrawn_at, withdrawn_by, superseded_at, superseded_by, synthetic,
  ${isCurrent("")} AS current, ${endsAt("")} AS ends_at,
  CASE WHEN withdrawn_at IS NOT NULL THEN 'withdrawn' WHEN superseded_at IS NOT NULL THEN 'superseded'
       WHEN given_on > ${TODAY} THEN 'scheduled' WHEN expires_on < ${TODAY} THEN 'expired' ELSE 'current' END AS state
  FROM consent_record`;
const toConsent = (r: ConsentRow): ConsentRecord => ({
  id: r.id, athleteId: r.athlete_id, givenBy: r.given_by, method: r.method, givenOn: r.given_on, expiresOn: r.expires_on, note: r.note,
  recordedBy: r.recorded_by, recordedAt: r.recorded_at.toISOString(), withdrawnAt: r.withdrawn_at?.toISOString() ?? null, withdrawnBy: r.withdrawn_by,
  supersededAt: r.superseded_at?.toISOString() ?? null, supersededBy: r.superseded_by,
  synthetic: r.synthetic, current: r.current, endsAt: r.ends_at?.toISOString() ?? null, state: r.state,
});

interface EnrollmentRow {
  id: string; org_id: string; session_id: string; kind: Enrollment["kind"]; athlete_id: string | null; participant_label: string | null; participant_marker: string | null;
  created_by: string; created_at: Date; expires_at: Date; used_at: Date | null; revoked_at: Date | null; expired: boolean;
}
const ENROLLMENT_SELECT = "SELECT *, expires_at <= now() AS expired FROM enrollment";
/**
 * Codes as the coach's summary shows them (audit #156): a code still open when its session ended expired with the
 * session (`expires_at` is then the end). Alias `e`, joined with its session `s`.
 */
const ENROLLMENT_VIEW = `SELECT e.id, e.org_id, e.session_id, e.kind, e.athlete_id, e.participant_label, e.participant_marker, e.created_by, e.created_at,
  CASE WHEN e.used_at IS NULL AND e.revoked_at IS NULL THEN LEAST(e.expires_at, COALESCE(s.ended_at, e.expires_at)) ELSE e.expires_at END AS expires_at,
  e.used_at, e.revoked_at, (e.expires_at <= now() OR s.ended_at IS NOT NULL) AS expired
  FROM enrollment e JOIN session s ON s.id = e.session_id`;
/** SQL: a code that can still be used (audit #160: listed apart from history, however many older codes exist). */
const CODE_ACTIVE = "(s.ended_at IS NULL AND e.revoked_at IS NULL AND e.used_at IS NULL AND e.expires_at > now())";
/** Join requests as the coach's summary shows them (audit #156: a pending join of an ended session expired with it). */
const REQUEST_VIEW = "SELECT r.*, (r.expires_at <= now() OR s.ended_at IS NOT NULL) AS expired FROM enrollment_request r JOIN session s ON s.id = r.session_id";
/** SQL: a join the coach can still act on (approve, refuse or cancel). */
const REQUEST_ACTIVE = "(s.ended_at IS NULL AND ((r.status = 'pending' AND r.expires_at > now()) OR r.status = 'approved'))";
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
  disclosure_version: string; adult_self_test: boolean; status: "pending" | "approved" | "denied" | "collected" | "cancelled" | "expired"; device_id: string | null;
  created_at: Date; expires_at: Date; expired: boolean; collect_by: Date | null;
}
const toRequest = (r: RequestRow): EnrollmentRequest => ({
  id: r.id, athleteId: r.athlete_id, label: r.label, marker: r.marker, matchCode: r.match_code, clientKind: r.client_kind, clientLabel: r.client_label,
  status: r.status === "pending" && r.expired ? "expired" : r.status, createdAt: r.created_at.toISOString(), expiresAt: r.expires_at.toISOString(),
  collectBy: r.status === "approved" ? r.collect_by?.toISOString() ?? null : null,
});

/** Active roster athletes of the season, with their current consent and the device enrolled for them in this session. */
async function rosterFor(db: Db, seasonId: string, sessionId: string): Promise<EnrollmentRosterAthlete[]> {
  const { rows } = await db.query<{
    athlete_id: string; display_name: string; jersey: string | null; school_ref: string; positions: string[]; synthetic: boolean;
    device_id: string | null; removed: boolean | null; consent_id: string | null; scheduled_id: string | null; past_id: string | null;
  }>(
    `SELECT e.athlete_id, a.display_name, e.jersey, a.school_ref, e.positions, a.synthetic, d.device_id, d.removed,
       (SELECT c.id FROM consent_record c WHERE c.athlete_id = e.athlete_id AND ${isCurrent("c")}
          ORDER BY c.recorded_at DESC LIMIT 1) AS consent_id,
       (SELECT c.id FROM consent_record c WHERE c.athlete_id = e.athlete_id AND c.withdrawn_at IS NULL AND c.superseded_at IS NULL
          AND c.given_on > ${TODAY} ORDER BY c.given_on, c.recorded_at LIMIT 1) AS scheduled_id,
       (SELECT c.id FROM consent_record c WHERE c.athlete_id = e.athlete_id AND c.superseded_at IS NULL
          AND (c.withdrawn_at IS NOT NULL OR c.expires_on < ${TODAY}) ORDER BY COALESCE(c.withdrawn_at, c.recorded_at) DESC LIMIT 1) AS past_id
     FROM roster_entry e JOIN roster_athlete a ON a.id = e.athlete_id
     LEFT JOIN LATERAL (SELECT d.device_id, ${DEVICE_REMOVED("d")} AS removed FROM session_device d
                        WHERE d.session_id = $2 AND d.athlete_id = e.athlete_id AND d.replaced_at IS NULL) d ON true
     WHERE e.season_id = $1 AND e.status = 'active'
     ORDER BY a.display_name, e.athlete_id`,
    [seasonId, sessionId],
  );
  const ids = rows.flatMap((r) => [r.consent_id, r.scheduled_id, r.past_id]).filter((x): x is string => x !== null);
  const consents = ids.length ? (await db.query<ConsentRow>(`${CONSENT_SELECT} WHERE id = ANY($1)`, [ids])).rows.map(toConsent) : [];
  const byId = new Map(consents.map((c) => [c.id, c]));
  const get = (id: string | null) => (id ? byId.get(id) ?? null : null);
  return rows.map((r) => ({
    athleteId: r.athlete_id, displayName: r.display_name, jersey: r.jersey, schoolRef: r.school_ref, positions: r.positions, synthetic: r.synthetic,
    consent: get(r.consent_id), scheduledConsent: get(r.scheduled_id), pastConsent: r.consent_id ? null : get(r.past_id),
    enrolledDeviceId: r.device_id && !r.removed ? r.device_id : null,
    removedDeviceId: r.device_id && r.removed ? r.device_id : null,
  }));
}

/**
 * Audit #154: SQL, whether the session device (alias) was removed: it had a permission and none is usable now (every
 * credential revoked or expired). A device still waiting to collect its first credential is not removed.
 */
const DEVICE_REMOVED = (d: string) => `(EXISTS (SELECT 1 FROM device_credential k WHERE k.session_id = ${d}.session_id AND k.device_id = ${d}.device_id)
  AND NOT EXISTS (SELECT 1 FROM device_credential k WHERE k.session_id = ${d}.session_id AND k.device_id = ${d}.device_id AND k.revoked_at IS NULL AND k.expires_at > now()))`;

/**
 * Audit #154: the athlete's current (not replaced) device in the session, and whether it was removed. `lock` holds
 * its row until the caller's transaction ends, so two replacements of one device serialize.
 */
async function currentDevice(db: Db, sessionId: string, athleteId: string, lock = false): Promise<{ deviceId: string; removed: boolean } | null> {
  const { rows } = await db.query<{ device_id: string; removed: boolean }>(
    `SELECT d.device_id, ${DEVICE_REMOVED("d")} AS removed FROM session_device d
     WHERE d.session_id = $1 AND d.athlete_id = $2 AND d.replaced_at IS NULL${lock ? " FOR UPDATE" : ""}`,
    [sessionId, athleteId],
  );
  return rows[0] ? { deviceId: rows[0].device_id, removed: rows[0].removed } : null;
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
    `SELECT id FROM consent_record c WHERE athlete_id = $1 AND ${isCurrent("c")} ORDER BY recorded_at DESC LIMIT 1`,
    [athleteId],
  );
  return rows[0]?.id ?? null;
}

/**
 * Audit #151: how long a device may hold a permission on the strength of consent. A roster athlete's device: until
 * the end of their current consent (null = open-ended), or not at all without one. A participant's device: while
 * the consent they gave on it stands. A device a coach registered without consent: no consent limit (null).
 */
export async function consentLimit(db: Db, sessionId: string, deviceId: string): Promise<{ notAfter: Date | null } | { refused: "consent_missing" }> {
  const { rows } = await db.query<{ consent_id: string | null; athlete_id: string | null; withdrawn: boolean }>(
    `SELECT g.consent_id, c.athlete_id, (c.withdrawn_at IS NOT NULL OR c.superseded_at IS NOT NULL) AS withdrawn
     FROM device_registration g LEFT JOIN consent_record c ON c.id = g.consent_id WHERE g.session_id = $1 AND g.device_id = $2`,
    [sessionId, deviceId],
  );
  const g = rows[0];
  if (!g?.consent_id) return { notAfter: null };
  if (g.athlete_id === null) return g.withdrawn ? { refused: "consent_missing" } : { notAfter: null };
  return athleteConsentLimit(db, g.athlete_id);
}

/** Audit #151: the end of a roster athlete's current consent (null = open-ended), or a refusal without one. */
async function athleteConsentLimit(db: Db, athleteId: string): Promise<{ notAfter: Date | null } | { refused: "consent_missing" }> {
  const { rows } = await db.query<{ n: string; open: boolean | null; until: Date | null }>(
    `SELECT count(*) AS n, bool_or(c.expires_on IS NULL) AS open, max(${endsAt("c")}) AS until FROM consent_record c WHERE c.athlete_id = $1 AND ${isCurrent("c")}`,
    [athleteId],
  );
  const r = rows[0]!;
  if (Number(r.n) === 0) return { refused: "consent_missing" };
  return { notAfter: r.open ? null : r.until };
}

/**
 * Audit #152: releases the device registration kept for an approved join that never collected its credential
 * (no credential was issued, so no data can exist). Inside the caller's transaction.
 */
async function releaseReservation(c: Db, sessionId: string, deviceId: string | null): Promise<void> {
  if (!deviceId) return;
  await c.query(
    `DELETE FROM session_device d WHERE d.session_id = $1 AND d.device_id = $2
       AND NOT EXISTS (SELECT 1 FROM device_credential k WHERE k.session_id = d.session_id AND k.device_id = d.device_id)
       AND NOT EXISTS (SELECT 1 FROM telemetry_sample t WHERE t.session_id = d.session_id AND t.device_id = d.device_id)`,
    [sessionId, deviceId],
  );
}

/**
 * Audit #152: approved joins whose device did not collect in time, or whose session has ended, expire and release
 * their reservation, so an abandoned join never blocks a legitimate retry. Inside the caller's transaction.
 */
async function expireUncollected(c: Db, sessionId: string): Promise<void> {
  const { rows } = await c.query<{ id: string; device_id: string | null }>(
    `UPDATE enrollment_request r SET status = 'expired' FROM session s
     WHERE r.session_id = $1 AND s.id = r.session_id AND r.status = 'approved' AND (r.collect_by <= now() OR s.ended_at IS NOT NULL)
     RETURNING r.id, r.device_id`,
    [sessionId],
  );
  for (const r of rows) await releaseReservation(c, sessionId, r.device_id);
}

/** The same grapheme-aware field marker as a roster-bound coach registration (audits #116, #166). */
export const initials = rosterInitials;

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
): Promise<{ device: SessionDevice; deviceId: string; replaced: string | null } | { error: string; status: number }> {
  const s = e.session;
  let reg: RegisterDevice;
  let consentId: string | null = null;
  let replaced: string | null = null;
  if (e.person.athleteId !== null) {
    if (!s.team) return { status: 422, error: "not_a_season_session" };
    const a = await rosterAthlete(c, s.team.seasonId, e.person.athleteId);
    if (!a) return { status: 404, error: "athlete_not_on_roster" };
    if (a.synthetic !== s.synthetic) return { status: 422, error: "synthetic_mismatch" };
    consentId = await currentConsentId(c, a.athlete_id);
    if (!consentId) return { status: 422, error: "consent_missing" };
    // Audit #154: a device of this athlete that was removed (or whose permission expired) is replaced by this one: it
    // keeps its samples under the same athlete, and never gets a permission again. A device still in use is not.
    const cur = await currentDevice(c, s.id, a.athlete_id, true);
    if (cur && !cur.removed) return { status: 409, error: "athlete_already_registered" };
    replaced = cur?.deviceId ?? null;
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
  if (replaced) await c.query("UPDATE session_device SET replaced_at = now(), replaced_by = $3 WHERE session_id = $1 AND device_id = $2", [s.id, replaced, reg.deviceId]);
  const r = await repo.registerDevice(c, s.id, reg, e.person.athleteId !== null ? s.team!.id : null);
  if ("conflict" in r) return { status: 409, error: r.conflict === "athlete" ? "athlete_already_registered" : "device_already_registered" };
  await c.query(
    `INSERT INTO device_registration (session_id, device_id, method, enrollment_id, client_kind, client_label, disclosure_version,
       disclosure_acknowledged_at, identity_confirmed_at, consent_id, approved_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $8, $9, $10)`,
    [s.id, reg.deviceId, e.method, e.enrollmentId, e.device.clientKind, e.device.clientLabel, e.disclosureVersion, e.acknowledgedAt, consentId, e.approvedBy],
  );
  return { device: r.device, deviceId: reg.deviceId, replaced };
}

/** Rolls the transaction back with an HTTP answer. */
class Refusal extends Error {
  /** `attempt`: a failed code attempt to record (outside the rolled-back transaction, so it counts; audit #164). */
  constructor(readonly status: number, readonly code: string, readonly attempt?: string) {
    super(code);
  }
}

/**
 * Audit #160: one page of a session's enrollment history (codes or join requests that can no longer be acted on),
 * newest first by (created_at, id): a keyset, so pages never repeat or skip a row, with the total.
 */
export async function enrollmentHistory(db: Db, sessionId: string, list: "codes" | "requests", after: string | null, limit: number) {
  const codes = list === "codes";
  const [view, table, active, alias] = codes ? [ENROLLMENT_VIEW, "enrollment", CODE_ACTIVE, "e"] : [REQUEST_VIEW, "enrollment_request", REQUEST_ACTIVE, "r"];
  const where = `${alias}.session_id = $1 AND NOT ${active}`;
  const [page, total] = await Promise.all([
    db.query<EnrollmentRow & RequestRow>(
      `${view} WHERE ${where}
         AND ($2::text IS NULL OR (${alias}.created_at, ${alias}.id) < (SELECT x.created_at, x.id FROM ${table} x WHERE x.id = $2 AND x.session_id = $1))
       ORDER BY ${alias}.created_at DESC, ${alias}.id DESC LIMIT $3`,
      [sessionId, after, limit + 1],
    ),
    db.query<{ n: string }>(`SELECT count(*) AS n FROM ${table} ${alias} JOIN session s ON s.id = ${alias}.session_id WHERE ${where}`, [sessionId]),
  ]);
  const more = page.rows.length > limit;
  const rows = page.rows.slice(0, limit);
  return {
    items: codes ? rows.map(toEnrollment) : rows.map(toRequest),
    total: Number(total.rows[0]!.n),
    next: more ? rows[rows.length - 1]!.id : null,
  } as EnrollmentHistoryPage<Enrollment> | EnrollmentHistoryPage<EnrollmentRequest>;
}

export async function sessionEnrollment(pool: Pool, session: SessionSummary, credentialHours: number): Promise<SessionEnrollmentView> {
  const id = session.id;
  await tx(pool, (c) => expireUncollected(c, id));
  // Audit #160: active codes and joins are read apart from history, so no number of older entries can hide them; the
  // history carries its newest page and its total (older pages: GET …/enrollment/history).
  const [activeCodes, codeHistory, activeRequests, requestHistory, devices, roster] = await Promise.all([
    pool.query<EnrollmentRow>(`${ENROLLMENT_VIEW} WHERE e.session_id = $1 AND ${CODE_ACTIVE} ORDER BY e.created_at DESC, e.id DESC`, [id]),
    enrollmentHistory(pool, id, "codes", null, ENROLLMENT_HISTORY_PAGE) as Promise<EnrollmentHistoryPage<Enrollment>>,
    pool.query<RequestRow>(`${REQUEST_VIEW} WHERE r.session_id = $1 AND ${REQUEST_ACTIVE} ORDER BY r.created_at DESC, r.id DESC`, [id]),
    enrollmentHistory(pool, id, "requests", null, ENROLLMENT_HISTORY_PAGE) as Promise<EnrollmentHistoryPage<EnrollmentRequest>>,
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
    enrollments: [...activeCodes.rows.map(toEnrollment), ...codeHistory.items],
    requests: [...activeRequests.rows.map(toRequest), ...requestHistory.items],
    history: { codes: { total: codeHistory.total, next: codeHistory.next }, requests: { total: requestHistory.total, next: requestHistory.next } },
    devices: devices.rows.map((d) => {
      // Audit #268: after the end, a credential that has neither expired nor been revoked still lets the device upload
      // what it measured before the end: "upload_only", with its real expiry, and the coach can still remove it.
      const credential: CredentialState =
        d.cred_expires === null ? "none" : d.cred_revoked ? "revoked" : d.cred_expired ? "expired" : session.endedAt ? "upload_only" : "active";
      return {
        deviceId: d.device_id, athleteId: d.athlete_id, label: d.athlete_label, marker: d.athlete_marker, method: d.method ?? "coach",
        clientKind: d.client_kind, clientLabel: d.client_label, disclosureVersion: d.disclosure_version,
        disclosureAcknowledgedAt: d.disclosure_acknowledged_at?.toISOString() ?? null, identityConfirmedAt: d.identity_confirmed_at?.toISOString() ?? null,
        consentId: d.consent_id, approvedBy: d.approved_by, enrolledAt: (d.enrolled_at ?? d.registered_at).toISOString(),
        credential, credentialExpiresAt: credential === "active" || credential === "upload_only" ? d.cred_expires!.toISOString() : null,
      };
    }),
    roster,
  };
}

/**
 * Revokes every outstanding credential that relies on a consent: all devices of the roster athlete `athleteId`, or
 * the devices registered with the consent `consentId`, in running and ended sessions alike (audit #268). Returns how many.
 */
async function revokeAthleteCredentials(c: Db, athleteId: string | null, consentId: string | null): Promise<number> {
  const r = await c.query(
    `UPDATE device_credential k SET revoked_at = now()
     FROM session_device d LEFT JOIN device_registration g ON g.session_id = d.session_id AND g.device_id = d.device_id
     WHERE k.session_id = d.session_id AND k.device_id = d.device_id AND k.revoked_at IS NULL AND k.expires_at > now()
       AND (($1::text IS NOT NULL AND d.athlete_id = $1) OR ($2::text IS NOT NULL AND g.consent_id = $2))`,
    [athleteId, consentId],
  );
  return r.rowCount ?? 0;
}

export function registerEnrollmentRoutes(app: FastifyInstance, ctx: Ctx) {
  const { pool, parse, hub, config } = ctx;
  const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
  const audit = auth.audit.bind(null, pool);
  // Changes commit together with their audit event (audit #87).
  const auditIn = auth.audit;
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

  // Audit #160: older codes or join requests of the session, a page at a time (keyset on created_at, id).
  app.get("/v1/sessions/:id/enrollment/history", ownedSession("coach"), async (req, reply) => {
    const q = parse(enrollmentHistoryQuerySchema, req.query, reply);
    if (!q) return;
    const s = await sessionOf(req, reply);
    if (!s) return;
    return enrollmentHistory(pool, s.id, q.list, q.after ?? null, q.limit);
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
    // An abandoned approved join must not block inviting the athlete again (audit #152).
    await tx(pool, (c) => expireUncollected(c, s.id));
    if (body.kind === "invite") {
      if (body.athleteId !== undefined) {
        if (!s.team) return reply.code(422).send({ error: "not_a_season_session" });
        const a = await rosterAthlete(pool, s.team.seasonId, body.athleteId);
        if (!a) return reply.code(404).send({ error: "athlete_not_on_roster" });
        if (!(await currentConsentId(pool, a.athlete_id))) return reply.code(422).send({ error: "consent_missing" });
        // Audit #154: a removed (or expired) device of the athlete does not block inviting a replacement.
        const cur = await currentDevice(pool, s.id, a.athlete_id);
        if (cur && !cur.removed) return reply.code(409).send({ error: "athlete_already_registered" });
        athleteId = a.athlete_id;
      } else {
        // Named participants join sessions without a season; a season's practices and games use the roster.
        if (s.team) return reply.code(422).send({ error: "use_the_roster" });
        participant = body.participant!;
      }
    }
    const code = newCode(body.kind === "invite" ? INVITE_CODE_LENGTH : SESSION_CODE_LENGTH);
    const id = newId("enr");
    const { rows } = await tx(pool, async (c) => {
      const ins = await c.query<EnrollmentRow>(
        `INSERT INTO enrollment (id, org_id, session_id, kind, code_hash, athlete_id, participant_label, participant_marker, created_by, expires_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, now() + make_interval(mins => $10)) RETURNING *, false AS expired`,
        [id, p.orgId, s.id, body.kind, digest(code), athleteId, participant?.label ?? null, participant?.marker ?? null, auth.actorLabel(p), body.ttlMinutes],
      );
      await auditIn(c, {
        orgId: p.orgId, actor: p, action: body.kind === "invite" ? "enroll.invite" : "enroll.session_code", outcome: "ok", targetType: "session", targetId: s.id,
        detail: { enrollment: id, minutes: body.ttlMinutes, ...(athleteId ? { athlete: athleteId } : {}) },
      });
      return ins;
    });
    const out: CreatedEnrollment = { enrollment: toEnrollment(rows[0]!), code: formatCode(code), path: `/enroll#${formatCode(code)}` };
    return reply.code(201).send(out);
  });

  app.post("/v1/enrollments/:id/revoke", coachOwnedEnrollment, async (req, reply) => {
    const id = (req.params as { id: string }).id;
    if (!ID_RE.test(id)) return reply.code(400).send({ error: "invalid_enrollment_id" });
    const p = memberOf(req);
    const row = await tx(pool, async (c) => {
      const { rows } = await c.query<EnrollmentRow>(
        `UPDATE enrollment SET revoked_at = COALESCE(revoked_at, now()) WHERE id = $1 AND org_id = $2 RETURNING *, expires_at <= now() AS expired`,
        [id, p.orgId],
      );
      if (!rows[0]) return null;
      // Joins still waiting on this code are refused with it.
      await c.query("UPDATE enrollment_request SET status = 'denied', decided_by = $2, decided_at = now() WHERE enrollment_id = $1 AND status = 'pending'", [id, auth.actorLabel(p)]);
      await auditIn(c, { orgId: p.orgId, actor: p, action: "enroll.revoke", outcome: "ok", targetType: "enrollment", targetId: id });
      return rows[0];
    });
    if (!row) return reply.code(404).send({ error: "enrollment_not_found" });
    return toEnrollment(row);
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
          await auditIn(c, { orgId: p.orgId, actor: p, action: "enroll.deny", outcome: "ok", targetType: "session", targetId: s.id, detail: { request: requestId } });
          return { request: { ...toRequest(r), status: "denied" as const }, device: null };
        }
        await expireUncollected(c, s.id); // a reservation abandoned by an earlier join is released first (audit #152)
        // Audit #164: the session as this transaction sees it (on its own connection), not as read before it began.
        const live = await repo.getSession(c, s.id);
        if (!live || live.endedAt) throw new Refusal(409, "session_ended");
        const e = await enrollDevice(c, {
          session: live, orgId: p.orgId, person: { athleteId: r.athlete_id, label: r.label, marker: r.marker }, method: "session_code", enrollmentId: r.enrollment_id,
          device: { clientKind: r.client_kind, clientLabel: r.client_label, capabilities: r.capabilities, expectedIntervalS: r.expected_interval_s },
          disclosureVersion: r.disclosure_version, acknowledgedAt: r.created_at, approvedBy: auth.actorLabel(p),
        });
        if ("error" in e) throw new Refusal(e.status, e.error);
        // Audit #152: approved, awaiting collection: the device has COLLECT_TTL_MINUTES to collect its credential.
        const { rows: done } = await c.query<RequestRow>(
          `UPDATE enrollment_request SET status = 'approved', device_id = $2, decided_by = $3, decided_at = now(), collect_by = now() + make_interval(mins => $4)
           WHERE id = $1 RETURNING *, expires_at <= now() AS expired`,
          [r.id, e.deviceId, auth.actorLabel(p), COLLECT_TTL_MINUTES],
        );
        await auditIn(c, { orgId: p.orgId, actor: p, action: "enroll.approve", outcome: "ok", targetType: "session", targetId: s.id, detail: { request: requestId, device: e.deviceId, ...(e.replaced ? { replaces: e.replaced } : {}) } });
        return { request: toRequest(done[0]!), device: e.device };
      });
      if (out.device) hub.announce({ type: "device_registered", sessionId: s.id, device: out.device });
      return out.request;
    } catch (e) {
      if (e instanceof Refusal) return reply.code(e.status).send({ error: e.code });
      throw e;
    }
  };
  app.post("/v1/sessions/:id/enrollment-requests/:requestId/approve", ownedSession("coach"), decide(true));
  app.post("/v1/sessions/:id/enrollment-requests/:requestId/deny", ownedSession("coach"), decide(false));

  // Audit #152: the coach cancels a join that is waiting for a decision or, once approved, for its device to collect
  // the credential. The registration kept for it is released. Terminal states stay terminal (409).
  app.post("/v1/sessions/:id/enrollment-requests/:requestId/cancel", ownedSession("coach"), async (req, reply) => {
    const s = await sessionOf(req, reply);
    if (!s) return;
    const requestId = (req.params as { requestId: string }).requestId;
    if (!ID_RE.test(requestId)) return reply.code(400).send({ error: "invalid_request_id" });
    const p = memberOf(req);
    try {
      return await tx(pool, async (c) => {
        await expireUncollected(c, s.id);
        const { rows } = await c.query<RequestRow>(
          "SELECT *, expires_at <= now() AS expired FROM enrollment_request WHERE id = $1 AND session_id = $2 FOR UPDATE",
          [requestId, s.id],
        );
        const r = rows[0];
        if (!r) throw new Refusal(404, "request_not_found");
        if (r.status === "pending" && r.expired) throw new Refusal(409, "request_expired");
        if (r.status !== "pending" && r.status !== "approved") throw new Refusal(409, `request_${r.status}`);
        const { rows: done } = await c.query<RequestRow>(
          "UPDATE enrollment_request SET status = 'cancelled', decided_by = $2, decided_at = now() WHERE id = $1 RETURNING *, expires_at <= now() AS expired",
          [r.id, auth.actorLabel(p)],
        );
        await releaseReservation(c, s.id, r.device_id);
        await auditIn(c, { orgId: p.orgId, actor: p, action: "enroll.cancel", outcome: "ok", targetType: "session", targetId: s.id, detail: { request: r.id, was: r.status } });
        return toRequest(done[0]!);
      });
    } catch (e) {
      if (e instanceof Refusal) return reply.code(e.status).send({ error: e.code });
      throw e;
    }
  });

  // Removes a device from tracking: its credentials stop working at once. Its data and registration stay.
  app.post("/v1/sessions/:id/devices/:deviceId/revoke", ownedSession("coach"), async (req, reply) => {
    const s = await sessionOf(req, reply);
    if (!s) return;
    const deviceId = (req.params as { deviceId: string }).deviceId;
    if (!ID_RE.test(deviceId)) return reply.code(400).send({ error: "invalid_device_id" });
    if (!(await repo.getDevice(pool, s.id, deviceId))) return reply.code(404).send({ error: "device_not_registered" });
    const p = memberOf(req);
    // Also after the session ended: a device may still hold an upload-only permission then (audit #268).
    const n = await tx(pool, async (c) => {
      const k = await auth.revokeDeviceCredentials(c, s.id, deviceId);
      await auditIn(c, { orgId: p.orgId, actor: p, action: "device.revoke", outcome: "ok", targetType: "device", targetId: `${s.id}/${deviceId}`, detail: { credentials: k } });
      return k;
    });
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
    const cid = newId("cns");
    // Audit #150: one open record per period. The athlete row lock serializes concurrent and duplicate submissions
    // (and withdrawals), so two overlapping grants can never both be stored, and none can stay behind unseen.
    try {
      const out = await tx(pool, async (c) => {
        const { rows: a } = await c.query<{ synthetic: boolean }>("SELECT synthetic FROM roster_athlete WHERE id = $1 AND org_id = $2 FOR UPDATE", [id, p.orgId]);
        if (!a[0]) throw new Refusal(404, "athlete_not_found");
        // A synthetic athlete's consent is synthetic, and only a synthetic athlete's can be.
        if (a[0].synthetic !== (body.method === "synthetic")) throw new Refusal(422, "synthetic_mismatch");
        const { rows: overlap } = await c.query<ConsentRow>(
          `${CONSENT_SELECT} WHERE athlete_id = $1 AND withdrawn_at IS NULL AND superseded_at IS NULL
             AND given_on <= COALESCE($3::date, 'infinity'::date) AND COALESCE(expires_on, 'infinity'::date) >= $2::date
           ORDER BY recorded_at`,
          [id, body.givenOn, body.expiresOn],
        );
        if (overlap.length && !body.supersede) return { overlaps: overlap.map(toConsent) };
        await c.query(
          "INSERT INTO consent_record (id, org_id, athlete_id, given_by, method, given_on, expires_on, note, recorded_by, synthetic) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)",
          [cid, p.orgId, id, body.givenBy, body.method, body.givenOn, body.expiresOn, body.note, auth.actorLabel(p), a[0].synthetic],
        );
        if (overlap.length) await c.query("UPDATE consent_record SET superseded_at = now(), superseded_by = $2 WHERE id = ANY($1::text[])", [overlap.map((o) => o.id), cid]);
        // Replaced by a grant that is not current yet: the athlete has no current consent, so their devices stop.
        const revoked = (await currentConsentId(c, id)) ? 0 : await revokeAthleteCredentials(c, id, null);
        await auditIn(c, {
          orgId: p.orgId, actor: p, action: "consent.record", outcome: "ok", targetType: "roster_athlete", targetId: id,
          detail: { consent: cid, givenBy: body.givenBy, method: body.method, ...(overlap.length ? { superseded: overlap.map((o) => o.id), credentialsRevoked: revoked } : {}) },
        });
        return { created: toConsent((await c.query<ConsentRow>(`${CONSENT_SELECT} WHERE id = $1`, [cid])).rows[0]!) };
      });
      if ("overlaps" in out) return reply.code(409).send({ error: "consent_overlaps", current: out.overlaps });
      return reply.code(201).send(out.created);
    } catch (e) {
      if (e instanceof Refusal) return reply.code(e.status).send({ error: e.code });
      throw e;
    }
  });

  // Withdrawing consent stops that athlete's devices at once (audit #150, #268): athlete-wide, every open record of
  // theirs (current, overlapping or future) is withdrawn, so no other grant can take its place unseen; history stays.
  // Every outstanding permission goes, in running and in ended sessions (an ended session's devices may still hold
  // an upload-only permission). A participant's on-device consent covers the device registered with it.
  app.post("/v1/consents/:id/withdraw", coachOwnedConsent, async (req, reply) => {
    const id = (req.params as { id: string }).id;
    if (!ID_RE.test(id)) return reply.code(400).send({ error: "invalid_consent_id" });
    const body = parse(withdrawConsentSchema, req.body ?? {}, reply);
    if (!body) return;
    const p = memberOf(req);
    const out = await tx(pool, async (c) => {
      const { rows: found } = await c.query<{ athlete_id: string | null }>("SELECT athlete_id FROM consent_record WHERE id = $1 AND org_id = $2", [id, p.orgId]);
      if (!found[0]) return null;
      const athleteId = found[0].athlete_id;
      if (athleteId) await c.query("SELECT 1 FROM roster_athlete WHERE id = $1 FOR UPDATE", [athleteId]);
      if (body.scope === "scheduled_record") {
        // Audit #162: an entry recorded in error that has not taken effect yet is withdrawn alone. It backs no device
        // permission (only current records do), so no device stops; anything else needs the athlete-wide withdrawal.
        const { rows: one } = await c.query<{ id: string }>(
          `UPDATE consent_record SET withdrawn_at = now(), withdrawn_by = $3
           WHERE id = $1 AND org_id = $2 AND withdrawn_at IS NULL AND superseded_at IS NULL AND given_on > ${TODAY} RETURNING id`,
          [id, p.orgId, auth.actorLabel(p)],
        );
        if (!one[0]) return { notScheduled: true as const };
        await auditIn(c, { orgId: p.orgId, actor: p, action: "consent.withdraw", outcome: "ok", targetType: "consent", targetId: id, detail: { credentialsRevoked: 0, records: 1, scope: "scheduled_record" } });
        return { revoked: 0, records: [id] };
      }
      const { rows: withdrawn } = await c.query<{ id: string }>(
        `UPDATE consent_record SET withdrawn_at = now(), withdrawn_by = $3
         WHERE org_id = $2 AND withdrawn_at IS NULL AND (id = $1 OR ($4::text IS NOT NULL AND athlete_id = $4 AND superseded_at IS NULL))
         RETURNING id`,
        [id, p.orgId, auth.actorLabel(p), athleteId],
      );
      const revoked = await revokeAthleteCredentials(c, athleteId, id);
      await auditIn(c, { orgId: p.orgId, actor: p, action: "consent.withdraw", outcome: "ok", targetType: "consent", targetId: id, detail: { credentialsRevoked: revoked, records: withdrawn.length } });
      return { revoked, records: withdrawn.map((w) => w.id) };
    });
    if (!out) return reply.code(404).send({ error: "consent_not_found" });
    if ("notScheduled" in out) return reply.code(409).send({ error: "consent_not_scheduled" });
    const { rows } = await pool.query<ConsentRow>(`${CONSENT_SELECT} WHERE id = $1`, [id]);
    return { consent: toConsent(rows[0]!), credentialsRevoked: out.revoked, withdrawnRecords: out.records };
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

  /**
   * The enrollment a code opens, or the answer to send. An unknown code comes back with `attempt`: the caller records
   * it as a failed attempt once its transaction is over (audit #164: on the pool, never while holding a client).
   */
  async function findCode(db: Db, raw: string, lock: boolean): Promise<{ e: EnrollmentRow; session: SessionSummary } | { status: number; error: string; attempt?: string }> {
    if (!codeShapeOk(raw)) return { status: 404, error: "code_not_found", attempt: "shape" };
    const { rows } = await db.query<EnrollmentRow>(`${ENROLLMENT_SELECT} WHERE code_hash = $1${lock ? " FOR UPDATE" : ""}`, [digest(normalizeCode(raw))]);
    const e = rows[0];
    if (!e) return { status: 404, error: "code_not_found", attempt: "unknown" };
    if (e.revoked_at) return { status: 410, error: "code_revoked" };
    if (e.used_at) return { status: 410, error: "code_used" };
    if (e.expired) return { status: 410, error: "code_expired" };
    // Audit #164: on the caller's connection (the claim's transaction), not a second client from the pool.
    const session = await repo.getSession(db, e.session_id);
    if (!session) return { status: 404, error: "code_not_found" };
    if (session.endedAt) return { status: 409, error: "session_ended" };
    return { e, session };
  }

  app.post("/v1/enroll/lookup", open, async (req, reply) => {
    const body = parse(lookupCodeSchema, req.body, reply);
    if (!body || (await throttled(reply))) return;
    const f = await findCode(pool, body.code, false);
    if ("error" in f) {
      if (f.attempt) await failedAttempt(f.attempt);
      return reply.code(f.status).send({ error: f.error });
    }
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
        if ("error" in f) throw new Refusal(f.status, f.error, f.attempt);
        const { e, session } = f;
        await expireUncollected(c, session.id); // an abandoned approved join does not block this one (audit #152)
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
          // Never beyond the consent it relies on (audit #151).
          const limit = await consentLimit(c, session.id, r.deviceId);
          if ("refused" in limit) throw new Refusal(422, limit.refused);
          const cred = await auth.issueDeviceCredential(c, { orgId: e.org_id, sessionId: session.id, deviceId: r.deviceId, issuedBy: `enrollment:${e.id}`, hours: config.deviceCredentialHours, notAfter: limit.notAfter });
          const d = r.device;
          const claimed: ClaimedCredential = {
            status: "enrolled", sessionId: session.id, sessionName: session.name, deviceId: r.deviceId, label: d.athleteLabel, marker: d.marker,
            synthetic: session.synthetic, credential: cred.credential, expiresAt: cred.expiresAt,
          };
          await auditIn(c, { orgId: e.org_id, actor: null, label: `device:${claimed.deviceId}`, action: "enroll.claim", outcome: "ok", targetType: "device", targetId: `${claimed.sessionId}/${claimed.deviceId}`, detail: { enrollment: e.id, client: body.device.clientKind, ...(r.replaced ? { replaces: r.replaced } : {}) } });
          return { kind: "enrolled" as const, claimed, device: d, orgId: e.org_id, enrollmentId: e.id };
        }
        // A session code: the person chose themselves (or gave their name); the coach approves the join.
        let person: Person;
        if (session.team) {
          if (!body.athleteId) throw new Refusal(400, "athlete_required");
          const a = await rosterAthlete(c, session.team.seasonId, body.athleteId);
          if (!a || !(await currentConsentId(c, a.athlete_id))) throw new Refusal(422, "athlete_not_available");
          const cur = await currentDevice(c, session.id, a.athlete_id);
          if (cur && !cur.removed) throw new Refusal(409, "athlete_already_registered");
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
        await auditIn(c, { orgId: e.org_id, actor: null, label: "device (waiting for approval)", action: "enroll.request", outcome: "ok", targetType: "session", targetId: session.id, detail: { enrollment: e.id, request: requestId, client: body.device.clientKind } });
        return { kind: "pending" as const, pending, orgId: e.org_id, enrollmentId: e.id, sessionId: session.id };
      });
      if (out.kind === "enrolled") {
        hub.announce({ type: "device_registered", sessionId: out.claimed.sessionId, device: out.device });
        return reply.code(201).send(out.claimed);
      }
      return reply.code(202).send(out.pending);
    } catch (e) {
      if (e instanceof Refusal) {
        if (e.attempt) await failedAttempt(e.attempt);
        return reply.code(e.status).send({ error: e.code });
      }
      throw e;
    }
  });

  app.post("/v1/enroll/poll", open, async (req, reply) => {
    const body = parse(pollSchema, req.body, reply);
    if (!body) return;
    const out = await tx(pool, async (c): Promise<{ result: PollResult; orgId?: string; deviceId?: string; sessionId?: string } | null> => {
      const { rows } = await c.query<RequestRow & { org_id: string; session_ended: boolean }>(
        `SELECT r.*, r.expires_at <= now() AS expired, e.org_id, s.ended_at IS NOT NULL AS session_ended
         FROM enrollment_request r JOIN enrollment e ON e.id = r.enrollment_id JOIN session s ON s.id = r.session_id
         WHERE r.poll_hash = $1 FOR UPDATE OF r`,
        [digest(body.token)],
      );
      const r = rows[0];
      if (!r) return null;
      // Audit #156: a join still waiting when the coach ended the session ends with it, and the device is told why.
      const ended = r.session_ended ? { reason: "session_ended" as const } : {};
      if (r.status === "pending" && r.session_ended) {
        await c.query("UPDATE enrollment_request SET status = 'expired' WHERE id = $1", [r.id]);
        return { result: { status: "expired", ...ended } };
      }
      if (r.status === "pending") return { result: r.expired ? { status: "expired" } : { status: "pending", expiresAt: r.expires_at.toISOString(), matchCode: r.match_code } };
      if (r.status !== "approved") return { result: { status: r.status, ...(r.status === "expired" ? ended : {}) } };
      // Approved: the credential is issued to this poll, once, after reconciling what may have changed since the
      // approval (audit #152): too late to collect, the session ended, the device's registration is gone, or (a roster
      // athlete) their consent or active roster place is gone. Otherwise it ends: expired or cancelled, the reservation released.
      const end = async (status: "expired" | "cancelled") => {
        await c.query("UPDATE enrollment_request SET status = $2 WHERE id = $1", [r.id, status]);
        await releaseReservation(c, r.session_id, r.device_id);
        return { result: { status, ...(status === "expired" ? ended : {}) } };
      };
      const session = await repo.getSession(c, r.session_id);
      if (!session || session.endedAt || !r.device_id || (r.collect_by !== null && r.collect_by.getTime() <= Date.now())) return end("expired");
      if (!(await repo.getDevice(c, r.session_id, r.device_id))) return end("cancelled");
      if (r.athlete_id && session.team && !(await rosterAthlete(c, session.team.seasonId, r.athlete_id))) return end("cancelled");
      const limit = await consentLimit(c, r.session_id, r.device_id);
      if ("refused" in limit) return end("cancelled");
      const cred = await auth.issueDeviceCredential(c, { orgId: r.org_id, sessionId: r.session_id, deviceId: r.device_id, issuedBy: `enrollment:${r.enrollment_id}`, hours: config.deviceCredentialHours, notAfter: limit.notAfter });
      await c.query("UPDATE enrollment_request SET status = 'collected' WHERE id = $1", [r.id]);
      await auditIn(c, { orgId: r.org_id, actor: null, label: `device:${r.device_id}`, action: "enroll.collect", outcome: "ok", targetType: "device", targetId: `${r.session_id}/${r.device_id}` });
      return {
        orgId: r.org_id, deviceId: r.device_id, sessionId: r.session_id,
        result: {
          status: "enrolled", sessionId: r.session_id, sessionName: session.name, deviceId: r.device_id, label: r.label, marker: r.marker,
          synthetic: session.synthetic, credential: cred.credential, expiresAt: cred.expiresAt,
        },
      };
    });
    if (!out) return reply.code(404).send({ error: "request_not_found" });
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
