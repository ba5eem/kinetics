"use client";

import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { mpsToMph } from "@kinetics/field";
import type { MetricParams, MetricsWindow, Observation, RuleCheck, RuleDef, RuleId } from "@kinetics/metrics";
import { getJson } from "@/lib/api";
import { fmtTime } from "@/lib/format";
import { RULE_TEXT, fmtEvidence, fmtNotChecked, observationLinks, observationText } from "@/lib/observation-view";
import { useTheme } from "../concepts/shared";
import { TeamHeader } from "../team/parts";

/**
 * P05-M04: explainable coaching observations for one session (docs/observations.md). Each one comes
 * from a documented rule, shows the measurements it rests on and links to where they can be seen.
 * Observations describe the data. They never give a cause, a diagnosis or a ranking.
 */

/** The response of GET /v1/sessions/:id/observations (apps/server/src/observations.ts). */
export interface ObservationsResponse {
  version: string;
  metricsVersion: string;
  computedAt: string;
  session: { id: string; name: string; synthetic: boolean; startedAt: string; endedAt: string | null };
  windows: MetricsWindow[];
  params: MetricParams;
  rules: RuleDef[];
  observations: Observation[];
  checks: RuleCheck[];
  athletes: number;
  truncated: boolean;
  /** When truncated: every sample before this device time was read; later windows were not checked (audit #18). */
  completeBefore?: string | null;
}

/** Rows shown before "Show all" in one rule's list. */
const FIRST_ROWS = 6;

export function ObservationsView({ sessionId }: { sessionId: string }) {
  const [theme, setTheme] = useTheme();
  const [data, setData] = useState<ObservationsResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tick, setTick] = useState(0);

  useEffect(() => {
    const ac = new AbortController();
    getJson<ObservationsResponse>(`/v1/sessions/${encodeURIComponent(sessionId)}/observations`, ac.signal).then(
      (d) => {
        setData(d);
        setError(null);
      },
      (e) => !ac.signal.aborted && setError(`The observations could not be computed (${String(e)}).`),
    );
    return () => ac.abort();
  }, [sessionId, tick]);

  const byRule = useMemo(() => {
    const m = new Map<RuleId, Observation[]>();
    for (const o of data?.observations ?? []) m.set(o.rule, [...(m.get(o.rule) ?? []), o]);
    return m;
  }, [data]);
  const kinds: { kind: RuleDef["kind"]; title: string; empty: string }[] = [
    { kind: "performance", title: "About the athletes' efforts", empty: "No rule about efforts fired in this session. That does not mean nothing changed: see what was checked below." },
    { kind: "data", title: "About the data", empty: "No data problem found by these rules." },
  ];

  return (
    <div className="concept min-h-full flex-1" data-theme={theme} data-testid="observations-view">
      <TeamHeader title="Observations" sub={data?.session.name ?? "Loading session…"} synthetic={!!data?.session.synthetic} theme={theme} setTheme={setTheme} />
      <div className="px-4 pb-4 flex flex-col gap-3">
        <p className="text-sm muted max-w-4xl">
          Each observation comes from a fixed, documented rule applied to the stored measurements, the same way every time. Each one shows the
          measurements it rests on and links to where they can be seen. Observations describe what the data shows: they do not say why, and they
          are not a medical, injury, fatigue or fitness assessment. Nothing is ranked.
        </p>
        {error && <p role="alert">{error}</p>}
        {data && (
          <>
            <p className="text-xs muted flex flex-wrap items-center gap-x-3" aria-live="polite" data-testid="observations-summary">
              <span>
                {data.observations.length} {data.observations.length === 1 ? "observation" : "observations"} · {data.athletes} athletes · {data.windows.length - 1}{" "}
                {data.windows.length - 1 === 1 ? "drill" : "drills"} · computed {fmtTime(data.computedAt)} · rules {data.version}, metrics {data.metricsVersion} · sprint from{" "}
                {mpsToMph(data.params.vSprint).toFixed(1)} mph
                {data.truncated
                  ? ` · TOO MUCH DATA: samples after ${data.completeBefore ? fmtTime(data.completeBefore) : "the start"} were not read, so windows reaching past that time were not checked (see "not checked" below)`
                  : ""}
              </span>
              <button
                type="button"
                className="min-h-11 rounded-full px-4 text-sm font-semibold"
                style={{ border: "var(--border-w) solid var(--border)", color: "var(--text)" }}
                onClick={() => setTick((n) => n + 1)}
                data-tip="Recompute: apply the rules again to the stored telemetry, including data received since"
              >
                Recompute
              </button>
            </p>
            {kinds.map((k) => {
              const rules = data.rules.filter((r) => r.kind === k.kind && byRule.has(r.id));
              return (
                <section key={k.kind} aria-labelledby={`k-${k.kind}`} className="flex flex-col gap-2" data-testid={`kind-${k.kind}`}>
                  <h2 id={`k-${k.kind}`} className="text-sm font-semibold pt-1">
                    {k.title}
                  </h2>
                  {rules.length === 0 && <p className="text-sm muted">{k.empty}</p>}
                  {rules.map((r) => (
                    <RuleGroup key={r.id} rule={r} items={byRule.get(r.id)!} theme={theme} />
                  ))}
                </section>
              );
            })}
            <ChecksTable data={data} />
          </>
        )}
      </div>
      <nav aria-label="Other views" className="flex flex-wrap gap-2 px-4 pb-4 text-sm">
        <Link href={`/sessions/${sessionId}?theme=${theme}`} className="min-h-11 inline-flex items-center px-3 rounded-full no-underline" style={{ color: "var(--text-2)" }} data-tip="Live view: go back to the live field for this session">
          Live view
        </Link>
        <Link href={`/sessions/${sessionId}/metrics?theme=${theme}`} className="min-h-11 inline-flex items-center px-3 rounded-full no-underline" style={{ color: "var(--text-2)" }} data-tip="Metrics: every athlete's values for this session, one row per athlete">
          Metrics per athlete
        </Link>
        <Link href={`/sessions/${sessionId}/team?theme=${theme}`} className="min-h-11 inline-flex items-center px-3 rounded-full no-underline" style={{ color: "var(--text-2)" }} data-tip="Team report: group medians, participation and drill intensity for this session">
          Team report
        </Link>
        <Link href={`/sessions/${sessionId}/spatial?theme=${theme}`} className="min-h-11 inline-flex items-center px-3 rounded-full no-underline" style={{ color: "var(--text-2)" }} data-tip="Spatial: heatmap, field regions, spacing over time and athletes' routes for this session">
          Spatial
        </Link>
      </nav>
    </div>
  );
}

