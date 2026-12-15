"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useEffect, useMemo, useRef, useState } from "react";
import { FIELD_WIDTH_M } from "@kinetics/field";
import {
  REGION_COUNT,
  groupGrid,
  groupRegions,
  groupSpacing,
  gridLimit,
  areaQuality,
  hasArea,
  regionBox,
  regionText,
  visitedArea,
  type GridYards,
  type GroupSpacing,
  type SpatialAthleteRow,
  type SpatialMeasure,
  type SpatialResponse,
} from "@kinetics/metrics";
import { getJson } from "@/lib/api";
import { fmtTime } from "@/lib/format";
import {
  DEFAULT_QUERY,
  MAX_ROUTES,
  activeRoutes,
  windowKeyOf,
  MEASURES,
  MEASURE_TEXT,
  ROUTE_DASHES,
  ROUTE_PATTERN_NAMES,
  acrossText,
  emptyFieldExplanation,
  fmtAcc,
  fmtMeasure,
  fmtSeconds,
  fmtShare,
  fmtSqYd,
  fmtYd,
  gridExplanation,
  gridOptions,
  gridUsed,
  groupOptionValue,
  nearestText,
  groupsOf,
  hsrText,
  inGroup,
  parseGroupOptionValue,
  parseSpatialQuery,
  rangeAlongText,
  replayLinkOf,
  spatialQuery,
  windowText,
  withheldText,
  yardLineText,
  type SpatialMode,
  type SpatialQuery,
} from "@/lib/spatial-view";
import { ConceptField, Segmented, useTheme } from "../concepts/shared";
import { TeamHeader, selectStyle } from "../team/parts";
import { SpacingCharts } from "./SpacingCharts";

/*
 * P06-M02: spatial analytics for one session, one drill or a time range from the replay
 * (docs/spatial.md, docs/design/spatial.md). Heatmap, regions and routes on the approved field;
 * spacing and the team's spread over time; per-athlete coverage. Every view says how accurate the
 * positions behind it are, and the parts accuracy does not permit are not drawn.
 */

const MODE_OPTIONS: { id: SpatialMode; label: string; tip: string }[] = [
  { id: "heatmap", label: "Heatmap", tip: "Heatmap: squares shaded by the group's time or distance in them" },
  { id: "regions", label: "Regions", tip: "Regions: the field in 21 areas (end zones, 20-yard bands, hash-mark thirds) with each one's share" },
  { id: "routes", label: "Routes", tip: "Routes: the paths of up to four chosen athletes, with their accuracy as a band" },
];

