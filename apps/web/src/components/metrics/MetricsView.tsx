"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import type { AthleteMetricsRow, MetricsResponse, MetricValue } from "@kinetics/metrics";
import type { SessionSummary } from "@kinetics/telemetry";
import { mpsToMph } from "@kinetics/field";
import { getJson } from "@/lib/api";
import { DASH, fmtTime } from "@/lib/format";
import { FLAG_TEXT, REASON_TEXT, fmtDuration, fmtMetric, hrMaxParam, mphToMps, parseHrMax, pct } from "@/lib/metrics-view";
import { Segmented, THEMES, useTheme } from "../concepts/shared";
import { SyntheticChip } from "../SyntheticChip";
import { HR_DISCLAIMER } from "../HrProvenance";

/**
 * P05-M01: foundational metrics for a session or one drill, computed by the API from stored
 * telemetry (docs/metrics.md). Every value carries its version, flags and, when missing, the reason.
 */

const HR_KEY = (sessionId: string) => `kinetics.hrMax.${sessionId}`;

const COLUMNS: { id: string; label: string; unit: string }[] = [
  { id: "distance", label: "Distance", unit: "yd" },
  { id: "time.moving", label: "Moving", unit: "min:s" },
  { id: "speed.max", label: "Max speed", unit: "mph" },
  { id: "speed.avg.moving", label: "Avg moving", unit: "mph" },
  { id: "distance.hsr", label: "High-speed", unit: "yd" },
  { id: "sprint.count", label: "Sprints", unit: "n" },
  { id: "sprint.distance", label: "Sprint dist.", unit: "yd" },
  { id: "accel.count", label: "Accels", unit: "n" },
  { id: "decel.count", label: "Decels", unit: "n" },
  { id: "hr.mean", label: "HR mean", unit: "bpm" },
  { id: "hr.max", label: "HR max", unit: "bpm" },
  { id: "load.edwards", label: "HR load", unit: "AU" },
  { id: "hr.recovery", label: "HR recovery", unit: "bpm / 60 s" },
];

