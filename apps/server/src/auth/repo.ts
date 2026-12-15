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

/** Serializes every decision about which organization owns the install's data and who administers it. */
const ORG_SETUP_LOCK = 7310422;

/** Organizations that have data but no account: recorded before P07-M01 and not claimed yet (audit #85). */
export async function unclaimedOrganizations(db: Db): Promise<{ id: string; name: string; sessions: number; labTeams: number; collections: number }[]> {
  const { rows } = await db.query<{ id: string; name: string; sessions: string; lab_teams: string; collections: string }>(
    `SELECT o.id, o.name,
       (SELECT count(*) FROM session s WHERE s.org_id = o.id) AS sessions,
       (SELECT count(*) FROM lab_team l WHERE l.org_id = o.id) AS lab_teams,
       (SELECT count(*) FROM play_collection c WHERE c.org_id = o.id) AS collections
     FROM organization o WHERE NOT EXISTS (SELECT 1 FROM account a WHERE a.org_id = o.id) ORDER BY o.created_at, o.id`,
  );
  return rows.map((r) => ({ id: r.id, name: r.name, sessions: Number(r.sessions), labTeams: Number(r.lab_teams), collections: Number(r.collections) }));
}

/** Writes the success event of a change inside the change's own transaction (audit #87). */
export type AuditOf<T> = (r: T) => AuditEntry;

/**
 * Creates an organization and its first administrator, in one transaction under one lock with its audit event.
 *
 * First run (no account yet) with an organization that holds earlier data (migration 008): that data
 * belongs to the first organization (D-041). With `claimExisting` (browser setup, or the command line's
 * --claim-existing) that organization is renamed and given this administrator. Without it nothing is
 * created and `unclaimed_data` is returned, so a second organization can never leave the data without
 * an administrator (audit #85). Once any account exists, `claimExisting` is refused and new
 * organizations never take another organization's data.
 */
export async function createOrganizationWithAdmin(
  pool: Pool,
  input: { orgName: string; username: string; displayName: string; passwordHash: string; claimExisting: boolean },
  auditOf?: AuditOf<{ orgId: string; account: Account; claimed: boolean }>,
): Promise<{ orgId: string; account: Account; claimed: boolean } | { conflict: "username" | "already_set_up" | "unclaimed_data"; unclaimed?: string[] }> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT pg_advisory_xact_lock($1)", [ORG_SETUP_LOCK]);
    const firstRun = (await countAccounts(client)) === 0;
    if (input.claimExisting && !firstRun) {
      await client.query("ROLLBACK");
      return { conflict: "already_set_up" };
    }
    let orgId: string | null = null;
    if (firstRun) {
      const unclaimed = await unclaimedOrganizations(client);
      if (unclaimed.length > 0 && !input.claimExisting) {
        await client.query("ROLLBACK");
        return { conflict: "unclaimed_data", unclaimed: unclaimed.map((o) => o.id) };
      }
      orgId = unclaimed[0]?.id ?? null;
      if (orgId) await client.query("UPDATE organization SET name = $2 WHERE id = $1", [orgId, input.orgName]);
    }
    const claimed = orgId !== null;
    if (!orgId) {
      orgId = newId("org");
      await client.query("INSERT INTO organization (id, name) VALUES ($1, $2)", [orgId, input.orgName]);
    }
    const account = await insertAccount(client, { orgId, username: input.username, displayName: input.displayName, role: "admin", passwordHash: input.passwordHash });
    if ("conflict" in account) {
      await client.query("ROLLBACK");
      return account;
    }
    const out = { orgId, account, claimed };
    if (auditOf) await audit(client, auditOf(out));
    await client.query("COMMIT");
    return out;
  } catch (e) {
    await client.query("ROLLBACK").catch(() => {});
    throw e;
  } finally {
    client.release();
  }
}

/**
 * Recovery (audit #85): gives an organization that has no account (data from before P07-M01 left
 * unclaimed) its first administrator. Refused for an organization that has any account.
 */
