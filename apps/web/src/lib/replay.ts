import type { DeviceTrajectory, StoredSample } from "@kinetics/telemetry";

/**
 * Replay of persisted telemetry. Pure functions, no React: the replay view
 * asks "what was known about each device at device time t?".
 *
 * - Samples are ordered by device time, then seq (late arrivals take their
 *   true place, exactly as stored).
 * - Positions step from sample to sample. There is no interpolation: replay
 *   never shows a position that was not measured (D-007).
 * - A device with no sample for longer than `staleFactor` × its expected
 *   interval is shown as "gap" (stale), after `offlineFactor` × as "offline",
 *   using the same assumptions as the live view (D-016).
 */

export interface ReplayTrack {
  deviceId: string;
  expectedIntervalS: number;
  samples: StoredSample[];
  /** Device time of each sample, ms since epoch (sorted ascending). */
  times: number[];
  /** For each sample index, the index of the latest sample at or before it with a position fix (-1 if none). */
  lastFixIdx: number[];
}

export type ReplayStatus = "not-started" | "live" | "no-fix" | "gap" | "offline";

export interface ReplayState {
  status: ReplayStatus;
  /** Latest sample with device time ≤ t (null before the first sample). */
  sample: StoredSample | null;
  /** Latest position fix with device time ≤ t. */
  fix: { x: number; y: number; t: string; seq: number } | null;
  /** Seconds since the latest sample (null before the first sample). */
  ageS: number | null;
}

const bySampleOrder = (a: StoredSample, b: StoredSample) => Date.parse(a.t) - Date.parse(b.t) || a.seq - b.seq;

export function buildTrack(d: Pick<DeviceTrajectory, "deviceId" | "samples">, expectedIntervalS: number): ReplayTrack {
  const samples = [...d.samples].sort(bySampleOrder);
  const times = samples.map((s) => Date.parse(s.t));
  const lastFixIdx: number[] = [];
  let last = -1;
  samples.forEach((s, i) => {
    if (s.x !== null && s.y !== null) last = i;
    lastFixIdx.push(last);
  });
  return { deviceId: d.deviceId, expectedIntervalS, samples, times, lastFixIdx };
}

/** Index of the last element ≤ t, or -1. */
export function lastAtOrBefore(times: number[], t: number): number {
  let lo = 0;
  let hi = times.length - 1;
  let ans = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (times[mid]! <= t) {
      ans = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return ans;
}

export function stateAt(track: ReplayTrack, t: number, staleFactor = 3, offlineFactor = 10): ReplayState {
  const i = lastAtOrBefore(track.times, t);
  if (i < 0) return { status: "not-started", sample: null, fix: null, ageS: null };
  const sample = track.samples[i]!;
  const fi = track.lastFixIdx[i]!;
  const f = fi >= 0 ? track.samples[fi]! : null;
  const fix = f && f.x !== null && f.y !== null ? { x: f.x, y: f.y, t: f.t, seq: f.seq } : null;
  const ageS = (t - track.times[i]!) / 1000;
  const intervalMs = track.expectedIntervalS * 1000;
  let status: ReplayStatus;
  if (t - track.times[i]! > offlineFactor * intervalMs) status = "offline";
  else if (t - track.times[i]! > staleFactor * intervalMs) status = "gap";
  else status = sample.x === null ? "no-fix" : "live";
  return { status, sample, fix, ageS };
}

/** Time span covered by the recorded samples (ms since epoch), or null if nothing was recorded. */
export function timeline(tracks: ReplayTrack[]): { start: number; end: number } | null {
  let start = Infinity;
  let end = -Infinity;
  for (const tr of tracks) {
    if (tr.times.length === 0) continue;
    start = Math.min(start, tr.times[0]!);
    end = Math.max(end, tr.times[tr.times.length - 1]!);
  }
  return start <= end ? { start, end } : null;
}

export const PLAYBACK_SPEEDS = [0.5, 1, 2, 4, 8, 16] as const;
export type PlaybackSpeed = (typeof PLAYBACK_SPEEDS)[number];

/** Advances the playback clock; stops (and reports it) at the end. */
export function advance(
  posMs: number,
  elapsedRealMs: number,
  speed: number,
  durationMs: number,
): { posMs: number; ended: boolean } {
  const next = posMs + Math.max(0, elapsedRealMs) * speed;
  return next >= durationMs ? { posMs: durationMs, ended: true } : { posMs: next, ended: false };
}

/** Playback position and speed kept in the URL so a refresh resumes at the same place. */
export function parseReplayQuery(search: string, durationMs: number): { posMs: number; speed: PlaybackSpeed } {
  const q = new URLSearchParams(search);
  const t = Number(q.get("t"));
  const sp = Number(q.get("speed"));
  const posMs = Number.isFinite(t) && t > 0 ? Math.min(durationMs, Math.round(t * 1000)) : 0;
  const speed = (PLAYBACK_SPEEDS as readonly number[]).includes(sp) ? (sp as PlaybackSpeed) : 1;
  return { posMs, speed };
}

export function replayQuery(posMs: number, speed: number): string {
  return `?t=${(Math.round(posMs) / 1000).toString()}&speed=${speed}`;
}

/** "m:ss" (or "h:mm:ss") for an elapsed duration. */
export function fmtElapsed(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const ss = String(s).padStart(2, "0");
  return h > 0 ? `${h}:${String(m).padStart(2, "0")}:${ss}` : `${m}:${ss}`;
}
