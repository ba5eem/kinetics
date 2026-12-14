"use server";

import { SYNTHETIC_DEMO_FIELD } from "@kinetics/field";
import type {
  AddRosterInput,
  AttendanceStatus,
  RosterEntry,
  Season,
  SessionNote,
  SessionSummary,
  Substitution,
  Team,
  UpdateRosterInput,
} from "@kinetics/telemetry";
import { callApi } from "@/lib/coach-api";
import { teamErrorText } from "@/lib/teams";

/**
 * Team, season, roster and session-record changes (P07-M02). They run on the web server with the
 * caller's own sign-in cookie; the API checks role and organization and validates every payload.
 */

/**
 * A refusal carries the API's error code and, for a conflict (audit #109–#112), what is stored now, so the screen
 * can keep the coach's draft and show what changed.
 */
export type TeamResult<T> = { ok: true; data: T } | { ok: false; error: string; code?: string; current?: unknown };

const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const NUM_RE = /^[0-9]{1,18}$/;
const REV_RE = /^[0-9a-f]{16}$/;
const bad = <T,>(): TeamResult<T> => ({ ok: false, error: "Invalid id." });

async function send<T>(method: "POST" | "PUT" | "DELETE", path: string, body?: unknown): Promise<TeamResult<T>> {
  const res = await callApi(method, path, body);
  if (!(res instanceof Response)) return { ok: false, error: res.error };
  const text = await res.text();
  const json = text ? (JSON.parse(text) as unknown) : null;
  if (!res.ok) {
    const j = json as { error?: string; current?: unknown } | null;
    return { ok: false, error: teamErrorText(res.status, json), ...(j?.error ? { code: j.error } : {}), ...(j?.current !== undefined ? { current: j.current } : {}) };
  }
  return { ok: true, data: json as T };
}

export async function createTeam(name: string, level: string | null): Promise<TeamResult<Team>> {
  return send("POST", "/v1/teams", { name, level: level?.trim() ? level.trim() : null, synthetic: true });
}

export async function updateTeam(id: string, name: string, level: string | null): Promise<TeamResult<Team>> {
  if (!ID_RE.test(id)) return bad();
  return send("PUT", `/v1/teams/${id}`, { name, level: level?.trim() ? level.trim() : null });
}

/** Deletes the team as reviewed: `revision` is the one shown (audit #112); a changed team answers `team_changed`. */
export async function deleteTeam(id: string, revision: string): Promise<TeamResult<null>> {
  if (!ID_RE.test(id) || !REV_RE.test(revision)) return bad();
  return send("DELETE", `/v1/teams/${id}?revision=${revision}`);
}

export async function createSeason(teamId: string, s: { name: string; startsOn: string; endsOn: string | null }): Promise<TeamResult<Season>> {
  if (!ID_RE.test(teamId)) return bad();
  return send("POST", `/v1/teams/${teamId}/seasons`, s);
}

/** Deletes the season as reviewed: `revision` is the one shown (audit #112); a changed season answers `season_changed`. */
export async function deleteSeason(id: string, revision: string): Promise<TeamResult<null>> {
  if (!ID_RE.test(id) || !REV_RE.test(revision)) return bad();
  return send("DELETE", `/v1/seasons/${id}?revision=${revision}`);
}

export async function addToRoster(seasonId: string, e: AddRosterInput): Promise<TeamResult<RosterEntry>> {
  if (!ID_RE.test(seasonId)) return bad();
  return send("POST", `/v1/seasons/${seasonId}/roster`, e);
}

export async function fillSynthetic(seasonId: string, count: number): Promise<TeamResult<{ added: number; roster: RosterEntry[] }>> {
  if (!ID_RE.test(seasonId)) return bad();
  return send("POST", `/v1/seasons/${seasonId}/roster/synthetic`, { count });
}

export async function updateRoster(seasonId: string, athleteId: string, e: UpdateRosterInput): Promise<TeamResult<RosterEntry>> {
  if (!ID_RE.test(seasonId) || !ID_RE.test(athleteId)) return bad();
  return send("PUT", `/v1/seasons/${seasonId}/roster/${athleteId}`, e);
}

/** Removes the roster entry as shown: `version` is the entry's version (audit #109); a changed entry answers `roster_changed`. */
export async function removeFromRoster(seasonId: string, athleteId: string, version: number): Promise<TeamResult<null>> {
  if (!ID_RE.test(seasonId) || !ID_RE.test(athleteId) || !Number.isSafeInteger(version) || version < 1) return bad();
  return send("DELETE", `/v1/seasons/${seasonId}/roster/${athleteId}?version=${version}`);
}

/** Starts a practice or game of the season: a synthetic session (on a venue field, or the built-in demo field) until real student data is authorized. */
export async function startSeasonSession(seasonId: string, kind: "practice" | "game", name: string, opponent: string | null, fieldId = ""): Promise<TeamResult<SessionSummary>> {
  if (!ID_RE.test(seasonId) || (fieldId && !ID_RE.test(fieldId))) return bad();
  return send("POST", "/v1/sessions", {
    name, synthetic: true, ...(fieldId ? { fieldId } : { field: SYNTHETIC_DEMO_FIELD }), kind, seasonId, opponent: kind === "game" && opponent?.trim() ? opponent.trim() : null,
  });
}

export async function recordAttendance(sessionId: string, athleteId: string, status: AttendanceStatus | null): Promise<TeamResult<{ athleteId: string; status: AttendanceStatus | null }>> {
  if (!ID_RE.test(sessionId) || !ID_RE.test(athleteId)) return bad();
  return send("PUT", `/v1/sessions/${sessionId}/attendance/${athleteId}`, { status });
}

/** Adds someone on the season's roster to a session's record, e.g. after the session ended (audit #106). */
export async function addParticipant(sessionId: string, athleteId: string): Promise<TeamResult<RosterEntry>> {
  if (!ID_RE.test(sessionId) || !ID_RE.test(athleteId)) return bad();
  return send("POST", `/v1/sessions/${sessionId}/participants/${athleteId}`);
}

export async function addNote(sessionId: string, athleteId: string | null, body: string): Promise<TeamResult<SessionNote>> {
  if (!ID_RE.test(sessionId) || (athleteId !== null && !ID_RE.test(athleteId))) return bad();
  return send("POST", `/v1/sessions/${sessionId}/notes`, { athleteId, body });
}

export async function deleteNote(sessionId: string, noteId: string): Promise<TeamResult<null>> {
  if (!ID_RE.test(sessionId) || !NUM_RE.test(noteId)) return bad();
  return send("DELETE", `/v1/sessions/${sessionId}/notes/${noteId}`);
}

export async function addSubstitution(sessionId: string, s: { inAthleteId: string | null; outAthleteId: string | null; t?: string }): Promise<TeamResult<Substitution>> {
  if (!ID_RE.test(sessionId)) return bad();
  return send("POST", `/v1/sessions/${sessionId}/substitutions`, s);
}

export async function deleteSubstitution(sessionId: string, subId: string): Promise<TeamResult<null>> {
  if (!ID_RE.test(sessionId) || !NUM_RE.test(subId)) return bad();
  return send("DELETE", `/v1/sessions/${sessionId}/substitutions/${subId}`);
}
