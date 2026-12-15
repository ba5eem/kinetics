import { randomBytes } from "node:crypto";
import type { Pool, PoolClient } from "pg";
import type { SessionEvent } from "@kinetics/telemetry";
import { audit, type Principal } from "../auth/repo";
import { tx } from "../db";
import type { LabInjection, LabRunDevice, LabRunResult, LabRunSpec, LabRunStatus, LabTeam, LabTeamMember } from "@kinetics/telemetry";

/** Simulation Lab persistence (P03-M04). Parameterised SQL only. */

export const newTeamId = () => `team_${randomBytes(9).toString("base64url")}`;
export const newRunId = () => `run_${randomBytes(9).toString("base64url")}`;
/** Audit #272: a team member's stable id, and a run lineage (both part of synthetic athlete ids). */
export const newMemberId = () => `mbr_${randomBytes(9).toString("base64url")}`;
export const newLineageId = () => `lin_${randomBytes(9).toString("base64url")}`;

interface TeamRow {
  id: string;
  name: string;
  members: LabTeamMember[];
  created_at: Date;
  updated_at: Date;
}
const toTeam = (r: TeamRow): LabTeam => ({
  id: r.id, name: r.name, members: r.members, createdAt: r.created_at.toISOString(), updatedAt: r.updated_at.toISOString(),
});

export async function createTeam(pool: Pool, orgId: string, name: string, members: LabTeamMember[]): Promise<LabTeam> {
  const { rows } = await pool.query<TeamRow>(
    "INSERT INTO lab_team (id, name, members, org_id) VALUES ($1, $2, $3, $4) RETURNING *",
    [newTeamId(), name, JSON.stringify(members), orgId],
  );
  return toTeam(rows[0]!);
}

export async function updateTeam(pool: Pool, id: string, name: string, members: LabTeamMember[]): Promise<LabTeam | null> {
  const { rows } = await pool.query<TeamRow>(
    "UPDATE lab_team SET name = $2, members = $3, updated_at = now() WHERE id = $1 RETURNING *",
    [id, name, JSON.stringify(members)],
  );
  return rows[0] ? toTeam(rows[0]) : null;
}

export async function deleteTeam(pool: Pool, id: string): Promise<boolean> {
  const { rowCount } = await pool.query("DELETE FROM lab_team WHERE id = $1", [id]);
  return (rowCount ?? 0) > 0;
}

/** A team; with orgId, only if it belongs to that organization. */
export async function getTeam(pool: Pool, id: string, orgId: string | null = null): Promise<LabTeam | null> {
  const { rows } = await pool.query<TeamRow>("SELECT * FROM lab_team WHERE id = $1 AND ($2::text IS NULL OR org_id = $2)", [id, orgId]);
  return rows[0] ? toTeam(rows[0]) : null;
}

export async function listTeams(pool: Pool, orgId: string): Promise<LabTeam[]> {
  const { rows } = await pool.query<TeamRow>("SELECT * FROM lab_team WHERE org_id = $1 ORDER BY updated_at DESC LIMIT 100", [orgId]);
  return rows.map(toTeam);
}

export interface RunRow {
  id: string;
  name: string;
  session_id: string;
  spec: LabRunSpec;
  team: { id: string; name: string } | null;
  sim_start: Date;
  duration_s: number;
  devices: LabRunDevice[];
  rate: number;
  status: LabRunStatus;
  injections: LabInjection[];
  reproduced_from: string | null;
  result: LabRunResult | null;
  error: string | null;
  created_at: Date;
  ended_at: Date | null;
  /** How far the simulated clock got (s), once the run has ended (audit #271); null while active. */
  sim_elapsed_s: number | null;
}

export async function insertRun(
  pool: Pool,
  r: Pick<RunRow, "id" | "name" | "session_id" | "spec" | "team" | "sim_start" | "duration_s" | "devices" | "rate" | "reproduced_from">,
): Promise<RunRow> {
  const { rows } = await pool.query<RunRow>(
    `INSERT INTO lab_run (id, name, session_id, spec, team, sim_start, duration_s, devices, rate, status, reproduced_from)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'running', $10) RETURNING *`,
    [r.id, r.name, r.session_id, JSON.stringify(r.spec), r.team === null ? null : JSON.stringify(r.team), r.sim_start, r.duration_s,
      JSON.stringify(r.devices), r.rate, r.reproduced_from],
  );
  return rows[0]!;
}

export async function getRun(pool: Pool, id: string): Promise<RunRow | null> {
  const { rows } = await pool.query<RunRow>("SELECT * FROM lab_run WHERE id = $1", [id]);
  return rows[0] ?? null;
}

export async function getRunBySession(pool: Pool | PoolClient, sessionId: string): Promise<RunRow | null> {
  const { rows } = await pool.query<RunRow>("SELECT * FROM lab_run WHERE session_id = $1", [sessionId]);
  return rows[0] ?? null;
}

export async function listRuns(pool: Pool, orgId: string, limit = 50): Promise<RunRow[]> {
  const { rows } = await pool.query<RunRow>(
    "SELECT r.* FROM lab_run r JOIN session s ON s.id = r.session_id WHERE s.org_id = $1 ORDER BY r.created_at DESC LIMIT $2",
    [orgId, limit],
  );
  return rows;
}

export async function setRunState(pool: Pool, id: string, state: { status?: LabRunStatus; rate?: number }) {
  await pool.query("UPDATE lab_run SET status = COALESCE($2, status), rate = COALESCE($3, rate) WHERE id = $1", [
    id, state.status ?? null, state.rate ?? null,
  ]);
}

