import { describe, expect, it } from "vitest";
import { loadConfig } from "../src/config";
import { newSetupCode, SETUP_CODE_MAX, SETUP_CODE_MIN } from "../src/auth/crypto";

const base = { DATABASE_URL: "postgres://x" };

describe("server configuration (P07-M01)", () => {
  it("treats an empty setup code as unset (Docker Compose passes an empty value when it is not set)", () => {
    expect(loadConfig({ ...base, KINETICS_SETUP_CODE: "" }).KINETICS_SETUP_CODE).toBeUndefined();
    expect(loadConfig({ ...base, KINETICS_SETUP_CODE: "   " }).KINETICS_SETUP_CODE).toBeUndefined();
    expect(loadConfig(base).KINETICS_SETUP_CODE).toBeUndefined();
  });
  it("keeps a setup code of 12 or more characters and refuses a shorter one", () => {
    expect(loadConfig({ ...base, KINETICS_SETUP_CODE: "ABCD-EFGH-IJKL" }).KINETICS_SETUP_CODE).toBe("ABCD-EFGH-IJKL");
    expect(() => loadConfig({ ...base, KINETICS_SETUP_CODE: "short" })).toThrow(/must be 12 to 40 characters \(it is too short\)/);
  });
  it("accepts 12 to 40 characters and refuses 11 and 41 without repeating the value (audit #91)", () => {
    const code = (n: number) => "Q".repeat(n - 4) + "WXYZ";
    for (const n of [12, 40]) expect(loadConfig({ ...base, KINETICS_SETUP_CODE: code(n) }).KINETICS_SETUP_CODE).toBe(code(n));
    for (const n of [11, 41]) {
      let msg = "";
      try {
        loadConfig({ ...base, KINETICS_SETUP_CODE: code(n) });
      } catch (e) {
        msg = (e as Error).message;
      }
      expect(msg).toMatch(/KINETICS_SETUP_CODE must be 12 to 40 characters/);
      expect(msg).not.toContain("WXYZ");
    }
    // Surrounding blanks are not counted (the setup API trims the submitted code the same way).
    expect(loadConfig({ ...base, KINETICS_SETUP_CODE: `  ${code(40)}  ` }).KINETICS_SETUP_CODE).toBe(code(40));
    expect([SETUP_CODE_MIN, SETUP_CODE_MAX]).toEqual([12, 40]);
  });
  it("generates setup codes within the supported range (audit #91)", () => {
    const c = newSetupCode();
    expect(c.length).toBeGreaterThanOrEqual(SETUP_CODE_MIN);
    expect(c.length).toBeLessThanOrEqual(SETUP_CODE_MAX);
    expect(loadConfig({ ...base, KINETICS_SETUP_CODE: c }).KINETICS_SETUP_CODE).toBe(c);
  });
  it("uses the OWASP scrypt cost unless told otherwise", () => {
    expect(loadConfig(base).KINETICS_SCRYPT_LOG_N).toBe(17);
  });
});
