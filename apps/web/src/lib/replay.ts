import type { ReplayColumns, SessionDevice, SessionEvent, StoredSample } from "@kinetics/telemetry";
import type { DeviceView, HistoryPoint } from "./live-state";

/**
 * Replay of persisted telemetry (P01-M03, extended in P06-M01, D-037). Pure
 * functions, no React: the replay view asks "what was known about each device
 * at device time t?".
 *
 * - Samples are ordered by device time, then seq (late arrivals take their
 *   true place, exactly as stored).
 * - Positions step from sample to sample. There is no interpolation: replay
 *   never shows a position that was not measured (D-007).
 * - A device with no sample for longer than `staleFactor` × its expected
 *   interval is shown as "gap" (stale), after `offlineFactor` × as "offline",
 *   using the same assumptions as the live view (D-016).
 * - Charts thin long series by keeping the lowest and highest value of each
 *   step, never by averaging, so a peak is never lost (`chartSeries`).
 */

/** One device's stored samples as columns, in device-time order. Index i of every column is sample i. */
export interface ReplayTrack {
  deviceId: string;
  expectedIntervalS: number;
  /** Device time of each sample, ms since epoch (ascending). */
  times: number[];
  seq: number[];
  x: (number | null)[];
  y: (number | null)[];
  hAcc: (number | null)[];
  speed: (number | null)[];
  heading: (number | null)[];
  hr: (number | null)[];
  hrSource: (string | null)[];
  battery: (number | null)[];
  synthetic: boolean;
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

function finish(t: Omit<ReplayTrack, "lastFixIdx">): ReplayTrack {
  const lastFixIdx: number[] = [];
  let last = -1;
  for (let i = 0; i < t.times.length; i++) {
    if (t.x[i] != null && t.y[i] != null) last = i;
    lastFixIdx.push(last);
  }
  return { ...t, lastFixIdx };
}

/** A track from stored sample objects (any order). */
export function buildTrack(d: { deviceId: string; samples: StoredSample[] }, expectedIntervalS: number): ReplayTrack {
  const s = [...d.samples].sort((a, b) => Date.parse(a.t) - Date.parse(b.t) || a.seq - b.seq);
  return finish({
    deviceId: d.deviceId,
    expectedIntervalS,
    times: s.map((v) => Date.parse(v.t)),
    seq: s.map((v) => v.seq),
    x: s.map((v) => v.x),
    y: s.map((v) => v.y),
    hAcc: s.map((v) => v.hAcc),
    speed: s.map((v) => v.speed),
    heading: s.map((v) => v.heading),
    hr: s.map((v) => v.hr),
    hrSource: s.map((v) => (v.hr === null ? null : v.hrSource)),
    battery: s.map((v) => v.battery),
    synthetic: s.some((v) => v.synthetic),
  });
}

/** A track from the columnar replay response (`GET /v1/sessions/:id/replay`), already in device-time order. */
export function trackFromColumns(c: ReplayColumns, t0: number, hrSources: string[], expectedIntervalS: number): ReplayTrack {
  return finish({
    deviceId: c.deviceId,
    expectedIntervalS,
    times: c.dt.map((d) => t0 + d),
    seq: c.seq,
    x: c.x,
    y: c.y,
    hAcc: c.hAcc,
    speed: c.speed,
    heading: c.heading,
    hr: c.hr,
    hrSource: c.hrSrc.map((i) => (i === null ? null : (hrSources[i] ?? null))),
    battery: c.battery,
    synthetic: c.synthetic,
  });
}

/** Sample i as a stored sample. Fields the replay does not load (geographic position, arrival time) are null or the device time. */
export function sampleAt(tr: ReplayTrack, i: number): StoredSample {
  const t = new Date(tr.times[i]!).toISOString();
  const x = tr.x[i] ?? null;
  return {
    seq: tr.seq[i]!, t, receivedAt: t, lat: null, lon: null, positionInput: x === null ? null : "field", x, y: tr.y[i] ?? null,
    hAcc: tr.hAcc[i] ?? null, speed: tr.speed[i] ?? null, heading: tr.heading[i] ?? null, hr: tr.hr[i] ?? null,
    hrSource: tr.hrSource[i] ?? null, battery: tr.battery[i] ?? null, synthetic: tr.synthetic,
  };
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
  const sample = sampleAt(track, i);
  const fi = track.lastFixIdx[i]!;
  const fix = fi >= 0 ? { x: track.x[fi]!, y: track.y[fi]!, t: new Date(track.times[fi]!).toISOString(), seq: track.seq[fi]! } : null;
  const ageMs = t - track.times[i]!;
  const intervalMs = track.expectedIntervalS * 1000;
  let status: ReplayStatus;
  if (ageMs > offlineFactor * intervalMs) status = "offline";
  else if (ageMs > staleFactor * intervalMs) status = "gap";
  else status = sample.x === null ? "no-fix" : "live";
  return { status, sample, fix, ageS: ageMs / 1000 };
}

/**
 * The device as the live view would have drawn it at device time t, so the replay
 * uses the same field, roster and detail (P06-M01). A recording gap is "stale",
 * a long one "offline", and before the first sample the device is "waiting".
 */
export function deviceViewAt(device: SessionDevice, track: ReplayTrack, t: number): DeviceView {
  const st = stateAt(track, t);
  const state = st.status === "gap" ? "stale" : st.status === "offline" || st.status === "not-started" ? "offline" : "live";
  return { ...device, state, lastReceivedAt: st.sample?.t ?? null, latest: st.sample, lastFix: st.fix ? { x: st.fix.x, y: st.fix.y, t: st.fix.t } : null };
}

/** Every sample of a track as history points (for trails, coverage and sparklines). */
export function historyOf(tr: ReplayTrack): HistoryPoint[] {
  return tr.times.map((t, i) => ({ t, speed: tr.speed[i] ?? null, hr: tr.hr[i] ?? null, x: tr.x[i] ?? null, y: tr.y[i] ?? null }));
}

/** The points with from ≤ t ≤ to (binary search; points in time order). */
export function between(points: HistoryPoint[], from: number, to: number): HistoryPoint[] {
  return points.slice(...indexBounds(points, from, to));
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

/** Advances the playback clock; stops (and reports it) at `endMs` (the end of the recording or of the selected range). */
export function advance(posMs: number, elapsedRealMs: number, speed: number, endMs: number): { posMs: number; ended: boolean } {
  const next = posMs + Math.max(0, elapsedRealMs) * speed;
  return next >= endMs ? { posMs: endMs, ended: true } : { posMs: next, ended: false };
}

/** A selected part of the recording, ms from its start. */
export interface Range {
  from: number;
  to: number;
}

/** Shortest range the replay accepts (a shorter selection is treated as a click). */
export const MIN_RANGE_MS = 1000;

/** A valid range inside [0, durationMs], or null for the whole recording. */
export function clampRange(r: Range | null, durationMs: number): Range | null {
  if (!r || !Number.isFinite(r.from) || !Number.isFinite(r.to)) return null;
  const from = Math.max(0, Math.min(durationMs, Math.min(r.from, r.to)));
  const to = Math.max(0, Math.min(durationMs, Math.max(r.from, r.to)));
  if (to - from < MIN_RANGE_MS || (from === 0 && to === durationMs)) return null;
  return { from: Math.round(from), to: Math.round(to) };
}

/**
 * What selecting a drill does (#26): its span as the range, the whole recording (range null) when it covers all
 * of it, or null when it is shorter than MIN_RANGE_MS and cannot be selected (nothing must change then).
 * `startMs` is where the playhead goes.
 */
export function drillSelection(seg: Range, durationMs: number): { range: Range | null; startMs: number } | null {
  if (!(seg.to - seg.from >= MIN_RANGE_MS)) return null;
  const range = clampRange(seg, durationMs);
  return { range, startMs: range ? range.from : 0 };
}

export interface ReplayQuery {
  posMs: number;
  speed: PlaybackSpeed;
  range: Range | null;
  /** A drill (drill_start event id) to select as the range, from links in other views. */
  drill: string | null;
  /** Devices to isolate and chart, from links in other views. */
  focus: string[];
}

const ID = /^[A-Za-z0-9_-]{1,64}$/;

/** Playback position, speed and range kept in the URL so a refresh or shared link opens at the same moment. */
export function parseReplayQuery(search: string, durationMs: number, startMs: number | null = null): ReplayQuery {
  const q = new URLSearchParams(search);
  const num = (k: string) => (q.get(k) === null || q.get(k) === "" ? NaN : Number(q.get(k)));
  const t = num("t");
  const sp = num("speed");
  const from = num("from");
  const to = num("to");
  // P06-M02: links from the spatial view give the range as device times (epoch ms): start, end.
  const absStart = num("start");
  const absEnd = num("end");
  const range = clampRange(
    Number.isFinite(from) && Number.isFinite(to)
      ? { from: from * 1000, to: to * 1000 }
      : startMs !== null && Number.isFinite(absStart) && Number.isFinite(absEnd)
        ? { from: absStart - startMs, to: absEnd - startMs }
        : null,
    durationMs,
  );
  let posMs = Number.isFinite(t) && t > 0 ? Math.min(durationMs, Math.round(t * 1000)) : range ? range.from : 0;
  if (range && (posMs < range.from || posMs > range.to)) posMs = range.from;
  const speed = (PLAYBACK_SPEEDS as readonly number[]).includes(sp) ? (sp as PlaybackSpeed) : 1;
  const drill = q.get("drill");
  const focus = (q.get("focus") ?? "").split(",").filter((id) => ID.test(id)).slice(0, 3);
  return { posMs, speed, range, drill: drill && ID.test(drill) ? drill : null, focus };
}

export function replayQuery(posMs: number, speed: number, range: Range | null = null, extra: Record<string, string> = {}): string {
  const s = (ms: number) => (Math.round(ms) / 1000).toString();
  const q = new URLSearchParams({ t: s(posMs), speed: String(speed) });
  if (range) {
    q.set("from", s(range.from));
    q.set("to", s(range.to));
  }
  for (const [k, v] of Object.entries(extra)) if (v) q.set(k, v);
  return `?${q.toString()}`;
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

/* ---------- Drill segments and event markers ---------- */

export interface Segment {
  /** The drill_start event id (the same id the metrics, team report and observations use for the drill window). */
  id: string;
  label: string;
  /** ms from the start of the recording, clipped to the recording. */
  from: number;
  to: number;
  /** True when the drill has no end event: it runs to the next drill or to the end of the recording. */
  openEnd: boolean;
  /** True when part of the drill lies outside the recording (clipped). */
  clipped: boolean;
}

export interface Marker {
  id: string;
  kind: SessionEvent["kind"];
  label: string | null;
  deviceId: string | null;
  /** ms from the start of the recording; may lie outside [0, duration]. */
  at: number;
  inside: boolean;
}

/**
 * Drills as segments of the recording, by the same rule as the metrics windows
 * (`windowsOf` in @kinetics/metrics): a drill runs from its drill_start to the
 * next drill event, or to the end. Drills entirely outside the recording are left
 * out; their events still appear in `markersOf`.
 */
/** A drill that starts or ends this close outside the recorded samples is not called clipped (a sample is rarely exactly on the event). */
export const CLIP_TOLERANCE_MS = 1000;

export function segmentsOf(events: readonly SessionEvent[], span: { start: number; end: number }): Segment[] {
  const drills = events.filter((e) => e.kind === "drill_start" || e.kind === "drill_end").sort((a, b) => Date.parse(a.t) - Date.parse(b.t));
  const dur = span.end - span.start;
  const out: Segment[] = [];
  drills.forEach((e, i) => {
    if (e.kind !== "drill_start") return;
    const next = drills[i + 1];
    const a = Date.parse(e.t) - span.start;
    const b = next ? Date.parse(next.t) - span.start : dur;
    if (b < 0 || a > dur || b <= a) return;
    out.push({ id: e.id, label: e.label ?? "Drill", from: Math.max(0, a), to: Math.min(dur, b), openEnd: !next || next.kind !== "drill_end", clipped: a < -CLIP_TOLERANCE_MS || b > dur + CLIP_TOLERANCE_MS });
  });
  return out;
}

export function markersOf(events: readonly SessionEvent[], span: { start: number; end: number }): Marker[] {
  const dur = span.end - span.start;
  return [...events]
    .sort((a, b) => Date.parse(a.t) - Date.parse(b.t))
    .map((e) => {
      const at = Date.parse(e.t) - span.start;
      return { id: e.id, kind: e.kind, label: e.label, deviceId: e.deviceId, at, inside: at >= 0 && at <= dur };
    });
}

/**
 * The events that lie inside the recording: the one set used for event navigation and for "at this moment" (#27).
 * Events outside the recorded data stay in the annotated list only.
 */
export function insideMarkers(markers: readonly Marker[]): Marker[] {
  return markers.filter((m) => m.inside);
}

/** The latest coach mark inside the recording at or before `pos` and no more than `withinMs` earlier (for "at this moment"). */
export function recentMark(markers: readonly Marker[], pos: number, withinMs = 10_000): Marker | null {
  let best: Marker | null = null;
  for (const m of insideMarkers(markers)) if (m.kind === "mark" && m.at <= pos && pos - m.at <= withinMs) best = m;
  return best;
}

/**
 * The nearest event or drill boundary strictly before (dir -1) or after (dir 1) `pos`, among the events inside
 * the recording (keyboard "jump to event"). Coincident events are one stop; distinct times are never skipped,
 * however close (#27).
 */
export function stepEvent(markers: readonly Marker[], pos: number, dir: 1 | -1): number | null {
  const times = [...new Set(insideMarkers(markers).map((m) => m.at))].sort((a, b) => a - b);
  if (dir > 0) return times.find((t) => t > pos) ?? null;
  for (let i = times.length - 1; i >= 0; i--) if (times[i]! < pos) return times[i]!;
  return null;
}

/* ---------- Synchronized charts ---------- */

/**
 * A series for a chart over [from, to], at most about `maxPoints` points. When there
 * are more samples, each step keeps its lowest and highest value (in time order),
 * so peaks and dips survive; nothing is averaged. A gap longer than `gapMs`, or an
 * unknown value, breaks the line (null).
 */
export function chartSeries(
  points: HistoryPoint[],
  pick: (p: HistoryPoint) => number | null,
  from: number,
  to: number,
  maxPoints = 600,
  gapMs = 3000,
): { t: number; v: number | null }[] {
  const pts = between(points, from, to);
  const out: { t: number; v: number | null }[] = [];
  if (pts.length <= maxPoints) {
    for (const p of pts) {
      const prev = out[out.length - 1];
      const v = pick(p);
      if (prev && prev.v !== null && v !== null && p.t - prev.t > gapMs) out.push({ t: prev.t + 1, v: null });
      out.push({ t: p.t, v });
    }
    return out;
  }
  const push = (t: number, v: number | null) => out.push({ t, v });
  // Each sample belongs to a step by its index relative to the range start. The index never decreases with
  // time, every pass of the outer loop consumes at least one sample, and a zero span is a single step, so the
  // loop always terminates (comparing against a rounded absolute bound could re-read one sample forever, #23).
  const buckets = Math.max(1, Math.floor(maxPoints / 2));
  const span = to - from;
  const bucketOf = (t: number) => (span > 0 ? Math.min(buckets - 1, Math.max(0, Math.floor(((t - from) / span) * buckets))) : 0);
  // A missing value or a long gap anywhere between two kept samples breaks the line between them (#28): the
  // break is carried across steps, so the line never joins two kept extrema over an unknown interval.
  let breakAt: number | null = null;
  const brk = (t: number) => {
    breakAt ??= t;
  };
  const keep = (t: number, v: number) => {
    if (breakAt !== null && (out.length === 0 || out[out.length - 1]!.v !== null)) push(breakAt, null);
    breakAt = null;
    push(t, v);
  };
  let i = 0;
  while (i < pts.length) {
    const k = bucketOf(pts[i]!.t);
    const first = i;
    const vals: (number | null)[] = [];
    let lo = -1;
    let hi = -1;
    for (; i < pts.length && bucketOf(pts[i]!.t) === k; i++) {
      const v = pick(pts[i]!);
      vals.push(v);
      if (v === null) continue;
      if (lo < 0 || v < vals[lo - first]!) lo = i;
      if (hi < 0 || v > vals[hi - first]!) hi = i;
    }
    // The lowest and highest value of the step, in time order, with a break before either when a value was
    // missing (or the samples were far apart) since the previously kept sample.
    for (let j = first; j < i; j++) {
      const p = pts[j]!;
      if (j > 0 && p.t - pts[j - 1]!.t > gapMs) brk(pts[j - 1]!.t + 1);
      const v = vals[j - first]!;
      if (v === null) brk(p.t);
      else if (j === lo || j === hi) keep(p.t, v);
    }
  }
  if (breakAt !== null && (out.length === 0 || out[out.length - 1]!.v !== null)) push(breakAt, null);
  return out;
}

/** Index bounds [lo, hi) of the points with from ≤ t ≤ to (binary search, no copy). */
function indexBounds(points: readonly HistoryPoint[], from: number, to: number): [number, number] {
  let lo = 0;
  let hi = points.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (points[mid]!.t < from) lo = mid + 1;
    else hi = mid;
  }
  let end = lo;
  let h2 = points.length;
  while (end < h2) {
    const mid = (end + h2) >> 1;
    if (points[mid]!.t <= to) end = mid + 1;
    else h2 = mid;
  }
  return [lo, end];
}

/** The highest known value in [from, to] with its sample time (the earliest on a tie), by a direct scan without temporary arrays. */
export function peakOf(points: readonly HistoryPoint[], pick: (p: HistoryPoint) => number | null, from: number, to: number): { t: number; v: number } | null {
  const [lo, hi] = indexBounds(points, from, to);
  let best: { t: number; v: number } | null = null;
  for (let i = lo; i < hi; i++) {
    const v = pick(points[i]!);
    if (v !== null && (!best || v > best.v)) best = { t: points[i]!.t, v };
  }
  return best;
}

const peakCache = new WeakMap<readonly HistoryPoint[], Map<string, { t: number; v: number } | null>>();
/**
 * `peakOf`, cached per track, measure and range (#29): playhead and hover changes repeat the same question on
 * every frame, so only a new track, measure or range scans the samples again. `measure` names `pick`.
 */
export function cachedPeak(points: readonly HistoryPoint[], measure: string, pick: (p: HistoryPoint) => number | null, from: number, to: number): { t: number; v: number } | null {
  let m = peakCache.get(points);
  if (!m) peakCache.set(points, (m = new Map()));
  const key = `${measure}:${from}:${to}`;
  if (m.has(key)) return m.get(key)!;
  if (m.size >= 64) m.clear();
  const v = peakOf(points, pick, from, to);
  m.set(key, v);
  return v;
}

/**
 * Line pattern index of each charted athlete, by device id, in the full comparison order. Every panel and the
 * legend look patterns up by device, so a panel that omits an athlete keeps the others' patterns (#24).
 */
export function linePatterns(deviceIds: string[]): Map<string, number> {
  return new Map(deviceIds.map((id, i) => [id, i]));
}

/** The value at or just before t (no interpolation), with its sample time, or null. */
export function valueAt(points: HistoryPoint[], pick: (p: HistoryPoint) => number | null, t: number, maxAgeMs: number): { t: number; v: number } | null {
  const pts = between(points, t - maxAgeMs, t);
  for (let i = pts.length - 1; i >= 0; i--) {
    const v = pick(pts[i]!);
    if (v !== null) return { t: pts[i]!.t, v };
  }
  return null;
}
