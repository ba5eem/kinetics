import { describe, expect, it } from "vitest";
import {
  FIELD_LENGTH_M,
  FIELD_WIDTH_M,
  SYNTHETIC_DEMO_FIELD,
  fieldToGeo,
  geoToField,
  haversineM,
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