function RuleGroup({ rule, items, theme }: { rule: RuleDef; items: Observation[]; theme: string }) {
  const [all, setAll] = useState(false);
  const shown = all ? items : items.slice(0, FIRST_ROWS);
  const text = RULE_TEXT[rule.id];
  return (
    <section aria-labelledby={`r-${rule.id}`} className="card" data-testid="rule-group" data-rule={rule.id}>
      <div className="px-4 pt-3 pb-1">
        <h3 id={`r-${rule.id}`} className="text-sm font-semibold">
          {text.short} <span className="font-normal muted">· {items.length} · rule {rule.id} {rule.version}</span>
        </h3>
        <p className="text-xs muted">
          <b>When:</b> {text.when} <b>What it does not mean:</b> {text.notMeaning}
        </p>
      </div>
      {rule.kind === "data" ? (
        <DataTable items={shown} theme={theme} label={`${text.short}: observations and their measurements`} />
      ) : (
        <ul className="flex flex-col">
          {shown.map((o) => (
            <ObservationItem key={o.id} o={o} theme={theme} />
          ))}
        </ul>
      )}
      {items.length > FIRST_ROWS && (
        <button
          type="button"
          className="min-h-11 mx-4 mb-2 px-3 text-sm underline text-left"
          onClick={() => setAll((x) => !x)}
          aria-expanded={all}
          data-tip={all ? "Show fewer: list only the first observations of this rule" : "Show all: list every observation of this rule"}
        >
          {all ? "Show fewer" : `Show all ${items.length}`}
        </button>
      )}
    </section>
  );
}

