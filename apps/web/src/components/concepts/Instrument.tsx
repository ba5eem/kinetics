"use client";

import { HrTag } from "../HrProvenance";
import { useState } from "react";
import { DASH, fmtAccuracy, fmtAge } from "@/lib/format";
import { attentionOf, type DeviceView } from "@/lib/live-state";
import type { ConceptProps } from "./ConceptPage";
import { ATTENTION, ConceptField, ConceptMarker, ConceptNote, Sparkline, ageOf, attentionText, historyEnd, speedText } from "./shared";

/**
 * Concept A — Coaching instrument. A quiet field and a dense "timing tower" of
 * the whole roster; healthy athletes stay visually quiet and only exceptions
 * stand out ("dark cockpit"). One selected athlete gets the detail.
 */
export function Instrument({ live }: ConceptProps) {
  const { list, now, history } = live;
  const [sel, setSel] = useState<string | null>(null);
  const end = historyEnd(history);
  const attention = list.filter((d) => attentionOf(d) !== null);
  const selected = list.find((d) => d.deviceId === sel) ?? null;
  const toggle = (id: string) => setSel((s) => (s === id ? null : id));

  return (
    <div className="grid gap-3 px-4 pb-3 lg:grid-cols-[1.6fr_1fr] items-start">
      <div className="flex flex-col gap-3 min-w-0">
        <section aria-label="Needs attention" className="card px-3 py-2 flex flex-wrap items-center gap-2 min-h-12" data-testid="attention-strip">
          {attention.length === 0 ? (
            <span className="text-sm muted">✓ All {list.length} athletes live with a position fix.</span>
          ) : (
            <>
              <b className="text-sm" style={{ color: "var(--attn)" }}>Needs attention · {attention.length}</b>
              {attention.map((d) => (
                <button
                  key={d.deviceId}
                  type="button"
                  onClick={() => toggle(d.deviceId)}
                  data-tip={sel === d.deviceId ? `#${d.marker}: clear the selection` : `#${d.marker}: select this athlete and show their detail below the field`}
                  className="min-h-11 rounded-full px-3 text-sm font-semibold num"
                  style={{ background: "var(--warn-bg)", color: "var(--warn-fg)", outline: sel === d.deviceId ? "2px solid var(--sel)" : undefined }}
                >
                  {ATTENTION[attentionOf(d)!].glyph} #{d.marker} {attentionText(d, now)}
                </button>
              ))}
            </>
          )}
        </section>
        <ConceptField tone="quiet" label={`Field with ${list.length} athletes. The roster beside it lists the same data.`}>
          {list.map((d) => (
            <ConceptMarker
              key={d.deviceId}
              d={d}
              tone="quiet"
              r={1.35}
              selected={d.deviceId === sel}
              tag={attentionOf(d) ? attentionText(d, now) : null}
              onSelect={() => toggle(d.deviceId)}
            />
          ))}
        </ConceptField>
        <Detail d={selected} now={now} history={selected ? history[selected.deviceId] ?? [] : []} end={end} />
      </div>

      <section aria-label="Roster" className="card overflow-hidden">
        <table className="w-full text-sm">
          <caption className="sr-only">Roster order. Speed in mph, last 60 seconds of speed, heart rate.</caption>
          <thead className="muted text-xs">
            <tr style={{ borderBottom: "var(--border-w) solid var(--border)" }}>
              <th scope="col" className="text-left px-3 py-1.5">#</th>
              <th scope="col" className="text-left px-1 py-1.5">Status</th>
              <th scope="col" className="text-right px-2 py-1.5">mph</th>
              <th scope="col" className="text-left px-2 py-1.5">Speed · 60 s</th>
              <th scope="col" className="text-right px-3 py-1.5">bpm</th>
            </tr>
          </thead>
          <tbody>
            {list.map((d) => {
              const a = attentionOf(d);
              const on = d.deviceId === sel;
              return (
                <tr
                  key={d.deviceId}
                  data-testid="tower-row"
                  onClick={() => toggle(d.deviceId)}
                  className="cursor-pointer"
                  style={{
                    borderBottom: "1px solid var(--border)",
                    background: on ? "var(--subtle)" : undefined,
                    boxShadow: a ? "inset 4px 0 0 var(--attn)" : on ? "inset 4px 0 0 var(--sel)" : undefined,
                  }}
                >
                  <td className="px-3 py-[3px] num font-bold">
                    <button type="button" className="min-w-6 text-left" aria-pressed={on} aria-label={`Select #${d.marker} ${d.athleteLabel}`} data-tip={on ? `#${d.marker}: clear the selection` : `#${d.marker}: select ${d.athleteLabel} on the field and show their detail`} onClick={(e) => { e.stopPropagation(); toggle(d.deviceId); }}>
                      {d.marker}
                    </button>
                  </td>
                  <td className="px-1 py-[3px] text-xs whitespace-nowrap" style={{ color: a ? "var(--attn)" : "var(--text-2)" }}>
                    {a ? `${ATTENTION[a].glyph} ${attentionText(d, now)}` : "●"}
                  </td>
                  <td className="px-2 py-[3px] num text-right text-[15px] font-semibold" style={{ opacity: a ? 0.5 : 1 }}>
                    {speedText(d.latest?.speed)}
                  </td>
                  <td className="px-2 py-[3px]">
                    <Sparkline
                      points={history[d.deviceId] ?? []}
                      pick={(h) => h.speed}
                      end={end}
                      windowMs={60_000}
                      min={0}
                      max={8}
                      width={110}
                      height={16}
                      color={a ? "var(--text-2)" : "var(--text)"}
                      label={`#${d.marker} speed over the last 60 seconds`}
                    />
                  </td>
                  <td className="px-3 py-[3px] num text-right muted">
                    {!d.capabilities.hr ? DASH : d.latest?.hr == null ? DASH : <>{Math.round(d.latest.hr)}<HrTag sample={d.latest} /></>}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </section>
      <ConceptNote>
        Concept A preview. Healthy athletes are drawn quietly; stale, offline and no-fix athletes stand out with a
        shape, a glyph and a label, not colour alone. Sparklines show samples received since this page opened, on a
        shared 0–18 mph scale; gaps are left as gaps. “—” is unknown, never zero.
      </ConceptNote>
    </div>
  );
}

function Detail({ d, now, history, end }: { d: DeviceView | null; now: number; history: import("@/lib/live-state").HistoryPoint[]; end: number | null }) {
  if (!d) {
    return <p className="card px-4 py-3 text-sm muted">Select an athlete on the field or in the roster for detail.</p>;
  }
  const s = d.latest;
  const age = ageOf(d, now);
  const a = attentionOf(d);
  return (
    <section aria-label={`Athlete #${d.marker}`} className="card px-4 py-3 flex flex-wrap items-center gap-x-6 gap-y-2" data-testid="athlete-detail">
      <div>
        <div className="text-2xl font-bold num">#{d.marker}</div>
        <div className="text-sm muted">{d.athleteLabel}</div>
      </div>
      <div>
        <div className="text-xs muted">Speed</div>
        <div className="text-[44px] leading-none font-semibold num">
          {speedText(s?.speed)}<span className="text-base muted"> mph</span>
        </div>
      </div>
      <div className="text-sm num grid grid-cols-2 gap-x-4">
        <span className="muted">Status</span><span style={{ color: a ? "var(--attn)" : "var(--up)" }}>{a ? attentionText(d, now) : "live"}</span>
        <span className="muted">Heart rate</span><span>{!d.capabilities.hr ? `${DASH} no sensor` : s?.hr == null ? `${DASH} no reading` : <>{Math.round(s.hr)} bpm<HrTag sample={s} /></>}</span>
        <span className="muted">Position</span><span>{s === null ? DASH : s.x === null ? "no fix" : fmtAccuracy(s.hAcc)}</span>
        <span className="muted">Last seen</span><span>{age === null ? `${DASH} never` : fmtAge(age)}</span>
      </div>
      <div>
        <div className="text-xs muted mb-1">Speed · last 3 min</div>
        <Sparkline points={history} pick={(h) => h.speed} end={end} windowMs={180_000} min={0} max={8} width={260} height={44} label={`#${d.marker} speed over the last 3 minutes`} />
      </div>
    </section>
  );
}
