import { describe, expect, it } from "vitest";
import { authErrorText, roleAllows, safeNext } from "./account";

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
    expect(authErrorText(400, { error: "weak_password", message: "Use at least 15 characters." })).toBe("Use at least 15 characters.");
    expect(authErrorText(500, null)).toMatch(/500/);
  });
});

describe("administration helpers", () => {
  it("names every audited action and formats details", async () => {
    const { AUDIT_ACTIONS, auditDetail } = await import("./account");
    expect(AUDIT_ACTIONS["athlete.history_read"]).toBe("Athlete history viewed");
    expect(auditDetail({ username: "x", role: { from: "coach", to: "viewer" }, none: null })).toBe("username: x · role: coach → viewer");
  });
  it("makes 24-character temporary passwords in groups of four", async () => {
    const { temporaryPassword } = await import("./account");
    const p = temporaryPassword();
    expect(p).toMatch(/^([2-9a-z]{4}-){5}[2-9a-z]{4}$/);
    expect(temporaryPassword()).not.toBe(p);
  });
});
