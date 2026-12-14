"use client";

import { HrTag } from "../HrProvenance";
import { FIELD_LENGTH_M, FIELD_WIDTH_M, YARD_M } from "@kinetics/field";
import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { DASH, fmtAccuracy, fmtAge } from "@/lib/format";
import { placeLabels, receivedRateHz, textWidth, trailSegments, type LabelRequest, type MarkerSpot } from "@/lib/field-layout";
import { attentionOf, type DeviceView, type HistoryPoint } from "@/lib/live-state";
import type { ConceptProps } from "./ConceptPage";
import { ATTENTION, ConceptField, PAD, Segmented, Sparkline, ageOf, attentionText, historyEnd, speedText } from "./shared";

/*
 * P02-M03 — the owner's selection, A + B, refined into one live-session screen:
 * Concept A's structure (attention strip, roster tower, detail) around Concept
 * B's rich field with large markers and optional trails. A preview, not the
 * production interface; the specification is docs/design/live-session.md.
 */

const R = 1.9; // marker radius, metres on the field
const HIT_R = 3.2; // invisible touch target around each marker (≈ 44 px on an iPad field)
const TRAIL_MS = 10_000;
const BOUNDS = { x: -PAD, y: -PAD, w: FIELD_LENGTH_M + 2 * PAD, h: FIELD_WIDTH_M + 2 * PAD };
/** Painted yard numbers (drawn by ConceptField at font size 3, baseline FIELD_WIDTH_M − 3.2): labels keep off them. */
const YARD_NUMBERS = Array.from({ length: 9 }, (_, i) => ({ x: (20 + i * 10) * YARD_M - 2.6, y: FIELD_WIDTH_M - 5.6, w: 5.2, h: 2.8 }));

/** Short status for the roster column. */
function shortStatus(d: DeviceView, now: number) {
  const a = attentionOf(d);
  if (!a) return "● live";
  const age = ageOf(d, now);
  const word = a === "stale" ? (age === null ? "stale" : `${Math.round(age)} s`) : a === "no-fix" ? "no fix" : a === "waiting" ? "waiting" : "offline";
  return `${ATTENTION[a].glyph} ${word}`;
}

type OnOff = "off" | "on";
type Labels = "number" | "speed";
type Show = "all" | "attention";

const onField = (d: DeviceView) => {
  const f = d.lastFix;
  return f !== null && f.x >= BOUNDS.x && f.x <= BOUNDS.x + BOUNDS.w && f.y >= BOUNDS.y && f.y <= BOUNDS.y + BOUNDS.h;
};

const hrText = (d: DeviceView) =>
  !d.capabilities.hr ? `${DASH} no sensor` : d.latest?.hr == null ? `${DASH} no reading` : <>{Math.round(d.latest.hr)} bpm<HrTag sample={d.latest} /></>;

