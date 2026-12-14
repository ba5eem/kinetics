import { z } from "zod";

/**
 * Secure enrollment of devices into sessions (P07-M04, D-044, docs/enrollment.md): invitations shown as a
 * QR code and a short code, session codes whose joins a coach approves, consent records, and the tracking
 * disclosure a person reads on their device before it is enrolled. These are the API's shapes.
 */

/** Characters of every enrollment code: no 0/O, 1/I/L or other look-alikes. */
export const CODE_ALPHABET = "23456789ABCDEFGHJKMNPQRSTUVWXYZ";
/** An invitation code: 8 characters (about 39.6 bits), single-use, bound to one person. */
export const INVITE_CODE_LENGTH = 8;
/** A session code: 6 characters (about 29.7 bits); every join it starts waits for a coach's approval. */
export const SESSION_CODE_LENGTH = 6;

/** Lifetimes a coach can choose for a code, minutes. */
export const CODE_TTL_MINUTES = [5, 15, 60] as const;
/** A join request started with a session code waits this long for a coach's decision. */
export const REQUEST_TTL_MINUTES = 10;
/**
 * Audit #152: once approved, a join waits this long for its device to collect the credential. After that it
 * expires and the device registration kept for it is released, so the person can try again.
 */
export const COLLECT_TTL_MINUTES = 10;

/** Normalises what a person typed: upper case, without spaces or dashes. */
export const normalizeCode = (s: string) => s.toUpperCase().replace(/[\s-]/g, "");
/** Groups a code for reading aloud and typing: ABCD-EFGH, ABC-DEF. */
export const formatCode = (code: string) => {
  const c = normalizeCode(code);
  const half = Math.ceil(c.length / 2);
  return c.length > 4 ? `${c.slice(0, half)}-${c.slice(half)}` : c;
};
export const codeShapeOk = (s: string) => {
  const c = normalizeCode(s);
  return (c.length === INVITE_CODE_LENGTH || c.length === SESSION_CODE_LENGTH) && [...c].every((ch) => CODE_ALPHABET.includes(ch));
};

/**
 * What the person whose device is enrolled is told, on that device, before it is enrolled. A change to the
 * text needs a new version: the version a person acknowledged is stored with their device's registration.
 */
export const TRACKING_DISCLOSURE = {
  version: "2026-12-14",
  title: "What this device will share",
  items: [
    "While this session is running, this device sends its location (latitude, longitude, accuracy) and, if it measures them, speed, heading, heart rate and battery level to this organization's Kinetics server.",
    "Asking to join sends the coach the name or roster entry you choose and a short description of this device (for example \u201CiPhone \u00B7 Kinetics app\u201D) and what it can measure, so the coach can check the request. Location is shared only while recording, only during this session. It stops when the coach ends the session, when the coach removes this device, when its permission expires, or when you close the page or stop the app.",
    "The coaches and staff of this organization can see this data during and after the session. Kinetics shows no advertising, sells no data and sends no data to Cyclebyte.",
    "The organization decides how long the data is kept. Ask your coach or school to see, export or delete it.",
    "Kinetics measures movement for coaching. It is not a medical device and does not diagnose or predict injuries.",
  ],
} as const;

const name = (max: number) => z.string().trim().min(1).max(max);
const athleteId = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/);

export const createInviteSchema = z
  .object({
    kind: z.literal("invite"),
    ttlMinutes: z.literal(CODE_TTL_MINUTES).default(15),
    /** A season's roster athlete (practices and games of a season). */
    athleteId: athleteId.optional(),
    /** A named participant (sessions without a season): the name and marker shown on the field. */
    participant: z.object({ label: name(60), marker: name(3) }).strict().optional(),
  })
  .strict()
  .refine((b) => (b.athleteId === undefined) !== (b.participant === undefined), { message: "give either athleteId or participant" });

