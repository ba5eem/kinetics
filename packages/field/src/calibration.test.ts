import { describe, expect, it } from "vitest";
import geodesic from "geographiclib-geodesic";
import {
  CORNERS,
  CalibrationError,
  DEFAULT_SIZE,
  axisBearing,
  compassPoint,
  cornerPositions,
  cornerXY,
  fitCalibration,
  fitQuality,
  MIN_SPREAD_RATIO,
  bearingDefined,
  isDrawable,
  sizeProblem,
  type ReferencePoint,
} from "./calibration";
import { FIELD_LENGTH_M, FIELD_WIDTH_M, fieldToGeo, type FieldCalibration } from "./core";

const WGS84 = geodesic.Geodesic.WGS84;

/** Where field (x, y) lies according to GeographicLib's WGS84 direct geodesic (independent reference). */
function reference(cal: FieldCalibration, x: number, y: number) {
  if (x === 0 && y === 0) return { lat: cal.originLat, lon: cal.originLon };
  const azi = cal.bearingDeg + (Math.atan2(y, x) * 180) / Math.PI;
  const r = WGS84.Direct(cal.originLat, cal.originLon, azi, Math.hypot(x, y));
  return { lat: r.lat2!, lon: r.lon2! };
}

const angleDiff = (a: number, b: number) => Math.abs(((a - b + 540) % 360) - 180);
const metresBetween = (a: { lat: number; lon: number }, b: { lat: number; lon: number }) => WGS84.Inverse(a.lat, a.lon, b.lat, b.lon).s12!;

const cals: Array<[string, FieldCalibration]> = [
  ["equator", { originLat: 0.5, originLon: 10, bearingDeg: 0 }],
  ["Honolulu latitude", { originLat: 21.3, originLon: -157.85, bearingDeg: 333 }],
  ["Kansas latitude", { originLat: 39.1, originLon: -95.6, bearingDeg: 75 }],
  ["Anchorage latitude", { originLat: 61.2, originLon: -149.9, bearingDeg: 181 }],
  ["southern hemisphere", { originLat: -33.9, originLon: 151.2, bearingDeg: 92.5 }],
  ["across the antimeridian", { originLat: -17.7, originLon: 179.9995, bearingDeg: 45 }],
];
const football = DEFAULT_SIZE.american_football;
const corners = (cal: FieldCalibration, g = football): ReferencePoint[] =>
  CORNERS.map((c) => {
    const { x, y } = cornerXY(c, g);
    return { x, y, ...reference(cal, x, y) };
  });

describe("fitCalibration: known examples", () => {
  it("hand-computed: a field on the equator running due east", () => {
    // At the equator, WGS84 gives 111 319.4908 m per degree of longitude (a·π/180) and
    // 110 574.2727 m per degree of latitude (a(1−e²)·π/180). +y is clockwise of east, so it points south.
    const perLon = 111_319.4908;
    const perLat = 110_574.2727;
    const pts: ReferencePoint[] = [
      { x: 0, y: 0, lat: 0, lon: 0 },
      { x: FIELD_LENGTH_M, y: 0, lat: 0, lon: FIELD_LENGTH_M / perLon },
      { x: FIELD_LENGTH_M, y: FIELD_WIDTH_M, lat: -FIELD_WIDTH_M / perLat, lon: FIELD_LENGTH_M / perLon },
      { x: 0, y: FIELD_WIDTH_M, lat: -FIELD_WIDTH_M / perLat, lon: 0 },
    ];
    const fit = fitCalibration(pts);
    expect(angleDiff(fit.calibration.bearingDeg, 90)).toBeLessThan(0.001);
    expect(metresBetween({ lat: fit.calibration.originLat, lon: fit.calibration.originLon }, { lat: 0, lon: 0 })).toBeLessThan(0.01);
    expect(fit.maxResidualM).toBeLessThan(0.01);
  });

  for (const [name, cal] of cals) {
    it(`recovers origin and bearing from GeographicLib corners (${name})`, () => {
      const fit = fitCalibration(corners(cal));
      expect(metresBetween({ lat: fit.calibration.originLat, lon: fit.calibration.originLon }, reference(cal, 0, 0))).toBeLessThan(0.05);
      // 0.03° is 5.7 cm across a 110 m field.
      expect(angleDiff(fit.calibration.bearingDeg, cal.bearingDeg)).toBeLessThan(0.03);
      expect(fit.maxResidualM).toBeLessThan(0.05);
      expect(fit.scale).toBeCloseTo(1, 3);
      expect(fitQuality(fit)).toBe("consistent");
    });
  }

  it("works for a soccer pitch and a custom area", () => {
    const cal = cals[2]![1];
    for (const g of [DEFAULT_SIZE.soccer, { lengthM: 40, widthM: 25 }]) {
      const fit = fitCalibration(corners(cal, g));
      expect(angleDiff(fit.calibration.bearingDeg, cal.bearingDeg)).toBeLessThan(0.03);
      expect(fit.maxResidualM).toBeLessThan(0.05);
    }
  });

  it("puts the corners back where they were measured", () => {
    const cal = cals[1]![1];
    const fit = fitCalibration(corners(cal));
    const pos = cornerPositions(football, fit.calibration);
    for (const c of CORNERS) {
      const { x, y } = cornerXY(c, football);
      expect(metresBetween(pos[c], reference(cal, x, y))).toBeLessThan(0.05);
    }
  });
});

