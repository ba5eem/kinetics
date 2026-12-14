"use client";

import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { mpsToMph } from "@kinetics/field";
import {
  FULL_COVERAGE,
  drillIntensity,
  participationOf,
  summarize,
  TEAM_METRICS,
  type GroupBy,
  type GroupSummary,
} from "@kinetics/metrics";
import { getJson } from "@/lib/api";
import { DASH, fmtTime } from "@/lib/format";
import { FLAG_TEXT, fmtDuration, pct } from "@/lib/metrics-view";
import { fmtCi, fmtFlagCounts, fmtMedianIqr, fmtMissing, fmtRange, teamLabel, teamUnit } from "@/lib/team-view";
import { Segmented, useTheme } from "../concepts/shared";
import { HR_DISCLAIMER } from "../HrProvenance";
import { ComparisonSelect, GroupSection, MetricSelect, SI_UNIT, TeamHeader, comparisonOptions, selectStyle } from "./parts";

/**
 * P05-M03: the team report for one session (docs/team-analytics.md): participation, each metric per
 * group with its spread and uncertainty, every metric for the whole group, and drill intensity.
 * Summaries only combine athletes measured the same way. No ranks, no leaderboards.
 */

/** The response of GET /v1/sessions/:id/team (apps/server/src/team.ts). */
export interface TeamSessionResponse {
  version: string;
  metricsVersion: string;
  computedAt: string;
  session: { id: string; name: string; synthetic: boolean; startedAt: string; endedAt: string | null };
  windows: import("@kinetics/metrics").MetricsWindow[];
  params: import("@kinetics/metrics").MetricParams;
  entries: import("@kinetics/metrics").HistoryEntry[];
  truncated: boolean;
}

const GROUP_BY: { id: GroupBy; label: string; tip: string }[] = [
  { id: "position", label: "Position group", tip: "Position group: one row per position group (backs, receivers, line, …), from the position recorded in this session" },
  { id: "label", label: "Team", tip: "Team: one row per team recorded in this session (for example Offense and Defense)" },
  { id: "team", label: "Everyone", tip: "Everyone: one row for every athlete in the session together" },
];

