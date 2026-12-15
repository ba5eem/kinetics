"use client";

import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import {
  activityOf,
  byPosition,
  compareMetric,
  personalRecords,
  trend,
  vsOwnHistory,
  OWN_HISTORY_N,
  type AthleteHistoryResponse,
  type AthleteTimelineResponse,
  type HistoryEntry,
} from "@kinetics/metrics";
import { mpsToMph } from "@kinetics/field";
import { getJson } from "@/lib/api";
import { DASH } from "@/lib/format";
import { FLAG_TEXT, REASON_TEXT, fmtDuration, fmtMetric, mphToMps, pct } from "@/lib/metrics-view";
import {
  ANALYSIS_METRICS,
  activityOptions,
  athleteHrMaxKey,
  displayUnit,
  fmtDate,
  fmtClockTime,
  fmtDateTime,
  differenceDirection,
  fmtDifference,
  fmtShortDate,
  fmtValue,
  groupFor,
  groupOptions,
  timelineShown,
  timelineTarget,
  labelOf,
  metricOf,
  parseBpm,
  sprintRows,
  verdictText,
  windowName,
  type SprintSort,
} from "@/lib/athlete-view";
import { Segmented, THEMES, useTheme } from "../concepts/shared";
import { SyntheticChip } from "../SyntheticChip";
import { HR_DISCLAIMER } from "../HrProvenance";
import { TimelineChart, TrendChart } from "./charts";

/**
 * P05-M02: one athlete's history (docs/athlete-analysis.md). Compares the athlete only with their
 * own history, and only within one kind of device and one activity; anything else is flagged or blocked.
 */

const CARD_METRICS = ["distance", "speed.max", "distance.hsr", "sprint.count", "hr.mean", "load.edwards"];
const POSITION_METRICS = ["distance", "speed.max", "distance.hsr", "sprint.count"];
const UNIT_OF: Record<string, string> = Object.fromEntries(
  ["distance", "distance.hsr", "sprint.distance"].map((k) => [k, "m"]).concat(
    ["speed.max", "speed.avg.moving"].map((k) => [k, "m/s"]),
    ["time.moving"].map((k) => [k, "s"]),
    ["sprint.count", "accel.count", "decel.count"].map((k) => [k, "count"]),
    ["hr.mean", "hr.max", "hr.recovery"].map((k) => [k, "bpm"]),
    [["load.edwards", "AU"]],
  ),
);
const siUnit = (id: string) => UNIT_OF[id] ?? "";
const selectStyle = { background: "var(--subtle)", border: "var(--border-w) solid var(--border)", color: "var(--text)" };
const inputStyle = { background: "var(--surface)", border: "var(--border-w) solid var(--border)", color: "var(--text)" };

