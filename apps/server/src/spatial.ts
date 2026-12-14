import { ownedSession } from "./auth/access";
import type { FastifyInstance } from "fastify";
import type { Pool } from "pg";
import {
  athleteSpatial,
  METRICS_VERSION,
  SPATIAL_PARAMS,
  SPATIAL_VERSION,
  stepsIn,
  windowsOf,
  type SpatialParams,
  type SpatialResponse,
  type SpatialWindow,
} from "@kinetics/metrics";
import { sessionOnDataTimeline, type SimClocks } from "./athletes";
import { sendJson } from "./replay";
import * as repo from "./repo";

/*
 * P06-M02: spatial analytics (docs/spatial.md, telemetry schema §6g). Per athlete, from stored positions:
 * time, distance and high-speed distance per 5-yard square and per region, coverage, typical area,
 * one snapshot per second for spacing, and the simplified route. Groups (team, position, chosen
 * athletes) are summed by the coaching app from these values, so changing the group needs no request.
 */

const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
/** Shortest time range, s. */
export const MIN_RANGE_S = 1;
/** Longest time range, s. */
export const MAX_RANGE_S = 6 * 3600;
/** Most routes in one response. */
export const MAX_ROUTES = 4;

export function registerSpatialRoutes(app: FastifyInstance, deps: { pool: Pool; now: () => Date; sim?: SimClocks | null }) {
  const { pool, now } = deps;

  //   window: "session" (default) or a drill_start event id
  //   from, to: ISO 8601 device times of a range inside the session (instead of window)
  //   vHsr: high-speed threshold, m/s (2–12)
  //   routes: device ids (at most 4, comma-separated) whose routes to include; the others' routes are empty
  //           (a route keeps every stored position to within 25 cm, so it is most of the response's size)
  app.get("/v1/sessions/:id/spatial", ownedSession("viewer"), async (req, reply) => {
    const id = (req.params as { id?: string }).id ?? "";
    if (!ID_RE.test(id)) return reply.code(400).send({ error: "invalid_session_id" });
    const q = req.query as { window?: string; from?: string; to?: string; vHsr?: string; routes?: string };
    const routes = (q.routes ?? "").split(",").filter(Boolean);
    if (routes.length > MAX_ROUTES || routes.some((r) => !ID_RE.test(r))) return reply.code(400).send({ error: "invalid_routes" });
    const windowId = q.window ?? "session";
    if (!ID_RE.test(windowId)) return reply.code(400).send({ error: "invalid_window" });
    const params: SpatialParams = { ...SPATIAL_PARAMS };
    if (q.vHsr !== undefined) {
      const n = Number(q.vHsr);
      if (!Number.isFinite(n) || n < 2 || n > 12) return reply.code(400).send({ error: "invalid_vHsr" });
      params.vHsr = n;
    }
    const range = q.from !== undefined || q.to !== undefined;
    const rf = range ? Date.parse(q.from ?? "") : NaN;
    const rt = range ? Date.parse(q.to ?? "") : NaN;
    if (range && (!Number.isFinite(rf) || !Number.isFinite(rt) || rt - rf < MIN_RANGE_S * 1000 || rt - rf > MAX_RANGE_S * 1000)) return reply.code(400).send({ error: "invalid_range" });

    const stored = await repo.getSession(pool, id);
    if (!stored) return reply.code(404).send({ error: "session_not_found" });
    const tl = await sessionOnDataTimeline(pool, stored, deps.sim);
    const session = tl.session;
    const t = now().getTime();
    const [devices, events] = await Promise.all([repo.listDevices(pool, id), repo.listEvents(pool, id)]);
    const windows: SpatialWindow[] = windowsOf(session, events, tl.nowMs(t));
    let window: SpatialWindow | undefined;
    if (range) {
      // Any stretch of this session's own samples (a replay range can start before the session was opened, when devices sent earlier data).
      window = { id: "range", kind: "range", label: null, from: new Date(rf).toISOString(), to: new Date(rt).toISOString(), open: false };
    } else {
      window = windows.find((w) => w.id === windowId);
      if (!window) return reply.code(404).send({ error: "window_not_found" });
    }
    const from = Date.parse(window.from);
    const to = Date.parse(window.to);
    // A little either side, so speeds from positions at the edges have neighbours.
    const { byDevice, truncated } = await repo.samplesBetween(pool, id, new Date(from - 5_000), new Date(to + 5_000));
    const res: SpatialResponse = {
      version: SPATIAL_VERSION,
      metricsVersion: METRICS_VERSION,
      computedAt: new Date(t).toISOString(),
      sessionId: id,
      sessionName: session.name,
      synthetic: session.synthetic,
      window,
      windows,
      params,
      steps: stepsIn(from, to, params.stepS),
      truncated,
      athletes: devices.map((d) => ({
        deviceId: d.deviceId,
        athleteId: d.athleteId,
        athleteLabel: d.athleteLabel,
        marker: d.marker,
        team: d.team,
        playingPosition: d.playingPosition,
        synthetic: d.synthetic,
        expectedIntervalS: d.expectedIntervalS,
        ...athleteSpatial({ samples: byDevice.get(d.deviceId) ?? [], from, to, expectedIntervalS: d.expectedIntervalS, params, route: routes.includes(d.deviceId) }),
      })),
    };
    return sendJson(req, reply, res);
  });
}
