import { describe, expect, it } from "vitest";
import { loadConfig } from "../src/config";

const base = { DATABASE_URL: "postgres://x" };

describe("server configuration (P07-M01)", () => {
  it("treats an empty setup code as unset (Docker Compose passes an empty value when it is not set)", () => {
    expect(loadConfig({ ...base, KINETICS_SETUP_CODE: "" }).KINETICS_SETUP_CODE).toBeUndefined();
    expect(loadConfig({ ...base, KINETICS_SETUP_CODE: "   " }).KINETICS_SETUP_CODE).toBeUndefined();
    expect(loadConfig(base).KINETICS_SETUP_CODE).toBeUndefined();
  });
  it("keeps a setup code of 12 or more characters and refuses a shorter one", () => {
    expect(loadConfig({ ...base, KINETICS_SETUP_CODE: "ABCD-EFGH-IJKL" }).KINETICS_SETUP_CODE).toBe("ABCD-EFGH-IJKL");
    expect(() => loadConfig({ ...base, KINETICS_SETUP_CODE: "short" })).toThrow(/at least 12/);
  });
  it("uses the OWASP scrypt cost unless told otherwise", () => {
    expect(loadConfig(base).KINETICS_SCRYPT_LOG_N).toBe(17);
  });
});
