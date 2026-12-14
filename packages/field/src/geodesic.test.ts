import { describe, expect, it } from "vitest";
import geodesic from "geographiclib-geodesic";
import { FIELD_LENGTH_M, FIELD_WIDTH_M, fieldToGeo, geoToField, type FieldCalibration } from "./index";

/**
 * Known points from an independent reference: GeographicLib (Karney), the
 * standard geodesic library, solving the WGS84 direct problem. For each field
 * calibration, the corners and centre of the field are placed by walking the
 * geodesic from the origin; our transform must recover their field
 * coordinates. Tolerance: 5 cm, far below consumer GNSS error (metres).
 */
const WGS84 = geodesic.Geodesic.WGS84;

/** Where a point at field (x, y) lies, according to GeographicLib. */
function reference(cal: FieldCalibration, x: number, y: number) {
  const dist = Math.hypot(x, y);
  // +y is 90° clockwise of +x, so the azimuth is bearing + atan2(y, x).
  const azi = cal.bearingDeg + (Math.atan2(y, x) * 180) / Math.PI;
  const r = WGS84.Direct(cal.originLat, cal.originLon, azi, dist);
  return { lat: r.lat2!, lon: r.lon2! };
}

const cals: Array<[string, FieldCalibration]> = [
  ["equator", { originLat: 0.5, originLon: 10, bearingDeg: 0 }],
  ["Honolulu latitude", { originLat: 21.3, originLon: -157.85, bearingDeg: 333 }],
  ["Kansas latitude", { originLat: 39.1, originLon: -95.6, bearingDeg: 75 }],
  ["Anchorage latitude", { originLat: 61.2, originLon: -149.9, bearingDeg: 181 }],
  ["southern hemisphere", { originLat: -33.9, originLon: 151.2, bearingDeg: 92.5 }],
];
const points: Array<[number, number]> = [
  [FIELD_LENGTH_M, 0],
  [0, FIELD_WIDTH_M],
  [FIELD_LENGTH_M, FIELD_WIDTH_M],
  [FIELD_LENGTH_M / 2, FIELD_WIDTH_M / 2],
  [30, 5],
];

describe("geoToField against GeographicLib (WGS84 direct geodesics)", () => {
  for (const [name, cal] of cals) {
    it(`recovers field corners and centre within 5 cm (${name})`, () => {
      for (const [x, y] of points) {
        const f = geoToField(reference(cal, x, y), cal);
        expect(Math.hypot(f.x - x, f.y - y), `(${x}, ${y})`).toBeLessThan(0.05);
      }
    });

    it(`fieldToGeo lands within 5 cm of the reference point (${name})`, () => {
      for (const [x, y] of points) {
        const g = fieldToGeo({ x, y }, cal);
        const ref = reference(cal, x, y);
        expect(WGS84.Inverse(g.lat, g.lon, ref.lat, ref.lon).s12!, `(${x}, ${y})`).toBeLessThan(0.05);
      }
    });
  }
});