describe("fitCalibration: measurement error", () => {
  const cal = cals[2]![1];

  it("a shift common to every point moves the origin and leaves no residual", () => {
    // Every fix 2 m north: a constant bias, which only moves the field.
    const pts = corners(cal).map((p) => {
      const r = WGS84.Direct(p.lat, p.lon, 0, 2);
      return { ...p, lat: r.lat2!, lon: r.lon2! };
    });
    const fit = fitCalibration(pts);
    expect(fit.maxResidualM).toBeLessThan(0.05);
    expect(metresBetween({ lat: fit.calibration.originLat, lon: fit.calibration.originLon }, reference(cal, 0, 0))).toBeCloseTo(2, 1);
  });

  it("one corner 3 m off: the largest residual is that corner and the error is spread, not hidden", () => {
    const pts = corners(cal);
    const r = WGS84.Direct(pts[2]!.lat, pts[2]!.lon, 120, 3);
    pts[2] = { ...pts[2]!, lat: r.lat2!, lon: r.lon2! };
    const fit = fitCalibration(pts);
    expect(fit.residualsM.indexOf(fit.maxResidualM)).toBe(2);
    expect(fit.maxResidualM).toBeGreaterThan(1);
    expect(fit.maxResidualM).toBeLessThan(3);
    expect(fit.rmsM!).toBeGreaterThan(0.5);
    expect(fitQuality(fit)).toBe("consistent");
  });

  it("two corners swapped: large residuals flag the points for checking", () => {
    const pts = corners(cal);
    const b = pts[1]!;
    const d = pts[3]!;
    pts[1] = { ...b, lat: d.lat, lon: d.lon };
    pts[3] = { ...d, lat: b.lat, lon: b.lon };
    const fit = fitCalibration(pts);
    expect(fit.maxResidualM).toBeGreaterThan(20);
    expect(fitQuality(fit)).toBe("check_points");
  });

  it("a field measured too large shows as scale above 1", () => {
    const pts = corners(cal).map((p) => ({ ...p, ...reference(cal, p.x * 1.05, p.y * 1.05) }));
    const fit = fitCalibration(pts);
    expect(fit.scale).toBeCloseTo(1.05, 2);
  });

  it("coincident or collapsed measurements give no bearing; distinct ones still fit (#130)", () => {
    const pts = corners(cal);
    const coincident = [pts[0]!, { ...pts[1]!, lat: pts[0]!.lat, lon: pts[0]!.lon }];
    const c = fitCalibration(coincident);
    expect(c.scale).toBe(0);
    expect(c.spreadRatio).toBe(0);
    expect(bearingDefined(c)).toBe(false);
    expect(fitQuality(c)).toBe("no_bearing");
    const collapsed = pts.map((p, i) => ({ ...p, lat: pts[0]!.lat + i * 1e-7, lon: pts[0]!.lon - i * 1e-7 }));
    expect(fitQuality(fitCalibration(collapsed))).toBe("no_bearing");
    // A practice field half the size it was entered as still fits (shown by the scale check, not refused).
    const half = pts.map((p) => ({ ...p, ...reference(cal, p.x * 0.5, p.y * 0.5) }));
    const h = fitCalibration(half);
    expect(h.scale).toBeCloseTo(0.5, 2);
    expect(fitQuality(h)).not.toBe("no_bearing");
    expect(fitQuality(fitCalibration(pts.slice(0, 2)))).toBe("unchecked");
    expect(fitCalibration(pts).spreadRatio).toBeCloseTo(1, 3);
    expect(MIN_SPREAD_RATIO).toBe(0.1);
  });

  it("two points fit but cannot be checked", () => {
    const fit = fitCalibration(corners(cal).slice(0, 2));
    expect(angleDiff(fit.calibration.bearingDeg, cal.bearingDeg)).toBeLessThan(0.03);
    expect(fit.rmsM).toBeNull();
    expect(fitQuality(fit)).toBe("unchecked");
  });

  it("refuses too few or too close points", () => {
    const p = corners(cal);
    expect(() => fitCalibration(p.slice(0, 1))).toThrow(CalibrationError);
    const near = { ...p[0]!, x: 5, y: 0, ...fieldToGeo({ x: 5, y: 0 }, cal) };
    expect(() => fitCalibration([p[0]!, near])).toThrow(/10 m apart/);
    expect(() => fitCalibration([p[0]!, { ...p[1]!, lat: 95 }])).toThrow(CalibrationError);
  });
});

describe("field geometry", () => {
  it("accepts only the NFHS size for American football", () => {
    expect(sizeProblem("american_football", FIELD_LENGTH_M, FIELD_WIDTH_M)).toBeNull();
    expect(sizeProblem("american_football", 100, FIELD_WIDTH_M)).toMatch(/120/);
  });
  it("applies IFAB Law 1 limits to soccer", () => {
    expect(sizeProblem("soccer", 105, 68)).toBeNull();
    expect(sizeProblem("soccer", 89, 60)).toMatch(/length/);
    expect(sizeProblem("soccer", 100, 91)).toMatch(/width/);
    expect(sizeProblem("soccer", 90, 90)).toMatch(/longer/);
  });
  it("allows a custom rectangle either way round", () => {
    expect(sizeProblem("custom", 20, 40)).toBeNull();
    expect(sizeProblem("custom", 5, 40)).toMatch(/length/);
  });
  it("draws only American football on the coaching field", () => {
    expect(isDrawable("american_football")).toBe(true);
    expect(isDrawable("soccer")).toBe(false);
  });
});

describe("orientation", () => {
  it("names compass points", () => {
    expect(compassPoint(0)).toBe("N");
    expect(compassPoint(75)).toBe("ENE");
    expect(compassPoint(181)).toBe("S");
    expect(compassPoint(337.5)).toBe("NNW");
    expect(compassPoint(359)).toBe("N");
    expect(compassPoint(-90)).toBe("W");
  });
  it("folds a bearing to the field's axis", () => {
    expect(axisBearing(255)).toBe(75);
    expect(axisBearing(75)).toBe(75);
    expect(axisBearing(180)).toBe(0);
  });
});
