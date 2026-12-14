import { z } from "zod";

/**
 * Venues, fields and GPS-to-field calibration (P07-M03, D-043, docs/fields.md). Geometry rules and the fit
 * itself live in @kinetics/field; these are the API's shapes.
 */

export const FIELD_KIND_VALUES = ["american_football", "soccer", "custom"] as const;
export const POINT_SOURCES = ["surveyed", "walked", "map", "synthetic"] as const;
export const CORNER_VALUES = ["A", "B", "C", "D"] as const;

export const FIELD_LIMITS = { venues: 100, fieldsPerVenue: 20 } as const;

const name = (max: number) => z.string().trim().min(1).max(max);

export const createVenueSchema = z
  .object({
    name: name(80),
    notes: z.string().trim().min(1).max(300).nullable().default(null),
    synthetic: z.boolean(),
  })
  .strict();
export const updateVenueSchema = z.object({ name: name(80), notes: z.string().trim().min(1).max(300).nullable().default(null) }).strict();

export const createFieldSchema = z
  .object({
    name: name(60),
    kind: z.enum(FIELD_KIND_VALUES),
    /** Metres. Omitted: the kind's standard size. Ignored for American football (always 120 × 53⅓ yd). */
    lengthM: z.number().optional(),
    widthM: z.number().optional(),
  })
  .strict();
export const updateFieldSchema = z.object({ name: name(60) }).strict();

const lat = z.number().min(-90).max(90);
const lon = z.number().min(-180).max(180);

export const referencePointSchema = z
  .object({
    corner: z.enum(CORNER_VALUES),
    lat,
    lon,
    source: z.enum(POINT_SOURCES),
    /** Horizontal accuracy the source reported, metres. Null = not reported. */
    accuracyM: z.number().positive().max(1000).nullable().default(null),
  })
  .strict();

export const calibrateFieldSchema = z.discriminatedUnion("method", [
  z
    .object({
      method: z.literal("corners"),
      points: z
        .array(referencePointSchema)
        .min(2)
        .max(4)
        .refine((ps) => new Set(ps.map((p) => p.corner)).size === ps.length, { message: "each corner at most once" }),
      /** True: return the fit without saving it. */
      dryRun: z.boolean().default(false),
      /** Audit #131: the calibration revision the coach started from (0 = not calibrated); required to save. */
      expectedRevision: z.number().int().min(0).optional(),
    })
    .strict(),
  z
    .object({
      method: z.literal("manual"),
      originLat: lat,
      originLon: lon,
      bearingDeg: z.number().min(0).lt(360),
      source: z.enum(POINT_SOURCES),
      dryRun: z.boolean().default(false),
      expectedRevision: z.number().int().min(0).optional(),
    })
    .strict(),
]);
export type CalibrateFieldInput = z.input<typeof calibrateFieldSchema>;

export type FieldKindValue = (typeof FIELD_KIND_VALUES)[number];
export type PointSource = (typeof POINT_SOURCES)[number];

export interface FieldReferencePoint {
  corner: (typeof CORNER_VALUES)[number];
  lat: number;
  lon: number;
  source: PointSource;
  accuracyM: number | null;
  /** Metres between the measured position, placed by the fit, and the corner. */
  residualM: number;
}

export interface FieldCalibrationRecord {
  method: "corners" | "manual";
  originLat: number;
  originLon: number;
  bearingDeg: number;
  /** Corners only; null with two points or for a manual calibration. */
  rmsM: number | null;
  maxResidualM: number | null;
  scale: number | null;
  /**
   * consistent: every residual within typical phone accuracy (4.9 m); check_points: one is not; unchecked: nothing to check;
   * no_bearing: the measured positions are (almost) in one place and cannot determine the bearing (preview only, never usable).
   */
  quality: "consistent" | "check_points" | "unchecked" | "no_bearing";
  manualSource: PointSource | null;
  points: FieldReferencePoint[];
  calibratedAt: string;
}

export interface VenueField {
  id: string;
  venueId: string;
  name: string;
  kind: FieldKindValue;
  lengthM: number;
  widthM: number;
  /** Whether sessions can use it: calibrated, and a kind the coaching field draws (American football so far). */
  usableForSessions: boolean;
  calibration: FieldCalibrationRecord | null;
  /**
   * Audit #131, #132: 0 while not calibrated, one more with each saved calibration. Saving a calibration and
   * deleting the field name the revision the coach saw (409 `calibration_changed` otherwise).
   */
  calibrationRevision: number;
  sessionCount: number;
}

export interface Venue {
  id: string;
  name: string;
  notes: string | null;
  synthetic: boolean;
  fields: VenueField[];
  createdAt: string;
  updatedAt: string;
  /** Audit #132: changes when its fields or their calibrations change; deleting the venue names it. */
  revision: string;
}

/** Audit #132: deleting a venue names the revision reviewed; deleting a field, the calibration revision. */
export const deleteVenueQuerySchema = z.object({ revision: z.string().regex(/^[0-9a-f]{16}$/) }).strict();
export const deleteFieldQuerySchema = z.object({ revision: z.coerce.number().int().min(0) }).strict();

/** A calibrated field a session can start on, for pickers. */
export interface FieldChoice {
  id: string;
  name: string;
  venueId: string;
  venueName: string;
  synthetic: boolean;
}
