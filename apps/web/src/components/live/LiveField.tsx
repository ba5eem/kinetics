"use client";

import { useEffect, useRef, useState, type KeyboardEvent, type MouseEvent, type PointerEvent, type ReactNode } from "react";
import { FIELD_WIDTH_M, YARD_M, type FieldCalibration } from "@kinetics/field";
import { fmtAccuracy } from "@/lib/format";
import { placeLabels, textWidth, type LabelRequest, type MarkerSpot } from "@/lib/field-layout";
import {
  COVERAGE_CELL_M,
  COVERAGE_COLS,
  COVERAGE_ROWS,
  HISTORY_MS,
  HR_BANDS,
  MIN_SPACING,
  SPEED_BANDS,
  accuracySummary,
  coverageCellText,
  coverageOf,
  spacingOf,
  spacingPoints,
  trailRuns,
  ydText,
  type Availability,
  type Band,
  type FieldMode,
  type HistoryWindow,
} from "@/lib/field-modes";
import { FIELD_BOUNDS, FULL_VIEW, ZOOM_STEP, centreOn, fitTo, inBox, nextAthlete, panBy, viewBoxOf, viewForKey, zoomAt, zoomText, type FieldView } from "@/lib/field-view";
import { attentionOf, type DeviceView, type HistoryPoint } from "@/lib/live-state";
import { directionOf, teamStyle, type TeamStyle } from "@/lib/live-view";
import { ConceptField, attentionText, speedText } from "../concepts/shared";
import { InfoRow, ToolRow } from "./FieldLayout";

/*
 * The production field (P04-M01, docs/design/live-coaching.md) with the P04-M02
 * field interactions (docs/design/field-interactions.md): pan and zoom by mouse,
 * touch and keyboard; keyboard selection; isolation; movement history; speed and
 * heart-rate bands; coverage; formation spacing; accuracy.
 */

const R = 1.9; // marker radius, metres on the field at zoom 1
const HIT_R = 3.2; // reach around each marker in field units (≈ 44 px across on an iPad field at zoom 1)
const TAP_PX = 22; // and never less than 22 px on screen, whatever the screen size (44 px targets)
const BOUNDS = FIELD_BOUNDS;
/** Painted yard numbers: labels keep off them. */
const YARD_NUMBERS = Array.from({ length: 9 }, (_, i) => ({ x: (20 + i * 10) * YARD_M - 2.6, y: FIELD_WIDTH_M - 5.6, w: 5.2, h: 2.8 }));
/** A pointer that moves less than this (CSS px) is a tap or click, not a drag. */
const DRAG_PX = 6;

export type Labels = "number" | "speed";
export type Accuracy = "selected" | "all";
export type Others = "dim" | "hide";

export const onField = (d: DeviceView) => {
  const f = d.lastFix;
  return f !== null && f.x >= BOUNDS.x && f.x <= BOUNDS.x + BOUNDS.w && f.y >= BOUNDS.y && f.y <= BOUNDS.y + BOUNDS.h;
};

const hrLabel = (d: DeviceView) => (!d.capabilities.hr ? "no HR" : d.latest?.hr == null ? "—" : `${Math.round(d.latest.hr)}`);

