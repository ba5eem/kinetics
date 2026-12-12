import { randomBytes } from "node:crypto";
import type { Pool } from "pg";
import type { LabInjection, LabRunDevice, LabRunResult, LabRunSpec, LabRunStatus, LabTeam, LabTeamMember } from "@kinetics/telemetry";

/** Simulation Lab persistence (P03-M04). Parameterised SQL only. */

export const newTeamId = () => `team_${randomBytes(9).toString("base64url")}`;
export const newRunId = () => `run_${randomBytes(9).toString("base64url")}`;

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

export async function getRunBySession(pool: Pool, sessionId: string): Promise<RunRow | null> {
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

export async function finishRun(pool: Pool, id: string, status: LabRunStatus, result: LabRunResult | null, error: string | null) {
  await pool.query("UPDATE lab_run SET status = $2, result = $3, error = $4, ended_at = now() WHERE id = $1", [
    id, status, result === null ? null : JSON.stringify(result), error,
  ]);
}

/** Runs left running by a previous server process: mark them interrupted and end their sessions. */
export async function interruptOrphans(pool: Pool): Promise<string[]> {
  const { rows } = await pool.query<{ id: string; session_id: string }>(
    `UPDATE lab_run SET status = 'interrupted', ended_at = now(), error = 'the server stopped while this run was active'
     WHERE status IN ('running', 'paused') RETURNING id, session_id`,
  );
  if (rows.length) {
    await pool.query("UPDATE session SET ended_at = COALESCE(ended_at, now()) WHERE id = ANY($1)", [rows.map((r) => r.session_id)]);
  }
  return rows.map((r) => r.id);
}