export async function claimOrganization(
  pool: Pool,
  input: { orgId: string; username: string; displayName: string; passwordHash: string; orgName?: string },
  auditOf?: AuditOf<{ orgId: string; account: Account }>,
): Promise<{ orgId: string; account: Account } | { conflict: "username" | "not_found" | "has_accounts" }> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT pg_advisory_xact_lock($1)", [ORG_SETUP_LOCK]);
    const org = await client.query<{ n: string }>("SELECT (SELECT count(*) FROM account a WHERE a.org_id = o.id) AS n FROM organization o WHERE o.id = $1", [input.orgId]);
    const conflict = !org.rows[0] ? ("not_found" as const) : Number(org.rows[0].n) > 0 ? ("has_accounts" as const) : null;
    if (conflict) {
      await client.query("ROLLBACK");
      return { conflict };
    }
    const account = await insertAccount(client, { orgId: input.orgId, username: input.username, displayName: input.displayName, role: "admin", passwordHash: input.passwordHash });
    if ("conflict" in account) {
      await client.query("ROLLBACK");
      return account;
    }
    if (input.orgName) await client.query("UPDATE organization SET name = $2 WHERE id = $1", [input.orgId, input.orgName]);
    const out = { orgId: input.orgId, account };
    if (auditOf) await audit(client, auditOf(out));
    await client.query("COMMIT");
    return out;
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

export const createAccount = (db: Db, a: Parameters<typeof insertAccount>[1]) => insertAccount(db, a);

export async function findAccountForSignIn(pool: Db, username: string): Promise<(Account & { passwordHash: string }) | null> {
  const { rows } = await pool.query<AccountRow>("SELECT * FROM account WHERE username = $1", [username]);
  return rows[0] ? { ...toAccount(rows[0]), passwordHash: rows[0].password_hash } : null;
}

export async function getAccount(pool: Db, orgId: string, id: string): Promise<(Account & { passwordHash: string }) | null> {
  const { rows } = await pool.query<AccountRow>("SELECT * FROM account WHERE id = $1 AND org_id = $2", [id, orgId]);
  return rows[0] ? { ...toAccount(rows[0]), passwordHash: rows[0].password_hash } : null;
}

export async function listAccounts(pool: Pool, orgId: string): Promise<Account[]> {
  const { rows } = await pool.query<AccountRow>("SELECT * FROM account WHERE org_id = $1 ORDER BY disabled, display_name, username", [orgId]);
  return rows.map(toAccount);
}

/** Active administrators of the organization other than `exceptId`. */
export async function otherActiveAdmins(pool: Db, orgId: string, exceptId: string): Promise<number> {
  const { rows } = await pool.query<{ n: string }>(
    "SELECT count(*) AS n FROM account WHERE org_id = $1 AND id <> $2 AND role = 'admin' AND NOT disabled",
    [orgId, exceptId],
  );
  return Number(rows[0]!.n);
}

export async function updateAccount(
  pool: Db,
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

/**
 * Changes an account's name, role or enabled state so that a provisioned organization always keeps at
 * least one enabled administrator (audit #86). Changes within one organization are serialized by a lock
 * on its row (other organizations are not blocked); the account and the other administrators are read
 * again under that lock, and the change, ending the account's sign-ins when it is disabled, and its
 * audit event commit together (audit #87).
 */
export async function updateAccountGuarded(
  pool: Pool,
  orgId: string,
  id: string,
  patch: { displayName?: string; role?: Role; disabled?: boolean },
  auditOf: AuditOf<{ before: Account; after: Account }>,
): Promise<{ before: Account; after: Account } | { conflict: "not_found" | "last_admin" }> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT id FROM organization WHERE id = $1 FOR UPDATE", [orgId]);
    const before = await getAccount(client, orgId, id);
    if (!before) {
      await client.query("ROLLBACK");
      return { conflict: "not_found" };
    }
    const losesAdmin = before.role === "admin" && !before.disabled && ((patch.role !== undefined && patch.role !== "admin") || patch.disabled === true);
    if (losesAdmin && (await otherActiveAdmins(client, orgId, id)) === 0) {
      await client.query("ROLLBACK");
      return { conflict: "last_admin" };
    }
    const after = (await updateAccount(client, orgId, id, patch))!;
    if (patch.disabled === true && !before.disabled) await revokeAccountSessions(client, id);
    const { passwordHash: _hash, ...b } = before;
    const out = { before: b, after };
    await audit(client, auditOf(out));
    await client.query("COMMIT");
    return out;
  } catch (e) {
    await client.query("ROLLBACK").catch(() => {});
    throw e;
  } finally {
    client.release();
  }
}

