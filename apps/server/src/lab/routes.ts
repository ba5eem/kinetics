import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { Pool } from "pg";
import type { z } from "zod";
import {
  LAB_FAILURE_KINDS,
  LAB_LIMITS,
  LAB_MAX_REQUESTS_PER_WALL_S,
  LAB_MAX_SAMPLES_PER_WALL_S,
  MEMBER_LIMITS,
  POSITIONS,
  PROFILES,
  SCENARIOS,
  SCENARIO_NAMES,
  FIXED_SQUAD,
  SIM_RATES,
  SUPPORTED_SAMPLING_HZ,
  generateTeam,
  validateTeam,
  type TeamMember,
} from "@kinetics/simulator";
import type { LabCatalog, LabFailureKind, LabRunSpec, LabTeamMember } from "@kinetics/telemetry";
import { LabError, type LabManager } from "./manager";
import * as repo from "./repo";
import { controlSchema, createRunSchema, createTeamSchema, disconnectSchema, previewSchema, reproduceSchema, teamSchema } from "./schema";

const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

interface Ctx {
  pool: Pool;
  lab: LabManager;
  requireToken: (req: FastifyRequest, reply: FastifyReply) => Promise<unknown>;
  parse: <S extends z.ZodType>(schema: S, body: unknown, reply: FastifyReply) => z.output<S> | undefined;
}

export const labCatalog = (): LabCatalog => ({
  scenarios: SCENARIO_NAMES.map((name) => ({
    name,
    title: SCENARIOS[name].title,
    description: SCENARIOS[name].description,
    defaultAthletes: SCENARIOS[name].defaultAthletes,
    defaultMinutes: SCENARIOS[name].defaultMinutes,
    fixedSquad: FIXED_SQUAD.includes(name),
  })),
  profiles: Object.keys(PROFILES).map((name) => {
    const p = PROFILES[name]!();
    return { name, description: p.description, samplingHz: p.samplingHz, capabilities: { ...p.capabilities } };
  }),
  samplingHz: [...SUPPORTED_SAMPLING_HZ],
  rates: [...SIM_RATES],
  failureKinds: (Object.entries(LAB_FAILURE_KINDS) as [LabFailureKind, string][]).map(([kind, description]) => ({ kind, description })),
  positions: [...POSITIONS],
  memberLimits: MEMBER_LIMITS,
  limits: LAB_LIMITS,
  maxSamplesPerWallS: LAB_MAX_SAMPLES_PER_WALL_S,
  maxRequestsPerWallS: LAB_MAX_REQUESTS_PER_WALL_S,
});

