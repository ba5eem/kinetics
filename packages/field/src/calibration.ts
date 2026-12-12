/**
 * Field geometry and GPS-to-field calibration (P07-M03, D-043, docs/fields.md).
 *
 * A field is a rectangle in the field frame of {@link geoToField}: origin at one corner (A), +x along the
 * length, +y across it, 90° clockwise of +x seen from above. Calibration finds where that rectangle lies on
 * the Earth (the origin's WGS84 position and the bearing of +x) from reference points whose field position is
 * known and whose geographic position was measured: surveyed, walked with a GNSS receiver, or read off a map.
 *
 * The fit is the least-squares rigid transform (rotation + translation, no scale) between the points' field
 * coordinates and their positions in a local east–north plane: the 2-D case of the Kabsch–Umeyama solution,
 * written in closed form. Scale is not fitted (the field's size is known); the scale that would fit best is
 * reported only as a check, because a value far from 1 means a wrong corner or a wrong size.
 */

import { FIELD_LENGTH_M, FIELD_WIDTH_M, fieldToGeo, geoToField, type FieldCalibration, type GeoPoint } from "./core";

const DEG = Math.PI / 180;

/** Sports whose field the app knows. Only American football is drawn on the coaching field today. */
export const FIELD_KINDS = ["american_football", "soccer", "custom"] as const;
export type FieldKind = (typeof FIELD_KINDS)[number];

export interface FieldGeometry {
  kind: FieldKind;
  /** Along +x, metres. */
  lengthM: number;
  /** Along +y, metres. */
  widthM: number;
}

/**
 * Size rules per kind (metres).
 * - American football: fixed, 120 yd × 53⅓ yd including end zones (NFHS: 360 ft × 160 ft).
 * - Soccer: IFAB Law 1.3: touchline 90–120 m, goal line 45–90 m, touchline longer than goal line.
 * - Custom: any rectangle from 10 m to 300 m a side (practice areas, other sports).
 */
export const FIELD_SIZE_RULES: Record<FieldKind, { length: [number, number]; width: [number, number]; lengthLonger: boolean }> = {
  american_football: { length: [FIELD_LENGTH_M, FIELD_LENGTH_M], width: [FIELD_WIDTH_M, FIELD_WIDTH_M], lengthLonger: true },
  soccer: { length: [90, 120], width: [45, 90], lengthLonger: true },
  custom: { length: [10, 300], width: [10, 300], lengthLonger: false },
};

/** The standard size for a kind, used when a field is created without one. */
export const DEFAULT_SIZE: Record<FieldKind, { lengthM: number; widthM: number }> = {
  american_football: { lengthM: FIELD_LENGTH_M, widthM: FIELD_WIDTH_M },
  // Within IFAB Law 1.4 (international matches: 100–110 m × 64–75 m).
  soccer: { lengthM: 105, widthM: 68 },
  custom: { lengthM: 50, widthM: 30 },
};

/** Whether a session's coaching field can draw this field. Only American football so far. */
export const isDrawable = (kind: FieldKind): boolean => kind === "american_football";

/** Why a size is not allowed for a kind, or null when it is. */
export function sizeProblem(kind: FieldKind, lengthM: number, widthM: number): string | null {
  const r = FIELD_SIZE_RULES[kind];
  if (kind === "american_football") {
    return Math.abs(lengthM - FIELD_LENGTH_M) < 0.01 && Math.abs(widthM - FIELD_WIDTH_M) < 0.01 ? null : "an American football field is 120 × 53⅓ yd";
  }
  if (!Number.isFinite(lengthM) || lengthM < r.length[0] || lengthM > r.length[1]) return `length must be ${r.length[0]}–${r.length[1]} m`;
  if (!Number.isFinite(widthM) || widthM < r.width[0] || widthM > r.width[1]) return `width must be ${r.width[0]}–${r.width[1]} m`;
  if (r.lengthLonger && lengthM <= widthM) return "the length must be longer than the width";
  return null;
}

