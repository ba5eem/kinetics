import type { Pool, PoolClient } from "pg";
import { digest, newId, newSecret } from "./crypto";

/** Organizations, accounts, sign-in sessions, tokens, device credentials and the audit (P07-M01). Parameterised SQL only. */

export type Role = "admin" | "coach" | "viewer";
export const ROLES: readonly Role[] = ["viewer", "coach", "admin"];
export const roleRank = (r: Role) => ROLES.indexOf(r);
export const minRole = (a: Role, b: Role): Role => (roleRank(a) <= roleRank(b) ? a : b);

export type Principal =
  | { kind: "user"; orgId: string; accountId: string; username: string; displayName: string; role: Role; sessionHash: Buffer }
  | { kind: "token"; orgId: string; accountId: string; tokenId: string; name: string; role: Role }
  | { kind: "device"; orgId: string; sessionId: string; deviceId: string };

export const actorLabel = (p: Principal | null): string =>
  !p ? "anonymous" : p.kind === "user" ? p.username : p.kind === "token" ? `token:${p.name}` : `device:${p.deviceId}`;
export const actorId = (p: Principal | null): string | null => (!p ? null : p.kind === "device" ? null : p.accountId);

export interface Account {
  id: string;
  orgId: string;
  username: string;
  displayName: string;
  role: Role;
  disabled: boolean;
  createdAt: string;
  passwordChangedAt: string;
}
interface AccountRow {
  id: string;
  org_id: string;
  username: string;
  display_name: string;
  role: Role;
  disabled: boolean;
  created_at: Date;
  password_changed_at: Date;
  password_hash: string;
}
const toAccount = (r: AccountRow): Account => ({
  id: r.id,
  orgId: r.org_id,
  username: r.username,
  displayName: r.display_name,
  role: r.role,
  disabled: r.disabled,
  createdAt: r.created_at.toISOString(),
  passwordChangedAt: r.password_changed_at.toISOString(),
});

type Db = Pool | PoolClient;

export async function countAccounts(db: Db): Promise<number> {
  const { rows } = await db.query<{ n: string }>("SELECT count(*) AS n FROM account");
  return Number(rows[0]!.n);
}

export async function getOrganization(db: Db, id: string): Promise<{ id: string; name: string } | null> {
  const { rows } = await db.query<{ id: string; name: string }>("SELECT id, name FROM organization WHERE id = $1", [id]);
  return rows[0] ?? null;
}

/**
 * Creates an organization and its first administrator. With `claimExisting`, an organization that
 * already exists without accounts (data recorded before P07) is renamed and used instead.
 */
export async function createOrganizationWithAdmin(
  pool: Pool,
  input: { orgName: string; username: string; displayName: string; passwordHash: string; claimExisting: boolean },
): Promise<{ orgId: string; account: Account } | { conflict: "username" | "already_set_up" }> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT pg_advisory_xact_lock(7310422)");
    if (input.claimExisting && (await countAccounts(client)) > 0) {
      await client.query("ROLLBACK");
      return { conflict: "already_set_up" };
    }
    let orgId: string | null = null;
    if (input.claimExisting) {
      const { rows } = await client.query<{ id: string }>(
        "SELECT o.id FROM organization o WHERE NOT EXISTS (SELECT 1 FROM account a WHERE a.org_id = o.id) ORDER BY o.created_at LIMIT 1",
      );
      orgId = rows[0]?.id ?? null;
      if (orgId) await client.query("UPDATE organization SET name = $2 WHERE id = $1", [orgId, input.orgName]);
    }
    if (!orgId) {
      orgId = newId("org");
      await client.query("INSERT INTO organization (id, name) VALUES ($1, $2)", [orgId, input.orgName]);
    }
    const account = await insertAccount(client, { orgId, username: input.username, displayName: input.displayName, role: "admin", passwordHash: input.passwordHash });
    if ("conflict" in account) {
      await client.query("ROLLBACK");
      return account;
    }
    await client.query("COMMIT");
    return { orgId, account };
  } catch (e) {
    await client.query("ROLLBACK").catch(() => {});
    throw e;
  } finally {
    client.release();
  }
}