export async function setPasswordHash(pool: Db, accountId: string, passwordHash: string): Promise<void> {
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

export async function revokeAuthSession(pool: Db, hash: Buffer): Promise<void> {
  await pool.query("UPDATE auth_session SET revoked_at = now() WHERE token_hash = $1 AND revoked_at IS NULL", [hash]);
}

/** Signs an account out everywhere (password change or reset, disabling), except the given sign-in. */
export async function revokeAccountSessions(pool: Db, accountId: string, except: Buffer | null = null): Promise<number> {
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
  /** At the time of the request: revoked wins over expired (audit #88). */
  state: TokenState;
  /**
   * What the server would allow now (audit #101): the owner's account is disabled (no request works, whatever
   * `state` says), and the role a request gets, which is `role` capped at the owner's current role.
   */
  ownerDisabled: boolean;
  effectiveRole: Role;
  /** True when a request with this token would be accepted now: active and the owner enabled. */
  usable: boolean;
}
export type TokenState = "active" | "expired" | "revoked";
export const TOKEN_STATES: readonly TokenState[] = ["active", "expired", "revoked"];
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
  state: TokenState;
  owner_disabled: boolean;
  owner_role: Role;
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
  state: r.state,
  ownerDisabled: r.owner_disabled,
  effectiveRole: minRole(r.role, r.owner_role),
  usable: r.state === "active" && !r.owner_disabled,
});
const TOKEN_STATE_SQL = `CASE WHEN t.revoked_at IS NOT NULL THEN 'revoked' WHEN t.expires_at IS NOT NULL AND t.expires_at <= now() THEN 'expired' ELSE 'active' END`;

