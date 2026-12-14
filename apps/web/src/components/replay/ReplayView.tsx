"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import type { ReplayResponse, SessionDevice, SessionEvent, SessionSummary } from "@kinetics/telemetry";
import { getJson } from "@/lib/api";
import { DASH, fmtAccuracy, fmtSpeedMph, fmtTime } from "@/lib/format";
import { availability, HISTORY_MS, type FieldMode, type HistoryWindow } from "@/lib/field-modes";
import { fieldMaxH } from "@/lib/field-size";
import { byMarker, type DeviceView, type HistoryPoint } from "@/lib/live-state";
import { MAX_COMPARE, NO_FILTER, filterText, isFiltering, matchesFilter, positionGroupsOf, positionsOf, teamsOf, toggleCompare, type GroupFilter } from "@/lib/live-view";
import {
  advance,
  between,
  clampRange,
  deviceViewAt,
  drillSelection,
  fmtElapsed,
  historyOf,
  markersOf,
  MIN_RANGE_MS,
  parseReplayQuery,
  PLAYBACK_SPEEDS,
  recentMark,
  replayQuery,
  segmentsOf,
  stateAt,
  stepEvent,
  timeline,
  trackFromColumns,
  type Range,
  type ReplayState,
  type ReplayStatus,
  type ReplayTrack,
} from "@/lib/replay";
import { HrDisclaimer, HrTag, showsSimulatedHr } from "../HrProvenance";
import { SyntheticChip } from "../SyntheticChip";
import { Segmented, THEMES, useTheme } from "../concepts/shared";
import { SizeHandle, SizePresets, ToolRow, useFieldSize } from "../live/FieldLayout";
import { LiveField, type Accuracy, type Labels, type Others } from "../live/LiveField";
import { Detail, Roster } from "../live/Panels";
import { spatialLinkQuery } from "@/lib/spatial-view";
import { ReplayTimeline } from "./ReplayTimeline";
import { SyncCharts, type ChartAthlete } from "./SyncCharts";

/*
 * P06-M01 — advanced replay (docs/design/replay.md, D-037). The stored telemetry
 * of a session drawn on the approved live field (pan, zoom, modes, movement
 * trails, isolation, filters), with a timeline of drills and coach marks, a
 * selectable time range, drill segments and speed and heart-rate charts that
 * share the playhead. Everything comes from persisted telemetry
 * (GET /v1/sessions/:id/replay); nothing is interpolated.
 */

interface Loaded {
  session: SessionSummary;
  devices: SessionDevice[];
  events: SessionEvent[];
  tracks: Map<string, ReplayTrack>;
  history: Record<string, HistoryPoint[]>;
  span: { start: number; end: number } | null;
  rows: number;
  limit: number;
  truncated: boolean;
}

async function fetchRecording(sessionId: string, signal?: AbortSignal): Promise<Loaded> {
  const id = encodeURIComponent(sessionId);
  const [detail, rec, ev] = await Promise.all([
    getJson<{ session: SessionSummary; devices: SessionDevice[] }>(`/v1/sessions/${id}`, signal),
    getJson<ReplayResponse>(`/v1/sessions/${id}/replay`, signal),
    getJson<{ events: SessionEvent[] }>(`/v1/sessions/${id}/events`, signal),
  ]);
  const t0 = rec.t0 === null ? 0 : Date.parse(rec.t0);
  const byId = new Map(rec.devices.map((d) => [d.deviceId, d]));
  const empty = { dt: [], seq: [], x: [], y: [], hAcc: [], speed: [], heading: [], hr: [], hrSrc: [], battery: [], synthetic: false };
  const tracks = new Map(detail.devices.map((d) => [d.deviceId, trackFromColumns(byId.get(d.deviceId) ?? { deviceId: d.deviceId, ...empty }, t0, rec.hrSources, d.expectedIntervalS)]));
  const history = Object.fromEntries([...tracks].map(([id, tr]) => [id, historyOf(tr)]));
  return {
    session: detail.session,
    devices: [...detail.devices].sort(byMarker),
    events: ev.events,
    tracks,
    history,
    span: timeline([...tracks.values()]),
    rows: rec.rows,
    limit: rec.limit,
    truncated: rec.truncated,
  };
}

type TrailChoice = HistoryWindow | "range";

/** While playing, the URL is updated this often (ms of real time). */
const URL_INTERVAL_MS = 500;

