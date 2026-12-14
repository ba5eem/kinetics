import { describe, expect, it } from "vitest";
import { averageFixes, axisText, bearingText, fieldErrorText, metresText, parseCoordinate, qualityText, scaleText, sizeText } from "./fields";

describe("field screen helpers (P07-M03)", () => {
  it("states sizes in the units a coach uses", () => {
    expect(sizeText("american_football", 109.728, 48.768)).toBe("120 × 53⅓ yd (with end zones)");
    expect(sizeText("soccer", 105, 68)).toBe("105 × 68 m (115 × 74 yd)");
  });

  it("states orientation as degrees and compass points", () => {
    expect(bearingText(75)).toBe("75.0° (ENE)");
    expect(bearingText(359.96)).toBe("360.0° (N)");
    expect(axisText(255)).toBe("Runs ENE–WSW");
    expect(axisText(0)).toBe("Runs N–S");
  });

  it("formats metres", () => {
    expect(metresText(0.034)).toBe("0.03 m");
    expect(metresText(2.34)).toBe("2.3 m");
    expect(metresText(14.4)).toBe("14 m");
  });

  it("gives every verdict a symbol and words", () => {
    expect(qualityText({ method: "corners", quality: "consistent", points: [] })).toMatchObject({ symbol: "✓", label: "Consistent" });
    expect(qualityText({ method: "corners", quality: "check_points", points: [] })).toMatchObject({ symbol: "!", label: "Check the corners" });
    expect(qualityText({ method: "corners", quality: "unchecked", points: [] }).label).toBe("Not checked");
    expect(qualityText({ method: "manual", quality: "unchecked", points: [] }).label).toBe("Entered by hand");
    expect(qualityText({ method: "corners", quality: "no_bearing", points: [] })).toMatchObject({ symbol: "✕", label: "Cannot fix the bearing" });
    expect(qualityText({ method: "corners", quality: "no_bearing", points: [] }).detail).toMatch(/cannot be saved or used/);
  });

  it("describes the scale check", () => {
    expect(scaleText(1.002)).toMatch(/matches/);
    expect(scaleText(1.05)).toBe("Measured corners are 5.0 % further apart than the field's size.");
    expect(scaleText(0.9)).toMatch(/10.0 % closer together/);
    expect(scaleText(null)).toBeNull();
    expect(scaleText(0.006)).toMatch(/do not match the field's shape/);
  });

  it("reads coordinates in decimal degrees, alone or as a pasted pair", () => {
    expect(parseCoordinate(" 39.10432 ")).toEqual({ value: 39.10432 });
    expect(parseCoordinate("-95.6°")).toEqual({ value: -95.6 });
    expect(parseCoordinate("39.1, -95.6")).toEqual({ lat: 39.1, lon: -95.6 });
    expect(parseCoordinate("39 6 15")).toHaveProperty("problem");
    expect(parseCoordinate("95, 39")).toHaveProperty("problem");
    expect(parseCoordinate("N39.1").problem).toMatch(/decimal degrees/);
  });

  it("averages fixes and keeps the median reported accuracy (not divided by √n)", () => {
    expect(averageFixes([])).toBeNull();
    expect(averageFixes([
      { lat: 39.1, lon: -95.6, accuracyM: 4 },
      { lat: 39.1002, lon: -95.6002, accuracyM: 8 },
      { lat: 39.1001, lon: -95.6001, accuracyM: null },
    ])).toEqual({ lat: expect.closeTo(39.1001, 9), lon: expect.closeTo(-95.6001, 9), accuracyM: 6 });
    expect(averageFixes([{ lat: 1, lon: 2, accuracyM: null }])!.accuracyM).toBeNull();
  });

  it("averages fixes either side of the antimeridian beside them, not at 0° (#129)", () => {
    // Metres between a result and the antimeridian at the equator.
    const offM = (lon: number) => Math.abs(180 - Math.abs(lon)) * 111_320;
    for (const first of [-179.99999, 179.99999]) {
      const two = averageFixes([{ lat: 0, lon: first, accuracyM: 2 }, { lat: 0, lon: -first, accuracyM: 2 }])!;
      expect(offM(two.lon)).toBeLessThan(1);
      expect(two.accuracyM).toBe(2);
      const five = averageFixes(Array.from({ length: 5 }, (_, i) => ({ lat: 0, lon: i % 2 ? -first : first, accuracyM: i + 1 })))!;
      expect(offM(five.lon)).toBeLessThan(2);
      expect(Math.abs(five.lon)).toBeLessThanOrEqual(180);
      expect(five.accuracyM).toBe(3);
    }
    // One side only: the mean stays on that side, within the normal range.
    const east = averageFixes([{ lat: 10, lon: 179.9999, accuracyM: null }, { lat: 10, lon: 179.9997, accuracyM: null }])!;
    expect(east.lon).toBeCloseTo(179.9998, 9);
  });

  it("refuses to average fixes that cannot be one spot (#129)", () => {
    expect(averageFixes([{ lat: 0, lon: 0, accuracyM: 5 }, { lat: 0, lon: 180, accuracyM: 5 }])).toBeNull();
    expect(averageFixes([{ lat: 39.1, lon: -95.6, accuracyM: 5 }, { lat: 39.2, lon: -95.6, accuracyM: 5 }])).toBeNull();
  });

  it("explains refusals", () => {
    expect(fieldErrorText(422, { error: "synthetic_mismatch" })).toMatch(/fictional/);
    // P08-R01 conflicts (audit #131, #132).
    expect(fieldErrorText(409, { error: "calibration_changed" })).toMatch(/calibrated by someone else/);
    expect(fieldErrorText(409, { error: "venue_changed" })).toMatch(/venue changed/);
    expect(fieldErrorText(422, { error: "calibration_failed", message: "at least two reference points are needed" })).toMatch(/two reference points/);
    expect(fieldErrorText(422, { error: "outside_projection_domain", message: "corner B would be at latitude 80.00050°" })).toBe(
      "Kinetics maps fields between 80° S and 80° N only. (corner B would be at latitude 80.00050°)",
    );
  });
});