export async function addInjection(pool: Pool, id: string, inj: LabInjection) {
  await pool.query("UPDATE lab_run SET injections = injections || $2::jsonb WHERE id = $1", [id, JSON.stringify([inj])]);
}

/** What closing a run changed, for the live view (null fields: nothing new). */
export interface RunClosed {
  sessionId: string;
  /** The session's end, set now or earlier. */
  endedAt: string;
  /** The drill_end event written now, if any. */
  drillEnd: SessionEvent | null;
}

/**
 * Ends a run and its session together, in one transaction (audit #270): the drill's end on the session's timeline
 * (once), the session's end with its audit event, and the run's terminal status, result and elapsed simulated time.
 * Idempotent: a run that already has a terminal status keeps it (and its result); an event or end already recorded
 * is not repeated. Used for every ending: completed, stopped, failed, interrupted by shutdown, and recovery.
 */
export async function closeRun(
  pool: Pool,
  id: string,
  end: { status: LabRunStatus; result: LabRunResult | null; error: string | null; simElapsedS: number; actor: Principal | null },
): Promise<RunClosed | null> {
  return tx(pool, (c) => closeRunIn(c, id, end));
}

async function closeRunIn(
  c: PoolClient,
  id: string,
  end: { status: LabRunStatus; result: LabRunResult | null; error: string | null; simElapsedS: number; actor: Principal | null },
): Promise<RunClosed | null> {
  const { rows } = await c.query<RunRow & { org_id: string }>(
    "SELECT r.*, s.org_id FROM lab_run r JOIN session s ON s.id = r.session_id WHERE r.id = $1 FOR UPDATE OF r, s",
    [id],
  );
  const run = rows[0];
  if (!run) return null;
  const active = run.status === "running" || run.status === "paused";
  const elapsed = active || run.sim_elapsed_s === null ? Math.min(run.duration_s, Math.max(0, end.simElapsedS)) : run.sim_elapsed_s;
  // The drill on the session's timeline ends where the simulation ended, once.
  let drillEnd: SessionEvent | null = null;
  const { rows: ev } = await c.query<{ id: string; session_id: string; kind: "drill_end"; t: Date; label: string | null; device_id: null; source: "simulator"; created_at: Date }>(
    `INSERT INTO session_event (session_id, kind, t, label, device_id, source)
     SELECT $1, 'drill_end', $2, (SELECT label FROM session_event WHERE session_id = $1 AND kind = 'drill_start' AND source = 'simulator' ORDER BY t, id LIMIT 1), NULL, 'simulator'
     WHERE EXISTS (SELECT 1 FROM session_event WHERE session_id = $1 AND kind = 'drill_start' AND source = 'simulator')
       AND NOT EXISTS (SELECT 1 FROM session_event WHERE session_id = $1 AND kind = 'drill_end' AND source = 'simulator')
     RETURNING *`,
    [run.session_id, new Date(run.sim_start.getTime() + elapsed * 1000)],
  );
  if (ev[0]) {
    const r = ev[0];
    drillEnd = { id: String(r.id), sessionId: r.session_id, kind: "drill_end", t: r.t.toISOString(), label: r.label, deviceId: null, source: "simulator", createdAt: r.created_at.toISOString() };
  }
  const { rows: ses } = await c.query<{ ended_at: Date; was: Date | null }>(
    `UPDATE session s SET ended_at = COALESCE(s.ended_at, now()) FROM (SELECT id, ended_at FROM session WHERE id = $1) old
     WHERE s.id = old.id RETURNING s.ended_at, old.ended_at AS was`,
    [run.session_id],
  );
  if (ses[0]!.was === null) {
    await audit(c, { orgId: run.org_id, actor: end.actor, ...(end.actor ? {} : { label: "system:simulation-lab" }), action: "session.end", outcome: "ok", targetType: "session", targetId: run.session_id, detail: { simulationLab: run.id } });
  }
  if (active) {
    await c.query("UPDATE lab_run SET status = $2, result = $3, error = $4, ended_at = now(), sim_elapsed_s = $5 WHERE id = $1", [
      id, end.status, end.result === null ? null : JSON.stringify(end.result), end.error, elapsed,
    ]);
  } else if (run.sim_elapsed_s === null) {
    await c.query("UPDATE lab_run SET sim_elapsed_s = $2 WHERE id = $1", [id, elapsed]);
  }
  return { sessionId: run.session_id, endedAt: ses[0]!.ended_at.toISOString(), drillEnd };
}

/**
 * Startup (audit #270): runs a previous process left active are interrupted, and every ended run whose session is
 * still open (a shutdown whose closing did not complete) is closed, both through closeRun. The simulated time
 * reached is not known after a restart: conservatively, up to the last stored sample (0 without data).
 */
export async function interruptOrphans(pool: Pool): Promise<string[]> {
  const { rows } = await pool.query<{ id: string }>(
    `SELECT r.id FROM lab_run r JOIN session s ON s.id = r.session_id
     WHERE r.status IN ('running', 'paused') OR s.ended_at IS NULL ORDER BY r.created_at`,
  );
  const out: string[] = [];
  for (const { id } of rows) {
    await tx(pool, async (c) => {
      const { rows: d } = await c.query<{ elapsed: number | null }>(
        `SELECT EXTRACT(EPOCH FROM (SELECT max(t.device_time) FROM telemetry_sample t WHERE t.session_id = r.session_id) - r.sim_start)::double precision AS elapsed
         FROM lab_run r WHERE r.id = $1`,
        [id],
      );
      const closed = await closeRunIn(c, id, { status: "interrupted", result: null, error: "the server stopped while this run was active", simElapsedS: d[0]?.elapsed ?? 0, actor: null });
      if (closed) out.push(id);
    });
  }
  return out;
}
