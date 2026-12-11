"use client";

import { FIELD_LENGTH_M, FIELD_WIDTH_M, YARD_M, type FieldCalibration } from "@kinetics/field";
import { placeLabels, textWidth, trailSegments, type LabelRequest, type MarkerSpot } from "@/lib/field-layout";
import { attentionOf, type DeviceView, type HistoryPoint } from "@/lib/live-state";
import { directionOf, teamStyle, type TeamStyle } from "@/lib/live-view";
import { ConceptField, PAD, attentionText, speedText } from "../concepts/shared";

/*
 * P04-M01 production field: the approved P02-M03 field (docs/design/live-session.md §4)
 * with team marker styles, movement direction and accuracy rings for everyone
 * (docs/design/live-coaching.md).
 */

const R = 1.9; // marker radius, metres on the field
const HIT_R = 3.2; // invisible touch target around each marker (≈ 44 px on an iPad field)
export const TRAIL_MS = 10_000;
const BOUNDS = { x: -PAD, y: -PAD, w: FIELD_LENGTH_M + 2 * PAD, h: FIELD_WIDTH_M + 2 * PAD };
/** Painted yard numbers: labels keep off them. */
const YARD_NUMBERS = Array.from({ length: 9 }, (_, i) => ({ x: (20 + i * 10) * YARD_M - 2.6, y: FIELD_WIDTH_M - 5.6, w: 5.2, h: 2.8 }));

export type Trails = "off" | "on";
export type Labels = "number" | "speed";
export type Accuracy = "selected" | "all";

export const onField = (d: DeviceView) => {
  const f = d.lastFix;
  return f !== null && f.x >= BOUNDS.x && f.x <= BOUNDS.x + BOUNDS.w && f.y >= BOUNDS.y && f.y <= BOUNDS.y + BOUNDS.h;
};

export function LiveField(p: {
  list: DeviceView[];
  history: Record<string, HistoryPoint[]>;
  end: number | null;
  now: number;
  sel: string | null;
  onSelect: (id: string) => void;
  trails: Trails;
  labels: Labels;
  accuracy: Accuracy;
  /** Athletes outside the group filter are dimmed, never removed. */
  inFilter: (d: DeviceView) => boolean;
  teams: string[];
  calibration: Pick<FieldCalibration, "bearingDeg"> | null;
}) {
  const drawn = p.list.filter(onField);
  const notDrawn = p.list.filter((d) => !onField(d));
  // Draw order: in the filter last (on top), then those needing attention, then the selected one.
  const rank = (d: DeviceView) => (d.deviceId === p.sel ? 3 : (p.inFilter(d) ? 1 : 0) + (attentionOf(d) ? 0.5 : 0));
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
  if (p.labels === "speed") for (const d of drawn) if (!text.has(d.deviceId) && p.inFilter(d)) text.set(d.deviceId, { kind: "speed", s: speedText(d.latest?.speed) });
  const SIZE = { plate: { f: 1.45, h: 2.3, pad: 1.2 }, tag: { f: 1.2, h: 1.9, pad: 1.0 }, speed: { f: 1.35, h: 1.7, pad: 0.6 } };
  const requests: LabelRequest[] = [...text.entries()].map(([id, t]) => ({ id, w: textWidth(t.s.length, SIZE[t.kind].f) + SIZE[t.kind].pad, h: SIZE[t.kind].h }));
  const { placed, hidden } = placeLabels(spots, requests, BOUNDS, YARD_NUMBERS);

  const ringFor = (d: DeviceView) => !attentionOf(d) && d.latest?.hAcc != null && (p.accuracy === "all" ? p.inFilter(d) : d.deviceId === p.sel);
  const attention = p.list.filter(attentionOf);
  const summary =
    `Field. ${drawn.length} of ${p.list.length} athletes drawn.` +
    (p.teams.length >= 2 ? ` Dark markers: ${p.teams[0]}. Light markers: ${p.teams[1]}.` : "") +
    (attention.length ? ` Needs attention: ${attention.map((d) => `#${d.marker} ${attentionText(d, p.now)}`).join(", ")}.` : " All live.") +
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
                strokeOpacity={(p.inFilter(d) ? 1 : 0.25) * (0.95 - 0.7 * s.age01)}
              />
            )),
          )}
        {drawn.filter(ringFor).map((d) => (
          <circle
            key={`acc-${d.deviceId}`}
            cx={d.lastFix!.x}
            cy={d.lastFix!.y}
            r={d.latest!.hAcc!}
            fill="none"
            stroke="var(--r-acc)"
            strokeWidth={0.2}
            strokeDasharray="0.6 0.45"
            data-testid="accuracy-ring"
            data-device={d.deviceId}
          />
        ))}
        {ordered.map((d) => (
          <Marker
            key={d.deviceId}
            d={d}
            style={teamStyle(d.team, p.teams)}
            direction={p.calibration ? directionOf(d, p.calibration) : null}
            selected={d.deviceId === p.sel}
            dim={!p.inFilter(d)}
            onSelect={() => p.onSelect(d.deviceId)}
          />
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
        // Below the field, not over it: athletes in the team area beside the sideline sit where an overlay would be.
        <p className="mt-1.5 inline-block rounded-full px-3 py-1 text-xs font-semibold num" style={{ background: "var(--warn-bg)", color: "var(--warn-fg)" }} data-testid="not-on-field">
          Not on the field: {notDrawn.map((d) => `#${d.marker} ${d.lastFix ? "outside the drawn area" : "no position yet"}`).join(", ")}
        </p>
      )}
      <p className="text-xs muted mt-1.5" data-testid="field-legend">
        <b>Filled</b> = live position · <b>hollow, dashed</b> = last known position (stale, offline or no fix) · <b>pointer</b> = direction the device reports
        {p.teams.length >= 2 && (
          <>
            {" "}· <TeamSwatch style="dark" /> {p.teams[0]} · <TeamSwatch style="light" /> {p.teams[1]}
            {p.teams.length > 2 && <> · other teams dark (see the roster)</>}
          </>
        )}
        {p.accuracy === "all" && <> · dashed yellow ring = reported position accuracy</>}
        {p.trails === "on" && <> · yellow = the last {TRAIL_MS / 1000} s of received positions, not a prediction</>}
        {hidden.length > 0 && <> · {hidden.length} label{hidden.length > 1 ? "s" : ""} hidden where athletes overlap (see the roster)</>}
      </p>
    </div>
  );
}

