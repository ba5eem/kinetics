import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { Pool } from "pg";
import { z } from "zod";
import { hashPassword, passwordProblem, PASSWORD_MAX, sameString, SETUP_CODE_MAX, verifyPassword, type ScryptParams } from "./crypto";
import { admin, memberOf, open, orgOf, SESSION_COOKIE, viaHttps, viewer } from "./access";
import * as auth from "./repo";
import { tx } from "../db";

/** Sign-in, first-run setup, the caller's own account, and administration of accounts, tokens and the audit (P07-M01). */

export interface AuthConfig {
  /** A sign-in lasts at most this long, seconds. */
  sessionLifetimeS: number;
  /** A sign-in unused for this long ends, seconds. */
  idleS: number;
  scrypt: ScryptParams;
  /** First-run setup code; null disables setup over HTTP (use the CLI). */
  setupCode: string | null;
  /**
   * Failed sign-ins per username (and failed setup codes, install-wide) within the window before further attempts
   * are paused until the oldest of them leaves the window (audit #92).
   */
  lockout: { max: number; windowS: number };
}

export const DEFAULT_AUTH: Omit<AuthConfig, "setupCode" | "scrypt"> = {
  sessionLifetimeS: 7 * 24 * 3600,
  idleS: 24 * 3600,
  lockout: { max: 10, windowS: 15 * 60 },
};

const username = z.string().trim().toLowerCase().regex(/^[a-z0-9][a-z0-9._-]{2,39}$/, "3–40 characters: letters, digits, dot, dash or underscore");
const displayName = z.string().trim().min(1).max(80);
const password = z.string().min(1).max(PASSWORD_MAX * 4);
const role = z.enum(["admin", "coach", "viewer"]);

const setupSchema = z.object({ code: z.string().trim().min(1).max(SETUP_CODE_MAX), organizationName: z.string().trim().min(1).max(100), username, displayName, password }).strict();
const signInSchema = z.object({ username: z.string().trim().toLowerCase().min(1).max(40), password }).strict();
const changePasswordSchema = z.object({ current: password, next: password }).strict();
const createAccountSchema = z.object({ username, displayName, role, password }).strict();
const updateAccountSchema = z.object({ displayName: displayName.optional(), role: role.optional(), disabled: z.boolean().optional() }).strict();
const resetPasswordSchema = z.object({ password }).strict();
const createTokenSchema = z.object({ name: z.string().trim().min(1).max(80), role, expiresInDays: z.number().int().min(1).max(366).nullable().default(90) }).strict();

const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const tokenPageSchema = z
  .object({
    state: z.enum(["all", ...auth.TOKEN_STATES]).default("all"),
    after: z.string().regex(ID_RE).optional(),
    limit: z.coerce.number().int().min(1).max(auth.TOKEN_PAGE_MAX).default(100),
  })
  .strict();
/** Run on unknown usernames so that a wrong username takes as long as a wrong password. */
let dummyHash: string | null = null;

interface Ctx {
  pool: Pool;
  config: AuthConfig;
  parse: <S extends z.ZodType>(schema: S, body: unknown, reply: FastifyReply) => z.output<S> | undefined;
  /**
   * Runs a change that may end someone's access, holding the live updates of the subscriptions it names (by
   * `key`, see auth.accessKeys) until their access has been re-checked after it (audit #269).
   */
  accessChange?: <T>(key: string, change: () => Promise<T>) => Promise<T | undefined>;
  /** The clock sign-in and setup events are recorded with and the lockout is judged by (tests control it; audit #92). */
  now?: () => Date;
}

export interface Me {
  id: string;
  username: string;
  displayName: string;
  role: auth.Role;
  organization: { id: string; name: string };
  /** How the caller is signed in: a browser sign-in or an API token. */
  via: "session" | "token";
}

