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
}

/**
 * History kept per device: the last 3 minutes of device time (the longest chart),
 * and never more than HISTORY_LIMIT samples (3 minutes at 10 Hz). Before P04-M01
 * the live stream carried about one sample per transmission, so this was a count
 * of 180; now every received sample arrives (`recent`).
 */
export const HISTORY_WINDOW_MS = 180_000;
export const HISTORY_LIMIT = 1800;

export const initialLiveState: LiveState = { devices: {}, endedAt: null, updates: 0, history: {}, events: [] };

export const fixOf = (s: StoredSample | null) => (s && s.x !== null && s.y !== null ? { x: s.x, y: s.y, t: s.t } : null);

export const isNewer = (a: StoredSample, b: StoredSample | null) =>
  b === null || Date.parse(a.t) > Date.parse(b.t) || (a.t === b.t && a.seq > b.seq);

/** Roster order: numeric markers ascending, then text markers, then device id. */
export const byMarker = (a: { marker: string; deviceId: string }, b: { marker: string; deviceId: string }) =>
  (Number(a.marker) || Infinity) - (Number(b.marker) || Infinity) || a.marker.localeCompare(b.marker) || a.deviceId.localeCompare(b.deviceId);

const fromRegistration = (d: SessionDevice): DeviceView => ({ ...d, state: "offline", lastReceivedAt: null, latest: null, lastFix: null });

const point = (s: StoredSample): HistoryPoint => ({ t: Date.parse(s.t), speed: s.speed, hr: s.hr, x: s.x, y: s.y });

function appendHistory(h: HistoryPoint[] | undefined, s: StoredSample): HistoryPoint[] {
  const p = point(s);
  const next = [...(h ?? []), p];
  let from = Math.max(0, next.length - HISTORY_LIMIT);
  while (from < next.length && next[from]!.t < p.t - HISTORY_WINDOW_MS) from++;
  return from > 0 ? next.slice(from) : next;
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
export type LiveAction = LiveMessage | BackfillAction;

/**
 * Merges stored samples into a device's history: only those older than the first
 * point already received live (the live stream stays the source for what is
 * newer), in device-time order, then trimmed to the history window.
 */
export function mergeBackfill(h: HistoryPoint[] | undefined, samples: StoredSample[]): HistoryPoint[] {
  const first = h?.[0]?.t ?? Infinity;
  const older = samples.map(point).filter((p) => p.t < first);
  older.sort((a, b) => a.t - b.t);
  const dedup = older.filter((p, i) => i === 0 || p.t !== older[i - 1]!.t);
  const next = [...dedup, ...(h ?? [])];
  if (next.length === 0) return next;
  const newest = next[next.length - 1]!.t;
  let from = Math.max(0, next.length - HISTORY_LIMIT);
  while (from < next.length && next[from]!.t < newest - HISTORY_WINDOW_MS) from++;
  return from > 0 ? next.slice(from) : next;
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
        m.devices.map((d) => [d.deviceId, { ...d, lastFix: fixOf(d.latest) ?? state.devices[d.deviceId]?.lastFix ?? null }]),
      );
      const history = { ...state.history };
      for (const d of m.devices) {
        const h = history[d.deviceId];
        const last = h?.[h.length - 1];
        if (d.latest && (!last || Date.parse(d.latest.t) > last.t)) history[d.deviceId] = appendHistory(h, d.latest);
      }
      return { ...state, devices, endedAt: m.endedAt, history, events: m.events };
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
        let h = history[u.deviceId];
        for (const x of u.recent?.length ? u.recent : u.sample ? [u.sample] : []) {
          if (!isNewer(x, latest)) continue;
          latest = x;
          lastFix = fixOf(x) ?? lastFix;
          h = appendHistory(h, x);
        }
        devices[u.deviceId] = { ...d, counters: u.counters, lastReceivedAt: u.lastReceivedAt, latest, lastFix };
        if (h) history[u.deviceId] = h;
      }
      return { ...state, devices, history, updates };
    }
    case "device_registered":
      return state.devices[m.device.deviceId]
        ? state
        : { ...state, devices: { ...state.devices, [m.device.deviceId]: fromRegistration(m.device) } };
    case "connection": {
      const d = state.devices[m.deviceId];
      return d ? { ...state, devices: { ...state.devices, [m.deviceId]: { ...d, state: m.state, lastReceivedAt: m.lastReceivedAt } } } : state;
    }
    case "event":
      return state.events.some((e) => e.id === m.event.id) ? state : { ...state, events: insertEvent(state.events, m.event) };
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

/** Why a device needs the coach's attention, or null when it is live with a position. */
export type Attention = "offline" | "stale" | "no-fix" | "waiting";

export function attentionOf(d: DeviceView): Attention | null {
  if (d.latest === null) return "waiting";
  if (d.state === "offline") return "offline";
  if (d.state === "stale") return "stale";
  if (d.latest.x === null) return "no-fix";
  return null;
}