async function insertAccount(
  db: Db,
  a: { orgId: string; username: string; displayName: string; role: Role; passwordHash: string },
): Promise<Account | { conflict: "username" }> {
  try {
    const { rows } = await db.query<AccountRow>(
      `INSERT INTO account (id, org_id, username, display_name, role, password_hash) VALUES ($1, $2, $3, $4, $5, $6) RETURNING *`,
      [newId("acc"), a.orgId, a.username, a.displayName, a.role, a.passwordHash],
    );
    return toAccount(rows[0]!);
  } catch (e) {
    if ((e as { code?: string }).code === "23505") return { conflict: "username" };
    throw e;
  }
}

export const createAccount = (pool: Pool, a: Parameters<typeof insertAccount>[1]) => insertAccount(pool, a);

export async function findAccountForSignIn(pool: Pool, username: string): Promise<(Account & { passwordHash: string }) | null> {
  const { rows } = await pool.query<AccountRow>("SELECT * FROM account WHERE username = $1", [username]);
  return rows[0] ? { ...toAccount(rows[0]), passwordHash: rows[0].password_hash } : null;
}

export async function getAccount(pool: Pool, orgId: string, id: string): Promise<(Account & { passwordHash: string }) | null> {
  const { rows } = await pool.query<AccountRow>("SELECT * FROM account WHERE id = $1 AND org_id = $2", [id, orgId]);
  return rows[0] ? { ...toAccount(rows[0]), passwordHash: rows[0].password_hash } : null;
}

export async function listAccounts(pool: Pool, orgId: string): Promise<Account[]> {
  const { rows } = await pool.query<AccountRow>("SELECT * FROM account WHERE org_id = $1 ORDER BY disabled, display_name, username", [orgId]);
  return rows.map(toAccount);
}

/** Active administrators of the organization other than `exceptId`. */
export async function otherActiveAdmins(pool: Pool, orgId: string, exceptId: string): Promise<number> {
  const { rows } = await pool.query<{ n: string }>(
    "SELECT count(*) AS n FROM account WHERE org_id = $1 AND id <> $2 AND role = 'admin' AND NOT disabled",
    [orgId, exceptId],
  );
  return Number(rows[0]!.n);
}

export async function updateAccount(
  pool: Pool,
  orgId: string,
  id: string,
  patch: { displayName?: string; role?: Role; disabled?: boolean },
): Promise<Account | null> {
  const { rows } = await pool.query<AccountRow>(
    `UPDATE account SET display_name = COALESCE($3, display_name), role = COALESCE($4, role), disabled = COALESCE($5, disabled), updated_at = now()
     WHERE id = $1 AND org_id = $2 RETURNING *`,
    [id, orgId, patch.displayName ?? null, patch.role ?? null, patch.disabled ?? null],
  );
  return rows[0] ? toAccount(rows[0]) : null;
}

export async function setPasswordHash(pool: Pool, accountId: string, passwordHash: string): Promise<void> {
  await pool.query("UPDATE account SET password_hash = $2, password_changed_at = now(), updated_at = now() WHERE id = $1", [accountId, passwordHash]);
}

// ── Sign-in sessions ────────────────────────────────────────────────────────

export async function createAuthSession(pool: Pool, accountId: string, lifetimeS: number): Promise<{ secret: string; expiresAt: Date }> {
  const secret = newSecret("ks");
  const { rows } = await pool.query<{ expires_at: Date }>(
    "INSERT INTO auth_session (token_hash, account_id, expires_at) VALUES ($1, $2, now() + make_interval(secs => $3)) RETURNING expires_at",
    [digest(secret), accountId, lifetimeS],
  );
  return { secret, expiresAt: rows[0]!.expires_at };
}

