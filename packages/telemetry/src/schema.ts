import { z } from "zod";

/** Identifier of the telemetry wire format. Bump on breaking changes. */
export const TELEMETRY_SCHEMA_ID = "kinetics.telemetry/1";

/** Maximum samples accepted in one request (one device). */
export const MAX_SAMPLES_PER_BATCH = 500;

const id = z
  .string()
  .regex(/^[A-Za-z0-9_-]{1,64}$/, "1–64 characters: letters, digits, _ or -");

/**
 * A measurement that may be unknown. Unknown is `null` (or omitted, which is
 * normalised to `null`) — never 0. See DECISIONS.md D-008.
 */
const measured = (schema: z.ZodNumber) => schema.nullable().default(null);

export const sampleSchema = z
  .object({
    /** Per-device monotonic sequence number; dedupe key with session + device. */
    seq: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
    /** Device-measured time, UTC, ISO 8601 with offset. */
    t: z.iso.datetime({ offset: true }),
    /** WGS84 degrees. */
    lat: measured(z.number().min(-90).max(90)),
    lon: measured(z.number().min(-180).max(180)),
    /**
     * Local field-frame position in metres, for devices that position themselves
     * on the field directly (e.g. phantoms, local positioning systems). A sample
     * carries geographic OR local coordinates, never both.
     */
    x: measured(z.number().min(-1000).max(1000)),
    y: measured(z.number().min(-1000).max(1000)),
    /** Horizontal accuracy radius reported by the device, metres. */
    hAcc: measured(z.number().nonnegative().max(100_000)),
    /** Ground speed, m/s. */
    speed: measured(z.number().nonnegative().max(100)),
    speedAcc: measured(z.number().nonnegative().max(100)),
    /** Course over ground, degrees true [0, 360). */
    heading: measured(z.number().min(0).lt(360)),
    headingAcc: measured(z.number().nonnegative().max(360)),
    /** Heart rate, beats per minute. */
    hr: measured(z.number().min(20).max(260)),
    /** Battery level, 0–1. */
    battery: measured(z.number().min(0).max(1)),
    /** Which sensor produced each measurement (provenance). */
    source: z
      .object({
        position: z.string().max(64).nullable().default(null),
        hr: z.string().max(64).nullable().default(null),
      })
      .strict()
      .default({ position: null, hr: null }),
    /** True when produced by a phantom (simulated) device. */
    synthetic: z.boolean(),
  })
  .strict()
  .refine((s) => (s.lat === null) === (s.lon === null), {
    message: "lat and lon must both be present or both be null",
    path: ["lat"],
  })
  .refine((s) => (s.x === null) === (s.y === null), {
    message: "x and y must both be present or both be null",
    path: ["x"],
  })
  .refine((s) => s.lat === null || s.x === null, {
    message: "send geographic (lat/lon) or local (x/y) coordinates, not both",
    path: ["x"],
  });

export const telemetryBatchSchema = z
  .object({
    schema: z.literal(TELEMETRY_SCHEMA_ID),
    sessionId: id,
    deviceId: id,
    samples: z.array(sampleSchema).min(1).max(MAX_SAMPLES_PER_BATCH),
  })
  .strict();

export type TelemetrySample = z.output<typeof sampleSchema>;
export type TelemetrySampleInput = z.input<typeof sampleSchema>;
export type TelemetryBatch = z.output<typeof telemetryBatchSchema>;
export type TelemetryBatchInput = z.input<typeof telemetryBatchSchema>;

/** What a device can ever provide — distinguishes "not reported" from "not capable". */
export const capabilitiesSchema = z
  .object({
    position: z.boolean(),
    speed: z.boolean(),
    heading: z.boolean(),
    hr: z.boolean(),
    battery: z.boolean(),
  })
  .strict();

export const fieldCalibrationSchema = z
  .object({
    originLat: z.number().min(-90).max(90),
    originLon: z.number().min(-180).max(180),
    bearingDeg: z.number().min(0).lt(360),
  })
  .strict();

/**
 * Why a session exists. Until P07 security work is approved, the only real
 * (non-synthetic) sessions allowed are an adult developer's own tests.
 */
export const SESSION_PURPOSES = ["synthetic_demo", "developer_test"] as const;

