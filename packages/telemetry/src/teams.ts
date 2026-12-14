import { z } from "zod";

/**
 * Teams, seasons, rosters and session records (P07-M02, DECISIONS.md D-042, docs/teams.md).
 *
 * An organization is the school or club. Athletes are identified by an identifier the school controls
 * (`schoolRef`), never by an email address. Until the owner authorizes real student data, teams and
 * athletes are synthetic only.
 */

const id = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/, "1–64 characters: letters, digits, _ or -");
const date = z.iso.date();

export const TEAM_LIMITS = {
  teams: 50,
  seasonsPerTeam: 40,
  rosterPerSeason: 120,
  notesPerSession: 500,
  substitutionsPerSession: 1000,
  syntheticFill: 60,
} as const;

/** Kinds of session: practices and games belong to a season; "other" is any other session (demos, tests). */
export const SESSION_KINDS = ["practice", "game", "other"] as const;
export type SessionKind = (typeof SESSION_KINDS)[number];

export const ATTENDANCE_STATUSES = ["present", "late", "excused", "absent"] as const;
export type AttendanceStatus = (typeof ATTENDANCE_STATUSES)[number];

/**
 * A school-controlled identifier: a student number or any code the school chooses. Letters, digits, `.`, `_`
 * and `-`; up to 32 characters. An `@` is never accepted, so an email address cannot be used.
 */
export const schoolRefSchema = z
  .string()
  .trim()
  .regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,31}$/, "1–32 characters: letters, digits, . _ or - (no email addresses)");

/** Jersey number: 1–3 digits. Null = not given. Duplicates are allowed; rules on numbers differ by sport and level. */
export const jerseySchema = z.string().trim().regex(/^[0-9]{1,3}$/, "1–3 digits").nullable();

/** Playing positions, e.g. ["WR", "KR"]: at most 4, each 1–8 characters, stored upper-case. */
export const positionsSchema = z
  .array(z.string().trim().min(1).max(8).regex(/^[A-Za-z0-9/+-]+$/, "letters, digits, / + or -").transform((p) => p.toUpperCase()))
  .max(4)
  .refine((ps) => new Set(ps).size === ps.length, "positions repeat");

export const createTeamSchema = z
  .object({
    name: z.string().trim().min(1).max(80),
    level: z.string().trim().min(1).max(30).nullable().default(null),
    /** Must be true until the owner authorizes real student data. */
    synthetic: z.literal(true),
  })
  .strict();
export type CreateTeamInput = z.input<typeof createTeamSchema>;

export const updateTeamSchema = z.object({ name: z.string().trim().min(1).max(80), level: z.string().trim().min(1).max(30).nullable() }).strict();

export const seasonSchema = z
  .object({ name: z.string().trim().min(1).max(40), startsOn: date, endsOn: date.nullable().default(null) })
  .strict()
  .refine((s) => s.endsOn === null || s.endsOn >= s.startsOn, { message: "the season ends before it starts", path: ["endsOn"] });
export type SeasonInput = z.input<typeof seasonSchema>;

export const addRosterSchema = z
  .object({
    schoolRef: schoolRefSchema,
    displayName: z.string().trim().min(1).max(60),
    jersey: jerseySchema.default(null),
    positions: positionsSchema.default([]),
    deviceId: id.nullable().default(null),
    /**
     * Audit #111: when the school ID already names an athlete whose display name differs, the request is refused
     * (409 `athlete_name_differs`, with the athlete as they are) unless this says what to do: "keep" adds them
     * with their current name; "rename" also changes their shared name, everywhere, to `displayName`
     * (`athleteVersion` must then be the version the coach was shown).
     */
    existing: z.enum(["keep", "rename"]).optional(),
    athleteVersion: z.number().int().min(1).optional(),
  })
  .strict();
export type AddRosterInput = z.input<typeof addRosterSchema>;

export const updateRosterSchema = z
  .object({
    /** Audit #109: the entry's version the edit starts from; a newer one is refused with 409 `roster_changed`. */
    version: z.number().int().min(1),
    /**
     * Audit #111: the athlete's display name is shared by every roster they are on. Omitted (or unchanged), it is
     * left alone. A different name is a deliberate rename everywhere and needs `athleteVersion`, the version of
     * the shared record the coach saw (409 `shared_name_change_needs_confirmation` or `athlete_changed` otherwise).
     */
    displayName: z.string().trim().min(1).max(60).optional(),
    athleteVersion: z.number().int().min(1).optional(),
    jersey: jerseySchema,
    positions: positionsSchema,
    deviceId: id.nullable(),
    status: z.enum(["active", "inactive"]),
  })
  .strict();
export type UpdateRosterInput = z.input<typeof updateRosterSchema>;

/** Audit #109: removing a roster entry names the version the coach saw. */
export const removeRosterQuerySchema = z.object({ version: z.coerce.number().int().min(1) }).strict();
/**
 * Audit #112: deleting a team or season names the revision the coach reviewed: it changes with the team's or
 * season's details, its seasons, roster entries, sessions and recorded attendance.
 */
export const deleteRevisionQuerySchema = z.object({ revision: z.string().regex(/^[0-9a-f]{16}$/) }).strict();

/** Adds synthetic athletes wearing phantom devices phantom-01… (the simulator's device ids). */
export const syntheticFillSchema = z.object({ count: z.number().int().min(1).max(TEAM_LIMITS.syntheticFill) }).strict();