export function ReplayView({ sessionId }: { sessionId: string }) {
  const [theme, setTheme] = useTheme();
  const [data, setData] = useState<Loaded | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [posMs, setPosState] = useState(0);
  const posRef = useRef(0);
  const setPosMs = useCallback((ms: number) => {
    posRef.current = ms;
    setPosState(ms);
  }, []);
  const [speed, setSpeed] = useState<number>(1);
  const [playing, setPlaying] = useState(false);
  const [range, setRangeRaw] = useState<Range | null>(null);
  const [note, setNote] = useState("");
  const restored = useRef(false);

  const [sel, setSel] = useState<string | null>(null);
  const [trail, setTrail] = useState<TrailChoice>("10s");
  const [mode, setModeRaw] = useState<FieldMode>("positions");
  const [others, setOthers] = useState<Others>("dim");
  const [isolated, setIsolated] = useState<string[] | null>(null);
  const [labels, setLabels] = useState<Labels>("number");
  const [accuracy, setAccuracy] = useState<Accuracy>("selected");
  const [filter, setFilter] = useState<GroupFilter>(NO_FILTER);
  const [compare, setCompare] = useState<string[]>([]);
  const [hover, setHover] = useState<number | null>(null);
  const [size, saveSize, previewSize] = useFieldSize();
  const gridRef = useRef<HTMLDivElement>(null);

  const durationMs = data?.span ? data.span.end - data.span.start : 0;
  const segments = useMemo(() => (data?.span ? segmentsOf(data.events, data.span) : []), [data]);
  const markers = useMemo(() => (data?.span ? markersOf(data.events, data.span) : []), [data]);

  const apply = useCallback(
    (loaded: Loaded) => {
      setData(loaded);
      if (restored.current) return;
      // Restore position, speed and range from the URL on first load, so a refresh or a shared link opens at the same moment.
      restored.current = true;
      const dur = loaded.span ? loaded.span.end - loaded.span.start : 0;
      const q = parseReplayQuery(window.location.search, dur, loaded.span?.start ?? null);
      let r = q.range;
      let pos = q.posMs;
      if (q.drill && loaded.span) {
        const seg = segmentsOf(loaded.events, loaded.span).find((s) => s.id === q.drill);
        // A drill too short to select leaves the linked range and position as they are (#26).
        const chosen = seg ? drillSelection(seg, dur) : null;
        if (chosen) {
          r = chosen.range;
          pos = chosen.startMs;
        }
      }
      setRangeRaw(r);
      setPosMs(pos);
      setSpeed(q.speed);
      const focus = q.focus.filter((id) => loaded.devices.some((d) => d.deviceId === id));
      if (focus.length) {
        setCompare(focus);
        setIsolated(focus);
        setSel(focus[0]!);
      }
    },
    [setPosMs],
  );
  const fail = useCallback((e: Error) => setError(e.message.startsWith("404") ? "Session not found." : `Could not load the recording (${e.message}).`), []);
  const reload = () => void fetchRecording(sessionId).then(apply, fail);

  useEffect(() => {
    const ac = new AbortController();
    fetchRecording(sessionId, ac.signal).then(apply, (e: Error) => {
      if (!ac.signal.aborted) fail(e);
    });
    return () => ac.abort();
  }, [sessionId, apply, fail]);

  // Keep the URL in step, so a refresh or a shared link opens at the same moment (#5). While paused every
  // change is written at once. While playing, a stable timer writes the current position every
  // URL_INTERVAL_MS (the playback frames do not restart it), and a change of speed, range or theme, a pause,
  // the end of playback and a seek write at once. Nothing survives unmount.
  const urlState = useRef({ speed, range, theme, isolated });
  const writeUrl = useCallback(() => {
    if (!restored.current) return;
    const u = urlState.current;
    const extra: Record<string, string> = { theme: u.theme };
    if (u.isolated?.length) extra.focus = u.isolated.join(",");
    window.history.replaceState(null, "", replayQuery(posRef.current, u.speed, u.range, extra));
  }, []);
  useEffect(() => {
    urlState.current = { speed, range, theme, isolated };
    if (!playing) writeUrl();
  }, [posMs, speed, range, playing, theme, isolated, writeUrl]);
  useEffect(() => {
    if (!playing) return;
    writeUrl();
    const id = setInterval(writeUrl, URL_INTERVAL_MS);
    return () => clearInterval(id);
  }, [playing, speed, range, theme, isolated, writeUrl]);

  const startMs = range?.from ?? 0;
  const endMs = range?.to ?? durationMs;

  // Playback clock: real time × speed, to the end of the range or recording. The drawing rate is independent of the data rate.
  useEffect(() => {
    if (!playing) return;
    let raf = 0;
    let last = performance.now();
    const step = (now: number) => {
      const r = advance(posRef.current, now - last, speed, endMs);
      last = now;
      setPosMs(r.posMs);
      if (r.ended) setPlaying(false);
      else raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [playing, speed, endMs, setPosMs]);

  const t = (data?.span?.start ?? 0) + posMs;
  const list: DeviceView[] = useMemo(() => (data ? data.devices.map((d) => deviceViewAt(d, data.tracks.get(d.deviceId)!, t)) : []), [data, t]);
  // The trail actually in effect, resolved once for the control, the history, the field and its summary (#25):
  // "Range" without a range is shown and drawn as 10 s. At the range start the range trail is zero long.
  const effTrail: TrailChoice = trail === "range" && !range ? "10s" : trail;
  const trailMs = effTrail === "range" && range ? Math.max(0, posMs - range.from) : HISTORY_MS[effTrail === "range" ? "10s" : effTrail];
  // History up to the playhead only: trails, coverage and sparklines never show what happens later.
  const history = useMemo(() => {
    if (!data) return {};
    const back = Math.max(HISTORY_MS["3m"], trailMs);
    return Object.fromEntries(Object.entries(data.history).map(([id, h]) => [id, between(h, t - back, t)]));
  }, [data, t, trailMs]);

  const teams = useMemo(() => teamsOf(list), [list]);
  const positions = useMemo(() => positionsOf(list), [list]);
  const groups = useMemo(() => positionGroupsOf(positions), [positions]);
  const avail = useMemo(() => availability(list, data?.history ?? {}), [list, data]);
  const unavailable: Record<FieldMode, string | null> = { positions: null, speed: avail.speed, hr: avail.hr, coverage: avail.coverage, spacing: avail.spacing };
  const activeMode: FieldMode = unavailable[mode] ? "positions" : mode;
  const setMode = (m: FieldMode) => {
    setModeRaw(m);
    if ((m === "speed" || m === "hr") && effTrail === "off") setTrail("10s");
  };
  /** Sets the range; clearing it turns a "Range" trail into the 10 s trail the control then shows (#25). */
  const setRangeState = (r: Range | null) => {
    setRangeRaw(r);
    if (!r) setTrail((x) => (x === "range" ? "10s" : x));
  };

  if (error) return <p role="alert" className="p-6">{error}</p>;
  if (!data) return <p className="p-6">Loading recording…</p>;

  const { session, span } = data;
  const simulatedHr = showsSimulatedHr(session.synthetic, list);
  const clampToRange = (ms: number) => Math.max(startMs, Math.min(endMs, ms));
  const seek = (ms: number) => {
    setPosMs(clampToRange(ms));
    if (playing) writeUrl();
  };
  /** A jump to a moment outside the selected range shows the whole recording again. */
  const jump = (ms: number) => {
    const m = Math.max(0, Math.min(durationMs, ms));
    if (range && (m < range.from || m > range.to)) {
      setRangeState(null);
      setNote("Range cleared: that moment is outside it.");
    }
    setPosMs(m);
    if (playing) writeUrl();
  };
  const setRange = (r: Range | null, why: string) => {
    const c = clampRange(r, durationMs);
    if (r && !c) {
      setNote("That range is shorter than 1 second or covers the whole recording; nothing was changed.");
      return;
    }
    setRangeState(c);
    if (c && (posRef.current < c.from || posRef.current > c.to)) setPosMs(c.from);
    setNote(c ? `${why} Range ${fmtElapsed(c.from)}–${fmtElapsed(c.to)}.` : "Showing the whole recording.");
  };
  const atEnd = posMs >= endMs;
  const pill = "min-h-11 rounded-full px-4 font-semibold";
  const outline = { border: "var(--border-w) solid var(--border)", color: "var(--text)" } as const;
  const isolatedOn = isolated?.filter((id) => list.some((d) => d.deviceId === id)) ?? null;
  const isolate = (ids: string[] | null) => setIsolated(ids && ids.length ? ids : null);
  const selected = list.find((d) => d.deviceId === sel) ?? null;
  const toggle = (id: string) => setSel((s) => (s === id ? null : id));
  const markerOf = (id: string) => list.find((d) => d.deviceId === id)?.marker ?? null;
  const shown = list.filter((d) => matchesFilter(d, filter));
  const drillNow = segments.find((s) => posMs >= s.from && posMs < s.to) ?? null;
  const markNow = recentMark(markers, posMs);
  const charted = (compare.length ? compare : sel ? [sel] : []).filter((id) => data.tracks.has(id));
  const chartAthletes = chartAthletesOf(data, charted);
  const prevEvent = stepEvent(markers, posMs, -1);
  const nextEvent = stepEvent(markers, posMs, 1);
  const trailText = effTrail === "range" && range ? `the selected range up to the playhead (${fmtElapsed(Math.max(0, posMs - range.from))})` : undefined;

  const dimTip = isFiltering(filter) ? null : "Choose a team or position filter first.";
  const toolbar = (
    <>
      <ToolRow label="Draw" group="What the field draws">
        <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Field mode" data-testid="field-modes">
          <Segmented
            label="Field mode"
            options={[
              { id: "positions", label: "Positions", tip: "Positions: draw each athlete's recorded position only" },
              { id: "speed", label: "Speed", unavailable: avail.speed, tip: "Speed: colour the movement trail by speed band and label each athlete with their speed" },
              { id: "hr", label: "Heart rate", unavailable: avail.hr, tip: "Heart rate: colour the movement trail by heart-rate band and label each athlete with their heart rate" },
              { id: "coverage", label: "Coverage", unavailable: avail.coverage, tip: "Coverage: shade the five-yard squares where the shown athletes spent time in the trail period" },
              { id: "spacing", label: "Spacing", unavailable: avail.spacing, tip: "Spacing: outline one team's shape at this moment and measure its width, depth and nearest-teammate distances" },
            ]}
            value={activeMode}
            onChange={setMode}
          />
        </div>
        <Segmented
          label="Movement trail"
          options={[
            { id: "off", label: "No trail", tip: "No trail: draw no movement trails" },
            { id: "10s", label: "10 s", tip: "10 s: draw each athlete's recorded positions of the 10 seconds before the playhead" },
            { id: "1m", label: "1 min", tip: "1 min: draw the recorded positions of the minute before the playhead" },
            { id: "3m", label: "3 min", tip: "3 min: draw the recorded positions of the 3 minutes before the playhead" },
            { id: "range", label: "Range", unavailable: range ? null : "Select a time range first.", tip: "Range: draw the recorded positions from the start of the selected range to the playhead" },
          ]}
          value={effTrail}
          onChange={setTrail}
        />
        {activeMode === "positions" && (
          <Segmented
            label="Marker labels"
            options={[
              { id: "number", label: "Numbers", tip: "Numbers: show only the number on each marker" },
              { id: "speed", label: "+ Speed", unavailable: avail.speed, tip: "+ Speed: also write each athlete's recorded speed beside the marker" },
            ]}
            value={avail.speed ? "number" : labels}
            onChange={setLabels}
          />
        )}
        <Segmented
          label="Accuracy rings"
          options={[
            { id: "selected", label: "Accuracy: selected", tip: "Accuracy: selected: draw the reported accuracy ring for the selected athlete only" },
            { id: "all", label: "Accuracy: all", unavailable: avail.accuracy, tip: "Accuracy: all: draw the reported accuracy ring around every athlete" },
          ]}
          value={avail.accuracy ? "selected" : accuracy}
          onChange={setAccuracy}
        />
      </ToolRow>
      {(teams.length > 0 || positions.length > 0) && (
        <ToolRow label="Show" group="Group filter" testid="group-filter">
          {teams.length > 0 && (
            <Segmented
              label="Team"
              options={[{ id: "all", label: "All teams", tip: "All teams: stop filtering by team" }, ...teams.map((x) => ({ id: x, label: x, tip: `${x}: show only ${x} in the roster and highlight them on the field` }))]}
              value={filter.team}
              onChange={(team) => setFilter((f) => ({ ...f, team }))}
            />
          )}
          {positions.length > 0 && (
            <label className="inline-flex items-center gap-2 text-sm max-w-full">
              Position
              <select
                className="min-h-11 min-w-0 max-w-full rounded-full px-3 font-semibold"
                style={{ background: "var(--subtle)", border: "var(--border-w) solid var(--border)", color: "var(--text)" }}
                value={filter.position}
                onChange={(e) => setFilter((f) => ({ ...f, position: e.target.value }))}
                data-tip="Position: show only athletes in a position or position group in the roster, and highlight them on the field"
              >
                <option value="all">All positions</option>
                {groups.length > 0 && (
                  <optgroup label="Position groups">
                    {groups.map((g) => (
                      <option key={g.id} value={g.id}>{g.label} ({g.positions.filter((x) => positions.includes(x)).join(", ")})</option>
                    ))}
                  </optgroup>
                )}
                <optgroup label="Positions">
                  {positions.map((x) => (
                    <option key={x} value={x}>{x}</option>
                  ))}
                </optgroup>
              </select>
            </label>
          )}
          <Segmented
            label="Athletes outside the filter"
            options={[
              { id: "dim", label: "Others dimmed", unavailable: dimTip, tip: "Others dimmed: athletes outside the filter stay on the field, faded" },
              { id: "hide", label: "Others hidden", unavailable: dimTip, tip: "Others hidden: remove athletes outside the filter from the field (the roster still lists them)" },
            ]}
            value={others}
            onChange={setOthers}
          />
        </ToolRow>
      )}
    </>
  );

  return (
    <div className="concept min-h-full flex-1" data-theme={theme} data-testid="replay-view">
      <header className="flex flex-wrap items-center gap-x-3 gap-y-2 px-4 pt-2.5 pb-2">
        <Link href="/" className="min-h-11 inline-flex items-center font-bold text-[17px] no-underline" style={{ color: "var(--text)" }} data-tip="Kinetics: go to the start page (sessions and teams)">Kinetics</Link>
        <h1 className="text-[17px] font-semibold truncate max-w-[260px]" title={session.name}>{session.name} · Replay</h1>
        {session.synthetic ? <SyntheticChip label="SYNTHETIC DATA" /> : <SyntheticChip label="DEVELOPER TEST · REAL LOCATION" />}
        <span className="text-sm num muted hidden xl:inline" data-testid="replay-source">
          {data.rows.toLocaleString("en-US")} stored samples · {session.endedAt ? `ended ${fmtTime(session.endedAt)}` : "session still in progress"}
        </span>
        <span className="flex-1" />
        {!session.endedAt && (
          <button type="button" className={pill} style={outline} onClick={reload} data-tip="Load newer data: fetch the samples and events stored since this page loaded (the session is still in progress)">
            Load newer data
          </button>
        )}
        <Segmented label="Theme" options={THEMES} value={theme} onChange={setTheme} />
        <Link href={`/sessions/${sessionId}?theme=${theme}`} className={`${pill} inline-flex items-center no-underline`} style={outline} data-tip={session.endedAt ? "Session: open this session's page" : "Live view: go back to the live field for this session"}>
          {session.endedAt ? "Session" : "Live view"}
        </Link>
      </header>
      {simulatedHr && <div className="px-4 pb-1"><HrDisclaimer /></div>}
      {data.truncated && (
        <p role="alert" className="mx-4 mb-2 rounded-lg p-3 text-sm" style={{ background: "var(--warn-bg)", color: "var(--warn-fg)" }} data-testid="replay-truncated">
          ! This recording is longer than the replay limit; only its first {data.limit.toLocaleString("en-US")} samples are shown, so its last part is missing.
        </p>
      )}

      {!span ? (
        <p className="card mx-4 p-4">Nothing was recorded in this session, so there is nothing to replay.</p>
      ) : (
        <div
          ref={gridRef}
          className="grid grid-cols-[minmax(0,1fr)] gap-x-1.5 gap-y-3 px-4 pb-3 lg:grid-cols-[minmax(0,1fr)_12px_var(--side-w)] items-start"
          style={{ "--side-w": `${size.sideW}px`, "--field-max-h": fieldMaxH(size) } as CSSProperties}
          data-size={size.preset}
        >
          <div className="flex flex-col gap-2 min-w-0">
            <section aria-label="At this moment" className="card relative px-3 py-1.5 flex flex-wrap items-center gap-x-4 gap-y-1 min-h-[52px] text-sm" data-testid="moment-strip">
              <span className="num font-bold text-base" data-testid="moment-clock">{fmtElapsed(posMs)}</span>
              <span data-testid="moment-drill">
                {drillNow ? (
                  <><span className="muted">Drill</span> <b>{drillNow.label}</b> <span className="num muted">{fmtElapsed(posMs - drillNow.from)} in</span></>
                ) : (
                  <span className="muted">No drill at this moment</span>
                )}
              </span>
              {markNow && (
                <span data-testid="moment-mark">
                  ▲ Mark at <span className="num">{fmtElapsed(markNow.at)}</span>
                  {markNow.label ? `: “${markNow.label}”` : ""}
                  {markNow.deviceId ? ` (#${markerOf(markNow.deviceId) ?? "?"})` : ""}
                </span>
              )}
              <span className="num muted">device time {fmtTime(new Date(t).toISOString())}</span>
            </section>

            {isolatedOn && (
              <p className="card px-3 py-1.5 flex flex-wrap items-center gap-2 text-sm" data-testid="isolation-note" role="status">
                <b>Isolated:</b> {isolatedOn.map((id) => `#${markerOf(id)}`).join(", ")} · everyone else is hidden on the field (the roster still lists them).
                <button type="button" className={pill} style={outline} data-tip="Show everyone: end the isolation and draw every athlete on the field again" onClick={() => setIsolated(null)}>
                  Show everyone
                </button>
              </p>
            )}

            <LiveField
              list={list}
              history={history}
              end={t}
              now={t}
              sel={sel}
              onSelect={toggle}
              labels={labels}
              accuracy={avail.accuracy ? "selected" : accuracy}
              inFilter={(d) => matchesFilter(d, filter)}
              others={others}
              isolated={isolatedOn}
              mode={activeMode}
              historyWindow={effTrail === "range" ? "3m" : effTrail}
              historyMs={effTrail === "range" ? trailMs : undefined}
              historyText={trailText}
              avail={avail}
              simulatedHr={simulatedHr}
              teams={teams}
              calibration={session.field ?? null}
              toolbar={toolbar}
              viewExtra={<SizePresets size={size} save={saveSize} />}
            />

            <section aria-label="Playback" className="card px-3 py-3 flex flex-col gap-3" data-testid="playback">
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  data-testid="play-button"
                  className="min-h-11 min-w-28 rounded-full px-5 font-semibold"
                  style={{ background: "var(--accent)", color: "var(--on-accent)" }}
                  data-tip={playing ? "Pause: stop playback at this moment" : atEnd ? `Replay: play again from ${range ? "the start of the range" : "the start"}` : "Play: play the recording from this moment at the chosen speed"}
                  onClick={() => {
                    if (playing) setPlaying(false);
                    else {
                      if (atEnd) setPosMs(startMs);
                      setPlaying(true);
                    }
                  }}
                >
                  {playing ? "❚❚ Pause" : atEnd ? "↺ Replay" : "▶ Play"}
                </button>
                <button type="button" className={pill} style={outline} onClick={() => seek(posMs - 5000)} data-tip="−5 s: jump back 5 seconds">
                  <span aria-hidden="true">−5 s</span>
                  <span className="sr-only">Back 5 seconds</span>
                </button>
                <button type="button" className={pill} style={outline} onClick={() => seek(posMs + 5000)} data-tip="+5 s: jump forward 5 seconds">
                  <span aria-hidden="true">+5 s</span>
                  <span className="sr-only">Forward 5 seconds</span>
                </button>
                <button type="button" className={pill} style={outline} disabled={prevEvent === null} onClick={() => prevEvent !== null && jump(prevEvent)} data-testid="prev-event" data-tip={prevEvent === null ? "Previous event: not available now. There is no drill start, drill end or mark before this moment" : `Previous event: jump to the drill start, drill end or mark at ${fmtElapsed(prevEvent)}`}>
                  ◀ Event
                </button>
                <button type="button" className={pill} style={outline} disabled={nextEvent === null} onClick={() => nextEvent !== null && jump(nextEvent)} data-testid="next-event" data-tip={nextEvent === null ? "Next event: not available now. There is no drill start, drill end or mark after this moment" : `Next event: jump to the drill start, drill end or mark at ${fmtElapsed(nextEvent)}`}>
                  Event ▶
                </button>
                <span className="num text-lg font-bold ml-1" data-testid="replay-clock" data-pos-ms={Math.round(posMs)}>
                  {fmtElapsed(posMs)} <span className="font-normal text-sm muted">/ {fmtElapsed(durationMs)}</span>
                </span>
                <span className="flex-1" />
                <span role="group" aria-label="Playback speed" className="flex flex-wrap gap-1">
                  {PLAYBACK_SPEEDS.map((s) => (
                    <button
                      key={s}
                      type="button"
                      aria-pressed={speed === s}
                      className="min-h-11 min-w-11 rounded-full px-3 font-semibold num"
                      style={speed === s ? { background: "var(--accent)", color: "var(--on-accent)", border: "var(--border-w) solid var(--accent)" } : outline}
                      onClick={() => setSpeed(s)}
                      data-tip={`${s}×: play back at ${s} times real time`}
                    >
                      {s}×
                    </button>
                  ))}
                </span>
              </div>

              <ReplayTimeline durationMs={durationMs} posMs={posMs} range={range} segments={segments} markers={markers} markerOf={markerOf} onSeek={jump} onRange={(r) => setRange(r, "Range selected on the timeline.")} />

              <input
                type="range"
                data-testid="replay-slider"
                data-tip={range ? "Timeline: drag or use the arrow keys to move within the selected range" : "Timeline: drag or use the arrow keys to move to any moment of the recording"}
                aria-label={range ? "Timeline (selected range)" : "Timeline"}
                aria-valuetext={`${fmtElapsed(posMs)} of ${fmtElapsed(durationMs)}`}
                min={startMs}
                max={endMs}
                step={100}
                value={Math.round(posMs)}
                onChange={(e) => seek(Number(e.target.value))}
                className="w-full min-h-11"
              />

              <div className="flex flex-wrap items-center gap-2 text-sm" role="group" aria-label="Time range" data-testid="range-controls">
                <span className="font-semibold" style={{ fontFamily: "var(--font-label)" }}>Range</span>
                <span className="num" data-testid="range-text">
                  {range ? `${fmtElapsed(range.from)}–${fmtElapsed(range.to)} · ${fmtElapsed(range.to - range.from)} long` : `whole recording · ${fmtElapsed(durationMs)}`}
                </span>
                <button type="button" className={pill} style={outline} onClick={() => setRange({ from: posMs, to: range?.to ?? durationMs }, "Range start set.")} data-testid="range-start" data-tip="Start here: make this moment the start of the range (playback, trails and charts keep to the range)">
                  Start here
                </button>
                <button type="button" className={pill} style={outline} onClick={() => setRange({ from: range?.from ?? 0, to: posMs }, "Range end set.")} data-testid="range-end" data-tip="End here: make this moment the end of the range">
                  End here
                </button>
                <button type="button" className={pill} style={outline} disabled={!range} onClick={() => setRange(null, "")} data-testid="range-clear" data-tip={range ? "Whole recording: clear the range" : "Whole recording: not available now. No range is selected"}>
                  Whole recording
                </button>
                <span className="muted" aria-live="polite" data-testid="range-note">{note}</span>
              </div>
              <p className="text-xs muted">
                Replays the telemetry stored in the database, in device-time order: positions step from one stored sample to the next and nothing is
                interpolated. A dashed, hollow marker is a last recorded position during a gap or a lost position fix. Drag across the strip to select a
                range; click it to move the playhead.
              </p>
            </section>

            <section aria-label="Charts" className="card px-3 py-3 flex flex-col gap-2" data-testid="charts-section">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-sm font-semibold" style={{ fontFamily: "var(--font-label)" }}>
                  Charts · {range ? `range ${fmtElapsed(range.from)}–${fmtElapsed(range.to)}` : "whole recording"}
                </h2>
                <span className="flex-1" />
                {compare.length > 0 && (
                  <>
                    <button type="button" className={pill} style={outline} onClick={() => isolate(compare)} data-testid="isolate-charted" data-tip="Isolate charted: draw only the charted athletes on the field">
                      Isolate charted
                    </button>
                    <button type="button" className={pill} style={outline} onClick={() => setCompare([])} data-tip="Clear: remove every athlete from the charts">
                      Clear charts
                    </button>
                  </>
                )}
              </div>
              {chartAthletes.length === 0 ? (
                <p className="text-sm muted" data-testid="charts-empty">
                  Select an athlete on the field or in the roster to chart their speed and heart rate here. Use “Compare” in their detail to chart up to {MAX_COMPARE} together.
                </p>
              ) : (
                <SyncCharts
                  athletes={chartAthletes}
                  start={span.start}
                  from={span.start + startMs}
                  to={span.start + endMs}
                  pos={t}
                  hover={hover}
                  setHover={setHover}
                  onSeek={(abs) => seek(abs - span.start)}
                  segments={segments}
                  markers={markers}
                  simulatedHr={simulatedHr}
                />
              )}
            </section>

            <Detail
              d={selected}
              now={t}
              history={selected ? (history[selected.deviceId] ?? []) : []}
              end={t}
              teams={teams}
              calibration={session.field ?? null}
              compared={selected !== null && compare.includes(selected.deviceId)}
              compareFull={compare.length >= MAX_COMPARE}
              onCompare={() => selected && setCompare((c) => toggleCompare(c, selected.deviceId))}
              onMark={() => undefined}
              canMark={false}
              hideMark
              compareTarget="the charts"
              isolated={selected !== null && isolatedOn?.length === 1 && isolatedOn[0] === selected.deviceId}
              onIsolate={() => selected && isolate(isolatedOn?.length === 1 && isolatedOn[0] === selected.deviceId ? null : [selected.deviceId])}
              onClose={() => setSel(null)}
            />

            <Segments
              segments={segments}
              markers={markers}
              range={range}
              durationMs={durationMs}
              markerOf={markerOf}
              onDrill={(s) => {
                // Validated before anything changes (#26): a drill too short to be a range leaves playback, the
                // playhead and the range as they are; a drill covering the whole recording shows the whole recording.
                const chosen = drillSelection(s, durationMs);
                if (!chosen) {
                  setNote(`Drill “${s.label}” is shorter than 1 second, so it cannot be selected as a range; nothing was changed.`);
                  return;
                }
                setPlaying(false);
                setRangeState(chosen.range);
                setPosMs(chosen.startMs);
                setNote(chosen.range ? `Drill “${s.label}” selected. Range ${fmtElapsed(chosen.range.from)}–${fmtElapsed(chosen.range.to)}.` : `Drill “${s.label}” covers the whole recording: showing the whole recording.`);
              }}
              onGo={jump}
            />

            <ReplayTable data={data} t={t} />
          </div>

          <SizeHandle size={size} preview={previewSize} save={saveSize} grid={gridRef} />
          <Roster
            list={shown}
            total={list.length}
            filterText={isFiltering(filter) ? filterText(filter) : null}
            onClearFilter={() => setFilter(NO_FILTER)}
            history={history}
            end={t}
            now={t}
            sel={sel}
            setSel={setSel}
            teams={teams}
            compare={compare}
          />
        </div>
      )}
      <nav aria-label="Other views" className="flex flex-wrap gap-2 px-4 pb-4 text-sm">
        <Link
          href={`/sessions/${sessionId}/spatial?${spatialLinkQuery(range && data?.span ? { start: data.span.start + range.from, end: data.span.start + range.to } : null, compare, theme)}`}
          className="min-h-11 inline-flex items-center px-3 rounded-full no-underline font-semibold"
          style={{ color: "var(--text)" }}
          data-tip={range ? "Spatial: heatmap, regions, spacing and routes for the selected time range" : "Spatial: heatmap, regions, spacing and routes for this session"}
          data-testid="replay-spatial-link"
        >
          Spatial
        </Link>
        <Link
          href={`/sessions/${sessionId}/plays?${
            range && data?.span
              ? `from=${data.span.start + range.from}&to=${data.span.start + range.to}&`
              : data?.span
                ? `at=${data.span.start + posMs}&`
                : ""
          }theme=${theme}`}
          className="min-h-11 inline-flex items-center px-3 rounded-full no-underline font-semibold"
          style={{ color: "var(--text)" }}
          data-tip={range ? "Plays run: look for a drawn play in the selected time range" : "Plays run: compare a drawn play with this session, with the playhead as a possible snap"}
          data-testid="replay-plays-link"
        >
          Plays run
        </Link>
        <Link href={`/sessions/${sessionId}/metrics?theme=${theme}`} className="min-h-11 inline-flex items-center px-3 rounded-full no-underline font-semibold" style={{ color: "var(--text)" }} data-tip="Metrics: open distance, speed and heart-rate measures for this session">Metrics</Link>
        <Link href={`/sessions/${sessionId}/team?theme=${theme}`} className="min-h-11 inline-flex items-center px-3 rounded-full no-underline" style={{ color: "var(--text-2)" }} data-tip="Team report: group medians, participation and drill intensity for this session, with n and uncertainty">Team report</Link>
        <Link href={`/sessions/${sessionId}/observations?theme=${theme}`} className="min-h-11 inline-flex items-center px-3 rounded-full no-underline" style={{ color: "var(--text-2)" }} data-tip="Observations: what fixed rules found in this session’s data, each with its measurements">Observations</Link>
        <Link href={`/sessions/${sessionId}/data`} className="min-h-11 inline-flex items-center px-3 rounded-full no-underline" style={{ color: "var(--text-2)" }} data-tip="Device data table: every athlete's latest values as a table, with units and sources">Device data table</Link>
      </nav>
    </div>
  );
}

/** Stable per selection (cached on the loaded data), so the charts do not recompute their series on every playhead step. */
const chartCache = new WeakMap<Loaded, Map<string, ChartAthlete[]>>();
function chartAthletesOf(data: Loaded, ids: string[]): ChartAthlete[] {
  const key = ids.join(",");
  let m = chartCache.get(data);
  if (!m) chartCache.set(data, (m = new Map()));
  let v = m.get(key);
  if (!v) {
    v = ids.map((id) => {
      const d = data.devices.find((x) => x.deviceId === id)!;
      return { deviceId: id, marker: d.marker, label: d.athleteLabel, points: data.history[id] ?? [], hasHr: d.capabilities.hr };
    });
    m.set(key, v);
  }
  return v;
}

function Segments(p: {
  segments: ReturnType<typeof segmentsOf>;
  markers: ReturnType<typeof markersOf>;
  range: Range | null;
  durationMs: number;
  markerOf: (id: string) => string | null;
  onDrill: (s: ReturnType<typeof segmentsOf>[number]) => void;
  onGo: (ms: number) => void;
}) {
  const marks = p.markers.filter((m) => m.kind === "mark");
  const btn = "min-h-11 rounded-full px-4 font-semibold";
  const outline = { border: "var(--border-w) solid var(--border)", color: "var(--text)" } as const;
  const isSel = (s: { from: number; to: number }) => p.range?.from === Math.round(s.from) && p.range?.to === Math.round(s.to);
  return (
    <section aria-label="Drills and marks" className="card px-3 py-3 grid gap-4 md:grid-cols-2" data-testid="segments">
      <div>
        <h2 className="text-sm font-semibold mb-1" style={{ fontFamily: "var(--font-label)" }}>Drills · {p.segments.length}</h2>
        {p.segments.length === 0 ? (
          <p className="text-sm muted">No drills were recorded in this session.</p>
        ) : (
          <ul className="flex flex-col">
            {p.segments.map((s) => (
              <li key={s.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-1 border-b last:border-0" style={{ borderColor: "var(--border)" }} data-testid="segment-row">
                <b className="min-w-0 truncate max-w-[200px]" title={s.label}>{s.label}</b>
                <span className="num text-sm muted">
                  {fmtElapsed(s.from)}–{fmtElapsed(s.to)} · {fmtElapsed(s.to - s.from)}
                  {s.openEnd ? " · no end recorded" : ""}
                  {s.clipped ? " · partly outside the recording" : ""}
                </span>
                <span className="flex-1" />
                <button
                  type="button"
                  className={btn}
                  style={isSel(s) ? { background: "var(--accent)", color: "var(--on-accent)" } : outline}
                  aria-pressed={isSel(s)}
                  disabled={s.to - s.from < MIN_RANGE_MS}
                  onClick={() => p.onDrill(s)}
                  data-tip={
                    s.to - s.from < MIN_RANGE_MS
                      ? `Select drill: not available. “${s.label}” is shorter than 1 second, the shortest range the replay accepts`
                      : s.from <= 0 && s.to >= p.durationMs
                        ? `Select drill: “${s.label}” covers the whole recording; show the whole recording and move to its start`
                        : `Select drill: make “${s.label}” the range (${fmtElapsed(s.from)}–${fmtElapsed(s.to)}) and move to its start`
                  }
                >
                  {isSel(s) ? "✓ Selected" : "Select drill"}
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
      <div>
        <h2 className="text-sm font-semibold mb-1" style={{ fontFamily: "var(--font-label)" }}>Coach marks · {marks.length}</h2>
        {marks.length === 0 ? (
          <p className="text-sm muted">No marks were recorded in this session.</p>
        ) : (
          <ul className="flex flex-col">
            {marks.map((m) => (
              <li key={m.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-1 border-b last:border-0" style={{ borderColor: "var(--border)" }} data-testid="mark-row">
                <span aria-hidden="true">▲</span>
                <span className="num">{m.inside ? fmtElapsed(m.at) : DASH}</span>
                <span className="min-w-0">
                  {m.label ?? <span className="muted">no label</span>}
                  {m.deviceId ? <span className="muted"> · #{p.markerOf(m.deviceId) ?? "?"}</span> : null}
                  {!m.inside && <span className="muted"> · outside the recorded data</span>}
                </span>
                <span className="flex-1" />
                {m.inside && (
                  <button type="button" className={btn} style={outline} onClick={() => p.onGo(m.at)} data-tip={`Go to ${fmtElapsed(m.at)}: move the playhead to this mark`}>
                    Go to {fmtElapsed(m.at)}
                  </button>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}

const STATUS: Record<ReplayStatus, { text: (ageS: number | null) => string; color: string }> = {
  "not-started": { text: () => `${DASH} no data yet`, color: "var(--text-2)" },
  live: { text: () => "● Recorded", color: "var(--up)" },
  "no-fix": { text: () => "! No position fix", color: "var(--down)" },
  gap: { text: (a) => `◌ Gap ${a === null ? "" : Math.round(a) + " s"}`, color: "var(--down)" },
  offline: { text: () => "✕ No data", color: "var(--down)" },
};

/** The stored values at the playhead, one row per athlete: the table alternative to the field. */
function ReplayTable({ data, t }: { data: Loaded; t: number }) {
  const rows: { device: SessionDevice; st: ReplayState }[] = data.devices.map((d) => ({ device: d, st: stateAt(data.tracks.get(d.deviceId)!, t) }));
  const th = "text-left font-semibold px-3 py-2 whitespace-nowrap";
  const td = "px-3 py-1.5 whitespace-nowrap";
  return (
    <section aria-label="Athletes at this moment" tabIndex={0} className="card relative overflow-x-auto" data-testid="replay-table">
      <table className="w-full text-sm">
        <caption className="text-left px-3 pt-3 pb-1 text-xs muted">
          Stored values of the latest sample at the playhead. “—” means unknown, never zero. Heart rate marked “sim” is simulated, not measured.
        </caption>
        <thead className="muted">
          <tr className="border-b" style={{ borderColor: "var(--border)" }}>
            <th scope="col" className={th}>#</th>
            <th scope="col" className={th}>Athlete</th>
            <th scope="col" className={th}>Status</th>
            <th scope="col" className={`${th} text-right`}>Speed</th>
            <th scope="col" className={`${th} text-right`}>Heart rate</th>
            <th scope="col" className={`${th} text-right`}>Position</th>
            <th scope="col" className={`${th} text-right`}>Sample</th>
          </tr>
        </thead>
        <tbody>
          {rows.map(({ device: d, st }) => {
            const s = st.sample;
            const meta = STATUS[st.status];
            const stale = st.status === "gap" || st.status === "offline" ? { color: "var(--text-2)" } : undefined;
            return (
              <tr key={d.deviceId} data-testid="replay-row" data-device={d.deviceId} className="border-b last:border-0" style={{ borderColor: "var(--border)" }}>
                <td className={`${td} num font-bold`}>{d.marker}</td>
                <td className={td}>{d.athleteLabel}</td>
                <td className={`${td} font-semibold`} style={{ color: meta.color }} data-testid="replay-status">{meta.text(st.ageS)}</td>
                <td className={`${td} num text-right`} style={stale}>
                  {fmtSpeedMph(s?.speed ?? null)}<span className="muted"> mph</span>
                </td>
                <td className={`${td} num text-right`} style={stale}>
                  {!d.capabilities.hr ? `${DASH} no sensor` : s?.hr == null ? `${DASH} no reading` : <>{Math.round(s.hr)} bpm<HrTag sample={s} /></>}
                </td>
                <td className={`${td} num text-right`} style={stale}>{s === null ? DASH : s.x === null ? "! no fix" : fmtAccuracy(s.hAcc)}</td>
                <td className={`${td} num text-right`} data-testid="replay-seq">{s ? `#${s.seq} · ${fmtTime(s.t)}` : DASH}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </section>
  );
}