export function registerAuthRoutes(app: FastifyInstance, ctx: Ctx) {
  const { pool, config, parse } = ctx;
  const now = ctx.now ?? (() => new Date());
  const tooMany = (reply: FastifyReply, scope: "username" | "setup", retryAfterS: number) =>
    reply.code(429).header("retry-after", String(retryAfterS)).send({ error: "too_many_attempts", scope, retryAfterS });
  /** A change after which the live subscriptions named by `key` are re-checked (audit #269). */
  const changing = async <T>(key: string, change: () => Promise<T>): Promise<T> =>
    ctx.accessChange ? ((await ctx.accessChange(key, change)) as T) : change();

  const setCookie = (req: FastifyRequest, reply: FastifyReply, value: string, maxAgeS: number) =>
    reply.header(
      "set-cookie",
      `${SESSION_COOKIE}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAgeS}${viaHttps(req) ? "; Secure" : ""}`,
    );

  const me = async (p: auth.Principal | null): Promise<Me | null> => {
    if (!p || p.kind === "device") return null;
    const org = await auth.getOrganization(pool, p.orgId);
    const account = await auth.getAccount(pool, p.orgId, p.accountId);
    if (!org || !account) return null;
    return { id: account.id, username: account.username, displayName: account.displayName, role: p.role, organization: org, via: p.kind === "user" ? "session" : "token" };
  };

  const signIn = async (req: FastifyRequest, reply: FastifyReply, accountId: string) => {
    const { secret } = await auth.createAuthSession(pool, accountId, config.sessionLifetimeS);
    setCookie(req, reply, secret, config.sessionLifetimeS);
  };

  app.get("/v1/auth/status", open, async (req) => ({
    setupRequired: (await auth.countAccounts(pool)) === 0,
    account: await me(req.principal),
  }));

  // First run: creates the organization and its first administrator. Needs the setup code the server printed when it started.
  app.post("/v1/auth/setup", open, async (req, reply) => {
    const body = parse(setupSchema, req.body, reply);
    if (!body) return;
    if ((await auth.countAccounts(pool)) > 0) return reply.code(409).send({ error: "already_set_up" });
    if (!config.setupCode) return reply.code(403).send({ error: "setup_disabled" });
    const at = now();
    const wait = await auth.lockoutRemaining(pool, { action: "auth.setup", username: null, ...config.lockout, now: at });
    if (wait !== null) {
      await auth.audit(pool, { orgId: null, actor: null, action: "auth.setup", outcome: "denied", detail: { reason: "too_many_attempts" }, at });
      return tooMany(reply, "setup", wait);
    }
    if (!sameString(body.code.toUpperCase(), config.setupCode.toUpperCase())) {
      await auth.audit(pool, { orgId: null, actor: null, action: "auth.setup", outcome: "failed", detail: { reason: "code" }, at });
      return reply.code(403).send({ error: "invalid_setup_code" });
    }
    const problem = passwordProblem(body.password, [body.username, body.organizationName]);
    if (problem) return reply.code(400).send({ error: "weak_password", message: problem });
    const r = await auth.createOrganizationWithAdmin(
      pool,
      { orgName: body.organizationName, username: body.username, displayName: body.displayName, passwordHash: await hashPassword(body.password, config.scrypt), claimExisting: true },
      (o) => ({ orgId: o.orgId, actor: null, label: body.username, action: "auth.setup", outcome: "ok", at, targetType: "account", targetId: o.account.id, ...(o.claimed ? { detail: { claimedExistingData: true } } : {}) }),
    );
    if ("conflict" in r) return reply.code(409).send({ error: r.conflict === "username" ? "username_taken" : "already_set_up" });
    await signIn(req, reply, r.account.id);
    return reply.code(201).send({ account: await me({ kind: "user", orgId: r.orgId, accountId: r.account.id, username: r.account.username, displayName: r.account.displayName, role: "admin", sessionHash: Buffer.alloc(0) }) });
  });

  app.post("/v1/auth/signin", open, async (req, reply) => {
    const body = parse(signInSchema, req.body, reply);
    if (!body) return;
    const at = now();
    const fail = async (outcome: "failed" | "denied", orgId: string | null, reason: string) => {
      await auth.audit(pool, { orgId, actor: null, label: body.username, action: "auth.signin", outcome, targetType: "username", targetId: body.username, detail: { reason }, at });
    };
    // The same pause for known and unknown usernames, so it tells nothing about which exist.
    const wait = await auth.lockoutRemaining(pool, { action: "auth.signin", username: body.username, ...config.lockout, now: at });
    if (wait !== null) {
      const a = await auth.findAccountForSignIn(pool, body.username);
      await fail("denied", a?.orgId ?? null, "too_many_attempts");
      return tooMany(reply, "username", wait);
    }
    const account = await auth.findAccountForSignIn(pool, body.username);
    if (!account) {
      dummyHash ??= await hashPassword("not a real password, only for timing", config.scrypt);
      await verifyPassword(body.password, dummyHash);
      await fail("failed", null, "unknown_or_wrong");
      return reply.code(401).send({ error: "invalid_credentials" });
    }
    const ok = await verifyPassword(body.password, account.passwordHash);
    if (!ok || account.disabled) {
      await fail("failed", account.orgId, ok ? "disabled" : "unknown_or_wrong");
      return reply.code(401).send({ error: "invalid_credentials" });
    }
    await auth.audit(pool, { orgId: account.orgId, actor: null, label: account.username, action: "auth.signin", outcome: "ok", targetType: "username", targetId: account.username, at });
    await signIn(req, reply, account.id);
    return { account: await me({ kind: "user", orgId: account.orgId, accountId: account.id, username: account.username, displayName: account.displayName, role: account.role, sessionHash: Buffer.alloc(0) }) };
  });

  app.post("/v1/auth/signout", open, async (req, reply) => {
    const p = req.principal;
    if (p?.kind === "user") {
      await changing(`signin:${p.sessionHash.toString("hex")}`, () => tx(pool, async (c) => {
        await auth.revokeAuthSession(c, p.sessionHash);
        await auth.audit(c, { orgId: p.orgId, actor: p, action: "auth.signout", outcome: "ok" });
      }));
    }
    setCookie(req, reply, "", 0);
    return reply.code(204).send();
  });

  // ── The caller's own account ──────────────────────────────────────────────

  app.post("/v1/account/password", viewer, async (req, reply) => {
    const p = memberOf(req);
    if (p.kind !== "user") return reply.code(403).send({ error: "sign_in_required" });
    const body = parse(changePasswordSchema, req.body, reply);
    if (!body) return;
    const account = await auth.getAccount(pool, p.orgId, p.accountId);
    if (!account || !(await verifyPassword(body.current, account.passwordHash))) {
      await auth.audit(pool, { orgId: p.orgId, actor: p, action: "account.password_change", outcome: "failed", targetType: "account", targetId: p.accountId });
      return reply.code(403).send({ error: "wrong_password" });
    }
    const org = await auth.getOrganization(pool, p.orgId);
    const problem = passwordProblem(body.next, [account.username, org?.name ?? ""]);
    if (problem) return reply.code(400).send({ error: "weak_password", message: problem });
    const hash = await hashPassword(body.next, config.scrypt);
    await changing(`account:${p.accountId}`, () => tx(pool, async (c) => {
      await auth.setPasswordHash(c, p.accountId, hash);
      const ended = await auth.revokeAccountSessions(c, p.accountId, p.sessionHash);
      await auth.audit(c, { orgId: p.orgId, actor: p, action: "account.password_change", outcome: "ok", targetType: "account", targetId: p.accountId, detail: { otherSignInsEnded: ended } });
    }));
    return reply.code(204).send();
  });

  // ── Administration (admin role) ───────────────────────────────────────────

  const accountId = (req: FastifyRequest, reply: FastifyReply) => {
    const id = (req.params as { id: string }).id;
    if (!ID_RE.test(id)) {
      void reply.code(400).send({ error: "invalid_id" });
      return null;
    }
    return id;
  };

  app.get("/v1/admin/accounts", admin, async (req) => ({ accounts: await auth.listAccounts(pool, orgOf(req)) }));

  app.post("/v1/admin/accounts", admin, async (req, reply) => {
    const p = memberOf(req);
    const body = parse(createAccountSchema, req.body, reply);
    if (!body) return;
    const org = await auth.getOrganization(pool, p.orgId);
    const problem = passwordProblem(body.password, [body.username, org?.name ?? ""]);
    if (problem) return reply.code(400).send({ error: "weak_password", message: problem });
    const hash = await hashPassword(body.password, config.scrypt);
    const r = await tx(pool, async (c) => {
      const a = await auth.createAccount(c, { orgId: p.orgId, username: body.username, displayName: body.displayName, role: body.role, passwordHash: hash });
      if (!("conflict" in a)) await auth.audit(c, { orgId: p.orgId, actor: p, action: "account.create", outcome: "ok", targetType: "account", targetId: a.id, detail: { username: a.username, role: a.role } });
      return a;
    });
    if ("conflict" in r) return reply.code(409).send({ error: "username_taken" });
    return reply.code(201).send(r);
  });

  app.put("/v1/admin/accounts/:id", admin, async (req, reply) => {
    const p = memberOf(req);
    const id = accountId(req, reply);
    if (!id) return;
    const body = parse(updateAccountSchema, req.body, reply);
    if (!body) return;
    // Checked and changed under a per-organization lock, with its audit event (audit #86, #87).
    const r = await changing(`account:${id}`, () => auth.updateAccountGuarded(pool, p.orgId, id, body, ({ before, after }) => {
      const changes: Record<string, unknown> = {};
      if (body.role !== undefined && body.role !== before.role) changes.role = { from: before.role, to: body.role };
      if (body.disabled !== undefined && body.disabled !== before.disabled) changes.disabled = body.disabled;
      if (body.displayName !== undefined && body.displayName !== before.displayName) changes.displayName = true;
      return { orgId: p.orgId, actor: p, action: "account.update", outcome: "ok", targetType: "account", targetId: id, detail: { username: after.username, ...changes } };
    }));
    if ("conflict" in r) {
      if (r.conflict === "not_found") return reply.code(404).send({ error: "account_not_found" });
      return reply.code(409).send({ error: "last_admin", message: "The organization must keep at least one enabled administrator: make another account an administrator first." });
    }
    return r.after;
  });

  // An administrator sets a new password for someone who lost theirs; all of that account's sign-ins end.
  app.post("/v1/admin/accounts/:id/password", admin, async (req, reply) => {
    const p = memberOf(req);
    const id = accountId(req, reply);
    if (!id) return;
    const body = parse(resetPasswordSchema, req.body, reply);
    if (!body) return;
    const account = await auth.getAccount(pool, p.orgId, id);
    if (!account) return reply.code(404).send({ error: "account_not_found" });
    const org = await auth.getOrganization(pool, p.orgId);
    const problem = passwordProblem(body.password, [account.username, org?.name ?? ""]);
    if (problem) return reply.code(400).send({ error: "weak_password", message: problem });
    const hash = await hashPassword(body.password, config.scrypt);
    await changing(`account:${id}`, () => tx(pool, async (c) => {
      await auth.setPasswordHash(c, id, hash);
      await auth.revokeAccountSessions(c, id, p.kind === "user" && id === p.accountId ? p.sessionHash : null);
      await auth.audit(c, { orgId: p.orgId, actor: p, action: "account.password_reset", outcome: "ok", targetType: "account", targetId: id, detail: { username: account.username } });
    }));
    return reply.code(204).send();
  });

  // The token inventory, a page at a time (audit #88): ?state=active|expired|revoked|all&after=<last id>&limit=1–200.
  app.get("/v1/admin/tokens", admin, async (req, reply) => {
    const q = parse(tokenPageSchema, req.query, reply);
    if (!q) return;
    const r = await auth.listApiTokenPage(pool, orgOf(req), { state: q.state, after: q.after ?? null, limit: q.limit });
    if ("error" in r) return reply.code(400).send({ error: r.error });
    return r;
  });

  // The secret is returned once, here; only its digest is stored.
  app.post("/v1/admin/tokens", admin, async (req, reply) => {
    const p = memberOf(req);
    const body = parse(createTokenSchema, req.body, reply);
    if (!body) return;
    if (auth.roleRank(body.role) > auth.roleRank(p.role)) return reply.code(403).send({ error: "role_above_own" });
    const expiresAt = body.expiresInDays === null ? null : new Date(Date.now() + body.expiresInDays * 86_400_000);
    // The token exists only if its event does: a failed audit write leaves no working secret behind (audit #87).
    const { token, secret } = await tx(pool, async (c) => {
      const t = await auth.createApiToken(c, { orgId: p.orgId, accountId: p.accountId, name: body.name, role: body.role, expiresAt });
      await auth.audit(c, { orgId: p.orgId, actor: p, action: "token.create", outcome: "ok", targetType: "api_token", targetId: t.token.id, detail: { name: t.token.name, role: t.token.role, expiresAt: t.token.expiresAt } });
      return t;
    });
    return reply.code(201).send({ token, secret });
  });

  app.delete("/v1/admin/tokens/:id", admin, async (req, reply) => {
    const p = memberOf(req);
    const id = accountId(req, reply);
    if (!id) return;
    const done = await changing(`token:${id}`, () => tx(pool, async (c) => {
      const r = await auth.revokeApiToken(c, p.orgId, id);
      // One success event per revocation: repeating it changes nothing and records nothing.
      if (r === "revoked") await auth.audit(c, { orgId: p.orgId, actor: p, action: "token.revoke", outcome: "ok", targetType: "api_token", targetId: id });
      return r !== false;
    }));
    if (!done) return reply.code(404).send({ error: "token_not_found" });
    return reply.code(204).send();
  });

  app.get("/v1/admin/audit", admin, async (req, reply) => {
    const q = req.query as { before?: string; limit?: string; action?: string };
    if (q.before !== undefined && !/^\d{1,18}$/.test(q.before)) return reply.code(400).send({ error: "invalid_before" });
    const limit = q.limit === undefined ? 100 : Number(q.limit);
    if (!Number.isInteger(limit) || limit < 1 || limit > 500) return reply.code(400).send({ error: "invalid_limit" });
    if (q.action !== undefined && !/^[a-z_.]{1,40}$/.test(q.action)) return reply.code(400).send({ error: "invalid_action" });
    const events = await auth.listAudit(pool, orgOf(req), { before: q.before, limit, action: q.action });
    return { events, next: events.length === limit ? events.at(-1)!.id : null };
  });
}