export function LiveField(p: {
  list: DeviceView[];
  history: Record<string, HistoryPoint[]>;
  end: number | null;
  now: number;
  sel: string | null;
  onSelect: (id: string) => void;
  labels: Labels;
  accuracy: Accuracy;
  /** Athletes outside the group filter are dimmed, or hidden when `others` is "hide". */
  inFilter: (d: DeviceView) => boolean;
  others: Others;
  /** When set, only these athletes are drawn (athlete isolation). */
  isolated: string[] | null;
  teams: string[];
  calibration: Pick<FieldCalibration, "bearingDeg"> | null;
  mode: FieldMode;
  historyWindow: HistoryWindow;
  /** Replay (P06-M01): a movement-history length that overrides `historyWindow` (e.g. "since the range start"), and how to say it. */
  historyMs?: number;
  historyText?: string;
  avail: Availability;
  /** Heart rate in this session is simulated: say so wherever bpm is drawn (P03-M03 labelling). */
  simulatedHr: boolean;
  /** Toolbar rows drawn above the View row (mode, drawing, filters). */
  toolbar?: ReactNode;
  /** Extra controls at the end of the View row (field size). */
  viewExtra?: ReactNode;
  /** Extra rows at the end of the information panel. */
  info?: ReactNode;
  /** #8: the viewer's live stream is lost; markers are last known positions. Said in words over the field. */
  streamNote?: string | null;
}) {
  const [view, setView] = useState<FieldView>(FULL_VIEW);
  const [announce, setAnnounce] = useState("");
  const box = viewBoxOf(view);
  const k = 1 / view.zoom; // markers, labels and lines keep their size on screen while zooming
  const r = R * k;

  const drawnAll = p.list.filter(onField);
  const notDrawn = p.list.filter((d) => !onField(d));
  const notDrawnText = notDrawn.map((d) => `#${d.marker} ${d.lastFix ? "outside the drawn area" : "no position yet"}`).join(", ");
  const visible = (d: DeviceView) => (p.isolated ? p.isolated.includes(d.deviceId) : p.others === "hide" ? p.inFilter(d) || d.deviceId === p.sel : true);
  const drawn = drawnAll.filter(visible);
  /** The group the modes measure: drawn and in the filter. */
  const group = drawn.filter((d) => p.isolated !== null || p.inFilter(d));
  const inView = drawn.filter((d) => inBox(box, d.lastFix!.x, d.lastFix!.y, r));
  const rank = (d: DeviceView) => (d.deviceId === p.sel ? 3 : (p.inFilter(d) ? 1 : 0) + (attentionOf(d) ? 0.5 : 0));
  const ordered = [...drawn].sort((a, b) => rank(a) - rank(b));
  const dimmed = (d: DeviceView) => p.isolated === null && !p.inFilter(d);

  // One label per marker in view, most important first: selected plate, attention tags, then values.
  const spots: MarkerSpot[] = inView.map((d) => ({ id: d.deviceId, x: d.lastFix!.x, y: d.lastFix!.y, r }));
  const text = new Map<string, { kind: "plate" | "tag" | "value"; s: string }>();
  const sel = drawn.find((d) => d.deviceId === p.sel);
  const valueOf = (d: DeviceView) => (p.mode === "hr" ? hrLabel(d) : speedText(d.latest?.speed));
  if (sel && inView.includes(sel)) {
    const a = attentionOf(sel);
    text.set(sel.deviceId, { kind: "plate", s: `#${sel.marker} · ${a ? attentionText(sel, p.now) : p.mode === "hr" ? `${hrLabel(sel)} BPM${p.simulatedHr ? " SIM" : ""}` : `${speedText(sel.latest?.speed)} MPH`}` });
  }
  for (const d of inView) if (!text.has(d.deviceId) && attentionOf(d)) text.set(d.deviceId, { kind: "tag", s: attentionText(d, p.now)! });
  const showValues = p.mode === "speed" || p.mode === "hr" || (p.mode === "positions" && p.labels === "speed");
  if (showValues) for (const d of inView) if (!text.has(d.deviceId) && !dimmed(d)) text.set(d.deviceId, { kind: "value", s: valueOf(d) });
  const SIZE = { plate: { f: 1.45, h: 2.3, pad: 1.2 }, tag: { f: 1.2, h: 1.9, pad: 1.0 }, value: { f: 1.35, h: 1.7, pad: 0.6 } };
  const requests: LabelRequest[] = [...text.entries()].map(([id, t]) => ({ id, w: (textWidth(t.s.length, SIZE[t.kind].f) + SIZE[t.kind].pad) * k, h: SIZE[t.kind].h * k }));
  const { placed, hidden } = placeLabels(spots, requests, box, YARD_NUMBERS);

  const ringFor = (d: DeviceView) => !attentionOf(d) && d.latest?.hAcc != null && (p.accuracy === "all" ? !dimmed(d) : d.deviceId === p.sel);

  // Movement history: a window chosen by the coach; speed and heart-rate modes colour it by band.
  // In coverage mode the window sets the coverage period and no trails are drawn over the squares.
  const windowMs = p.mode === "coverage" ? 0 : (p.historyMs ?? HISTORY_MS[p.historyWindow]);
  const bands: Band[] | null = p.mode === "speed" ? SPEED_BANDS : p.mode === "hr" ? HR_BANDS : null;
  const pick = p.mode === "speed" ? (h: HistoryPoint) => h.speed : p.mode === "hr" ? (h: HistoryPoint) => h.hr : null;

  // Coverage and spacing measure the group (filter and isolation), never the dimmed athletes.
  // An explicit window of zero (replay, at the start of a range) is a window of zero, not "unspecified" (#25).
  const coverWindow = p.historyMs ?? (HISTORY_MS[p.historyWindow] || HISTORY_MS["3m"]);
  const coverage = p.mode === "coverage" && p.end !== null ? coverageOf(group.map((d) => p.history[d.deviceId] ?? []), p.end, coverWindow) : null;
  const groupTeams = new Set(group.map((d) => d.team));
  const mixedTeams = p.teams.length >= 2 && groupTeams.size > 1;
  const spacing = p.mode === "spacing" && !mixedTeams ? spacingOf(spacingPoints(group)) : null;

  const acc = accuracySummary(drawn);
  const attention = p.list.filter(attentionOf);
  const summary =
    `Field${view.zoom > 1 ? `, zoomed ${zoomText(view.zoom)}` : ""}. ${drawn.length} of ${p.list.length} athletes drawn` +
    (p.isolated ? " (isolated)" : "") +
    "." +
    (p.teams.length >= 2 ? ` Dark markers: ${p.teams[0]}. Light markers: ${p.teams[1]}.` : "") +
    (attention.length ? ` Needs attention: ${attention.map((d) => `#${d.marker} ${attentionText(d, p.now)}`).join(", ")}.` : " All live.") +
    " The roster lists every athlete with the same values.";

  // ---- Pan and zoom: mouse, touch, keyboard ----
  const svgRef = useRef<SVGSVGElement>(null);
  const wrapRef = useRef<HTMLDivElement>(null);
  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const gesture = useRef<{ start: FieldView; mid: { x: number; y: number }; dist: number; moved: boolean } | null>(null);
  const suppressClick = useRef(false);
  const viewRef = useRef(view);
  useEffect(() => {
    viewRef.current = view;
  }, [view]);

  /** Client px → field metres, through the current view. */
  const toField = (cx: number, cy: number, v: FieldView = viewRef.current) => {
    const rect = svgRef.current!.getBoundingClientRect();
    const b = viewBoxOf(v);
    // The SVG keeps its aspect ratio inside its box (preserveAspectRatio "meet"): when the box is
    // wider or taller than the field, the field is centred with bands either side (P04-M03 fix).
    const scale = Math.max(b.w / rect.width, b.h / rect.height); // field units per CSS pixel
    const ox = (rect.width - b.w / scale) / 2;
    const oy = (rect.height - b.h / scale) / 2;
    return { x: b.x + (cx - rect.left - ox) * scale, y: b.y + (cy - rect.top - oy) * scale, scale };
  };
  /** A click or tap selects the nearest shown athlete within reach (at least 22 px, so a 44 px target), even on a small screen. */
  const onFieldClick = (e: MouseEvent<HTMLDivElement>) => {
    if (!svgRef.current) return;
    const f = toField(e.clientX, e.clientY);
    const reach = Math.max(TAP_PX * f.scale, HIT_R * k);
    let best: DeviceView | null = null;
    let bestD = Infinity;
    for (const d of ordered) {
      const dist = Math.hypot(d.lastFix!.x - f.x, d.lastFix!.y - f.y);
      if (dist <= reach && dist <= bestD) [best, bestD] = [d, dist]; // later markers are drawn on top: they win ties
    }
    if (best) p.onSelect(best.deviceId);
  };
  const startGesture = () => {
    const pts = [...pointers.current.values()];
    const mid = { x: pts.reduce((s, q) => s + q.x, 0) / pts.length, y: pts.reduce((s, q) => s + q.y, 0) / pts.length };
    const dist = pts.length >= 2 ? Math.hypot(pts[0]!.x - pts[1]!.x, pts[0]!.y - pts[1]!.y) : 0;
    gesture.current = { start: viewRef.current, mid, dist, moved: gesture.current?.moved ?? false };
  };
  const onPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    if (e.pointerType === "mouse" && e.button !== 0) return;
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pointers.current.size === 1) {
      gesture.current = null;
      suppressClick.current = false; // a click belongs to the gesture that just ended, never a later one
    }
    startGesture();
  };
  const onPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    if (!pointers.current.has(e.pointerId) || !gesture.current || !svgRef.current) return;
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const g = gesture.current;
    const pts = [...pointers.current.values()];
    const mid = { x: pts.reduce((s, q) => s + q.x, 0) / pts.length, y: pts.reduce((s, q) => s + q.y, 0) / pts.length };
    if (!g.moved) {
      if (Math.hypot(mid.x - g.mid.x, mid.y - g.mid.y) < DRAG_PX && pts.length < 2) return;
      if (pts.length < 2 && g.start.zoom <= 1) return; // nothing to pan at the whole-field view: let the page scroll
      g.moved = true;
      try {
        wrapRef.current?.setPointerCapture(e.pointerId); // keep receiving the drag outside the field
      } catch {
        // a pointer the browser no longer tracks: the drag still works while it stays on the field
      }
    }
    const anchor = toField(g.mid.x, g.mid.y, g.start);
    let v = g.start;
    if (pts.length >= 2 && g.dist > 0) {
      const dist = Math.hypot(pts[0]!.x - pts[1]!.x, pts[0]!.y - pts[1]!.y);
      v = zoomAt(v, dist / g.dist, anchor.x, anchor.y);
    }
    const scale = toField(0, 0, v).scale;
    setView(panBy(v, -(mid.x - g.mid.x) * scale, -(mid.y - g.mid.y) * scale));
  };
  const onPointerUp = (e: PointerEvent<HTMLDivElement>) => {
    if (!pointers.current.delete(e.pointerId)) return;
    if (gesture.current?.moved) suppressClick.current = true;
    if (pointers.current.size > 0) startGesture();
    else gesture.current = null;
  };

  // Ctrl/⌘ + scroll (and a trackpad pinch, which browsers send as Ctrl + wheel) zooms at the pointer.
  // A plain scroll keeps scrolling the page.
  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const wheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      const f = toField(e.clientX, e.clientY);
      setView((v) => zoomAt(v, Math.exp(-e.deltaY * 0.01), f.x, f.y));
    };
    el.addEventListener("wheel", wheel, { passive: false });
    return () => el.removeEventListener("wheel", wheel);
  }, []);

  const keyOrder = drawn.filter((d) => !dimmed(d)).map((d) => d.deviceId);
  const selectByKey = (dir: 1 | -1) => {
    const id = nextAthlete(keyOrder, p.sel, dir);
    if (!id) return;
    p.onSelect(id);
    const d = drawn.find((x) => x.deviceId === id)!;
    setAnnounce(`Selected #${d.marker}${d.team ? `, ${d.team}` : ""}${d.playingPosition ? ` ${d.playingPosition}` : ""}.`);
    if (!inBox(viewBoxOf(viewRef.current), d.lastFix!.x, d.lastFix!.y)) setView((v) => centreOn(v, d.lastFix!.x, d.lastFix!.y, v.zoom));
  };
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.altKey || e.ctrlKey || e.metaKey) return;
    if (e.key === "]" || e.key === "[") {
      e.preventDefault();
      selectByKey(e.key === "]" ? 1 : -1);
      return;
    }
    if ((e.key === "c" || e.key === "C") && sel) {
      e.preventDefault();
      setView((v) => centreOn(v, sel.lastFix!.x, sel.lastFix!.y));
      return;
    }
    const next = viewForKey(view, e.key);
    if (next) {
      e.preventDefault();
      setView(next);
      setAnnounce(next.zoom === 1 ? "Whole field." : `Zoom ${zoomText(next.zoom)}.`);
    }
  };

  // "Fit" frames the group's positions and, when history is drawn, the history too.
  const fitPoints = () => {
    const pts: { x: number; y: number }[] = group.flatMap((d) => (d.lastFix ? [d.lastFix] : []));
    if (windowMs > 0 && p.end !== null)
      for (const d of group)
        for (const h of p.history[d.deviceId] ?? []) if (h.t >= p.end - windowMs && h.x !== null && h.y !== null) pts.push({ x: h.x, y: h.y });
    return pts;
  };
  const groupPoints = group.flatMap((d) => (d.lastFix ? [d.lastFix] : []));
  const ctl = "min-h-11 min-w-11 rounded-full px-3 text-sm font-semibold";
  const outline = { border: "var(--border-w) solid var(--border)", color: "var(--text)" } as const;

  // On a phone the field comes first and its toolbar follows it, so the field is on screen without scrolling (D-034).
  return (
    <div className="relative flex flex-col gap-2">
      <div className="card ruled max-sm:order-2" data-testid="field-toolbar">
        {p.toolbar}
        <ToolRow label="View" group="Field view and size">
          <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Zoom" data-testid="zoom-controls">
            <button type="button" className={ctl} style={outline} aria-label="Zoom out" data-tip="Zoom out: show more of the field (keyboard: −)" disabled={view.zoom <= 1} onClick={() => setView((v) => zoomAt(v, 1 / ZOOM_STEP))}>−</button>
            <span className="num text-sm min-w-10 text-center" data-testid="zoom-level" aria-live="polite" data-tip="Current zoom: 1.0× is the whole field">{zoomText(view.zoom)}</span>
            <button type="button" className={ctl} style={outline} aria-label="Zoom in" data-tip="Zoom in on the centre of the view (keyboard: +; or Ctrl + scroll, or pinch, at a point)" disabled={view.zoom >= 6} onClick={() => setView((v) => zoomAt(v, ZOOM_STEP))}>+</button>
            <button type="button" className={ctl} style={outline} data-tip="Whole field: zoom back out to show the entire field (keyboard: 0)" disabled={view.zoom <= 1} onClick={() => setView(FULL_VIEW)}>Whole field</button>
            <button type="button" className={ctl} style={outline} data-tip={`Fit: zoom to frame the ${p.isolated ? "isolated" : "shown"} athletes${windowMs > 0 ? " and their movement history" : ""}`} disabled={groupPoints.length === 0} onClick={() => setView(fitTo(fitPoints(), 4))}>
              Fit {p.isolated ? "isolated" : "shown"}
            </button>
            {sel && (
              <button type="button" className={ctl} style={outline} data-tip={`Centre the view on #${sel.marker}, keeping the zoom (keyboard: C)`} onClick={() => setView((v) => centreOn(v, sel.lastFix!.x, sel.lastFix!.y))}>
                Centre on #{sel.marker}
              </button>
            )}
          </div>
          {p.viewExtra}
        </ToolRow>
      </div>

      {p.streamNote && (
        <p className="max-sm:order-1 text-sm font-semibold px-3 py-1.5 rounded-lg" style={{ background: "var(--warn-bg)", color: "var(--warn-fg)" }} data-testid="field-stream-note">
          Field shows last known positions. {p.streamNote.replace(/^⚠ /, "")}
        </p>
      )}
      <div
        ref={wrapRef}
        tabIndex={0}
        role="group"
        aria-label="Field. Keyboard: arrow keys move, plus and minus zoom, 0 shows the whole field, ] and [ select the next or previous athlete, C centres on the selected athlete, Escape clears the selection."
        className="max-sm:order-1 rounded-[14px] focus-visible:outline-4 focus-visible:outline-offset-2"
        style={{ touchAction: view.zoom > 1 ? "none" : "pan-y", outlineColor: "var(--sel)", cursor: view.zoom > 1 ? "grab" : undefined }}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        onClickCapture={(e) => {
          if (suppressClick.current) {
            suppressClick.current = false;
            e.stopPropagation();
            e.preventDefault();
          }
        }}
        onClick={onFieldClick}
        onKeyDown={onKeyDown}
        data-testid="field-surface"
        data-zoom={view.zoom.toFixed(2)}
      >
        <ConceptField tone="rich" label={summary} viewBox={box} svgRef={svgRef} className="max-h-[var(--field-max-h,calc(100dvh-330px))] sm:min-h-[220px] select-none">
          {coverage && coverage.maxS > 0 && <CoverageCells c={coverage} k={k} />}
          {windowMs > 0 &&
            p.end !== null &&
            drawn.map((d) =>
              trailRuns(p.history[d.deviceId] ?? [], p.end!, windowMs, pick, bands).map((run, i) => (
                <polyline
                  key={`${d.deviceId}-${i}`}
                  data-testid="trail"
                  data-band={run.band ?? undefined}
                  points={run.pts.join(" ")}
                  fill="none"
                  stroke={bands ? (run.band === null ? "var(--r-band-none)" : `var(--r-band-${run.band})`) : "var(--trail)"}
                  strokeWidth={(bands ? (run.band === null ? 0.16 : bands[run.band]!.width) : 0.3) * k}
                  strokeDasharray={bands && run.band === null ? `${0.5 * k} ${0.4 * k}` : undefined}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  strokeOpacity={(dimmed(d) ? 0.25 : 1) * (0.95 - 0.7 * run.age01)}
                />
              )),
            )}
          {spacing && <SpacingShape s={spacing} k={k} />}
          {drawn.filter(ringFor).map((d) => (
            <circle
              key={`acc-${d.deviceId}`}
              cx={d.lastFix!.x}
              cy={d.lastFix!.y}
              r={d.latest!.hAcc!}
              fill="none"
              stroke="var(--r-acc)"
              strokeWidth={0.2 * k}
              strokeDasharray={`${0.6 * k} ${0.45 * k}`}
              data-testid="accuracy-ring"
              data-device={d.deviceId}
            />
          ))}
          {ordered.map((d) => (
            <Marker
              key={d.deviceId}
              d={d}
              k={k}
              style={teamStyle(d.team, p.teams)}
              direction={p.calibration ? directionOf(d, p.calibration) : null}
              selected={d.deviceId === p.sel}
              dim={dimmed(d)}
            />
          ))}
          {placed.map((l) => {
            const t = text.get(l.id)!;
            const z = SIZE[t.kind];
            const cx = l.box.x + l.box.w / 2;
            const base = l.box.y + l.box.h / 2 + z.f * k * 0.36;
            if (t.kind === "value")
              return (
                <text key={l.id} x={cx} y={base} fontSize={z.f * k} fontWeight={700} textAnchor="middle" fill="var(--r-num)" stroke="var(--r-surround)" strokeWidth={0.45 * k} paintOrder="stroke" fontFamily="IBM Plex Mono, ui-monospace, monospace" data-testid={p.mode === "hr" ? "hr-label" : "speed-label"}>
                  {t.s}
                </text>
              );
            const plate = t.kind === "plate";
            return (
              <g key={l.id} data-testid={plate ? "selected-plate" : "attention-tag"}>
                <rect x={l.box.x} y={l.box.y} width={l.box.w} height={l.box.h} rx={plate ? 0.35 * k : l.box.h / 2} fill={plate ? "var(--r-plate-bg)" : "var(--warn-bg)"} />
                <text x={cx} y={base} fontSize={z.f * k} fontWeight={800} textAnchor="middle" fill={plate ? "var(--r-plate-fg)" : "var(--warn-fg)"} fontFamily={plate ? "IBM Plex Mono, ui-monospace, monospace" : "Inter Variable, Inter, system-ui, sans-serif"}>
                  {t.s}
                </text>
              </g>
            );
          })}
        </ConceptField>
      </div>
      <p className="sr-only max-sm:order-1" aria-live="polite" data-testid="field-announce">{announce}</p>

      <div className="card ruled max-sm:order-3" data-testid="field-info" aria-label="About the field" role="group">
        <InfoRow label="Legend">
          <span className="muted" data-testid="field-legend">
            <b>Filled</b> = live position · <b>hollow, dashed</b> = last known position (stale, offline or no fix) · <b>pointer</b> = direction the device reports
            {p.teams.length >= 2 && (
              <>
                {" "}· <TeamSwatch style="dark" /> {p.teams[0]} · <TeamSwatch style="light" /> {p.teams[1]}
                {p.teams.length > 2 && <> · other teams dark (see the roster)</>}
              </>
            )}
            {p.accuracy === "all" && <> · dashed yellow ring = reported position accuracy</>}
            {windowMs > 0 && !bands && <> · yellow = {p.historyText ?? `the last ${p.historyWindow === "10s" ? "10 s" : p.historyWindow === "1m" ? "minute" : "3 minutes"}`} of received positions, not a prediction</>}
          </span>
        </InfoRow>
        {bands && (
          <InfoRow label={p.mode === "hr" ? "Heart rate" : "Speed"}>
            <BandLegend bands={bands} mode={p.mode as "speed" | "hr"} windowMs={windowMs} simulated={p.simulatedHr} />
          </InfoRow>
        )}
        {(p.mode === "coverage" || p.mode === "spacing") && (
          <InfoRow label={p.mode === "coverage" ? "Coverage" : "Spacing"}>
            <ModeSummary mode={p.mode} coverage={coverage} coverWindow={coverWindow} windowText={p.historyMs !== undefined ? p.historyText : undefined} spacing={spacing} mixedTeams={mixedTeams} group={group} avail={p.avail} markerOf={(id) => p.list.find((d) => d.deviceId === id)?.marker ?? "?"} />
          </InfoRow>
        )}
        <InfoRow label="Accuracy">
          <span data-testid="accuracy-summary">
            Position accuracy, as the devices report it:{" "}
            {acc.reporting === 0
              ? acc.live === 0
                ? "no live positions."
                : "not reported by any device on the field."
              : `median ${fmtAccuracy(acc.medianM)} · best ${fmtAccuracy(acc.best!.m)} (#${acc.best!.marker}) · worst ${fmtAccuracy(acc.worst!.m)} (#${acc.worst!.marker})${acc.live > acc.reporting ? ` · ${acc.live - acc.reporting} of ${acc.live} live athletes report none` : ""}.`}
          </span>
        </InfoRow>
        {/* Fixed one-line rows: these change several times a second as athletes cross the sideline or overlap,
            so they never wrap and the page below never jumps. The full list is in the tooltip and in the roster. */}
        <InfoRow label="Not on field" className="truncate">
          <span
            className={notDrawn.length > 0 ? "num font-semibold rounded-full px-2 py-0.5" : "muted"}
            style={notDrawn.length > 0 ? { background: "var(--warn-bg)", color: "var(--warn-fg)" } : undefined}
            data-tip={notDrawn.length > 0 ? notDrawnText : undefined}
            data-testid="not-on-field"
          >
            {notDrawn.length > 0 ? <>{notDrawn.length}: {notDrawnText}</> : "None: every athlete with a position is drawn"}
          </span>
        </InfoRow>
        <InfoRow label="Labels" className="truncate">
          <span className="muted" data-testid="hidden-labels">
            {hidden.length > 0 ? <>{hidden.length} label{hidden.length > 1 ? "s" : ""} hidden where athletes overlap (zoom in, or see the roster)</> : "All labels shown"}
          </span>
        </InfoRow>
        {p.info}
        <InfoRow label="Keys">
          <span className="muted">Drag to move when zoomed · pinch or Ctrl + scroll to zoom · on the focused field: arrows, + −, 0, [ ] and C · Escape clears the selection</span>
        </InfoRow>
      </div>
    </div>
  );
}