/** The signed-in account for a cookie, if the sign-in is current: not revoked, not past its lifetime, not idle too long, account enabled. */
export async function resolveAuthSession(pool: Pool, secret: string, idleS: number): Promise<Principal | null> {
  const hash = digest(secret);
  const { rows } = await pool.query<AccountRow & { last_seen_at: Date }>(
    `SELECT a.*, s.last_seen_at FROM auth_session s JOIN account a ON a.id = s.account_id
     WHERE s.token_hash = $1 AND s.revoked_at IS NULL AND s.expires_at > now()
       AND s.last_seen_at > now() - make_interval(secs => $2) AND NOT a.disabled`,
    [hash, idleS],
  );
  const r = rows[0];
  if (!r) return null;
  // Record activity at most once a minute.
  if (Date.now() - r.last_seen_at.getTime() > 60_000) {
    await pool.query("UPDATE auth_session SET last_seen_at = now() WHERE token_hash = $1", [hash]);
  }
  return { kind: "user", orgId: r.org_id, accountId: r.id, username: r.username, displayName: r.display_name, role: r.role, sessionHash: hash };
}

export async function revokeAuthSession(pool: Pool, hash: Buffer): Promise<void> {
  await pool.query("UPDATE auth_session SET revoked_at = now() WHERE token_hash = $1 AND revoked_at IS NULL", [hash]);
}

/** Signs an account out everywhere (password change or reset, disabling), except the given sign-in. */
export async function revokeAccountSessions(pool: Pool, accountId: string, except: Buffer | null = null): Promise<number> {
  const r = await pool.query(
    "UPDATE auth_session SET revoked_at = now() WHERE account_id = $1 AND revoked_at IS NULL AND ($2::bytea IS NULL OR token_hash <> $2)",
    [accountId, except],
  );
  return r.rowCount ?? 0;
}

// ── API tokens ──────────────────────────────────────────────────────────────

export interface ApiToken {
  id: string;
  name: string;
  role: Role;
  hint: string;
  account: { id: string; username: string };
  createdAt: string;
  expiresAt: string | null;
  lastUsedAt: string | null;
  revokedAt: string | null;
}
interface TokenRow {
  id: string;
  name: string;
  role: Role;
  hint: string;
  account_id: string;
  username: string;
  created_at: Date;
  expires_at: Date | null;
  last_used_at: Date | null;
  revoked_at: Date | null;
}
const toToken = (r: TokenRow): ApiToken => ({
  id: r.id,
  name: r.name,
  role: r.role,
  hint: r.hint,
  account: { id: r.account_id, username: r.username },
  createdAt: r.created_at.toISOString(),
  expiresAt: r.expires_at?.toISOString() ?? null,
  lastUsedAt: r.last_used_at?.toISOString() ?? null,
  revokedAt: r.revoked_at?.toISOString() ?? null,
});

export async function createApiToken(
  pool: Pool,
  t: { orgId: string; accountId: string; name: string; role: Role; expiresAt: Date | null; internal?: boolean },
): Promise<{ token: ApiToken; secret: string }> {
  const secret = newSecret("kt");
  const id = newId("tok");
  await pool.query(
    "INSERT INTO api_token (id, org_id, account_id, name, role, token_hash, hint, expires_at, internal) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)",
    [id, t.orgId, t.accountId, t.name, t.role, digest(secret), secret.slice(-4), t.expiresAt, t.internal ?? false],
  );
  const token = (await listApiTokens(pool, t.orgId, id))[0]!;
  return { token, secret };
}

export async function listApiTokens(pool: Pool, orgId: string, id?: string): Promise<ApiToken[]> {
  const { rows } = await pool.query<TokenRow>(
    `SELECT t.*, a.username FROM api_token t JOIN account a ON a.id = t.account_id
     WHERE t.org_id = $1 AND (t.id = $2 OR ($2::text IS NULL AND NOT t.internal)) ORDER BY t.revoked_at IS NOT NULL, t.created_at DESC LIMIT 200`,
    [orgId, id ?? null],
  );
  return rows.map(toToken);
}

export async function revokeApiToken(pool: Pool, orgId: string, id: string): Promise<boolean> {
  const r = await pool.query("UPDATE api_token SET revoked_at = COALESCE(revoked_at, now()) WHERE id = $1 AND org_id = $2", [id, orgId]);
  return (r.rowCount ?? 0) > 0;
}

