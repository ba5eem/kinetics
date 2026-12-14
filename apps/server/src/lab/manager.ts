import type { Pool } from "pg";
import { SYNTHETIC_DEMO_FIELD } from "@kinetics/field";
import {
  SCENARIOS,
  SimClock,
  buildLabRoster,
  createSyntheticSession,
  labProfile,
  labSimStartMs,
  postSessionEvent,
  maxRateFor,
  runPhantomSquad,
  validateLabSpec,
  type LabRunSpec as SimLabRunSpec,
  type PhantomDevice,
  type PhantomResult,
  type PhantomSpec,
} from "@kinetics/simulator";
import type { LabInjection, LabPreview, LabRun, LabRunResult, LabRunSpec, LabRunStatus } from "@kinetics/telemetry";
import * as repo from "./repo";
import * as auth from "../auth/repo";

/**
 * P03-M04 — runs Simulation Lab simulations inside the API process.
 *
 * A run is a squad of phantom devices (P03-M01…M03) driven by a SimClock. The
 * devices send their telemetry to this server's own production ingestion API
 * over HTTP, exactly like the CLI simulator; nothing is written to the telemetry
 * tables directly. Every run gets a NEW synthetic session in the organization of
 * the person who started it (P07-M01): the run acts through an internal API token
 * of that person's account (coach role, revoked when the run ends), and each
 * phantom sends with the device credential it received when it was registered.
 */

export class LabError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message?: string,
  ) {
    super(message ?? code);
  }
}

/** At most this many runs at once (each has its own work budget; docs/simulation-lab.md §5). */
export const LAB_MAX_ACTIVE_RUNS = 2;

interface Active {
  sessionId: string;
  clock: SimClock;
  ac: AbortController;
  roster: PhantomSpec[];
  devices: Map<string, PhantomDevice>;
  simStartMs: number;
  maxRate: number;
  ending: LabRunStatus | null;
  done: Promise<void>;
}

/** Who starts a run: the run acts as this account, in this organization. */
export interface LabActor {
  orgId: string;
  accountId: string;
}

export interface LabManagerOptions {
  pool: Pool;
  /** This server's own base URL (set once it listens). */
  baseUrl?: string;
  log?: { warn: (msg: string) => void; error: (msg: string) => void };
}

export class LabManager {
  baseUrl: string | null;
  /** Told when a run's session was ended (the app tells live viewers). */
  onClosed: ((closed: repo.RunClosed) => void) | null = null;
  private readonly active = new Map<string, Active>();
  /** Runs being set up (counted against the limit before they are active). */
  private starting = 0;
  private readonly pool: Pool;
  private readonly log: NonNullable<LabManagerOptions["log"]>;

  constructor(o: LabManagerOptions) {
    this.pool = o.pool;
    this.baseUrl = o.baseUrl ?? null;
    this.log = o.log ?? { warn: () => {}, error: () => {} };
  }

  /** The run's way into the API: an internal token of the actor's account, coach role at most. */
  private async target(actor: LabActor, name: string): Promise<{ baseUrl: string; token: string; tokenId: string; name: string }> {
    if (!this.baseUrl) throw new LabError(503, "lab_not_ready", "the server is not listening yet");
    const { token, secret } = await auth.createApiToken(this.pool, {
      orgId: actor.orgId, accountId: actor.accountId, name: `Simulation Lab: ${name}`.slice(0, 80), role: "coach",
      expiresAt: new Date(Date.now() + 7 * 86_400_000), internal: true,
    });
    return { baseUrl: this.baseUrl, token: secret, tokenId: token.id, name: token.name };
  }

  /**
   * On startup: runs a previous process left active cannot continue, and their tokens are revoked. Runs whose
   * closing did not complete (their session is still open) are closed (audit #270).
   */
  async recover() {
    await auth.revokeInternalTokens(this.pool);
    return repo.interruptOrphans(this.pool);
  }

