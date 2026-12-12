import { describe, expect, it } from "vitest";
import {
  FIELD_LENGTH_M,
  FIELD_WIDTH_M,
  SYNTHETIC_DEMO_FIELD,
  fieldToGeo,
  geoToField,
  haversineM,
  headingToField,
  isOnField,
  metresToYards,
  mpsToMph,
  type FieldCalibration,
} from "./index";

const cals: FieldCalibration[] = [
  SYNTHETIC_DEMO_FIELD,
  { originLat: 0, originLon: 0, bearingDeg: 0 },
  { originLat: -33.9, originLon: 151.2, bearingDeg: 359.5 },
  { originLat: 64.8, originLon: -147.7, bearingDeg: 200 },
];

describe("field dimensions", () => {
  it("are 120 × 53⅓ yards expressed in metres", () => {
    expect(FIELD_LENGTH_M).toBeCloseTo(109.728, 6);
    expect(FIELD_WIDTH_M).toBeCloseTo(48.768, 6);
    expect(metresToYards(FIELD_LENGTH_M)).toBeCloseTo(120, 9);
  });
});

describe("geoToField / fieldToGeo", () => {
  it("map the origin to (0, 0)", () => {
    for (const cal of cals) {
      const p = geoToField({ lat: cal.originLat, lon: cal.originLon }, cal);
      expect(p.x).toBeCloseTo(0, 9);
      expect(p.y).toBeCloseTo(0, 9);
    }
  });

  it("round-trip within a millimetre across the field", () => {
    for (const cal of cals) {
      for (const [x, y] of [[0, 0], [FIELD_LENGTH_M, FIELD_WIDTH_M], [54.9, 12.3], [-20, 70]] as const) {
        const back = geoToField(fieldToGeo({ x, y }, cal), cal);
        expect(Math.abs(back.x - x)).toBeLessThan(0.001);
        expect(Math.abs(back.y - y)).toBeLessThan(0.001);
      }
    }
  });

  // Haversine uses a sphere; the transform uses the WGS84 ellipsoid (exact check: geodesic.test.ts).
  // Sphere and ellipsoid distances differ by up to ~0.5 %, so this is only a coarse sanity check.
  it("preserve distances: field diagonal matches spherical haversine within 0.6%", () => {
    for (const cal of cals) {
      const a = fieldToGeo({ x: 0, y: 0 }, cal);
      const b = fieldToGeo({ x: FIELD_LENGTH_M, y: FIELD_WIDTH_M }, cal);
      const diag = Math.hypot(FIELD_LENGTH_M, FIELD_WIDTH_M);
      expect(Math.abs(haversineM(a, b) - diag) / diag).toBeLessThan(0.006);
    }
  });

  it("point +x along the bearing and +y 90° clockwise of it", () => {
    const cal = { originLat: 10, originLon: 10, bearingDeg: 0 };
    const north = fieldToGeo({ x: 100, y: 0 }, cal);
    expect(north.lat).toBeGreaterThan(10);
    expect(north.lon).toBeCloseTo(10, 9);
    const east = fieldToGeo({ x: 0, y: 100 }, cal);
    expect(east.lon).toBeGreaterThan(10);
    expect(east.lat).toBeCloseTo(10, 9);
  });
});

describe("helpers", () => {
  it("convert units at the display edge", () => {
    expect(mpsToMph(1)).toBeCloseTo(2.236936, 5);
    expect(mpsToMph(0)).toBe(0);
  });
  it("detect on-field points", () => {
    expect(isOnField({ x: 1, y: 1 })).toBe(true);
    expect(isOnField({ x: -1, y: 1 })).toBe(false);
    expect(isOnField({ x: 1, y: FIELD_WIDTH_M + 0.1 })).toBe(false);
  });
});

describe("headingToField", () => {
  it("turns a true heading into the field frame, matching geoToField", () => {
    const cal = SYNTHETIC_DEMO_FIELD;
    // Walk 10 m along each true heading and compare the field-frame direction of travel.
    for (const h of [0, 45, 90, 180, 271.5, cal.bearingDeg]) {
      const a = fieldToGeo({ x: 50, y: 20 }, cal);
      const r = (h * Math.PI) / 180;
      const north = 10 * Math.cos(r);
      const east = 10 * Math.sin(r);
      const b = { lat: a.lat + north / 111_320, lon: a.lon + east / (111_320 * Math.cos((a.lat * Math.PI) / 180)) };
      const p = geoToField(b, cal);
      const angle = ((Math.atan2(p.y - 20, p.x - 50) * 180) / Math.PI + 360) % 360;
      const got = headingToField(h, cal);
      expect(Math.abs(((got - angle + 540) % 360) - 180)).toBeLessThan(0.5);
      expect(got).toBeGreaterThanOrEqual(0);
      expect(got).toBeLessThan(360);
    }
    expect(headingToField(cal.bearingDeg, cal)).toBe(0); // along +x
  });
});