/** Simulation Lab endpoints (P03-M04). Changes need the ingestion token; reads are open like the rest of the API until P07. */
export function registerLabRoutes(app: FastifyInstance, ctx: Ctx) {
  const { pool, lab, requireToken, parse } = ctx;
  const idParam = (req: FastifyRequest, reply: FastifyReply): string | undefined => {
    const id = (req.params as { id?: string }).id ?? "";
    if (!ID_RE.test(id)) {
      void reply.code(400).send({ error: "invalid_id" });
      return undefined;
    }
    return id;
  };
  const fail = (reply: FastifyReply, e: unknown) => {
    if (e instanceof LabError) return reply.code(e.status).send({ error: e.code, message: e.message });
    throw e;
  };
  const teamProblems = (members: LabTeamMember[]) => validateTeam(members as TeamMember[]);

  app.get("/v1/lab/catalog", async () => labCatalog());

  app.get("/v1/lab/teams", async () => ({ teams: await repo.listTeams(pool) }));

  app.get("/v1/lab/teams/:id", async (req, reply) => {
    const id = idParam(req, reply);
    if (!id) return;
    const team = await repo.getTeam(pool, id);
    return team ?? reply.code(404).send({ error: "team_not_found" });
  });

  app.post("/v1/lab/teams", { preHandler: requireToken }, async (req, reply) => {
    const body = parse(createTeamSchema, req.body, reply);
    if (!body) return;
    const members: LabTeamMember[] = "generate" in body ? generateTeam(body.generate.seed) : body.members;
    const problems = teamProblems(members);
    if (problems.length) return reply.code(400).send({ error: "invalid_team", message: problems.join("; ") });
    return reply.code(201).send(await repo.createTeam(pool, body.name, members));
  });

  app.put("/v1/lab/teams/:id", { preHandler: requireToken }, async (req, reply) => {
    const id = idParam(req, reply);
    if (!id) return;
    const body = parse(teamSchema, req.body, reply);
    if (!body) return;
    const problems = teamProblems(body.members);
    if (problems.length) return reply.code(400).send({ error: "invalid_team", message: problems.join("; ") });
    const team = await repo.updateTeam(pool, id, body.name, body.members);
    return team ?? reply.code(404).send({ error: "team_not_found" });
  });

  app.delete("/v1/lab/teams/:id", { preHandler: requireToken }, async (req, reply) => {
    const id = idParam(req, reply);
    if (!id) return;
    // Runs keep their own copy of the team, so deleting it changes no recorded run.
    return (await repo.deleteTeam(pool, id)) ? reply.code(204).send() : reply.code(404).send({ error: "team_not_found" });
  });

  app.get("/v1/lab/runs", async () => ({ runs: await lab.list() }));

  app.get("/v1/lab/runs/:id", async (req, reply) => {
    const id = idParam(req, reply);
    if (!id) return;
    const run = await lab.get(id);
    return run ?? reply.code(404).send({ error: "run_not_found" });
  });

  /** The run's specification, with the team's members copied in (a run never follows later team edits). */
  const specFor = async (body: z.output<typeof previewSchema>, reply: FastifyReply) => {
    let team: { id: string; name: string } | null = null;
    let members: LabTeamMember[] | null = null;
    if (body.teamId !== null) {
      const t = await repo.getTeam(pool, body.teamId);
      if (!t) {
        void reply.code(404).send({ error: "team_not_found" });
        return null;
      }
      team = { id: t.id, name: t.name };
      members = t.members;
    }
    let play: LabRunSpec["play"] = null;
    if (body.scenario === "play") {
      if (body.playId === null) {
        void reply.code(400).send({ error: "invalid_body", message: "the play scenario needs playId" });
        return null;
      }
      const r = await pool.query<{ id: string; version: number; document: { name: string } }>("SELECT id, version, document FROM play WHERE id = $1", [body.playId]);
      const row = r.rows[0];
      if (!row) {
        void reply.code(404).send({ error: "play_not_found" });
        return null;
      }
      play = { id: row.id, name: row.document.name, version: row.version, document: row.document };
    } else if (body.playId !== null) {
      void reply.code(400).send({ error: "invalid_body", message: "only the play scenario takes playId" });
      return null;
    }
    const spec: LabRunSpec = {
      scenario: body.scenario,
      minutes: body.minutes,
      athletes: members ? null : body.athletes,
      seed: body.seed,
      team: members,
      device: body.device,
      failures: body.failures as LabRunSpec["failures"],
      ...(play ? { play } : {}),
    };
    return { spec, team };
  };

  app.post("/v1/lab/preview", { preHandler: requireToken }, async (req, reply) => {
    const body = parse(previewSchema, req.body, reply);
    if (!body) return;
    const s = await specFor(body, reply);
    if (!s) return;
    try {
      return lab.preview(s.spec);
    } catch (e) {
      return fail(reply, e);
    }
  });

  app.post("/v1/lab/runs", { preHandler: requireToken }, async (req, reply) => {
    const body = parse(createRunSchema, req.body, reply);
    if (!body) return;
    const s = await specFor(body, reply);
    if (!s) return;
    try {
      return reply.code(201).send(await lab.start({ name: body.name, spec: s.spec, team: s.team, rate: body.rate }));
    } catch (e) {
      return fail(reply, e);
    }
  });

  app.post("/v1/lab/runs/:id/control", { preHandler: requireToken }, async (req, reply) => {
    const id = idParam(req, reply);
    if (!id) return;
    const body = parse(controlSchema, req.body, reply);
    if (!body) return;
    try {
      return await lab.control(id, body);
    } catch (e) {
      return fail(reply, e);
    }
  });

  app.post("/v1/lab/runs/:id/disconnect", { preHandler: requireToken }, async (req, reply) => {
    const id = idParam(req, reply);
    if (!id) return;
    const body = parse(disconnectSchema, req.body, reply);
    if (!body) return;
    try {
      return reply.code(201).send(await lab.disconnect(id, body.device, body.durationS));
    } catch (e) {
      return fail(reply, e);
    }
  });

  app.post("/v1/lab/runs/:id/reproduce", { preHandler: requireToken }, async (req, reply) => {
    const id = idParam(req, reply);
    if (!id) return;
    const body = parse(reproduceSchema, req.body ?? {}, reply);
    if (!body) return;
    try {
      return reply.code(201).send(await lab.reproduce(id, body.rate));
    } catch (e) {
      return fail(reply, e);
    }
  });
}
