import { describe, expect, it } from "vitest";
import { appendPage, authErrorText, pagedFailed, pagedLoaded, pagedMore, pagedRetryFirst, pagedStart, roleAllows, safeNext, tokensFromLostCreation } from "./account";

describe("account helpers (P07-M01)", () => {
  it("orders roles viewer < coach < admin", () => {
    expect(roleAllows("viewer", "coach")).toBe(false);
    expect(roleAllows("coach", "coach")).toBe(true);
    expect(roleAllows("admin", "coach")).toBe(true);
    expect(roleAllows("coach", "admin")).toBe(false);
    expect(roleAllows(null, "viewer")).toBe(false);
  });
  it("only returns to a path on this site after signing in", () => {
    expect(safeNext("/sessions/ses_1?x=1")).toBe("/sessions/ses_1?x=1");
    expect(safeNext("https://evil.example/")).toBe("/");
    expect(safeNext("//evil.example/")).toBe("/");
    expect(safeNext("/\\evil.example")).toBe("/");
    expect(safeNext("/signin?next=/x")).toBe("/");
    expect(safeNext(null)).toBe("/");
  });
  it("explains the API's sign-in errors", () => {
    expect(authErrorText(401, { error: "invalid_credentials" })).toMatch(/not right/);
    expect(authErrorText(429, { error: "too_many_attempts", retryAfterS: 900 })).toMatch(/15 minutes/);
    // Audit #92: the remaining time, rounded up, and the scope of the pause.
    expect(authErrorText(429, { error: "too_many_attempts", scope: "username", retryAfterS: 241 })).toMatch(/with this username\. Try again in 5 minutes/);
    expect(authErrorText(429, { error: "too_many_attempts", scope: "username", retryAfterS: 1 })).toMatch(/in 1 second/);
    const setup = authErrorText(429, { error: "too_many_attempts", scope: "setup", retryAfterS: 60 });
    expect(setup).toMatch(/setup codes.*paused for everyone.*1 minute/);
    expect(setup).not.toMatch(/username/);
    expect(authErrorText(400, { error: "weak_password", message: "Use at least 15 characters." })).toBe("Use at least 15 characters.");
    expect(authErrorText(500, null)).toMatch(/500/);
  });
});

describe("administration helpers", () => {
  it("names every audited action and formats details", async () => {
    const { AUDIT_ACTIONS, auditDetail } = await import("./account");
    // Audit #94: no label claims more than the server knows.
    expect(AUDIT_ACTIONS["athlete.history_read"]).toBe("Athlete history returned");
    expect(AUDIT_ACTIONS["session.export"]).toBe("Session export started");
    expect(AUDIT_ACTIONS["session.export_end"]).toMatch(/finished sending/);
    expect(Object.values(AUDIT_ACTIONS).some((l) => /viewed|exported$/.test(l))).toBe(false);
    expect(auditDetail({ username: "x", role: { from: "coach", to: "viewer" }, none: null })).toBe("username: x · role: coach → viewer");
  });
  it("makes 24-character temporary passwords in groups of four", async () => {
    const { temporaryPassword } = await import("./account");
    const p = temporaryPassword();
    expect(p).toMatch(/^([2-9a-z]{4}-){5}[2-9a-z]{4}$/);
    expect(temporaryPassword()).not.toBe(p);
  });
});

const ev = (n: number) => ({ id: `e${n}` });
const ids = (rows: { id: string }[] | null) => rows?.map((r) => r.id);

