"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { SessionDevice, SessionSummary, TrajectoryResponse } from "@kinetics/telemetry";
import { getJson } from "@/lib/api";
import { DASH, fmtAccuracy, fmtSpeedMph, fmtTime } from "@/lib/format";
import {
  advance,
  buildTrack,
  fmtElapsed,
  parseReplayQuery,
  PLAYBACK_SPEEDS,
  replayQuery,
  stateAt,
  timeline,
  type ReplayState,
  type ReplayStatus,
  type ReplayTrack,
} from "@/lib/replay";
import { AthleteMarker, type MarkerState } from "./AthleteMarker";
import { Field } from "./Field";
import { HrDisclaimer, HrTag, showsSimulatedHr } from "./HrProvenance";
import { SyntheticChip } from "./SyntheticChip";

interface Loaded {
  session: SessionSummary;
  devices: SessionDevice[];
  tracks: Map<string, ReplayTrack>;
  span: { start: number; end: number } | null;
  sampleCount: number;
  truncated: boolean;
}

/** Loads the session, its devices and every stored sample, and prepares replay tracks. */
async function fetchRecording(sessionId: string, signal?: AbortSignal): Promise<Loaded> {
  const id = encodeURIComponent(sessionId);
  const [detail, traj] = await Promise.all([
    getJson<{ session: SessionSummary; devices: SessionDevice[] }>(`/v1/sessions/${id}`, signal),
    getJson<TrajectoryResponse>(`/v1/sessions/${id}/trajectory`, signal),
  ]);
  const byId = new Map(traj.devices.map((d) => [d.deviceId, d]));
  const tracks = new Map(
    detail.devices.map((d) => [d.deviceId, buildTrack(byId.get(d.deviceId) ?? { deviceId: d.deviceId, samples: [] }, d.expectedIntervalS)]),
  );
  const sampleCount = traj.devices.reduce((n, d) => n + d.samples.length, 0);
  return { session: detail.session, devices: detail.devices, tracks, span: timeline([...tracks.values()]), sampleCount, truncated: traj.truncated };
}

const STATUS: Record<ReplayStatus, { text: (ageS: number | null) => string; color: string; marker: MarkerState | null }> = {
  "not-started": { text: () => `${DASH} no data yet`, color: "var(--text-2)", marker: null },
  live: { text: () => "● Recorded", color: "var(--up)", marker: "live" },
  "no-fix": { text: () => "! No position fix", color: "var(--down)", marker: "no-fix" },
  gap: { text: (a) => `◌ Gap ${a === null ? "" : Math.round(a) + " s"}`, color: "var(--down)", marker: "stale" },
  offline: { text: () => "✕ No data", color: "var(--down)", marker: "offline" },
};

const markerTag = (st: ReplayState): string | null =>
  st.status === "no-fix" ? "no fix" : st.status === "gap" ? `gap ${Math.round(st.ageS ?? 0)} s` : st.status === "offline" ? "✕ no data" : null;

