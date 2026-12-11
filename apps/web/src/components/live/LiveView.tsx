"use client";

import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { fmtTime } from "@/lib/format";
import { attentionOf } from "@/lib/live-state";
import {
  MAX_COMPARE,
  NO_FILTER,
  filterText,
  fmtElapsed,
  isFiltering,
  matchesFilter,
  positionsOf,
  teamsOf,
  toggleCompare,
  type GroupFilter,
} from "@/lib/live-view";
import { useLiveSession } from "@/lib/use-live-session";
import { EndSessionButton } from "../EndSessionButton";
import { HrDisclaimer, showsSimulatedHr } from "../HrProvenance";
import { SyntheticChip } from "../SyntheticChip";
import { ATTENTION, Segmented, THEMES, attentionText, historyEnd, useTheme } from "../concepts/shared";
import { LiveField, type Accuracy, type Labels, type Trails } from "./LiveField";
import { Compare, Detail, Roster } from "./Panels";
import { DrillChip, SessionLog } from "./SessionLog";

/*
 * P04-M01 — the production live coaching view. It builds the approved P02-M03
 * design (docs/design/live-session.md) and adds what P04-M01 requires: team
 * membership, movement direction, accuracy for everyone, drill information,
 * group filters, comparison and event marking (docs/design/live-coaching.md).
 */