  async start(input: {
    name: string;
    spec: LabRunSpec;
    team: { id: string; name: string } | null;
    rate: number;
    reproducedFrom?: string;
    simStartMs?: number;
    actor: LabActor;
  }): Promise<LabRun> {
    if (this.active.size + this.starting >= LAB_MAX_ACTIVE_RUNS) {
      throw new LabError(409, "too_many_runs", `at most ${LAB_MAX_ACTIVE_RUNS} simulations can run at once; stop one first`);
    }
    this.starting++;
    try {
      return await this.launch(input);
    } finally {
      this.starting--;
    }
  }

  private async launch(input: Parameters<LabManager["start"]>[0]): Promise<LabRun> {
    const spec = input.spec as unknown as SimLabRunSpec;
    const problems = validateLabSpec(spec);
    if (problems.length) throw new LabError(400, "invalid_run", problems.join("; "));
    let built: ReturnType<typeof buildLabRoster>;
    try {
      built = buildLabRoster(spec, SYNTHETIC_DEMO_FIELD, input.team?.name);
    } catch (e) {
      throw new LabError(400, "invalid_run", (e as Error).message);
    }
    const { roster, durationS, samplesPerDevice } = built;
    const maxRate = maxRateFor(roster.length, labProfile(spec.device));
    if (input.rate > maxRate) {
      throw new LabError(400, "too_fast", `${roster.length} devices at ${spec.device.samplingHz} Hz allow at most ${fmtRate(maxRate)}× (the lab's work budget)`);
    }
    const target = await this.target(input.actor, input.name);
    const revoke = () => auth.revokeApiToken(this.pool, input.actor.orgId, target.tokenId).catch((e: Error) => this.log.error(e.message));
    // Through the production API: a new SYNTHETIC session (purpose synthetic_demo) with every phantom registered.
    let session: Awaited<ReturnType<typeof createSyntheticSession>>;
    try {
      session = await createSyntheticSession(target, { name: `${input.name} · Simulation Lab`, field: SYNTHETIC_DEMO_FIELD, roster });
    } catch (e) {
      await revoke();
      throw e;
    }
    const simStartMs = input.simStartMs ?? labSimStartMs(Date.now(), durationS);
    const row = await repo.insertRun(this.pool, {
      id: repo.newRunId(),
      name: input.name,
      session_id: session.id,
      spec: input.spec,
      team: input.team,
      sim_start: new Date(simStartMs),
      duration_s: durationS,
      devices: roster.map((s, index) => ({ index, deviceId: s.deviceId, athleteLabel: s.athleteLabel, marker: s.marker, role: s.role })),
      rate: input.rate,
      reproduced_from: input.reproducedFrom ?? null,
    });

    // The drill on the session's timeline (P04-M01): the scenario, from the simulated start.
    const drill = spec.play ? `Play: ${spec.play.name} (synthetic)` : `${SCENARIOS[spec.scenario].title} (synthetic)`;
    await postSessionEvent(target, session.id, { kind: "drill_start", t: new Date(simStartMs).toISOString(), label: drill, source: "simulator" }).catch(
      (e: Error) => this.log.warn(`lab ${row.id}: could not record the drill: ${e.message}`),
    );

    const clock = new SimClock({ startMs: simStartMs, rate: input.rate });
    const ac = new AbortController();
    const act: Active = { sessionId: session.id, clock, ac, roster, devices: new Map(), simStartMs, maxRate, ending: null, done: Promise.resolve() };
    this.active.set(row.id, act);
    act.done = (async () => {
      let results: PhantomResult[] = [];
      let error: string | null = null;
      try {
        results = await runPhantomSquad({
          target,
          sessionId: session.id,
          roster,
          field: SYNTHETIC_DEMO_FIELD,
          count: samplesPerDevice,
          startMs: simStartMs,
          now: clock.now,
          sleep: clock.sleep,
          signal: ac.signal,
          onDevice: (d, s) => act.devices.set(s.deviceId, d),
          onEvent: (e) => {
            if (e.kind === "error" || e.kind === "rejected") this.log.warn(`lab ${row.id} ${e.deviceId} seq ${e.seq} ${e.kind}: ${e.detail ?? ""}`);
          },
        });
      } catch (e) {
        error = (e as Error).message;
        this.log.error(`lab ${row.id} failed: ${error}`);
      }
      const simElapsedS = Math.min(durationS, Math.max(0, (clock.now() - simStartMs) / 1000));
      this.active.delete(row.id);
      const status: LabRunStatus = error ? "failed" : (act.ending ?? "completed");
      // The drill's end, the session's end (audited) and the run's status commit together, directly in the database
      // (audit #270): at shutdown this server no longer answers its own HTTP requests.
      try {
        const closed = await repo.closeRun(this.pool, row.id, {
          status, result: summarise(results, simElapsedS), error, simElapsedS,
          actor: { kind: "token", orgId: input.actor.orgId, accountId: input.actor.accountId, tokenId: target.tokenId, name: target.name, role: "coach" },
        });
        if (closed) this.onClosed?.(closed);
      } catch (e) {
        // Left open: the next start closes it (recover), without repeating what was recorded.
        this.log.error(`lab ${row.id}: could not close the run: ${(e as Error).message}`);
      }
      await revoke();
    })();
    return this.view(row);
  }