export function Replay({ sessionId }: { sessionId: string }) {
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
  const restored = useRef(false);

  const apply = useCallback((loaded: Loaded) => {
    setData(loaded);
    // Restore position and speed from the URL on first load, so a refresh resumes at the same moment.
    if (!restored.current) {
      restored.current = true;
      const q = parseReplayQuery(window.location.search, loaded.span ? loaded.span.end - loaded.span.start : 0);
      setPosMs(q.posMs);
      setSpeed(q.speed);
    }
  }, [setPosMs]);

  const fail = useCallback((e: Error) => {
    setError(e.message.startsWith("404") ? "Session not found." : `Could not load the recording (${e.message}).`);
  }, []);

  const reload = () => void fetchRecording(sessionId).then(apply, fail);

  useEffect(() => {
    const ac = new AbortController();
    fetchRecording(sessionId, ac.signal).then(apply, (e: Error) => { if (!ac.signal.aborted) fail(e); });
    return () => ac.abort();
  }, [sessionId, apply, fail]);

  const durationMs = data?.span ? data.span.end - data.span.start : 0;

  // Keep the URL in step (throttled) so a refresh or a shared link opens at the same moment.
  useEffect(() => {
    if (!restored.current) return;
    const t = setTimeout(() => window.history.replaceState(null, "", replayQuery(posMs, speed)), playing ? 500 : 0);
    return () => clearTimeout(t);
  }, [posMs, speed, playing]);

  // Playback clock: advances in real time × speed; rendering rate is independent of the data rate.
  useEffect(() => {
    if (!playing) return;
    let raf = 0;
    let last = performance.now();
    const step = (now: number) => {
      const elapsed = now - last;
      last = now;
      const r = advance(posRef.current, elapsed, speed, durationMs);
      setPosMs(r.posMs);
      if (r.ended) setPlaying(false);
      else raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [playing, speed, durationMs, setPosMs]);

  const t = (data?.span?.start ?? 0) + posMs;
  const rows = useMemo(() => {
    if (!data) return [];
    return [...data.devices]
      .sort((a, b) => (Number(a.marker) || Infinity) - (Number(b.marker) || Infinity) || a.deviceId.localeCompare(b.deviceId))
      .map((d) => ({ device: d, st: stateAt(data.tracks.get(d.deviceId)!, t) }));
  }, [data, t]);

  if (error) return <p role="alert" className="p-6">{error}</p>;
  if (!data) return <p className="p-6">Loading recording…</p>;

  const { session, span } = data;
  const atEnd = posMs >= durationMs;
  const seek = (ms: number) => setPosMs(Math.max(0, Math.min(durationMs, ms)));
  const pill = "min-h-11 rounded-full px-4 font-semibold border";
  const shown = rows.filter((r) => r.st.fix);
  const fieldLabel = `Replay at ${fmtElapsed(posMs)} of ${fmtElapsed(durationMs)}: ${shown.length} of ${rows.length} athletes have a recorded position. The table below lists the same data.`;

  return (
    <div className="flex flex-col gap-4 p-4 md:p-6">
      <header className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <Link href="/" className="min-h-11 inline-flex items-center font-bold text-[17px] no-underline" style={{ color: "var(--text)" }} data-tip="Kinetics: go to the start page (sessions and teams)">Kinetics</Link>
        <h1 className="text-lg font-semibold">{session.name} · Replay</h1>
        {session.synthetic && <SyntheticChip label="SYNTHETIC DATA" />}
        {!session.synthetic && <SyntheticChip label="DEVELOPER TEST · REAL LOCATION" />}
        <span className="flex-1" />
        <span className="text-sm num" style={{ color: "var(--text-2)" }} data-testid="replay-source">
          {data.sampleCount} stored samples · {session.endedAt ? `ended ${fmtTime(session.endedAt)}` : "session still in progress"}
        </span>
        {!session.endedAt && (
          <button type="button" className={pill} style={{ borderColor: "var(--border)", color: "var(--text)" }} onClick={reload} data-tip="Load newer data: fetch the samples stored since this page loaded (the session is still in progress)">
            Load newer data
          </button>
        )}
        <Link href={`/sessions/${sessionId}`} className={`${pill} inline-flex items-center no-underline`} style={{ borderColor: "var(--border)", color: "var(--text)" }} data-tip={session.endedAt ? "Session: open this session's page" : "Live view: go back to the live field for this session"}>
          {session.endedAt ? "Session" : "Live view"}
        </Link>
      </header>
      {showsSimulatedHr(session.synthetic, data.devices) && <HrDisclaimer />}

      {data.truncated && (
        <p role="alert" className="rounded-2xl p-3 text-sm" style={{ background: "var(--warn-bg)", color: "var(--warn-fg)" }}>
          ! This recording is longer than the replay limit; only its first {data.sampleCount} samples are shown.
        </p>
      )}
      {!span ? (
        <p className="rounded-2xl p-4 border" style={{ background: "var(--surface)", borderColor: "var(--border)" }}>
          Nothing was recorded in this session, so there is nothing to replay.
        </p>
      ) : (
        <>
          <section aria-label="Field">
            <Field label={fieldLabel}>
              {rows.map(({ device, st }) => {
                const m = STATUS[st.status].marker;
                if (!st.fix || !m) return null;
                return (
                  <AthleteMarker
                    key={device.deviceId}
                    deviceId={device.deviceId}
                    marker={device.marker}
                    x={st.fix.x}
                    y={st.fix.y}
                    seq={st.fix.seq}
                    state={m}
                    tag={markerTag(st)}
                  />
                );
              })}
            </Field>
          </section>

          <section aria-label="Playback controls" className="flex flex-col gap-3 rounded-2xl border p-4" style={{ background: "var(--surface)", borderColor: "var(--border)" }}>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                data-testid="play-button"
                data-tip={playing ? "Pause: stop playback at this moment" : atEnd ? "Replay: play the recording again from the start" : "Play: play the recording from this moment at the chosen speed"}
                className="min-h-11 min-w-28 rounded-full px-5 font-semibold"
                style={{ background: "var(--accent)", color: "var(--on-accent)" }}
                onClick={() => {
                  if (playing) setPlaying(false);
                  else {
                    if (atEnd) setPosMs(0);
                    setPlaying(true);
                  }
                }}
              >
                {playing ? "❚❚ Pause" : atEnd ? "↺ Replay" : "▶ Play"}
              </button>
              <button type="button" className={pill} style={{ borderColor: "var(--border)", color: "var(--text)" }} onClick={() => seek(posMs - 5000)} data-tip="−5 s: jump back 5 seconds in the recording">
                <span aria-hidden="true">−5 s</span>
                <span className="sr-only">Back 5 seconds</span>
              </button>
              <button type="button" className={pill} style={{ borderColor: "var(--border)", color: "var(--text)" }} onClick={() => seek(posMs + 5000)} data-tip="+5 s: jump forward 5 seconds in the recording">
                <span aria-hidden="true">+5 s</span>
                <span className="sr-only">Forward 5 seconds</span>
              </button>
              <span className="num text-lg font-bold ml-2" data-testid="replay-clock" data-pos-ms={Math.round(posMs)} aria-live="off">
                {fmtElapsed(posMs)} <span className="font-normal text-sm" style={{ color: "var(--text-2)" }}>/ {fmtElapsed(durationMs)}</span>
              </span>
              <span className="num text-sm" style={{ color: "var(--text-2)" }}>device time {fmtTime(new Date(t).toISOString())}</span>
              <span className="flex-1" />
              <span role="group" aria-label="Playback speed" className="flex flex-wrap gap-1">
                {PLAYBACK_SPEEDS.map((s) => (
                  <button
                    key={s}
                    type="button"
                    aria-pressed={speed === s}
                    className="min-h-11 min-w-11 rounded-full px-3 font-semibold num border"
                    style={speed === s ? { background: "var(--accent)", color: "var(--on-accent)", borderColor: "var(--accent)" } : { borderColor: "var(--border)", color: "var(--text)" }}
                    onClick={() => setSpeed(s)}
                    data-tip={`${s}×: play back at ${s} times real time`}
                  >
                    {s}×
                  </button>
                ))}
              </span>
            </div>
            <input
              type="range"
              data-testid="replay-slider"
              data-tip="Timeline: drag or use the arrow keys to move to any moment of the recording"
              aria-label="Timeline"
              aria-valuetext={`${fmtElapsed(posMs)} of ${fmtElapsed(durationMs)}`}
              min={0}
              max={durationMs}
              step={100}
              value={Math.round(posMs)}
              onChange={(e) => seek(Number(e.target.value))}
              className="w-full min-h-11"
            />
            <p className="text-xs" style={{ color: "var(--text-2)" }}>
              Replays the telemetry stored in the database, in device-time order (late arrivals appear where they were
              measured). Positions step from one stored sample to the next; nothing is interpolated. A dashed, hollow
              marker is the last recorded position during a gap or a lost position fix.
            </p>
          </section>

          <ReplayTable rows={rows} />
        </>
      )}
    </div>
  );
}

function ReplayTable({ rows }: { rows: Array<{ device: SessionDevice; st: ReplayState }> }) {
  const th = "text-left font-semibold px-3 py-2 whitespace-nowrap";
  const td = "px-3 py-1.5 whitespace-nowrap";
  return (
    <section aria-label="Athletes at this moment" tabIndex={0} className="relative rounded-2xl border overflow-x-auto" style={{ background: "var(--surface)", borderColor: "var(--border)" }}>
      <table className="w-full text-sm">
        <caption className="text-left px-3 pt-3 pb-1 text-xs" style={{ color: "var(--text-2)" }}>
          Values of the latest stored sample at the replay time. “—” means unknown, never zero. Heart rate marked “sim” is simulated, not measured.
        </caption>
        <thead style={{ color: "var(--text-2)" }}>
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
            const faded = st.status === "gap" || st.status === "offline" ? { opacity: 0.55 } : undefined;
            return (
              <tr key={d.deviceId} data-testid="replay-row" data-device={d.deviceId} className="border-b last:border-0" style={{ borderColor: "var(--border)" }}>
                <td className={`${td} num font-bold`}>{d.marker}</td>
                <td className={td}>{d.athleteLabel}</td>
                <td className={`${td} font-semibold`} style={{ color: meta.color }} data-testid="replay-status">{meta.text(st.ageS)}</td>
                <td className={`${td} num text-right`} style={faded}>
                  {fmtSpeedMph(s?.speed ?? null)}<span style={{ color: "var(--text-2)" }}> mph</span>
                </td>
                <td className={`${td} num text-right`} style={faded}>
                  {!d.capabilities.hr ? `${DASH} no sensor` : s?.hr == null ? `${DASH} no reading` : <>{Math.round(s.hr)} bpm<HrTag sample={s} /></>}
                </td>
                <td className={`${td} num text-right`} style={faded}>
                  {s === null ? DASH : s.x === null ? "! no fix" : fmtAccuracy(s.hAcc)}
                </td>
                <td className={`${td} num text-right`} data-testid="replay-seq">{s ? `#${s.seq} · ${fmtTime(s.t)}` : DASH}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </section>
  );
}
