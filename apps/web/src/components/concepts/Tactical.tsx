"use client";

import { HrTag } from "../HrProvenance";
import { useState } from "react";
import { DASH, fmtAccuracy, fmtAge } from "@/lib/format";
import { attentionOf } from "@/lib/live-state";
import type { ConceptProps } from "./ConceptPage";
import { ConceptField, ConceptMarker, ConceptNote, Segmented, ageOf, attentionText, historyEnd, speedText } from "./shared";

type Labels = "number" | "speed";
type Show = "all" | "attention";

const TRAIL_MS = 10_000;

/**
 * Concept B — Tactical board. The field fills the screen like a magnetic board;
 * markers carry the story, trails show recent movement, numbers appear on demand.
 */
export function Tactical({ live }: ConceptProps) {
  const { list, now, history } = live;
  const [sel, setSel] = useState<string | null>(null);
  const [trails, setTrails] = useState<"on" | "off">("on");
  const [labels, setLabels] = useState<Labels>("number");
  const [show, setShow] = useState<Show>("all");
  const end = historyEnd(history);
  const selected = list.find((d) => d.deviceId === sel) ?? null;
  const toggle = (id: string) => setSel((s) => (s === id ? null : id));

  return (
    <div className="px-4 pb-3 flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-2">
        <Segmented label="Trails" options={[{ id: "on", label: "Trails 10 s", tip: "Trails 10 s: draw a line through each athlete's positions from the last 10 seconds" }, { id: "off", label: "No trails", tip: "No trails: draw only each athlete's current marker" }]} value={trails} onChange={setTrails} />
        <Segmented label="Marker labels" options={[{ id: "number", label: "Numbers", tip: "Numbers: label markers with the athlete's number only" }, { id: "speed", label: "+ Speed", tip: "+ Speed: also show each athlete's current speed in mph on the field" }]} value={labels} onChange={setLabels} />
        <Segmented label="Show" options={[{ id: "all", label: "Everyone", tip: "Everyone: draw every athlete at full strength" }, { id: "attention", label: "Needs attention", tip: "Needs attention: fade athletes who are live with a position fix, so stale, offline and no-fix athletes stand out" }]} value={show} onChange={setShow} />
        <span className="text-xs muted ml-auto">Tap a player for detail.</span>
      </div>

      <div className="relative">
        <ConceptField tone="rich" label={`Tactical board with ${list.length} athletes. Select a marker for its values.`}>
          {trails === "on" &&
            end !== null &&
            list.map((d) => {
              const pts = (history[d.deviceId] ?? []).filter((h) => h.t >= end - TRAIL_MS && h.x !== null && h.y !== null);
              if (pts.length < 2) return null;
              return (
                <polyline
                  key={`t-${d.deviceId}`}
                  data-testid="trail"
                  points={pts.map((h) => `${h.x},${h.y}`).join(" ")}
                  fill="none"
                  stroke="var(--trail)"
                  strokeOpacity={show === "attention" && !attentionOf(d) ? 0.12 : 0.6}
                  strokeWidth={0.25}
                  strokeLinejoin="round"
                  strokeLinecap="round"
                />
              );
            })}
          {list.map((d) => {
            const a = attentionOf(d);
            return (
              <ConceptMarker
                key={d.deviceId}
                d={d}
                tone="rich"
                r={1.9}
                selected={d.deviceId === sel}
                dim={show === "attention" && !a}
                label={labels === "speed" ? (a ? DASH : speedText(d.latest?.speed)) : null}
                tag={a ? attentionText(d, now) : null}
                onSelect={() => toggle(d.deviceId)}
              />
            );
          })}
        </ConceptField>

        {selected && (
          <aside
            aria-label={`Athlete #${selected.marker}`}
            data-testid="athlete-detail"
            className="card absolute top-3 right-3 w-64 p-3 shadow-lg text-sm"
          >
            <div className="flex items-baseline justify-between">
              <b className="text-xl num">#{selected.marker}</b>
              <button type="button" className="min-h-11 px-2 muted" onClick={() => setSel(null)} aria-label="Close detail" data-tip="Close: hide this athlete's card and clear the selection">✕</button>
            </div>
            <div className="muted mb-2">{selected.athleteLabel}</div>
            <div className="text-4xl font-semibold num leading-none mb-2">
              {speedText(selected.latest?.speed)}<span className="text-base muted"> mph</span>
            </div>
            <div className="grid grid-cols-2 gap-x-3 num">
              <span className="muted">Status</span><span style={{ color: attentionOf(selected) ? "var(--attn)" : "var(--up)" }}>{attentionText(selected, now) ?? "live"}</span>
              <span className="muted">Heart rate</span><span>{!selected.capabilities.hr ? `${DASH} no sensor` : selected.latest?.hr == null ? DASH : <>{Math.round(selected.latest.hr)} bpm<HrTag sample={selected.latest} /></>}</span>
              <span className="muted">Position</span><span>{selected.latest === null ? DASH : selected.latest.x === null ? "no fix" : fmtAccuracy(selected.latest.hAcc)}</span>
              <span className="muted">Last seen</span><span>{ageOf(selected, now) === null ? DASH : fmtAge(ageOf(selected, now)!)}</span>
            </div>
          </aside>
        )}
      </div>
      <p className="text-xs muted">
        Legend: <b>filled</b> = live position · <b>hollow, dashed</b> = last known position (stale, offline or no fix) · yellow line = the
        last {TRAIL_MS / 1000} s of received positions, not a prediction.
      </p>
      <ConceptNote>
        Concept B preview. The field is the whole interface; numbers appear on a marker only when asked, and a tapped
        player opens one card. Positions step from sample to sample; nothing is interpolated.
      </ConceptNote>
    </div>
  );
}
