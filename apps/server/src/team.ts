import { orgOf, ownedSession, viewer } from "./auth/access";
import type { FastifyInstance } from "fastify";
import type { Pool } from "pg";
import {
  activityOf,
  DEFAULT_PARAMS,
  historyEntries,
  METRICS_VERSION,
  TEAM_VERSION,
  windowsOf,
  type HistoryEntry,
  type MetricParams,
  type MetricsWindow,
} from "@kinetics/metrics";
import type { SessionSummary } from "@kinetics/telemetry";
import { sessionOnDataTimeline, type SimClocks } from "./athletes";
import * as repo from "./repo";

/*
 * P05-M03: team analytics (docs/team-analytics.md). Per-athlete window values are computed on request
 * from stored telemetry, exactly as for the athlete history; the summaries (medians, intervals,
 * participation, drill intensity, sessions over time) are computed from them by @kinetics/metrics.
 */

const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
/** Most sessions read for one "across sessions" request. */
export const MAX_TEAM_SESSIONS = 12;
/** Most samples read for one request (as for one session's metrics). */
export const MAX_TEAM_ROWS = repo.MAX_METRICS_ROWS;

export interface TeamSessionResponse {
  version: string;
  metricsVersion: string;
  computedAt: string;
  session: SessionSummary;
  windows: MetricsWindow[];
  params: MetricParams;
  /** Every athlete × every window (whole session, then each drill). */
  entries: HistoryEntry[];
  truncated: boolean;
}

export interface TeamSessionsResponse {
  version: string;
  metricsVersion: string;
  computedAt: string;
  params: MetricParams;
  /** The team label filtered on (a managed team's current name), or null for every athlete in the sessions. */
  team: string | null;
  /** Audit #110: the managed team filtered on, by its stable id, or null. */
  teamId: string | null;
  /** Teams to filter on: managed teams have a `teamId` (filter with `teamId=`), free-form labels do not (`team=`). */
  teams: { team: string; teamId: string | null; sessions: number; athletes: number }[];
  /** "session", or "drill:<label>" (first drill with that label in each session). */
  activity: string;
  /** Activities found in the sessions read, with how many sessions have each. */
  activities: { id: string; label: string; sessions: number }[];
  /** Sessions read, newest first; `found` is false when the session has no window of this activity. */
  sessions: { id: string; name: string; startedAt: string; synthetic: boolean; found: boolean; truncated: boolean }[];
  /** One window (of the activity) per athlete per session. */
  entries: HistoryEntry[];
  /** Sessions matching the team but not read (session limit or sample budget). */
  sessionsOmitted: number;
}

function thresholds(q: { vHsr?: string; vSprint?: string }): MetricParams | { error: string } {
  const params: MetricParams = { ...DEFAULT_PARAMS };
  for (const k of ["vHsr", "vSprint"] as const) {
    if (q[k] === undefined) continue;
    const n = Number(q[k]);
    if (!Number.isFinite(n) || n < 2 || n > 12) return { error: `invalid_${k}` };
    params[k] = n;
  }
  if (params.vSprint < params.vHsr) return { error: "sprint_below_hsr" };
  return params;
}

const activityLabel = (w: MetricsWindow) => (w.kind === "session" ? "Whole sessions" : `Drill: ${w.label ?? "unnamed"}`);

/** Every device of a session in every window (whole session, then each drill), from stored samples. */
export async function sessionEntries(
  pool: Pool,
  p: { id: string },
  q: { vHsr?: string; vSprint?: string },
  t: number,
  maxRows = MAX_TEAM_ROWS,
  sim: SimClocks | null = null,
): Promise<
  | { status: number; error: string }
  | { session: SessionSummary; windows: MetricsWindow[]; params: MetricParams; entries: HistoryEntry[]; truncated: boolean; completeBefore: Date | null; t: number }
> {
  const id = p.id;
  if (!ID_RE.test(id)) return { status: 400, error: "invalid_session_id" };
  const params = thresholds(q);
  if ("error" in params) return { status: 400, error: params.error };
  const stored = await repo.getSession(pool, id);
  if (!stored) return { status: 404, error: "session_not_found" };
  const tl = await sessionOnDataTimeline(pool, stored, sim);
  const session = tl.session;
  const [devices, events] = await Promise.all([repo.listDevices(pool, id), repo.listEvents(pool, id)]);
  const windows = windowsOf(session, events, tl.nowMs(t));
  const from = new Date(Date.parse(windows[0]!.from) - 5_000);
  const to = new Date(Date.parse(windows[0]!.to) + 5_000);
  const { byDevice, truncated, completeBefore } = await repo.samplesBetween(pool, id, from, to, maxRows);
  const entries = devices.flatMap((device) =>
    historyEntries({ session, device, samples: byDevice.get(device.deviceId) ?? [], windows, params, hrMaxBpm: null, truncated }),
  );
  return { session, windows, params, entries, truncated, completeBefore, t };
}