export function LiveView({ sessionId }: { sessionId: string }) {
  const live = useLiveSession(sessionId);
  const [theme, setTheme] = useTheme();
  const { session, list, now, history, events, endedAt, socket } = live;
  const [sel, setSel] = useState<string | null>(null);
  const [trails, setTrails] = useState<Trails>("off");
  const [labels, setLabels] = useState<Labels>("number");
  const [accuracy, setAccuracy] = useState<Accuracy>("selected");
  const [filter, setFilter] = useState<GroupFilter>(NO_FILTER);
  const [compare, setCompare] = useState<string[]>([]);
  const [markRequest, setMarkRequest] = useState(0);

  const end = historyEnd(history);
  const teams = useMemo(() => teamsOf(list), [list]);
  const positions = useMemo(() => positionsOf(list), [list]);
  const shown = list.filter((d) => matchesFilter(d, filter));
  const attention = list.filter((d) => attentionOf(d) !== null);
  const selected = list.find((d) => d.deviceId === sel) ?? null;
  const toggle = (id: string) => setSel((s) => (s === id ? null : id));
  const markerOf = (id: string) => list.find((d) => d.deviceId === id)?.marker ?? null;
  const started = session ? Date.parse(session.startedAt) : null;

  useEffect(() => {
    const k = (e: globalThis.KeyboardEvent) => e.key === "Escape" && setSel(null);
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, []);

  return (
    <div className="concept min-h-full flex-1" data-theme={theme} data-testid="live-view">
      <header className="flex flex-wrap items-center gap-x-3 gap-y-2 px-4 pt-2.5 pb-2">
        <Link href="/" className="font-bold text-[17px] no-underline" style={{ color: "var(--text)" }}>Kinetics</Link>
        <h1 className="text-[17px] font-semibold truncate max-w-[220px]" title={session?.name}>{session?.name ?? "Loading session…"}</h1>
        {session?.synthetic && <SyntheticChip label="SYNTHETIC DATA" />}
        {session && !session.synthetic && <SyntheticChip label="DEVELOPER TEST · REAL LOCATION" />}
        <span className="num text-sm font-semibold" data-testid="session-clock">
          {endedAt ? (
            <span className="muted">ENDED {fmtTime(endedAt)}</span>
          ) : started !== null ? (
            <><span style={{ color: "var(--up)" }}>● LIVE</span> {fmtElapsed(now - started)}</>
          ) : null}
        </span>
        <DrillChip events={events} dataTime={end} />
        <span className="flex-1" />
        <span className="num text-sm muted" aria-live="polite" data-testid="socket-state">
          {endedAt ? "ended" : socket === "open" ? "connected" : socket === "connecting" ? "connecting…" : "disconnected, retrying"}
        </span>
        <Segmented label="Theme" options={THEMES} value={theme} onChange={setTheme} />
        {endedAt && (
          <Link href={`/sessions/${sessionId}/replay`} className="min-h-11 inline-flex items-center rounded-full px-4 font-semibold no-underline" style={{ background: "var(--text)", color: "var(--page)" }}>
            Replay
          </Link>
        )}
      </header>
      {showsSimulatedHr(session?.synthetic, list) && <div className="px-4 pb-1"><HrDisclaimer /></div>}

      {live.error ? (
        <p role="alert" className="px-4">{live.error}</p>
      ) : list.length === 0 ? (
        <p className="card mx-4 p-4">
          Waiting for devices. Connect the phantom squad with <code className="num">docker compose run --rm simulator --session {sessionId}</code>, or start a
          run in the <Link href="/lab">Simulation Lab</Link>.
        </p>
      ) : (
        <div className="grid gap-3 px-4 pb-3 lg:grid-cols-[minmax(0,1fr)_340px] xl:grid-cols-[minmax(0,1fr)_380px] items-start">
          <div className="flex flex-col gap-2 min-w-0">
            <section aria-label="Needs attention" className="card px-3 py-1.5 flex items-center gap-2 min-h-12 overflow-x-auto" data-testid="attention-strip">
              {attention.length === 0 ? (
                <span className="text-sm" style={{ color: "var(--up)" }}>✓ All {list.length} athletes live with a position fix.</span>
              ) : (
                <>
                  <b className="text-sm whitespace-nowrap" style={{ color: "var(--attn)" }}>! Needs attention · {attention.length}</b>
                  {attention.map((d) => (
                    <button
                      key={d.deviceId}
                      type="button"
                      aria-pressed={sel === d.deviceId}
                      onClick={() => toggle(d.deviceId)}
                      className="min-h-9 rounded-full px-3 text-sm font-semibold num whitespace-nowrap"
                      style={{ background: "var(--warn-bg)", color: "var(--warn-fg)", outline: sel === d.deviceId ? "3px solid var(--sel)" : undefined }}
                    >
                      {ATTENTION[attentionOf(d)!].glyph} #{d.marker} {attentionText(d, now)}
                    </button>
                  ))}
                </>
              )}
            </section>

            <LiveField
              list={list}
              history={history}
              end={end}
              now={now}
              sel={sel}
              onSelect={toggle}
              trails={trails}
              labels={labels}
              accuracy={accuracy}
              inFilter={(d) => matchesFilter(d, filter)}
              teams={teams}
              calibration={session?.field ?? null}
            />

            <div className="flex flex-wrap items-center gap-2" aria-label="Field view" role="group">
              <Segmented label="Trails" options={[{ id: "off", label: "No trails" }, { id: "on", label: "Trails 10 s" }]} value={trails} onChange={setTrails} />
              <Segmented label="Marker labels" options={[{ id: "number", label: "Numbers" }, { id: "speed", label: "+ Speed" }]} value={labels} onChange={setLabels} />
              <Segmented label="Accuracy rings" options={[{ id: "selected", label: "Accuracy: selected" }, { id: "all", label: "Accuracy: all" }]} value={accuracy} onChange={setAccuracy} />
            </div>
            <div className="flex flex-wrap items-center gap-2" aria-label="Group filter" role="group" data-testid="group-filter">
              <span className="text-sm font-semibold">Show</span>
              {teams.length > 0 && (
                <Segmented
                  label="Team"
                  options={[{ id: "all", label: "All teams" }, ...teams.map((t) => ({ id: t, label: t }))]}
                  value={filter.team}
                  onChange={(team) => setFilter((f) => ({ ...f, team }))}
                />
              )}
              {positions.length > 0 && (
                <label className="inline-flex items-center gap-2 text-sm">
                  Position
                  <select
                    className="min-h-9 rounded-full px-3 font-semibold"
                    style={{ background: "var(--subtle)", border: "var(--border-w) solid var(--border)", color: "var(--text)" }}
                    value={filter.position}
                    onChange={(e) => setFilter((f) => ({ ...f, position: e.target.value }))}
                  >
                    <option value="all">All positions</option>
                    {positions.map((p) => (
                      <option key={p} value={p}>{p}</option>
                    ))}
                  </select>
                </label>
              )}
              <Segmented
                label="Attention"
                options={[{ id: "everyone", label: "Everyone" }, { id: "attention", label: "Needs attention" }]}
                value={filter.attentionOnly ? "attention" : "everyone"}
                onChange={(v) => setFilter((f) => ({ ...f, attentionOnly: v === "attention" }))}
              />
            </div>

            <Detail
              d={selected}
              now={now}
              history={selected ? (history[selected.deviceId] ?? []) : []}
              end={end}
              teams={teams}
              calibration={session?.field ?? null}
              compared={selected !== null && compare.includes(selected.deviceId)}
              compareFull={compare.length >= MAX_COMPARE}
              onCompare={() => selected && setCompare((c) => toggleCompare(c, selected.deviceId))}
              onMark={() => setMarkRequest((n) => n + 1)}
              canMark={!endedAt}
              onClose={() => setSel(null)}
            />
            <Compare ids={compare} list={list} history={history} end={end} now={now} teams={teams} onRemove={(id) => setCompare((c) => c.filter((x) => x !== id))} onClear={() => setCompare([])} />
            <SessionLog
              sessionId={sessionId}
              events={events}
              ended={endedAt !== null}
              dataTime={end}
              selected={selected}
              markerOf={markerOf}
              markRequest={markRequest}
              endControl={session && !endedAt ? <EndSessionButton sessionId={sessionId} /> : null}
            />
          </div>

          <Roster
            list={shown}
            total={list.length}
            filterText={isFiltering(filter) ? filterText(filter) : null}
            onClearFilter={() => setFilter(NO_FILTER)}
            history={history}
            end={end}
            now={now}
            sel={sel}
            setSel={setSel}
            teams={teams}
            compare={compare}
          />
        </div>
      )}
      <nav aria-label="Other views" className="flex flex-wrap gap-2 px-4 pb-4 text-sm">
        <Link href={`/sessions/${sessionId}/replay`} className="min-h-9 inline-flex items-center px-3 rounded-full no-underline" style={{ color: "var(--text-2)" }}>Replay (stored data)</Link>
        <Link href={`/sessions/${sessionId}/data`} className="min-h-9 inline-flex items-center px-3 rounded-full no-underline" style={{ color: "var(--text-2)" }}>Device data table</Link>
        <Link href={`/concepts/${sessionId}/live?theme=${theme}`} className="min-h-9 inline-flex items-center px-3 rounded-full no-underline" style={{ color: "var(--text-2)" }}>Design previews</Link>
      </nav>
    </div>
  );
}
