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
import { coach, memberOf, orgOf, viewer } from "../auth/access";
import * as repo from "./repo";
import { controlSchema, createRunSchema, createTeamSchema, disconnectSchema, previewSchema, reproduceSchema, teamSchema } from "./schema";

const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

interface Ctx {
  pool: Pool;
  lab: LabManager;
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

/** Simulation Lab endpoints (P03-M04). Coaches run simulations; viewers see them. Teams and runs belong to an organization (P07-M01). */
export function registerLabRoutes(app: FastifyInstance, ctx: Ctx) {
  const { pool, lab, parse } = ctx;
  const team = (access: "viewer" | "coach") => ({ config: { access, owner: { kind: "lab_team" as const, param: "id", error: "team_not_found" } } });
  const run = (access: "viewer" | "coach") => ({ config: { access, owner: { kind: "lab_run" as const, param: "id", error: "run_not_found" } } });
  const actor = (req: FastifyRequest) => {
    const p = memberOf(req);
    return { orgId: p.orgId, accountId: p.accountId };
  };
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
  // Audit #272: every member keeps the id it was given; a new member gets one. It is the member's athlete identity.
  const withIds = (members: LabTeamMember[]): LabTeamMember[] => members.map((m) => (m.id ? m : { id: repo.newMemberId(), ...m }));

  app.get("/v1/lab/catalog", viewer, async () => labCatalog());

  app.get("/v1/lab/teams", viewer, async (req) => ({ teams: await repo.listTeams(pool, orgOf(req)) }));

  app.get("/v1/lab/teams/:id", team("viewer"), async (req, reply) => {
    const id = idParam(req, reply);
    if (!id) return;
    const team = await repo.getTeam(pool, id);
    return team ?? reply.code(404).send({ error: "team_not_found" });
  });

  app.post("/v1/lab/teams", coach, async (req, reply) => {
    const body = parse(createTeamSchema, req.body, reply);
    if (!body) return;
    const members: LabTeamMember[] = withIds("generate" in body ? generateTeam(body.generate.seed) : body.members);
    const problems = teamProblems(members);
    if (problems.length) return reply.code(400).send({ error: "invalid_team", message: problems.join("; ") });
    return reply.code(201).send(await repo.createTeam(pool, orgOf(req), body.name, members));
  });

  app.put("/v1/lab/teams/:id", team("coach"), async (req, reply) => {
    const id = idParam(req, reply);
    if (!id) return;
    const body = parse(teamSchema, req.body, reply);
    if (!body) return;
    const members = withIds(body.members);
    const problems = teamProblems(members);
    if (problems.length) return reply.code(400).send({ error: "invalid_team", message: problems.join("; ") });
    const team = await repo.updateTeam(pool, id, body.name, members);
    return team ?? reply.code(404).send({ error: "team_not_found" });
  });

  app.delete("/v1/lab/teams/:id", team("coach"), async (req, reply) => {
    const id = idParam(req, reply);
    if (!id) return;
    // Runs keep their own copy of the team, so deleting it changes no recorded run.
    return (await repo.deleteTeam(pool, id)) ? reply.code(204).send() : reply.code(404).send({ error: "team_not_found" });
  });

  app.get("/v1/lab/runs", viewer, async (req) => ({ runs: await lab.list(orgOf(req)) }));

  app.get("/v1/lab/runs/:id", run("viewer"), async (req, reply) => {
    const id = idParam(req, reply);
    if (!id) return;
    const run = await lab.get(id);
    return run ?? reply.code(404).send({ error: "run_not_found" });
  });

  /** The run's specification, with the team's members copied in (a run never follows later team edits). */
  const specFor = async (req: FastifyRequest, body: z.output<typeof previewSchema>, reply: FastifyReply) => {
    let team: { id: string; name: string } | null = null;
    let members: LabTeamMember[] | null = null;
    if (body.teamId !== null) {
      const t = await repo.getTeam(pool, body.teamId, orgOf(req));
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
      const r = await pool.query<{ id: string; version: number; document: { name: string } }>(
        "SELECT p.id, p.version, p.document FROM play p JOIN play_collection c ON c.id = p.collection_id WHERE p.id = $1 AND c.org_id = $2",
        [body.playId, orgOf(req)],
      );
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

  app.post("/v1/lab/preview", coach, async (req, reply) => {
    const body = parse(previewSchema, req.body, reply);
    if (!body) return;
    const s = await specFor(req, body, reply);
    if (!s) return;
    try {
      return lab.preview(s.spec);
    } catch (e) {
      return fail(reply, e);
    }
  });

  app.post("/v1/lab/runs", coach, async (req, reply) => {
    const body = parse(createRunSchema, req.body, reply);
    if (!body) return;
    const s = await specFor(req, body, reply);
    if (!s) return;
    try {
      // Audit #272: a new run starts a lineage (its reproductions share it): athletes that are not team members with an
      // id are scoped to it, so unrelated runs never share an athlete history.
      const spec = { ...s.spec, lineage: repo.newLineageId() };
      return reply.code(201).send(await lab.start({ name: body.name, spec, team: s.team, rate: body.rate, actor: actor(req) }));
    } catch (e) {
      return fail(reply, e);
    }
  });

  app.post("/v1/lab/runs/:id/control", run("coach"), async (req, reply) => {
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

  app.post("/v1/lab/runs/:id/disconnect", run("coach"), async (req, reply) => {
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

  app.post("/v1/lab/runs/:id/reproduce", run("coach"), async (req, reply) => {
    const id = idParam(req, reply);
    if (!id) return;
    const body = parse(reproduceSchema, req.body ?? {}, reply);
    if (!body) return;
    try {
      return reply.code(201).send(await lab.reproduce(id, actor(req), body.rate));
    } catch (e) {
      return fail(reply, e);
    }
  });
}
