"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useEffect, useMemo, useState } from "react";
import { POSITION_GROUPS, acrossSessions, attendance, positionGroupOf, type HistoryEntry, type MetricParams } from "@kinetics/metrics";
import { getJson } from "@/lib/api";
import { DASH } from "@/lib/format";
import { fmtDuration } from "@/lib/metrics-view";
import { fmtDate, fmtShortDate } from "@/lib/athlete-view";
import { CARE_TEXT, trendAthletesText, trendBaselineText, fmtCi, fmtMedianIqr, fmtRange, fmtTeam, teamLabel, teamReportPath, teamUnit, toDisplay } from "@/lib/team-view";
import { useTheme } from "../concepts/shared";
import { HR_DISCLAIMER } from "../HrProvenance";
import { SessionTrendChart } from "./charts";
import { MetricSelect, SI_UNIT, TeamHeader, selectStyle } from "./parts";

/**
 * P05-M03: one group's values session by session (docs/team-analytics.md): session comparisons and
 * development over time, with n, missing counts and uncertainty for every point, and who took part.
 */

/** The response of GET /v1/team/sessions (apps/server/src/team.ts). */
interface TeamSessionsResponse {
  version: string;
  metricsVersion: string;
  computedAt: string;
  params: MetricParams;
  team: string | null;
  teamId: string | null;
  /** Managed teams have a stable id (audit #110); free-form device labels do not. */
  teams: { team: string; teamId: string | null; sessions: number; athletes: number }[];
  activity: string;
  activities: { id: string; label: string; sessions: number }[];
  sessions: { id: string; name: string; startedAt: string; synthetic: boolean; found: boolean; truncated: boolean }[];
  entries: HistoryEntry[];
  sessionsOmitted: number;
}