/** Time spent in each 5-yard square: brighter = more time, and the share written in squares with 2% or more. */
function CoverageCells({ c, k }: { c: ReturnType<typeof coverageOf>; k: number }) {
  return (
    <g data-testid="coverage" aria-hidden>
      {c.seconds.map((s, i) => {
        if (s <= 0) return null;
        const col = i % COVERAGE_COLS;
        const row = Math.floor(i / COVERAGE_COLS);
        const x = col * COVERAGE_CELL_M;
        const y = row * COVERAGE_CELL_M;
        const h = Math.min(COVERAGE_CELL_M, FIELD_WIDTH_M - y);
        const share = s / c.totalS;
        return (
          <g key={i} data-testid="coverage-cell">
            <rect x={x} y={y} width={COVERAGE_CELL_M} height={h} fill="var(--r-cover)" fillOpacity={0.12 + 0.6 * (s / c.maxS)} />
            {share >= 0.02 && (
              <text x={x + COVERAGE_CELL_M / 2} y={y + h / 2 + 0.45 * k} fontSize={1.3 * k} fontWeight={700} textAnchor="middle" fill="var(--r-num)" stroke="var(--r-surround)" strokeWidth={0.45 * k} paintOrder="stroke" fontFamily="IBM Plex Mono, ui-monospace, monospace">
                {Math.round(share * 100)}%
              </text>
            )}
          </g>
        );
      })}
    </g>
  );
}