export function TeamReport({ sessionId }: { sessionId: string }) {
  const [theme, setTheme] = useTheme();
  const [data, setData] = useState<TeamSessionResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [windowId, setWindowId] = useState("session");
  const [by, setBy] = useState<GroupBy>("position");
  const [metricId, setMetricId] = useState("distance");
  const [cmpSel, setCmp] = useState<string | null>(null);
  const [tick, setTick] = useState(0);

  useEffect(() => {
    const ac = new AbortController();
    getJson<TeamSessionResponse>(`/v1/sessions/${encodeURIComponent(sessionId)}/team`, ac.signal).then(
      (d) => {
        setData(d);
        setError(null);
      },
      (e) => !ac.signal.aborted && setError(`The team report could not be computed (${String(e)}).`),
    );
    return () => ac.abort();
  }, [sessionId, tick]);

  const windowEntries = useMemo(() => (data?.entries ?? []).filter((e) => e.window.id === windowId), [data, windowId]);
  const win = data?.windows.find((w) => w.id === windowId) ?? data?.windows[0] ?? null;
  const options = useMemo(() => comparisonOptions(windowEntries, metricId), [windowEntries, metricId]);
  const comparison = cmpSel !== null && options.some((o) => o.value === cmpSel) ? cmpSel : (options[0]?.value ?? null);
  const groups = useMemo(() => summarize(windowEntries, metricId, by), [windowEntries, metricId, by]);
  const everyone = useMemo(() => TEAM_METRICS.map((m) => summarize(windowEntries, m.id, "team")[0]).filter((g): g is GroupSummary => !!g), [windowEntries]);
  const part = useMemo(() => participationOf(windowEntries), [windowEntries]);
  const drills = useMemo(() => (data ? drillIntensity(data.entries, data.windows) : []), [data]);
  const anySimHr = windowEntries.some((e) => e.quality.hrProvenance === "synthetic" || e.quality.hrProvenance === "mixed");
  const P = data?.params;
  const firstTeam = windowEntries.find((e) => e.team !== null)?.team ?? null;

  return (
    <div className="concept min-h-full flex-1" data-theme={theme} data-testid="team-report">
      <TeamHeader title="Team report" sub={data?.session.name ?? "Loading session…"} synthetic={!!data?.session.synthetic} theme={theme} setTheme={setTheme} />
      <div className="px-4 pb-4 flex flex-col gap-3">
        {anySimHr && (
          <p role="note" className="text-xs" style={{ color: "var(--text-2)" }} data-testid="hr-disclaimer">
            <strong style={{ color: "var(--text)" }}>SIMULATED HEART RATE.</strong> {HR_DISCLAIMER}
          </p>
        )}
        <p className="text-sm muted max-w-4xl">
          The whole group in one session, from the stored telemetry. Each summary says how many athletes it covers, how many are missing and why,
          and how uncertain its median is. Athletes measured with different kinds of device are never combined. Groups are listed in a fixed order
          and athletes in roster order: nothing is ranked. Training data only: not a medical, injury or fitness assessment.
        </p>
        {error && <p role="alert">{error}</p>}
        {data && win && (
          <>
            <section aria-label="What to summarise" className="card ruled" data-testid="team-controls">
              <div className="flex flex-wrap items-end gap-x-6 gap-y-3 px-4 py-3">
                <label className="flex flex-col gap-1 text-sm min-w-0 max-w-full">
                  <span className="label text-xs muted">Window</span>
                  <select
                    className="min-h-11 max-w-full rounded-full px-3 text-sm font-semibold"
                    style={selectStyle}
                    value={win.id}
                    onChange={(e) => setWindowId(e.target.value)}
                    data-testid="team-window"
                    data-tip="Window: summarise the whole session or one drill"
                  >
                    {data.windows.map((w) => (
                      <option key={w.id} value={w.id}>
                        {w.kind === "session" ? "Whole session" : `Drill: ${w.label ?? "unnamed"}`} ({fmtDuration((Date.parse(w.to) - Date.parse(w.from)) / 1000)})
                      </option>
                    ))}
                  </select>
                </label>
                <div className="flex flex-col gap-1 text-sm">
                  <span className="label text-xs muted" aria-hidden>Group by</span>
                  <Segmented label="Group by" options={GROUP_BY} value={by} onChange={setBy} />
                </div>
                <MetricSelect value={metricId} onChange={setMetricId} />
                <ComparisonSelect options={options} value={comparison} onChange={setCmp} />
                <button
                  type="button"
                  className="min-h-11 rounded-full px-4 text-sm font-semibold"
                  style={{ border: "var(--border-w) solid var(--border)", color: "var(--text)" }}
                  onClick={() => setTick((n) => n + 1)}
                  data-tip="Recompute: read the stored telemetry again, including data received since the report was computed"
                >
                  Recompute
                </button>
              </div>
              <p className="text-xs muted px-4 py-2" aria-live="polite" data-testid="team-summary">
                {win.kind === "session" ? "Whole session" : `Drill: ${win.label ?? "unnamed"}`} · {fmtTime(win.from)} to {win.open ? "now" : fmtTime(win.to)} · computed{" "}
                {fmtTime(data.computedAt)} · definitions {data.version} / {data.metricsVersion} · high-speed from {mpsToMph(P!.vHsr).toFixed(1)} mph, sprint from{" "}
                {mpsToMph(P!.vSprint).toFixed(1)} mph
                {data.truncated ? " · TOO MUCH DATA: the newest samples were left out" : ""}
              </p>
            </section>

            <section aria-labelledby="participation-h" className="card ruled" data-testid="participation">
              <h2 id="participation-h" className="px-4 py-2 text-sm font-semibold">Participation</h2>
              <div className="info-row">
                <span className="label row-label">Athletes</span>
                <span data-testid="participation-counts">
                  {part.registered} registered · {part.withData} with movement data · {part.fullCoverage} with data for at least {Math.round(FULL_COVERAGE * 100)} % of the window ·
                  median coverage {pct(part.medianCoverage)}
                </span>
              </div>
              <div className="info-row">
                <span className="label row-label">Gaps</span>
                <span data-testid="participation-gaps">
                  {part.gaps.length === 0
                    ? "None: every athlete has data for at least 90 % of the window."
                    : part.gaps.map((g) => `#${g.marker} ${g.coverage === 0 ? "no data" : `${pct(g.coverage)} covered`}`).join(" · ")}
                </span>
              </div>
              <div className="info-row">
                <span className="label row-label">Why it matters</span>
                <span className="muted">
                  Totals (distance, sprints) of athletes with partial data are low because time is missing, not because they did less. Their values are
                  flagged PARTIAL. Per-minute rates use measured time only.
                </span>
              </div>
            </section>

            <section aria-labelledby="groups-h" className="card" data-testid="groups">
              <h2 id="groups-h" className="px-4 pt-3 pb-1 text-sm font-semibold">
                {teamLabel(metricId)} by {by === "position" ? "position group" : by === "label" ? "team" : "everyone"}
              </h2>
              <GroupSection
                summaries={groups}
                comparison={comparison}
                metricId={metricId}
                testid="group-table"
                caption={`${teamLabel(metricId)} in ${teamUnit(metricId)}. Median of the athletes with a value, with the interquartile range (the middle half) from 4 athletes, and a distribution-free 95 % interval for the median from 6. Groups in a fixed order; no ranking.`}
              />
            </section>

            <section aria-labelledby="all-h" className="card overflow-x-auto" data-testid="all-metrics" tabIndex={0}>
              <h2 id="all-h" className="px-4 pt-3 pb-1 text-sm font-semibold">Every metric, all athletes together</h2>
              <table className="w-full text-sm">
                <caption className="text-left px-3 pb-1 text-xs muted">
                  One row per metric and way of measuring. Load is not shown: it needs each athlete&apos;s maximum heart rate (see the metrics page).
                </caption>
                <thead className="text-xs muted">
                  <tr style={{ borderBottom: "var(--border-w) solid var(--border)" }}>
                    <th scope="col" className="text-left px-3 py-1.5">Metric</th>
                    <th scope="col" className="text-left px-2 py-1.5">Measured with</th>
                    <th scope="col" className="text-right px-2 py-1.5">Athletes</th>
                    <th scope="col" className="text-right px-2 py-1.5">Median (IQR)</th>
                    <th scope="col" className="text-right px-2 py-1.5">95 % interval</th>
                    <th scope="col" className="text-right px-2 py-1.5">Range</th>
                    <th scope="col" className="text-left px-3 py-1.5">Missing · caveats</th>
                  </tr>
                </thead>
                <tbody>
                  {everyone.map((g) => {
                    const si = SI_UNIT[g.metricId] ?? "";
                    const splits = g.splits.length ? g.splits : [null];
                    return splits.map((s, i) => (
                      <tr key={`${g.metricId}-${s?.comparison ?? "none"}`} style={{ borderBottom: "1px solid var(--border)" }} data-testid="all-metrics-row" data-metric={g.metricId}>
                        {i === 0 && (
                          <th scope="row" rowSpan={splits.length} className="text-left px-3 py-1.5 font-semibold align-top whitespace-nowrap">
                            {teamLabel(g.metricId)} <span className="font-normal muted">{teamUnit(g.metricId)}</span>
                          </th>
                        )}
                        <td className="px-2 py-1.5 text-xs">{s?.comparisonLabel ?? DASH}</td>
                        <td className="px-2 py-1.5 num text-right whitespace-nowrap">{s ? s.n : 0} of {g.total}</td>
                        <td className="px-2 py-1.5 num text-right whitespace-nowrap">{s ? fmtMedianIqr(s, si) : DASH}</td>
                        <td className="px-2 py-1.5 num text-right whitespace-nowrap">{s ? fmtCi(s, si) : DASH}</td>
                        <td className="px-2 py-1.5 num text-right whitespace-nowrap">{s ? fmtRange(s, si) : DASH}</td>
                        <td className="px-3 py-1.5 text-xs">
                          {i === 0 ? `Missing ${fmtMissing(g)}` : ""}
                          {s && fmtFlagCounts(s, FLAG_TEXT) ? `${i === 0 ? " · " : ""}${fmtFlagCounts(s, FLAG_TEXT)}` : ""}
                        </td>
                      </tr>
                    ));
                  })}
                </tbody>
              </table>
            </section>

            <section aria-labelledby="drills-h" className="card overflow-x-auto" data-testid="drill-intensity" tabIndex={0}>
              <h2 id="drills-h" className="px-4 pt-3 pb-1 text-sm font-semibold">Drill intensity</h2>
              {drills.length === 0 ? (
                <p className="px-4 pb-3 text-sm muted">No drills were recorded in this session. Start and end drills from the live view&apos;s session log.</p>
              ) : (
                <table className="w-full text-sm">
                  <caption className="text-left px-3 pb-1 text-xs muted">
                    Per minute of measured time, median of the athletes with data (IQR). Shorter drills show higher rates even at the same effort:
                    compare drills of similar length. Heart rate is the athletes&apos; mean in the drill.
                  </caption>
                  <thead className="text-xs muted">
                    <tr style={{ borderBottom: "var(--border-w) solid var(--border)" }}>
                      <th scope="col" className="text-left px-3 py-1.5">Drill</th>
                      <th scope="col" className="text-right px-2 py-1.5">Length</th>
                      <th scope="col" className="text-right px-2 py-1.5">Athletes with data</th>
                      <th scope="col" className="text-right px-2 py-1.5">Distance, yd/min</th>
                      <th scope="col" className="text-right px-2 py-1.5">High-speed, yd/min</th>
                      <th scope="col" className="text-right px-3 py-1.5">HR mean, bpm</th>
                    </tr>
                  </thead>
                  <tbody>
                    {drills.map((d) => {
                      const cell = (g: GroupSummary, si: string) => {
                        const s = g.splits[0];
                        if (!s) return DASH;
                        return `${fmtMedianIqr(s, si)}${g.splits.length > 1 ? " · mixed devices: see the report for this drill" : ""}`;
                      };
                      return (
                        <tr key={d.window.id} style={{ borderBottom: "1px solid var(--border)" }} data-testid="drill-row">
                          <th scope="row" className="text-left px-3 py-1.5 font-semibold">
                            <button
                              type="button"
                              className="min-h-11 text-left underline"
                              onClick={() => setWindowId(d.window.id)}
                              data-tip={`${d.window.label ?? "Drill"}: show the report above for this drill only`}
                            >
                              {d.window.label ?? "unnamed"}
                            </button>
                          </th>
                          <td className="px-2 py-1.5 num text-right whitespace-nowrap">{fmtDuration(d.durationS)}</td>
                          <td className="px-2 py-1.5 num text-right whitespace-nowrap">{d.participation.withData} of {d.participation.registered}</td>
                          <td className="px-2 py-1.5 num text-right whitespace-nowrap" data-testid="drill-rate">{cell(d.rate, "m/min")}</td>
                          <td className="px-2 py-1.5 num text-right whitespace-nowrap">{cell(d.hsrRate, "m/min")}</td>
                          <td className="px-3 py-1.5 num text-right whitespace-nowrap">{cell(d.hrMean, "bpm")}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              )}
            </section>

            <section aria-label="Notes" className="text-xs muted max-w-4xl flex flex-col gap-1" data-testid="team-notes">
              <p>
                <b>Median and IQR:</b> half of the athletes are above the median, half below; the interquartile range holds the middle half. They are
                used instead of averages because a few unusual athletes move an average a lot in a small group.
              </p>
              <p>
                <b>95 % interval for the median:</b> the range that holds the group&apos;s median with at least 95 % confidence, from the athletes&apos;
                spread only (a distribution-free method, from 6 athletes). It does not include measurement error: between devices, GPS distance can differ
                by several per cent and high-speed distance by much more, so small differences between groups or sessions may be noise.
              </p>
              <p>
                <b>Not a ranking:</b> dots are the coach&apos;s own athletes, labelled by number on hover; there are no positions, no top lists and no
                comparison with other teams. Values are synthetic unless the session says otherwise.
              </p>
            </section>
          </>
        )}
      </div>
      <nav aria-label="Other views" className="flex flex-wrap gap-2 px-4 pb-4 text-sm">
        <Link href={`/sessions/${sessionId}?theme=${theme}`} className="min-h-11 inline-flex items-center px-3 rounded-full no-underline" style={{ color: "var(--text-2)" }} data-tip="Live view: go to the live field for this session">
          Live view
        </Link>
        <Link href={`/sessions/${sessionId}/metrics?theme=${theme}`} className="min-h-11 inline-flex items-center px-3 rounded-full no-underline" style={{ color: "var(--text-2)" }} data-tip="Metrics: every athlete's values for this session, one row per athlete">
          Metrics per athlete
        </Link>
        <Link href={`/sessions/${sessionId}/observations?theme=${theme}`} className="min-h-11 inline-flex items-center px-3 rounded-full no-underline" style={{ color: "var(--text-2)" }} data-tip="Observations: what fixed rules found in this session’s data, each with its measurements">
          Observations
        </Link>
        <Link href={`/sessions/${sessionId}/spatial?theme=${theme}`} className="min-h-11 inline-flex items-center px-3 rounded-full no-underline" style={{ color: "var(--text-2)" }} data-tip="Spatial: heatmap, field regions, spacing over time and athletes' routes for this session">
          Spatial
        </Link>
        <Link
          href={`/team?${new URLSearchParams({ ...(firstTeam ? { team: firstTeam } : {}), theme })}`}
          className="min-h-11 inline-flex items-center px-3 rounded-full no-underline"
          style={{ color: "var(--text-2)" }}
          data-tip="Across sessions: the group's medians session by session, with participation"
        >
          Across sessions
        </Link>
      </nav>
    </div>
  );
}