function ObservationItem({ o, theme }: { o: Observation; theme: string }) {
  const sprints = o.evidence.filter((e) => e.key.startsWith("sprint."));
  const main = o.evidence.filter((e) => !e.key.startsWith("sprint."));
  return (
    <li className="px-4 py-2 flex flex-col gap-1" style={{ borderTop: "1px solid var(--border)" }} data-testid="observation" data-observation={o.id}>
      <p className="text-sm">
        <b>{o.subject ? o.subject.athleteLabel : o.window.kind === "session" ? "Whole group" : `Whole group · ${o.window.label ?? "drill"}`}</b>
        {o.subject && o.window.kind === "drill" ? <span className="muted"> · {o.window.label}</span> : null} — <span data-testid="observation-text">{observationText(o)}</span>
      </p>
      {sprints.length > 0 && <SprintPeaks evidence={o.evidence} />}
      <details className="text-xs">
        <summary className="min-h-11 inline-flex items-center cursor-pointer font-semibold" data-tip="Measurements: the values this observation rests on, as stored">
          Measurements
        </summary>
        <table className="text-xs my-1" data-testid="evidence">
          <tbody>
            {[...main, ...sprints].map((e) => (
              <tr key={e.key}>
                <th scope="row" className="text-left font-normal pr-4 py-0.5 muted">
                  {e.label}
                  {e.t ? ` · ${fmtTime(e.t)}` : ""}
                </th>
                <td className="num text-right">{fmtEvidence(e)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </details>
      <div className="flex flex-wrap gap-x-4 text-xs">
        {observationLinks(o, theme).map((l) => (
          <Link key={l.href} href={l.href} className="min-h-11 min-w-11 inline-flex items-center justify-center underline" data-tip={l.tip}>
            {l.label}
          </Link>
        ))}
      </div>
    </li>
  );
}

/** Data observations, one row each: the sentence, every measurement it rests on, and the links. Roster order. */
function DataTable({ items, theme, label }: { items: Observation[]; theme: string; label: string }) {
  const cols = items[0]!.evidence.map((e) => ({ key: e.key, label: e.label }));
  return (
    <div className="overflow-x-auto" tabIndex={0} role="region" aria-label={label}>
      <table className="w-full text-sm">
        <thead className="text-xs muted">
          <tr style={{ borderBottom: "var(--border-w) solid var(--border)" }}>
            <th scope="col" className="text-left px-3 py-1.5">Who</th>
            <th scope="col" className="text-left px-2 py-1.5">Observation</th>
            {cols.map((c) => (
              <th key={c.key} scope="col" className="text-right px-2 py-1.5">
                {c.label}
              </th>
            ))}
            <th scope="col" className="text-left px-3 py-1.5">Supporting data</th>
          </tr>
        </thead>
        <tbody>
          {items.map((o) => (
            <tr key={o.id} style={{ borderBottom: "1px solid var(--border)" }} data-testid="observation" data-observation={o.id}>
              <th scope="row" className="text-left px-3 py-1.5 font-semibold whitespace-nowrap">
                {o.subject ? o.subject.athleteLabel : o.window.kind === "session" ? "Whole group" : `Whole group · ${o.window.label ?? "drill"}`}
              </th>
              <td className="px-2 py-1.5 text-xs min-w-64" data-testid="observation-text">
                {observationText(o)}
              </td>
              {cols.map((c) => {
                const e = o.evidence.find((x) => x.key === c.key);
                return (
                  <td key={c.key} className="px-2 py-1.5 num text-right whitespace-nowrap" data-testid="evidence-cell">
                    {e ? fmtEvidence(e) : ""}
                  </td>
                );
              })}
              <td className="px-3 py-1 text-xs">
                <span className="flex flex-wrap gap-x-3">
                  {observationLinks(o, theme).map((l) => (
                    <Link key={l.href} href={l.href} className="min-h-11 min-w-11 inline-flex items-center justify-center underline whitespace-nowrap" data-tip={l.tip}>
                      {l.label}
                    </Link>
                  ))}
                </span>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** Each sprint's peak, in order, with the medians of the earlier and later halves. */
function SprintPeaks({ evidence }: { evidence: Observation["evidence"] }) {
  const peaks = evidence.filter((e) => e.key.startsWith("sprint.") && e.value !== null).map((e) => mpsToMph(e.value!));
  const earlier = mpsToMph(evidence.find((e) => e.key === "earlier")?.value ?? 0);
  const later = mpsToMph(evidence.find((e) => e.key === "later")?.value ?? 0);
  const n = peaks.length;
  const W = 360;
  const H = 110;
  const pad = { l: 40, r: 10, t: 10, b: 24 };
  const lo = Math.floor(Math.min(...peaks) - 1);
  const hi = Math.ceil(Math.max(...peaks) + 1);
  const x = (i: number) => pad.l + ((i + 0.5) * (W - pad.l - pad.r)) / n;
  const y = (v: number) => pad.t + ((hi - v) * (H - pad.t - pad.b)) / (hi - lo || 1);
  const half = Math.floor(n / 2);
  return (
    <svg
      viewBox={`0 0 ${W} ${H}`}
      className="w-full max-w-md"
      role="img"
      aria-label={`Peak speed of each sprint in order: ${peaks.map((p) => p.toFixed(1)).join(", ")} mph. Median of the earlier ${half}: ${earlier.toFixed(1)} mph; of the later ${half}: ${later.toFixed(1)} mph.`}
      data-testid="sprint-peaks"
    >
      {[lo, hi].map((v) => (
        <g key={v}>
          <line x1={pad.l} x2={W - pad.r} y1={y(v)} y2={y(v)} stroke="var(--border)" />
          <text x={pad.l - 6} y={y(v) + 4} textAnchor="end" fontSize={10} fill="var(--text-2)">
            {v}
          </text>
        </g>
      ))}
      <text x={pad.l - 6} y={H - 6} textAnchor="end" fontSize={10} fill="var(--text-2)">
        mph
      </text>
      <line x1={x(0) - 8} x2={x(half - 1) + 8} y1={y(earlier)} y2={y(earlier)} stroke="var(--text-2)" strokeWidth={2} strokeDasharray="4 3" />
      <line x1={x(n - half) - 8} x2={x(n - 1) + 8} y1={y(later)} y2={y(later)} stroke="var(--text)" strokeWidth={2} strokeDasharray="4 3" />
      {peaks.map((p, i) => (
        <g key={i} data-tip={`Sprint ${i + 1}: peak ${p.toFixed(1)} mph`}>
          <circle cx={x(i)} cy={y(p)} r={4.5} fill="var(--text)" stroke="var(--surface)" strokeWidth={1.5} />
          <circle cx={x(i)} cy={y(p)} r={12} fill="transparent" />
          <text x={x(i)} y={H - 8} textAnchor="middle" fontSize={10} fill="var(--text-2)">
            {i + 1}
          </text>
        </g>
      ))}
    </svg>
  );
}

function ChecksTable({ data }: { data: ObservationsResponse }) {
  return (
    <section aria-labelledby="checks-h" className="card overflow-x-auto" tabIndex={0} data-testid="checks">
      <h2 id="checks-h" className="px-4 pt-3 pb-1 text-sm font-semibold">
        What was checked
      </h2>
      <p className="px-4 text-xs muted">
        Every rule, how many athletes (or windows, for the group rule) it looked at, how many it fired for, and what it could not look at and why. An
        observation that is not listed may simply not have been checkable.
      </p>
      <table className="w-full text-sm">
        <thead className="text-xs muted">
          <tr style={{ borderBottom: "var(--border-w) solid var(--border)" }}>
            <th scope="col" className="text-left px-3 py-1.5">Rule</th>
            <th scope="col" className="text-right px-2 py-1.5">Checked</th>
            <th scope="col" className="text-right px-2 py-1.5">Fired</th>
            <th scope="col" className="text-left px-3 py-1.5">Not checked</th>
          </tr>
        </thead>
        <tbody>
          {data.checks.map((c) => {
            const r = data.rules.find((x) => x.id === c.rule);
            return (
              <tr key={c.rule} style={{ borderBottom: "1px solid var(--border)" }} data-testid="check-row" data-rule={c.rule}>
                <th scope="row" className="text-left px-3 py-1.5 font-normal">
                  {RULE_TEXT[c.rule].short} <span className="text-xs muted">({c.rule} {r?.version})</span>
                </th>
                <td className="px-2 py-1.5 num text-right">{c.checked}</td>
                <td className="px-2 py-1.5 num text-right">{c.fired}</td>
                <td className="px-3 py-1.5 text-xs">{fmtNotChecked(c.notChecked)}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </section>
  );
}
