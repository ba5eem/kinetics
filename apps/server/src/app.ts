import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from "fastify";
import cors from "@fastify/cors";
import websocket from "@fastify/websocket";
import type { Pool, PoolClient } from "pg";
import { z } from "zod";
import { geoToField } from "@kinetics/field";
import { DEFAULT_PARAMS, sessionMetrics, windowsOf, type MetricParams, type MetricsResponse } from "@kinetics/metrics";
import {
  createSessionEventSchema,
  createSessionSchema,
  registerDeviceSchema,
  telemetryBatchSchema,
  type IngestResponse,
  type LiveDeviceState,
  type LiveMessage,
  type SessionListPage,
  type StoredSample,
  type TrajectoryResponse,
} from "@kinetics/telemetry";
import type { Config } from "./config";
import { installAccess, memberOf, open, orgOf, ownedSession, viewer, coach } from "./auth/access";
import { newId, OWASP_SCRYPT } from "./auth/crypto";
import * as authRepo from "./auth/repo";
import { DEFAULT_AUTH, registerAuthRoutes, type AuthConfig } from "./auth/routes";
import { exportFilename, openExport, type ExportOptions } from "./export";
import type { LabManager } from "./lab/manager";
import { registerLabRoutes } from "./lab/routes";
import { registerAthleteRoutes, sessionOnDataTimeline } from "./athletes";
import { registerTeamRoutes } from "./team";
import { registerObservationRoutes } from "./observations";
import { registerReplayRoutes } from "./replay";
import { registerSpatialRoutes } from "./spatial";
import { registerPlaybookRoutes } from "./playbook";
import { registerExecutionRoutes } from "./execution";
import { bindToRoster, registerTeamsRoutes, seasonContext, syncOpenSessions } from "./teams";
import { fieldForSession, registerFieldRoutes } from "./fields";
import { consentLimit, DEFAULT_ENROLLMENT, recordCoachRegistration, registerEnrollmentRoutes, type EnrollmentConfig } from "./enrollment";
import { LiveHub } from "./live-hub";
import * as repo from "./repo";
import { tx } from "./db";

/** Audit #278: the session list's query. */
const sessionListSchema = z
  .object({
    after: z.string().max(200).optional(),
    limit: z.coerce.number().int().min(1).max(100).default(20),
    state: z.enum(["all", "active", "ended"]).default("all"),
  })
  .strict();
const encodeSessionCursor = (c: repo.SessionCursor) => Buffer.from(JSON.stringify(c)).toString("base64url");
/** A cursor this server made: a Postgres timestamp and a session id, nothing else (it is only a position). */
function decodeSessionCursor(s: string): repo.SessionCursor | null {
  try {
    const v = JSON.parse(Buffer.from(s, "base64url").toString("utf8")) as unknown;
    if (
      Array.isArray(v) &&
      v.length === 2 &&
      typeof v[0] === "string" &&
      /^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2}(\.\d{1,6})?([+-]\d{2}(:?\d{2})?|Z)?$/.test(v[0]) &&
      typeof v[1] === "string" &&
      /^[A-Za-z0-9_-]{1,64}$/.test(v[1])
    )
      return [v[0], v[1]];
  } catch {
    /* not a cursor */
  }
  return null;
}

export interface AppDeps {
  pool: Pool;
  config: Pick<Config, "WEB_ORIGIN" | "LOG_LEVEL">;
  /** Sign-in settings (P07-M01); defaults in DEFAULT_AUTH. Without a setup code, first-run setup is only possible with the CLI. */
  auth?: Partial<AuthConfig>;
  hub?: LiveHub;
  now?: () => Date;
  /** Simulation Lab (P03-M04). Without it the /v1/lab endpoints do not exist. */
  lab?: LabManager;
  /** Enrollment settings (P07-M04); defaults in DEFAULT_ENROLLMENT. */
  enrollment?: Partial<EnrollmentConfig>;
  /** Spatial work budget in athlete-steps (default MAX_ATHLETE_STEPS); tests inject a small one (audit #43). */
  maxSpatialAthleteSteps?: number;
  /** Export paging (audit #7): tests use small pages and a hook between them. */
  exportOptions?: ExportOptions;
  /** Tests only (audit #3): awaited between the live route's snapshot reads and sending the snapshot. */
  liveSnapshotGate?: (sessionId: string) => Promise<void>;
  /** How often live subscriptions re-check their access (ms, default 60 s; audit #269). */
  liveRecheckMs?: number;
  /** Most samples one observations or play-rep read holds (default MAX_METRICS_ROWS); tests use a small cap (audit #18, #82). */
  maxMetricsRows?: number;
}

