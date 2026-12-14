import { POSITION_GROUPS } from "@kinetics/metrics";
import { headingToField, type FieldCalibration } from "@kinetics/field";
import type { SessionEvent } from "@kinetics/telemetry";
import { attentionOf, type DeviceView } from "./live-state";
import { roleAllows, type Role } from "./account";

/*
 * Pure helpers for the production live view (P04-M01): teams, filters, the
 * current drill, movement direction and comparison. Unit-tested; the components
 * only draw what these return.
 */

/** Distinct teams in the session, sorted, so the same team always gets the same marker style. */
export function teamsOf(list: Pick<DeviceView, "team">[]): string[] {
  return [...new Set(list.flatMap((d) => (d.team === null ? [] : [d.team])))].sort((a, b) => a.localeCompare(b));
}

/**
 * Marker style of a team: the first team (in sorted order) gets dark markers, the
 * second light markers. A third team or an athlete without a team keeps the dark
 * default, and the roster names the team in words, so style is never the only cue.
 */
export type TeamStyle = "dark" | "light";
export function teamStyle(team: string | null, teams: string[]): TeamStyle {
  return team !== null && teams.length >= 2 && teams.indexOf(team) === 1 ? "light" : "dark";
}

/** Football positions in a coaching order (offense, then defense); unknown ones sort after, alphabetically. */
const POSITION_ORDER = ["QB", "RB", "FB", "WR", "TE", "OL", "C", "DL", "LB", "CB", "S", "K", "P"];
export function positionsOf(list: Pick<DeviceView, "playingPosition">[]): string[] {
  const set = [...new Set(list.flatMap((d) => (d.playingPosition === null ? [] : [d.playingPosition])))];
  const rank = (p: string) => {
    const i = POSITION_ORDER.indexOf(p);
    return i < 0 ? POSITION_ORDER.length : i;
  };
  return set.sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
}

/**
 * Football position groups (P04-M02), as coaches group units in practice. Only
 * groups with at least one athlete in the session are offered.
 */
/** Football position groups, shared with team analytics (P05-M03). */
export { POSITION_GROUPS };

/** Position groups that have at least one of the session's positions. */
export const positionGroupsOf = (positions: string[]) => POSITION_GROUPS.filter((g) => g.positions.some((p) => positions.includes(p)));

/** Group filter: a team, a playing position or position group, and whether to show only athletes needing attention. "all" = no restriction. */
export interface GroupFilter {
  team: string; // "all" or a team name
  position: string; // "all", a playing position, or a POSITION_GROUPS id
  attentionOnly: boolean;
}
export const NO_FILTER: GroupFilter = { team: "all", position: "all", attentionOnly: false };

export const isFiltering = (f: GroupFilter) => f.team !== "all" || f.position !== "all" || f.attentionOnly;

export function matchesFilter(d: DeviceView, f: GroupFilter): boolean {
  if (f.team !== "all" && d.team !== f.team) return false;
  if (f.position !== "all") {
    const g = POSITION_GROUPS.find((x) => x.id === f.position);
    if (g ? d.playingPosition === null || !g.positions.includes(d.playingPosition) : d.playingPosition !== f.position) return false;
  }
  if (f.attentionOnly && attentionOf(d) === null) return false;
  return true;
}

/** Words for the active filter, e.g. "Offense · WR · needs attention". */
export function filterText(f: GroupFilter): string {
  const pos = f.position === "all" ? null : (POSITION_GROUPS.find((g) => g.id === f.position)?.label ?? f.position);
  const parts = [f.team !== "all" ? f.team : null, pos, f.attentionOnly ? "needs attention" : null];
  return parts.filter((p) => p !== null).join(" · ") || "everyone";
}

/** The drill running now: the latest drill_start not followed by a drill_end. Events must be in timeline order. */
export function currentDrill(events: SessionEvent[]): SessionEvent | null {
  let cur: SessionEvent | null = null;
  for (const e of events) {
    if (e.kind === "drill_start") cur = e;
    else if (e.kind === "drill_end") cur = null;
  }
  return cur;
}