describe("paged access audit (audit #93)", () => {
  it("ignores an older filter's page that arrives after the filter changed", () => {
    let s = pagedLoaded(pagedStart<{ id: string }>(""), "", "", { rows: [ev(1), ev(2)], next: "c2" });
    s = pagedMore(s)!; // page 2 of "Everything" is in flight
    expect(s.pending).toBe("c2");
    s = pagedStart("account.");
    // The late "Everything" page and a stale first page are both ignored.
    s = pagedLoaded(s, "", "c2", { rows: [ev(3)], next: "c3" });
    s = pagedLoaded(s, "", "", { rows: [ev(9)], next: null });
    expect(s.rows).toBeNull();
    expect(s.next).toBeNull();
    s = pagedLoaded(s, "account.", "", { rows: [ev(5)], next: "k2" });
    expect(ids(s.rows)).toEqual(["e5"]);
    expect(s.next).toBe("k2"); // the cursor of the filter shown, not the late one
  });

  it("a repeated click on one cursor sends one request and never repeats rows", () => {
    const rows = Array.from({ length: 50 }, (_, i) => ev(i));
    let s = pagedLoaded(pagedStart<{ id: string }>(""), "", "", { rows, next: "c50" });
    s = pagedMore(s)!;
    expect(pagedMore(s)).toBeNull(); // second click while pending: nothing
    s = pagedLoaded(s, "", "c50", { rows: [ev(49), ev(50)], next: null }); // exactly one more (51 events)
    expect(s.rows).toHaveLength(51);
    expect(ids(s.rows)!.slice(-2)).toEqual(["e49", "e50"]);
    // The same answer delivered twice changes nothing.
    expect(pagedLoaded(s, "", "c50", { rows: [ev(50)], next: null })).toBe(s);
    expect(pagedMore(s)).toBeNull(); // last page: no more
  });

  it("an exact page then an empty last page", () => {
    let s = pagedLoaded(pagedStart<{ id: string }>("token."), "token.", "", { rows: Array.from({ length: 50 }, (_, i) => ev(i)), next: "c" });
    s = pagedLoaded(pagedMore(s)!, "token.", "c", { rows: [], next: null });
    expect(s.rows).toHaveLength(50);
    expect(s.next).toBeNull();
    expect(s.pending).toBeNull();
  });

  it("a failure keeps the rows and the cursor for a retry; a late failure of another filter is ignored", () => {
    let s = pagedLoaded(pagedStart<{ id: string }>(""), "", "", { rows: [ev(1)], next: "c" });
    s = pagedFailed(pagedMore(s)!, "", "c", "Cannot load");
    expect(s).toMatchObject({ error: "Cannot load", next: "c", pending: null });
    expect(ids(s.rows)).toEqual(["e1"]);
    s = pagedMore(s)!; // retry clears the error
    expect(s.error).toBeNull();
    s = pagedLoaded(s, "", "c", { rows: [ev(2)], next: null });
    expect(ids(s.rows)).toEqual(["e1", "e2"]);

    let f = pagedStart<{ id: string }>("auth.");
    f = pagedFailed(f, "", "", "old filter failed");
    expect(f.error).toBeNull();
    f = pagedFailed(f, "auth.", "", "Cannot load");
    expect(f.rows).toBeNull();
    f = pagedRetryFirst(f)!;
    expect(f).toMatchObject({ pending: "", error: null });
    expect(pagedRetryFirst(f)).toBeNull();
  });

  it("appendPage keeps order and drops repeats", () => {
    expect(ids(appendPage([ev(1), ev(2)], [ev(2), ev(3), ev(3)]))).toEqual(["e1", "e2", "e3"]);
  });
});

describe("token creation with a lost answer (audit #96)", () => {
  const t = (id: string, name: string) => ({ id, name });
  it("finds a token of that name newer than every token shown before", () => {
    const page = [t("n1", "Sim"), t("a", "Other"), t("old", "Sim")];
    expect(tokensFromLostCreation(page, new Set(["a", "old"]), "Sim")).toEqual([t("n1", "Sim")]);
    // Not created: nothing newer than what was shown.
    expect(tokensFromLostCreation([t("a", "Other"), t("old", "Sim")], new Set(["a", "old"]), "Sim")).toEqual([]);
    // No tokens before: everything with that name is new.
    expect(tokensFromLostCreation([t("n1", "Sim")], new Set(), "Sim")).toEqual([t("n1", "Sim")]);
    // The page showed only revoked tokens: cannot tell.
    expect(tokensFromLostCreation(page, null, "Sim")).toBeNull();
  });
});

describe("token inventory state (audit #101)", () => {
  const base = { role: "admin" as const, effectiveRole: "admin" as const, ownerDisabled: false, revokedAt: null, state: "active" as const };
  it("follows the server's rule at the exact expiry boundary", async () => {
    const { tokenStatus } = await import("./account");
    const exp = Date.UTC(2026, 11, 14, 12);
    const t = { ...base, expiresAt: new Date(exp).toISOString() };
    expect(tokenStatus(t, exp - 1).state).toBe("active");
    expect(tokenStatus(t, exp)).toMatchObject({ state: "expired", usable: false, text: "⊘ Expired" });
    expect(tokenStatus({ ...t, expiresAt: null }, exp + 1e9).state).toBe("active");
  });
  it("shows a disabled owner and a capped role, and revoked wins", async () => {
    const { tokenStatus } = await import("./account");
    expect(tokenStatus({ ...base, expiresAt: null, ownerDisabled: true }, 0)).toMatchObject({ state: "owner_disabled", usable: false });
    expect(tokenStatus({ ...base, expiresAt: null, ownerDisabled: true, revokedAt: "2026-01-01T00:00:00Z", state: "revoked" }, 0).state).toBe("revoked");
    const capped = tokenStatus({ ...base, expiresAt: null, effectiveRole: "viewer" }, 0);
    expect(capped.roleText).toMatch(/^Viewer \(set as administrator; limited to the owner's current role\)$/);
    expect(tokenStatus({ ...base, expiresAt: null }, 0).roleText).toBe("Administrator");
  });
  it("finds when the next listed token expires", async () => {
    const { nextTokenExpiry } = await import("./account");
    const at = (ms: number) => new Date(ms).toISOString();
    expect(nextTokenExpiry([{ ...base, expiresAt: at(5000) }, { ...base, expiresAt: at(3000) }, { ...base, expiresAt: at(500) }, { ...base, expiresAt: null }], 1000)).toBe(2000);
    expect(nextTokenExpiry([{ ...base, expiresAt: null }], 0)).toBeNull();
  });
});