export const openSessionCodeSchema = z
  .object({
    kind: z.literal("session_code"),
    ttlMinutes: z.literal(CODE_TTL_MINUTES).default(15),
  })
  .strict();

export const createEnrollmentSchema = z.union([createInviteSchema, openSessionCodeSchema]);
export type CreateEnrollmentInput = z.input<typeof createEnrollmentSchema>;

export const CLIENT_KINDS = ["browser", "ios_app", "watch", "simulator", "other"] as const;
export type ClientKind = (typeof CLIENT_KINDS)[number];

/** What a device says about itself when it enrolls. Declared by the device, not verified. */
export const enrollingDeviceSchema = z
  .object({
    clientKind: z.enum(CLIENT_KINDS),
    /** A coarse description for the coach, e.g. "iPhone · Safari". No serial numbers or advertising ids. */
    clientLabel: name(60),
    capabilities: z
      .object({ position: z.boolean(), speed: z.boolean(), heading: z.boolean(), hr: z.boolean(), battery: z.boolean() })
      .strict(),
    expectedIntervalS: z.number().positive().max(3600),
  })
  .strict();

export const lookupCodeSchema = z.object({ code: z.string().trim().min(1).max(20) }).strict();

export const claimSchema = z
  .object({
    code: z.string().trim().min(1).max(20),
    /** The person confirmed that the invitation names them (invitations), or chose themselves (session codes). */
    identityConfirmed: z.literal(true),
    /** The disclosure version the person read on this device; it must be the current one. */
    disclosureVersion: z.string().min(1).max(20),
    disclosureAcknowledged: z.literal(true),
    /** Sessions without a season are adult developer tests: the participant confirms they are an adult testing on themselves. */
    adultSelfTest: z.boolean().default(false),
    /** Session codes for a season's session: the roster athlete the person chose. */
    athleteId: athleteId.optional(),
    /** Session codes for a session without a season: the name and marker the person gave. */
    participant: z.object({ label: name(60), marker: name(3) }).strict().optional(),
    device: enrollingDeviceSchema,
  })
  .strict();
export type ClaimInput = z.input<typeof claimSchema>;

export const pollSchema = z.object({ token: z.string().regex(/^kr_[A-Za-z0-9_-]{20,80}$/) }).strict();

export const CONSENT_GIVERS = ["athlete", "parent_guardian"] as const;
export const CONSENT_METHODS = ["paper_form", "in_person", "electronic", "synthetic"] as const;

export const recordConsentSchema = z
  .object({
    givenBy: z.enum(CONSENT_GIVERS),
    method: z.enum(CONSENT_METHODS),
    /** The date consent was given (YYYY-MM-DD). */
    givenOn: z.iso.date(),
    /**
     * The last day it covers, inclusive, as a UTC calendar date (audit #151): it covers until 24:00 UTC that day.
     * Null = until withdrawn.
     */
    expiresOn: z.iso.date().nullable().default(null),
    note: z.string().trim().min(1).max(300).nullable().default(null),
    /**
     * Audit #150: an athlete has at most one open consent record per period. A record whose period overlaps an
     * open one is refused (409 `consent_overlaps`, listing them) unless this is true: the overlapping records are
     * then marked superseded by the new one (kept as history; no longer current).
     */
    supersede: z.boolean().default(false),
  })
  .strict()
  .refine((c) => c.expiresOn === null || c.expiresOn >= c.givenOn, { message: "expires before it was given", path: ["expiresOn"] });
export type RecordConsentInput = z.input<typeof recordConsentSchema>;

/**
 * Audit #162: what `POST /v1/consents/:id/withdraw` withdraws. "athlete" (the default, audit #150): every open record
 * of the athlete, and their devices stop. "scheduled_record": only this record, which must not have taken effect yet
 * (a scheduled entry recorded in error); it backs no device permission, so no device is stopped.
 */
export const withdrawConsentSchema = z
  .object({ scope: z.enum(["athlete", "scheduled_record"]).default("athlete") })
  .strict();
