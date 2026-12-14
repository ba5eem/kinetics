"use client";

import { useRef, type KeyboardEvent, type ReactNode } from "react";
import type { FieldCalibration } from "@kinetics/field";
import { DASH, fmtAccuracy, fmtAge } from "@/lib/format";
import { receivedRateHz } from "@/lib/field-layout";
import { attentionOf, type DeviceView, type HistoryPoint } from "@/lib/live-state";
import { MAX_COMPARE, MIN_DIRECTION_SPEED_MPS, compassText, directionOf, teamStyle } from "@/lib/live-view";
import { HrTag } from "../HrProvenance";
import { ATTENTION, Sparkline, ageOf, attentionText, speedText } from "../concepts/shared";
import { TeamSwatch } from "./LiveField";

/* P04-M01: the athlete detail (inspection), comparison and roster of the production live view. */

const SPEED_MAX = 8; // m/s, ≈ 18 mph: the shared speed scale (live-session.md §6)
const HR_MIN = 40;
const HR_MAX = 210; // bpm: the shared heart-rate scale of the comparison

const btn = "min-h-11 rounded-full px-4 text-sm font-semibold whitespace-nowrap";
const outline = { border: "var(--border-w) solid var(--border)", color: "var(--text)" } as const;

export const hrText = (d: DeviceView): ReactNode =>
  !d.capabilities.hr ? `${DASH} no sensor` : d.latest?.hr == null ? `${DASH} no reading` : <>{Math.round(d.latest.hr)} bpm<HrTag sample={d.latest} /></>;

/** Why there is no direction, or the reported heading in words. Never guessed from positions. */
function directionText(d: DeviceView, cal: Pick<FieldCalibration, "bearingDeg"> | null): string {
  const s = d.latest;
  if (!d.capabilities.heading) return `${DASH} not reported by this device`;
  if (!s || attentionOf(d)) return `${DASH} not live`;
  if (s.heading === null) return `${DASH} no reading`;
  if (s.speed === null || s.speed < MIN_DIRECTION_SPEED_MPS) return `${DASH} standing or slow`;
  return cal && directionOf(d, cal) !== null ? compassText(s.heading) : DASH;
}

const batteryText = (d: DeviceView) =>
  !d.capabilities.battery ? `${DASH} not reported` : d.latest?.battery == null ? `${DASH} no reading` : `${Math.round(d.latest.battery * 100)}%`;

export const groupText = (d: DeviceView) => [d.team, d.playingPosition].filter((x) => x !== null).join(" · ") || `${DASH} not given`;

