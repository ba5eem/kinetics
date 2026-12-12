import { FIELD_LENGTH_M, FIELD_WIDTH_M } from "@kinetics/field";

/*
 * P04-M02 — pan and zoom of the live field, as pure functions of a view
 * (centre and zoom, in field metres). The component turns mouse, touch and
 * keyboard input into calls to these; unit-tested in field-view.test.ts.
 */

/** Margin drawn around the playing surface, metres (the same as the field's PAD). */
export const FIELD_PAD = 3;
export const FIELD_BOUNDS = { x: -FIELD_PAD, y: -FIELD_PAD, w: FIELD_LENGTH_M + 2 * FIELD_PAD, h: FIELD_WIDTH_M + 2 * FIELD_PAD };

export const MIN_ZOOM = 1;
/** At 6× an iPad shows about 21 × 10 yd: enough to separate a huddle, not so far that a marker fills the screen. */
export const MAX_ZOOM = 6;
/** One zoom step (buttons, keys, wheel notches). */
export const ZOOM_STEP = 1.5;
/** One arrow-key pan step, as a share of the visible width or height. */
export const PAN_STEP = 0.2;

export interface FieldView {
  /** Centre of the visible area, field metres. */
  cx: number;
  cy: number;
  zoom: number;
}

export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

export const FULL_VIEW: FieldView = { cx: FIELD_BOUNDS.x + FIELD_BOUNDS.w / 2, cy: FIELD_BOUNDS.y + FIELD_BOUNDS.h / 2, zoom: 1 };

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/** Keeps the zoom within limits and the visible box inside the drawn field. */
export function clampView(v: FieldView): FieldView {
  const zoom = clamp(Number.isFinite(v.zoom) ? v.zoom : 1, MIN_ZOOM, MAX_ZOOM);
  const w = FIELD_BOUNDS.w / zoom;
  const h = FIELD_BOUNDS.h / zoom;
  return {
    zoom,
    cx: clamp(v.cx, FIELD_BOUNDS.x + w / 2, FIELD_BOUNDS.x + FIELD_BOUNDS.w - w / 2),
    cy: clamp(v.cy, FIELD_BOUNDS.y + h / 2, FIELD_BOUNDS.y + FIELD_BOUNDS.h - h / 2),
  };
}

/** The visible box (the SVG viewBox). Same aspect ratio at every zoom, so the layout never jumps. */
export function viewBoxOf(v: FieldView): Box {
  const c = clampView(v);
  const w = FIELD_BOUNDS.w / c.zoom;
  const h = FIELD_BOUNDS.h / c.zoom;
  return { x: c.cx - w / 2, y: c.cy - h / 2, w, h };
}

/** Zooms by `factor`, keeping the field point (px, py) where it is on screen (the pointer, or the centre). */
export function zoomAt(v: FieldView, factor: number, px?: number, py?: number): FieldView {
  const box = viewBoxOf(v);
  const zoom = clamp(v.zoom * factor, MIN_ZOOM, MAX_ZOOM);
  const w = FIELD_BOUNDS.w / zoom;
  const h = FIELD_BOUNDS.h / zoom;
  const x = px ?? box.x + box.w / 2;
  const y = py ?? box.y + box.h / 2;
  const fx = (x - box.x) / box.w;
  const fy = (y - box.y) / box.h;
  return clampView({ zoom, cx: x - fx * w + w / 2, cy: y - fy * h + h / 2 });
}

/** Moves the view by (dx, dy) metres of field. */
export const panBy = (v: FieldView, dx: number, dy: number): FieldView => clampView({ ...v, cx: v.cx + dx, cy: v.cy + dy });

/** Centres the view on a point, zooming in to at least `minZoom`. */
export const centreOn = (v: FieldView, x: number, y: number, minZoom = 2): FieldView => clampView({ zoom: Math.max(v.zoom, minZoom), cx: x, cy: y });

/** The smallest view that shows all points with a margin (metres); the full field when there are none. */
export function fitTo(points: { x: number; y: number }[], margin = 8): FieldView {
  if (points.length === 0) return FULL_VIEW;
  let [x0, x1, y0, y1] = [Infinity, -Infinity, Infinity, -Infinity];
  for (const p of points) {
    x0 = Math.min(x0, p.x);
    x1 = Math.max(x1, p.x);
    y0 = Math.min(y0, p.y);
    y1 = Math.max(y1, p.y);
  }
  [x0, x1, y0, y1] = [x0 - margin, x1 + margin, y0 - margin, y1 + margin];
  const zoom = Math.min(FIELD_BOUNDS.w / (x1 - x0), FIELD_BOUNDS.h / (y1 - y0));
  return clampView({ zoom, cx: (x0 + x1) / 2, cy: (y0 + y1) / 2 });
}

export const inBox = (b: Box, x: number, y: number, margin = 0) => x >= b.x - margin && x <= b.x + b.w + margin && y >= b.y - margin && y <= b.y + b.h + margin;

/**
 * Keyboard on the focused field. Arrows pan (when zoomed in), + and − zoom, 0 shows
 * the whole field. Returns the new view, or null when the key is not a view key.
 */
export function viewForKey(v: FieldView, key: string): FieldView | null {
  const box = viewBoxOf(v);
  switch (key) {
    case "ArrowLeft":
      return panBy(v, -box.w * PAN_STEP, 0);
    case "ArrowRight":
      return panBy(v, box.w * PAN_STEP, 0);
    case "ArrowUp":
      return panBy(v, 0, -box.h * PAN_STEP);
    case "ArrowDown":
      return panBy(v, 0, box.h * PAN_STEP);
    case "+":
    case "=":
      return zoomAt(v, ZOOM_STEP);
    case "-":
    case "_":
      return zoomAt(v, 1 / ZOOM_STEP);
    case "0":
      return FULL_VIEW;
    default:
      return null;
  }
}

/** The next (dir 1) or previous (dir −1) athlete in `ids` after `sel`, wrapping; the first or last when none is selected. */
export function nextAthlete(ids: string[], sel: string | null, dir: 1 | -1): string | null {
  if (ids.length === 0) return null;
  const i = sel === null ? -1 : ids.indexOf(sel);
  if (i === -1) return dir === 1 ? ids[0]! : ids[ids.length - 1]!;
  return ids[(i + dir + ids.length) % ids.length]!;
}

/** Zoom as text, e.g. "1×", "2.3×". */
export const zoomText = (z: number) => `${Math.round(z * 10) / 10}×`;