  /** What a spec would run (devices, length, highest speed) without starting it. */
  preview(spec: LabRunSpec): LabPreview {
    const sim = spec as unknown as SimLabRunSpec;
    const problems = validateLabSpec(sim);
    if (problems.length) throw new LabError(400, "invalid_run", problems.join("; "));
    let built: ReturnType<typeof buildLabRoster>;
    try {
      built = buildLabRoster(sim, SYNTHETIC_DEMO_FIELD);
    } catch (e) {
      throw new LabError(400, "invalid_run", (e as Error).message);
    }
    return {
      devices: built.roster.map((s, index) => ({ index, deviceId: s.deviceId, athleteLabel: s.athleteLabel, marker: s.marker, role: s.role })),
      durationS: built.durationS,
      maxRate: maxRateFor(built.roster.length, labProfile(sim.device)),
    };
  }

  async control(id: string, c: { action: "pause" | "resume" | "stop" } | { action: "speed"; rate: number }): Promise<LabRun> {
    const act = this.requireActive(id);
    switch (c.action) {
      case "pause":
        act.clock.pause();
        await repo.setRunState(this.pool, id, { status: "paused" });
        break;
      case "resume":
        act.clock.resume();
        await repo.setRunState(this.pool, id, { status: "running" });
        break;
      case "speed":
        if (c.rate > act.maxRate) throw new LabError(400, "too_fast", `this run allows at most ${fmtRate(act.maxRate)}×`);
        act.clock.setRate(c.rate);
        await repo.setRunState(this.pool, id, { rate: c.rate });
        break;
      case "stop":
        act.ending = "stopped";
        act.ac.abort();
        act.clock.releaseAll();
        await act.done;
        break;
    }
    return this.get(id) as Promise<LabRun>;
  }

  /** Disconnects one device from its next sample on. Recorded, so a reproduction does the same. */
  async disconnect(id: string, device: number, durationS: number | null): Promise<LabInjection> {
    const act = this.requireActive(id);
    const spec = act.roster[device];
    if (!spec) throw new LabError(400, "unknown_device", `this run has ${act.roster.length} devices`);
    const d = act.devices.get(spec.deviceId);
    if (!d || d.stopped) throw new LabError(409, "device_not_running", "that device is not running");
    const o = d.addOutage(durationS);
    const inj: LabInjection = { device, atS: o.atS, durationS: o.durationS, wallAt: new Date().toISOString() };
    await repo.addInjection(this.pool, id, inj);
    return inj;
  }

