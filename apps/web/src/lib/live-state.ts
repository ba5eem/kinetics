import type { LiveDeviceState, LiveMessage, SessionDevice, SessionEvent, StoredSample } from "@kinetics/telemetry";

/**
 * Pure client-side model of a live session, fed by the WebSocket messages
 * (snapshot / updates / device_registered / connection / session_ended).
 * Shared by the walking-skeleton live page and the P02-M02 design concepts.
 */

/** Client view of one device: server state plus the last position fix seen (for "last known" drawing). */
export interface DeviceView extends LiveDeviceState {
  lastFix: { x: number; y: number; t: string } | null;
}

/** One received sample, kept for sparklines and trails. Unknown values stay null. */
export interface HistoryPoint {
  t: number; // device time, ms since epoch
  speed: number | null;
  hr: number | null;
  x: number | null;
  y: number | null;
}

export interface LiveState {
  devices: Record<string, DeviceView>;
  endedAt: string | null;
  /** Samples received live (newer than what the device showed before). */
  updates: number;
  /** Per device, the most recent samples received since the page opened, oldest first. */
  history: Record<string, HistoryPoint[]>;
  /** Session events (marks, drills) in timeline order (P04-M01). */
  events: SessionEvent[];
  /**
   * Whether what is shown is current (#8): "waiting" until the first snapshot, "current" once a snapshot
   * arrived over an open stream, "lost" from the moment the viewer's stream closes until the next snapshot.
   * A reconnect alone does not make data current again; only a fresh snapshot does. This is the viewer's
   * connection, kept apart from each device's own state (a device can be live while the viewer is cut off).
   */
  stream: StreamState;
}

export interface StreamState {
  status: "waiting" | "current" | "lost";
  /** Client time (ms) the viewer's stream was lost, while status is "lost". */
  lostAt: number | null;
}

/**
 * History kept per device: the last 3 minutes of device time (the longest history
 * window and chart). The window is by time, so it holds at every rate; HISTORY_LIMIT
 * only bounds storage: 3 minutes at 20 Hz, the fastest supported device rate
 * (docs/architecture.md), inclusive of both ends. A device faster than that keeps
 * its newest HISTORY_LIMIT samples (#9). Before P04-M01 the live stream carried about
 * one sample per transmission; now every received sample arrives (`recent`).
 */
export const HISTORY_WINDOW_MS = 180_000;
export const HISTORY_MAX_HZ = 20;
export const HISTORY_LIMIT = (HISTORY_WINDOW_MS / 1000) * HISTORY_MAX_HZ + 1;

export const initialLiveState: LiveState = { devices: {}, endedAt: null, updates: 0, history: {}, events: [], stream: { status: "waiting", lostAt: null } };

export const fixOf = (s: StoredSample | null) => (s && s.x !== null && s.y !== null ? { x: s.x, y: s.y, t: s.t } : null);

export const isNewer = (a: StoredSample, b: StoredSample | null) =>
  b === null || Date.parse(a.t) > Date.parse(b.t) || (a.t === b.t && a.seq > b.seq);

/** Roster order: numeric markers ascending, then text markers, then device id. */
export const byMarker = (a: { marker: string; deviceId: string }, b: { marker: string; deviceId: string }) =>
  (Number(a.marker) || Infinity) - (Number(b.marker) || Infinity) || a.marker.localeCompare(b.marker) || a.deviceId.localeCompare(b.deviceId);

const fromRegistration = (d: SessionDevice): DeviceView => ({ ...d, state: "offline", lastReceivedAt: null, latest: null, lastFix: null });

const point = (s: StoredSample): HistoryPoint => ({ t: Date.parse(s.t), speed: s.speed, hr: s.hr, x: s.x, y: s.y });

/** Drops what is older than the history window before the newest point, then bounds the count (once per batch). */
function trimHistory(next: HistoryPoint[]): HistoryPoint[] {
  if (next.length === 0) return next;
  const newest = next[next.length - 1]!.t;
  let from = Math.max(0, next.length - HISTORY_LIMIT);
  while (from < next.length && next[from]!.t < newest - HISTORY_WINDOW_MS) from++;
  return from > 0 ? next.slice(from) : next;
}