export type WithdrawConsentInput = z.input<typeof withdrawConsentSchema>;

/** Audit #160: the codes or join requests of a session's enrollment history, newest first. */
export const enrollmentHistoryQuerySchema = z
  .object({
    list: z.enum(["codes", "requests"]),
    /** The `next` cursor of the previous page. */
    after: z.string().max(100).optional(),
    limit: z.coerce.number().int().min(1).max(200).default(50),
  })
  .strict();
/** Audit #160: how many historical (no longer actionable) entries a summary carries; older ones are paged. */
export const ENROLLMENT_HISTORY_PAGE = 50;

// ── Responses ───────────────────────────────────────────────────────────────

export interface ConsentRecord {
  id: string;
  athleteId: string | null;
  givenBy: "athlete" | "parent_guardian" | "participant";
  method: "paper_form" | "in_person" | "electronic" | "on_device" | "synthetic";
  givenOn: string;
  expiresOn: string | null;
  note: string | null;
  recordedBy: string;
  recordedAt: string;
  withdrawnAt: string | null;
  withdrawnBy: string | null;
  /** Audit #150: replaced on purpose by the newer, overlapping record `supersededBy`; history, never current. */
  supersededAt: string | null;
  supersededBy: string | null;
  synthetic: boolean;
  /** Not withdrawn or superseded, given on or before today and not expired (dates in UTC, audit #151). */
  current: boolean;
  /**
   * Audit #162: the record's state today (UTC dates). "scheduled": open, but its first day is still to come; "expired":
   * its last day has passed. Only "current" records let an athlete's devices be enrolled.
   */
  state: ConsentState;
  /** Audit #151: the instant the last covered day ends (24:00 UTC of `expiresOn`), or null when open-ended. */
  endsAt: string | null;
}

export type ConsentState = "current" | "scheduled" | "expired" | "withdrawn" | "superseded";

/** Audit #156: "expired" also covers codes left open when their session ended (`expiresAt` is then the end). */
export type EnrollmentStatus = "open" | "used" | "expired" | "revoked";

export interface Enrollment {
  id: string;
  kind: "invite" | "session_code";
  status: EnrollmentStatus;
  /** Invitations: who it is for. */
  athleteId: string | null;
  participantLabel: string | null;
  participantMarker: string | null;
  createdBy: string;
  createdAt: string;
  expiresAt: string;
  usedAt: string | null;
  revokedAt: string | null;
}

/** Returned once, when a code is created: the code itself is never stored. */
export interface CreatedEnrollment {
  enrollment: Enrollment;
  code: string;
  /** The path a QR code points to; the code is in the fragment, which browsers do not send to servers. */
  path: string;
}

export interface EnrollmentRequest {
  id: string;
  athleteId: string | null;
  label: string;
  marker: string;
  matchCode: string;
  clientKind: ClientKind;
  clientLabel: string;
  /**
   * "approved": the coach approved and the device has not collected its credential yet (audit #152: awaiting
   * collection until `collectBy`; the coach can cancel). "cancelled": cancelled by the coach, or because consent,
   * the roster or the session changed before collection. Terminal: denied, expired, collected, cancelled.
   */
  status: "pending" | "approved" | "denied" | "expired" | "collected" | "cancelled";
  createdAt: string;
  expiresAt: string;
  /** Approved joins: the device must collect its credential before this time. */
  collectBy: string | null;
}

/**
 * "upload_only" (audit #268): the session ended, but the credential still lets the device upload what it measured
 * before the end, until `credentialExpiresAt`; the coach can still remove the device, and withdrawal stops it.
 */
export type CredentialState = "active" | "upload_only" | "expired" | "revoked" | "none";

export interface DeviceRegistration {
  deviceId: string;
  athleteId: string;
  label: string;
  marker: string;
  method: "coach" | "invite" | "session_code";
  clientKind: ClientKind | null;
  clientLabel: string | null;
  disclosureVersion: string | null;
  disclosureAcknowledgedAt: string | null;
  identityConfirmedAt: string | null;
  consentId: string | null;
  approvedBy: string | null;
  enrolledAt: string;
  credential: CredentialState;
  credentialExpiresAt: string | null;
}