/** The four corners, named in order around the field. A is the field-frame origin. */
export const CORNERS = ["A", "B", "C", "D"] as const;
export type Corner = (typeof CORNERS)[number];

/** A corner's field position: A (0, 0), B (length, 0), C (length, width), D (0, width). */
export function cornerXY(c: Corner, g: Pick<FieldGeometry, "lengthM" | "widthM">): { x: number; y: number } {
  return { A: { x: 0, y: 0 }, B: { x: g.lengthM, y: 0 }, C: { x: g.lengthM, y: g.widthM }, D: { x: 0, y: g.widthM } }[c];
}

export interface ReferencePoint extends GeoPoint {
  /** Field position, metres. */
  x: number;
  y: number;
}

export interface CalibrationFit {
  calibration: FieldCalibration;
  /** Per point, in input order: distance between where the fit puts the measured position and the known field position, metres. */
  residualsM: number[];
  /** Root mean square of the residuals, metres. Null with two points (no redundancy: the residuals cannot reveal a bad point). */
  rmsM: number | null;
  maxResidualM: number;
  /** The scale that would fit best (measured spread ÷ known spread). Near 1 for good points; a check only, never applied. */
  scale: number;
  /** Spread of the known field positions: the largest distance between two of them, metres. */
  spanM: number;
}

/** The reasons a set of points cannot be fitted. */
export class CalibrationError extends Error {}

/** East–north offsets (metres) of points from a reference, with the same projection as {@link geoToField}. */
function toEastNorth(p: GeoPoint, ref: GeoPoint): { e: number; n: number } {
  const f = geoToField(p, { originLat: ref.lat, originLon: ref.lon, bearingDeg: 0 });
  // With bearing 0, +x is north and +y is east.
  return { e: f.y, n: f.x };
}

/**
 * Field (x, y) → east–north for bearing b: the inverse rotation of geoToField. Note the frame is mirrored
 * relative to east–north (+y is clockwise of +x), so this map has determinant −1.
 */
const fieldToEN = (x: number, y: number, s: number, c: number) => ({ e: x * s + y * c, n: x * c - y * s });

function fitOnce(points: ReferencePoint[], ref: GeoPoint): FieldCalibration {
  const q = points.map((p) => toEastNorth(p, ref));
  const k = points.length;
  const px = points.reduce((a, p) => a + p.x, 0) / k;
  const py = points.reduce((a, p) => a + p.y, 0) / k;
  const qe = q.reduce((a, v) => a + v.e, 0) / k;
  const qn = q.reduce((a, v) => a + v.n, 0) / k;
  // Maximise Σ q·M(b)p over centred points: sin b · S + cos b · C.
  let S = 0;
  let C = 0;
  points.forEach((p, i) => {
    const x = p.x - px;
    const y = p.y - py;
    const e = q[i]!.e - qe;
    const n = q[i]!.n - qn;
    S += e * x - n * y;
    C += e * y + n * x;
  });
  const b = Math.atan2(S, C);
  const m = fieldToEN(px, py, Math.sin(b), Math.cos(b));
  // Where the field origin lies, east–north of the reference.
  const oe = qe - m.e;
  const on = qn - m.n;
  // East–north → WGS84 with the same projection: a point at field (on, oe) for bearing 0 from the reference.
  const origin = fieldToGeo({ x: on, y: oe }, { originLat: ref.lat, originLon: ref.lon, bearingDeg: 0 });
  return { originLat: origin.lat, originLon: origin.lon, bearingDeg: (((b / DEG) % 360) + 360) % 360 };
}

/** The smallest spread of known positions that can define a bearing, metres. */
export const MIN_SPAN_M = 10;

/**
 * Fits a calibration to two or more reference points. Throws {@link CalibrationError} for fewer than two
 * points or when the known positions are closer together than {@link MIN_SPAN_M}.
 *
 * Accuracy: the fit itself is exact for exact inputs (tested against GeographicLib to under 5 cm); the result
 * is only as good as the measured positions. Averaging several fixes per corner and using all four corners
 * both help; with two points nothing checks a wrong one.
 */