/** Outline around the group, its width and depth, and lines to each athlete's nearest teammate. */
function SpacingShape({ s, k }: { s: NonNullable<ReturnType<typeof spacingOf>>; k: number }) {
  return (
    <g data-testid="spacing" aria-hidden>
      <polygon points={s.hull.map((q) => `${q.x},${q.y}`).join(" ")} fill="var(--r-space)" fillOpacity={0.08} stroke="var(--r-space)" strokeWidth={0.25 * k} strokeDasharray={`${0.9 * k} ${0.5 * k}`} />
      {/* width bracket (across the field) left of the group, depth bracket (along it) below */}
      <g stroke="var(--r-space)" strokeWidth={0.22 * k}>
        <line x1={s.minX - 2.5 * k} y1={s.minY} x2={s.minX - 2.5 * k} y2={s.maxY} />
        <line x1={s.minX - 3.2 * k} y1={s.minY} x2={s.minX - 1.8 * k} y2={s.minY} />
        <line x1={s.minX - 3.2 * k} y1={s.maxY} x2={s.minX - 1.8 * k} y2={s.maxY} />
        <line x1={s.minX} y1={s.maxY + 2.5 * k} x2={s.maxX} y2={s.maxY + 2.5 * k} />
        <line x1={s.minX} y1={s.maxY + 1.8 * k} x2={s.minX} y2={s.maxY + 3.2 * k} />
        <line x1={s.maxX} y1={s.maxY + 1.8 * k} x2={s.maxX} y2={s.maxY + 3.2 * k} />
      </g>
      <g fontSize={1.3 * k} fontWeight={700} fill="var(--r-num)" stroke="var(--r-surround)" strokeWidth={0.45 * k} paintOrder="stroke" fontFamily="IBM Plex Mono, ui-monospace, monospace">
        <text x={s.minX - 3.6 * k} y={(s.minY + s.maxY) / 2} textAnchor="end" data-testid="spacing-width">{ydText(s.widthM)}</text>
        <text x={(s.minX + s.maxX) / 2} y={s.maxY + 4.8 * k} textAnchor="middle" data-testid="spacing-depth">{ydText(s.depthM)}</text>
      </g>
    </g>
  );
}

