/*
 * Field size on the live view (P05-M02 revision 3, owner request 2026-12-12; D-034).
 * The coach drags the handle between the field and the side panel, or picks a preset.
 * The side panel width and the field's height cap are the only two numbers; both are
 * display settings, kept in this browser only (localStorage), never sent anywhere.
 */

export type SizePreset = "compact" | "standard" | "large";
export interface FieldSize {
  /** "custom" once the coach has dragged the handle (or moved it with the keyboard). */
  preset: SizePreset | "custom";
  /** Side panel (roster) width on wide screens, CSS px. */
  sideW: number;
}

export const SIDE_MIN = 300;
export const SIDE_MAX = 640;
/** The field column never gets narrower than this while dragging, CSS px. */
export const FIELD_MIN = 480;
/** One arrow key press moves the handle this far, CSS px. */
export const SIDE_STEP = 20;
export const SIZE_KEY = "kinetics.fieldSize";

export const PRESETS: Record<SizePreset, { label: string; sideW: number; maxH: string; tip: string }> = {
  compact: {
    label: "Compact",
    sideW: 480,
    maxH: "max(220px, calc(100dvh - 560px))",
    tip: "Compact: a smaller field, more room for the roster and the panels below",
  },
  standard: {
    label: "Standard",
    sideW: 380,
    maxH: "max(240px, calc(100dvh - 330px))",
    tip: "Standard: the field fits the screen height beside a normal roster",
  },
  large: {
    label: "Large",
    sideW: SIDE_MIN,
    maxH: "none",
    tip: "Large: the field as wide as the screen allows, with the narrowest roster",
  },
};

export const DEFAULT_SIZE: FieldSize = { preset: "standard", sideW: PRESETS.standard.sideW };

/** Height cap of the field: a preset's, or none once dragged (the width then decides). */
export const fieldMaxH = (s: FieldSize) => (s.preset === "custom" ? "none" : PRESETS[s.preset].maxH);

/** Side width within the limits, leaving the field at least FIELD_MIN when the room is known. */
export function clampSide(w: number, room: number | null = null): number {
  const max = room === null ? SIDE_MAX : Math.max(SIDE_MIN, Math.min(SIDE_MAX, room - FIELD_MIN));
  return Math.round(Math.min(max, Math.max(SIDE_MIN, w)));
}

/**
 * The separator's keys (WAI-ARIA window splitter): the handle moves left or right, so the side
 * panel gets wider or narrower. Home and End move it as far as it goes. Null for other keys.
 */
export function sideForKey(w: number, key: string, room: number | null = null): number | null {
  switch (key) {
    case "ArrowLeft":
      return clampSide(w + SIDE_STEP, room);
    case "ArrowRight":
      return clampSide(w - SIDE_STEP, room);
    case "Home":
      return clampSide(SIDE_MAX, room);
    case "End":
      return SIDE_MIN;
    default:
      return null;
  }
}

/** A stored size, or the default for anything missing, malformed or out of range. */
export function parseSize(raw: string | null): FieldSize {
  if (!raw) return DEFAULT_SIZE;
  try {
    const v = JSON.parse(raw) as Partial<FieldSize>;
    const preset = v.preset === "compact" || v.preset === "standard" || v.preset === "large" || v.preset === "custom" ? v.preset : null;
    if (!preset) return DEFAULT_SIZE;
    if (preset !== "custom") return { preset, sideW: PRESETS[preset].sideW };
    return typeof v.sideW === "number" && Number.isFinite(v.sideW) ? { preset, sideW: clampSide(v.sideW) } : DEFAULT_SIZE;
  } catch {
    return DEFAULT_SIZE;
  }
}
