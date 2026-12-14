import { describe, expect, it } from "vitest";
import { isOnField, SYNTHETIC_DEMO_FIELD } from "@kinetics/field";
import { gaussian, ovalJog, seededRandom } from "./motion";

describe("ovalJog", () => {
  const m = ovalJog(SYNTHETIC_DEMO_FIELD);
  it("stays on the field and returns to the start after one lap", () => {
    for (let t = 0; t < 50; t += 0.5) expect(isOnField(m(t))).toBe(true);
    expect(m(50).x).toBeCloseTo(m(0).x, 6);
    expect(m(50).y).toBeCloseTo(m(0).y, 6);
  });
  it("reports speed consistent with displacement (jogging pace)", () => {
    const dt = 0.001;
    for (const t of [0, 7, 13, 31]) {
      const a = m(t), b = m(t + dt);
      expect(Math.hypot(b.x - a.x, b.y - a.y) / dt).toBeCloseTo(a.speed, 2);
      expect(a.speed).toBeGreaterThan(1.5);
      expect(a.speed).toBeLessThan(5);
    }
  });
  it("reports heading in degrees true within [0, 360)", () => {
    for (let t = 0; t < 50; t++) {
      const h = m(t).heading;
      expect(h).toBeGreaterThanOrEqual(0);
      expect(h).toBeLessThan(360);
    }
    // at t=0 the athlete moves along +y, i.e. bearing + 90°
    expect(m(0).heading).toBeCloseTo((SYNTHETIC_DEMO_FIELD.bearingDeg + 90) % 360, 6);
  });
});

describe("seededRandom / gaussian", () => {
  it("is reproducible and roughly standard normal", () => {
    const a = seededRandom(42), b = seededRandom(42);
    expect(a()).toBe(b());
    const r = seededRandom(7);
    const xs = Array.from({ length: 20000 }, () => gaussian(r));
    const mean = xs.reduce((s, x) => s + x, 0) / xs.length;
    const sd = Math.sqrt(xs.reduce((s, x) => s + (x - mean) ** 2, 0) / xs.length);
    expect(Math.abs(mean)).toBeLessThan(0.05);
    expect(Math.abs(sd - 1)).toBeLessThan(0.05);
  });
});