function ModeSummary(p: {
  mode: FieldMode;
  coverage: ReturnType<typeof coverageOf> | null;
  coverWindow: number;
  /** How to say the coverage period when it is not "the last …" (replay: the selected range up to the playhead). */
  windowText?: string;
  spacing: ReturnType<typeof spacingOf>;
  mixedTeams: boolean;
  group: DeviceView[];
  avail: Availability;
  markerOf: (id: string) => string;
}) {
  const box = "";
  if (p.mode === "coverage") {
    const c = p.coverage;
    const mins = p.coverWindow / 60_000;
    const period = p.windowText ?? `the last ${mins < 1 ? `${Math.round(p.coverWindow / 1000)} s` : `${+mins.toFixed(1)} min`}`;
    if (!c || c.totalS === 0) return <p className={box} data-testid="mode-summary" data-window-ms={p.coverWindow}>Coverage: no positions on the playing surface in {period} for the athletes shown.</p>;
    const top = c.seconds.indexOf(c.maxS);
    return (
      <p className={box} data-testid="mode-summary" data-window-ms={p.coverWindow}>
        <b>Coverage</b> · {c.athletes} athlete{c.athletes === 1 ? "" : "s"}, {p.windowText ?? `last ${mins < 1 ? `${Math.round(p.coverWindow / 1000)} s` : `${+mins.toFixed(1)} min`}`}: time in {c.visited} of {COVERAGE_COLS * COVERAGE_ROWS} five-yard squares. Most time ({Math.round((c.maxS / c.totalS) * 100)}%): {coverageCellText(top % COVERAGE_COLS, Math.floor(top / COVERAGE_COLS))}. Brighter = more time; from received positions only, gaps are not filled in.
      </p>
    );
  }
  if (p.mode === "spacing") {
    if (p.mixedTeams) return <p className={box} data-testid="mode-summary">Spacing measures one team: choose a team under <b>Show</b>, or isolate athletes of one team.</p>;
    const s = p.spacing;
    if (!s) return <p className={box} data-testid="mode-summary">Spacing needs at least {MIN_SPACING} athletes with a live position on the playing surface among those shown ({p.group.length} shown).</p>;
    const err = s.maxAccM === null ? null : 2 * s.maxAccM;
    return (
      <p className={box} data-testid="mode-summary">
        <b>Spacing</b> · {s.n} live athletes on the playing surface (the sideline and team area are left out): width {ydText(s.widthM)} across the field, depth {ydText(s.depthM)} along it, median distance to the nearest teammate {ydText(s.medianNearestM)}.{" "}
        {err === null
          ? "No device reports its accuracy, so the error of these distances is unknown."
          : `Positions are reported to ${fmtAccuracy(s.medianAccM)} (median, worst ${fmtAccuracy(s.maxAccM)}), so a distance between two athletes can be off by up to about ${ydText(err)}.`}
        {s.noAcc > 0 && err !== null && ` ${s.noAcc} of them report no accuracy.`} Geometry only: no formation is recognised and nothing is judged.
      </p>
    );
  }
  return null;
}