const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
/** Samples timestamped more than this ahead of server time are rejected (device clock fault). */
export const MAX_CLOCK_AHEAD_MS = 5 * 60 * 1000;
/** Most recent session events sent in a live snapshot. */
export const LIVE_EVENTS = 200;

export async function buildApp(deps: AppDeps): Promise<FastifyInstance> {
  const { pool, config } = deps;
  const hub = deps.hub ?? new LiveHub();
  const now = deps.now ?? (() => new Date());
  const liveSnapshotGate = deps.liveSnapshotGate;
  /** Simulation Lab clocks for the data timeline of active runs (audit #271). */
  const sim = deps.lab ?? null;
  // Simulation Lab sessions are judged by their simulated clock (audit #274).
  if (deps.lab && !hub.simClock) hub.simClock = (id) => deps.lab!.simClockOf(id);
  // A run's session is ended in the database with the run (audit #270); live viewers are told here.
  if (deps.lab) {
    deps.lab.onClosed = (c) => {
      if (c.drillEnd) hub.announce({ type: "event", sessionId: c.sessionId, event: c.drillEnd });
      hub.endSession(c.sessionId, c.endedAt);
    };
  }
  const app = Fastify({ logger: { level: config.LOG_LEVEL }, bodyLimit: 1024 * 1024 });

  const webOrigins = config.WEB_ORIGIN.split(",").map((o) => o.trim()).filter(Boolean);
  // Browsers reach the API through the web server (same origin). CORS only serves token-authenticated tools on other origins.
  await app.register(cors, { origin: webOrigins, methods: ["GET", "POST", "PUT", "DELETE"], credentials: false });
  await app.register(websocket);

  const authConfig: AuthConfig = { ...DEFAULT_AUTH, scrypt: OWASP_SCRYPT, setupCode: null, ...deps.auth };
  const enrollmentConfig: EnrollmentConfig = { ...DEFAULT_ENROLLMENT, ...deps.enrollment };
  installAccess(app, { pool, idleS: authConfig.idleS, webOrigins });

  const parse = <S extends z.ZodType>(schema: S, body: unknown, reply: FastifyReply): z.output<S> | undefined => {
    const r = schema.safeParse(body);
    if (!r.success) {
      void reply.code(400).send({
        error: "invalid_request",
        issues: r.error.issues.map((i) => ({ path: i.path.join("."), message: i.message })),
      });
      return undefined;
    }
    return r.data;
  };

  const sessionIdParam = (req: FastifyRequest, reply: FastifyReply): string | undefined => {
    const id = (req.params as { id?: string }).id ?? "";
    if (!ID_RE.test(id)) {
      void reply.code(400).send({ error: "invalid_session_id" });
      return undefined;
    }
    return id;
  };

  /** Issues a device credential with its audit event, in the caller's transaction (audit #87). */
  const authorizeDevice = async (c: PoolClient, req: FastifyRequest, sessionId: string, deviceId: string, notAfter: Date | null = null) => {
    const p = memberOf(req);
    const issued = await authRepo.issueDeviceCredential(c, { orgId: p.orgId, sessionId, deviceId, issuedBy: authRepo.actorLabel(p), hours: enrollmentConfig.deviceCredentialHours, notAfter });
    await authRepo.audit(c, { orgId: p.orgId, actor: p, action: "device.authorize", outcome: "ok", targetType: "device", targetId: `${sessionId}/${deviceId}` });
    return issued;
  };

  app.setErrorHandler((err: { statusCode?: number; message?: string }, req, reply) => {
    const status = err.statusCode;
    if (status && status >= 400 && status < 500) return reply.code(status).send({ error: err.message ?? "bad_request" });
    req.log.error(err);
    return reply.code(500).send({ error: "internal_error" });
  });

  app.get("/health", open, async () => {
    await pool.query("SELECT 1");
    return { ok: true };
  });

  app.post("/v1/sessions", coach, async (req, reply) => {
    const body = parse(createSessionSchema, req.body, reply);
    if (!body) return;
    if (body.seasonId !== null) {
      // A practice or game of a season: the season must be this organization's, and synthetic teams have synthetic sessions.
      const sc = await seasonContext(pool, body.seasonId);
      if (!sc || sc.orgId !== orgOf(req)) return reply.code(404).send({ error: "season_not_found" });
      if (sc.synthetic !== body.synthetic) return reply.code(422).send({ error: "synthetic_mismatch" });
    }
    const out = await tx(pool, async (c) => {
      // A venue's field (P07-M03): its calibration is copied, so recalibrating later never moves this session. Audit
      // #135: read under a share lock in this transaction, so a concurrent deletion either waits for the session (and
      // then only clears its field_id; the copied calibration stays) or wins first (404 field_not_found, nothing stored).
      let field = body.field;
      if (body.fieldId !== undefined) {
        const fs = await fieldForSession(c, body.fieldId, orgOf(req), body.synthetic, true);
        if ("error" in fs) return fs;
        field = fs.field;
      }
      const s = await repo.createSession(c, body, orgOf(req), field!, body.fieldId ?? null);
      // Its participants: the season's roster now, then while it runs (audit #106).
      if (body.seasonId !== null) await syncOpenSessions(c, body.seasonId);
      await authRepo.audit(c, { orgId: orgOf(req), actor: req.principal, action: "session.create", outcome: "ok", targetType: "session", targetId: s.id, detail: { synthetic: s.synthetic, kind: s.kind, ...(s.team ? { season: s.team.seasonId } : {}), ...(s.venueField ? { field: s.venueField.id } : {}) } });
      return { session: s };
    });
    if ("error" in out) return reply.code(out.status).send({ error: out.error });
    return reply.code(201).send(out.session);
  });

  // Audit #278: every session of the organization can be reached a page at a time (newest first, a stable order for
  // equal start times); `state=active` lists those in progress, whatever their age, and `state=ended` the rest.
  app.get("/v1/sessions", viewer, async (req, reply) => {
    const q = parse(sessionListSchema, req.query ?? {}, reply);
    if (!q) return;
    const after = q.after ? decodeSessionCursor(q.after) : null;
    if (q.after && !after) return reply.code(400).send({ error: "invalid_cursor" });
    const page = await repo.listSessions(pool, orgOf(req), { limit: q.limit, after, state: q.state });
    const body: SessionListPage = { sessions: page.sessions, next: page.next ? encodeSessionCursor(page.next) : null };
    return body;
  });

  app.get("/v1/sessions/:id", ownedSession("viewer"), async (req, reply) => {
    const id = sessionIdParam(req, reply);
    if (!id) return;
    const session = await repo.getSession(pool, id);
    if (!session) return reply.code(404).send({ error: "session_not_found" });
    return { session, devices: await repo.listDevices(pool, id) };
  });

  app.post("/v1/sessions/:id/end", ownedSession("coach"), async (req, reply) => {
    const id = sessionIdParam(req, reply);
    if (!id) return;
    const ended = await tx(pool, async (c) => {
      const r = await repo.endSession(c, id, true);
      if (r?.now) await authRepo.audit(c, { orgId: orgOf(req), actor: req.principal, action: "session.end", outcome: "ok", targetType: "session", targetId: id });
      return r;
    });
    if (!ended) return reply.code(404).send({ error: "session_not_found" });
    hub.endSession(id, ended.endedAt);
    return { endedAt: ended.endedAt };
  });

  // Registering a device authorizes it: the answer carries the device's credential for this session, shown once.
  app.post("/v1/sessions/:id/devices", ownedSession("coach"), async (req, reply) => {
    const id = sessionIdParam(req, reply);
    if (!id) return;
    const body = parse(registerDeviceSchema, req.body, reply);
    if (!body) return;
    const session = await repo.getSession(pool, id);
    if (!session) return reply.code(404).send({ error: "session_not_found" });
    if (session.endedAt) return reply.code(409).send({ error: "session_ended" });
    if (body.synthetic !== session.synthetic) return reply.code(422).send({ error: "synthetic_mismatch" });
    // A device assigned on the season's roster is bound to that athlete (P07-M02).
    const bound = session.team ? await bindToRoster(pool, session.team.seasonId, body) : { device: body, teamId: null };
    const device = bound.device;
    // Registration, its credential and the audit event commit together: a failed audit write leaves no
    // half-registered device, so the coach can simply try again (audit #87).
    const out = await tx(pool, async (c) => {
      const r = await repo.registerDevice(c, id, device, bound.teamId);
      if ("conflict" in r) return r; // the failed insert ended the transaction: its COMMIT rolls back
      await recordCoachRegistration(c, id, r.device.deviceId, memberOf(req));
      return { ...r, ...(await authorizeDevice(c, req, id, r.device.deviceId)) };
    });
    if ("conflict" in out) {
      return reply.code(409).send({ error: out.conflict === "athlete" ? "athlete_already_registered" : "device_already_registered" });
    }
    hub.announce({ type: "device_registered", sessionId: id, device: out.device });
    return reply.code(201).send({ ...out.device, credential: out.credential, credentialExpiresAt: out.expiresAt });
  });

  // A new credential for a device already in the session (e.g. a phone that lost its page); earlier ones stop working.
  app.post("/v1/sessions/:id/devices/:deviceId/credential", ownedSession("coach"), async (req, reply) => {
    const id = sessionIdParam(req, reply);
    if (!id) return;
    const deviceId = (req.params as { deviceId: string }).deviceId;
    if (!ID_RE.test(deviceId)) return reply.code(400).send({ error: "invalid_device_id" });
    const session = await repo.getSession(pool, id);
    if (!session) return reply.code(404).send({ error: "session_not_found" });
    if (session.endedAt) return reply.code(409).send({ error: "session_ended" });
    if (!(await repo.getDevice(pool, id, deviceId))) return reply.code(404).send({ error: "device_not_registered" });
    // Audit #154: a device replaced by a newer one for the same athlete never gets a permission again.
    if ((await pool.query("SELECT 1 FROM session_device WHERE session_id = $1 AND device_id = $2 AND replaced_at IS NOT NULL", [id, deviceId])).rowCount) {
      return reply.code(409).send({ error: "device_replaced" });
    }
    // A device enrolled on the strength of consent gets a permission only while that consent lasts (audit #151):
    // renewing it is a deliberate step, and never outlives the consent's last covered day.
    const out = await tx(pool, async (c) => {
      const limit = await consentLimit(c, id, deviceId);
      if ("refused" in limit) return limit;
      return authorizeDevice(c, req, id, deviceId, limit.notAfter);
    });
    if ("refused" in out) return reply.code(422).send({ error: out.refused });
    return reply.code(201).send({ deviceId, credential: out.credential, credentialExpiresAt: out.expiresAt });
  });

  // Session events (P04-M01): marks and drills, on the session's data timeline.
  app.get("/v1/sessions/:id/events", ownedSession("viewer"), async (req, reply) => {
    const id = sessionIdParam(req, reply);
    if (!id) return;
    if (!(await repo.getSession(pool, id))) return reply.code(404).send({ error: "session_not_found" });
    return { events: await repo.listEvents(pool, id) };
  });

  app.post("/v1/sessions/:id/events", ownedSession("coach"), async (req, reply) => {
    const id = sessionIdParam(req, reply);
    if (!id) return;
    const body = parse(createSessionEventSchema, req.body, reply);
    if (!body) return;
    const session = await repo.getSession(pool, id);
    if (!session) return reply.code(404).send({ error: "session_not_found" });
    // Events are recorded during the session, like the telemetry they annotate.
    if (session.endedAt) return reply.code(409).send({ error: "session_ended" });
    if (body.deviceId !== null && !(await repo.getDevice(pool, id, body.deviceId))) {
      return reply.code(404).send({ error: "device_not_registered" });
    }
    const received = now();
    const t = body.t === undefined ? received : new Date(body.t);
    if (t.getTime() - received.getTime() > MAX_CLOCK_AHEAD_MS) return reply.code(422).send({ error: "event_time_in_future" });
    const event = await repo.addEvent(pool, id, body, t);
    hub.announce({ type: "event", sessionId: id, event });
    return reply.code(201).send(event);
  });

  // Devices send telemetry with their own credential, which is valid for one device in one session only.
  app.post("/v1/telemetry", { config: { access: "device" } }, async (req, reply) => {
    const batch = parse(telemetryBatchSchema, req.body, reply);
    if (!batch) return;
    const p = req.principal;
    if (p?.kind !== "device" || p.sessionId !== batch.sessionId || p.deviceId !== batch.deviceId) {
      return reply.code(403).send({ error: "credential_not_for_this_device" });
    }
    const session = await repo.getSession(pool, batch.sessionId);
    if (!session) return reply.code(404).send({ error: "session_not_found" });
    // Tracking happens only during an authorised session; it ends when the session ends. After the end, a device
    // may still upload what it measured *during* its authorized interval (P08-M04: a phone that was offline when the
    // coach ended the session), for as long as its credential lasts; anything measured after the end, or before the
    // device was registered, is refused. The cutoff is applied by insertSamples under the session lock (audit #227,
    // #228); this early answer only saves work when the batch is entirely after an end already committed.
    const samples = batch.samples;
    if (session.endedAt) {
      const end = Date.parse(session.endedAt);
      const afterEnd = samples.filter((s) => Date.parse(s.t) > end).length;
      if (afterEnd === samples.length) return reply.code(409).send({ error: "session_ended", afterEnd, beforeStart: 0 });
    }
    const device = await repo.getDevice(pool, batch.sessionId, batch.deviceId);
    if (!device) return reply.code(404).send({ error: "device_not_registered" });
    // Synthetic and real data never mix within a session.
    if (samples.some((s) => s.synthetic !== session.synthetic)) {
      return reply.code(422).send({ error: "synthetic_mismatch" });
    }

    const receivedAt = now();
    // Device clocks may drift, but a sample far in the future would pin "newest" forever.
    // (After the end such a sample is simply refused as measured after it.)
    const knownEnd = session.endedAt ? Date.parse(session.endedAt) : null;
    const futureSeqs = samples
      .filter((s) => Date.parse(s.t) - receivedAt.getTime() > MAX_CLOCK_AHEAD_MS && !(knownEnd !== null && Date.parse(s.t) > knownEnd))
      .map((s) => s.seq);
    if (futureSeqs.length > 0) {
      return reply.code(422).send({ error: "sample_time_in_future", seqs: futureSeqs.slice(0, 20) });
    }

    const rows: repo.SampleRow[] = samples.map((s) => {
      let xy: { x: number; y: number } | null = null;
      let positionInput: repo.SampleRow["positionInput"] = null;
      if (s.lat !== null && s.lon !== null) {
        xy = geoToField({ lat: s.lat, lon: s.lon }, session.field);
        positionInput = "geographic";
      } else if (s.x !== null && s.y !== null) {
        xy = { x: s.x, y: s.y };
        positionInput = "field";
      }
      return {
        seq: s.seq,
        deviceTime: new Date(s.t),
        lat: s.lat,
        lon: s.lon,
        x: xy ? xy.x : null,
        y: xy ? xy.y : null,
        positionInput,
        hAcc: s.hAcc,
        speed: s.speed,
        speedAcc: s.speedAcc,
        heading: s.heading,
        headingAcc: s.headingAcc,
        hr: s.hr,
        battery: s.battery,
        source: s.source,
        synthetic: s.synthetic,
      };
    });
    const { inserted, accepted, counters, endedAt, afterEnd, beforeStart } = await repo.insertSamples(pool, batch.sessionId, batch.deviceId, receivedAt, rows);
    const considered = rows.length - afterEnd - beforeStart;
    // Ended, and nothing in the batch was measured inside the device's authorized interval: refused as a whole.
    if (endedAt && considered === 0) return reply.code(409).send({ error: "session_ended", afterEnd, beforeStart });

    // Exactly the rows PostgreSQL stored: a discarded duplicate never reaches the live view (audit #4).
    const stored: StoredSample[] = accepted
      .map((r) => ({
        seq: r.seq, t: r.deviceTime.toISOString(), receivedAt: receivedAt.toISOString(),
        lat: r.lat, lon: r.lon, positionInput: r.positionInput, x: r.x, y: r.y, hAcc: r.hAcc, speed: r.speed,
        heading: r.heading, hr: r.hr, hrSource: r.hr === null ? null : r.source.hr, battery: r.battery, synthetic: r.synthetic,
      }));
    // A late upload goes to storage (replay, reports); the live view of an ended session is not updated. The
    // decision uses the end read under the session lock (audit #227), and the hub ignores publications for a
    // session it was told has ended, should this one arrive after that.
    if (!endedAt) hub.publish(batch.sessionId, batch.deviceId, device.expectedIntervalS, stored, counters);

    const res: IngestResponse = endedAt
      ? { accepted: inserted.size, duplicates: considered - inserted.size, sessionEnded: true, afterEnd, beforeStart }
      : { accepted: inserted.size, duplicates: rows.length - inserted.size };
    return reply.code(202).send(res);
  });

  // P08-R01 (#204): a device asks whether it may still record, without sending a reading (a phone standing still,
  // or indoors without GPS, has nothing to send). The same answers as telemetry: 401 when the credential was
  // revoked or expired (the access hook), 404 when the session or device is gone, 409 once the session ended.
  // It reveals nothing beyond what the credential already allows (its own session's state).
  app.get("/v1/device/session", { config: { access: "device" } }, async (req, reply) => {
    const p = req.principal;
    if (p?.kind !== "device") return reply.code(403).send({ error: "forbidden" });
    const session = await repo.getSession(pool, p.sessionId);
    if (!session) return reply.code(404).send({ error: "session_not_found" });
    if (!(await repo.getDevice(pool, p.sessionId, p.deviceId))) return reply.code(404).send({ error: "device_not_registered" });
    if (session.endedAt) return reply.code(409).send({ error: "session_ended" });
    return reply.send({ sessionId: p.sessionId, deviceId: p.deviceId, state: "active" });
  });

  app.get("/v1/sessions/:id/trajectory", ownedSession("viewer"), async (req, reply) => {
    const id = sessionIdParam(req, reply);
    if (!id) return;
    const { deviceId, since, stepMs: step } = req.query as { deviceId?: string; since?: string; stepMs?: string };
    if (deviceId !== undefined && !ID_RE.test(deviceId)) return reply.code(400).send({ error: "invalid_device_id" });
    // P04-M02, for the live view's recent history: `since` keeps samples at or after this device time;
    // `stepMs` keeps one sample per device per step of device time (thinning, never averaging).
    if (since !== undefined && !z.iso.datetime().safeParse(since).success) return reply.code(400).send({ error: "invalid_since" });
    const stepMs = step === undefined ? undefined : Number(step);
    if (stepMs !== undefined && (!Number.isInteger(stepMs) || stepMs < 50 || stepMs > 60_000)) return reply.code(400).send({ error: "invalid_step" });
    const session = await repo.getSession(pool, id);
    if (!session) return reply.code(404).send({ error: "session_not_found" });
    const [devices, { byDevice, truncated }] = await Promise.all([repo.listDevices(pool, id), repo.trajectory(pool, id, deviceId, undefined, since, stepMs)]);
    const res: TrajectoryResponse = {
      sessionId: id,
      devices: devices
        .filter((d) => deviceId === undefined || d.deviceId === deviceId)
        .map((d) => ({
          deviceId: d.deviceId, athleteId: d.athleteId, athleteLabel: d.athleteLabel,
          samples: byDevice.get(d.deviceId) ?? [],
        })),
      truncated,
    };
    return res;
  });

  // Foundational metrics (P05-M01, docs/metrics.md), computed from stored telemetry on request.
  //   window: "session" (default) or a drill_start event id
  //   hrMax:  "<deviceId>:<bpm>,…" maximum heart rate per athlete for zones and load (100–240 bpm)
  //   vHsr, vSprint: speed thresholds, m/s (2–12)
  app.get("/v1/sessions/:id/metrics", ownedSession("viewer"), async (req, reply) => {
    const id = sessionIdParam(req, reply);
    if (!id) return;
    const q = req.query as { window?: string; hrMax?: string; vHsr?: string; vSprint?: string };
    const windowId = q.window ?? "session";
    if (!ID_RE.test(windowId)) return reply.code(400).send({ error: "invalid_window" });
    const hrMax = new Map<string, number>();
    for (const part of (q.hrMax ?? "").split(",").filter(Boolean)) {
      const [dev, bpm] = part.split(":");
      const n = Number(bpm);
      if (!dev || !ID_RE.test(dev) || !Number.isInteger(n) || n < 100 || n > 240) return reply.code(400).send({ error: "invalid_hr_max" });
      hrMax.set(dev, n);
    }
    const params: MetricParams = { ...DEFAULT_PARAMS };
    for (const k of ["vHsr", "vSprint"] as const) {
      if (q[k] === undefined) continue;
      const n = Number(q[k]);
      if (!Number.isFinite(n) || n < 2 || n > 12) return reply.code(400).send({ error: `invalid_${k}` });
      params[k] = n;
    }
    if (params.vSprint < params.vHsr) return reply.code(400).send({ error: "sprint_below_hsr" });
    const stored = await repo.getSession(pool, id);
    if (!stored) return reply.code(404).send({ error: "session_not_found" });
    const tl = await sessionOnDataTimeline(pool, stored, sim);
    const session = tl.session;
    const t = now().getTime();
    const [devices, events] = await Promise.all([repo.listDevices(pool, id), repo.listEvents(pool, id)]);
    const windows = windowsOf(session, events, tl.nowMs(t));
    const window = windows.find((w) => w.id === windowId);
    if (!window) return reply.code(404).send({ error: "window_not_found" });
    // Read a little either side: speeds at the edges, and heart-rate recovery after the window.
    const from = new Date(Date.parse(window.from) - 5_000);
    const to = new Date(Date.parse(window.to) + (params.hrrSpanS + 10) * 1000);
    const { byDevice, truncated } = await repo.samplesBetween(pool, id, from, to);
    const res: MetricsResponse = sessionMetrics({ session, devices, samples: byDevice, window, windows, params, hrMax, truncated, now: t });
    return res;
  });

  app.get("/v1/sessions/:id/live", { websocket: true, ...ownedSession("viewer") }, async (socket, req) => {
    const id = (req.params as { id?: string }).id ?? "";
    if (!ID_RE.test(id)) {
      socket.close(4404, "session_not_found");
      return;
    }
    // Bound to the sign-in or token that opened it (audit #269): ends when that access ends, and never extends it.
    const p = req.principal!;
    const grant = { keys: authRepo.accessKeys(p), expiresAt: null as number | null, check: () => authRepo.accessDeadline(pool, p, authConfig.idleS) };
    // Registered before the snapshot is read (audit #3): what is published meanwhile is held, then sent once after it.
    const pending = hub.open(id, socket, grant);
    socket.on("close", pending.cancel);
    socket.on("error", pending.cancel);
    try {
      const access = await grant.check();
      if (!access) {
        pending.cancel();
        socket.close(4401, "access_ended");
        return;
      }
      grant.expiresAt = access.expiresAt;
      const session = await repo.getSession(pool, id);
      if (!session) {
        pending.cancel();
        socket.close(4404, "session_not_found");
        return;
      }
      const [devices, latest, received, events] = await Promise.all([
        repo.listDevices(pool, id),
        repo.latestPerDevice(pool, id),
        repo.lastReceivedPerDevice(pool, id),
        repo.listEvents(pool, id, LIVE_EVENTS),
      ]);
      if (session.endedAt) hub.markEnded(id);
      const states: LiveDeviceState[] = devices.map((d) => {
        const lastReceivedAt = received.get(d.deviceId) ?? null;
        const l = latest.get(d.deviceId) ?? null;
        if (!session.endedAt) {
          hub.ensureDevice(id, d.deviceId, d.expectedIntervalS, { latest: l, lastReceivedAt: lastReceivedAt?.getTime() ?? null });
        }
        return {
          ...d,
          state: session.endedAt ? "offline" : (hub.deviceState(id, d.deviceId) ?? "offline"),
          lastReceivedAt: lastReceivedAt ? lastReceivedAt.toISOString() : null,
          measuredAt: session.endedAt ? (l ? l.t : null) : hub.measuredAt(id, d.deviceId),
          latest: l,
        };
      });
      await liveSnapshotGate?.(id);
      pending.ready({ type: "snapshot", sessionId: id, endedAt: session.endedAt, devices: states, events });
    } catch (e) {
      pending.cancel();
      req.log.error(e);
      socket.close(1011, "internal_error");
    }
  });

  // Export (P03-M04): every sample of a session, with provenance and the synthetic flag on every row.
  // Coaches only, and audited: an export is a copy of the data leaving the system.
  app.get("/v1/sessions/:id/export", ownedSession("coach"), async (req, reply) => {
    const id = sessionIdParam(req, reply);
    if (!id) return;
    const format = (req.query as { format?: string }).format ?? "csv";
    if (format !== "csv" && format !== "json") return reply.code(400).send({ error: "invalid_format" });
    // One consistent snapshot of the session, its devices, events and every sample (audit #7).
    const snap = await openExport(pool, id, deps.exportOptions);
    if (!snap) return reply.code(404).send({ error: "session_not_found" });
    const { session } = snap;
    // Audit #94: `session.export` records that the export was authorized and started; `session.export_end`, with the
    // same exportId, records how it ended: `ok` once the server handed the last byte to the connection, `failed` when
    // the download was interrupted or the read failed. Neither records the content, nor that a person opened the file.
    const exportId = newId("exp");
    const base = { orgId: orgOf(req), actor: req.principal, targetType: "session", targetId: id } as const;
    try {
      await authRepo.audit(pool, { ...base, action: "session.export", outcome: "ok", detail: { exportId, format, synthetic: session.synthetic } });
    } catch (e) {
      await snap.close();
      throw e;
    }
    const body = snap.stream(format);
    let streamFailed = false;
    body.on("error", () => {
      streamFailed = true;
    });
    reply.raw.once("close", () => {
      const sent = reply.raw.writableFinished && !streamFailed;
      void authRepo
        .audit(pool, { ...base, action: "session.export_end", outcome: sent ? "ok" : "failed", detail: sent ? { exportId } : { exportId, reason: streamFailed ? "error" : "interrupted" } })
        .catch((e: unknown) => req.log.error(e));
    });
    return reply
      .header("content-type", format === "csv" ? "text/csv; charset=utf-8" : "application/json; charset=utf-8")
      .header("content-disposition", `attachment; filename="${exportFilename(session, format)}"`)
      .header("x-kinetics-synthetic", String(session.synthetic))
      .send(body);
  });

  registerAuthRoutes(app, { pool, config: authConfig, parse, now, accessChange: (key, change) => hub.revalidate(key, change) });
  registerAthleteRoutes(app, { pool, now, sim });
  registerTeamRoutes(app, { pool, now, sim });
  registerObservationRoutes(app, { pool, now, maxRows: deps.maxMetricsRows, sim });
  registerReplayRoutes(app, { pool });
  registerSpatialRoutes(app, { pool, now, sim, maxAthleteSteps: deps.maxSpatialAthleteSteps });
  registerPlaybookRoutes(app, { pool, parse });
  registerExecutionRoutes(app, { pool, now, parse, sim, maxRows: deps.maxMetricsRows });
  registerTeamsRoutes(app, { pool, now, parse });
  registerFieldRoutes(app, { pool, parse });
  registerEnrollmentRoutes(app, { pool, parse, hub, config: enrollmentConfig });

  if (deps.lab) registerLabRoutes(app, { pool, lab: deps.lab, parse });

  // Live subscriptions re-check their access now and then (audit #269), which also catches changes made outside
  // this process (the admin command line). Changes made through the API end them at once.
  let recheck: NodeJS.Timeout | null = null;
  app.addHook("onReady", async () => {
    hub.start();
    recheck = setInterval(() => void hub.revalidateAll().catch((e: Error) => app.log.error(e)), deps.liveRecheckMs ?? 60_000);
    recheck.unref?.();
  });
  app.addHook("onClose", async () => {
    if (recheck) clearInterval(recheck);
    await deps.lab?.close();
    hub.stop();
  });
  return app;
}
