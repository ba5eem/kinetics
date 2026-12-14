"use client";

import Link from "next/link";
import { comparisonLabel, teamGroupOf, teamValue, type GroupSummary, type HistoryEntry } from "@kinetics/metrics";
import { FLAG_TEXT } from "@/lib/metrics-view";
import { TEAM_METRIC_TEXT, fmtCi, fmtFlagCounts, fmtMedianIqr, fmtMissing, fmtRange, fmtTeam, teamLabel, teamUnit, toDisplay } from "@/lib/team-view";
import { Segmented, THEMES, type Theme } from "../concepts/shared";
import { SyntheticChip } from "../SyntheticChip";
import { DistributionStrip } from "./charts";

/* P05-M03: pieces shared by the team report and the across-sessions view. */

export const selectStyle = { background: "var(--subtle)", border: "var(--border-w) solid var(--border)", color: "var(--text)" };
export const SI_UNIT: Record<string, string> = {
  distance: "m",
  "distance.rate": "m/min",
  "distance.hsr": "m",
  "hsr.rate": "m/min",
  "speed.max": "m/s",
  "sprint.count": "count",
  "accel.count": "count",
  "hr.mean": "bpm",
  "hr.max": "bpm",
};

export function TeamHeader(p: { title: string; sub: string | null; synthetic: boolean; theme: Theme; setTheme: (t: Theme) => void }) {
  return (
    <header className="flex flex-wrap items-center gap-x-3 gap-y-2 px-4 pt-2.5 pb-2">
      <Link href="/" className="min-h-11 inline-flex items-center font-bold text-[17px] no-underline" style={{ color: "var(--text)" }} data-tip="Kinetics: go to the start page (sessions and teams)">
        Kinetics
      </Link>
      <h1 className="text-[17px] font-semibold">
        {p.title} {p.sub && <span className="font-normal muted">· {p.sub}</span>}
      </h1>
      {p.synthetic && <SyntheticChip label="SYNTHETIC DATA" />}
      <span className="flex-1" />
      <Segmented label="Theme" options={THEMES} value={p.theme} onChange={p.setTheme} />
    </header>
  );
}

export function MetricSelect(p: { value: string; onChange: (id: string) => void; testid?: string }) {
  return (
    <label className="flex flex-col gap-1 text-sm min-w-0 max-w-full">
      <span className="label text-xs muted">Metric</span>
      <select
        className="min-h-11 max-w-full rounded-full px-3 text-sm font-semibold"
        style={selectStyle}
        value={p.value}
        onChange={(e) => p.onChange(e.target.value)}
        data-testid={p.testid ?? "team-metric"}
        data-tip="Metric: choose what the chart and the group table summarise"
      >
        {Object.entries(TEAM_METRIC_TEXT).map(([id, m]) => (
          <option key={id} value={id}>
            {m.label} ({m.unit})
          </option>
        ))}
      </select>
    </label>
  );
}

/** Ways of measuring present for a metric, most athletes first. */
export function comparisonOptions(entries: readonly HistoryEntry[], metricId: string): { value: string; label: string; n: number }[] {
  const by = new Map<string, { label: string; n: number }>();
  for (const e of entries) {
    const v = teamValue(e, metricId);
    if (!v || v.value === null) continue;
    const k = teamGroupOf(e, metricId);
    const o = by.get(k) ?? { label: comparisonLabel(e, metricId), n: 0 };
    o.n++;
    by.set(k, o);
  }
  return [...by.entries()].map(([value, o]) => ({ value, ...o })).sort((a, b) => b.n - a.n || a.label.localeCompare(b.label));
}

