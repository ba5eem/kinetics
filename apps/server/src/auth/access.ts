import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { Pool } from "pg";
import * as auth from "./repo";
import type { OwnedKind, Principal, Role } from "./repo";

/**
 * Access control for every route (P07-M01, docs/security.md §3).
 *
 * Every route declares `config.access`: "public", "device" (a session-scoped device credential),
 * or the lowest role that may use it ("viewer" < "coach" < "admin"). A route without it stops the
 * server from starting. Routes about one record declare `config.owner`; a record that belongs to
 * another organization answers exactly like a record that does not exist (404), and the attempt is audited.
 */

export type Access = "public" | "device" | Role;

declare module "fastify" {
  interface FastifyContextConfig {
    access?: Access;
    /** The record named by a route parameter, which must belong to the caller's organization. */
    owner?: { kind: OwnedKind; param: string; error: string };
  }
  interface FastifyRequest {
    principal: Principal | null;
  }
}

export const SESSION_COOKIE = "kinetics_session";

export interface AccessOptions {
  pool: Pool;
  /** Idle limit of a sign-in, seconds. */
  idleS: number;
  /** Browser origins allowed to make cookie-authenticated changes, besides the request's own host. */
  webOrigins: string[];
}

export function readCookie(req: FastifyRequest, name: string): string | null {
  for (const part of (req.headers.cookie ?? "").split(";")) {
    const i = part.indexOf("=");
    if (i > 0 && part.slice(0, i).trim() === name) return decodeURIComponent(part.slice(i + 1).trim());
  }
  return null;
}

/** True when the browser reached us over HTTPS (directly, or through the HTTPS proxy and the web server). */
export const viaHttps = (req: FastifyRequest) =>
  req.protocol === "https" || String(req.headers["x-forwarded-proto"] ?? "").split(",").some((p) => p.trim() === "https");

/**
 * A cookie-authenticated change, or a live connection, must come from our own pages: the Origin must
 * be the host the browser addressed (the web server forwards it as x-forwarded-host) or a configured
 * web origin. Requests without Origin come from the web server itself or from non-browser clients.
 */
export function originAllowed(req: FastifyRequest, webOrigins: string[]): boolean {
  const origin = req.headers.origin;
  if (origin === undefined) return true;
  if (webOrigins.includes(origin)) return true;
  let host: string;
  try {
    host = new URL(origin).host.toLowerCase();
  } catch {
    return false;
  }
  const addressed = String(req.headers["x-forwarded-host"] ?? req.headers.host ?? "").split(",")[0]!.trim().toLowerCase();
  return addressed !== "" && host === addressed;
}

async function principalOf(req: FastifyRequest, o: AccessOptions): Promise<Principal | null | "invalid"> {
  const authz = req.headers.authorization;
  if (authz !== undefined) {
    const m = /^Bearer\s+(\S+)$/i.exec(authz);
    const secret = m?.[1] ?? "";
    if (secret.startsWith("kt_")) return (await auth.resolveApiToken(o.pool, secret)) ?? "invalid";
    if (secret.startsWith("kd_")) return (await auth.resolveDeviceCredential(o.pool, secret)) ?? "invalid";
    return "invalid";
  }
  const cookie = readCookie(req, SESSION_COOKIE);
  if (cookie && cookie.startsWith("ks_")) return auth.resolveAuthSession(o.pool, cookie, o.idleS);
  return null;
}

const UNSAFE = new Set(["POST", "PUT", "PATCH", "DELETE"]);

export interface RoutePolicy {
  method: string;
  url: string;
  access: Access;
  owner: { kind: OwnedKind; param: string } | null;
}
const policies = new WeakMap<FastifyInstance, RoutePolicy[]>();
/** Every route and its policy, for the route-inventory test. */
export const routePolicies = (app: FastifyInstance): RoutePolicy[] => policies.get(app) ?? [];

export function installAccess(app: FastifyInstance, o: AccessOptions) {
  app.decorateRequest("principal", null);
  const list: RoutePolicy[] = [];
  policies.set(app, list);

  app.addHook("onRoute", (route) => {
    const cfg = route.config as { access?: Access; owner?: { kind: OwnedKind; param: string } } | undefined;
    if (!cfg?.access) throw new Error(`route ${String(route.method)} ${route.url} has no access policy (config.access)`);
    for (const method of [route.method].flat()) list.push({ method: String(method), url: route.url, access: cfg.access, owner: cfg.owner ?? null });
  });

  app.addHook("onRequest", async (req: FastifyRequest, reply: FastifyReply) => {
    const cfg = req.routeOptions.config;
    const access = cfg.access;
    if (!access) return; // 404 handler
    const found = await principalOf(req, o);
    if (found === "invalid") return reply.code(401).send({ error: "invalid_credentials" });
    req.principal = found;
    const p = found;
    if (p?.kind === "user" && (UNSAFE.has(req.method) || req.headers.upgrade?.toLowerCase() === "websocket") && !originAllowed(req, o.webOrigins)) {
      await auth.audit(o.pool, { orgId: p.orgId, actor: p, action: "access.denied", outcome: "denied", detail: { route: req.routeOptions.url, method: req.method, reason: "origin" } });
      return reply.code(403).send({ error: "origin_not_allowed" });
    }
    if (access === "public") return;
    if (!p) return reply.code(401).send({ error: "unauthorized" });
    const allowed = access === "device" ? p.kind === "device" : p.kind !== "device" && auth.roleRank(p.role) >= auth.roleRank(access);
    if (!allowed) {
      await auth.audit(o.pool, {
        orgId: p.orgId, actor: p, action: "access.denied", outcome: "denied",
        detail: { route: req.routeOptions.url, method: req.method, needs: access, ...(p.kind === "device" ? {} : { role: p.role }) },
      });
      return reply.code(403).send({ error: "forbidden", needs: access });
    }
    if (cfg.owner) {
      const id = (req.params as Record<string, string | undefined>)[cfg.owner.param];
      if (id !== undefined) {
        const owner = await auth.ownerOf(o.pool, cfg.owner.kind, id);
        if (owner !== null && owner !== p.orgId) {
          await auth.audit(o.pool, {
            orgId: p.orgId, actor: p, action: "access.other_organization", outcome: "denied", targetType: cfg.owner.kind, targetId: id,
            detail: { route: req.routeOptions.url, method: req.method },
          });
          return reply.code(404).send({ error: cfg.owner.error });
        }
      }
    }
  });
}

/** The caller's organization. Only for routes whose access is not "public". */
export const orgOf = (req: FastifyRequest): string => {
  if (!req.principal) throw new Error("orgOf on a route without a principal");
  return req.principal.orgId;
};

/** The caller as a person or token (not a device). */
export function memberOf(req: FastifyRequest): Exclude<Principal, { kind: "device" }> {
  const p = req.principal;
  if (!p || p.kind === "device") throw new Error("memberOf on a route open to devices or the public");
  return p;
}

/** Shorthands for route options. */
export const open = { config: { access: "public" as const } };
export const viewer = { config: { access: "viewer" as const } };
export const coach = { config: { access: "coach" as const } };
export const admin = { config: { access: "admin" as const } };
export const ownedSession = (access: Role, param = "id") => ({ config: { access, owner: { kind: "session" as const, param, error: "session_not_found" } } });
