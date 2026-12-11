import type { LiveDeviceState, LiveMessage, SessionDevice, StoredSample } from "@kinetics/telemetry";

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
}

/** History kept per device (samples). At 1 Hz this is the last 3 minutes. */
export const HISTORY_LIMIT = 180;

export const initialLiveState: LiveState = { devices: {}, endedAt: null, updates: 0, history: {} };

export const fixOf = (s: StoredSample | null) => (s && s.x !== null && s.y !== null ? { x: s.x, y: s.y, t: s.t } : null);

export const isNewer = (a: StoredSample, b: StoredSample | null) =>
  b === null || Date.parse(a.t) > Date.parse(b.t) || (a.t === b.t && a.seq > b.seq);

/** Roster order: numeric markers ascending, then text markers, then device id. */
export const byMarker = (a: { marker: string; deviceId: string }, b: { marker: string; deviceId: string }) =>
  (Number(a.marker) || Infinity) - (Number(b.marker) || Infinity) || a.marker.localeCompare(b.marker) || a.deviceId.localeCompare(b.deviceId);

const fromRegistration = (d: SessionDevice): DeviceView => ({ ...d, state: "offline", lastReceivedAt: null, latest: null, lastFix: null });

const point = (s: StoredSample): HistoryPoint => ({ t: Date.parse(s.t), speed: s.speed, hr: s.hr, x: s.x, y: s.y });

function appendHistory(h: HistoryPoint[] | undefined, s: StoredSample): HistoryPoint[] {
  const next = [...(h ?? []), point(s)];
  return next.length > HISTORY_LIMIT ? next.slice(next.length - HISTORY_LIMIT) : next;
}

export function liveReducer(state: LiveState, m: LiveMessage): LiveState {
  switch (m.type) {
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
      return { ...state, devices, endedAt: m.endedAt, history };
    }
    case "updates": {
      const devices = { ...state.devices };
      const history = { ...state.history };
      let updates = state.updates;
      for (const u of m.updates) {
        if (u.sample) updates++;
        const d = devices[u.deviceId];
        if (!d) continue; // unknown device: the next snapshot will include it
        const newer = u.sample && isNewer(u.sample, d.latest) ? u.sample : null;
        devices[u.deviceId] = {
          ...d,
          counters: u.counters,
          lastReceivedAt: u.lastReceivedAt,
          latest: newer ?? d.latest,
          lastFix: (newer && fixOf(newer)) ?? d.lastFix,
        };
        // Late (older) samples are stored server-side but not drawn into the live history.
        if (newer) history[u.deviceId] = appendHistory(history[u.deviceId], newer);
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
    case "session_ended":
      return {
        ...state,
        endedAt: m.endedAt,
        devices: Object.fromEntries(Object.entries(state.devices).map(([k, d]) => [k, { ...d, state: "offline" as const }])),
      };
  }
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
