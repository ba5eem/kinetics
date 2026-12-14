export { appendPage, pagedFailed, pagedLoaded, pagedMore, pagedRetryFirst, pagedStart, type PagedList } from "./paged";

/** The signed-in person as the API describes them (GET /v1/auth/status, P07-M01). */
export type Role = "admin" | "coach" | "viewer";
export interface Me {
  id: string;
  username: string;
  displayName: string;
  role: Role;
  organization: { id: string; name: string };
  via: "session" | "token";
}

const RANK: Record<Role, number> = { viewer: 0, coach: 1, admin: 2 };
/** True when the role may do what `needs` requires. */
export const roleAllows = (role: Role | null | undefined, needs: Role) => role != null && RANK[role] >= RANK[needs];

export const ROLE_TEXT: Record<Role, { name: string; can: string }> = {
  viewer: { name: "Viewer", can: "sees sessions, athletes, team reports, the playbook and the Lab; changes nothing" },
  coach: { name: "Coach", can: "everything a viewer can, and runs sessions, devices, the playbook, plays run, the Lab and exports" },
  admin: { name: "Administrator", can: "everything a coach can, and manages accounts, API tokens and reads the access audit" },
};

/** Longest setup code the server accepts (apps/server/src/auth/crypto.ts SETUP_CODE_MAX; audit #91). */
export const SETUP_CODE_MAX = 40;

/** Where to go after signing in: only a path on this site, never another origin. */
export function safeNext(next: string | null | undefined): string {
  if (!next || !next.startsWith("/") || next.startsWith("//") || next.startsWith("/\\")) return "/";
  if (next.startsWith("/signin") || next.startsWith("/setup")) return "/";
  return next;
}

/**
 * When a change got no answer (no connection, a lost reply; audit #98): the outcome is unknown, so the text never
 * says the change failed or happened.
 */
export const NO_ANSWER = "Kinetics did not answer (check the connection), so it is not known whether the change was saved.";

/** Messages for the API's sign-in and account errors. */
/** "about 5 minutes", "1 minute", "45 seconds": the time left in a pause, rounded up. */
export function waitText(seconds: number): string {
  if (seconds < 60) return seconds === 1 ? "1 second" : `${Math.max(1, Math.ceil(seconds))} seconds`;
  const m = Math.ceil(seconds / 60);
  return m === 1 ? "1 minute" : `${m} minutes`;
}

export function authErrorText(status: number, data: { error?: string; message?: string; retryAfterS?: number; scope?: "username" | "setup" } | null): string {
  switch (data?.error) {
    case "invalid_credentials":
      return "The username or password is not right.";
    case "too_many_attempts":
      // The pause lasts until the oldest counted failure leaves the 15-minute window (audit #92). It applies to a
      // username whether or not an account has it, or, for setup, to the whole install.
      if (data.scope === "setup") {
        return `Too many wrong setup codes were tried on this server. Setup is paused for everyone; try again in ${data.retryAfterS ? waitText(data.retryAfterS) : "a few minutes"}.`;
      }
      return `Too many failed sign-in attempts with this username. Try again in ${data.retryAfterS ? waitText(data.retryAfterS) : "a few minutes"}, or ask an administrator.`;
    case "weak_password":
      return data.message ?? "Choose a longer password.";
    case "invalid_setup_code":
      return "That setup code is not right. It is printed in the server's log when it starts.";
    case "already_set_up":
      return "Kinetics is already set up. Sign in instead.";
    case "username_taken":
      return "That username is taken.";
    case "wrong_password":
      return "The current password is not right.";
    case "last_admin":
      return "The organization needs at least one active administrator. Make someone else an administrator first.";
    case "role_above_own":
      return "A token cannot have a higher role than yours.";
    case "origin_not_allowed":
      return "The request came from a page the server does not recognise. Reload Kinetics from its own address.";
    case "invalid_request":
      return "Check the form: a field is missing or not valid.";
  }
  if (status === 401) return "You are signed out. Sign in again.";
  if (status === 403) return "Your role cannot do this.";
  return `The server refused the request (${status}${data?.error ? `: ${data.error}` : ""}).`;
}

/** Plain words for the access audit's actions (GET /v1/admin/audit). */
export const AUDIT_ACTIONS: Record<string, string> = {
  "auth.setup": "First-run setup",
  "auth.signin": "Sign-in",
  "auth.signout": "Sign-out",
  "account.create": "Account created",
  "account.update": "Account changed",
  "account.password_change": "Password changed",
  "account.password_reset": "Password reset by an administrator",
  "token.create": "API token created",
  "token.revoke": "API token revoked",
  "device.authorize": "Device authorized for a session",
  "session.create": "Session started",
  "session.end": "Session ended",
  // Audit #94: what the server can establish. An export is started, then sent completely (or not, "failed");
  // a history read means the server computed and returned it, not that a person looked at it.
  "session.export": "Session export started",
  "session.export_end": "Session export finished sending",
  "athlete.history_read": "Athlete history returned",
  "playbook.collection_delete": "Playbook collection deleted",
  "playbook.play_delete": "Play deleted",
  "play_rep.delete": "Rep deleted",
  "access.denied": "Refused: role or origin",
  "access.other_organization": "Refused: another organization's record",
};

export const AUDIT_FILTERS: { value: string; label: string }[] = [
  { value: "", label: "Everything" },
  { value: "auth.", label: "Sign-ins and setup" },
  { value: "account.", label: "Accounts and passwords" },
  { value: "token.", label: "API tokens" },
  { value: "device.", label: "Device authorizations" },
  { value: "session.", label: "Sessions and exports" },
  { value: "athlete.", label: "Athlete history reads" },
  { value: "access.", label: "Refused requests" },
];

/** A detail object from the audit as short text (never holds a secret; see the API). */
export function auditDetail(detail: Record<string, unknown>): string {
  const parts: string[] = [];
  for (const [k, v] of Object.entries(detail)) {
    if (v === null || v === undefined) continue;
    if (typeof v === "object" && v && "from" in v && "to" in v) parts.push(`${k}: ${String((v as { from: unknown }).from)} → ${String((v as { to: unknown }).to)}`);
    else parts.push(`${k}: ${typeof v === "object" ? JSON.stringify(v) : String(v)}`);
  }
  return parts.join(" · ");
}

/** A random temporary password from the browser's cryptographic generator: 24 characters in groups of four. */
export function temporaryPassword(random: (n: number) => Uint8Array = (n) => crypto.getRandomValues(new Uint8Array(n))): string {
  const alphabet = "23456789abcdefghjkmnpqrstuvwxyz";
  const b = random(24);
  let s = "";
  for (let i = 0; i < 24; i++) s += alphabet[b[i]! % alphabet.length];
  return s.match(/.{4}/g)!.join("-");
}

/**
 * After a token creation got no answer (audit #96): the tokens named `name` that are newer than every token the
 * page already knew. `newestFirst` is the first page of active tokens, newest first; `known` the ids shown before
 * the request, which held the newest active tokens. A token found here was created by the lost request.
 * Returns null when the page did not know the newest tokens (it showed only expired or revoked ones), so the
 * outcome cannot be decided from this read.
 */
export function tokensFromLostCreation<T extends { id: string; name: string }>(newestFirst: readonly T[], known: ReadonlySet<string> | null, name: string): T[] | null {
  if (!known) return null;
  const out: T[] = [];
  for (const t of newestFirst) {
    if (known.has(t.id)) break;
    if (t.name === name) out.push(t);
  }
  return out;
}