/** Appends newer samples (oldest first) to a device's history: one copy and one trim per batch, not per sample (#9). */
function appendHistory(h: HistoryPoint[] | undefined, samples: StoredSample[]): HistoryPoint[] {
  return trimHistory((h ?? []).concat(samples.map(point)));
}

/**
 * Client-side action (P04-M02): stored samples loaded from the API when the page
 * opens, so movement history and traces cover the last few minutes at once
 * instead of filling up from the moment the page opened.
 */
export interface BackfillAction {
  type: "backfill";
  devices: { deviceId: string; samples: StoredSample[] }[];
}
/** Client-side action (#8): the viewer's live stream closed; shown data is last known until the next snapshot. */
export interface StreamLostAction {
  type: "stream_lost";
  at: number;
}
export type LiveAction = LiveMessage | BackfillAction | StreamLostAction;

/**
 * Merges stored samples into a device's history: only those older than the first
 * point already received live (the live stream stays the source for what is
 * newer), in device-time order, then trimmed to the history window.
 */
/**
 * Merges stored backfill samples with retained live history (audit #275).
 * Covers both older pre-snapshot history and mid-window reconnect gaps without
 * duplicating timestamps or overwriting fresher live points on collisions.
 */
export function mergeBackfill(h: HistoryPoint[] | undefined, samples: StoredSample[]): HistoryPoint[] {
  const byTime = new Map<number, HistoryPoint>();
  for (const s of samples) {
    const p = point(s);
    if (!byTime.has(p.t)) byTime.set(p.t, p);
  }
  for (const p of h ?? []) {
    byTime.set(p.t, p);
  }
  const merged = [...byTime.values()].sort((a, b) => a.t - b.t);
  return trimHistory(merged);
}

export function liveReducer(state: LiveState, m: LiveAction): LiveState {
  switch (m.type) {
    case "backfill": {
      const history = { ...state.history };
      for (const d of m.devices) if (state.devices[d.deviceId] && d.samples.length) history[d.deviceId] = mergeBackfill(history[d.deviceId], d.samples);
      return { ...state, history };
    }
    case "snapshot": {
      // On (re)connect the snapshot replaces device state; no reliance on missed messages.
      const devices = Object.fromEntries(
        m.devices.map((d) => [
          d.deviceId,
          { ...d, state: m.endedAt ? ("offline" as const) : d.state, lastFix: fixOf(d.latest) ?? state.devices[d.deviceId]?.lastFix ?? null },
        ]),
      );
      const history = { ...state.history };
      for (const d of m.devices) {
        const h = history[d.deviceId];
        const last = h?.[h.length - 1];
        if (d.latest && (!last || Date.parse(d.latest.t) > last.t)) history[d.deviceId] = appendHistory(h, [d.latest]);
      }
      return { ...state, devices, endedAt: m.endedAt, history, events: m.events, stream: { status: "current", lostAt: null } };
    }
    case "updates": {
      const devices = { ...state.devices };
      const history = { ...state.history };
      let updates = state.updates;
      for (const u of m.updates) {
        if (u.sample) updates++;
        const d = devices[u.deviceId];
        if (!d) continue; // unknown device: the next snapshot will include it
        // Every newly current sample, oldest first (several per transmission for batching devices).
        // Late (older) samples are stored server-side but not drawn into the live history.
        let latest = d.latest;
        let lastFix = d.lastFix;
        const fresh: StoredSample[] = [];
        for (const x of u.recent?.length ? u.recent : u.sample ? [u.sample] : []) {
          if (!isNewer(x, latest)) continue;
          latest = x;
          lastFix = fixOf(x) ?? lastFix;
          fresh.push(x);
        }
        // A receipt is not a fresh measurement (audit #274): the measurement time and the state come from the
        // server, which keeps them unchanged for a drained backlog or a retry of duplicates.
        const measuredAt = u.measuredAt === undefined ? d.measuredAt : u.measuredAt;
        devices[u.deviceId] = { ...d, counters: u.counters, lastReceivedAt: u.lastReceivedAt, measuredAt, latest, lastFix };
        if (fresh.length) history[u.deviceId] = appendHistory(history[u.deviceId], fresh);
      }
      return { ...state, devices, history, updates };
    }
    case "device_registered":
      return state.devices[m.device.deviceId]
        ? state
        : { ...state, devices: { ...state.devices, [m.device.deviceId]: fromRegistration(m.device) } };
    case "connection": {
      // Ended sessions are terminal: devices stay offline (audit #276).
      if (state.endedAt !== null) return state;
      const d = state.devices[m.deviceId];
      if (!d) return state;
      const measuredAt = m.measuredAt === undefined ? d.measuredAt : m.measuredAt;
      return { ...state, devices: { ...state.devices, [m.deviceId]: { ...d, state: m.state, lastReceivedAt: m.lastReceivedAt, measuredAt } } };
    }
    case "event":
      return state.events.some((e) => e.id === m.event.id) ? state : { ...state, events: insertEvent(state.events, m.event) };
    case "stream_lost":
      // An ended session has nothing live to lose; a second close keeps the time of the first.
      if (state.endedAt !== null || state.stream.status === "lost") return state;
      return { ...state, stream: { status: "lost", lostAt: m.at } };
    case "session_ended":
      return {
        ...state,
        endedAt: m.endedAt,
        devices: Object.fromEntries(Object.entries(state.devices).map(([k, d]) => [k, { ...d, state: "offline" as const }])),
      };
  }
}