export function MetricsView({ sessionId }: { sessionId: string }) {
  const [theme, setTheme] = useTheme();
  const [session, setSession] = useState<SessionSummary | null>(null);
  const [data, setData] = useState<MetricsResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [windowId, setWindowId] = useState("session");
  const [hrMax, setHrMax] = useState<Record<string, number>>({});
  const [thresholds, setThresholds] = useState<{ hsr: string; sprint: string }>({ hsr: "", sprint: "" });
  const [applied, setApplied] = useState<{ hsr: number | null; sprint: number | null }>({ hsr: null, sprint: null });
  const [tick, setTick] = useState(0);
  const [busy, setBusy] = useState(false);

  // A link can open one window (P05-M04: observations link to their supporting data).
  useEffect(() => {
    const t = setTimeout(() => {
      const w = new URLSearchParams(window.location.search).get("window");
      if (w) setWindowId(w);
    }, 0);
    return () => clearTimeout(t);
  }, []);

  useEffect(() => {
    const t = setTimeout(() => setHrMax(parseHrMax(localStorage.getItem(HR_KEY(sessionId)))), 0);
    getJson<{ session: SessionSummary }>(`/v1/sessions/${encodeURIComponent(sessionId)}`).then((r) => setSession(r.session), (e) => setError(String(e)));
    return () => clearTimeout(t);
  }, [sessionId]);

  useEffect(() => {
    const ac = new AbortController();
    const q = new URLSearchParams({ window: windowId });
    const hm = hrMaxParam(hrMax);
    if (hm) q.set("hrMax", hm);
    if (applied.hsr !== null) q.set("vHsr", mphToMps(applied.hsr).toFixed(3));
    if (applied.sprint !== null) q.set("vSprint", mphToMps(applied.sprint).toFixed(3));
    const t = setTimeout(() => setBusy(true), 0);
    getJson<MetricsResponse>(`/v1/sessions/${encodeURIComponent(sessionId)}/metrics?${q}`, ac.signal).then(
      (d) => {
        setData(d);
        setError(null);
        setBusy(false);
      },
      (e) => {
        if (!ac.signal.aborted) {
          setError(`Metrics could not be computed (${String(e)}). Check the thresholds.`);
          setBusy(false);
        }
      },
    );
    return () => {
      clearTimeout(t);
      ac.abort();
    };
  }, [sessionId, windowId, hrMax, applied, tick]);

  const saveHrMax = (deviceId: string, text: string) => {
    const n = Number(text);
    const next = { ...hrMax };
    if (text.trim() === "") delete next[deviceId];
    else if (Number.isInteger(n) && n >= 100 && n <= 240) next[deviceId] = n;
    else return false;
    setHrMax(next);
    localStorage.setItem(HR_KEY(sessionId), hrMaxParam(next));
    return true;
  };

  // Same rule as the live view: a synthetic session with heart-rate devices, or any simulated value shown.
  const anySimHr = data?.athletes.some(
    (a) =>
      a.quality.hrProvenance === "synthetic" ||
      a.quality.hrProvenance === "mixed" ||
      (session?.synthetic === true && a.metrics.find((m) => m.id === "hr.mean")?.reason !== "no_hr_sensor"),
  );
  const P = data?.params;

  return (
    <div className="concept min-h-full flex-1" data-theme={theme} data-testid="metrics-view">
      <header className="flex flex-wrap items-center gap-x-3 gap-y-2 px-4 pt-2.5 pb-2">
        <Link href="/" className="min-h-11 inline-flex items-center font-bold text-[17px] no-underline" style={{ color: "var(--text)" }} data-tip="Kinetics: go to the start page (sessions and teams)">Kinetics</Link>
        <h1 className="text-[17px] font-semibold">
          Metrics <span className="font-normal muted">· {session?.name ?? "Loading session…"}</span>
        </h1>
        {session?.synthetic && <SyntheticChip label="SYNTHETIC DATA" />}
        <span className="flex-1" />
        <Segmented label="Theme" options={THEMES} value={theme} onChange={setTheme} />
      </header>

      <div className="px-4 pb-4 flex flex-col gap-3">
        {anySimHr && (
          <p role="note" className="text-xs" style={{ color: "var(--text-2)" }} data-testid="hr-disclaimer">
            <strong style={{ color: "var(--text)" }}>SIMULATED HEART RATE.</strong> {HR_DISCLAIMER}
          </p>
        )}
        <p className="text-sm muted max-w-4xl">
          Computed from the telemetry stored for this session. Training data only: not a medical, injury or fitness assessment. “—” means
          unknown, never zero: point at it, or read the notes under the table, for the reason.
        </p>

        <section aria-label="What to measure" className="card px-4 py-3 flex flex-wrap items-end gap-x-6 gap-y-3">
          <label className="flex flex-col gap-1 text-sm min-w-0 max-w-full">
            <span className="font-semibold">Window</span>
            <select
              className="min-h-11 max-w-full rounded-full px-3 text-sm font-semibold"
              style={{ background: "var(--subtle)", border: "var(--border-w) solid var(--border)", color: "var(--text)" }}
              value={windowId}
              onChange={(e) => setWindowId(e.target.value)}
              data-testid="window-select"
              data-tip="Window: compute the metrics for the whole session or for one drill"
            >
              {(data?.windows ?? [{ id: "session", kind: "session" as const, label: null, from: "", to: "", open: false }]).map((w) => (
                <option key={w.id} value={w.id}>
                  {w.kind === "session" ? "Whole session" : `Drill: ${w.label ?? "unnamed"} (${fmtTime(w.from)})`}
                  {w.open ? " · running" : ""}
                </option>
              ))}
            </select>
          </label>
          <form
            className="flex flex-wrap items-end gap-3"
            onSubmit={(e) => {
              e.preventDefault();
              const h = thresholds.hsr.trim() === "" ? null : Number(thresholds.hsr);
              const s = thresholds.sprint.trim() === "" ? null : Number(thresholds.sprint);
              setApplied({ hsr: h, sprint: s });
            }}
          >
            <label className="flex flex-col gap-1 text-sm">
              <span className="font-semibold">High-speed from (mph)</span>
              <input
                inputMode="decimal"
                className="min-h-11 w-28 rounded-full px-3 num"
                style={{ background: "var(--surface)", border: "var(--border-w) solid var(--border)", color: "var(--text)" }}
                placeholder={P ? mpsToMph(P.vHsr).toFixed(1) : ""}
                value={thresholds.hsr}
                onChange={(e) => setThresholds({ ...thresholds, hsr: e.target.value })}
              />
            </label>
            <label className="flex flex-col gap-1 text-sm">
              <span className="font-semibold">Sprint from (mph)</span>
              <input
                inputMode="decimal"
                className="min-h-11 w-28 rounded-full px-3 num"
                style={{ background: "var(--surface)", border: "var(--border-w) solid var(--border)", color: "var(--text)" }}
                placeholder={P ? mpsToMph(P.vSprint).toFixed(1) : ""}
                value={thresholds.sprint}
                onChange={(e) => setThresholds({ ...thresholds, sprint: e.target.value })}
              />
            </label>
            <button type="submit" className="min-h-11 rounded-full px-4 text-sm font-semibold" style={{ border: "var(--border-w) solid var(--border)", color: "var(--text)" }} data-tip="Apply thresholds: recompute high-speed and sprint distance with the speeds entered (leave a box empty for the default)">
              Apply thresholds
            </button>
          </form>
          <span className="flex-1" />
          <button
            type="button"
            className="min-h-11 rounded-full px-4 text-sm font-semibold"
            style={{ background: "var(--accent)", color: "var(--on-accent)" }}
            onClick={() => setTick((n) => n + 1)}
            data-tip="Recompute: fetch the metrics again from the stored telemetry, including data received since the last computation"
          >
            Recompute
          </button>
        </section>

        {error && <p role="alert" className="text-sm" style={{ color: "var(--attn)" }}>{error}</p>}

        {data && (
          <>
            <p className="text-xs muted" aria-live="polite" data-testid="metrics-summary">
              {busy ? "Computing… · " : ""}
              {data.window.kind === "session" ? "Whole session" : `Drill: ${data.window.label ?? "unnamed"}`} · {fmtTime(data.window.from)} to{" "}
              {data.window.open ? "now" : fmtTime(data.window.to)} ({fmtDuration((Date.parse(data.window.to) - Date.parse(data.window.from)) / 1000)}) ·
              computed {fmtTime(data.computedAt)} · definitions {data.version} · moving from {P!.vMove} m/s ({mpsToMph(P!.vMove).toFixed(1)} mph), high-speed
              from {mpsToMph(P!.vHsr).toFixed(1)} mph, sprint from {mpsToMph(P!.vSprint).toFixed(1)} mph for at least {P!.sprintMinS} s
              {data.truncated ? " · TOO MUCH DATA: the newest samples were left out" : ""}
            </p>
            <MetricsTable rows={data.athletes} onHrMax={saveHrMax} />
            <QualityTable rows={data.athletes} />
            <Notes rows={data.athletes} />
          </>
        )}
      </div>

      <nav aria-label="Other views" className="flex flex-wrap gap-2 px-4 pb-4 text-sm">
        <Link href={`/sessions/${sessionId}?theme=${theme}`} className="min-h-11 inline-flex items-center px-3 rounded-full no-underline" style={{ color: "var(--text-2)" }} data-tip="Live view: go back to the live field for this session">Live view</Link>
        <Link href={`/sessions/${sessionId}/team?theme=${theme}`} className="min-h-11 inline-flex items-center px-3 rounded-full no-underline" style={{ color: "var(--text-2)" }} data-tip="Team report: group medians, participation and drill intensity for this session, with n and uncertainty">Team report</Link>
        <Link href={`/sessions/${sessionId}/observations?theme=${theme}`} className="min-h-11 inline-flex items-center px-3 rounded-full no-underline" style={{ color: "var(--text-2)" }} data-tip="Observations: what fixed rules found in this session’s data, each with its measurements">Observations</Link>
        <Link href={`/sessions/${sessionId}/replay`} className="min-h-11 inline-flex items-center px-3 rounded-full no-underline" style={{ color: "var(--text-2)" }} data-tip="Replay: play this session back from its stored data, with a timeline">Replay (stored data)</Link>
        <Link href={`/sessions/${sessionId}/spatial?theme=${theme}`} className="min-h-11 inline-flex items-center px-3 rounded-full no-underline" style={{ color: "var(--text-2)" }} data-tip="Spatial: heatmap, field regions, spacing over time and athletes' routes for this session">Spatial</Link>
        <Link href={`/sessions/${sessionId}/data`} className="min-h-11 inline-flex items-center px-3 rounded-full no-underline" style={{ color: "var(--text-2)" }} data-tip="Device data table: every athlete's latest values as a table, with units and sources">Device data table</Link>
      </nav>
    </div>
  );
}