export interface EnrollmentRosterAthlete {
  athleteId: string;
  displayName: string;
  jersey: string | null;
  /** Coach view only (#159): to tell same-name, same-number athletes apart in requests. Never sent to a joining device. */
  schoolRef: string;
  positions: string[];
  synthetic: boolean;
  /** The current consent record (the one that lets a device be enrolled), or null. */
  consent: ConsentRecord | null;
  /** Audit #162: an open record that starts later (a renewal, or an entry dated in the future), or null. */
  scheduledConsent: ConsentRecord | null;
  /** Audit #162: without a current record, the latest expired or withdrawn one (what was on record), or null. */
  pastConsent: ConsentRecord | null;
  /** The athlete's device in this session that holds (or may still be given) a permission. */
  enrolledDeviceId: string | null;
  /**
   * Audit #154: the athlete's device in this session whose permission was removed or has expired. Inviting the
   * athlete again enrolls a replacement device under the same athlete: earlier samples stay with them, and the
   * replaced device never sends again.
   */
  removedDeviceId: string | null;
}

/** Audit #160: how much of a list's history a summary carries. */
export interface EnrollmentHistoryInfo {
  /** Historical entries in all (not counting active ones). */
  total: number;
  /** Cursor for `GET /v1/sessions/:id/enrollment/history`, or null when the summary holds them all. */
  next: string | null;
}

/** `GET /v1/sessions/:id/enrollment/history`. */
export interface EnrollmentHistoryPage<T> {
  items: T[];
  total: number;
  next: string | null;
}

export interface SessionEnrollmentView {
  sessionId: string;
  sessionName: string;
  synthetic: boolean;
  ended: boolean;
  /** "roster": a season's session (invite roster athletes); "participants": no season (adult developer tests or synthetic). */
  mode: "roster" | "participants";
  disclosureVersion: string;
  credentialHours: number;
  /**
   * Audit #160: every open code, then the newest ENROLLMENT_HISTORY_PAGE others (newest first). Once the session has
   * ended no code is open (audit #156).
   */
  enrollments: Enrollment[];
  /** Audit #160: every pending (unexpired) or approved join, then the newest ENROLLMENT_HISTORY_PAGE others. */
  requests: EnrollmentRequest[];
  history: { codes: EnrollmentHistoryInfo; requests: EnrollmentHistoryInfo };
  devices: DeviceRegistration[];
  roster: EnrollmentRosterAthlete[];
}

/** What a code opens, shown on the device before anything is shared. */
export interface CodeLookup {
  kind: "invite" | "session_code";
  organization: string;
  sessionName: string;
  teamName: string | null;
  synthetic: boolean;
  mode: "roster" | "participants";
  expiresAt: string;
  /** Invitations: the person it is for. */
  invitee: { label: string; marker: string } | null;
  /** Session codes for a season's session: who may choose to join (consent recorded, not yet enrolled). */
  choices: { athleteId: string; label: string; jersey: string | null }[];
  disclosure: typeof TRACKING_DISCLOSURE;
}

export interface ClaimedCredential {
  status: "enrolled";
  sessionId: string;
  sessionName: string;
  deviceId: string;
  label: string;
  marker: string;
  synthetic: boolean;
  credential: string;
  expiresAt: string;
}

export interface PendingClaim {
  status: "pending";
  requestId: string;
  token: string;
  matchCode: string;
  expiresAt: string;
}

export type PollResult =
  | ClaimedCredential
  | { status: "pending"; expiresAt: string; matchCode: string }
  /** Audit #156: `reason` "session_ended" when the join ended because the coach ended the session. */
  | { status: "denied" | "expired" | "collected" | "cancelled"; reason?: "session_ended" };