function BandLegend({ bands, mode, windowMs, simulated }: { bands: Band[]; mode: "speed" | "hr"; windowMs: number; simulated: boolean }) {
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1" data-testid="band-legend">
      {mode === "hr" && simulated && (
        <b style={{ color: "var(--attn)" }} data-testid="hr-sim-note">SIMULATED: every bpm on the field is from a model, not measured.</b>
      )}
      <span className="muted">{mode === "speed" ? "Speed" : "Heart rate"} along the movement history{windowMs === 0 ? " (choose a history length to draw it)" : ""}:</span>
      {bands.map((b, i) => (
        <span key={b.label} className="inline-flex items-center gap-1">
          <svg width="26" height="12" aria-hidden className="shrink-0">
            <rect width="26" height="12" rx="2" fill="var(--r-turf)" />
            <line x1="3" y1="6" x2="23" y2="6" stroke={`var(--r-band-${i})`} strokeWidth={b.width * 7} strokeLinecap="round" />
          </svg>
          {b.label}
        </span>
      ))}
      <span className="inline-flex items-center gap-1">
        <svg width="26" height="12" aria-hidden className="shrink-0">
          <rect width="26" height="12" rx="2" fill="var(--r-turf)" />
          <line x1="3" y1="6" x2="23" y2="6" stroke="var(--r-band-none)" strokeWidth={1.2} strokeDasharray="3 2" />
        </svg>
        no reading
      </span>
      <span className="muted">Thicker = higher. Display bands, not training zones.</span>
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
 * Not focusable: the focused field's [ and ] keys and the roster are the keyboard paths.
 * `k` scales the marker so it keeps its size on screen when the field is zoomed.
 */
function Marker(p: { d: DeviceView; k: number; style: TeamStyle; direction: number | null; selected: boolean; dim: boolean }) {
  const { d, k } = p;
  const { x, y } = d.lastFix!;
  const r = R * k;
  const a = attentionOf(d);
  const light = p.style === "light";
  const fill = a ? "var(--r-surround)" : light ? "var(--r-mk2-fill)" : "var(--r-mk-fill)";
  const ring = a ? "var(--r-attn)" : light ? "var(--r-mk2-ring)" : "var(--r-mk-ring)";
  const num = a ? "var(--r-attn)" : light ? "var(--r-mk2-text)" : "var(--r-mk-text)";
  let pointer: string | null = null;
  if (p.direction !== null) {
    const t = (p.direction * Math.PI) / 180;
    const [ux, uy, vx, vy] = [Math.cos(t), Math.sin(t), -Math.sin(t), Math.cos(t)];
    const tip = r + 1.35 * k;
    const base = r + 0.15 * k;
    const w = 0.75 * k;
    pointer = `${x + ux * tip},${y + uy * tip} ${x + ux * base + vx * w},${y + uy * base + vy * w} ${x + ux * base - vx * w},${y + uy * base - vy * w}`;
  }
  return (
    <g data-testid="athlete-dot" data-device={d.deviceId} data-state={a ?? "live"} data-x={x.toFixed(2)} data-y={y.toFixed(2)} data-fix-t={d.lastFix!.t} data-team-style={p.style} data-dim={p.dim ? "true" : undefined} opacity={p.dim ? 0.3 : 1} style={{ cursor: "pointer" }}>
      <circle cx={x} cy={y} r={HIT_R * k} fill="transparent" />
      {p.selected && <circle cx={x} cy={y} r={r + 0.75 * k} fill="none" stroke="var(--r-sel)" strokeWidth={0.5 * k} />}
      {pointer && <polygon points={pointer} fill="var(--r-dir)" stroke="var(--r-surround)" strokeWidth={0.12 * k} strokeLinejoin="round" data-testid="direction" />}
      <circle cx={x} cy={y} r={r} fill={fill} fillOpacity={a ? 0.75 : 1} stroke={ring} strokeWidth={(a ? 0.4 : 0.28) * k} strokeDasharray={a ? `${0.6 * k} ${0.42 * k}` : undefined} />
      <text x={x} y={y + r * 0.38} fontSize={r * 1.05} fontWeight={800} textAnchor="middle" fill={num} fontFamily="Inter Variable, Inter, system-ui, sans-serif">
        {d.marker}
      </text>
    </g>
  );
}