export const attendanceSchema = z.object({ status: z.enum(ATTENDANCE_STATUSES).nullable() }).strict();

export const createNoteSchema = z.object({ athleteId: id.nullable().default(null), body: z.string().trim().min(1).max(500) }).strict();

export const createSubstitutionSchema = z
  .object({
    /** Moment on the session's data timeline (UTC), within the game (audit #113). Omitted: the server's receive time, only while the game runs. */
    t: z.iso.datetime({ offset: true }).optional(),
    inAthleteId: id.nullable().default(null),
    outAthleteId: id.nullable().default(null),
  })
  .strict()
  .refine((s) => s.inAthleteId !== null || s.outAthleteId !== null, { message: "name who came on, who went off, or both", path: ["inAthleteId"] })
  .refine((s) => s.inAthleteId === null || s.inAthleteId !== s.outAthleteId, { message: "an athlete cannot replace themselves", path: ["outAthleteId"] });

export interface Team {
  id: string;
  name: string;
  sport: string;
  level: string | null;
  synthetic: boolean;
  seasonCount: number;
  createdAt: string;
  updatedAt: string;
  /** Audit #112: changes whenever anything a deletion would remove changes; DELETE names it. */
  revision: string;
}

export interface Season {
  id: string;
  teamId: string;
  name: string;
  startsOn: string;
  endsOn: string | null;
  rosterCount: number;
  sessionCount: number;
  /** Audit #112: changes with the season, its roster, sessions and attendance; DELETE names it. */
  revision: string;
}

export interface TeamDetail {
  team: Team;
  seasons: Season[];
}

export interface RosterEntry {
  athleteId: string;
  schoolRef: string;
  displayName: string;
  jersey: string | null;
  positions: string[];
  deviceId: string | null;
  status: "active" | "inactive";
  synthetic: boolean;
  /** Audit #109: the entry's version; an update or removal names it. */
  version: number;
  /** Audit #111: the version of the athlete's shared record (display name); a rename names it. */
  athleteVersion: number;
  /** Audit #111: how many season rosters share this athlete's record (and so their display name). */
  rosters: number;
  /**
   * Only in a session sheet, where entries are the session's participants (audit #106): false when the athlete
   * is no longer on the season's roster (the jersey and positions are as they were in the session).
   */
  onRoster?: boolean;
  /** Only in a session sheet: added to the finished session's record by a coach after it ended. */
  late?: boolean;
}

export interface SeasonSession {
  id: string;
  name: string;
  kind: SessionKind;
  opponent: string | null;
  startedAt: string;
  endedAt: string | null;
  synthetic: boolean;
  /** Attendance recorded, by status; athletes without a record are not counted anywhere. */
  attendance: Record<AttendanceStatus, number>;
}

export interface SeasonDetail {
  team: Team;
  season: Season;
  roster: RosterEntry[];
  /** The newest practices and games (one page; audit #119). */
  sessions: SeasonSession[];
  /** Every practice and game of the season. */
  sessionsTotal: number;
  /** Cursor for GET /v1/seasons/:id/sessions?after= (null when `sessions` holds them all). */
  sessionsNext: string | null;
}

/** GET /v1/seasons/:id/sessions: a further page of a season's practices and games (audit #119). */
export interface SeasonSessionsPage {
  sessions: SeasonSession[];
  next: string | null;
  total: number;
}

export interface SessionNote {
  id: string;
  athleteId: string | null;
  body: string;
  author: string;
  createdAt: string;
}

export interface Substitution {
  id: string;
  t: string;
  inAthleteId: string | null;
  outAthleteId: string | null;
  author: string;
  createdAt: string;
}

export interface SheetDrill {
  label: string;
  start: string;
  /** Effective end, as the metrics windows use it; null only while the session runs and this drill is open (audit #123). */
  end: string | null;
  /** What ended it: an explicit drill end, the next drill's start, the session's end; null while open. */
  endedBy: "drill_end" | "next_drill" | "session_end" | null;
}

/** Everything recorded about one session of a season: the record a coach keeps (GET /v1/sessions/:id/sheet). */
export interface SessionSheet {
  session: { id: string; name: string; kind: SessionKind; opponent: string | null; startedAt: string; endedAt: string | null; synthetic: boolean };
  team: { id: string; name: string } | null;
  season: { id: string; name: string } | null;
  /**
   * The session's participants (audit #106): the season's roster while the session ran, kept when the roster
   * changes later. Attendance, notes and substitutions are about these athletes.
   */
  roster: RosterEntry[];
  /** A finished session only: athletes on the roster now who were not participants (joined later). Not counted anywhere. */
  notInSession: RosterEntry[];
  /** athleteId → status; athletes missing here have no record (not assumed present or absent). */
  attendance: Record<string, AttendanceStatus>;
  /** athleteId → device ids registered in this session for that athlete. */
  devices: Record<string, string[]>;
  notes: SessionNote[];
  substitutions: Substitution[];
  drills: SheetDrill[];
}

/** Audit #111: the athlete a school ID already names, returned for confirmation when the submitted name differs. */
export interface ExistingAthlete {
  athleteId: string;
  schoolRef: string;
  displayName: string;
  athleteVersion: number;
  rosters: number;
}