export const createSessionSchema = z
  .object({
    name: z.string().trim().min(1).max(120),
    synthetic: z.boolean(),
    /** Where the field is. Give this or fieldId (P07-M03), not both. */
    field: fieldCalibrationSchema.optional(),
    /** A calibrated field of one of the organization's venues (P07-M03): its calibration is copied into the session. */
    fieldId: id.optional(),
    purpose: z.enum(SESSION_PURPOSES).default("synthetic_demo"),
    /** Required for a developer test: the tracked person is the adult developer, on themselves, non-contact. */
    adultDeveloperConsent: z.literal(true).optional(),
    /** P07-M02: a practice or game of a season, or another session. */
    kind: z.enum(["practice", "game", "other"]).default("other"),
    seasonId: id.nullable().default(null),
    /** A game's opponent. Null = not given. */
    opponent: z.string().trim().min(1).max(80).nullable().default(null),
  })
  .strict()
  .refine((s) => (s.field === undefined) !== (s.fieldId === undefined), { message: "give field or fieldId, not both", path: ["field"] })
  .refine((s) => s.opponent === null || s.kind === "game", { message: "only a game has an opponent", path: ["opponent"] })
  .refine((s) => s.seasonId === null || s.kind !== "other", { message: "a season's session is a practice or a game", path: ["kind"] })
  // Audit #118: a new practice or game belongs to a season (D-042). Sessions detached later by a team or season
  // deletion keep their kind; that is a stored state, not something a request can create.
  .refine((s) => s.kind === "other" || s.seasonId !== null, { message: "a practice or game needs a season", path: ["seasonId"] })
  .refine((s) => s.synthetic === (s.purpose === "synthetic_demo"), {
    message: "synthetic sessions have purpose synthetic_demo; real sessions must be developer_test (no athlete data before P07)",
    path: ["purpose"],
  })
  .refine((s) => s.purpose !== "developer_test" || s.adultDeveloperConsent === true, {
    message: "a developer test requires adultDeveloperConsent: true (adult developer testing on themselves only)",
    path: ["adultDeveloperConsent"],
  });
export type CreateSessionInput = z.input<typeof createSessionSchema>;
export type CreateSession = z.output<typeof createSessionSchema>;

export const registerDeviceSchema = z
  .object({
    deviceId: id,
    /** Opaque athlete identifier, unique within the session (no personal data). */
    athleteId: id,
    athleteLabel: z.string().trim().min(1).max(80),
    /** Short marker drawn on the field, e.g. a jersey number (1–3 characters). */
    marker: z.string().trim().min(1).max(3),
    /** Team or unit the athlete belongs to in this session, e.g. "Offense" or a team name (P04-M01). Null = not given. */
    team: z.string().trim().min(1).max(40).nullable().default(null),
    /** Playing position, e.g. "QB" (P04-M01). Null = not given. */
    playingPosition: z.string().trim().min(1).max(8).nullable().default(null),
    capabilities: capabilitiesSchema,
    /** Expected seconds between transmissions; drives stale/offline detection. */
    expectedIntervalS: z.number().positive().max(3600),
    synthetic: z.boolean(),
  })
  .strict();
export type RegisterDeviceInput = z.input<typeof registerDeviceSchema>;
export type RegisterDevice = z.output<typeof registerDeviceSchema>;

/** Kinds of session event (P04-M01): a moment a coach marks, and drills starting and ending. */
export const SESSION_EVENT_KINDS = ["mark", "drill_start", "drill_end"] as const;

export const createSessionEventSchema = z
  .object({
    kind: z.enum(SESSION_EVENT_KINDS),
    /**
     * The moment on the session's data timeline (device time, UTC) the event refers to.
     * Omitted: the server's receive time.
     */
    t: z.iso.datetime({ offset: true }).optional(),
    /** Required for drill_start (the drill's name); optional otherwise. */
    label: z.string().trim().min(1).max(80).nullable().default(null),
    /** The athlete's device a mark is about, if any. */
    deviceId: id.nullable().default(null),
    source: z.enum(["coach", "simulator"]).default("coach"),
  })
  .strict()
  .refine((e) => e.kind !== "drill_start" || e.label !== null, { message: "a drill needs a name", path: ["label"] })
  .refine((e) => e.kind === "mark" || e.deviceId === null, { message: "only a mark can name an athlete", path: ["deviceId"] });
export type CreateSessionEventInput = z.input<typeof createSessionEventSchema>;
export type CreateSessionEvent = z.output<typeof createSessionEventSchema>;
