import { orgOf, ownedSession, viewer } from "./auth/access";
import { audit } from "./auth/repo";
import type { FastifyInstance, FastifyReply } from "fastify";
import type { Pool } from "pg";
import {
  ANALYSIS_VERSION,
  athleteMetrics,
  DEFAULT_PARAMS,
  historyEntries,
  METRICS_VERSION,
  timelineOf,
  windowsOf,
  type AthleteHistoryResponse,
  type AthleteTimelineResponse,
  type AthleteSummary,
  type HistoryEntry,
  type MetricParams,
} from "@kinetics/metrics";
import type { SessionSummary } from "@kinetics/telemetry";
import { getRunBySession, type RunRow } from "./lab/repo";
import * as repo from "./repo";

/*
 * P05-M02: individual athlete analysis (docs/athlete-analysis.md). Computed on request from stored
 * telemetry, like the session metrics. No token yet, like the other read endpoints (P07 adds sign-in).
 */

const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
/** Most sessions read for one athlete history. */
export const MAX_HISTORY_SESSIONS = 50;
/** Most samples read for one athlete history (as for one session's metrics). */
export const MAX_HISTORY_ROWS = repo.MAX_METRICS_ROWS;
/** Most points per series in a session timeline. */
export const TIMELINE_POINTS = 1200;


/** Where a Simulation Lab run's simulated clock is now, while the run is active in this process (audit #271). */
export interface SimClocks {
  simClockOf(sessionId: string): { nowMs: number } | null;
}

/** A session on its data timeline, and the data timeline's "now" for windows still open. */
export interface DataTimeline {
  session: SessionSummary;
  /**
   * The end of an open window (ms), given the wall clock: the run's simulated clock for an active Lab run (frozen
   * while paused), else the wall clock itself.
   */
  nowMs(wallMs: number): number;
}

/**
 * The session on its data timeline. A Simulation Lab run's samples carry simulated device time that
 * starts at the run's sim_start, before the wall-clock session start (P03-M04), so its whole-session
 * window is the simulated span. Other sessions are unchanged. (Found in P05-M02: before this, the
 * whole-session metrics of a lab run were empty.)
 *
 * The span ends where the simulation actually got (audit #271), so every report shares one boundary and one
 * quality denominator: an ended run at its recorded elapsed time (a run stopped early is shorter than planned), an
 * active run at its simulated clock now (`simNowMs`; frozen while paused). Without either (an active run this
 * process does not hold, or an ended run with no recorded elapsed time), conservatively at `lastDataMs`, the last
 * stored sample (the start without data), never past the planned end.
 */
export function onDataTimeline(
  session: SessionSummary,
  run: Pick<RunRow, "sim_start" | "duration_s" | "status" | "sim_elapsed_s"> | null,
  simNowMs: number | null = null,
  lastDataMs: number | null = null,
): DataTimeline {
  if (!run) return { session, nowMs: (wall) => wall };
  const start = run.sim_start.getTime();
  const clamp = (ms: number) => Math.min(start + run.duration_s * 1000, Math.max(start, ms));
  const fallback = clamp(lastDataMs ?? start);
  const open = run.status === "running" || run.status === "paused";
  if (open) {
    const at = simNowMs === null ? fallback : clamp(simNowMs);
    return { session: { ...session, startedAt: run.sim_start.toISOString(), endedAt: null }, nowMs: () => at };
  }
  const end = run.sim_elapsed_s === null ? fallback : clamp(start + run.sim_elapsed_s * 1000);
  return { session: { ...session, startedAt: run.sim_start.toISOString(), endedAt: new Date(end).toISOString() }, nowMs: (wall) => wall };
}

export async function sessionOnDataTimeline(pool: Pool, session: SessionSummary, sim: SimClocks | null = null): Promise<DataTimeline> {
  const run = session.synthetic ? await getRunBySession(pool, session.id) : null;
  if (!run) return onDataTimeline(session, null);
  const open = run.status === "running" || run.status === "paused";
  const simNow = open ? (sim?.simClockOf(session.id)?.nowMs ?? null) : null;
  const needsData = open ? simNow === null : run.sim_elapsed_s === null;
  const lastData = needsData ? await repo.lastDeviceTime(pool, session.id) : null;
  return onDataTimeline(session, run, simNow, lastData);
}

/** Threshold query parameters shared with the session metrics: vHsr, vSprint in m/s (2–12). */
function thresholds(q: { vHsr?: string; vSprint?: string }, reply: FastifyReply): MetricParams | undefined {
  const params: MetricParams = { ...DEFAULT_PARAMS };
  for (const k of ["vHsr", "vSprint"] as const) {
    if (q[k] === undefined) continue;
    const n = Number(q[k]);
    if (!Number.isFinite(n) || n < 2 || n > 12) {
      reply.code(400).send({ error: `invalid_${k}` });
      return undefined;
    }
    params[k] = n;
  }
  if (params.vSprint < params.vHsr) {
    reply.code(400).send({ error: "sprint_below_hsr" });
    return undefined;
  }
  return params;
}