export function AthleteView({ athleteId }: { athleteId: string }) {
  const [theme, setTheme] = useTheme();
  const [data, setData] = useState<AthleteHistoryResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [hrMax, setHrMax] = useState<number | null>(null);
  const [hrText, setHrText] = useState("");
  const [hrBad, setHrBad] = useState(false);
  const [thresholds, setThresholds] = useState({ hsr: "", sprint: "" });
  const [applied, setApplied] = useState<{ hsr: number | null; sprint: number | null }>({ hsr: null, sprint: null });
  const [groupSel, setGroup] = useState<string | null>(null);
  const [activitySel, setActivity] = useState("session");
  const [metricId, setMetricId] = useState("speed.max");
  const [selected, setSelected] = useState<string | null>(null);
  const [cmp, setCmp] = useState<{ a: string | null; b: string | null }>({ a: null, b: null });
  const [sprintSort, setSprintSort] = useState<SprintSort>("peak");

  // A link can open one session's timeline (P05-M04: observations link to their supporting data).
  useEffect(() => {
    const t = setTimeout(() => {
      const q = new URLSearchParams(window.location.search);
      const s = q.get("session");
      if (s) setSelected(`${s}/${q.get("window") ?? "session"}`);
    }, 0);
    return () => clearTimeout(t);
  }, []);

  useEffect(() => {
    const t = setTimeout(() => {
      const v = parseBpm(localStorage.getItem(athleteHrMaxKey(athleteId)));
      setHrMax(v);
      setHrText(v === null ? "" : String(v));
    }, 0);
    return () => clearTimeout(t);
  }, [athleteId]);

  useEffect(() => {
    const ac = new AbortController();
    const q = new URLSearchParams();
    if (hrMax !== null) q.set("hrMax", String(hrMax));
    if (applied.hsr !== null) q.set("vHsr", mphToMps(applied.hsr).toFixed(3));
    if (applied.sprint !== null) q.set("vSprint", mphToMps(applied.sprint).toFixed(3));
    const t = setTimeout(() => setBusy(true), 0);
    getJson<AthleteHistoryResponse>(`/v1/athletes/${encodeURIComponent(athleteId)}/history?${q}`, ac.signal).then(
      (d) => {
        setData(d);
        setError(null);
        setBusy(false);
      },
      (e) => {
        if (!ac.signal.aborted) {
          setError(`The history could not be loaded (${String(e)}).`);
          setBusy(false);
        }
      },
    );
    return () => {
      clearTimeout(t);
      ac.abort();
    };
  }, [athleteId, hrMax, applied]);

  const entries = useMemo(() => data?.entries ?? [], [data]);
  const groups = useMemo(() => groupOptions(entries), [entries]);
  const group = groupSel !== null && groups.some((g) => g.value === groupSel) ? groupSel : (groups[0]?.value ?? null);
  const activities = useMemo(() => (group ? activityOptions(entries, group) : []), [entries, group]);
  const activity = activities.some((a) => a.value === activitySel) ? activitySel : "session";
  const scoped = useMemo(
    () => entries.filter((e) => e.sensor.key === group && activityOf(e.window) === activity).sort((a, b) => Date.parse(b.window.from) - Date.parse(a.window.from)),
    [entries, group, activity],
  );
  const latest = entries[0];
  const anySynthetic = entries.some((e) => e.synthetic);
  const anySimHr = entries.some((e) => e.quality.hrProvenance === "synthetic" || e.quality.hrProvenance === "mixed");
  // A linked session is fetched by its id even when the history page does not include it (#19).
  const target = timelineTarget(selected, entries, scoped[0]?.sessionId ?? null);
  const P = data?.params;

  const saveHr = () => {
    const v = parseBpm(hrText);
    if (hrText.trim() !== "" && v === null) {
      setHrBad(true);
      return;
    }
    setHrBad(false);
    setHrMax(v);
    if (v === null) localStorage.removeItem(athleteHrMaxKey(athleteId));
    else localStorage.setItem(athleteHrMaxKey(athleteId), String(v));
  };

  return (
    <div className="concept min-h-full flex-1" data-theme={theme} data-testid="athlete-view">
      <header className="flex flex-wrap items-center gap-x-3 gap-y-2 px-4 pt-2.5 pb-2">
        <Link href="/" className="min-h-11 inline-flex items-center font-bold text-[17px] no-underline" style={{ color: "var(--text)" }} data-tip="Kinetics: go to the start page (sessions and teams)">Kinetics</Link>
        <Link href="/athletes" className="min-h-11 inline-flex items-center text-[15px] no-underline" style={{ color: "var(--text-2)" }} data-tip="Athletes: go to the list of every athlete with their session history">Athletes</Link>
        <h1 className="text-[17px] font-semibold" data-testid="athlete-heading">
          {latest ? <>#{latest.marker} {latest.athleteLabel}</> : "Loading athlete…"}
          {latest?.playingPosition && <span className="font-normal muted"> · {latest.playingPosition}</span>}
        </h1>
        {anySynthetic && <SyntheticChip label="SYNTHETIC DATA" />}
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
          This athlete compared only with their own history, one kind of device and one activity at a time. Values from different devices, or
          synthetic and measured data, are never put on the same chart or compared. Training data only: not a medical, injury or fitness
          assessment, and not a ranking.
        </p>

        <section aria-label="What to show" className="card px-4 py-3 flex flex-wrap items-end gap-x-6 gap-y-3">
          <label className="flex flex-col gap-1 text-sm min-w-0 max-w-full">
            <span className="font-semibold">Device</span>
            <select className="min-h-11 max-w-full rounded-full px-3 text-sm font-semibold" style={selectStyle} value={group ?? ""} onChange={(e) => setGroup(e.target.value)} data-testid="group-select" data-tip="Device: show only sessions recorded with this kind of device, so values stay comparable">
              {groups.map((g) => (
                <option key={g.value} value={g.value}>
                  {g.label} ({g.count} {g.count === 1 ? "session" : "sessions"})
                </option>
              ))}
            </select>
          </label>
          <label className="flex flex-col gap-1 text-sm min-w-0 max-w-full">
            <span className="font-semibold">Activity</span>
            <select className="min-h-11 max-w-full rounded-full px-3 text-sm font-semibold" style={selectStyle} value={activity} onChange={(e) => setActivity(e.target.value)} data-testid="activity-select" data-tip="Activity: show only whole sessions or one kind of drill">
              {activities.map((a) => (
                <option key={a.value} value={a.value}>
                  {a.label} ({a.count})
                </option>
              ))}
            </select>
          </label>
          <label className="flex flex-col gap-1 text-sm">
            <span className="font-semibold">Max HR (bpm)</span>
            <input
              inputMode="numeric"
              aria-invalid={hrBad || undefined}
              aria-describedby="hrmax-help"
              className="min-h-11 w-24 rounded-full px-3 num"
              style={{ ...inputStyle, borderColor: hrBad ? "var(--attn)" : "var(--border)" }}
              value={hrText}
              placeholder={DASH}
              onChange={(e) => setHrText(e.target.value)}
              onBlur={saveHr}
              onKeyDown={(e) => e.key === "Enter" && saveHr()}
              data-testid="athlete-hr-max"
            />
          </label>
          <form
            className="flex flex-wrap items-end gap-3"
            onSubmit={(e) => {
              e.preventDefault();
              setApplied({ hsr: thresholds.hsr.trim() === "" ? null : Number(thresholds.hsr), sprint: thresholds.sprint.trim() === "" ? null : Number(thresholds.sprint) });
            }}
          >
            <label className="flex flex-col gap-1 text-sm">
              <span className="font-semibold">High-speed from (mph)</span>
              <input inputMode="decimal" className="min-h-11 w-28 rounded-full px-3 num" style={inputStyle} placeholder={P ? mpsToMph(P.vHsr).toFixed(1) : ""} value={thresholds.hsr} onChange={(e) => setThresholds({ ...thresholds, hsr: e.target.value })} />
            </label>
            <label className="flex flex-col gap-1 text-sm">
              <span className="font-semibold">Sprint from (mph)</span>
              <input inputMode="decimal" className="min-h-11 w-28 rounded-full px-3 num" style={inputStyle} placeholder={P ? mpsToMph(P.vSprint).toFixed(1) : ""} value={thresholds.sprint} onChange={(e) => setThresholds({ ...thresholds, sprint: e.target.value })} />
            </label>
            <button type="submit" className="min-h-11 rounded-full px-4 text-sm font-semibold" style={{ border: "var(--border-w) solid var(--border)", color: "var(--text)" }} data-tip="Apply thresholds: recompute high-speed and sprint values across this athlete's history with the speeds entered (leave a box empty for the default)">
              Apply thresholds
            </button>
          </form>
          <p id="hrmax-help" className="text-xs muted basis-full">
            Max HR is entered by the coach (never estimated from age), kept only in this browser, and used for heart-rate zones and load.
          </p>
        </section>

        {error && <p role="alert" className="text-sm" style={{ color: "var(--attn)" }}>{error}</p>}

        {data && (
          <>
            <p className="text-xs muted" aria-live="polite" data-testid="history-summary">
              {busy ? "Computing… · " : ""}
              {new Set(entries.map((e) => e.sessionId)).size} sessions · analysis {data.version} · metric definitions {data.metricsVersion} · computed{" "}
              {fmtDateTime(data.computedAt)} · high-speed from {mpsToMph(data.params.vHsr).toFixed(1)} mph, sprint from {mpsToMph(data.params.vSprint).toFixed(1)} mph
              {data.sessionsOmitted > 0 ? ` · ${data.sessionsOmitted} older sessions not read (limit reached)` : ""}
            </p>
            {!group && timelineShown(group, target) && (
              <Timeline athleteId={athleteId} sessionId={target.sessionId} inHistory={target.inHistory} params={applied} />
            )}
            {group && (
              <>
                <LatestCards entries={entries} group={group} activity={activity} />
                <TrendSection entries={entries} group={group} activity={activity} metricId={metricId} onMetric={setMetricId} selected={selected} onSelect={setSelected} />
                <Timeline athleteId={athleteId} sessionId={target.sessionId} inHistory={target.inHistory} params={applied} />
                <Records entries={entries} group={group} onSelect={setSelected} />
                <Compare entries={entries} scoped={scoped} a={cmp.a} b={cmp.b} onChange={setCmp} />
                <Sprints entries={entries} group={group} sort={sprintSort} onSort={setSprintSort} />
                <Recovery entries={entries} />
                <Positions entries={entries} group={group} activity={activity} />
              </>
            )}
            <SessionsTable entries={entries} group={group} onSelect={setSelected} selected={selected} />
            <Notes />
          </>
        )}
      </div>
    </div>
  );
}

function H2({ id, children }: { id: string; children: React.ReactNode }) {
  return (
    <h2 id={id} className="text-[15px] font-semibold px-4 pt-3">
      {children}
    </h2>
  );
}

/** The newest value of each key metric against the median of up to four earlier comparable ones. */
function LatestCards({ entries, group, activity }: { entries: HistoryEntry[]; group: string; activity: string }) {
  return (
    <section aria-labelledby="latest" className="card pb-3" data-testid="latest-cards">
      <H2 id="latest">Latest, against own history</H2>
      <p className="text-xs muted px-4">Each value is the newest comparable one; the reference is the median of up to {OWN_HISTORY_N} earlier comparable values.</p>
      <ul className="grid gap-x-6 gap-y-3 px-4 pt-3" style={{ gridTemplateColumns: "repeat(auto-fill, minmax(min(100%, 190px), 1fr))" }}>
        {CARD_METRICS.map((id) => {
          const g = groupFor(entries, id, group, activity);
          const pts = g ? trend(entries, id, g, activity) : [];
          const v = vsOwnHistory(pts);
          const unit = siUnit(id);
          const missing = entries.find((e) => e.sensor.key === group && activityOf(e.window) === activity && metricOf(e, id)?.reason);
          return (
            <li key={id} className="flex flex-col" data-testid={`card-${id}`}>
              <span className="text-xs muted">{labelOf(id)}</span>
              <span className="num text-[28px] font-bold leading-tight" data-testid="card-value">
                {fmtValue(v.latest?.value ?? null, unit)} <span className="text-sm font-normal muted">{displayUnit(unit)}</span>
              </span>
              <span className="text-xs num" data-testid="card-change" style={{ color: { up: "var(--up)", down: "var(--down)", same: "var(--text-2)", none: "var(--text-2)" }[differenceDirection(v.difference, unit) ?? "none"] }}>
                {v.latest === null
                  ? `${DASH} ${missing?.metrics.find((m) => m.id === id)?.reason ? REASON_TEXT[metricOf(missing, id)!.reason!] : "no value yet"}`
                  : v.reference === null
                    ? `${DASH} first comparable value`
                    : `${fmtDifference(v.difference, unit)} vs own median (${v.n} earlier)`}
              </span>
              {v.latest && <span className="text-xs muted">{fmtDate(v.latest.t)}</span>}
            </li>
          );
        })}
      </ul>
      {activity === "session" && <p className="text-xs muted px-4 pt-2">Whole sessions can contain different drills: choose a drill above to compare like with like.</p>}
    </section>
  );
}

function TrendSection(p: {
  entries: HistoryEntry[];
  group: string;
  activity: string;
  metricId: string;
  onMetric: (id: string) => void;
  selected: string | null;
  onSelect: (key: string) => void;
}) {
  const g = groupFor(p.entries, p.metricId, p.group, p.activity);
  const pts = g ? trend(p.entries, p.metricId, g, p.activity) : [];
  const unit = siUnit(p.metricId);
  const byKey = new Map(p.entries.map((e) => [e.key, e]));
  const toDisplay = (v: number) => (unit === "m" ? v * 1.0936133 : unit === "m/s" ? mpsToMph(v) : unit === "s" ? v / 60 : v);
  const axisUnit = unit === "s" ? "min" : displayUnit(unit) || "n";
  const med = pts.length >= 2 ? [...pts.map((x) => x.value)].sort((a, b) => a - b) : null;
  const median = med ? (med.length % 2 ? med[(med.length - 1) / 2]! : (med[med.length / 2 - 1]! + med[med.length / 2]!) / 2) : null;
  const unknown = p.entries.filter((e) => e.sensor.key === p.group && activityOf(e.window) === p.activity && metricOf(e, p.metricId)?.value === null).length;
  return (
    <section aria-labelledby="trend" className="card pb-3" data-testid="trend-section">
      <div className="flex flex-wrap items-end gap-3 pr-4">
        <H2 id="trend">Over time</H2>
        <span className="flex-1" />
        <label className="flex flex-col gap-1 text-sm pl-4">
          <span className="font-semibold">Metric</span>
          <select className="min-h-11 rounded-full px-3 text-sm font-semibold" style={selectStyle} value={p.metricId} onChange={(e) => p.onMetric(e.target.value)} data-testid="trend-metric" data-tip="Metric: choose which measure the Over time chart shows">
            {ANALYSIS_METRICS.map((m) => (
              <option key={m.id} value={m.id}>{m.label}</option>
            ))}
          </select>
        </label>
      </div>
      <div className="px-4 pt-2">
        {pts.length === 0 ? (
          <p className="text-sm muted py-6">{DASH} No comparable values for this metric with this device and activity.</p>
        ) : (
          <TrendChart
            data={pts.map((x) => {
              const e = byKey.get(x.key)!;
              const oneDay = new Set(pts.map((q) => fmtDate(q.t))).size === 1;
              return { key: x.key, value: x.value, text: `${fmtValue(x.value, unit)} ${displayUnit(unit)}`, date: oneDay ? fmtClockTime(x.t) : fmtShortDate(x.t), detail: `${e.sessionName} · ${windowName(e)}`, flags: x.flags.map((f) => FLAG_TEXT[f as keyof typeof FLAG_TEXT]?.short ?? f) };
            })}
            toDisplay={toDisplay}
            axisUnit={axisUnit}
            reference={median === null ? null : { value: median, label: `own median ${fmtValue(median, unit)}` }}
            selected={p.selected}
            onSelect={p.onSelect}
            label={`${labelOf(p.metricId)} over ${pts.length} comparable ${p.activity === "session" ? "sessions" : "repetitions"}, oldest first. The same values are in the table below the chart.`}
          />
        )}
        <p className="text-xs muted pt-1">
          {pts.length} comparable values{unknown ? ` · ${unknown} unknown, not plotted` : ""}. Evenly spaced, oldest left; no trend line is fitted. Click a point to open that session&apos;s timeline.
        </p>
        <details className="text-sm pt-1">
          <summary className="min-h-11 flex items-center cursor-pointer font-semibold">Show as a table</summary>
          <table className="text-sm" data-testid="trend-table">
            <thead className="text-xs muted">
              <tr>
                <th scope="col" className="text-left pr-4 py-1">Date</th>
                <th scope="col" className="text-left pr-4">Session</th>
                <th scope="col" className="text-right pr-4">{labelOf(p.metricId)} ({displayUnit(unit)})</th>
              </tr>
            </thead>
            <tbody>
              {pts.map((x) => (
                <tr key={x.key} style={{ borderTop: "1px solid var(--border)" }}>
                  <td className="pr-4 py-1 whitespace-nowrap">{fmtDateTime(x.t)}</td>
                  <td className="pr-4">{byKey.get(x.key)!.sessionName}</td>
                  <td className="pr-4 text-right num">{fmtValue(x.value, unit)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </details>
      </div>
    </section>
  );
}

function Timeline({ athleteId, sessionId, inHistory, params }: { athleteId: string; sessionId: string | null; inHistory: boolean; params: { hsr: number | null; sprint: number | null } }) {
  // The answer for one session; another session's answer (or error) is never shown for this one (#19).
  const [res, setRes] = useState<{ sessionId: string; tl: AthleteTimelineResponse | null; error: string | null } | null>(null);
  useEffect(() => {
    if (!sessionId) return;
    const ac = new AbortController();
    const q = new URLSearchParams();
    if (params.hsr !== null) q.set("vHsr", mphToMps(params.hsr).toFixed(3));
    if (params.sprint !== null) q.set("vSprint", mphToMps(params.sprint).toFixed(3));
    getJson<AthleteTimelineResponse>(`/v1/athletes/${encodeURIComponent(athleteId)}/sessions/${encodeURIComponent(sessionId)}/timeline?${q}`, ac.signal).then(
      (d) => setRes({ sessionId, tl: d, error: null }),
      (e: Error) => !ac.signal.aborted && setRes({ sessionId, tl: null, error: e.message }),
    );
    return () => ac.abort();
  }, [athleteId, sessionId, params]);
  const mine = res && res.sessionId === sessionId ? res : null;
  const tl = mine?.tl && mine.tl.session.id === sessionId ? mine.tl : null;
  const error = mine?.error ?? null;
  const unavailable = error !== null && /^(400|404)\b/.test(error);
  const from = tl ? Date.parse(tl.windows[0]!.from) : 0;
  const to = tl ? Date.parse(tl.windows[0]!.to) : 1;
  const fmtT = (ms: number) => fmtDuration(Math.max(0, (ms - from) / 1000));
  const drills = tl ? tl.windows.filter((w) => w.kind === "drill").map((w) => ({ from: Date.parse(w.from), to: Date.parse(w.to), label: w.label ?? "Drill" })) : [];
  return (
    <section aria-labelledby="timeline" className="card pb-3" data-testid="timeline-section">
      <H2 id="timeline">Session timeline{tl ? `: ${tl.session.name}, ${fmtDate(tl.session.startedAt)}` : ""}</H2>
      <p className="text-xs muted px-4">
        Speed and heart rate as the metrics use them (cleaned, averaged into {tl ? `${tl.timeline.bucketS.toFixed(1)} s` : "short"} steps for drawing). Breaks in the
        line are gaps in the data. Shaded: drills. ▲: sprints at their peak speed. Time from the session start.
      </p>
      {!inHistory && sessionId && !error && (
        <p className="text-sm px-4 pt-1" data-testid="timeline-outside-history">
          This session is not among the sessions read for the history above (only the most recent are read), so it is not in the charts and tables; its timeline is shown here on its own.
        </p>
      )}
      {error && (
        <p role="alert" className="text-sm px-4" style={{ color: "var(--attn)" }} data-testid="timeline-error">
          {unavailable
            ? "The linked session’s timeline is not available: the session does not exist, or this athlete did not take part in it. No other session is shown in its place."
            : `The timeline could not be loaded (${error}).`}
        </p>
      )}
      {tl && (
        <div className="px-4 pt-2">
          <TimelineChart
            from={from}
            to={to}
            speed={tl.timeline.speed}
            hr={tl.timeline.hr}
            drills={drills}
            sprints={tl.sprints.map((s) => ({ t: Date.parse(s.start), peak: s.peakSpeed }))}
            speedToDisplay={mpsToMph}
            speedUnit="mph"
            fmtT={fmtT}
            label={`Speed${tl.timeline.hr.some((x) => x.v !== null) ? " and heart rate" : ""} through ${tl.session.name}, with ${drills.length} drills and ${tl.sprints.length} sprints. The drills and sprints are listed below the chart.`}
          />
          <details className="text-sm pt-1">
            <summary className="min-h-11 flex items-center cursor-pointer font-semibold">Drills and sprints in this session</summary>
            <ul className="flex flex-col gap-1" data-testid="timeline-list">
              {drills.map((d) => (
                <li key={`d${d.from}`}>Drill {d.label}: {fmtT(d.from)} to {fmtT(d.to)}</li>
              ))}
              {tl.sprints.map((s) => (
                <li key={`s${s.start}`} className="num">
                  Sprint at {fmtT(Date.parse(s.start))}: peak {mpsToMph(s.peakSpeed).toFixed(1)} mph, {s.durationS.toFixed(1)} s, {fmtValue(s.distanceM, "m")} yd
                </li>
              ))}
              {drills.length + tl.sprints.length === 0 && <li className="muted">No drills or sprints.</li>}
            </ul>
          </details>
          <p className="text-xs pt-1">
            <Link href={`/sessions/${tl.session.id}/metrics`} className="inline-flex min-h-11 items-center underline" data-tip="All athletes' metrics: open the metrics table for every athlete in this session">All athletes&apos; metrics for this session</Link>
          </p>
        </div>
      )}
    </section>
  );
}

function Records({ entries, group, onSelect }: { entries: HistoryEntry[]; group: string; onSelect: (k: string) => void }) {
  const hrGroups = new Set(entries.filter((e) => e.sensor.key === group).map((e) => `hr|${e.synthetic ? "syn" : "real"}|${e.quality.hrProvenance ?? "none"}`));
  const recs = personalRecords(entries).filter((r) => r.group === group || hrGroups.has(r.group));
  return (
    <section aria-labelledby="records" className="card relative overflow-x-auto pb-2" tabIndex={0} data-testid="records">
      <H2 id="records">Personal records with this device</H2>
      <p className="text-xs muted px-4">Best values in whole sessions recorded with this kind of device. A record is a measurement, not a judgement.</p>
      <table className="w-full min-w-[40rem] text-sm mt-1">
        <thead className="text-xs muted">
          <tr style={{ borderBottom: "var(--border-w) solid var(--border)" }}>
            <th scope="col" className="text-left px-4 py-2">Record</th>
            <th scope="col" className="text-right px-2">Value</th>
            <th scope="col" className="text-left px-2">When</th>
            <th scope="col" className="text-right px-2">Sessions</th>
            <th scope="col" className="text-left px-4">Caveats</th>
          </tr>
        </thead>
        <tbody>
          {recs.length === 0 && (
            <tr>
              <td colSpan={5} className="px-4 py-2 muted">{DASH} No records yet.</td>
            </tr>
          )}
          {recs.map((r) => (
            <tr key={`${r.id}-${r.group}`} style={{ borderTop: "1px solid var(--border)" }} data-testid="record-row" data-record={r.id}>
              <th scope="row" className="text-left px-4 py-1.5 font-normal">{r.label}</th>
              <td className="px-2 text-right num font-bold whitespace-nowrap">{fmtValue(r.value, r.unit)} <span className="font-normal muted">{displayUnit(r.unit)}</span></td>
              <td className="px-2">
                <button type="button" className="min-h-11 text-left underline" onClick={() => onSelect(r.key)} data-tip={`${r.sessionName}: show the timeline of the session where this record was set`}>
                  {fmtDateTime(r.at)} · {r.sessionName}
                </button>
              </td>
              <td className="px-2 text-right num">{r.n}</td>
              <td className="px-4 text-[10px] font-bold tracking-wider muted">{r.flags.length ? r.flags.map((f) => FLAG_TEXT[f as keyof typeof FLAG_TEXT]?.short ?? f).join(" ") : DASH}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}

function Compare(p: { entries: HistoryEntry[]; scoped: HistoryEntry[]; a: string | null; b: string | null; onChange: (v: { a: string | null; b: string | null }) => void }) {
  const byKey = new Map(p.entries.map((e) => [e.key, e]));
  const A = byKey.get(p.a ?? "") ?? p.scoped[1] ?? null;
  const B = byKey.get(p.b ?? "") ?? p.scoped[0] ?? null;
  const opt = (e: HistoryEntry) => `${fmtDate(e.window.from)} · ${e.sessionName} · ${windowName(e)}`;
  const select = (which: "a" | "b", value: HistoryEntry | null) => (
    <label className="flex flex-col gap-1 text-sm min-w-0 max-w-full">
      <span className="font-semibold">{which === "a" ? "Earlier (A)" : "Later (B)"}</span>
      <select
        className="min-h-11 max-w-full rounded-full px-3 text-sm"
        style={selectStyle}
        value={value?.key ?? ""}
        onChange={(e) => p.onChange({ a: which === "a" ? e.target.value : (A?.key ?? null), b: which === "b" ? e.target.value : (B?.key ?? null) })}
        data-testid={`compare-${which}`}
        data-tip={which === "a" ? "Earlier (A): choose the first session or drill to compare" : "Later (B): choose the second session or drill to compare"}
      >
        <option value="" disabled>Choose a session or drill</option>
        {p.entries.map((e) => (
          <option key={e.key} value={e.key}>{opt(e)}</option>
        ))}
      </select>
    </label>
  );
  return (
    <section aria-labelledby="compare" className="card pb-2" data-testid="compare">
      <H2 id="compare">Compare two sessions or drills</H2>
      <div className="flex flex-wrap gap-3 px-4 pt-2">
        {select("a", A)}
        {select("b", B)}
      </div>
      {A && B ? (
        <div className="relative overflow-x-auto" tabIndex={0} role="region" aria-label="Comparison table">
          <table className="w-full min-w-[40rem] text-sm mt-2" data-testid="compare-table">
            <thead className="text-xs muted">
              <tr style={{ borderBottom: "var(--border-w) solid var(--border)" }}>
                <th scope="col" className="text-left px-4 py-2">Metric</th>
                <th scope="col" className="text-right px-2">A</th>
                <th scope="col" className="text-right px-2">B</th>
                <th scope="col" className="text-right px-2">B − A</th>
                <th scope="col" className="text-left px-4">Can they be compared?</th>
              </tr>
            </thead>
            <tbody>
              {ANALYSIS_METRICS.map((m) => {
                const c = compareMetric(A, B, m.id);
                const va = metricOf(A, m.id);
                const vb = metricOf(B, m.id);
                const diff = c.verdict === "not_comparable" || va?.value == null || vb?.value == null ? null : vb.value - va.value;
                return (
                  <tr key={m.id} style={{ borderTop: "1px solid var(--border)" }} data-testid="compare-row" data-metric={m.id} data-verdict={c.verdict}>
                    <th scope="row" className="text-left px-4 py-1.5 font-normal whitespace-nowrap">{m.label} <span className="muted text-xs">{m.unit}</span></th>
                    <td className="px-2 text-right num">{fmtMetric(va)}</td>
                    <td className="px-2 text-right num">{fmtMetric(vb)}</td>
                    <td className="px-2 text-right num whitespace-nowrap">{c.verdict === "not_comparable" ? DASH : fmtDifference(diff, siUnit(m.id))}</td>
                    <td className="px-4 text-xs">
                      <span className="font-bold">{c.verdict === "comparable" ? "✓" : c.verdict === "caution" ? "!" : "✕"}</span> {verdictText(c.verdict, c.reasons)}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      ) : (
        <p className="text-sm muted px-4 py-2">{DASH} Needs two sessions or drills.</p>
      )}
    </section>
  );
}

function Sprints({ entries, group, sort, onSort }: { entries: HistoryEntry[]; group: string; sort: SprintSort; onSort: (s: SprintSort) => void }) {
  const rows = sprintRows(entries, group, sort);
  const fastest = rows.reduce<string | null>((best, r) => (best === null || r.peakSpeed > rows.find((x) => x.key === best)!.peakSpeed ? r.key : best), null);
  const shown = rows.slice(0, 50);
  return (
    <section aria-labelledby="sprints" className="card relative overflow-x-auto pb-2" tabIndex={0} data-testid="sprints">
      <div className="flex flex-wrap items-end gap-3 pr-4">
        <H2 id="sprints">Sprints with this device</H2>
        <span className="flex-1" />
        <label className="flex flex-col gap-1 text-sm pl-4">
          <span className="font-semibold">Sort by</span>
          <select className="min-h-11 rounded-full px-3 text-sm" style={selectStyle} value={sort} onChange={(e) => onSort(e.target.value as SprintSort)} data-testid="sprint-sort" data-tip="Sort by: change the order of the sprint list">
            <option value="peak">Peak speed</option>
            <option value="distance">Distance</option>
            <option value="duration">Duration</option>
            <option value="date">Newest first</option>
          </select>
        </label>
      </div>
      <p className="text-xs muted px-4">Every sprint detected in whole sessions with this kind of device ({rows.length}{rows.length > shown.length ? `, first ${shown.length} shown` : ""}). Sprint detection depends on the sampling rate, so other devices are not mixed in.</p>
      <table className="w-full min-w-[40rem] text-sm mt-1">
        <thead className="text-xs muted">
          <tr style={{ borderBottom: "var(--border-w) solid var(--border)" }}>
            <th scope="col" className="text-left px-4 py-2">When</th>
            <th scope="col" className="text-left px-2">Session</th>
            <th scope="col" className="text-right px-2">Peak (mph)</th>
            <th scope="col" className="text-right px-2">Duration (s)</th>
            <th scope="col" className="text-right px-4">Distance (yd)</th>
          </tr>
        </thead>
        <tbody>
          {shown.length === 0 && (
            <tr>
              <td colSpan={5} className="px-4 py-2 muted">{DASH} No sprints at the current threshold.</td>
            </tr>
          )}
          {shown.map((r) => (
            <tr key={r.key} style={{ borderTop: "1px solid var(--border)" }} data-testid="sprint-row">
              <td className="px-4 py-1.5 whitespace-nowrap">{fmtDateTime(r.start)}</td>
              <td className="px-2">{r.sessionName}</td>
              <td className="px-2 text-right num whitespace-nowrap">
                {r.key === fastest && <span className="text-[10px] font-bold tracking-wider mr-2">FASTEST</span>}
                {mpsToMph(r.peakSpeed).toFixed(1)}
              </td>
              <td className="px-2 text-right num">{r.durationS.toFixed(1)}</td>
              <td className="px-4 text-right num">{fmtValue(r.distanceM, "m")}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}

function Recovery({ entries }: { entries: HistoryEntry[] }) {
  const rows = entries.filter((e) => metricOf(e, "hr.recovery") && metricOf(e, "hr.recovery")!.reason !== "no_hr_sensor");
  return (
    <section aria-labelledby="recovery" className="card relative overflow-x-auto pb-2" tabIndex={0} data-testid="recovery">
      <H2 id="recovery">Heart-rate recovery measurements</H2>
      <p className="text-xs muted px-4 max-w-4xl">
        Drop in heart rate in the 60 s after a session or drill ended, measured only when the athlete stood still. It depends on how hard and long the
        effort before it was, the temperature and more; a single value varies by about 25 %, so small changes mean little. A measurement, not a fitness
        or health score.
      </p>
      <table className="w-full min-w-[40rem] text-sm mt-1">
        <thead className="text-xs muted">
          <tr style={{ borderBottom: "var(--border-w) solid var(--border)" }}>
            <th scope="col" className="text-left px-4 py-2">When</th>
            <th scope="col" className="text-left px-2">After</th>
            <th scope="col" className="text-right px-2">Recovery (bpm / 60 s)</th>
            <th scope="col" className="text-right px-2">HR mean in the window (bpm)</th>
            <th scope="col" className="text-left px-4">Heart rate from</th>
          </tr>
        </thead>
        <tbody>
          {rows.length === 0 && (
            <tr>
              <td colSpan={5} className="px-4 py-2 muted">{DASH} No heart-rate data.</td>
            </tr>
          )}
          {rows.map((e) => {
            const r = metricOf(e, "hr.recovery")!;
            return (
              <tr key={e.key} style={{ borderTop: "1px solid var(--border)" }} data-testid="recovery-row">
                <td className="px-4 py-1.5 whitespace-nowrap">{fmtDateTime(e.window.to)}</td>
                <td className="px-2">{e.sessionName} · {windowName(e)}</td>
                <td className="px-2 text-right num">
                  {fmtMetric(r)}
                  {r.reason && <span className="block text-xs muted text-right">{REASON_TEXT[r.reason]}</span>}
                </td>
                <td className="px-2 text-right num">{fmtMetric(metricOf(e, "hr.mean"))}</td>
                <td className="px-4 text-xs">{e.quality.hrProvenance === "synthetic" ? "SIMULATED" : (e.quality.hrProvenance ?? DASH)}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </section>
  );
}

function Positions({ entries, group, activity }: { entries: HistoryEntry[]; group: string; activity: string }) {
  const rows = byPosition(entries, POSITION_METRICS, group, activity);
  return (
    <section aria-labelledby="positions" className="card relative overflow-x-auto pb-2" tabIndex={0} data-testid="positions">
      <H2 id="positions">By position played</H2>
      <p className="text-xs muted px-4 max-w-4xl">
        This athlete&apos;s own medians, grouped by the position recorded for each session, with this device and activity. Demands differ by position, so a
        session at another position is not a like-for-like comparison. Other athletes are never shown here.
      </p>
      <table className="w-full min-w-[40rem] text-sm mt-1">
        <thead className="text-xs muted">
          <tr style={{ borderBottom: "var(--border-w) solid var(--border)" }}>
            <th scope="col" className="text-left px-4 py-2">Position</th>
            {POSITION_METRICS.map((id) => (
              <th key={id} scope="col" className="text-right px-2">Median {labelOf(id).toLowerCase()} ({displayUnit(siUnit(id)) || "n"})</th>
            ))}
            <th scope="col" className="text-right px-4">Windows</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.position} style={{ borderTop: "1px solid var(--border)" }} data-testid="position-row">
              <th scope="row" className="text-left px-4 py-1.5">{r.position}</th>
              {POSITION_METRICS.map((id) => (
                <td key={id} className="px-2 text-right num">{fmtValue(r.medians[id]!.median, siUnit(id))}</td>
              ))}
              <td className="px-4 text-right num">{Math.max(...POSITION_METRICS.map((id) => r.medians[id]!.n))}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}

function SessionsTable({ entries, group, selected, onSelect }: { entries: HistoryEntry[]; group: string | null; selected: string | null; onSelect: (k: string) => void }) {
  const cols = ["distance", "speed.max", "distance.hsr", "sprint.count", "hr.mean", "hr.recovery"];
  return (
    <section aria-labelledby="sessions" className="card relative overflow-x-auto pb-2" tabIndex={0} data-testid="sessions-table">
      <H2 id="sessions">Every session and drill</H2>
      <p className="text-xs muted px-4">Newest first, with every kind of device. Rows with another device are marked and are not part of the charts, records or medians above.</p>
      <table className="w-full min-w-[60rem] text-sm mt-1">
        <thead className="text-xs muted">
          <tr style={{ borderBottom: "var(--border-w) solid var(--border)" }}>
            <th scope="col" className="text-left px-4 py-2">When</th>
            <th scope="col" className="text-left px-2">Session · window</th>
            <th scope="col" className="text-left px-2">Pos.</th>
            <th scope="col" className="text-left px-2">Device</th>
            <th scope="col" className="text-right px-2">Length</th>
            {cols.map((id) => (
              <th key={id} scope="col" className="text-right px-2 whitespace-nowrap">{labelOf(id)}<span className="block font-normal">{displayUnit(siUnit(id)) || "n"}</span></th>
            ))}
            <th scope="col" className="text-right px-2">Coverage</th>
            <th scope="col" className="text-left px-4">Timeline</th>
          </tr>
        </thead>
        <tbody>
          {entries.map((e) => (
            <tr key={e.key} style={{ borderTop: "1px solid var(--border)", background: selected === e.key ? "var(--subtle)" : undefined }} data-testid="history-row" data-key={e.key}>
              <td className="px-4 py-1.5 whitespace-nowrap">{fmtDateTime(e.window.from)}</td>
              <td className="px-2">
                <Link href={`/sessions/${e.sessionId}/metrics`} className="underline" data-tip={`${e.sessionName}: open the metrics table for every athlete in this session`}>{e.sessionName}</Link> · {windowName(e)}
              </td>
              <td className="px-2">{e.playingPosition ?? DASH}</td>
              <td className="px-2 text-xs">{e.sensor.key === group ? "this device" : <span className="font-semibold">other: {e.sensor.label}</span>}</td>
              <td className="px-2 text-right num">{fmtDuration(e.durationS)}</td>
              {cols.map((id) => {
                const m = metricOf(e, id);
                return (
                  <td key={id} className="px-2 text-right num whitespace-nowrap" title={m?.reason ? REASON_TEXT[m.reason] : undefined}>
                    {fmtMetric(m)}
                    {m?.flags.includes("simulated_hr") && <span className="ml-1 text-[10px] font-bold muted">SIM</span>}
                  </td>
                );
              })}
              <td className="px-2 text-right num">{pct(e.quality.coverage)}</td>
              <td className="px-4">
                <button type="button" className="min-h-11 min-w-11 px-2 underline" aria-pressed={selected === e.key} onClick={() => onSelect(e.key)} aria-label={`Show the timeline of ${e.sessionName}`} data-tip={`Show: show the timeline of ${e.sessionName} for this athlete`}>
                  Show
                </button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}

function Notes() {
  return (
    <details className="card px-4 py-3 text-sm" data-testid="athlete-notes">
      <summary className="min-h-11 flex items-center font-semibold cursor-pointer">How this is measured and compared</summary>
      <ul className="list-disc pl-5 flex flex-col gap-1 mt-1">
        <li>Every value is computed on request from the telemetry stored for that session, with the same definitions as the session metrics.</li>
        <li>The athlete is the anonymous athlete id their device was registered with in each session.</li>
        <li>
          Values are only compared within one kind of device (position source, sampling rate, speed measurement) and one kind of data (synthetic or
          measured). Heart-rate values are compared when the heart rate comes from the same kind of source; load also needs the same maximum heart rate.
        </li>
        <li>Whole sessions can contain different drills, so the same drill across sessions is the fairer comparison. Totals are flagged when the windows differ in length by more than 20 %.</li>
        <li>“Own median” is the median of up to four earlier comparable values. No trend line is fitted and no cause is suggested.</li>
        <li>Conditions such as weather, surface, temperature and fatigue are not recorded, so they are not part of the comparison.</li>
        <li>High-speed and sprint thresholds come from college football research and are not validated for high school athletes.</li>
      </ul>
    </details>
  );
}