export function registerTeamRoutes(app: FastifyInstance, deps: { pool: Pool; now: () => Date; sim?: SimClocks | null }) {
  const { pool, now } = deps;

  //   One session: every athlete in every window, for the team report.
  app.get("/v1/sessions/:id/team", ownedSession("viewer"), async (req, reply) => {
    const r = await sessionEntries(pool, req.params as { id: string }, req.query as { vHsr?: string; vSprint?: string }, now().getTime(), MAX_TEAM_ROWS, deps.sim);
    if ("error" in r) return reply.code(r.status).send({ error: r.error });
    const { session, windows, params, entries, truncated, t } = r;
    const res: TeamSessionResponse = { version: TEAM_VERSION, metricsVersion: METRICS_VERSION, computedAt: new Date(t).toISOString(), session, windows, params, entries, truncated };
    return res;
  });

  //   Across sessions: team = a team label (omit for everyone); activity = "session" or "drill:<label>".
  app.get("/v1/team/sessions", viewer, async (req, reply) => {
    const q = req.query as { team?: string; teamId?: string; activity?: string; vHsr?: string; vSprint?: string };
    const team = q.team === undefined || q.team === "" ? null : q.team;
    if (team !== null && (team.length > 40 || /[\u0000-\u001f]/.test(team))) return reply.code(400).send({ error: "invalid_team" });
    // Audit #110: a managed team is chosen by its stable id; `team` names a free-form label of devices without one.
    const teamId = q.teamId === undefined || q.teamId === "" ? null : q.teamId;
    if (teamId !== null && !/^[A-Za-z0-9_-]{1,64}$/.test(teamId)) return reply.code(400).send({ error: "invalid_team_id" });
    if (teamId !== null && team !== null) return reply.code(400).send({ error: "invalid_team" });
    const filter: repo.TeamFilter = teamId !== null ? { teamId } : team !== null ? { team } : null;
    const activity = q.activity ?? "session";
    if (activity !== "session" && !/^drill:.{0,80}$/.test(activity)) return reply.code(400).send({ error: "invalid_activity" });
    const params = thresholds(q);
    if ("error" in params) return reply.code(400).send(params);
    const t = now().getTime();
    const [teams, candidates] = await Promise.all([repo.listTeamLabels(pool, orgOf(req)), repo.sessionsWithTeam(pool, orgOf(req), filter, MAX_TEAM_SESSIONS + 1)]);
    let omitted = Math.max(0, candidates.length - MAX_TEAM_SESSIONS);
    let budget = MAX_TEAM_ROWS;
    const sessions: TeamSessionsResponse["sessions"] = [];
    const entries: HistoryEntry[] = [];
    const activities = new Map<string, { label: string; sessions: number }>();
    for (const stored of candidates.slice(0, MAX_TEAM_SESSIONS)) {
      if (budget <= 0) {
        omitted++;
        continue;
      }
      const tl = await sessionOnDataTimeline(pool, stored, deps.sim);
      const session = tl.session;
      const [allDevices, events] = await Promise.all([repo.listDevices(pool, stored.id), repo.listEvents(pool, stored.id)]);
      const devices = allDevices.filter((d) => repo.deviceInTeam(d, filter));
      const windows = windowsOf(session, events, tl.nowMs(t));
      const seen = new Set<string>();
      for (const w of windows) {
        const a = activityOf(w);
        if (seen.has(a)) continue;
        seen.add(a);
        const x = activities.get(a) ?? { label: activityLabel(w), sessions: 0 };
        x.sessions++;
        activities.set(a, x);
      }
      const window = windows.find((w) => activityOf(w) === activity);
      if (!window) {
        sessions.push({ id: session.id, name: session.name, startedAt: windows[0]!.from, synthetic: session.synthetic, found: false, truncated: false });
        continue;
      }
      const from = new Date(Date.parse(window.from) - 5_000);
      const to = new Date(Date.parse(window.to) + 5_000);
      const { byDevice, truncated } = await repo.samplesBetween(pool, session.id, from, to, budget);
      for (const s of byDevice.values()) budget -= s.length;
      sessions.push({ id: session.id, name: session.name, startedAt: windows[0]!.from, synthetic: session.synthetic, found: true, truncated });
      for (const device of devices)
        entries.push(...historyEntries({ session, device, samples: byDevice.get(device.deviceId) ?? [], windows: [window], params, hrMaxBpm: null, truncated }));
    }
    const res: TeamSessionsResponse = {
      version: TEAM_VERSION,
      metricsVersion: METRICS_VERSION,
      computedAt: new Date(t).toISOString(),
      params,
      team: teamId !== null ? (teams.find((x) => x.teamId === teamId)?.team ?? null) : team,
      teamId,
      teams,
      activity,
      activities: [...activities.entries()]
        .map(([id, a]) => ({ id, ...a }))
        .sort((a, b) => (a.id === "session" ? -1 : b.id === "session" ? 1 : b.sessions - a.sessions || a.label.localeCompare(b.label))),
      sessions,
      entries,
      sessionsOmitted: omitted,
    };
    return res;
  });
}