/**
 * A small marker swatch for legends, the roster and the detail: a marker as it looks
 * on the turf (the field is identical in every theme), so dark and light read the
 * same in Light, Dark and Outdoor. Shape and lightness, not hue.
 */
export function TeamSwatch({ style }: { style: TeamStyle }) {
  const dark = style === "dark";
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden className="inline-block align-[-3px] shrink-0">
      <rect x="0" y="0" width="16" height="16" rx="3" fill="var(--r-turf)" />
      <circle cx="8" cy="8" r="5" fill={dark ? "var(--r-mk-fill)" : "var(--r-mk2-fill)"} stroke={dark ? "var(--r-mk-ring)" : "var(--r-mk2-ring)"} strokeWidth="1.5" />
    </svg>
  );
}

/**
 * One athlete. Shape carries state: filled = live; hollow dashed = last known only.
 * Fill carries the team (dark or light) when there are two teams. A pointer on the
 * ring shows the direction the device reports, only while live and moving.
 * Not focusable: the roster is the keyboard path.
 */
function Marker(p: { d: DeviceView; style: TeamStyle; direction: number | null; selected: boolean; dim: boolean; onSelect: () => void }) {
  const { d } = p;
  const { x, y } = d.lastFix!;
  const a = attentionOf(d);
  const light = p.style === "light";
  const fill = a ? "var(--r-surround)" : light ? "var(--r-mk2-fill)" : "var(--r-mk-fill)";
  const ring = a ? "var(--r-attn)" : light ? "var(--r-mk2-ring)" : "var(--r-mk-ring)";
  const num = a ? "var(--r-attn)" : light ? "var(--r-mk2-text)" : "var(--r-mk-text)";
  let pointer: string | null = null;
  if (p.direction !== null) {
    const r = (p.direction * Math.PI) / 180;
    const [ux, uy, vx, vy] = [Math.cos(r), Math.sin(r), -Math.sin(r), Math.cos(r)];
    const tip = R + 1.35;
    const base = R + 0.15;
    pointer = `${x + ux * tip},${y + uy * tip} ${x + ux * base + vx * 0.75},${y + uy * base + vy * 0.75} ${x + ux * base - vx * 0.75},${y + uy * base - vy * 0.75}`;
  }
  return (
    <g data-testid="athlete-dot" data-device={d.deviceId} data-state={a ?? "live"} data-team-style={p.style} data-dim={p.dim ? "true" : undefined} opacity={p.dim ? 0.3 : 1} onClick={p.onSelect} style={{ cursor: "pointer" }}>
      <circle cx={x} cy={y} r={HIT_R} fill="transparent" />
      {p.selected && <circle cx={x} cy={y} r={R + 0.75} fill="none" stroke="var(--r-sel)" strokeWidth={0.5} />}
      {pointer && <polygon points={pointer} fill="var(--r-dir)" stroke="var(--r-surround)" strokeWidth={0.12} strokeLinejoin="round" data-testid="direction" />}
      <circle cx={x} cy={y} r={R} fill={fill} fillOpacity={a ? 0.75 : 1} stroke={ring} strokeWidth={a ? 0.4 : 0.28} strokeDasharray={a ? "0.6 0.42" : undefined} />
      <text x={x} y={y + R * 0.38} fontSize={R * 1.05} fontWeight={800} textAnchor="middle" fill={num} fontFamily="Inter Variable, Inter, system-ui, sans-serif">
        {d.marker}
      </text>
    </g>
  );
}
