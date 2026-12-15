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

/**
 * Formats a measured horizontal accuracy (metres) for an editable input box (#145).
 * Positive sub-decimetre readings keep their precision instead of rounding to "0.0",
 * which would fail positive-accuracy validation. Unknown or non-positive values stay blank.
 */
export function formatAccuracyInput(m: number | null): string {
  if (m === null || !Number.isFinite(m) || m <= 0) return "";
  if (m < 0.1) return String(Number(m.toPrecision(4)));
  return m.toFixed(1);
}

/** Parses an optional reported accuracy box (metres): blank → null, otherwise (0, 1000] (#145). */
export function parseAccuracyInput(text: string): { value: number | null } | { problem: string } {
  const t = text.trim();
  if (!t) return { value: null };
  const n = Number(t);
  if (!Number.isFinite(n) || !(n > 0 && n <= 1000)) {
    return { problem: "reported accuracy must be above 0 and at most 1,000 m, or blank" };
  }
  return { value: n };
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

/** A signed decimal number of degrees, with an optional trailing degree sign: "39.1", "-95.6", "+.5", "39.1°". */
const DECIMAL_RE = /^[+-]?(\d+(\.\d*)?|\.\d+)$/;
const RANGE: Record<"lat" | "lon" | "bearing", { name: string; ok: (v: number) => boolean; text: string }> = {
  lat: { name: "latitude", ok: (v) => Math.abs(v) <= 90, text: "−90 to 90" },
  lon: { name: "longitude", ok: (v) => Math.abs(v) <= 180, text: "−180 to 180" },
  bearing: { name: "bearing", ok: (v) => v >= 0 && v < 360, text: "0 to less than 360" },
};

/**
 * Reads one value typed into a latitude, longitude or bearing box (#140): decimal degrees only, the same rule for
 * every box and method. A decimal comma ("39,1") is refused with an explanation, never read as 391 or as a pair;
 * degrees–minutes–seconds, compass letters and exponents are refused.
 */
export function parseDegrees(text: string, axis: "lat" | "lon" | "bearing"): { value: number } | { problem: string } {
  const r = RANGE[axis];
  const t = text.trim().replace(/\s*°$/, "");
  if (!t) return { problem: `${r.name} is empty` };
  if (/^[+-]?\d+,\d+$/.test(t)) return { problem: `${r.name}: use a point for decimals (39.1, not 39,1); a comma separates latitude from longitude in a pasted pair` };
  if (!DECIMAL_RE.test(t)) return { problem: `${r.name}: decimal degrees, e.g. ${axis === "lon" ? "-95.60127" : axis === "lat" ? "39.10432" : "75"}` };
  const v = Number(t);
  if (!Number.isFinite(v) || !r.ok(v)) return { problem: `${r.name}: ${r.text} degrees` };
  return { value: v };
}

/**
 * A pasted "latitude, longitude" pair (#140), as phones and web maps copy it: "39.1, -95.6", "39.1 -95.6",
 * "39.1°, -95.6°". Returns null when the text is not a pair (a single value: paste it into the box as usual), or a
 * problem when it is a pair that cannot be read, so a malformed pair is never partly applied. "39,1" is ambiguous
 * (a decimal comma or a pair of whole degrees) and is refused.
 */
export function parseCoordinatePair(text: string): { lat: number; lon: number } | { problem: string } | null {
  const t = text.trim();
  if (!t) return null;
  if (/^[+-]?\d+,\d+$/.test(t)) return { problem: "“" + t + "” could be a decimal comma or a pair. Use a point for decimals, and “latitude, longitude” with a space after the comma for a pair." };
  const parts = t.split(/\s*[,;]\s*|\s+/).filter(Boolean);
  if (parts.length < 2) return null;
  if (parts.length !== 2) return { problem: "Not a latitude, longitude pair in decimal degrees (e.g. 39.10432, -95.60127). Nothing was pasted." };
  const lat = parseDegrees(parts[0]!, "lat");
  const lon = parseDegrees(parts[1]!, "lon");
  if ("problem" in lat) return { problem: `Pasted pair: ${lat.problem}. Nothing was pasted.` };
  if ("problem" in lon) return { problem: `Pasted pair: ${lon.problem}. Nothing was pasted.` };
  return { lat: lat.value, lon: lon.value };
}

/**
 * The length of the plan's scale bar (#144): the largest 1, 2 or 5 × 10ⁿ metres no longer than a quarter of the
 * drawing's width, so the bar and its label fit inside the plan for any supported field size.
 */
export function scaleBarMetres(drawingWidthM: number): number {
  const target = Math.max(drawingWidthM, 0) / 4;
  if (!(target > 0) || !Number.isFinite(target)) return 1;
  const p = 10 ** Math.floor(Math.log10(target));
  for (const m of [5, 2, 1]) if (m * p <= target) return m * p;
  return p;
}

/**
 * Pixel size of the corner key (#144): proportional to the field, inside `maxW` × `maxH` CSS pixels including the
 * label margin, whatever the length and width.
 */
export function cornerKeyBox(lengthM: number, widthM: number, maxW = 192, maxH = 160): { W: number; H: number; pad: number; width: number; height: number } {
  const pad = 18;
  const k = Math.min(160 / lengthM, 120 / widthM);
  const W = lengthM * k;
  const H = widthM * k;
  const s = Math.min(maxW / (W + 2 * pad), maxH / (H + 2 * pad));
  return { W, H, pad, width: (W + 2 * pad) * s, height: (H + 2 * pad) * s };
}

/**
 * Option text for each field a session can start on (#142): field and venue as separate, quoted parts, so names
 * containing " · " or "(synthetic)" cannot run together; any text still shared by two choices gets a stable
 * "choice n of m" suffix (by id). Keyed by field id.
 */
export function fieldChoiceLabels(fields: readonly { id: string; name: string; venueName: string; synthetic: boolean }[]): Map<string, string> {
  const base = new Map(fields.map((f) => [f.id, `“${f.name}” at “${f.venueName}”${f.synthetic ? " — synthetic venue" : ""}`]));
  const groups = new Map<string, string[]>();
  for (const [id, text] of base) groups.set(text.toLowerCase(), [...(groups.get(text.toLowerCase()) ?? []), id]);
  const out = new Map<string, string>();
  for (const [id, text] of base) {
    const same = [...groups.get(text.toLowerCase())!].sort();
    out.set(id, same.length > 1 ? `${text} (choice ${same.indexOf(id) + 1} of ${same.length})` : text);
  }
  return out;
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
