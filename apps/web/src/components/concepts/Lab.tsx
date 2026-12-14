"use client";

import { useMemo, useState } from "react";
import { DASH, fmtAccuracy } from "@/lib/format";
import { attentionOf, byMarker, type DeviceView, type HistoryPoint } from "@/lib/live-state";
import { mpsToMph } from "@kinetics/field";
import type { ConceptProps } from "./ConceptPage";
import { ATTENTION, ConceptField, ConceptMarker, ConceptNote, Segmented, Sparkline, attentionText, historyEnd } from "./shared";

type Metric = "speed" | "hr";
type Order = "roster" | "value";
type Win = "60" | "180";

const METRIC = {
  speed: { label: "Speed", unit: "mph", min: 0, max: 8, pick: (h: HistoryPoint) => h.speed, text: (v: number) => mpsToMph(v).toFixed(1), axis: "0–18 mph" },
  hr: { label: "Heart rate", unit: "bpm", min: 60, max: 200, pick: (h: HistoryPoint) => h.hr, text: (v: number) => String(Math.round(v)), axis: "60–200 bpm" },
} as const;

/**
 * Concept C — Session lab. Small multiples: one card per athlete with the same
 * chart on the same axes, so athletes are compared by eye without ranks. The
 * field shrinks to a locator.
 */
export function Lab({ live }: ConceptProps) {
  const { list, now, history } = live;
  const [metric, setMetric] = useState<Metric>("speed");
  const [order, setOrder] = useState<Order>("roster");
  const [win, setWin] = useState<Win>("60");
  const [hover, setHover] = useState<string | null>(null);
  const end = historyEnd(history);
  const m = METRIC[metric];

  const value = (d: DeviceView): number | null => currentValue(d, metric);
  const sorted = useMemo(() => {
    if (order === "roster") return list;
    // Sorted by the chosen value for scanning; deliberately no rank numbers (design guide §8).
    return [...list].sort((a, b) => (currentValue(b, metric) ?? -Infinity) - (currentValue(a, metric) ?? -Infinity) || byMarker(a, b));
  }, [list, order, metric]);

  return (
    <div className="px-4 pb-3 flex flex-col gap-3">
      <div className="grid gap-3 md:grid-cols-[minmax(0,1fr)_minmax(0,1.3fr)] items-start">
        <ConceptField tone="quiet" numbers={false} label="Locator field: where each athlete is now. Hover or focus a card to highlight its athlete.">
          {list.map((d) => (
            <ConceptMarker key={d.deviceId} d={d} tone="quiet" r={hover === d.deviceId ? 2.2 : 1.5} selected={hover === d.deviceId} dim={hover !== null && hover !== d.deviceId} />
          ))}
        </ConceptField>
        <div className="flex flex-col gap-2">
          <div className="flex flex-wrap gap-2">
            <Segmented label="Metric" options={[{ id: "speed", label: "Speed", tip: "Speed: chart each athlete's speed on the cards" }, { id: "hr", label: "Heart rate", tip: "Heart rate: chart each athlete's heart rate on the cards (simulated for phantom devices)" }]} value={metric} onChange={setMetric} />
            <Segmented label="Order" options={[{ id: "roster", label: "Roster order", tip: "Roster order: list the cards in roster order" }, { id: "value", label: "By current value", tip: "By current value: list the cards by each athlete's latest value of the chosen metric" }]} value={order} onChange={setOrder} />
            <Segmented label="Window" options={[{ id: "60", label: "60 s", tip: "60 s: show the last 60 seconds on every card" }, { id: "180", label: "3 min", tip: "3 min: show the last 3 minutes on every card" }]} value={win} onChange={setWin} />
          </div>
          <p className="text-sm muted">
            Every card uses the same axis ({m.axis}) and window, so shapes compare directly. Each athlete is compared
            only by eye with the others on screen; there are no ranks, scores or ratings.
            {metric === "hr" && " Phantom heart rate is simulated by a model, not measured."}
          </p>
        </div>
      </div>

      <ul aria-label={`${m.label} per athlete`} className="grid gap-2 grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-6">
        {sorted.map((d) => {
          const a = attentionOf(d);
          const v = value(d);
          const noSensor = metric === "hr" && !d.capabilities.hr;
          return (
            <li
              key={d.deviceId}
              data-testid="lab-card"
              tabIndex={0}
              onMouseEnter={() => setHover(d.deviceId)}
              onMouseLeave={() => setHover(null)}
              onFocus={() => setHover(d.deviceId)}
              onBlur={() => setHover(null)}
              className="card px-3 py-2 flex flex-col gap-1"
              style={{ boxShadow: a ? "inset 0 3px 0 var(--attn)" : undefined }}
              aria-label={`#${d.marker} ${d.athleteLabel}: ${a ? attentionText(d, now) : `${m.label} ${v === null ? "unknown" : `${m.text(v)} ${m.unit}`}`}`}
            >
              <div className="flex items-baseline justify-between gap-2">
                <b className="num">#{d.marker}</b>
                <span className="text-xs" style={{ color: a ? "var(--attn)" : "var(--text-2)" }}>
                  {a ? `${ATTENTION[a].glyph} ${attentionText(d, now)}` : d.latest && d.latest.x !== null ? fmtAccuracy(d.latest.hAcc) : ""}
                </span>
              </div>
              <div className="num text-2xl font-semibold leading-none" style={{ opacity: a ? 0.5 : 1 }}>
                {noSensor ? <span className="text-sm muted">{DASH} no sensor</span> : v === null ? DASH : m.text(v)}
                {!noSensor && <span className="text-xs muted"> {m.unit}</span>}
              </div>
              {noSensor ? (
                <div className="h-9" />
              ) : (
                <Sparkline36 points={history[d.deviceId] ?? []} metric={metric} end={end} windowMs={Number(win) * 1000} label={`#${d.marker} ${m.label}`} />
              )}
            </li>
          );
        })}
      </ul>
      <ConceptNote>
        Concept C preview. Small multiples (one card per athlete, identical axes) instead of one crowded chart.
        Sparklines hold the samples received since this page opened; a gap of more than 3 s breaks the line. Speed values
        for stale or offline athletes are not shown as current.
      </ConceptNote>
    </div>
  );
}

/** The current value of a live athlete; null when unknown or not current (stale, offline, no data yet). */
function currentValue(d: DeviceView, metric: Metric): number | null {
  const a = attentionOf(d);
  if (a !== null && a !== "no-fix") return null; // without a position fix, speed and heart rate are still measured
  return metric === "speed" ? d.latest?.speed ?? null : d.capabilities.hr ? d.latest?.hr ?? null : null;
}

function Sparkline36(p: { points: HistoryPoint[]; metric: Metric; end: number | null; windowMs: number; label: string }) {
  const m = METRIC[p.metric];
  return <Sparkline points={p.points} pick={m.pick} end={p.end} windowMs={p.windowMs} min={m.min} max={m.max} width={150} height={36} fluid label={`${p.label}, ${m.axis}`} />;
}
