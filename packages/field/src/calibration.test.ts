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
  calibrationProblem,
  isDrawable,
  MAX_FIELD_LAT_DEG,
  referencePointsProblem,
  ROUND_TRIP_TOLERANCE_M,
  sizeProblem,
  type ReferencePoint,
} from "./calibration";
import { FIELD_LENGTH_M, FIELD_WIDTH_M, fieldToGeo, geoToField, type FieldCalibration } from "./core";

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

describe("#133 the projection's domain: preview and save refuse the same calibrations", () => {
  const FOOTBALL = DEFAULT_SIZE.american_football;
  const BIG = { lengthM: 300, widthM: 300 };

  it("the audit fixture: points near the south pole are refused before fitting, and the fitted origin itself is out of range", () => {
    const pts = [{ lat: -89.99999, lon: 0 }, { lat: -89.9999, lon: 0 }];
    expect(referencePointsProblem(pts)).toMatch(/latitude -89.99999°.*80° S to 80° N/);
    // What the unchecked fit gives: an origin beyond the pole, which calibrationProblem refuses independently.
    const fit = fitCalibration(pts.map((p, i) => ({ ...p, ...cornerXY(i ? "B" : "A", FOOTBALL) })));
    expect(Math.abs(fit.calibration.originLat) > 90 || calibrationProblem(fit.calibration, FOOTBALL) !== null).toBe(true);
    expect(calibrationProblem(fit.calibration, FOOTBALL)).not.toBeNull();
  });

  it("both poles are refused, as an origin and as a measured position", () => {
    for (const lat of [90, -90]) {
      expect(calibrationProblem({ originLat: lat, originLon: 0, bearingDeg: 0 }, FOOTBALL)).toMatch(/outside the latitudes/);
      expect(referencePointsProblem([{ lat, lon: 10 }])).not.toBeNull();
    }
    expect(calibrationProblem({ originLat: Number.NaN, originLon: 0, bearingDeg: 0 }, FOOTBALL)).toMatch(/not a valid position/);
  });

  it("nearby valid latitudes: inside the band is accepted; a rectangle reaching past it is refused, whichever corner does", () => {
    for (const lat of [MAX_FIELD_LAT_DEG, -MAX_FIELD_LAT_DEG, 79.9995, -79.9995]) {
      // Running toward the equator: every corner stays inside the band.
      const bearingDeg = lat > 0 ? 180 : 0;
      expect(calibrationProblem({ originLat: lat, originLon: 20, bearingDeg }, FOOTBALL), `${lat}`).toBeNull();
      // Running toward the pole: corner B leaves the band although the origin is inside it.
      expect(calibrationProblem({ originLat: lat, originLon: 20, bearingDeg: (bearingDeg + 180) % 360 }, FOOTBALL), `${lat}`).toMatch(/corner B/);
    }
    expect(calibrationProblem({ originLat: 80.0001, originLon: 20, bearingDeg: 180 }, FOOTBALL)).toMatch(/corner A/);
    expect(referencePointsProblem([{ lat: 79.9, lon: 1 }, { lat: -80, lon: 2 }])).toBeNull();
    expect(referencePointsProblem([{ lat: 79.9, lon: 1 }, { lat: 80.0001, lon: 2 }])).not.toBeNull();
  });

  it("a field crossing a pole is refused", () => {
    // Corners measured on both sides of the north pole: refused as measured, and the fit is refused too.
    const pts: ReferencePoint[] = [{ lat: 89.9995, lon: 0, ...cornerXY("A", FOOTBALL) }, { lat: 89.9995, lon: 180, ...cornerXY("B", FOOTBALL) }];
    expect(referencePointsProblem(pts)).not.toBeNull();
    let fitted: FieldCalibration | null = null;
    try {
      fitted = fitCalibration(pts).calibration;
    } catch (e) {
      expect(e).toBeInstanceOf(CalibrationError);
    }
    if (fitted) expect(calibrationProblem(fitted, FOOTBALL)).not.toBeNull();
    expect(calibrationProblem({ originLat: 89.9999, originLon: 0, bearingDeg: 0 }, FOOTBALL)).not.toBeNull();
  });

  it("a field across the antimeridian is accepted, with valid corners that round-trip", () => {
    for (const cal of [{ originLat: -16.8, originLon: 179.9995, bearingDeg: 90 }, { originLat: 65, originLon: -179.9995, bearingDeg: 270 }]) {
      expect(calibrationProblem(cal, FOOTBALL)).toBeNull();
      const lons = Object.values(cornerPositions(FOOTBALL, cal)).map((p) => p.lon);
      expect(lons.some((l) => l > 179) && lons.some((l) => l < -179)).toBe(true);
      for (const l of lons) expect(l >= -180 && l < 180).toBe(true);
    }
  });

  it("accepted rectangles have valid WGS84 corners that round-trip within the tolerance", () => {
    for (const lat of [-80, -61.2, -33.9, 0, 21.3, 39.1, 71.29, 78.2, 79.9]) {
      for (const bearingDeg of [0, 75, 181, 333]) {
        for (const g of [FOOTBALL, BIG]) {
          const cal = { originLat: lat, originLon: -179.95, bearingDeg };
          if (calibrationProblem(cal, g) !== null) {
            // Only rectangles reaching past the band are refused.
            expect(Object.values(cornerPositions(g, cal)).some((p) => Math.abs(p.lat) > MAX_FIELD_LAT_DEG)).toBe(true);
            continue;
          }
          for (const c of CORNERS) {
            const p = cornerPositions(g, cal)[c];
            expect(Math.abs(p.lat) <= MAX_FIELD_LAT_DEG && p.lon >= -180 && p.lon < 180).toBe(true);
            const back = geoToField(p, cal);
            expect(Math.hypot(back.x - cornerXY(c, g).x, back.y - cornerXY(c, g).y)).toBeLessThanOrEqual(ROUND_TRIP_TOLERANCE_M);
          }
        }
      }
    }
  });

  it("the documented accuracy at the edge of the band holds against GeographicLib (football 1 cm, 300 m area 10 cm)", () => {
    for (const lat of [80, -80]) {
      for (const bearingDeg of [0, 45, 90, 135, 180, 225, 270, 315]) {
        const cal = { originLat: lat, originLon: 179.99, bearingDeg };
        for (const [g, tol] of [[FOOTBALL, 0.01], [BIG, 0.1]] as const) {
          for (const c of CORNERS) {
            const { x, y } = cornerXY(c, g);
            const ref = reference(cal, x, y);
            const f = geoToField(ref, cal);
            expect(Math.hypot(f.x - x, f.y - y), `${lat} ${bearingDeg} ${c}`).toBeLessThan(tol);
          }
        }
      }
    }
  });
});
