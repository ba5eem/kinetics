import { describe, expect, it } from "vitest";
import { codeShapeOk, formatCode, normalizeCode } from "@kinetics/telemetry";
import { choiceLabels, codeFromHash, CREDENTIAL_LABEL, describeBrowser, enrollErrorText, enrollmentLoadError, MAX_POLL_FAILURES, pollDelayMs, SnapshotGate, timeLeft } from "./enrollment";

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

describe("roster choices on a joining device (#159)", () => {
  it("keeps same-name athletes with different jerseys distinct", () => {
    const l = choiceLabels([
      { athleteId: "a1", label: "Synthetic Twin", jersey: "23" },
      { athleteId: "a2", label: "Synthetic Twin", jersey: "42" },
      { athleteId: "a3", label: "Synthetic Solo", jersey: null },
    ]);
    expect(l.get("a1")).toEqual({ text: "#23 Synthetic Twin", ambiguous: false });
    expect(l.get("a2")).toEqual({ text: "#42 Synthetic Twin", ambiguous: false });
    expect(l.get("a3")).toEqual({ text: "Synthetic Solo", ambiguous: false });
  });

  it("marks same name and number, or same name without numbers, as ambiguous and numbers the entries", () => {
    const l = choiceLabels([
      { athleteId: "a1", label: "Synthetic Twin", jersey: "23" },
      { athleteId: "a2", label: "synthetic  twin", jersey: "23" },
      { athleteId: "b1", label: "Synthetic Pair", jersey: null },
      { athleteId: "b2", label: "Synthetic Pair", jersey: null },
      { athleteId: "c1", label: "Synthetic Pair", jersey: "5" },
    ]);
    expect(l.get("a1")).toEqual({ text: "#23 Synthetic Twin (entry 1 of 2)", ambiguous: true });
    expect(l.get("a2")).toEqual({ text: "#23 synthetic  twin (entry 2 of 2)", ambiguous: true });
    expect(l.get("b1")!.text).toBe("Synthetic Pair (entry 1 of 2)");
    expect(l.get("b2")!.ambiguous).toBe(true);
    expect(l.get("c1")).toEqual({ text: "#5 Synthetic Pair", ambiguous: false });
    // Every choice has its own text (its accessible name).
    expect(new Set([...l.values()].map((v) => v.text)).size).toBe(5);
  });
});

describe("waiting for approval (#155)", () => {
  it("asks every 2 s, backs off after failures, and gives up after a bounded number", () => {
    expect(pollDelayMs(0)).toBe(2000);
    expect(pollDelayMs(1)).toBe(4000);
    expect(pollDelayMs(2)).toBe(8000);
    expect(pollDelayMs(3)).toBe(15_000);
    expect(pollDelayMs(20)).toBe(15_000);
    expect(MAX_POLL_FAILURES).toBeGreaterThan(1);
  });
});

describe("the coach's snapshots (#163)", () => {
  it("a slow read that started before a cancellation never replaces the answer read after it", () => {
    const g = new SnapshotGate();
    const poll = g.begin(); // the 3 s refresh, delayed
    g.changed(); // Cancel code finished
    const after = g.begin(); // the read after the change
    expect(g.accept(after)).toBe(true);
    expect(g.accept(poll)).toBe(false); // arrives late: ignored
    expect(g.current(poll)).toBe(false); // its failure is not shown either
  });
  it("even a delayed pre-change read that arrives first is not shown", () => {
    const g = new SnapshotGate();
    const poll = g.begin();
    g.changed();
    expect(g.accept(poll)).toBe(false);
    expect(g.accept(g.begin())).toBe(true);
  });
  it("out-of-order refreshes: only the newest applies; reads during a change are superseded by the one after", () => {
    const g = new SnapshotGate();
    const a = g.begin();
    const b = g.begin();
    expect(g.accept(b)).toBe(true);
    expect(g.accept(a)).toBe(false);
    const during = g.begin(); // started while a removal was being sent
    g.changed();
    const next = g.begin();
    expect(g.accept(during)).toBe(false);
    expect(g.accept(next)).toBe(true);
    expect(g.accept(next)).toBe(false); // the same answer twice: once
  });
});