export function fitCalibration(points: ReferencePoint[]): CalibrationFit {
  if (points.length < 2) throw new CalibrationError("at least two reference points are needed");
  let spanM = 0;
  for (const a of points) for (const b of points) spanM = Math.max(spanM, Math.hypot(a.x - b.x, a.y - b.y));
  if (spanM < MIN_SPAN_M) throw new CalibrationError(`reference points must be at least ${MIN_SPAN_M} m apart on the field`);
  for (const p of points) {
    if (!(Math.abs(p.lat) <= 90 && Math.abs(p.lon) <= 180)) throw new CalibrationError("a reference point is not a valid position");
  }
  // First pass around the first point, second around the fitted origin: the projection then matches geoToField's exactly.
  const first = fitOnce(points, points[0]!);
  const calibration = fitOnce(points, { lat: first.originLat, lon: first.originLon });

  const residualsM = points.map((p) => {
    const f = geoToField(p, calibration);
    return Math.hypot(f.x - p.x, f.y - p.y);
  });
  const k = points.length;
  const rmsM = k > 2 ? Math.sqrt(residualsM.reduce((a, r) => a + r * r, 0) / k) : null;

  // Scale check: centred measured spread over centred known spread, along the fitted rotation.
  const fitted = points.map((p) => geoToField(p, calibration));
  const cx = points.reduce((a, p) => a + p.x, 0) / k;
  const cy = points.reduce((a, p) => a + p.y, 0) / k;
  const fx = fitted.reduce((a, p) => a + p.x, 0) / k;
  const fy = fitted.reduce((a, p) => a + p.y, 0) / k;
  let num = 0;
  let den = 0;
  points.forEach((p, i) => {
    num += (fitted[i]!.x - fx) * (p.x - cx) + (fitted[i]!.y - fy) * (p.y - cy);
    den += (p.x - cx) ** 2 + (p.y - cy) ** 2;
  });

  return { calibration, residualsM, rmsM, maxResidualM: Math.max(...residualsM), scale: num / den, spanM };
}

/**
 * Open-sky accuracy GPS.gov gives for a typical smartphone: within 4.9 m (16 ft). Residuals above it suggest a
 * wrong corner, a mistyped coordinate or a poor fix, not ordinary GNSS error.
 */
export const TYPICAL_PHONE_ACCURACY_M = 4.9;

export type FitQuality = "unchecked" | "consistent" | "check_points";

/** Whether the residuals are within typical phone accuracy. Two points cannot be checked. */
export function fitQuality(fit: Pick<CalibrationFit, "rmsM" | "maxResidualM">): FitQuality {
  if (fit.rmsM === null) return "unchecked";
  return fit.maxResidualM <= TYPICAL_PHONE_ACCURACY_M ? "consistent" : "check_points";
}

const WINDS = ["N", "NNE", "NE", "ENE", "E", "ESE", "SE", "SSE", "S", "SSW", "SW", "WSW", "W", "WNW", "NW", "NNW"] as const;

/** The 16-point compass name of a bearing in degrees true. */
export function compassPoint(bearingDeg: number): (typeof WINDS)[number] {
  const b = ((bearingDeg % 360) + 360) % 360;
  return WINDS[Math.round(b / 22.5) % 16]!;
}

/** The bearing of the field's length as a line, folded to [0, 180): a field running 75° also runs 255°. */
export const axisBearing = (bearingDeg: number): number => (((bearingDeg % 180) + 180) % 180);

/** Where each corner of a calibrated field lies (WGS84). */
export function cornerPositions(g: Pick<FieldGeometry, "lengthM" | "widthM">, cal: FieldCalibration): Record<Corner, GeoPoint> {
  return Object.fromEntries(CORNERS.map((c) => [c, fieldToGeo(cornerXY(c, g), cal)])) as Record<Corner, GeoPoint>;
}