export function LiveRefined({ live }: ConceptProps) {
  const { list, now, history } = live;
  const [sel, setSel] = useState<string | null>(null);
  const [trails, setTrails] = useState<OnOff>("off");
  const [labels, setLabels] = useState<Labels>("number");
  const [show, setShow] = useState<Show>("all");
  const end = historyEnd(history);
  const attention = list.filter((d) => attentionOf(d) !== null);
  const selected = list.find((d) => d.deviceId === sel) ?? null;
  const toggle = (id: string) => setSel((s) => (s === id ? null : id));

  useEffect(() => {
    const k = (e: globalThis.KeyboardEvent) => e.key === "Escape" && setSel(null);
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, []);

  return (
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
                  data-tip={sel === d.deviceId ? `#${d.marker}: clear the selection` : `#${d.marker}: select this athlete and show their detail below the field`}
                  className="min-h-11 rounded-full px-3 text-sm font-semibold num whitespace-nowrap"
                  style={{ background: "var(--warn-bg)", color: "var(--warn-fg)", outline: sel === d.deviceId ? "3px solid var(--sel)" : undefined }}
                >
                  {ATTENTION[attentionOf(d)!].glyph} #{d.marker} {attentionText(d, now)}
                </button>
              ))}
            </>
          )}
        </section>

        <LiveField list={list} history={history} end={end} now={now} sel={sel} onSelect={toggle} trails={trails} labels={labels} show={show} />

        <div className="flex flex-wrap items-center gap-2" aria-label="Field view">
          <Segmented label="Trails" options={[{ id: "off", label: "No trails", tip: "No trails: draw only each athlete's current marker" }, { id: "on", label: "Trails 10 s", tip: "Trails 10 s: draw a line through each athlete's positions from the last 10 seconds" }]} value={trails} onChange={setTrails} />
          <Segmented label="Marker labels" options={[{ id: "number", label: "Numbers", tip: "Numbers: label markers with the athlete's number only" }, { id: "speed", label: "+ Speed", tip: "+ Speed: also show each athlete's current speed in mph on the field" }]} value={labels} onChange={setLabels} />
          <Segmented label="Show" options={[{ id: "all", label: "Everyone", tip: "Everyone: draw every athlete at full strength" }, { id: "attention", label: "Needs attention", tip: "Needs attention: fade athletes who are live with a position fix, so stale, offline and no-fix athletes stand out" }]} value={show} onChange={setShow} />
        </div>

        <Detail d={selected} now={now} history={selected ? history[selected.deviceId] ?? [] : []} end={end} onClose={() => setSel(null)} />
      </div>

      <Roster list={list} history={history} end={end} now={now} sel={sel} setSel={setSel} />
    </div>
  );
}