export async function createApiToken(
  pool: Db,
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

export async function listApiTokens(pool: Db, orgId: string, id?: string): Promise<ApiToken[]> {
  const { rows } = await pool.query<TokenRow>(
    `SELECT t.*, a.username, a.disabled AS owner_disabled, a.role AS owner_role, ${TOKEN_STATE_SQL} AS state FROM api_token t JOIN account a ON a.id = t.account_id
     WHERE t.org_id = $1 AND (t.id = $2 OR ($2::text IS NULL AND NOT t.internal)) ORDER BY t.created_at DESC, t.id DESC LIMIT 200`,
    [orgId, id ?? null],
  );
  return rows.map(toToken);
}

/** Most tokens one page of the inventory holds. */
export const TOKEN_PAGE_MAX = 200;

/**
 * One page of the organization's token inventory (audit #88): newest first by creation time, then id
 * (unique), so the order of the tokens never changes while paging. `after` is the last id of the
 * previous page; revoking or expiring a token while paging moves nothing. Simulation Lab tokens
 * (internal) are left out. Never returns a secret: only a fingerprint is stored.
 */
export async function listApiTokenPage(
  pool: Db,
  orgId: string,
  q: { state: TokenState | "all"; after: string | null; limit: number },
): Promise<{ tokens: ApiToken[]; next: string | null; counts: Record<TokenState, number>; serverTime: string } | { error: "invalid_after" }> {
  if (q.after !== null) {
    const c = await pool.query("SELECT 1 FROM api_token WHERE id = $1 AND org_id = $2 AND NOT internal", [q.after, orgId]);
    if (!c.rowCount) return { error: "invalid_after" };
  }
  const { rows } = await pool.query<TokenRow>(
    `SELECT * FROM (SELECT t.*, a.username, a.disabled AS owner_disabled, a.role AS owner_role, ${TOKEN_STATE_SQL} AS state FROM api_token t JOIN account a ON a.id = t.account_id
       WHERE t.org_id = $1 AND NOT t.internal
         AND ($3::text IS NULL OR (t.created_at, t.id) < (SELECT created_at, id FROM api_token WHERE id = $3))) x
     WHERE $2::text = 'all' OR x.state = $2
     ORDER BY x.created_at DESC, x.id DESC LIMIT $4`,
    [orgId, q.state, q.after, q.limit + 1],
  );
  const more = rows.length > q.limit;
  if (more) rows.length = q.limit;
  const c = await pool.query<{ state: TokenState; n: string }>(
    `SELECT ${TOKEN_STATE_SQL} AS state, count(*) AS n FROM api_token t WHERE t.org_id = $1 AND NOT t.internal GROUP BY 1`,
    [orgId],
  );
  const counts = { active: 0, expired: 0, revoked: 0 };
  for (const r of c.rows) counts[r.state] = Number(r.n);
  // The clock the states were judged by, so the page can tell when a listed token expires (audit #101).
  const serverTime = (await pool.query<{ now: Date }>("SELECT now() AS now")).rows[0]!.now.toISOString();
  return { tokens: rows.map(toToken), next: more ? rows[rows.length - 1]!.id : null, counts, serverTime };
}

/** "revoked" now, "already" revoked earlier (nothing changed), or false when the organization has no such token. */
export async function revokeApiToken(pool: Db, orgId: string, id: string): Promise<"revoked" | "already" | false> {
  const r = await pool.query("UPDATE api_token SET revoked_at = now() WHERE id = $1 AND org_id = $2 AND revoked_at IS NULL", [id, orgId]);
  if ((r.rowCount ?? 0) > 0) return "revoked";
  const e = await pool.query("SELECT 1 FROM api_token WHERE id = $1 AND org_id = $2", [id, orgId]);
  return e.rowCount ? "already" : false;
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

/**
 * Whether a sign-in or token still gives access, and until when (audit #269: live subscriptions). Read only: unlike
 * signing in with it, checking never extends the idle limit. Null when revoked, expired, idle too long, or the
 * account is disabled; otherwise the server time (ms) it lapses at by itself (null: a token that never expires).
 */
export async function accessDeadline(pool: Db, p: Principal, idleS: number): Promise<{ expiresAt: number | null } | null> {
  if (p.kind === "user") {
    const { rows } = await pool.query<{ until: Date }>(
      `SELECT LEAST(s.expires_at, s.last_seen_at + make_interval(secs => $2)) AS until
       FROM auth_session s JOIN account a ON a.id = s.account_id
       WHERE s.token_hash = $1 AND s.revoked_at IS NULL AND NOT a.disabled AND a.org_id = $3
         AND LEAST(s.expires_at, s.last_seen_at + make_interval(secs => $2)) > now()`,
      [p.sessionHash, idleS, p.orgId],
    );
    return rows[0] ? { expiresAt: rows[0].until.getTime() } : null;
  }
  if (p.kind === "token") {
    const { rows } = await pool.query<{ expires_at: Date | null }>(
      `SELECT t.expires_at FROM api_token t JOIN account a ON a.id = t.account_id
       WHERE t.id = $1 AND t.org_id = $2 AND t.revoked_at IS NULL AND NOT a.disabled AND (t.expires_at IS NULL OR t.expires_at > now())`,
      [p.tokenId, p.orgId],
    );
    return rows[0] ? { expiresAt: rows[0].expires_at?.getTime() ?? null } : null;
  }
  return null;
}

/** The keys a live subscription's access is re-checked by when they change (audit #269). */
export const accessKeys = (p: Principal): string[] =>
  p.kind === "user" ? [`account:${p.accountId}`, `signin:${p.sessionHash.toString("hex")}`]
    : p.kind === "token" ? [`account:${p.accountId}`, `token:${p.tokenId}`]
    : [`device:${p.sessionId}/${p.deviceId}`];

// ── Device credentials ──────────────────────────────────────────────────────

/**
 * Issues a credential for one device in one session, revoking any earlier one for that device. It expires after
 * `hours`, or at `notAfter` if that is earlier (audit #151: the end of the consent it relies on).
 */
export async function issueDeviceCredential(
  pool: Pool | PoolClient,
  c: { orgId: string; sessionId: string; deviceId: string; issuedBy: string; hours: number; notAfter?: Date | null },
): Promise<{ credential: string; expiresAt: string }> {
  const secret = newSecret("kd");
  await pool.query("UPDATE device_credential SET revoked_at = now() WHERE session_id = $1 AND device_id = $2 AND revoked_at IS NULL", [c.sessionId, c.deviceId]);
  const { rows } = await pool.query<{ expires_at: Date }>(
    `INSERT INTO device_credential (token_hash, org_id, session_id, device_id, issued_by, expires_at)
     VALUES ($1, $2, $3, $4, $5, LEAST(now() + make_interval(hours => $6), $7::timestamptz)) RETURNING expires_at`,
    [digest(secret), c.orgId, c.sessionId, c.deviceId, c.issuedBy, c.hours, c.notAfter ?? null],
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
  /** When it happened (default: the database's now()). Sign-in and setup pass the clock their lockout reads (audit #92). */
  at?: Date;
}

export async function audit(db: Db, e: AuditEntry): Promise<void> {
  await db.query(
    "INSERT INTO audit_event (org_id, actor_id, actor_label, action, outcome, target_type, target_id, detail, at) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, COALESCE($9::timestamptz, now()))",
    [e.orgId, actorId(e.actor), e.label ?? actorLabel(e.actor), e.action, e.outcome, e.targetType ?? null, e.targetId ?? null, JSON.stringify(e.detail ?? {}), e.at ?? null],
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
  const where = ["org_id = $1"];
  const params: unknown[] = [orgId];
  if (opts.before !== undefined) {
    params.push(opts.before);
    where.push(`id < $${params.length}::bigint`);
  }
  if (opts.action !== undefined) {
    const dot = opts.action.indexOf(".");
    if (dot > 0) {
      params.push(opts.action.slice(0, dot));
      where.push(`split_part(action, '.', 1) = $${params.length}`);
    }
    // Exact category prefix like "account." is already satisfied by split_part; longer prefixes also filter with LIKE.
    if (dot <= 0 || dot < opts.action.length - 1) {
      const escaped = opts.action.replace(/[\\%_]/g, (m) => `\\${m}`);
      params.push(`${escaped}%`);
      where.push(`action LIKE $${params.length} ESCAPE '\\'`);
    }
  }
  params.push(opts.limit);
  const { rows } = await pool.query<{
    id: string; at: Date; actor_label: string; action: string; outcome: AuditEvent["outcome"]; target_type: string | null; target_id: string | null; detail: Record<string, unknown>;
  }>(
    `SELECT id, at, actor_label, action, outcome, target_type, target_id, detail FROM audit_event
     WHERE ${where.join(" AND ")}
     ORDER BY id DESC LIMIT $${params.length}`,
    params,
  );
  return rows.map((r) => ({
    id: String(r.id), at: r.at.toISOString(), actor: r.actor_label, action: r.action, outcome: r.outcome,
    targetType: r.target_type, targetId: r.target_id, detail: r.detail,
  }));
}

/** Failed sign-ins for a username within the window (the lockout counts these). */
/**
 * Lockout (audit #92, docs/security.md): `max` failed attempts within the last `windowS` seconds pause further
 * attempts. Only `failed` outcomes count: a request refused during a pause (`denied`) is audited but does not widen
 * the window. Returns null when attempts are allowed, else the seconds until the oldest failure that keeps the count
 * at `max` leaves the window (then one more attempt is allowed).
 */
export async function lockoutRemaining(
  db: Db,
  q: { action: "auth.signin" | "auth.setup"; username: string | null; max: number; windowS: number; now: Date },
): Promise<number | null> {
  const { rows } = await db.query<{ at: Date }>(
    `SELECT at FROM audit_event
     WHERE action = $1 AND ($2::text IS NULL OR target_id = $2) AND outcome = 'failed'
       AND at > $3::timestamptz - make_interval(secs => $4) AND at <= $3::timestamptz
     ORDER BY at DESC LIMIT $5`,
    [q.action, q.username, q.now, q.windowS, q.max],
  );
  if (rows.length < q.max) return null;
  const freesAt = rows[q.max - 1]!.at.getTime() + q.windowS * 1000;
  return Math.max(1, Math.ceil((freesAt - q.now.getTime()) / 1000));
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