/** Keeps events in timeline order (t, then id); an event usually arrives last, so search from the end. */
export function insertEvent(list: SessionEvent[], e: SessionEvent): SessionEvent[] {
  const key = (x: SessionEvent) => [Date.parse(x.t), Number(x.id)] as const;
  const [t, id] = key(e);
  let i = list.length;
  while (i > 0) {
    const [pt, pid] = key(list[i - 1]!);
    if (pt < t || (pt === t && pid < id)) break;
    i--;
  }
  return [...list.slice(0, i), e, ...list.slice(i)];
}

export interface Counts {
  live: number;
  stale: number;
  offline: number;
  noFix: number;
}

export function countStates(list: DeviceView[]): Counts {
  const c = { live: 0, stale: 0, offline: 0, noFix: 0 };
  for (const d of list) {
    c[d.state]++;
    if (d.state === "live" && d.latest && d.latest.x === null) c.noFix++;
  }
  return c;
}

/**
 * The freshness warning shown on the strip, field, roster and detail while the viewer's stream is lost (#8),
 * or null when the data is current. Words and a glyph, never colour alone.
 */
export function streamNote(stream: StreamState, socketOpen: boolean, now: number): string | null {
  if (stream.status !== "lost") return null;
  const ago = stream.lostAt === null ? "" : ` ${Math.max(0, Math.round((now - stream.lostAt) / 1000))} s ago`;
  return socketOpen
    ? `⚠ Reconnected, waiting for current data. Positions and values shown are last known, from before the connection was lost${ago}.`
    : `⚠ Live connection lost${ago}. Positions and values shown are last known, not current.`;
}

/** Why a device needs the coach's attention, or null when it is live with a position. */
export type Attention = "offline" | "stale" | "no-fix" | "waiting";

/**
 * Age of what is shown for a device, in seconds: since its newest measurement was taken when the server knows it
 * (audit #274: a queued backlog received just now is still old), otherwise since the last receipt.
 */
export const ageOf = (d: Pick<DeviceView, "measuredAt" | "lastReceivedAt">, now: number): number | null => {
  const at = d.measuredAt ?? d.lastReceivedAt;
  return at ? Math.max(0, (now - Date.parse(at)) / 1000) : null;
};

export function attentionOf(d: DeviceView): Attention | null {
  if (d.latest === null) return "waiting";
  if (d.state === "offline") return "offline";
  if (d.state === "stale") return "stale";
  if (d.latest.x === null) return "no-fix";
  return null;
}
