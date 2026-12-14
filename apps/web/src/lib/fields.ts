import { TYPICAL_PHONE_ACCURACY_M, axisBearing, compassPoint, metresToYards } from "@kinetics/field";
import type { FieldCalibrationRecord, FieldKindValue, PointSource } from "@kinetics/telemetry";
import { apiErrorText } from "./lab";

/** Screen helpers for venues, fields and calibration (P07-M03). Pure: unit-tested in fields.test.ts. */

export const KIND_TEXT: Record<FieldKindValue, string> = {
  american_football: "American football",
  soccer: "Soccer",
  custom: "Custom area",
};

export const SOURCE_TEXT: Record<PointSource, string> = {
  surveyed: "Surveyed",
  walked: "Walked (GNSS on the corner)",
  map: "Read off a map",
  synthetic: "Synthetic (fictional)",
};

/** Size as a coach reads it: yards for American football, metres (and yards) otherwise. */
export function sizeText(kind: FieldKindValue, lengthM: number, widthM: number): string {
  if (kind === "american_football") return "120 × 53⅓ yd (with end zones)";
  return `${trim(lengthM)} × ${trim(widthM)} m (${Math.round(metresToYards(lengthM))} × ${Math.round(metresToYards(widthM))} yd)`;
}
const trim = (v: number) => (Math.round(v * 10) / 10).toString();

/** "75° (ENE)": the direction from corner A along the length. */
export const bearingText = (deg: number) => `${(Math.round(deg * 10) / 10).toFixed(1)}° (${compassPoint(deg)})`;

/** "Runs ENE–WSW": the field's axis, either way. */
export function axisText(deg: number): string {
  const a = axisBearing(deg);
  return `Runs ${compassPoint(a)}–${compassPoint(a + 180)}`;
}

/** Metres with a sensible precision: "0.04 m", "2.3 m", "14 m". */
export function metresText(m: number): string {
  if (m < 0.1) return `${m.toFixed(2)} m`;
  if (m < 10) return `${m.toFixed(1)} m`;
  return `${Math.round(m)} m`;
}

/** The verdict on a calibration, in words and a symbol, never colour alone. */
export function qualityText(c: Pick<FieldCalibrationRecord, "method" | "quality" | "points">): { symbol: string; label: string; detail: string } {
  if (c.method === "manual") {
    return { symbol: "○", label: "Entered by hand", detail: "Origin and bearing were typed in; nothing checks them. Calibrating from corners gives a check." };
  }
  if (c.quality === "no_bearing") {
    return {
      symbol: "✕",
      label: "Cannot fix the bearing",
      detail: "The measured corners are (almost) in the same place, so they cannot show which way the field points. This fit cannot be saved or used; measure each corner where it is.",
    };
  }
  if (c.quality === "unchecked") {
    return { symbol: "○", label: "Not checked", detail: "Two corners define the field but cannot check each other. Measure a third or fourth corner to check the fit." };
  }
  if (c.quality === "consistent") {
    return { symbol: "✓", label: "Consistent", detail: `Every corner fits within ${TYPICAL_PHONE_ACCURACY_M} m, the open-sky accuracy GPS.gov gives for a typical smartphone.` };
  }
  return {
    symbol: "!",
    label: "Check the corners",
    detail: `At least one corner is more than ${TYPICAL_PHONE_ACCURACY_M} m from where the others put it: a swapped or mistyped corner, or a poor fix. Measure it again.`,
  };
}

/** The scale check in words: how the measured spread compares with the field's real size. */
export function scaleText(scale: number | null): string | null {
  if (scale === null || !Number.isFinite(scale)) return null;
  // Far from 1 is not a size problem: the corners do not match the field's shape (often two swapped).
  if (scale < 0.5 || scale > 1.5) return "The measured corners do not match the field's shape: check which corner is which.";
  const pct = (scale - 1) * 100;
  if (Math.abs(pct) < 0.5) return "Measured size matches the field (within 0.5 %).";
  return `Measured corners are ${Math.abs(pct).toFixed(1)} % ${pct > 0 ? "further apart" : "closer together"} than the field's size.`;
}

/**
 * Reads a coordinate as typed or pasted: "39.1", "-95.6", "39.1°", or a pair "39.1, -95.6" (returns both).
 * Degrees–minutes–seconds are not read: decimal degrees only.
 */
