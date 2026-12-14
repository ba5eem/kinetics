import type { SessionDevice, SessionEvent, SessionSummary, StoredSample } from "@kinetics/telemetry";
import { athleteMetrics, METRICS_VERSION, type AthleteMetrics, type MetricParams } from "./metrics";

/** A stretch of the session that metrics are computed over: the whole session, or one drill (P05-M01). */
export interface MetricsWindow {
  /** "session", or the drill_start event's id. */
  id: string;
  kind: "session" | "drill";
  label: string | null;
  /** Device time, ISO 8601 UTC. */
  from: string;
  to: string;
  /** The session or drill is still running: `to` is "now". */
  open: boolean;
}

export interface AthleteMetricsRow extends AthleteMetrics {
  deviceId: string;
  /** The opaque athlete id the device is bound to (P05-M02: links to the athlete's history). */
  athleteId: string;
  athleteLabel: string;
  marker: string;
  team: string | null;
  playingPosition: string | null;
  synthetic: boolean;
  /** The maximum heart rate used for zones and load, and where it came from. */
  hrMaxBpm: number | null;
}

export interface MetricsResponse {
  sessionId: string;
  /** Version of the metric definitions (docs/metrics.md); each value also carries its own version. */
  version: string;
  computedAt: string;
  window: MetricsWindow;
  windows: MetricsWindow[];
  params: MetricParams;
  athletes: AthleteMetricsRow[];
  /** True when the sample limit was reached and some data was left out. */
  truncated: boolean;
}

/** The whole session, then each drill (a drill ends at the next drill_end or drill_start, or with the session). */
export function windowsOf(session: Pick<SessionSummary, "startedAt" | "endedAt">, events: readonly SessionEvent[], now: number): MetricsWindow[] {
  const end = session.endedAt ?? new Date(now).toISOString();
  const out: MetricsWindow[] = [{ id: "session", kind: "session", label: null, from: session.startedAt, to: end, open: session.endedAt === null }];
  const drills = events.filter((e) => e.kind === "drill_start" || e.kind === "drill_end").sort((a, b) => Date.parse(a.t) - Date.parse(b.t));
  drills.forEach((e, i) => {
    if (e.kind !== "drill_start") return;
    const next = drills[i + 1];
    out.push({ id: e.id, kind: "drill", label: e.label, from: e.t, to: next ? next.t : end, open: !next && session.endedAt === null });
  });
  return out;
}

export function sessionMetrics(o: {
  session: SessionSummary;
  devices: readonly SessionDevice[];
  samples: ReadonlyMap<string, StoredSample[]>;
  window: MetricsWindow;
  windows: MetricsWindow[];
  params: MetricParams;
  hrMax: ReadonlyMap<string, number>;
  truncated: boolean;
  now: number;
}): MetricsResponse {
  const from = Date.parse(o.window.from);
  const to = Date.parse(o.window.to);
  return {
    sessionId: o.session.id,
    version: METRICS_VERSION,
    computedAt: new Date(o.now).toISOString(),
    window: o.window,
    windows: o.windows,
    params: o.params,
    truncated: o.truncated,
    athletes: o.devices.map((d) => {
      const hrMaxBpm = o.hrMax.get(d.deviceId) ?? null;
      return {
        deviceId: d.deviceId,
        athleteId: d.athleteId,
        athleteLabel: d.athleteLabel,
        marker: d.marker,
        team: d.team,
        playingPosition: d.playingPosition,
        synthetic: d.synthetic,
        hrMaxBpm,
        ...athleteMetrics({
          samples: o.samples.get(d.deviceId) ?? [],
          from,
          to,
          expectedIntervalS: d.expectedIntervalS,
          hrCapable: d.capabilities.hr,
          hrMaxBpm,
          params: o.params,
        }),
      };
    }),
  };
}
