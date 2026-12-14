import type { AttendanceStatus, RosterEntry, SessionKind, SessionSheet } from "@kinetics/telemetry";
import { apiErrorText } from "./lab";

/** Screen helpers for teams, rosters and session records (P07-M02). Pure: unit-tested in teams.test.ts. */

export const KIND_LABEL: Record<SessionKind, string> = { practice: "Practice", game: "Game", other: "Session" };

/** Attendance statuses with a text label and a one-letter code, so status is never shown by colour alone. */
export const ATTENDANCE: { status: AttendanceStatus; label: string; code: string }[] = [
  { status: "present", label: "Present", code: "P" },
  { status: "late", label: "Late", code: "L" },
  { status: "excused", label: "Excused", code: "E" },
  { status: "absent", label: "Absent", code: "A" },
];

const ERRORS: Record<string, string> = {
  team_name_taken: "Your organization already has a team with this name.",
  season_name_taken: "This team already has a season with this name.",
  already_on_roster: "This school ID is already on this season's roster.",
  device_already_assigned: "Another athlete on this roster already wears this device.",
  roster_full: "The roster is full (120 athletes at most).",
  too_many_teams: "Your organization has the most teams allowed (50).",
  too_many_seasons: "This team has the most seasons allowed (40).",
  not_on_roster: "That athlete is not part of this session's record (or not on this season's roster).",
  substitutions_need_a_game: "Substitutions are recorded for games only.",
  session_has_no_season: "This session does not belong to a season, so it has no roster.",
  time_in_future: "That time is in the future.",
  season_not_found: "The season no longer exists.",
  team_not_found: "The team no longer exists.",
  field_not_found: "The field no longer exists.",
  field_not_calibrated: "This field is not calibrated yet.",
  field_kind_not_supported: "Sessions can use American football fields only, for now.",
  roster_changed: "Someone else changed this athlete's roster entry since you opened it. The latest is shown; review it and try again.",
  athlete_changed: "Someone else changed this athlete's shared record since you opened it. The latest is shown; review it and try again.",
  shared_name_change_needs_confirmation: "This name is shared with other rosters: confirm the rename to change it everywhere.",
  athlete_name_differs: "This school ID is already known under another name. Choose whether to keep that name or rename the athlete everywhere.",
  team_changed: "The team changed since you opened it. The latest is shown; review it and delete again if you still want to.",
  season_changed: "The season changed since you opened it. The latest is shown; review it and delete again if you still want to.",
};

/** Plain-language text for an API refusal on these screens. */
export function teamErrorText(status: number, json: unknown): string {
  const code = (json as { error?: string } | null)?.error;
  if (code && ERRORS[code]) return ERRORS[code];
  return apiErrorText(status, json);
}

/**
 * Positions as typed: codes are separated by commas or spaces; a slash belongs to a code (audit #117), so "WR/KR"
 * is one combined code and "WR, KR" two positions. A slash standing alone or at a code's edge is dropped
 * ("qb, p / kr" → ["QB", "P", "KR"]). Validation (length, count, repeats) is the API's.
 */
export function parsePositions(text: string): string[] {
  return text
    .split(/[,\s]+/)
    .map((p) => p.trim().replace(/^\/+|\/+$/g, "").toUpperCase())
    .filter(Boolean);
}

/** The positions field's text for stored codes: parsePositions(positionsText(ps)) gives `ps` back. */
export const positionsText = (ps: readonly string[]) => ps.join(", ");

/**
 * What to send for the positions field (audit #117): the stored list, untouched, when the field still shows it;
 * otherwise what the coach typed.
 */
export function positionsToSend(text: string, stored: readonly string[]): string[] {
  return text === positionsText(stored) ? [...stored] : parsePositions(text);
}

/** "S-1001" is a school identifier; anything shaped like an email address is refused before sending. */
export function schoolRefProblem(ref: string): string | null {
  const r = ref.trim();
  if (!r) return "Give the school ID.";
  if (r.includes("@")) return "Use the school's own ID, not an email address.";
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,31}$/.test(r)) return "School ID: 1–32 letters, digits, . _ or -, starting with a letter or digit.";
  return null;
}

/** How a roster athlete is named on screens: "#12 Name" or just the name. */
export const athleteName = (e: Pick<RosterEntry, "jersey" | "displayName">) => (e.jersey ? `#${e.jersey} ${e.displayName}` : e.displayName);

/**
 * Coach-facing labels that tell every athlete in `entries` apart (audit #114). Duplicate jersey numbers and names
 * are valid, so "#8 Synthetic Twin" may name two people. An athlete whose plain name (`athleteName`) is shared adds
 * their positions and the shortest tail of their school ID (at least 3 characters, the rest hidden: "ID …042") that
 * no one else in the group has; the full school ID is not repeated in these lists. Unique names stay as they are.
 * Keyed by athlete id. The same text is the option's accessible name.
 */
export function rosterLabels(entries: readonly Pick<RosterEntry, "athleteId" | "jersey" | "displayName" | "positions" | "schoolRef">[]): Map<string, string> {
  const out = new Map<string, string>();
  const groups = new Map<string, typeof entries[number][]>();
  for (const e of entries) {
    const k = athleteName(e).trim().toLowerCase().replace(/\s+/g, " ");
    groups.set(k, [...(groups.get(k) ?? []), e]);
  }
  for (const group of groups.values()) {
    if (group.length === 1) {
      out.set(group[0]!.athleteId, athleteName(group[0]!));
      continue;
    }
    const refs = group.map((e) => e.schoolRef.toUpperCase());
    group.forEach((e, i) => {
      const ref = refs[i]!;
      let n = Math.min(3, ref.length);
      while (n < ref.length && refs.some((r, j) => j !== i && r.endsWith(ref.slice(-n)))) n++;
      const unique = !refs.some((r, j) => j !== i && r.endsWith(ref.slice(-n)));
      const tail = n >= ref.length ? ref : `…${ref.slice(-n)}`;
      const parts = [e.positions.length ? positionsText(e.positions) : null, unique ? `ID ${tail}` : `${i + 1} of ${group.length}`].filter(Boolean);
      out.set(e.athleteId, `${athleteName(e)} (${parts.join(", ")})`);
    });
  }
  return out;
}

/** Counts for the attendance summary; "not recorded" counts the roster athletes with no record. */
export function attendanceSummary(sheet: Pick<SessionSheet, "roster" | "attendance">): Record<AttendanceStatus | "unrecorded", number> {
  const out = { present: 0, late: 0, excused: 0, absent: 0, unrecorded: 0 };
  for (const e of sheet.roster) {
    const s = sheet.attendance[e.athleteId];
    if (s) out[s]++;
    else out.unrecorded++;
  }
  return out;
}

/** Date input value (YYYY-MM-DD) for today in the browser's time zone. */
export function todayIso(d = new Date()): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

/** A season's dates, e.g. "2026-08-10 – 2026-11-20" or "from 2026-08-10". */
export const seasonDates = (s: { startsOn: string; endsOn: string | null }) => (s.endsOn ? `${s.startsOn} – ${s.endsOn}` : `from ${s.startsOn}`);
