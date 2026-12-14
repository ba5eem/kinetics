/** Shapes returned by the HTTP and WebSocket APIs. All units SI; times ISO 8601 UTC. */

export type ConnectionState = "live" | "stale" | "offline";

export interface StoredSample {
  seq: number;
  /** Device-measured time. */
  t: string;
  /** Server receive time. */
  receivedAt: string;
  lat: number | null;
  lon: number | null;
  /** How the device reported its position: geographic (lat/lon), local field (x/y), or not at all. */
  positionInput: "geographic" | "field" | null;
  /** Field-frame position, metres (null when position unknown). */
  x: number | null;
  y: number | null;
  hAcc: number | null;
  speed: number | null;
  heading: number | null;
  hr: number | null;
  /**
   * Provenance of the heart rate (the sample's `source.hr`), e.g. a sensor name, or
   * `synthetic.hr-model/1` for simulated physiology. Null when no heart rate.
   */
  hrSource: string | null;
  battery: number | null;
  synthetic: boolean;
}

export interface SessionSummary {
  id: string;
  name: string;
  sport: string;
  synthetic: boolean;
  /** synthetic_demo, or developer_test (real data from an adult developer testing on themselves). */
  purpose: "synthetic_demo" | "developer_test";
  startedAt: string;
  endedAt: string | null;
  field: { originLat: number; originLon: number; bearingDeg: number };
  /** P07-M02: practice, game or other. */
  kind: "practice" | "game" | "other";
  opponent: string | null;
  /** The team and season the session belongs to, or null. */
  team: { id: string; name: string; seasonId: string; seasonName: string } | null;
  /** P07-M03: the venue field the session started on (its calibration is copied into `field`), or null. */
  venueField: { id: string; name: string; venueId: string; venueName: string } | null;
}

/**
 * Audit #278: `GET /v1/sessions?state=all|active|ended&limit=&after=` — the organization's sessions, newest first
 * (start time, then id, so equal start times keep one stable order), a page at a time. `next` is the cursor of the
 * following page, or null on the last page.
 */
export interface SessionListPage {
  sessions: SessionSummary[];
  next: string | null;
}

export interface DeviceCapabilities {
  position: boolean;
  speed: boolean;
  heading: boolean;
  hr: boolean;
  battery: boolean;
}

/** Per-device data-quality counters, persisted with the device registration. */
export interface DeviceCounters {
  /** Samples stored. */
  accepted: number;
  /** Resent samples ignored (same session, device and seq). */
  duplicates: number;
  /** Samples stored after a newer one had already arrived (delayed / out of order). */
  late: number;
}

export interface SessionDevice {
  deviceId: string;
  athleteId: string;
  athleteLabel: string;
  marker: string;
  /**
   * Team or unit, e.g. "Offense" (null = not given). A device bound to a managed team's roster carries the team's
   * full name as it was when the device registered (up to 80 characters).
   */
  team: string | null;
  /** Audit #110: the managed team's stable id for a device bound to its roster; null or absent otherwise. */
  teamId?: string | null;
  /** Playing position, e.g. "QB" (null = not given). */
  playingPosition: string | null;
  capabilities: DeviceCapabilities;
  expectedIntervalS: number;
  synthetic: boolean;
  counters: DeviceCounters;
}

export interface DeviceTrajectory {
  deviceId: string;
  athleteId: string;
  athleteLabel: string;
  samples: StoredSample[];
}

export interface TrajectoryResponse {
  sessionId: string;
  devices: DeviceTrajectory[];
  /** True when the row limit was reached and later samples were left out. */
  truncated: boolean;
}

/**
 * P06-M01: one device's stored samples for replay, as columns (docs/telemetry-schema.md §6f).
 * Entry i of every column is sample i, in device-time order (ties by seq). `null` = not reported.
 * Values are rounded for transport: positions, accuracy, speed and battery to 0.01, heading and heart rate to 0.1.
 */
export interface ReplayColumns {
  deviceId: string;
  /** Device time, ms after the response's `t0`. */
  dt: number[];
  seq: number[];
  /** Field frame, metres. */
  x: (number | null)[];
  y: (number | null)[];
  /** Reported horizontal accuracy, metres. */
  hAcc: (number | null)[];
  /** m/s. */
  speed: (number | null)[];
  /** Degrees from true north, as reported. */
  heading: (number | null)[];
  /** bpm. */
  hr: (number | null)[];
  /** Index into the response's `hrSources` (null when there is no heart rate). */
  hrSrc: (number | null)[];
  /** Battery level, 0–1. */
  battery: (number | null)[];
  /** True if any of this device's samples is synthetic. */
  synthetic: boolean;
}