  /** A new run with the same specification, simulated start and injected failures. */
  async reproduce(id: string, actor: LabActor, rate?: number): Promise<LabRun> {
    const row = await repo.getRun(this.pool, id);
    if (!row) throw new LabError(404, "run_not_found");
    if (this.active.has(id)) throw new LabError(409, "run_active", "wait until the run ends (or stop it) before reproducing it");
    const spec: LabRunSpec = {
      ...row.spec,
      // Audit #272: the reproduction keeps the original's lineage (so its athletes are the same); a run made before
      // lineages existed gives its own id as the lineage, never the shared legacy `syn-athlete-NN` identities.
      lineage: row.spec.lineage ?? row.id,
      failures: [...row.spec.failures, ...row.injections.map((i) => ({ device: i.device, kind: "outage" as const, atS: i.atS, durationS: i.durationS }))],
    };
    return this.start({
      name: `${row.name} (reproduction)`.slice(0, 100),
      spec,
      team: row.team,
      rate: Math.min(rate ?? row.rate, runMaxRate(row)),
      reproducedFrom: row.id,
      simStartMs: row.sim_start.getTime(),
      actor,
    });
  }

  async get(id: string): Promise<LabRun | null> {
    const row = await repo.getRun(this.pool, id);
    return row ? this.view(row) : null;
  }

  /** The simulated clock of the run recording into this session, while it is active (null otherwise). */
  simClockOf(sessionId: string): { nowMs: number; rate: number; paused: boolean } | null {
    for (const a of this.active.values()) {
      if (a.sessionId === sessionId) return { nowMs: a.clock.now(), rate: a.clock.rate, paused: a.clock.paused };
    }
    return null;
  }

  async list(orgId: string): Promise<LabRun[]> {
    return (await repo.listRuns(this.pool, orgId)).map((r) => this.view(r));
  }

  /** Server shutdown: active runs end as interrupted. */
  async close() {
    const all = [...this.active.values()];
    for (const a of all) {
      a.ending = "interrupted";
      a.ac.abort();
      a.clock.releaseAll();
    }
    await Promise.all(all.map((a) => a.done));
  }

  private requireActive(id: string): Active {
    const act = this.active.get(id);
    if (!act) throw new LabError(409, "run_not_active", "this run is not running");
    return act;
  }

  private view(r: repo.RunRow): LabRun {
    const act = this.active.get(r.id);
    return {
      id: r.id,
      name: r.name,
      sessionId: r.session_id,
      status: act ? (act.clock.paused ? "paused" : "running") : r.status,
      spec: r.spec,
      team: r.team,
      simStart: r.sim_start.toISOString(),
      durationS: r.duration_s,
      simElapsedS: act ? Math.min(r.duration_s, Math.max(0, (act.clock.now() - act.simStartMs) / 1000)) : (r.result?.simElapsedS ?? null),
      rate: act ? act.clock.rate : r.rate,
      maxRate: act ? act.maxRate : runMaxRate(r),
      devices: r.devices,
      injections: r.injections,
      reproducedFrom: r.reproduced_from,
      result: r.result,
      error: r.error,
      createdAt: r.created_at.toISOString(),
      endedAt: r.ended_at ? r.ended_at.toISOString() : null,
    };
  }
}

const runMaxRate = (r: repo.RunRow) => {
  try {
    return maxRateFor(r.devices.length, labProfile(r.spec.device as SimLabRunSpec["device"]));
  } catch {
    return 1;
  }
};

const fmtRate = (r: number) => String(Math.floor(r * 10) / 10);

function summarise(results: PhantomResult[], simElapsedS: number): LabRunResult {
  const sum = (k: keyof PhantomResult) => results.reduce((n, r) => n + (typeof r[k] === "number" ? (r[k] as number) : 0), 0);
  return {
    samplesTaken: sum("samplesTaken"),
    samplesAccepted: sum("samplesAccepted"),
    duplicates: sum("duplicates"),
    rejectedBatches: sum("rejectedBatches"),
    pending: sum("pending"),
    lostTransmissions: sum("lostTransmissions"),
    droppedByLoss: sum("droppedByLoss"),
    outages: sum("outages"),
    flatBatteries: results.filter((r) => r.stopReason === "battery").length,
    simElapsedS,
  };
}