/** The last drill that ended, if no drill is running. */
export function lastDrill(events: SessionEvent[]): { start: SessionEvent; end: SessionEvent } | null {
  let start: SessionEvent | null = null;
  let done: { start: SessionEvent; end: SessionEvent } | null = null;
  for (const e of events) {
    if (e.kind === "drill_start") start = e;
    else if (e.kind === "drill_end" && start) {
      done = { start, end: e };
      start = null;
    }
  }
  return start ? null : done;
}

/** Below this reported speed a heading is not drawn: a device's direction while standing is noise (assumption, documented). */
export const MIN_DIRECTION_SPEED_MPS = 0.5;

/**
 * Direction of movement to draw, in degrees clockwise from the field's +x axis,
 * or null when unknown: not live, no reported heading, no reported speed, or
 * slower than MIN_DIRECTION_SPEED_MPS. Only the device's own reported heading is
 * used; nothing is inferred from positions.
 */
export function directionOf(d: DeviceView, cal: Pick<FieldCalibration, "bearingDeg">): number | null {
  const s = d.latest;
  if (attentionOf(d) !== null || !s || s.heading === null || s.speed === null || s.speed < MIN_DIRECTION_SPEED_MPS) return null;
  return headingToField(s.heading, cal);
}

const COMPASS = ["N", "NE", "E", "SE", "S", "SW", "W", "NW"];
/** A heading in degrees true as text, e.g. "45° NE". */
export const compassText = (deg: number) => `${Math.round(deg) % 360}° ${COMPASS[Math.round(deg / 45) % 8]}`;

/** Athletes compared side by side: at most this many. */
export const MAX_COMPARE = 3;

/** Adds or removes an athlete from the comparison; refuses a fourth (returns the list unchanged). */
export function toggleCompare(ids: string[], id: string): string[] {
  if (ids.includes(id)) return ids.filter((x) => x !== id);
  return ids.length >= MAX_COMPARE ? ids : [...ids, id];
}

/** Elapsed time as m:ss or h:mm:ss. */
export function fmtElapsed(ms: number) {
  const s = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const ss = String(s % 60).padStart(2, "0");
  return h > 0 ? `${h}:${String(m).padStart(2, "0")}:${ss}` : `${m}:${ss}`;
}

/** Event wording for the session log and screen readers. */
export function eventText(e: SessionEvent, markerOf: (deviceId: string) => string | null): string {
  const who = e.deviceId ? markerOf(e.deviceId) : null;
  const about = who ? ` · #${who}` : "";
  switch (e.kind) {
    case "mark":
      return `Marked${e.label ? `: ${e.label}` : ""}${about}`;
    case "drill_start":
      return `Drill started: ${e.label}`;
    case "drill_end":
      return `Drill ended${e.label ? `: ${e.label}` : ""}`;
  }
}

/** The Compose command that connects the phantom squad to a session (needs KINETICS_API_TOKEN, see below). */
export const simulatorCommand = (sessionId: string) => `docker compose run --rm simulator --session ${sessionId}`;

/**
 * How the live view helps while no device has joined, by role (audit #103, #168). Enrolling devices
 * and the simulator need the coach role at the API (`GET /v1/sessions/:id/enrollment` is coach-only,
 * the simulator needs a coach API token), so a coach or administrator gets the enrollment link and
 * the command with how to give it its token, and a viewer is told who connects devices instead of
 * being sent to a page that refuses them. While the role is not known yet, nothing is offered.
 */
export type WaitingHelp =
  | { kind: "coach"; command: string; tokenNote: string }
  | { kind: "viewer"; note: string }
  | { kind: "unknown" };
export function waitingHelp(sessionId: string, role: Role | null | undefined): WaitingHelp {
  if (role == null) return { kind: "unknown" };
  if (!roleAllows(role, "coach")) {
    return { kind: "viewer", note: "A coach or administrator connects devices to this session. Your role is viewer: you see the athletes here as soon as they send." };
  }
  return {
    kind: "coach",
    command: simulatorCommand(sessionId),
    tokenNote:
      "The simulator needs a coach API token (an administrator creates it under Administration → API tokens). Put it in the .env file next to docker-compose.yml as KINETICS_API_TOKEN=kt_…, not in the command, so it stays out of shell history.",
  };
}

/** Whether to link to Devices and enrollment (`/sessions/:id/enroll`): the API serves it to coaches and administrators only. */
export const showsEnrollment = (role: Role | null | undefined) => roleAllows(role, "coach");
