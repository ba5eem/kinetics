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
  /** Field-frame position, metres (null when position unknown). */
  x: number | null;
  y: number | null;
  hAcc: number | null;
  speed: number | null;
  heading: number | null;
  hr: number | null;
  battery: number | null;
  synthetic: boolean;
}

export interface SessionSummary {
  id: string;
  name: string;
  sport: string;
  synthetic: boolean;
  startedAt: string;
  endedAt: string | null;
  field: { originLat: number; originLon: number; bearingDeg: number };
}

export interface SessionDevice {
  deviceId: string;
  athleteLabel: string;
  expectedIntervalS: number;
  synthetic: boolean;
}

export interface DeviceTrajectory {
  deviceId: string;
  athleteLabel: string;
  samples: StoredSample[];
}

export interface TrajectoryResponse {
  sessionId: string;
  devices: DeviceTrajectory[];
}

export interface IngestResponse {
  accepted: number;
  duplicates: number;
}

export interface LiveDeviceState {
  deviceId: string;
  athleteLabel: string;
  state: ConnectionState;
  lastReceivedAt: string | null;
  latest: StoredSample | null;
}

export type LiveMessage =
  | { type: "snapshot"; sessionId: string; endedAt: string | null; devices: LiveDeviceState[] }
  | { type: "sample"; sessionId: string; deviceId: string; sample: StoredSample }
  | { type: "connection"; sessionId: string; deviceId: string; state: ConnectionState; lastReceivedAt: string | null }
  | { type: "session_ended"; sessionId: string; endedAt: string };