export function registerAthleteRoutes(app: FastifyInstance, deps: { pool: Pool; now: () => Date; sim?: SimClocks | null }) {
  const { pool, now } = deps;

  app.get("/v1/athletes", viewer, async (req) => {
    const athletes: AthleteSummary[] = await repo.listAthletes(pool, orgOf(req));
    return { athletes };
  });

  //   hrMax: the athlete's maximum heart rate, bpm (100–240), for zones and load
  //   vHsr, vSprint: speed thresholds, m/s
  // Reads of one athlete's history are audited (docs/security.md §5).
  app.get("/v1/athletes/:id/history", viewer, async (req, reply) => {
    const athleteId = (req.params as { id: string }).id;
    if (!ID_RE.test(athleteId)) return reply.code(400).send({ error: "invalid_athlete_id" });
    const q = req.query as { hrMax?: string; vHsr?: string; vSprint?: string };
    let hrMaxBpm: number | null = null;
    if (q.hrMax !== undefined && q.hrMax !== "") {
      const n = Number(q.hrMax);
      if (!Number.isInteger(n) || n < 100 || n > 240) return reply.code(400).send({ error: "invalid_hr_max" });
      hrMaxBpm = n;
    }
    const params = thresholds(q, reply);
    if (!params) return;
    const sessions = await repo.athleteSessions(pool, orgOf(req), athleteId, MAX_HISTORY_SESSIONS + 1);
    if (sessions.length === 0) return reply.code(404).send({ error: "athlete_not_found" });
    // Audit #94: recorded once the history is computed (`ok`: the server produced the response; it cannot know whether
    // a person looked at it), or `failed` when computing it failed.
    const audited = (outcome: "ok" | "failed") =>
      audit(pool, { orgId: orgOf(req), actor: req.principal, action: "athlete.history_read", outcome, targetType: "athlete", targetId: athleteId, ...(outcome === "failed" ? { detail: { reason: "error" } } : {}) });
    const computeHistory = async (): Promise<AthleteHistoryResponse> => {
      const t = now().getTime();
      let budget = MAX_HISTORY_ROWS;
      let omitted = Math.max(0, sessions.length - MAX_HISTORY_SESSIONS);
      const entries: HistoryEntry[] = [];
      for (const { session: stored, device } of sessions.slice(0, MAX_HISTORY_SESSIONS)) {
        if (budget <= 0) {
          omitted++;
          continue;
        }
        const tl = await sessionOnDataTimeline(pool, stored, deps.sim);
        const session = tl.session;
        const events = await repo.listEvents(pool, session.id);
        const windows = windowsOf(session, events, tl.nowMs(t));
        const from = new Date(Date.parse(windows[0]!.from) - 5_000);
        const to = new Date(Date.parse(windows[0]!.to) + (params.hrrSpanS + 10) * 1000);
        const { samples, truncated } = await repo.deviceSamplesBetween(pool, session.id, device.deviceId, from, to, budget);
        budget -= samples.length;
        entries.push(...historyEntries({ session, device, samples, windows, params, hrMaxBpm, truncated }));
      }
      const res: AthleteHistoryResponse = {
        athleteId,
        version: ANALYSIS_VERSION,
        metricsVersion: METRICS_VERSION,
        computedAt: new Date(t).toISOString(),
        params,
        hrMaxBpm,
        entries,
        sessionsOmitted: omitted,
      };
      return res;
    };
    try {
      const res = await computeHistory();
      await audited("ok");
      return res;
    } catch (e) {
      await audited("failed").catch((err: unknown) => req.log.error(err));
      throw e;
    }
  });

  app.get("/v1/athletes/:id/sessions/:sessionId/timeline", ownedSession("viewer", "sessionId"), async (req, reply) => {
    const { id: athleteId, sessionId } = req.params as { id: string; sessionId: string };
    if (!ID_RE.test(athleteId) || !ID_RE.test(sessionId)) return reply.code(400).send({ error: "invalid_id" });
    const params = thresholds(req.query as { vHsr?: string; vSprint?: string }, reply);
    if (!params) return;
    const stored = await repo.getSession(pool, sessionId);
    if (!stored) return reply.code(404).send({ error: "session_not_found" });
    const tl = await sessionOnDataTimeline(pool, stored, deps.sim);
    const session = tl.session;
    const device = (await repo.listDevices(pool, sessionId)).find((d) => d.athleteId === athleteId);
    if (!device) return reply.code(404).send({ error: "athlete_not_in_session" });
    const t = now().getTime();
    const events = await repo.listEvents(pool, sessionId);
    const windows = windowsOf(session, events, tl.nowMs(t));
    const from = Date.parse(windows[0]!.from);
    const to = Date.parse(windows[0]!.to);
    const { samples, truncated } = await repo.deviceSamplesBetween(pool, sessionId, device.deviceId, new Date(from - 5_000), new Date(to + 5_000), MAX_HISTORY_ROWS);
    const m = athleteMetrics({
      samples,
      from,
      to,
      expectedIntervalS: device.expectedIntervalS,
      hrCapable: device.capabilities.hr,
      hrMaxBpm: null,
      params,
    });
    const res: AthleteTimelineResponse = {
      athleteId,
      version: ANALYSIS_VERSION,
      session,
      device,
      windows,
      events: events.filter((e) => e.kind !== "mark" || e.deviceId === null || e.deviceId === device.deviceId),
      sprints: m.sprints,
      timeline: timelineOf(samples, from, to, device.expectedIntervalS, TIMELINE_POINTS, params),
      params,
      truncated,
    };
    return res;
  });
}