export function SpatialView({ sessionId }: { sessionId: string }) {
  const [theme, setTheme] = useTheme();
  const [q, setQ] = useState<SpatialQuery | null>(null);
  const [data, setData] = useState<SpatialResponse | null>(null);
  /** The window (or range) `data` was computed for. */
  const [loadedKey, setLoadedKey] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  // The current view and theme, for reconciling the chosen routes when a window's data arrives (#38).
  const qRef = useRef<SpatialQuery | null>(null);
  const themeRef = useRef(theme);
  useEffect(() => {
    qRef.current = q;
    themeRef.current = theme;
  });
  const [busy, setBusy] = useState(false);

  // The URL holds the view (window or range, group, mode, measure, grid, routes), so a refresh or a link opens the same view.
  // Read again whenever the URL changes: the app keeps a page it has left alive, so a new link can lead back to this one.
  const search = useSearchParams().toString();
  useEffect(() => {
    const t = setTimeout(() => {
      const next = parseSpatialQuery(search);
      setQ((cur) => (cur && spatialQuery(cur, "") === spatialQuery(next, "") ? cur : next));
    }, 0);
    return () => clearTimeout(t);
  }, [search]);
  // The URL is written only on the coach's own changes (not in an effect: a page brought back alive would write its old view over a new link).
  const write = (next: SpatialQuery, t: string) => window.history.replaceState(null, "", `?${spatialQuery(next, t)}`);
  const changeTheme = (t: typeof theme) => {
    setTheme(t);
    if (q) write(q, t);
  };

  // Routes are most of a response's size, so only the chosen athletes' routes are asked for.
  const fetchKey = q ? `${q.start !== null ? `start=${q.start}&end=${q.end}` : `window=${q.window}`}&routes=${[...q.routes].sort().join(",")}` : null;
  useEffect(() => {
    if (!q || fetchKey === null) return;
    const ac = new AbortController();
    const params = new URLSearchParams(q.start !== null && q.end !== null ? { from: new Date(q.start).toISOString(), to: new Date(q.end).toISOString() } : { window: q.window });
    if (q.routes.length) params.set("routes", q.routes.join(","));
    const wk = windowKeyOf(q);
    const t = setTimeout(() => setBusy(true), 0);
    getJson<SpatialResponse>(`/v1/sessions/${encodeURIComponent(sessionId)}/spatial?${params}`, ac.signal).then(
      (d) => {
        setData(d);
        setLoadedKey(wk);
        setError(null);
        setBusy(false);
        // #38: release chosen routes that cannot be drawn in this window (no positions in it), so the URL, the
        // limit, the legend and the paths agree. Only with the data of the window still shown, never on a guess
        // while another window is loading; the URL only while this page is the one open.
        const cur = qRef.current;
        if (cur && windowKeyOf(cur) === wk) {
          const kept = activeRoutes(cur.routes, d.athletes);
          if (kept.length !== cur.routes.length) {
            const next = { ...cur, routes: kept };
            setQ(next);
            if (window.location.pathname === `/sessions/${sessionId}/spatial`) write(next, themeRef.current);
          }
        }
      },
      (e) => {
        if (ac.signal.aborted) return;
        setData(null);
        setError(
          // Audit #43: a window over the work budget is refused whole, never cut short.
          String(e).includes("422")
            ? "This window is too long to analyse at once for the athletes in it. Open the replay, choose a shorter range there, and open Spatial from the replay."
            : `The spatial analysis could not be computed (${String(e)}).`,
        );
        setBusy(false);
      },
    );
    return () => {
      clearTimeout(t);
      ac.abort();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- refetch only when the window or the routes change
  }, [sessionId, fetchKey]);

  const set = (patch: Partial<SpatialQuery>) => {
    const next = { ...(q ?? DEFAULT_QUERY), ...patch };
    setQ(next);
    write(next, theme);
  };
  const s = q ?? DEFAULT_QUERY;
  const athletes = useMemo(() => data?.athletes ?? [], [data]);
  const teams = groupsOf(athletes);
  const group = useMemo(() => athletes.filter((a) => inGroup(a, s.group)), [athletes, s.group]);
  // Athletes with any counted interval in the window, including one between two fixes either side of a short range (#42).
  const measured = useMemo(() => group.filter(hasArea), [group]);
  const grid = gridUsed(s.grid, measured);
  const spacing = useMemo(() => (data ? groupSpacing(group, data.params) : null), [data, group]);
  // Routes that can be drawn in the loaded window (#38); while another window is loading, the shown data's athletes.
  const routes = loadedKey === windowKeyOf(s) ? activeRoutes(s.routes, athletes) : s.routes.filter((id) => athletes.some((a) => a.deviceId === id));
  const toggleRoute = (id: string) =>
    set({ routes: routes.includes(id) ? routes.filter((r) => r !== id) : routes.length >= MAX_ROUTES ? routes : [...routes, id], mode: "routes" });

  return (
    <div className="concept min-h-full flex-1" data-theme={theme} data-testid="spatial-view">
      <TeamHeader title="Spatial" sub={data?.sessionName ?? "Loading session…"} synthetic={!!data?.synthetic} theme={theme} setTheme={changeTheme} />
      <div className="px-4 pb-4 flex flex-col gap-3">
        <p className="text-sm muted max-w-4xl">
          Where the athletes were, moved and ran fast, how far apart they were, and the paths they took, from the stored positions. Each view says
          how accurate those positions were; anything finer than that accuracy is not drawn. GPS outdoors gives positions to within a few metres at
          best: these are approximate places, not exact tactical positions.
        </p>
        {error && <p role="alert">{error}</p>}
        {data && q && (
          <>
            <div className="flex flex-wrap items-end gap-3" data-testid="spatial-controls">
              <label className="flex flex-col gap-1 text-sm">
                <span className="label text-xs muted">Window</span>
                <select
                  className="min-h-11 rounded-full px-3 text-sm font-semibold max-w-full"
                  style={selectStyle}
                  value={q.start !== null ? "range" : q.window}
                  onChange={(e) => set({ window: e.target.value, start: null, end: null })}
                  data-testid="spatial-window"
                  data-tip="Window: analyse the whole session or one drill"
                >
                  {q.start !== null && <option value="range">Time range from the replay</option>}
                  {data.windows.map((w) => (
                    <option key={w.id} value={w.id}>
                      {windowText(w)}
                    </option>
                  ))}
                </select>
              </label>
              <label className="flex flex-col gap-1 text-sm">
                <span className="label text-xs muted">Group</span>
                <select
                  className="min-h-11 rounded-full px-3 text-sm font-semibold max-w-full"
                  style={selectStyle}
                  value={groupOptionValue(s.group)}
                  onChange={(e) => set({ group: parseGroupOptionValue(e.target.value) })}
                  data-testid="spatial-group"
                  data-tip="Group: the athletes the heatmap, regions and spacing add up"
                >
                  <option value="">Everyone ({athletes.length})</option>
                  {teams.map((t) => (
                    <option key={t} value={groupOptionValue(t)}>
                      {t} ({athletes.filter((a) => a.team === t).length})
                    </option>
                  ))}
                </select>
              </label>
              <div className="flex flex-col gap-1">
                <span className="label text-xs muted">Show</span>
                <Segmented label="Show" options={MODE_OPTIONS} value={s.mode} onChange={(mode) => set({ mode })} />
              </div>
              {s.mode !== "routes" && (
                <div className="flex flex-col gap-1">
                  <span className="label text-xs muted">Measure</span>
                  <Segmented label="Measure" options={MEASURES.map((m) => ({ id: m, label: MEASURE_TEXT[m].label, tip: MEASURE_TEXT[m].tip }))} value={s.measure} onChange={(measure) => set({ measure })} />
                </div>
              )}
              {s.mode === "heatmap" && (
                <div className="flex flex-col gap-1">
                  <span className="label text-xs muted">Squares</span>
                  <Segmented label="Squares" options={gridOptions(measured)} value={`${grid}`} onChange={(g) => set({ grid: Number(g) as GridYards })} />
                </div>
              )}
            </div>

            <p className="text-xs muted" aria-live="polite" data-testid="spatial-summary">
              {windowText(data.window)} · {fmtTime(data.window.from)} to {data.window.open ? "now" : fmtTime(data.window.to)} ({fmtSeconds((Date.parse(data.window.to) - Date.parse(data.window.from)) / 1000)}) ·{" "}
              {measured.length} of {group.length} athletes with covered time · computed {fmtTime(data.computedAt)} · spatial {data.version}
              {busy ? " · updating…" : ""}
              {data.truncated ? " · TOO MUCH DATA: the newest samples were left out" : ""}
            </p>

            <section className="card p-3 flex flex-col gap-2" aria-labelledby="sp-field">
              <h2 id="sp-field" className="sr-only">
                Field
              </h2>
              <FieldView data={data} group={measured} grid={grid} measure={s.measure} mode={s.mode} routes={routes} />
              <FieldNote data={data} group={measured} grid={grid} measure={s.measure} mode={s.mode} routes={routes} />
            </section>

            {s.mode === "regions" && <RegionsTable group={measured} measure={s.measure} />}

            <SpacingCard data={data} spacing={spacing} />

            <AthletesTable data={data} group={group} grid={grid} spacing={spacing} routes={routes} toggleRoute={toggleRoute} />

            <Limits data={data} />
          </>
        )}
      </div>
      <nav aria-label="Other views" className="flex flex-wrap gap-2 px-4 pb-4 text-sm">
        {data && (
          <Link
            href={replayLinkOf(sessionId, data.window, routes, theme)}
            className="min-h-11 inline-flex items-center px-3 rounded-full no-underline font-semibold"
            style={{ color: "var(--text)" }}
            data-tip="Replay: play back this window on the field, with the drawn routes' athletes isolated and charted"
            data-testid="spatial-replay-link"
          >
            Replay
          </Link>
        )}
        <Link href={`/sessions/${sessionId}/metrics?theme=${theme}`} className="min-h-11 inline-flex items-center px-3 rounded-full no-underline" style={{ color: "var(--text-2)" }} data-tip="Metrics: every athlete's values for this session, one row per athlete">
          Metrics per athlete
        </Link>
        <Link href={`/sessions/${sessionId}/team?theme=${theme}`} className="min-h-11 inline-flex items-center px-3 rounded-full no-underline" style={{ color: "var(--text-2)" }} data-tip="Team report: group medians, participation and drill intensity for this session">
          Team report
        </Link>
        <Link href={`/sessions/${sessionId}?theme=${theme}`} className="min-h-11 inline-flex items-center px-3 rounded-full no-underline" style={{ color: "var(--text-2)" }} data-tip="Live view: go back to the live field for this session">
          Live view
        </Link>
      </nav>
    </div>
  );
}

// ---------------------------------------------------------------------------------------------
// Field

const label = { fontFamily: "IBM Plex Mono, ui-monospace, monospace", fontWeight: 700, fill: "var(--r-num)", stroke: "var(--r-surround)", paintOrder: "stroke" as const };

function FieldView(p: { data: SpatialResponse; group: SpatialAthleteRow[]; grid: GridYards; measure: SpatialMeasure; mode: SpatialMode; routes: string[] }) {
  const g = useMemo(() => groupGrid(p.group, p.grid, p.measure), [p.group, p.grid, p.measure]);
  const r = useMemo(() => groupRegions(p.group, p.measure), [p.group, p.measure]);
  const routeAthletes = p.routes.map((id) => p.data.athletes.find((a) => a.deviceId === id)).filter((a): a is SpatialAthleteRow => !!a);
  const m = MEASURE_TEXT[p.measure].short;
  const summary =
    p.mode === "routes"
      ? routeAthletes.length
        ? `Field with the routes of ${routeAthletes.map((a) => `#${a.marker}`).join(", ")}.`
        : "Field. No routes chosen: choose up to four athletes in the table below."
      : p.mode === "regions"
        ? `Field divided into 21 regions, each with its share of the group's ${m}. The regions table below has the values.`
        : `Heatmap of the group's ${m} in ${p.grid}-yard squares: lighter squares had more. The regions view and the tables give the values.`;
  return (
    <div data-testid="spatial-field" data-mode={p.mode} data-grid={p.grid}>
      <ConceptField tone="rich" label={summary} className="sm:min-h-[220px]">
        {p.mode === "heatmap" && g.max > 0 && (
          <g data-testid="heat" aria-hidden>
            {g.values.map((v, i) => {
              if (v <= 0) return null;
              const col = i % g.grid.cols;
              const row = Math.floor(i / g.grid.cols);
              const x = col * g.grid.cellM;
              const y = row * g.grid.cellM;
              const h = Math.min(g.grid.cellM, FIELD_WIDTH_M - y);
              const share = v / g.total;
              const fs = Math.min(1.6 + p.grid / 10, h * 0.4);
              return (
                <g key={i} data-testid="heat-cell" data-share={share.toFixed(4)}>
                  <rect x={x} y={y} width={g.grid.cellM} height={h} fill="var(--r-cover)" fillOpacity={0.1 + 0.62 * (v / g.max)} />
                  {share >= (p.grid === 5 ? 0.02 : 0.01) && (
                    <text x={x + g.grid.cellM / 2} y={y + h / 2 + fs * 0.35} fontSize={fs} textAnchor="middle" strokeWidth={fs * 0.3} {...label}>
                      {Math.round(share * 100)}%
                    </text>
                  )}
                </g>
              );
            })}
          </g>
        )}
        {p.mode === "regions" && r.total > 0 && (
          <g data-testid="regions" aria-hidden>
            {Array.from({ length: REGION_COUNT }, (_, i) => {
              const b = regionBox(i);
              const v = r.values[i]!;
              const max = Math.max(...r.values);
              return (
                <g key={i} data-testid="region" data-share={(v / r.total).toFixed(4)}>
                  <rect x={b.x} y={b.y} width={b.w} height={b.h} fill="var(--r-cover)" fillOpacity={v > 0 ? 0.08 + 0.55 * (v / max) : 0} stroke="var(--r-line)" strokeWidth={0.3} strokeDasharray="1.2 0.8" />
                  {v > 0 && (
                    <text x={b.x + b.w / 2} y={b.y + b.h * 0.38 + 1} fontSize={2.6} textAnchor="middle" strokeWidth={0.8} {...label}>
                      {fmtShare(v, r.total)}
                    </text>
                  )}
                </g>
              );
            })}
          </g>
        )}
        {p.mode === "routes" && (
          <g data-testid="routes" aria-hidden>
            {routeAthletes.map((a, i) => (
              <Route key={a.deviceId} a={a} i={i} />
            ))}
          </g>
        )}
      </ConceptField>
    </div>
  );
}

/** One athlete's route: an accuracy band as wide as the typical reported accuracy, the path in its line pattern, start ○, end ■ and a label. */
function Route({ a, i }: { a: SpatialAthleteRow; i: number }) {
  const runs = a.route.filter((r) => r.length >= 2);
  if (!runs.length) return null;
  const d = runs.map((r) => `M ${r.slice(0, 2).join(" ")} ${r.length > 2 ? "L " + r.slice(2).join(" ") : ""}`).join(" ");
  const first = runs[0]!;
  const last = runs[runs.length - 1]!;
  const ex = last[last.length - 2]!;
  const ey = last[last.length - 1]!;
  const band = (a.quality.medianHAccM ?? 0) * 2;
  return (
    <g data-testid="route" data-device={a.deviceId} data-runs={runs.length}>
      {band > 0 && <path d={d} fill="none" stroke="var(--r-cover)" strokeOpacity={0.1} strokeWidth={band} strokeLinecap="round" strokeLinejoin="round" data-testid="route-band" />}
      <path d={d} fill="none" stroke="var(--r-surround)" strokeOpacity={0.7} strokeWidth={0.55} strokeLinejoin="round" strokeLinecap="round" />
      <path d={d} fill="none" stroke="var(--r-line)" strokeWidth={0.25} strokeDasharray={ROUTE_DASHES[i]} strokeLinejoin="round" />
      <circle cx={first[0]} cy={first[1]} r={0.9} fill="var(--r-surround)" stroke="var(--r-line)" strokeWidth={0.35} />
      <rect x={ex - 0.85} y={ey - 0.85} width={1.7} height={1.7} fill="var(--r-line)" stroke="var(--r-surround)" strokeWidth={0.3} />
      <text x={ex + 1.4} y={ey - 1.1} fontSize={2.2} strokeWidth={0.7} {...label}>
        #{a.marker}
      </text>
    </g>
  );
}

function FieldNote(p: { data: SpatialResponse; group: SpatialAthleteRow[]; grid: GridYards; measure: SpatialMeasure; mode: SpatialMode; routes: string[] }) {
  const g = groupGrid(p.group, p.grid, p.measure);
  const lim = gridLimit(p.group);
  const m = MEASURE_TEXT[p.measure];
  const box = "text-xs flex flex-col gap-1";
  if (p.group.length === 0) return <p className="text-sm muted" data-testid="field-note">No athlete in this group has covered time (positions within the gap rule) in this window.</p>;
  if (p.mode === "routes") {
    const chosen = p.routes.map((id) => p.data.athletes.find((a) => a.deviceId === id)!).filter(Boolean);
    return (
      <div className={box} data-testid="field-note">
        {chosen.length ? (
          <ul className="flex flex-wrap gap-x-5 gap-y-1" aria-label="Route legend" data-testid="route-legend">
            {chosen.map((a, i) => (
              <li key={a.deviceId} className="inline-flex items-center gap-2">
                <svg width={28} height={8} aria-hidden="true">
                  <line x1={1} x2={27} y1={4} y2={4} stroke="var(--text)" strokeWidth={2} strokeDasharray={ROUTE_DASHES[i]!.split(" ").map((v) => Number(v) * 3).join(" ")} />
                </svg>
                <span className="num font-semibold">#{a.marker}</span> {a.athleteLabel}{" "}
                <span className="muted">
                  ({ROUTE_PATTERN_NAMES[i]}; band ± {fmtAcc(a.quality.medianHAccM)}
                  {a.route.length > 1 ? `; ${a.route.length - 1} gap${a.route.length > 2 ? "s" : ""} left open` : ""})
                </span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="muted">Choose up to four athletes under “Route” in the athletes table to draw their paths.</p>
        )}
        <p className="muted">
          ○ start, ■ end. The pale band around each path is as wide as that athlete’s typical reported accuracy: the true path lies somewhere in it,
          most of the time. Over a long window paths pile up: choose a drill, or a time range in the replay. Where data is missing the path stops and starts again; nothing is drawn across a gap. Paths keep every stored position to
          within {Math.round(p.data.params.routeToleranceM * 100)} cm.
        </p>
      </div>
    );
  }
  if (g.total === 0) {
    const exp = emptyFieldExplanation(p.group, p.measure, p.data.params);
    return (
      <div className={box} data-testid="field-note">
        <p className="text-sm muted">{exp.message}</p>
        {exp.showGridRule && <p className="muted">{gridExplanation(p.group)}</p>}
      </div>
    );
  }
  const top = g.values.indexOf(g.max);
  return (
    <div className={box} data-testid="field-note">
      {p.mode === "heatmap" && (
        <p>
          <b>{m.label}</b> of the {g.athletes} athlete{g.athletes === 1 ? "" : "s"} who were on the field
          {p.group.length > g.athletes ? ` (${p.group.length - g.athletes} other${p.group.length - g.athletes === 1 ? "" : "s"} stayed off it)` : ""}: {fmtMeasure(p.measure, g.total)} on the field, in {g.visited} of {g.grid.cols * g.grid.rows} squares of {p.grid} yd. Most:{" "}
          {fmtShare(g.max, g.total)} in the square {squareText(top, p.grid)}. Lighter = more; the share of the total is written in squares with{" "}
          {p.grid === 5 ? "2" : "1"}% or more.
        </p>
      )}
      {p.mode === "regions" && <p>{m.label} of the group per region; the share of the total is written in each. The table below has the values.</p>}
      <p className="muted" data-testid="grid-note">
        {gridExplanation(p.group)}
        {lim.finest > 5 && p.mode === "heatmap" ? " Choose a group measured with more accurate devices for finer squares." : ""}
        {p.measure !== "time" ? ` Distance is from device speed (or speed from positions), placed where it happened, so it may be a little lower than the metrics distance when positions were missing.` : ""}
        {p.measure === "hsr" ? ` High-speed: at or above ${hsrText(p.data.params)}.` : ""}
      </p>
    </div>
  );
}

function squareText(i: number, grid: GridYards): string {
  const cols = 24 / (grid / 5);
  const col = i % cols;
  const row = Math.floor(i / cols);
  const x0 = col * grid - 10;
  const yl = (x: number) => (x <= 0 ? "goal line" : x >= 100 ? "goal line" : x <= 50 ? `left ${x}` : `right ${100 - x}`);
  const along = x0 + grid <= 0 ? "in the left end zone" : x0 >= 100 ? "in the right end zone" : `between the ${yl(Math.max(0, x0))} and ${yl(Math.min(100, x0 + grid))}`;
  return `${along}, ${row * grid}–${Math.min(53, (row + 1) * grid)} yd from the far sideline`;
}

// ---------------------------------------------------------------------------------------------
// Regions table

function RegionsTable({ group, measure }: { group: SpatialAthleteRow[]; measure: SpatialMeasure }) {
  const t = groupRegions(group, "time");
  const d = groupRegions(group, "distance");
  const h = groupRegions(group, "hsr");
  const shown = Array.from({ length: REGION_COUNT }, (_, i) => i).filter((i) => t.values[i]! > 0);
  const share = measure === "time" ? t : measure === "distance" ? d : h;
  return (
    <div className="card">
      <div className="overflow-x-auto" tabIndex={0} role="region" aria-labelledby="sp-regions">
        <table className="w-full text-sm" data-testid="regions-table">
          <caption id="sp-regions" className="text-left px-3 pt-2 pb-1 text-sm font-semibold">
            Regions <span className="font-normal muted text-xs">· the group’s totals in each region it used; share of the {MEASURE_TEXT[measure].short}</span>
          </caption>
          <thead className="text-xs muted">
            <tr style={{ borderBottom: "var(--border-w) solid var(--border)" }}>
              <th scope="col" className="text-left px-3 py-1.5">Region</th>
              <th scope="col" className="text-right px-2 py-1.5">Share</th>
              <th scope="col" className="text-right px-2 py-1.5">Time, min:s</th>
              <th scope="col" className="text-right px-2 py-1.5">Distance, yd</th>
              <th scope="col" className="text-right px-3 py-1.5">High-speed, yd</th>
            </tr>
          </thead>
          <tbody>
            {shown.map((i) => (
              <tr key={i} style={{ borderBottom: "1px solid var(--border)" }} data-testid="region-row">
                <th scope="row" className="text-left px-3 py-1.5 font-normal">{regionText(i)}</th>
                <td className="px-2 py-1.5 num text-right whitespace-nowrap">{fmtShare(share.values[i]!, share.total)}</td>
                <td className="px-2 py-1.5 num text-right whitespace-nowrap">{fmtSeconds(t.values[i]!)}</td>
                <td className="px-2 py-1.5 num text-right whitespace-nowrap">{fmtMeasure("distance", d.values[i]!).replace(" yd", "")}</td>
                <td className="px-3 py-1.5 num text-right">{fmtMeasure("hsr", h.values[i]!).replace(" yd", "")}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------------------------
// Spacing

function SpacingCard({ data, spacing }: { data: SpatialResponse; spacing: GroupSpacing | null }) {
  if (!spacing) return null;
  const rows: { key: keyof NonNullable<GroupSpacing["summary"]>; label: string; fmt: (v: number) => string; tip: string }[] = [
    { key: "widthM", label: "Width (across the field)", fmt: (v) => fmtYd(v), tip: "from the athlete nearest the far sideline to the one nearest the near sideline" },
    { key: "depthM", label: "Depth (along the field)", fmt: (v) => fmtYd(v), tip: "from the athlete nearest the left end line to the one nearest the right" },
    { key: "hullAreaM2", label: "Area of the outline", fmt: (v) => fmtSqYd(v), tip: "inside a line around the group" },
    { key: "nearestM", label: `${nearestText(spacing.nearestOf).label} (median)`, fmt: (v) => fmtYd(v, 1), tip: nearestText(spacing.nearestOf).tip },
    { key: "centroidX", label: "Centre along the field", fmt: (v) => yardLineText(v), tip: "the mean position of the group, as a yard line" },
    { key: "centroidY", label: "Centre across the field", fmt: (v) => acrossText(v), tip: "the mean position of the group, across" },
  ];
  return (
    <section className="card p-3 flex flex-col gap-2" aria-labelledby="sp-spacing" data-testid="spacing-card">
      <h2 id="sp-spacing" className="text-sm font-semibold">
        Spacing and spread of the group over time
      </h2>
      {spacing.withheld ? (
        <p className="text-sm" data-testid="spacing-withheld" data-reason={spacing.withheld}>
          {withheldText(spacing.withheld, data.params, spacing.worstHAccM)}
        </p>
      ) : !spacing.summary ? (
        <p className="text-sm" data-testid="spacing-withheld" data-reason="no_steps">
          No moment in this window had at least {spacing.minAthletes} of the {spacing.groupSize} athletes on the field at once.
        </p>
      ) : (
        <>
          <p className="text-xs muted">
            One snapshot per second: each athlete’s stored position nearest that second (within half a second; nothing is interpolated). A snapshot
            counts when at least {spacing.minAthletes} of the {spacing.groupSize} athletes are on the field; {spacing.stepsUsed} of {spacing.steps.length} counted.
            Distances between two athletes can be off by up to about {fmtYd(spacing.uncertaintyM, 1)} ({fmtAcc(spacing.uncertaintyM)}), the sum of the two worst typical accuracies of the positions these snapshots use.
          </p>
          <SpacingCharts data={data} spacing={spacing} />
          <div className="overflow-x-auto" tabIndex={0} role="region" aria-label="Spacing summary">
            <table className="w-full text-sm" data-testid="spacing-table">
              <caption className="text-left px-1 pt-1 pb-1 text-xs muted">Over the counted snapshots: the middle value, and the range of the middle 80 %.</caption>
              <thead className="text-xs muted">
                <tr style={{ borderBottom: "var(--border-w) solid var(--border)" }}>
                  <th scope="col" className="text-left px-2 py-1.5">Measure</th>
                  <th scope="col" className="text-right px-2 py-1.5">Median</th>
                  <th scope="col" className="text-right px-2 py-1.5">10th to 90th percentile</th>
                  <th scope="col" className="text-left px-2 py-1.5">What it is</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => {
                  const v = spacing.summary![r.key];
                  return (
                    <tr key={r.key} style={{ borderBottom: "1px solid var(--border)" }} data-testid="spacing-row" data-key={r.key}>
                      <th scope="row" className="text-left px-2 py-1.5 font-semibold">{r.label}</th>
                      <td className="px-2 py-1.5 num text-right whitespace-nowrap">{r.fmt(v.median)}</td>
                      <td className="px-2 py-1.5 num text-right whitespace-nowrap">
                        {r.fmt(v.p10)} to {r.fmt(v.p90)}
                      </td>
                      <td className="px-2 py-1.5 text-xs muted">{r.tip}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </>
      )}
    </section>
  );
}

// ---------------------------------------------------------------------------------------------
// Athletes

function AthletesTable(p: {
  data: SpatialResponse;
  group: SpatialAthleteRow[];
  grid: GridYards;
  spacing: GroupSpacing | null;
  routes: string[];
  toggleRoute: (id: string) => void;
}) {
  const full = p.routes.length >= MAX_ROUTES;
  return (
    <div className="card">
      <div className="overflow-x-auto" tabIndex={0} role="region" aria-labelledby="sp-athletes">
        <table className="w-full text-sm" data-testid="spatial-athletes">
          <caption id="sp-athletes" className="text-left px-3 pt-2 pb-1 text-sm font-semibold">
            Athletes <span className="font-normal muted text-xs">· in roster order; on-field values only. Area visited counts {p.grid}-yard squares with any time in them.</span>
          </caption>
          <thead className="text-xs muted">
            <tr style={{ borderBottom: "var(--border-w) solid var(--border)" }}>
              <th scope="col" className="text-left px-3 py-1.5">Athlete</th>
              <th scope="col" className="text-left px-2 py-1.5">Route</th>
              <th scope="col" className="text-right px-2 py-1.5">On field</th>
              <th scope="col" className="text-right px-2 py-1.5">Off field</th>
              <th scope="col" className="text-right px-2 py-1.5">Distance</th>
              <th scope="col" className="text-right px-2 py-1.5">High-speed</th>
              <th scope="col" className="text-right px-2 py-1.5">Area visited</th>
              <th scope="col" className="text-left px-2 py-1.5">Mostly along (middle 80 %)</th>
              <th scope="col" className="text-right px-2 py-1.5" data-testid="athlete-nearest-head">{nearestText(p.spacing?.nearestOf ?? "athlete").label}</th>
              <th scope="col" className="text-left px-3 py-1.5">Accuracy</th>
            </tr>
          </thead>
          <tbody>
            {p.group.map((a) => {
              const on = p.routes.includes(a.deviceId);
              const area = visitedArea(a.cells, p.grid);
              const near = p.spacing?.nearestByAthlete[a.deviceId];
              // No counted interval: nothing to show. No stored position inside the window: no route or snapshot (#42).
              const none = !hasArea(a);
              const noPositions = a.quality.positions === 0;
              const acc = areaQuality(a).quality.medianHAccM;
              return (
                <tr key={a.deviceId} style={{ borderBottom: "1px solid var(--border)" }} data-testid="spatial-athlete" data-device={a.deviceId}>
                  <th scope="row" className="text-left px-3 py-1.5 font-semibold whitespace-nowrap">
                    <span className="num">#{a.marker}</span> {a.athleteLabel}
                    <span className="font-normal muted text-xs"> {[a.team, a.playingPosition].filter(Boolean).join(" · ")}</span>
                  </th>
                  <td className="px-2 py-1">
                    <button
                      type="button"
                      aria-pressed={on}
                      disabled={!on && (none || noPositions || full)}
                      onClick={() => p.toggleRoute(a.deviceId)}
                      className="min-h-11 min-w-11 rounded-full px-3 text-xs font-semibold disabled:opacity-50"
                      style={{ border: "var(--border-w) solid var(--border)", background: on ? "var(--accent)" : "transparent", color: on ? "var(--on-accent)" : "var(--text)" }}
                      data-testid="route-toggle"
                      data-tip={on ? "Route: stop drawing this athlete's path" : none || noPositions ? "Route: no stored position inside this window" : full ? "Route: four paths are drawn already; remove one first" : "Route: draw this athlete's path on the field"}
                    >
                      {on ? "✓ Shown" : "Show"}
                    </button>
                  </td>
                  {none ? (
                    <td className="px-2 py-1.5 text-xs muted" colSpan={7}>
                      No position in this window{a.quality.lowAccuracy ? ` (${a.quality.lowAccuracy} left out: accuracy worse than ${p.data.params.maxAccuracyM} m)` : ""}.
                    </td>
                  ) : (
                    <>
                      <td className="px-2 py-1.5 num text-right whitespace-nowrap">{fmtSeconds(a.onFieldS)}</td>
                      <td className="px-2 py-1.5 num text-right whitespace-nowrap">{fmtSeconds(a.offFieldS)}</td>
                      <td className="px-2 py-1.5 num text-right whitespace-nowrap">{a.distanceM === null ? "—" : fmtYd(a.distanceM)}</td>
                      <td className="px-2 py-1.5 num text-right whitespace-nowrap">{a.hsrM === null ? "—" : fmtYd(a.hsrM)}</td>
                      <td className="px-2 py-1.5 num text-right whitespace-nowrap">
                        {area.squares} · {fmtSqYd(area.areaM2)}
                      </td>
                      <td className="px-2 py-1.5 text-xs whitespace-nowrap">{rangeAlongText(a.rangeX)}</td>
                      <td className="px-2 py-1.5 num text-right whitespace-nowrap">{near === undefined ? "—" : fmtYd(near, 1)}</td>
                    </>
                  )}
                  <td className="px-3 py-1.5 text-xs whitespace-nowrap">
                    {fmtAcc(acc)}
                    {a.quality.lowAccuracy ? ` · ${a.quality.lowAccuracy} left out` : ""}
                    {!none && <span data-testid="athlete-covered">{` · covered ${fmtSeconds(a.quality.coveredS)} from ${a.quality.positions} position${a.quality.positions === 1 ? "" : "s"} in the window${noPositions ? " (and the fixes either side of it)" : ""}`}</span>}
                    {a.quality.positionCoverage < 0.9 && !none ? ` · positions for ${Math.round(a.quality.positionCoverage * 100)}% of the window` : ""}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function Limits({ data }: { data: SpatialResponse }) {
  return (
    <details className="card p-3 text-sm" data-testid="spatial-limits">
      <summary className="min-h-11 flex items-center font-semibold cursor-pointer">What these views can and cannot tell you</summary>
      <ul className="list-disc pl-5 flex flex-col gap-1 text-xs mt-1">
        <li>Positions come from the athletes’ devices. Consumer GPS is typically good to a few metres outdoors and can drift; it does not work reliably indoors. Values from different kinds of device are not directly comparable.</li>
        <li>Positions reported with an accuracy worse than {data.params.maxAccuracyM} m are left out (and counted in the athletes table). Gaps are left open: no time, distance or path is invented for them.</li>
        <li>Each stretch between two stored positions counts for the square and region of where the athlete was halfway through the part inside the window (on the straight line between the two positions); a short window between two positions still gets that stretch. A square narrower than the accuracy would mostly show where the error put an athlete, so finer squares are not offered.</li>
        <li>Spacing measures distances between athletes, which carry both athletes’ errors. It is not shown when an athlete’s typical accuracy is worse than {data.params.spacingMaxAccuracyM} m or unknown.</li>
        <li>Nothing here recognises formations, plays or assignments, and nothing judges whether a position was right. Opponents, the ball and anyone without a device are not in the data.</li>
        {data.synthetic && <li>This session is synthetic: the positions come from the simulator, not from real athletes.</li>}
      </ul>
    </details>
  );
}