/** Revokes every internal token still open (server start: runs from a previous process are over). */
export async function revokeInternalTokens(pool: Pool): Promise<void> {
  await pool.query("UPDATE api_token SET revoked_at = now() WHERE internal AND revoked_at IS NULL");
}

export async function resolveApiToken(pool: Pool, secret: string): Promise<Principal | null> {
  const { rows } = await pool.query<{ id: string; org_id: string; account_id: string; name: string; role: Role; account_role: Role; last_used_at: Date | null }>(
    `SELECT t.id, t.org_id, t.account_id, t.name, t.role, a.role AS account_role, t.last_used_at
     FROM api_token t JOIN account a ON a.id = t.account_id
     WHERE t.token_hash = $1 AND t.revoked_at IS NULL AND (t.expires_at IS NULL OR t.expires_at > now()) AND NOT a.disabled`,
    [digest(secret)],
  );
  const r = rows[0];
  if (!r) return null;
  if (!r.last_used_at || Date.now() - r.last_used_at.getTime() > 60_000) {
    await pool.query("UPDATE api_token SET last_used_at = now() WHERE id = $1", [r.id]);
  }
  // A token never has more access than its account has now.
  return { kind: "token", orgId: r.org_id, accountId: r.account_id, tokenId: r.id, name: r.name, role: minRole(r.role, r.account_role) };
}

// ── Device credentials ──────────────────────────────────────────────────────

/** Issues a credential for one device in one session, revoking any earlier one for that device. It expires after `hours`. */
export async function issueDeviceCredential(
  pool: Pool | PoolClient,
  c: { orgId: string; sessionId: string; deviceId: string; issuedBy: string; hours: number },
): Promise<{ credential: string; expiresAt: string }> {
  const secret = newSecret("kd");
  await pool.query("UPDATE device_credential SET revoked_at = now() WHERE session_id = $1 AND device_id = $2 AND revoked_at IS NULL", [c.sessionId, c.deviceId]);
  const { rows } = await pool.query<{ expires_at: Date }>(
    `INSERT INTO device_credential (token_hash, org_id, session_id, device_id, issued_by, expires_at)
     VALUES ($1, $2, $3, $4, $5, now() + make_interval(hours => $6)) RETURNING expires_at`,
    [digest(secret), c.orgId, c.sessionId, c.deviceId, c.issuedBy, c.hours],
  );
  return { credential: secret, expiresAt: rows[0]!.expires_at.toISOString() };
}

export async function resolveDeviceCredential(pool: Pool, secret: string): Promise<Principal | null> {
  const { rows } = await pool.query<{ org_id: string; session_id: string; device_id: string }>(
    "SELECT org_id, session_id, device_id FROM device_credential WHERE token_hash = $1 AND revoked_at IS NULL AND expires_at > now()",
    [digest(secret)],
  );
  const r = rows[0];
  return r ? { kind: "device", orgId: r.org_id, sessionId: r.session_id, deviceId: r.device_id } : null;
}

/** Revokes every live credential of a device in a session; returns how many. */
export async function revokeDeviceCredentials(pool: Pool | PoolClient, sessionId: string, deviceId: string): Promise<number> {
  const r = await pool.query("UPDATE device_credential SET revoked_at = now() WHERE session_id = $1 AND device_id = $2 AND revoked_at IS NULL", [sessionId, deviceId]);
  return r.rowCount ?? 0;
}

// ── Audit ───────────────────────────────────────────────────────────────────

export interface AuditEntry {
  orgId: string | null;
  actor: Principal | null;
  /** Overrides the actor's label (e.g. the username tried in a failed sign-in). */
  label?: string;
  action: string;
  outcome: "ok" | "denied" | "failed";
  targetType?: string;
  targetId?: string;
  detail?: Record<string, unknown>;
}

export async function audit(db: Db, e: AuditEntry): Promise<void> {
  await db.query(
    "INSERT INTO audit_event (org_id, actor_id, actor_label, action, outcome, target_type, target_id, detail) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)",
    [e.orgId, actorId(e.actor), e.label ?? actorLabel(e.actor), e.action, e.outcome, e.targetType ?? null, e.targetId ?? null, JSON.stringify(e.detail ?? {})],
  );
}