export function Detail(p: {
  d: DeviceView | null;
  now: number;
  history: HistoryPoint[];
  end: number | null;
  teams: string[];
  calibration: Pick<FieldCalibration, "bearingDeg"> | null;
  compared: boolean;
  compareFull: boolean;
  onCompare: () => void;
  onMark: () => void;
  canMark: boolean;
  /** Replay (P06-M01): no Mark button (marks are recorded live), and what "Compare" adds the athlete to. */
  hideMark?: boolean;
  compareTarget?: string;
  /** Athlete isolation (P04-M02): only this athlete drawn on the field. */
  isolated: boolean;
  onIsolate: () => void;
  onClose: () => void;
  /** #8: the viewer's live stream is lost; the values below are last known. */
  streamNote?: string | null;
}) {
  const { d } = p;
  if (!d) return <p className="card px-4 py-3 text-sm muted min-h-[72px] flex items-center">Select an athlete on the field, in the roster or in the attention strip to inspect, compare or mark them.</p>;
  const s = d.latest;
  const age = ageOf(d, p.now);
  const a = attentionOf(d);
  const rate = receivedRateHz(p.history);
  const facts: [string, ReactNode, string?][] = [
    ["Status", a ? `${ATTENTION[a].glyph} ${attentionText(d, p.now)}` : p.streamNote ? "⚠ last known (live connection lost)" : "● live", "detail-status"],
    ["Heart rate", hrText(d)],
    ["Direction", directionText(d, p.calibration), "detail-direction"],
    ["Position", s === null ? DASH : s.x === null ? "no fix" : fmtAccuracy(s.hAcc)],
    ["Last seen", age === null ? `${DASH} never` : fmtAge(age)],
    ["Received", rate === null ? DASH : `${rate.toFixed(1)} Hz`],
    ["Battery", batteryText(d)],
    ["Data", `${d.counters.accepted} stored · ${d.counters.late} late · ${d.counters.duplicates} repeats`, "detail-counters"],
  ];
  return (
    <section aria-label={`Athlete #${d.marker}`} className="card px-4 py-3 grid gap-x-6 gap-y-3 items-start grid-cols-[auto_minmax(0,1fr)] md:grid-cols-[auto_auto_minmax(0,1fr)_auto]" data-testid="athlete-detail">
      <div>
        <div className="text-[28px] leading-none font-bold num flex items-center gap-2">
          {p.teams.length >= 2 && d.team !== null && <TeamSwatch style={teamStyle(d.team, p.teams)} />}#{d.marker}
        </div>
        <div className="text-sm muted mt-1">{d.athleteLabel}</div>
        <div className="text-sm mt-0.5" data-testid="detail-group">{groupText(d)}</div>
      </div>
      <div>
        <div className="text-xs muted">Speed</div>
        <div className="text-[44px] leading-none font-semibold num whitespace-nowrap" style={{ color: a ? "var(--text-2)" : undefined }}>
          {speedText(s?.speed)}<span className="text-base muted"> mph</span>
        </div>
        {(a || p.streamNote) && <div className="text-xs muted mt-1">last value, not live</div>}
      </div>
      <div className="min-w-0 col-span-2 md:col-span-1">
        <div className="text-xs muted mb-1">Speed · last 3 min · 0–18 mph</div>
        <Sparkline points={p.history} pick={(h) => h.speed} end={p.end} windowMs={180_000} min={0} max={SPEED_MAX} width={300} height={44} fluid label={`#${d.marker} speed over the last 3 minutes`} />
      </div>
      <div className="flex flex-wrap gap-2 col-span-2 md:col-span-1 md:justify-self-end">
        <button
          type="button"
          className={btn}
          style={p.compared ? { background: "var(--accent)", color: "var(--on-accent)" } : outline}
          aria-pressed={p.compared}
          disabled={!p.compared && p.compareFull}
          onClick={p.onCompare}
          data-tip={
            p.compared
              ? `Comparing: remove #${d.marker} from the comparison`
              : p.compareFull
                ? `Compare: not available now. At most ${MAX_COMPARE} athletes are compared at once; remove one first`
                : `Compare: add #${d.marker} to ${p.compareTarget ?? "the side-by-side comparison below"} (up to ${MAX_COMPARE})`
          }
        >
          {p.compared ? "✓ Comparing" : "Compare"}
        </button>
        <button type="button" className={btn} style={p.isolated ? { background: "var(--accent)", color: "var(--on-accent)" } : outline} aria-pressed={p.isolated} onClick={p.onIsolate} data-tip={p.isolated ? "Isolated: draw every athlete on the field again" : `Isolate: hide everyone except #${d.marker} on the field (the roster still lists them)`}>
          {p.isolated ? "✓ Isolated" : "Isolate"}
        </button>
        {!p.hideMark && (
          <button type="button" className={btn} style={outline} onClick={p.onMark} disabled={!p.canMark} data-tip={`Mark #${d.marker}: record this moment in the session log, about this athlete`}>
            Mark #{d.marker}
          </button>
        )}
        <button type="button" onClick={p.onClose} className="min-h-11 min-w-11 rounded-full" style={outline} aria-label="Close athlete detail" data-tip="Close: clear the selection (Escape)">✕</button>
      </div>
      <dl className="col-span-full text-sm grid gap-x-6 gap-y-1 grid-cols-[repeat(auto-fill,minmax(250px,1fr))]">
        {facts.map(([k, v, id]) => (
          <div key={k} className="flex gap-3 min-w-0">
            <dt className="muted w-[78px] shrink-0">{k}</dt>
            <dd className="num min-w-0" data-testid={id} style={k === "Status" ? { color: a || p.streamNote ? "var(--attn)" : "var(--up)" } : undefined}>{v}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

/**
 * Side-by-side comparison of up to three athletes: the same values and the same
 * scales for each, in the order they were added. No ranks, averages or targets.
 */
export function Compare(p: {
  ids: string[];
  list: DeviceView[];
  history: Record<string, HistoryPoint[]>;
  end: number | null;
  now: number;
  teams: string[];
  onRemove: (id: string) => void;
  onClear: () => void;
  onIsolate: () => void;
}) {
  const rows = p.ids.map((id) => p.list.find((d) => d.deviceId === id)).filter((d): d is DeviceView => d !== undefined);
  if (rows.length === 0) return null;
  return (
    <section aria-label="Comparison" className="card px-4 py-3" data-testid="comparison">
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1 mb-2">
        <h2 className="text-sm font-semibold">Comparison · {rows.length} of {MAX_COMPARE}</h2>
        <span className="text-xs muted">Same scales for everyone: speed 0–18 mph and heart rate {HR_MIN}–{HR_MAX} bpm over the last 3 min. Measured values only; not a ranking.</span>
        <span className="flex-1" />
        <button type="button" className="min-h-11 rounded-full px-3 text-sm font-semibold" style={outline} onClick={p.onIsolate} data-tip="Isolate: hide everyone except the compared athletes on the field">Isolate on field</button>
        <button type="button" className="min-h-11 rounded-full px-3 text-sm font-semibold" style={outline} onClick={p.onClear} data-tip="Clear comparison: remove every athlete from the comparison">Clear comparison</button>
      </div>
      <div className="relative overflow-x-auto" tabIndex={0} role="region" aria-label="Comparison table (scrolls sideways on a narrow screen)">
      <table className="w-full min-w-[600px] text-sm table-fixed">
        <caption className="sr-only">Compared athletes, one per row: status, speed now in mph, heart rate now, speed and heart rate over the last 3 minutes on shared scales.</caption>
        <colgroup>
          <col className="w-[150px]" />
          <col className="w-[96px]" />
          <col className="w-[60px]" />
          <col />
          <col className="w-[84px]" />
          <col />
          <col className="w-11" />
        </colgroup>
        <thead className="muted text-xs">
          <tr>
            <th scope="col" className="text-left py-1">Athlete</th>
            <th scope="col" className="text-left py-1">Status</th>
            <th scope="col" className="text-right py-1 pr-2">mph</th>
            <th scope="col" className="text-left py-1 px-2">Speed · 3 min</th>
            <th scope="col" className="text-right py-1 pr-2">Heart rate</th>
            <th scope="col" className="text-left py-1 px-2">Heart rate · 3 min</th>
            <th scope="col"><span className="sr-only">Remove</span></th>
          </tr>
        </thead>
        <tbody>
          {rows.map((d) => {
            const a = attentionOf(d);
            const h = p.history[d.deviceId] ?? [];
            return (
              <tr key={d.deviceId} data-testid="compare-row" data-device={d.deviceId} style={{ borderTop: "1px solid var(--border)" }}>
                <th scope="row" className="text-left py-1.5 font-normal">
                  <span className="num font-bold flex items-center gap-1.5">
                    {p.teams.length >= 2 && d.team !== null && <TeamSwatch style={teamStyle(d.team, p.teams)} />}#{d.marker}
                  </span>
                  <span className="text-xs muted block truncate">{groupText(d)}</span>
                </th>
                <td className="text-xs py-1.5" style={{ color: a ? "var(--attn)" : "var(--up)" }}>{a ? `${ATTENTION[a].glyph} ${attentionText(d, p.now)}` : "● live"}</td>
                <td className="num text-right pr-2 text-[15px] font-semibold" style={{ color: a ? "var(--text-2)" : undefined }}>{speedText(d.latest?.speed)}</td>
                <td className="px-2">
                  <Sparkline points={h} pick={(x) => x.speed} end={p.end} windowMs={180_000} min={0} max={SPEED_MAX} width={200} height={28} fluid label={`#${d.marker} speed over the last 3 minutes`} />
                </td>
                <td className="num text-right pr-2">{d.capabilities.hr ? (d.latest?.hr == null ? DASH : <>{Math.round(d.latest.hr)}<HrTag sample={d.latest} /></>) : <span className="muted text-xs">no sensor</span>}</td>
                <td className="px-2">
                  {d.capabilities.hr ? (
                    <Sparkline points={h} pick={(x) => x.hr} end={p.end} windowMs={180_000} min={HR_MIN} max={HR_MAX} width={200} height={28} fluid label={`#${d.marker} heart rate over the last 3 minutes`} />
                  ) : (
                    <span className="text-xs muted">{DASH} no heart-rate sensor</span>
                  )}
                </td>
                <td className="text-right">
                  <button type="button" className="min-h-11 min-w-11 rounded-full" style={outline} aria-label={`Remove #${d.marker} from the comparison`} data-tip={`Remove #${d.marker} from the comparison`} onClick={() => p.onRemove(d.deviceId)}>✕</button>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      </div>
      {rows.length === 1 && <p className="text-xs muted mt-2">Select another athlete and press Compare to add them.</p>}
    </section>
  );
}

/** Short status for the roster column. */
function shortStatus(d: DeviceView, now: number) {
  const a = attentionOf(d);
  if (!a) return "● live";
  const age = ageOf(d, now);
  const word = a === "stale" ? (age === null ? "stale" : `${Math.round(age)} s`) : a === "no-fix" ? "no fix" : a === "waiting" ? "waiting" : "offline";
  return `${ATTENTION[a].glyph} ${word}`;
}

export function Roster(p: {
  list: DeviceView[];
  total: number;
  filterText: string | null;
  onClearFilter: () => void;
  history: Record<string, HistoryPoint[]>;
  end: number | null;
  now: number;
  sel: string | null;
  setSel: (id: string | null) => void;
  teams: string[];
  compare: string[];
  /** #8: the viewer's live stream is lost; every row is last known. */
  streamNote?: string | null;
}) {
  const body = useRef<HTMLTableSectionElement>(null);
  const move = (e: KeyboardEvent<HTMLTableSectionElement>) => {
    if ((e.key !== "ArrowDown" && e.key !== "ArrowUp") || p.list.length === 0) return;
    e.preventDefault();
    const i = p.list.findIndex((d) => d.deviceId === p.sel);
    const next = p.list[Math.min(p.list.length - 1, Math.max(0, i === -1 ? 0 : i + (e.key === "ArrowDown" ? 1 : -1)))]!;
    p.setSel(next.deviceId);
    body.current?.querySelector<HTMLButtonElement>(`button[data-device="${next.deviceId}"]`)?.focus();
  };
  return (
    <section aria-label="Roster" className="card relative overflow-auto lg:max-h-[calc(100dvh-80px)] lg:sticky lg:top-2" data-testid="roster">
      {p.streamNote && (
        <p className="px-3 py-2 text-xs font-semibold" style={{ borderBottom: "var(--border-w) solid var(--border)", background: "var(--warn-bg)", color: "var(--warn-fg)" }} data-testid="roster-stream-note">
          {p.streamNote}
        </p>
      )}
      {p.filterText !== null && (
        <p className="px-3 py-2 text-xs flex flex-wrap items-center gap-2" style={{ borderBottom: "var(--border-w) solid var(--border)" }} data-testid="roster-filter-note">
          <span>Showing {p.list.length} of {p.total} · {p.filterText}</span>
          <button type="button" className="min-h-11 rounded-full px-3 font-semibold" style={outline} onClick={p.onClearFilter} data-tip="Show everyone: clear the team, position and attention filters">Show everyone</button>
        </p>
      )}
      <table className="w-full text-sm table-fixed">
        <colgroup>
          <col className="w-[78px]" />
          <col className="w-[70px]" />
          <col className="w-[48px]" />
          <col />
          <col className="w-[66px]" />
        </colgroup>
        <caption className="sr-only">
          Roster order. Number, team and position; status; speed in mph; the last 60 seconds of speed on a 0 to 18 mph scale; heart rate in bpm, marked sim when simulated. Arrow keys move the selection.
        </caption>
        <thead className="muted text-xs sticky top-0" style={{ background: "var(--surface)" }}>
          <tr style={{ borderBottom: "var(--border-w) solid var(--border)" }}>
            <th scope="col" className="text-left px-3 py-1.5"># · pos</th>
            <th scope="col" className="text-left px-1 py-1.5">Status</th>
            <th scope="col" className="text-right px-1 py-1.5">mph</th>
            <th scope="col" className="text-left px-2 py-1.5">Speed · 60 s</th>
            <th scope="col" className="text-right px-3 py-1.5">bpm</th>
          </tr>
        </thead>
        <tbody ref={body} onKeyDown={move}>
          {p.list.map((d) => {
            const a = attentionOf(d);
            const on = d.deviceId === p.sel;
            const cmp = p.compare.includes(d.deviceId);
            return (
              <tr
                key={d.deviceId}
                data-testid="tower-row"
                data-device={d.deviceId}
                onClick={() => p.setSel(on ? null : d.deviceId)}
                className="cursor-pointer"
                style={{
                  borderBottom: "1px solid var(--border)",
                  background: on ? "var(--subtle)" : undefined,
                  boxShadow: on ? "inset 5px 0 0 var(--sel)" : a ? "inset 4px 0 0 var(--attn)" : undefined,
                }}
              >
                <td className="pl-3 pr-1 py-[3px] num font-bold whitespace-nowrap">
                  <button
                    type="button"
                    data-device={d.deviceId}
                    className="w-full min-w-7 min-h-7 pointer-coarse:min-h-11 text-left inline-flex items-center gap-1.5"
                    aria-pressed={on}
                    data-tip={on ? `#${d.marker}: clear the selection` : `#${d.marker}: select ${d.athleteLabel} on the field and show their detail (arrow keys move the selection)`}
                    aria-label={`#${d.marker}${d.playingPosition ? ` ${d.playingPosition}` : ""} ${d.athleteLabel}${d.team ? `, ${d.team}` : ""}${cmp ? ", in the comparison" : ""}`}
                    onClick={(e) => {
                      e.stopPropagation();
                      p.setSel(on ? null : d.deviceId);
                    }}
                  >
                    {p.teams.length >= 2 && d.team !== null && <TeamSwatch style={teamStyle(d.team, p.teams)} />}
                    {d.marker}
                    {d.playingPosition && <span className="text-xs font-normal muted"> {d.playingPosition}</span>}
                    {cmp && <span className="text-xs" aria-hidden title="In the comparison">⇄</span>}
                  </button>
                </td>
                <td className="px-1 py-[3px] text-xs whitespace-nowrap overflow-hidden" style={{ color: a || p.streamNote ? "var(--attn)" : "var(--text-2)" }} title={a ? attentionText(d, p.now)! : p.streamNote ? "last known: the live connection is lost" : "live"} data-testid="roster-status">
                  {!a && p.streamNote ? "⚠ last known" : shortStatus(d, p.now)}
                </td>
                <td className="px-1 py-[3px] num text-right text-[15px] font-semibold" style={{ color: a ? "var(--text-2)" : undefined, fontWeight: a ? 400 : undefined }}>
                  {speedText(d.latest?.speed)}
                </td>
                <td className="px-2 py-[3px]">
                  <Sparkline
                    points={p.history[d.deviceId] ?? []}
                    pick={(h) => h.speed}
                    end={p.end}
                    windowMs={60_000}
                    min={0}
                    max={SPEED_MAX}
                    width={110}
                    height={16}
                    fluid
                    color={a ? "var(--text-2)" : "var(--text)"}
                    label={`#${d.marker} speed over the last 60 seconds`}
                  />
                </td>
                <td className="px-3 py-[3px] num text-right muted">{!d.capabilities.hr ? DASH : d.latest?.hr == null ? DASH : <>{Math.round(d.latest.hr)}<HrTag sample={d.latest} /></>}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
      {p.list.length === 0 && <p className="px-3 py-3 text-sm muted">No athlete matches the filter.</p>}
    </section>
  );
}