function Cell({ m, testid }: { m: MetricValue | undefined; testid: string }) {
  const why = m && m.value === null && m.reason ? REASON_TEXT[m.reason] : null;
  return (
    <td className="px-2 py-1.5 num text-right whitespace-nowrap" title={why ?? m?.flags.map((f) => FLAG_TEXT[f].long).join(" ") ?? undefined} data-testid={testid} data-value={m?.value ?? ""}>
      {fmtMetric(m)}
      {why && <span className="sr-only"> ({why})</span>}
      {m?.flags.includes("simulated_hr") && <span className="ml-1 text-[10px] font-bold muted">SIM</span>}
    </td>
  );
}

function MetricsTable({ rows, onHrMax }: { rows: AthleteMetricsRow[]; onHrMax: (deviceId: string, text: string) => boolean }) {
  return (
    <section aria-label="Metrics per athlete" tabIndex={0} className="card relative overflow-x-auto" data-testid="metrics-table">
      <table className="w-full text-sm">
        <caption className="text-left px-3 pt-3 pb-1 text-xs muted">
          One row per athlete. Distances in yards, speeds in mph, times in minutes and seconds. Max HR is entered here, kept only in this browser, and
          used for heart-rate zones and load.
        </caption>
        <thead className="text-xs muted">
          <tr style={{ borderBottom: "var(--border-w) solid var(--border)" }}>
            <th scope="col" className="text-left px-3 py-2">Athlete</th>
            {COLUMNS.map((c) => (
              <th key={c.id} scope="col" className="text-right px-2 py-2 whitespace-nowrap">
                {c.label}
                <span className="block font-normal">{c.unit}</span>
              </th>
            ))}
            <th scope="col" className="text-right px-3 py-2 whitespace-nowrap">Max HR<span className="block font-normal">bpm</span></th>
            <th scope="col" className="text-left px-3 py-2">Caveats</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((a) => {
            const get = (id: string) => a.metrics.find((x) => x.id === id);
            const flags = [...new Set(a.metrics.flatMap((x) => x.flags))].filter((f) => f !== "simulated_hr");
            return (
              <tr key={a.deviceId} style={{ borderTop: "1px solid var(--border)" }} data-testid="metrics-row" data-device={a.deviceId}>
                <th scope="row" className="text-left px-3 py-1.5 font-normal whitespace-nowrap">
                  <span className="num font-bold">#{a.marker}</span> {a.playingPosition && <span className="text-xs muted">{a.playingPosition}</span>}
                  <span className="block text-xs muted">
                    <Link
                      href={`/athletes/${encodeURIComponent(a.athleteId)}`}
                      className="inline-flex min-h-11 items-center underline"
                      style={{ color: "var(--text-2)" }}
                      data-tip={`${a.athleteLabel}: open this athlete's history across sessions`}
                      data-testid="athlete-link"
                    >
                      {a.athleteLabel}
                    </Link>
                    {a.team ? ` · ${a.team}` : ""}
                  </span>
                </th>
                {COLUMNS.map((c) => (
                  <Cell key={c.id} m={get(c.id)} testid={`m-${c.id}`} />
                ))}
                <td className="px-3 py-1">
                  <HrMaxInput row={a} onSave={onHrMax} />
                </td>
                <td className="px-3 py-1.5 text-[10px] font-bold tracking-wider whitespace-nowrap muted">
                  {flags.length === 0 ? DASH : flags.map((f) => <span key={f} className="mr-2" title={FLAG_TEXT[f].long}>{FLAG_TEXT[f].short}</span>)}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </section>
  );
}

function HrMaxInput({ row, onSave }: { row: AthleteMetricsRow; onSave: (deviceId: string, text: string) => boolean }) {
  const [text, setText] = useState(row.hrMaxBpm === null ? "" : String(row.hrMaxBpm));
  const [bad, setBad] = useState(false);
  const hasHr = row.metrics.find((x) => x.id === "hr.mean")?.reason !== "no_hr_sensor";
  if (!hasHr) return <span className="muted text-xs">no sensor</span>;
  return (
    <input
      aria-label={`Maximum heart rate for #${row.marker} (100 to 240 bpm)`}
      aria-invalid={bad || undefined}
      inputMode="numeric"
      className="min-h-11 w-20 rounded-full px-3 num text-right"
      style={{ background: "var(--surface)", border: `var(--border-w) solid ${bad ? "var(--attn)" : "var(--border)"}`, color: "var(--text)" }}
      value={text}
      placeholder={DASH}
      onChange={(e) => setText(e.target.value)}
      onBlur={() => setBad(!onSave(row.deviceId, text))}
      onKeyDown={(e) => {
        if (e.key === "Enter") setBad(!onSave(row.deviceId, text));
      }}
      data-testid="hr-max-input"
    />
  );
}

function QualityTable({ rows }: { rows: AthleteMetricsRow[] }) {
  return (
    <section aria-label="Data quality per athlete" tabIndex={0} className="card relative overflow-x-auto" data-testid="quality-table">
      <table className="w-full text-sm">
        <caption className="text-left px-3 pt-3 pb-1 text-xs muted">
          Data quality: how much of the window the measurements cover, and what was left out. Read the metrics above with these.
        </caption>
        <thead className="text-xs muted">
          <tr style={{ borderBottom: "var(--border-w) solid var(--border)" }}>
            {["Athlete", "Coverage", "Samples / s", "Median accuracy", "Gaps", "Longest gap", "Inaccurate, left out", "Speed from", "HR coverage"].map((h, i) => (
              <th key={h} scope="col" className={`${i === 0 ? "text-left px-3" : "text-right px-2"} py-2 whitespace-nowrap`}>{h}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((a) => {
            const q = a.quality;
            return (
              <tr key={a.deviceId} style={{ borderTop: "1px solid var(--border)" }} data-testid="quality-row">
                <th scope="row" className="text-left px-3 py-1.5 num font-bold">#{a.marker}</th>
                <td className="px-2 text-right num">{pct(q.coverage)}</td>
                <td className="px-2 text-right num">{q.effectiveHz === null ? DASH : q.effectiveHz.toFixed(1)}</td>
                <td className="px-2 text-right num">{q.medianAccuracyM === null ? DASH : `±${q.medianAccuracyM.toFixed(1)} m`}</td>
                <td className="px-2 text-right num">{q.gaps}</td>
                <td className="px-2 text-right num">{q.gaps === 0 ? DASH : fmtDuration(q.longestGapS)}</td>
                <td className="px-2 text-right num">{q.lowAccuracy}</td>
                <td className="px-2 text-right">{q.speedSource === null ? DASH : q.speedSource === "device" ? "device" : q.speedSource === "position" ? "positions" : "both"}</td>
                <td className="px-2 text-right num">{pct(q.hrCoverage)}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </section>
  );
}

/** The reasons behind every missing value, in words (not only in tooltips). */
function Notes({ rows }: { rows: AthleteMetricsRow[] }) {
  const lines: string[] = [];
  const byReason = new Map<string, Set<string>>();
  for (const a of rows)
    for (const m of a.metrics)
      if (m.value === null && m.reason) {
        const key = `${COLUMNS.find((c) => c.id === m.id)?.label ?? m.id}: ${REASON_TEXT[m.reason]}`;
        (byReason.get(key) ?? byReason.set(key, new Set()).get(key)!).add(`#${a.marker}`);
      }
  for (const [k, who] of byReason) lines.push(`${k} (${[...who].join(", ")})`);
  return (
    <details className="card px-4 py-3 text-sm" data-testid="metrics-notes">
      <summary className="min-h-11 flex items-center font-semibold cursor-pointer">How these are measured, and why some values are missing</summary>
      <ul className="list-disc pl-5 flex flex-col gap-1 mt-1">
        <li>Distance counts only movement at or above the moving speed, so GPS jitter while standing adds almost nothing. Breaks in the data are not filled in.</li>
        <li>Max speed is the highest average held for 1 second, so a single bad reading cannot set it.</li>
        <li>High-speed distance and sprints use the thresholds above. The defaults (16.1 and 23.0 km/h, about 10.0 and 14.3 mph) come from a study of college football players and are not validated for high school athletes: adjust them for your team.</li>
        <li>Accels and decels count efforts of at least 2.5 m/s² (about 5.6 mph per second) held for half a second. They need speed measured by the device about 10 times a second; with slower or position-only data they are left blank rather than guessed.</li>
        <li>HR load is Edwards&apos; summated heart-rate zones: minutes in each 10 % band from 50 % of the athlete&apos;s maximum heart rate, weighted 1 to 5.</li>
        <li>HR recovery is the drop in heart rate during the 60 seconds after the window ends, measured only if the athlete stood still.</li>
        <li>Values from devices with fewer than 5 samples a second, or from different kinds of device, are not directly comparable.</li>
        {lines.map((l) => (
          <li key={l} data-testid="missing-reason">{l}</li>
        ))}
      </ul>
    </details>
  );
}