export interface ReplayResponse {
  version: string;
  sessionId: string;
  /** Device time of the earliest sample (null when nothing was recorded). */
  t0: string | null;
  devices: ReplayColumns[];
  hrSources: string[];
  /** Samples returned, and the most one response carries. */
  rows: number;
  limit: number;
  /** True when the limit was reached: the response is the earliest `limit` samples of the session. */
  truncated: boolean;
}

export interface IngestResponse {
  accepted: number;
  duplicates: number;
  /**
   * P08-M04: present (true) when the session had already ended. Only samples measured at or before the end were
   * considered; the device must stop recording and may finish uploading what it measured before the end.
   */
  sessionEnded?: true;
  /** With `sessionEnded`: samples in the batch measured after the end, refused and not stored. */
  afterEnd?: number;
  /**
   * With `sessionEnded` (audit #228): samples measured before the device's authorized interval began (its
   * registration in the session, less 5 minutes for clock skew), refused and not stored. Every sample of the
   * batch is counted exactly once: `accepted + duplicates + afterEnd + beforeStart` = the batch size.
   */
  beforeStart?: number;
}

export interface LiveDeviceState extends SessionDevice {
  /**
   * live / stale / offline, judged by the older of the last receipt and the newest measurement (audit #274): a
   * drained offline queue or a retry of duplicates is received now but measured earlier, and stays stale or offline.
   */
  state: ConnectionState;
  /** When the server last received telemetry from the device (connectivity). */
  lastReceivedAt: string | null;
  /**
   * When the newest current measurement was taken, on the server clock (device time corrected for the device's
   * clock offset, or the Simulation Lab clock), or null when unknown. Ages shown to the coach use this.
   */
  measuredAt?: string | null;
  latest: StoredSample | null;
}

/** A coalesced update for one device: newest current sample (if any) and counters. */
export interface LiveDeviceUpdate {
  deviceId: string;
  /** The newest current sample (null when this update brought no newer sample). */
  sample: StoredSample | null;
  /**
   * Every newly current sample since the last update, oldest first, ending with
   * `sample` (at most LIVE_RECENT_LIMIT). Lets the live view keep trails and
   * charts complete for devices that send several samples per transmission
   * (P04-M01). Late (out-of-order) samples are never included.
   */
  recent: StoredSample[];
  counters: DeviceCounters;
  lastReceivedAt: string;
  /** As in LiveDeviceState (audit #274): unchanged by a receipt that brought no newer measurement. */
  measuredAt?: string | null;
}

/** Most samples one live update carries per device in `recent`. */
export const LIVE_RECENT_LIMIT = 50;

/** A moment a coach marked, or a drill starting or ending (P04-M01). */
export interface SessionEvent {
  id: string;
  sessionId: string;
  kind: "mark" | "drill_start" | "drill_end";
  /** The moment on the session's data timeline (device time) the event refers to. */
  t: string;
  label: string | null;
  /** The athlete's device a mark is about, if any. */
  deviceId: string | null;
  source: "coach" | "simulator";
  /** When the server recorded it. */
  createdAt: string;
}

export type LiveMessage =
  | { type: "snapshot"; sessionId: string; endedAt: string | null; devices: LiveDeviceState[]; events: SessionEvent[] }
  | { type: "event"; sessionId: string; event: SessionEvent }
  | { type: "updates"; sessionId: string; updates: LiveDeviceUpdate[] }
  | { type: "device_registered"; sessionId: string; device: SessionDevice }
  | { type: "connection"; sessionId: string; deviceId: string; state: ConnectionState; lastReceivedAt: string | null; measuredAt?: string | null }
  | { type: "session_ended"; sessionId: string; endedAt: string };

/** `source.hr` of heart rate produced by the synthetic physiology model (P03-M03). */
export const SYNTHETIC_HR_SOURCE = "synthetic.hr-model/1";
/** `source.hr` of the older P01–P03-M02 phantom test signal (not physiology). */
export const TEST_SIGNAL_HR_SOURCE = "phantom.test-signal";

export type HrProvenance = "synthetic" | "test-signal" | "measured";

/**
 * How a heart-rate value was produced, for labelling. Anything from a synthetic
 * sample is never "measured", whatever its source says; nor is a source the
 * producer itself names as synthetic or simulated (`synthetic.*`, `simulated.*`,
 * e.g. the iOS Simulator's strap `simulated.hrs`). The ONE policy for live,
 * replay, individual and team reports (audit #273): the metrics use it too.
 * The stored source string is never rewritten.
 */
export function hrProvenance(s: Pick<StoredSample, "hr" | "hrSource" | "synthetic">): HrProvenance | null {
  if (s.hr === null) return null;
  if (s.hrSource === TEST_SIGNAL_HR_SOURCE) return "test-signal";
  const src = s.hrSource ?? "";
  if (s.synthetic || src.startsWith("synthetic.") || src.startsWith("simulated.")) return "synthetic";
  return "measured";
}