export function TeamTrends() {
  const params = useSearchParams();
  const [theme, setTheme] = useTheme();
  // "id:<teamId>" for a managed team (audit #110: long names and renames never merge or split it), "label:<label>"
  // for a free-form label, "" for every athlete.
  const [team, setTeam] = useState(params.get("teamId") ? `id:${params.get("teamId")}` : params.get("team") ? `label:${params.get("team")}` : "");
  const [activity, setActivity] = useState("session");
  const [metricId, setMetricId] = useState("distance.rate");
  const [position, setPosition] = useState("all");
  const [cmpSel, setCmp] = useState<string | null>(null);
  const [data, setData] = useState<TeamSessionsResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const ac = new AbortController();
    const q = new URLSearchParams({ activity });
    if (team.startsWith("id:")) q.set("teamId", team.slice(3));
    else if (team.startsWith("label:")) q.set("team", team.slice(6));
    const t = setTimeout(() => setBusy(true), 0);
    getJson<TeamSessionsResponse>(`/v1/team/sessions?${q}`, ac.signal).then(
      (d) => {
        setData(d);
        setError(null);
        setBusy(false);
      },
      (e) => {
        if (!ac.signal.aborted) {
          setError(`The sessions could not be read (${String(e)}).`);
          setBusy(false);
        }
      },
    );
    return () => {
      clearTimeout(t);
      ac.abort();
    };
  }, [team, activity]);

  const all = useMemo(() => data?.entries ?? [], [data]);
  const positionsHere = useMemo(() => {
    const ids = new Set(all.map((e) => positionGroupOf(e.playingPosition).id));
    return [...POSITION_GROUPS.filter((g) => ids.has(g.id)).map((g) => ({ id: g.id, label: g.label })), ...[...ids].filter((id) => !POSITION_GROUPS.some((g) => g.id === id)).map((id) => ({ id, label: positionGroupOf(id.startsWith("position:") ? id.slice(9) : null).label }))];
  }, [all]);
  const entries = useMemo(() => (position === "all" ? all : all.filter((e) => positionGroupOf(e.playingPosition).id === position)), [all, position]);
  const series = useMemo(() => acrossSessions(entries, metricId), [entries, metricId]);
  const s = series.find((x) => x.comparison === cmpSel) ?? series[0] ?? null;
  const found = data?.sessions.filter((x) => x.found) ?? [];
  const present = useMemo(() => attendance(entries, found.length), [entries, found.length]);
  const si = SI_UNIT[metricId] ?? "";
  const unit = teamUnit(metricId);
  const fmt = (v: number) => fmtTeam(v, si);
  const anySimHr = entries.some((e) => e.quality.hrProvenance === "synthetic" || e.quality.hrProvenance === "mixed");
  const anySynthetic = data?.sessions.some((x) => x.synthetic) ?? false;
  // The name shown: the server's (a managed team's current name), else the label chosen.
  const teamName = team === "" ? "" : (data?.team ?? (team.startsWith("label:") ? team.slice(6) : ""));
  const groupName = position === "all" ? (teamName || "every athlete") : `${teamName ? `${teamName} · ` : ""}${positionsHere.find((g) => g.id === position)?.label ?? position}`;
  const activityName = data?.activities.find((a) => a.id === activity)?.label ?? (activity === "session" ? "Whole sessions" : activity.replace(/^drill:/, "Drill: "));

  return (
    <div className="concept min-h-full flex-1" data-theme={theme} data-testid="team-trends">
      <TeamHeader title="Team across sessions" sub={teamName || "everyone"} synthetic={anySynthetic} theme={theme} setTheme={setTheme} />
      <div className="px-4 pb-4 flex flex-col gap-3">
        {anySimHr && (
          <p role="note" className="text-xs" style={{ color: "var(--text-2)" }}>
            <strong style={{ color: "var(--text)" }}>SIMULATED HEART RATE.</strong> {HR_DISCLAIMER}
          </p>
        )}
        <p className="text-sm muted max-w-4xl">
          One group&apos;s median, session by session, for one activity. Each point shows how many athletes it covers and how uncertain it is.
          Sessions measured with different kinds of device are kept apart. A change between two sessions can come from different athletes,
          drills, weather or devices as much as from the athletes&apos; development: read the caveats.
        </p>
        {error && <p role="alert">{error}</p>}
        <section aria-label="What to show" className="card flex flex-wrap items-end gap-x-6 gap-y-3 px-4 py-3" data-testid="trend-controls">
          <label className="flex flex-col gap-1 text-sm min-w-0 max-w-full">
            <span className="label text-xs muted">Team</span>
            <select className="min-h-11 max-w-full rounded-full px-3 text-sm font-semibold" style={selectStyle} value={team} onChange={(e) => setTeam(e.target.value)} data-testid="trend-team" data-tip="Team: athletes with this team label in each session, or every athlete">
              <option value="">Every athlete</option>
              {(data?.teams ?? []).map((t) => (
                <option key={t.teamId ?? `label:${t.team}`} value={t.teamId ? `id:${t.teamId}` : `label:${t.team}`}>
                  {t.team} ({t.sessions} sessions, {t.athletes} athletes)
                </option>
              ))}
            </select>
          </label>
          <label className="flex flex-col gap-1 text-sm min-w-0 max-w-full">
            <span className="label text-xs muted">Activity</span>
            <select className="min-h-11 max-w-full rounded-full px-3 text-sm font-semibold" style={selectStyle} value={activity} onChange={(e) => setActivity(e.target.value)} data-testid="trend-activity" data-tip="Activity: whole sessions, or one drill by its name (the first time it was run in each session)">
              {(data?.activities.length ? data.activities : [{ id: "session", label: "Whole sessions", sessions: 0 }]).map((a) => (
                <option key={a.id} value={a.id}>
                  {a.label}{a.sessions ? ` (${a.sessions} sessions)` : ""}
                </option>
              ))}
            </select>
          </label>
          <label className="flex flex-col gap-1 text-sm min-w-0 max-w-full">
            <span className="label text-xs muted">Position group</span>
            <select className="min-h-11 max-w-full rounded-full px-3 text-sm font-semibold" style={selectStyle} value={position} onChange={(e) => setPosition(e.target.value)} data-testid="trend-position" data-tip="Position group: only athletes recorded in this position group in each session">
              <option value="all">All positions</option>
              {positionsHere.map((g) => (
                <option key={g.id} value={g.id}>{g.label}</option>
              ))}
            </select>
          </label>
          <MetricSelect value={metricId} onChange={setMetricId} testid="trend-metric" />
          {series.length > 1 && (
            <label className="flex flex-col gap-1 text-sm min-w-0 max-w-full">
              <span className="label text-xs muted">Measured with</span>
              <select className="min-h-11 max-w-full rounded-full px-3 text-sm font-semibold" style={selectStyle} value={s?.comparison ?? ""} onChange={(e) => setCmp(e.target.value)} data-testid="trend-comparison" data-tip="Measured with: sessions measured with different kinds of device are never on one chart; choose which to show">
                {series.map((x) => (
                  <option key={x.comparison} value={x.comparison}>
                    {x.comparisonLabel} ({x.withValues} of {x.points.length} sessions with values)
                  </option>
                ))}
              </select>
            </label>
          )}
        </section>
        <p className="text-xs muted" aria-live="polite" data-testid="trend-summary">
          {busy ? "Reading sessions… · " : ""}
          {data
            ? `${found.length} of ${data.sessions.length} sessions read have ${activityName === "Whole sessions" ? "data" : `the drill “${activityName.replace(/^Drill: /, "")}”`}` +
              (data.sessionsOmitted ? ` · ${data.sessionsOmitted} older sessions not read (at most 12 at a time)` : "") +
              (data.sessions.some((x) => x.truncated) ? " · some sessions had too much data: their newest samples were left out" : "") +
              ` · definitions ${data.version} / ${data.metricsVersion}`
            : ""}
        </p>

        {data && (
          <section aria-labelledby="trend-h" className="card" data-testid="trend-section">
            <h2 id="trend-h" className="px-4 pt-3 pb-1 text-sm font-semibold">
              {teamLabel(metricId)} · {groupName} · {activityName}
            </h2>
            {!s ? (
              <p className="px-4 pb-3 text-sm muted">No session has an athlete for this metric with these choices.</p>
            ) : (
              <>
                <p className="px-4 text-xs muted">{s.comparisonLabel}. Median (dot), middle half of the athletes (bar), 95 % interval for the median (whiskers), athletes with a value (n). A hollow dot with “!” means compare with care. A session where no athlete has a value shows “no values” and no dot. No line is fitted.</p>
                {s.withValues === 0 && (
                  <p className="px-4 pt-1 text-sm" data-testid="trend-all-missing">No athlete has a value for this metric in any of these sessions: there is no median to show. The table lists each session with its missing count.</p>
                )}
                <SessionTrendChart
                  data={s.points.map((pt) => ({ key: pt.sessionId, date: fmtShortDate(pt.t), detail: pt.sessionName, stat: pt.stat, care: pt.care.map((c) => CARE_TEXT[c]), missingText: `${pt.missing} of ${pt.total} missing` }))}
                  toDisplay={(v) => toDisplay(v, si)}
                  unit={unit}
                  fmt={fmt}
                  label={`${teamLabel(metricId)} per session for ${groupName}, oldest first. The table below has the same values.`}
                />
                <div className="overflow-x-auto" tabIndex={0} role="region" aria-label="Values per session">
                  <table className="w-full text-sm" data-testid="trend-table">
                    <caption className="text-left px-3 pt-2 pb-1 text-xs muted">Newest first. Caveats compare each session with the previous session that has values, named in the row; sessions without values are listed but never compared.</caption>
                    <thead className="text-xs muted">
                      <tr style={{ borderBottom: "var(--border-w) solid var(--border)" }}>
                        <th scope="col" className="text-left px-3 py-1.5">Session</th>
                        <th scope="col" className="text-right px-2 py-1.5">Length</th>
                        <th scope="col" className="text-right px-2 py-1.5">Athletes</th>
                        <th scope="col" className="text-right px-2 py-1.5">Median (IQR), {unit}</th>
                        <th scope="col" className="text-right px-2 py-1.5">95 % interval</th>
                        <th scope="col" className="text-right px-2 py-1.5">Range</th>
                        <th scope="col" className="text-left px-3 py-1.5">Caveats</th>
                      </tr>
                    </thead>
                    <tbody>
                      {[...s.points].reverse().map((pt) => (
                        <tr key={pt.sessionId} style={{ borderBottom: "1px solid var(--border)" }} data-testid="trend-row">
                          <th scope="row" className="text-left px-3 py-1.5 font-normal">
                            <Link href={`${teamReportPath(pt.sessionId)}?theme=${theme}`} className="inline-flex min-h-11 items-center underline" data-tip={`${pt.sessionName}: open the team report for this session`}>
                              {fmtDate(pt.t)} · {pt.sessionName}
                            </Link>
                          </th>
                          <td className="px-2 py-1.5 num text-right whitespace-nowrap">{fmtDuration(pt.durationS)}</td>
                          <td className="px-2 py-1.5 num text-right whitespace-nowrap">{trendAthletesText(pt)}</td>
                          <td className="px-2 py-1.5 num text-right whitespace-nowrap">{fmtMedianIqr(pt.stat, si)}</td>
                          <td className="px-2 py-1.5 num text-right whitespace-nowrap">{fmtCi(pt.stat, si)}</td>
                          <td className="px-2 py-1.5 num text-right whitespace-nowrap">{fmtRange(pt.stat, si)}</td>
                          <td className="px-3 py-1.5 text-xs">
                            {pt.care.filter((c) => c !== "no_interval").map((c) => `! ${CARE_TEXT[c]}`).join(" · ") || DASH}
                            {trendBaselineText(pt, fmtDate) && <span className="block muted" data-testid="trend-baseline">{trendBaselineText(pt, fmtDate)}</span>}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </>
            )}
          </section>
        )}

        {data && (
          <section aria-labelledby="att-h" className="card overflow-x-auto" data-testid="attendance" tabIndex={0}>
            <h2 id="att-h" className="px-4 pt-3 pb-1 text-sm font-semibold">Participation · {groupName} · {activityName}</h2>
            <table className="w-full text-sm">
              <caption className="text-left px-3 pb-1 text-xs muted">
                Of the {found.length} sessions with this activity: in how many each athlete had any movement data, and in how many data for at least
                90 % of it. Roster order.
              </caption>
              <thead className="text-xs muted">
                <tr style={{ borderBottom: "var(--border-w) solid var(--border)" }}>
                  <th scope="col" className="text-left px-3 py-1.5">Athlete</th>
                  <th scope="col" className="text-left px-2 py-1.5">Positions</th>
                  <th scope="col" className="text-right px-2 py-1.5">With data</th>
                  <th scope="col" className="text-right px-3 py-1.5">Full data</th>
                </tr>
              </thead>
              <tbody>
                {present.map((a) => (
                  <tr key={a.athleteId} style={{ borderBottom: "1px solid var(--border)" }} data-testid="attendance-row">
                    <th scope="row" className="text-left px-3 py-1 font-normal">
                      <Link href={`/athletes/${encodeURIComponent(a.athleteId)}?theme=${theme}`} className="inline-flex min-h-11 items-center underline" data-tip={`${a.athleteLabel}: open their own history across sessions`}>
                        {a.athleteLabel}
                      </Link>
                    </th>
                    <td className="px-2 py-1 text-xs">{a.positions.join(", ") || DASH}</td>
                    <td className="px-2 py-1 num text-right">{a.present} of {a.sessions}</td>
                    <td className="px-3 py-1 num text-right">{a.full} of {a.sessions}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>
        )}

        <section aria-label="Notes" className="text-xs muted max-w-4xl flex flex-col gap-1">
          <p>
            <b>Teams</b> are your organization&apos;s teams (devices assigned on a team&apos;s roster, grouped by the team itself, so a
            renamed team stays one team), and team labels other devices recorded, where two sessions are the same team when the labels match exactly.
          </p>
          <p>
            <b>Per-minute rates</b> depend on how long the window is: shorter windows show higher rates at the same effort, so compare sessions or
            drills of similar length (the caveat says when lengths differ by more than 20 %).
          </p>
          <p>
            <b>Uncertainty:</b> the 95 % interval covers the spread between athletes only, from 6 athletes. Device measurement error (several per cent
            for distance between units, more for high-speed distance) comes on top.
          </p>
        </section>
      </div>
      <nav aria-label="Other views" className="flex flex-wrap gap-2 px-4 pb-4 text-sm">
        <Link href="/" className="min-h-11 inline-flex items-center px-3 rounded-full no-underline" style={{ color: "var(--text-2)" }} data-tip="Sessions: go to the start page and its list of sessions">
          Sessions
        </Link>
        <Link href={`/athletes?theme=${theme}`} className="min-h-11 inline-flex items-center px-3 rounded-full no-underline" style={{ color: "var(--text-2)" }} data-tip="Athletes: each athlete's own history across sessions">
          Athletes
        </Link>
      </nav>
    </div>
  );
}
