/**
 * Field geometry and geographic ↔ field coordinate transforms.
 *
 * Field frame (DECISIONS.md D-006, docs/architecture.md §6.6):
 * - Units are metres (SI). Convert to yards only at the display edge.
 * - Origin is the back-left corner of the playing surface including end zones.
 * - +x runs along the length (0 → FIELD_LENGTH_M).
 * - +y runs across the width (0 → FIELD_WIDTH_M) and points 90° clockwise from +x
 *   when viewed from above. This matches SVG screen coordinates (y down).
 */

export const YARD_M = 0.9144;
/** American football, including both end zones: 120 yd. */
export const FIELD_LENGTH_M = 120 * YARD_M;
/** American football: 53⅓ yd (160 ft). */
export const FIELD_WIDTH_M = (160 / 3) * YARD_M;
export const END_ZONE_M = 10 * YARD_M;

/** Mean Earth radius (IUGG), metres. Used only by the haversine check. */
const EARTH_RADIUS_M = 6_371_008.8;
const DEG = Math.PI / 180;
/** WGS84 ellipsoid. */
const WGS84_A = 6_378_137;
const WGS84_F = 1 / 298.257223563;
const WGS84_E2 = WGS84_F * (2 - WGS84_F);

/**
 * Local radii of curvature of the WGS84 ellipsoid at latitude φ (radians):
 * meridian (north–south) M and prime vertical (east–west) N.
 */
function radii(lat: number): { m: number; n: number } {
  const w = 1 - WGS84_E2 * Math.sin(lat) ** 2;
  return { m: (WGS84_A * (1 - WGS84_E2)) / w ** 1.5, n: WGS84_A / Math.sqrt(w) };
}

/** A longitude (or difference) in degrees, wrapped to [−180, 180). */
export const wrapLon = (lon: number): number => ((((lon + 180) % 360) + 360) % 360) - 180;

export interface FieldCalibration {
  /** WGS84 position of the field-frame origin (back-left corner). */
  originLat: number;
  originLon: number;
  /** Direction of +x, degrees true (clockwise from north), [0, 360). */
  bearingDeg: number;
}

export interface FieldPoint {
  x: number;
  y: number;
}

export interface GeoPoint {
  lat: number;
  lon: number;
}

/**
 * WGS84 → field metres: a local tangent-plane approximation using the WGS84
 * radii of curvature at the field's mid-latitude, then a rotation by the field
 * bearing.
 *
 * Validated (P01-M04) against GeographicLib's WGS84 geodesics: field corners
 * and centre are recovered within 5 cm from the equator to 61° latitude.
 * Limitations: intended for field-scale distances (≲ 1 km); ignores altitude;
 * calibration itself (where the origin and bearing really are) is only as good
 * as the points it was taken from.
 */
export function geoToField(p: GeoPoint, cal: FieldCalibration): FieldPoint {
  const lat0 = cal.originLat * DEG;
  const { m, n } = radii(((p.lat + cal.originLat) / 2) * DEG);
  // Longitude difference wrapped to [−180, 180), so a field across the antimeridian works (P07-M03).
  const east = wrapLon(p.lon - cal.originLon) * DEG * Math.cos(lat0) * n;
  const north = (p.lat - cal.originLat) * DEG * m;
  const b = cal.bearingDeg * DEG;
  return {
    x: east * Math.sin(b) + north * Math.cos(b),
    y: east * Math.cos(b) - north * Math.sin(b),
  };
}

/** Field metres → WGS84. Inverse of {@link geoToField} (sub-millimetre round trip at field scale). */
export function fieldToGeo(p: FieldPoint, cal: FieldCalibration): GeoPoint {
  const b = cal.bearingDeg * DEG;
  const east = p.x * Math.sin(b) + p.y * Math.cos(b);
  const north = p.x * Math.cos(b) - p.y * Math.sin(b);
  const lat0 = cal.originLat * DEG;
  // The mid-latitude depends on the answer; two fixed-point steps converge far below a millimetre.
  let lat = cal.originLat;
  for (let i = 0; i < 2; i++) lat = cal.originLat + north / radii(((lat + cal.originLat) / 2) * DEG).m / DEG;
  const { n } = radii(((lat + cal.originLat) / 2) * DEG);
  return { lat, lon: wrapLon(cal.originLon + east / (n * Math.cos(lat0)) / DEG) };
}

/**
 * A heading in degrees true (clockwise from north, as devices report it) → the same
 * direction in the field frame: degrees clockwise from +x when the field is drawn
 * with x to the right and y down (P04-M01). Returns a value in [0, 360).
 */
export function headingToField(headingDeg: number, cal: Pick<FieldCalibration, "bearingDeg">): number {
  return (((headingDeg - cal.bearingDeg) % 360) + 360) % 360;
}

/** Great-circle distance in metres (haversine), used to validate the transform. */
export function haversineM(a: GeoPoint, b: GeoPoint): number {
  const dLat = (b.lat - a.lat) * DEG;
  const dLon = (b.lon - a.lon) * DEG;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * DEG) * Math.cos(b.lat * DEG) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_RADIUS_M * Math.asin(Math.min(1, Math.sqrt(h)));
}

export const metresToYards = (m: number): number => m / YARD_M;
/** m/s → miles per hour (display only). */
export const mpsToMph = (v: number): number => (v * 3600) / 1609.344;

/** True when the point lies on the playing surface (end zones included). */
export function isOnField(p: FieldPoint): boolean {
  return p.x >= 0 && p.x <= FIELD_LENGTH_M && p.y >= 0 && p.y <= FIELD_WIDTH_M;
}

/**
 * A fictional field location used ONLY for synthetic demonstrations and tests.
 * It is not a real school field. Real fields are calibrated per installation.
 */
export const SYNTHETIC_DEMO_FIELD: FieldCalibration = {
  originLat: 39.1,
  originLon: -95.6,
  bearingDeg: 75,
};