export interface AuditEvent {
  id: string;
  at: string;
  actor: string;
  action: string;
  outcome: "ok" | "denied" | "failed";
  targetType: string | null;
  targetId: string | null;
  detail: Record<string, unknown>;
}

export async function listAudit(pool: Pool, orgId: string, opts: { before?: string; limit: number; action?: string }): Promise<AuditEvent[]> {
  const { rows } = await pool.query<{
    id: string; at: Date; actor_label: string; action: string; outcome: AuditEvent["outcome"]; target_type: string | null; target_id: string | null; detail: Record<string, unknown>;
  }>(
    `SELECT id, at, actor_label, action, outcome, target_type, target_id, detail FROM audit_event
     WHERE org_id = $1 AND ($2::bigint IS NULL OR id < $2) AND ($4::text IS NULL OR action LIKE $4 || '%')
     ORDER BY id DESC LIMIT $3`,
    [orgId, opts.before ?? null, opts.limit, opts.action ?? null],
  );
  return rows.map((r) => ({
    id: String(r.id), at: r.at.toISOString(), actor: r.actor_label, action: r.action, outcome: r.outcome,
    targetType: r.target_type, targetId: r.target_id, detail: r.detail,
  }));
}

/** Failed sign-ins for a username within the window (the lockout counts these). */
export async function recentFailedSignIns(pool: Pool, username: string, windowS: number): Promise<number> {
  const { rows } = await pool.query<{ n: string }>(
    "SELECT count(*) AS n FROM audit_event WHERE action = 'auth.signin' AND target_id = $1 AND outcome <> 'ok' AND at > now() - make_interval(secs => $2)",
    [username, windowS],
  );
  return Number(rows[0]!.n);
}

/** Failed setup-code attempts within the window (any). */
export async function recentFailedSetups(pool: Pool, windowS: number): Promise<number> {
  const { rows } = await pool.query<{ n: string }>(
    "SELECT count(*) AS n FROM audit_event WHERE action = 'auth.setup' AND outcome <> 'ok' AND at > now() - make_interval(secs => $1)",
    [windowS],
  );
  return Number(rows[0]!.n);
}

// ── Ownership ───────────────────────────────────────────────────────────────

export type OwnedKind = "session" | "lab_team" | "lab_run" | "collection" | "play" | "team" | "season" | "roster_athlete" | "venue" | "field" | "enrollment" | "consent";
const OWNER_SQL: Record<OwnedKind, string> = {
  session: "SELECT org_id FROM session WHERE id = $1",
  lab_team: "SELECT org_id FROM lab_team WHERE id = $1",
  lab_run: "SELECT s.org_id FROM lab_run r JOIN session s ON s.id = r.session_id WHERE r.id = $1",
  collection: "SELECT org_id FROM play_collection WHERE id = $1",
  play: "SELECT c.org_id FROM play p JOIN play_collection c ON c.id = p.collection_id WHERE p.id = $1",
  team: "SELECT org_id FROM team WHERE id = $1",
  season: "SELECT t.org_id FROM season s JOIN team t ON t.id = s.team_id WHERE s.id = $1",
  roster_athlete: "SELECT org_id FROM roster_athlete WHERE id = $1",
  venue: "SELECT org_id FROM venue WHERE id = $1",
  field: "SELECT v.org_id FROM field f JOIN venue v ON v.id = f.venue_id WHERE f.id = $1",
  enrollment: "SELECT org_id FROM enrollment WHERE id = $1",
  consent: "SELECT org_id FROM consent_record WHERE id = $1",
};

/** The organization that owns a record, or null if it does not exist. */
export async function ownerOf(pool: Pool, kind: OwnedKind, id: string): Promise<string | null> {
  const { rows } = await pool.query<{ org_id: string }>(OWNER_SQL[kind], [id]);
  return rows[0]?.org_id ?? null;
}