export function ComparisonSelect(p: { options: { value: string; label: string; n: number }[]; value: string | null; onChange: (v: string) => void }) {
  if (p.options.length <= 1) return null;
  return (
    <label className="flex flex-col gap-1 text-sm min-w-0 max-w-full">
      <span className="label text-xs muted">Measured with</span>
      <select
        className="min-h-11 max-w-full rounded-full px-3 text-sm font-semibold"
        style={selectStyle}
        value={p.value ?? ""}
        onChange={(e) => p.onChange(e.target.value)}
        data-testid="team-comparison"
        data-tip="Measured with: values from different kinds of device or heart-rate source are never combined; choose which to show"
      >
        {p.options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label} ({o.n})
          </option>
        ))}
      </select>
    </label>
  );
}

/** The chart and table for one metric, per group, for one way of measuring. */
export function GroupSection(p: { summaries: GroupSummary[]; comparison: string | null; metricId: string; testid: string; caption: string }) {
  const si = SI_UNIT[p.metricId] ?? "";
  const unit = teamUnit(p.metricId);
  const fmt = (v: number) => fmtTeam(v, si);
  const rows = p.summaries.map((g) => {
    const split = g.splits.find((s) => s.comparison === p.comparison) ?? null;
    const other = g.splits.filter((s) => s.comparison !== p.comparison).reduce((n, s) => n + s.n, 0);
    return { g, split, other };
  });
  return (
    <>
      {rows.some((r) => r.split) ? (
        <DistributionStrip
          rows={rows
            .filter((r) => r.split)
            .map((r) => ({ id: r.g.group.id, label: r.g.group.label, stat: r.split!, values: r.split!.values, missing: r.g.total - r.split!.n - r.other }))}
          toDisplay={(v) => toDisplay(v, si)}
          unit={unit}
          fmt={fmt}
          label={`${teamLabel(p.metricId)} per group: each athlete a dot, the middle half of the group as a band, the median as a bar, the 95 % interval for the median as a bracket. The table below has the same numbers.`}
        />
      ) : (
        <p className="text-sm muted px-3 py-2">No athlete has a value for this metric here.</p>
      )}
      <div className="overflow-x-auto" tabIndex={0} role="region" aria-label={p.caption}>
        <table className="w-full text-sm" data-testid={p.testid}>
          <caption className="text-left px-3 pt-2 pb-1 text-xs muted">{p.caption}</caption>
          <thead className="text-xs muted">
            <tr style={{ borderBottom: "var(--border-w) solid var(--border)" }}>
              <th scope="col" className="text-left px-3 py-1.5">Group</th>
              <th scope="col" className="text-right px-2 py-1.5">Athletes</th>
              <th scope="col" className="text-right px-2 py-1.5">Median (IQR), {unit}</th>
              <th scope="col" className="text-right px-2 py-1.5">95 % interval for the median</th>
              <th scope="col" className="text-right px-2 py-1.5">Range</th>
              <th scope="col" className="text-left px-2 py-1.5">Missing</th>
              <th scope="col" className="text-left px-3 py-1.5">Caveats</th>
            </tr>
          </thead>
          <tbody>
            {rows.map(({ g, split, other }) => (
              <tr key={g.group.id} style={{ borderBottom: "1px solid var(--border)" }} data-testid="group-row">
                <th scope="row" className="text-left px-3 py-1.5 font-semibold">{g.group.label}</th>
                <td className="px-2 py-1.5 num text-right whitespace-nowrap">{split ? split.n : 0} of {g.total}</td>
                <td className="px-2 py-1.5 num text-right whitespace-nowrap" data-testid="group-median">{split ? fmtMedianIqr(split, si) : "—"}</td>
                <td className="px-2 py-1.5 num text-right whitespace-nowrap">{split ? fmtCi(split, si) : "—"}</td>
                <td className="px-2 py-1.5 num text-right whitespace-nowrap">{split ? fmtRange(split, si) : "—"}</td>
                <td className="px-2 py-1.5 text-xs">{fmtMissing(g)}</td>
                <td className="px-3 py-1.5 text-xs">
                  {[split ? fmtFlagCounts(split, FLAG_TEXT) : "", other ? `${other} measured another way (choose under Measured with)` : ""].filter(Boolean).join(" · ") || "—"}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}