function LiveField(p: {
  list: DeviceView[];
  history: Record<string, HistoryPoint[]>;
  end: number | null;
  now: number;
  sel: string | null;
  onSelect: (id: string) => void;
  trails: OnOff;
  labels: Labels;
  show: Show;
}) {
  const drawn = p.list.filter(onField);
  const notDrawn = p.list.filter((d) => !onField(d));
  // Draw order: live athletes, then those needing attention, then the selected one on top.
  const rank = (d: DeviceView) => (d.deviceId === p.sel ? 2 : attentionOf(d) ? 1 : 0);
  const ordered = [...drawn].sort((a, b) => rank(a) - rank(b));

  // One label per marker, most important first: selected plate, attention tags, then speeds.
  const spots: MarkerSpot[] = drawn.map((d) => ({ id: d.deviceId, x: d.lastFix!.x, y: d.lastFix!.y, r: R }));
  const text = new Map<string, { kind: "plate" | "tag" | "speed"; s: string }>();
  const sel = drawn.find((d) => d.deviceId === p.sel);
  if (sel) {
    const a = attentionOf(sel);
    text.set(sel.deviceId, { kind: "plate", s: `#${sel.marker} · ${a ? attentionText(sel, p.now) : `${speedText(sel.latest?.speed)} MPH`}` });
  }
  for (const d of drawn) if (!text.has(d.deviceId) && attentionOf(d)) text.set(d.deviceId, { kind: "tag", s: attentionText(d, p.now)! });
  if (p.labels === "speed") for (const d of drawn) if (!text.has(d.deviceId)) text.set(d.deviceId, { kind: "speed", s: speedText(d.latest?.speed) });
  const SIZE = { plate: { f: 1.45, h: 2.3, pad: 1.2 }, tag: { f: 1.2, h: 1.9, pad: 1.0 }, speed: { f: 1.35, h: 1.7, pad: 0.6 } };
  const requests: LabelRequest[] = [...text.entries()].map(([id, t]) => ({ id, w: textWidth(t.s.length, SIZE[t.kind].f) + SIZE[t.kind].pad, h: SIZE[t.kind].h }));
  const { placed, hidden } = placeLabels(spots, requests, BOUNDS, YARD_NUMBERS);

  const summary =
    `Field. ${drawn.length} of ${p.list.length} athletes drawn.` +
    (p.list.some(attentionOf) ? ` Needs attention: ${p.list.filter(attentionOf).map((d) => `#${d.marker} ${attentionText(d, p.now)}`).join(", ")}.` : " All live.") +
    " The roster lists every athlete with the same values.";

  return (
    <div className="relative">
      <ConceptField tone="rich" label={summary} className="max-h-[calc(100dvh-330px)] min-h-[240px]">
        {p.trails === "on" &&
          p.end !== null &&
          drawn.map((d) =>
            trailSegments(p.history[d.deviceId] ?? [], p.end!, TRAIL_MS).map((s, i) => (
              <line
                key={`${d.deviceId}-${i}`}
                data-testid="trail"
                x1={s.x1}
                y1={s.y1}
                x2={s.x2}
                y2={s.y2}
                stroke="var(--trail)"
                strokeWidth={0.3}
                strokeLinecap="round"
                strokeOpacity={(p.show === "attention" && !attentionOf(d) ? 0.25 : 1) * (0.95 - 0.7 * s.age01)}
              />
            )),
          )}
        {sel && !attentionOf(sel) && sel.latest?.hAcc != null && (
          <circle cx={sel.lastFix!.x} cy={sel.lastFix!.y} r={sel.latest.hAcc} fill="none" stroke="var(--r-acc)" strokeWidth={0.2} strokeDasharray="0.6 0.45" data-testid="accuracy-ring" />
        )}
        {ordered.map((d) => (
          <Marker key={d.deviceId} d={d} selected={d.deviceId === p.sel} dim={p.show === "attention" && !attentionOf(d)} onSelect={() => p.onSelect(d.deviceId)} />
        ))}
        {placed.map((l) => {
          const t = text.get(l.id)!;
          const z = SIZE[t.kind];
          const cx = l.box.x + l.box.w / 2;
          const base = l.box.y + l.box.h / 2 + z.f * 0.36;
          if (t.kind === "speed")
            return (
              <text key={l.id} x={cx} y={base} fontSize={z.f} fontWeight={700} textAnchor="middle" fill="var(--r-num)" stroke="var(--r-surround)" strokeWidth={0.45} paintOrder="stroke" fontFamily="IBM Plex Mono, ui-monospace, monospace" data-testid="speed-label">
                {t.s}
              </text>
            );
          const plate = t.kind === "plate";
          return (
            <g key={l.id} data-testid={plate ? "selected-plate" : "attention-tag"}>
              <rect x={l.box.x} y={l.box.y} width={l.box.w} height={l.box.h} rx={plate ? 0.35 : l.box.h / 2} fill={plate ? "var(--r-plate-bg)" : "var(--warn-bg)"} />
              <text x={cx} y={base} fontSize={z.f} fontWeight={800} textAnchor="middle" fill={plate ? "var(--r-plate-fg)" : "var(--warn-fg)"} fontFamily={plate ? "IBM Plex Mono, ui-monospace, monospace" : "Inter Variable, Inter, system-ui, sans-serif"}>
                {t.s}
              </text>
            </g>
          );
        })}
      </ConceptField>
      {notDrawn.length > 0 && (
        <p className="absolute left-3 top-3 rounded-full px-3 py-1 text-xs font-semibold num" style={{ background: "var(--warn-bg)", color: "var(--warn-fg)" }} data-testid="not-on-field">
          ◀ Not on the field: {notDrawn.map((d) => `#${d.marker} ${d.lastFix ? "outside the field" : "no position yet"}`).join(", ")}
        </p>
      )}
      <p className="text-xs muted mt-1.5">
        <b>Filled</b> = live position · <b>hollow, dashed</b> = last known position (stale, offline or no fix)
        {p.trails === "on" && <> · yellow = the last {TRAIL_MS / 1000} s of received positions, not a prediction</>}
        {hidden.length > 0 && <> · {hidden.length} label{hidden.length > 1 ? "s" : ""} hidden where athletes overlap (see the roster)</>}
      </p>
    </div>
  );
}

/** One athlete. Shape carries state: filled = live; hollow dashed = last known only. Not focusable: the roster is the keyboard path. */
function Marker({ d, selected, dim, onSelect }: { d: DeviceView; selected: boolean; dim: boolean; onSelect: () => void }) {
  const { x, y } = d.lastFix!;
  const a = attentionOf(d);
  return (
    <g data-testid="athlete-dot" data-device={d.deviceId} data-state={a ?? "live"} opacity={dim ? 0.3 : 1} onClick={onSelect} style={{ cursor: "pointer" }}>
      <circle cx={x} cy={y} r={HIT_R} fill="transparent" />
      {selected && <circle cx={x} cy={y} r={R + 0.75} fill="none" stroke="var(--r-sel)" strokeWidth={0.5} />}
      <circle
        cx={x}
        cy={y}
        r={R}
        fill={a ? "var(--r-surround)" : "var(--r-mk-fill)"}
        fillOpacity={a ? 0.75 : 1}
        stroke={a ? "var(--r-attn)" : "var(--r-mk-ring)"}
        strokeWidth={a ? 0.4 : 0.28}
        strokeDasharray={a ? "0.6 0.42" : undefined}
      />
      <text x={x} y={y + R * 0.38} fontSize={R * 1.05} fontWeight={800} textAnchor="middle" fill={a ? "var(--r-attn)" : "var(--r-mk-text)"} fontFamily="Inter Variable, Inter, system-ui, sans-serif">
        {d.marker}
      </text>
    </g>
  );
}

function Detail(p: { d: DeviceView | null; now: number; history: HistoryPoint[]; end: number | null; onClose: () => void }) {
  const { d } = p;
  if (!d) return <p className="card px-4 py-3 text-sm muted min-h-[72px] flex items-center">Select an athlete on the field, in the roster or in the attention strip.</p>;
  const s = d.latest;
  const age = ageOf(d, p.now);
  const a = attentionOf(d);
  const rate = receivedRateHz(p.history);
  return (
    <section aria-label={`Athlete #${d.marker}`} className="card px-4 py-3 grid gap-x-6 gap-y-2 items-center md:grid-cols-[auto_auto_auto_minmax(160px,1fr)_auto]" data-testid="athlete-detail">
      <div>
        <div className="text-[28px] leading-none font-bold num">#{d.marker}</div>
        <div className="text-sm muted mt-1">{d.athleteLabel}</div>
      </div>
      <div>
        <div className="text-xs muted">Speed</div>
        <div className="text-[44px] leading-none font-semibold num" style={{ opacity: a ? 0.5 : 1 }}>
          {speedText(s?.speed)}<span className="text-base muted"> mph</span>
        </div>
      </div>
      <dl className="text-sm num grid grid-cols-[auto_auto] gap-x-4">
        <dt className="muted">Status</dt><dd style={{ color: a ? "var(--attn)" : "var(--up)" }}>{a ? `${ATTENTION[a].glyph} ${attentionText(d, p.now)}` : "● live"}</dd>
        <dt className="muted">Heart rate</dt><dd>{hrText(d)}</dd>
        <dt className="muted">Position</dt><dd>{s === null ? DASH : s.x === null ? "no fix" : fmtAccuracy(s.hAcc)}</dd>
        <dt className="muted">Last seen</dt><dd>{age === null ? `${DASH} never` : fmtAge(age)}</dd>
        <dt className="muted">Received</dt><dd>{rate === null ? DASH : `${rate.toFixed(1)} Hz`}</dd>
      </dl>
      <div className="min-w-0">
        <div className="text-xs muted mb-1">Speed · last 3 min · 0–18 mph</div>
        <Sparkline points={p.history} pick={(h) => h.speed} end={p.end} windowMs={180_000} min={0} max={8} width={300} height={44} fluid label={`#${d.marker} speed over the last 3 minutes`} />
      </div>
      <button type="button" onClick={p.onClose} className="min-h-11 min-w-11 rounded-full self-start justify-self-end" style={{ border: "var(--border-w) solid var(--border)" }} aria-label="Close athlete detail" data-tip="Close: clear the selection (Escape)">
        ✕
      </button>
    </section>
  );
}

function Roster(p: { list: DeviceView[]; history: Record<string, HistoryPoint[]>; end: number | null; now: number; sel: string | null; setSel: (id: string | null) => void }) {
  const body = useRef<HTMLTableSectionElement>(null);
  const move = (e: KeyboardEvent<HTMLTableSectionElement>) => {
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    e.preventDefault();
    const i = p.list.findIndex((d) => d.deviceId === p.sel);
    const next = p.list[Math.min(p.list.length - 1, Math.max(0, i === -1 ? 0 : i + (e.key === "ArrowDown" ? 1 : -1)))];
    p.setSel(next.deviceId);
    body.current?.querySelector<HTMLButtonElement>(`button[data-device="${next.deviceId}"]`)?.focus();
  };
  return (
    <section aria-label="Roster" className="card overflow-auto lg:max-h-[calc(100dvh-80px)] lg:sticky lg:top-2">
      <table className="w-full text-sm table-fixed">
        <colgroup>
          <col className="w-11" />
          <col className="w-[76px]" />
          <col className="w-[52px]" />
          <col />
          <col className="w-[72px]" />
        </colgroup>
        <caption className="sr-only">Roster order. Status, speed in mph, the last 60 seconds of speed on a 0 to 18 mph scale, heart rate in bpm, marked sim when simulated. Arrow keys move the selection.</caption>
        <thead className="muted text-xs sticky top-0" style={{ background: "var(--surface)" }}>
          <tr style={{ borderBottom: "var(--border-w) solid var(--border)" }}>
            <th scope="col" className="text-left px-3 py-1.5">#</th>
            <th scope="col" className="text-left px-1 py-1.5">Status</th>
            <th scope="col" className="text-right px-2 py-1.5">mph</th>
            <th scope="col" className="text-left px-2 py-1.5">Speed · 60 s</th>
            <th scope="col" className="text-right px-3 py-1.5">bpm</th>
          </tr>
        </thead>
        <tbody ref={body} onKeyDown={move}>
          {p.list.map((d) => {
            const a = attentionOf(d);
            const on = d.deviceId === p.sel;
            return (
              <tr
                key={d.deviceId}
                data-testid="tower-row"
                onClick={() => p.setSel(on ? null : d.deviceId)}
                className="cursor-pointer"
                style={{
                  borderBottom: "1px solid var(--border)",
                  background: on ? "var(--subtle)" : undefined,
                  boxShadow: on ? "inset 5px 0 0 var(--sel)" : a ? "inset 4px 0 0 var(--attn)" : undefined,
                }}
              >
                <td className="px-3 py-[3px] num font-bold">
                  <button
                    type="button"
                    data-device={d.deviceId}
                    className="min-w-7 min-h-7 text-left"
                    aria-pressed={on}
                    aria-label={`#${d.marker} ${d.athleteLabel}`}
                    data-tip={on ? `#${d.marker}: clear the selection` : `#${d.marker}: select ${d.athleteLabel} on the field and show their detail (arrow keys move the selection)`}
                    onClick={(e) => {
                      e.stopPropagation();
                      p.setSel(on ? null : d.deviceId);
                    }}
                  >
                    {d.marker}
                  </button>
                </td>
                <td className="px-1 py-[3px] text-xs whitespace-nowrap overflow-hidden" style={{ color: a ? "var(--attn)" : "var(--text-2)" }} title={a ? attentionText(d, p.now)! : "live"}>
                  {shortStatus(d, p.now)}
                </td>
                <td className="px-2 py-[3px] num text-right text-[15px] font-semibold" style={{ opacity: a ? 0.5 : 1 }}>
                  {speedText(d.latest?.speed)}
                </td>
                <td className="px-2 py-[3px]">
                  <Sparkline
                    points={p.history[d.deviceId] ?? []}
                    pick={(h) => h.speed}
                    end={p.end}
                    windowMs={60_000}
                    min={0}
                    max={8}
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
    </section>
  );
}
