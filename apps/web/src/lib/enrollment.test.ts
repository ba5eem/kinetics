import { describe, expect, it } from "vitest";
import { codeShapeOk, formatCode, normalizeCode } from "@kinetics/telemetry";
import { codeFromHash, CREDENTIAL_LABEL, describeBrowser, enrollErrorText, enrollmentLoadError, timeLeft } from "./enrollment";

describe("enrollment words", () => {
  it("explains API refusals in plain language", () => {
    expect(enrollErrorText(410, { error: "code_used" })).toMatch(/already been used/);
    expect(enrollErrorText(429, { error: "too_many_attempts" })).toMatch(/Wait a few minutes/);
    expect(enrollErrorText(400, { error: "invalid_request", issues: [{ path: "givenOn", message: "Invalid date" }] })).toBe("Check givenOn: Invalid date.");
    expect(enrollErrorText(502, null)).toMatch(/problem/);
    expect(enrollErrorText(409, { error: "something_new" })).toContain("something_new");
    // P08-R01 (audit #150, #152, #268).
    expect(enrollErrorText(409, { error: "consent_overlaps" })).toMatch(/overlaps consent already on record/);
    expect(enrollErrorText(409, { error: "request_cancelled" })).toMatch(/cancelled/);
    expect(CREDENTIAL_LABEL.upload_only.label).toMatch(/Upload only/);
  });

  it("counts down", () => {
    const now = Date.parse("2026-12-13T10:00:00Z");
    expect(timeLeft("2026-12-13T10:04:05Z", now)).toBe("4 min 05 s");
    expect(timeLeft("2026-12-13T10:00:45Z", now)).toBe("45 s");
    expect(timeLeft("2026-12-13T12:30:00Z", now)).toBe("2 h 30 min");
    expect(timeLeft("2026-12-13T09:59:59Z", now)).toBe("expired");
  });

  it("describes a browser coarsely", () => {
    expect(describeBrowser("Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1")).toBe("iPhone · Safari");
    expect(describeBrowser("Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/131.0 Mobile/15E148 Safari/604.1")).toBe("iPhone · Chrome");
    expect(describeBrowser("Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) HeadlessChrome/131.0 Safari/537.36")).toBe("Linux computer · Chrome");
    expect(describeBrowser("")).toBe("Device · browser");
  });

  it("reads and normalises codes", () => {
    expect(codeFromHash("#ABCD-EFGH")).toBe("ABCD-EFGH");
    expect(codeFromHash("")).toBe("");
    expect(normalizeCode(" abcd efgh ")).toBe("ABCDEFGH");
    expect(formatCode("abcdefgh")).toBe("ABCD-EFGH");
    expect(formatCode("ABCDEF")).toBe("ABC-DEF");
    expect(codeShapeOk("k7mp-q2xh")).toBe(true);
    expect(codeShapeOk("K7MP-Q2X0")).toBe(false); // 0 is not in the alphabet
    expect(codeShapeOk("ABCDE")).toBe(false);
  });
});

describe("Devices and enrollment refused (#168)", () => {
  it("tells a viewer which roles may open it, without consent or device details", () => {
    const t = enrollmentLoadError("403 forbidden");
    expect(t).toMatch(/coaches and administrators/);
    expect(t).toMatch(/ask an administrator for the coach role/);
    expect(enrollmentLoadError("404 not found")).toMatch(/does not exist/);
    expect(enrollmentLoadError("500 oops")).toBe("Cannot load enrollment (500 oops).");
  });
});