export function parseCoordinate(text: string): { lat?: number; lon?: number; value?: number; problem?: string } {
  const t = text.trim().replace(/°/g, "");
  if (!t) return { problem: "empty" };
  const pair = t.split(/[,;\s]+/).filter(Boolean);
  if (pair.length === 2) {
    const [a, b] = pair.map(Number);
    if (Number.isFinite(a) && Number.isFinite(b) && Math.abs(a!) <= 90 && Math.abs(b!) <= 180) return { lat: a, lon: b };
    return { problem: "Not a latitude, longitude pair in decimal degrees." };
  }
  if (pair.length !== 1 || !/^[+-]?\d+(\.\d+)?$/.test(pair[0]!)) return { problem: "Use decimal degrees, e.g. 39.10432." };
  return { value: Number(pair[0]) };
}

export interface Fix {
  lat: number;
  lon: number;
  /** Reported horizontal accuracy, metres; null = not reported. */
  accuracyM: number | null;
}

/** Fixes for one corner further apart than this are not averaged: they cannot all be the same spot. */
export const MAX_FIX_SPREAD_M = 1000;

/** Longitude wrapped into [−180, 180). */
const wrapLon = (lon: number) => ((((lon + 180) % 360) + 360) % 360) - 180;

/**
 * Several GNSS fixes taken standing on one corner → one position: the mean (fine at a few metres), and the
 * median of the reported accuracies. The accuracy is not divided by √n: fixes seconds apart share most of their
 * error, so averaging them does not make the result that much better (stated, not assumed away).
 * Longitudes are averaged as offsets from the first fix, then wrapped, so fixes either side of the
 * antimeridian (±180°) average to a point beside them, not to 0° (#129). Fixes more than MAX_FIX_SPREAD_M
 * from their mean are ambiguous and give null (no position), never a point between them.
 */
export function averageFixes(fixes: Fix[]): Fix | null {
  if (!fixes.length) return null;
  const lon0 = fixes[0]!.lon;
  const local = fixes.map((f) => lon0 + wrapLon(f.lon - lon0));
  const lat = fixes.reduce((a, f) => a + f.lat, 0) / fixes.length;
  const meanLocal = local.reduce((a, l) => a + l, 0) / fixes.length;
  // Equirectangular distance from the mean: ample at the sub-kilometre scale of this check.
  const mPerDeg = 111_320;
  const cosLat = Math.cos((lat * Math.PI) / 180);
  for (let i = 0; i < fixes.length; i++) {
    const dx = (local[i]! - meanLocal) * mPerDeg * cosLat;
    const dy = (fixes[i]!.lat - lat) * mPerDeg;
    if (Math.hypot(dx, dy) > MAX_FIX_SPREAD_M) return null;
  }
  const lon = wrapLon(meanLocal);
  const acc = fixes.map((f) => f.accuracyM).filter((a): a is number => a !== null && a > 0).sort((a, b) => a - b);
  const accuracyM = acc.length ? (acc.length % 2 ? acc[(acc.length - 1) / 2]! : (acc[acc.length / 2 - 1]! + acc[acc.length / 2]!) / 2) : null;
  return { lat, lon, accuracyM };
}

const ERRORS: Record<string, string> = {
  venue_name_taken: "Your organization already has a venue with this name.",
  field_name_taken: "This venue already has a field with this name.",
  too_many_venues: "Your organization has the most venues allowed (100).",
  too_many_fields: "This venue has the most fields allowed (20).",
  synthetic_mismatch: "A synthetic (fictional) venue takes only synthetic positions, and a real venue never takes them.",
  calibration_failed: "These corners cannot define the field.",
  outside_projection_domain: "Kinetics maps fields between 80° S and 80° N only.",
  field_not_calibrated: "This field is not calibrated yet.",
  field_kind_not_supported: "Sessions can use American football fields only, for now.",
  field_not_found: "The field no longer exists.",
  venue_not_found: "The venue no longer exists.",
  calibration_changed: "This field was calibrated by someone else since you opened it. The calibration now stored is shown; your entries are kept. Check them against it and save again if yours should replace it.",
  venue_changed: "The venue changed since you opened it (a field was added, renamed or recalibrated). The latest is shown; review it and delete again if you still want to.",
};

/** Plain-language text for an API refusal on these screens. */
export function fieldErrorText(status: number, json: unknown): string {
  const j = json as { error?: string; message?: string } | null;
  if (j?.error && ERRORS[j.error]) return j.message ? `${ERRORS[j.error]} (${j.message})` : ERRORS[j.error]!;
  return apiErrorText(status, json);
}
