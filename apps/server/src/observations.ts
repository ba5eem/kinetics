import { ownedSession } from "./auth/access";
import type { FastifyInstance } from "fastify";
import type { Pool } from "pg";
import { METRICS_VERSION, OBSERVATIONS_VERSION, RULES, observe, type MetricParams, type MetricsWindow, type Observation, type RuleCheck, type RuleDef } from "@kinetics/metrics";
import type { SessionSummary } from "@kinetics/telemetry";
import { sessionEntries } from "./team";
import type { SimClocks } from "./athletes";

/*
 * P05-M04: explainable coaching observations (docs/observations.md). Computed on request from the
 * same per-device window values as the team report, by the documented rules in @kinetics/metrics.
 */

export interface ObservationsResponse {
  version: string;
  metricsVersion: string;
  computedAt: string;
  session: SessionSummary;
  windows: MetricsWindow[];
  params: MetricParams;
  rules: RuleDef[];
  observations: Observation[];
  checks: RuleCheck[];
  /** Athletes registered in the session (one device each). */
  athletes: number;
  truncated: boolean;
  /**
   * When truncated: every sample before this device time was read. Windows ending at or after it are
   * incomplete and no rule looked at them (checks list them as "truncated"; audit #18). Null otherwise.
   */
  completeBefore: string | null;
}

export function registerObservationRoutes(app: FastifyInstance, deps: { pool: Pool; now: () => Date; maxRows?: number; sim?: SimClocks | null }) {
  const { pool, now } = deps;
  app.get("/v1/sessions/:id/observations", ownedSession("viewer"), async (req, reply) => {
    const r = await sessionEntries(pool, req.params as { id: string }, req.query as { vHsr?: string; vSprint?: string }, now().getTime(), deps.maxRows, deps.sim);
    if ("error" in r) return reply.code(r.status).send({ error: r.error });
    const completeBefore = r.completeBefore?.toISOString() ?? null;
    const { observations, checks } = observe(r.entries, r.windows, { completeBefore });
    const res: ObservationsResponse = {
      version: OBSERVATIONS_VERSION,
      metricsVersion: METRICS_VERSION,
      computedAt: new Date(r.t).toISOString(),
      session: r.session,
      windows: r.windows,
      params: r.params,
      rules: RULES,
      observations,
      checks,
      athletes: new Set(r.entries.map((e) => e.deviceId)).size,
      truncated: r.truncated,
      completeBefore,
    };
    return res;
  });
}
