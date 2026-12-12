"use client";

import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode, type RefObject } from "react";
import { DEFAULT_SIZE, PRESETS, SIDE_MAX, SIDE_MIN, SIZE_KEY, clampSide, parseSize, sideForKey, type FieldSize, type SizePreset } from "@/lib/field-size";
import { Segmented } from "../concepts/shared";

/*
 * The live view's layout pieces (P05-M02 revision 3; D-034): the field size (a drag handle and
 * presets, remembered in this browser), the ruled toolbar above the field and the ruled
 * information panel below it. Each row has a label in a fixed column and stays in a fixed place.
 */

export function useFieldSize(): [FieldSize, (s: FieldSize) => void, (s: FieldSize) => void] {
  const [size, setSizeState] = useState<FieldSize>(DEFAULT_SIZE);
  useEffect(() => {
    const t = setTimeout(() => setSizeState(parseSize(localStorage.getItem(SIZE_KEY))), 0);
    return () => clearTimeout(t);
  }, []);
  const save = (s: FieldSize) => {
    setSizeState(s);
    try {
      localStorage.setItem(SIZE_KEY, JSON.stringify(s));
    } catch {
      // storage refused (private mode, full): the size still applies on this page
    }
  };
  // While dragging: shown at once, saved when the drag ends.
  return [size, save, setSizeState];
}

/** Room for the field and the side panel inside the grid, CSS px (null before layout). */
const roomOf = (grid: HTMLElement | null) => {
  if (!grid) return null;
  const cs = getComputedStyle(grid);
  return grid.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight) - 2 * parseFloat(cs.columnGap || "0") - 12;
};

/** The handle between the field and the side panel (wide screens only): drag it, or focus it and use the arrow keys. */
export function SizeHandle(p: { size: FieldSize; preview: (s: FieldSize) => void; save: (s: FieldSize) => void; grid: RefObject<HTMLDivElement | null> }) {
  const drag = useRef<{ id: number; last: FieldSize } | null>(null);
  const fromPointer = (x: number) => {
    const g = p.grid.current!;
    const right = g.getBoundingClientRect().right - parseFloat(getComputedStyle(g).paddingRight);
    return clampSide(right - x - 12, roomOf(g));
  };
  const onDown = (e: PointerEvent<HTMLDivElement>) => {
    if (e.pointerType === "mouse" && e.button !== 0) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = { id: e.pointerId, last: p.size };
  };
  const onMove = (e: PointerEvent<HTMLDivElement>) => {
    if (drag.current?.id !== e.pointerId) return;
    const s: FieldSize = { preset: "custom", sideW: fromPointer(e.clientX) };
    drag.current.last = s;
    p.preview(s);
  };
  const onUp = (e: PointerEvent<HTMLDivElement>) => {
    if (drag.current?.id !== e.pointerId) return;
    p.save(drag.current.last);
    drag.current = null;
  };
  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    const w = sideForKey(p.size.sideW, e.key, roomOf(p.grid.current));
    if (w === null) return;
    e.preventDefault();
    p.save({ preset: "custom", sideW: w });
  };
  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label="Field and roster size"
      aria-valuemin={SIDE_MIN}
      aria-valuemax={SIDE_MAX}
      aria-valuenow={p.size.sideW}
      aria-valuetext={`Roster ${p.size.sideW} pixels wide`}
      tabIndex={0}
      data-tip="Drag to resize the field and the roster. With the keyboard: left and right arrows, Home and End."
      data-testid="size-handle"
      className="size-handle hidden lg:flex self-stretch justify-center"
      onPointerDown={onDown}
      onPointerMove={onMove}
      onPointerUp={onUp}
      onPointerCancel={onUp}
      onKeyDown={onKey}
    >
      <span aria-hidden />
    </div>
  );
}

export function SizePresets(p: { size: FieldSize; save: (s: FieldSize) => void }) {
  const ids = Object.keys(PRESETS) as SizePreset[];
  return (
    <Segmented
      label="Field size"
      options={ids.map((id) => ({ id, label: PRESETS[id].label, tip: `${PRESETS[id].tip} (remembered in this browser)` }))}
      // After a drag no preset is chosen; the first one stays reachable by Tab.
      value={p.size.preset === "custom" ? ("custom" as SizePreset) : p.size.preset}
      onChange={(id) => p.save({ preset: id, sideW: PRESETS[id].sideW })}
    />
  );
}

/** A labelled row of the toolbar above the field. */
export function ToolRow(p: { label: string; group?: string; testid?: string; children: ReactNode }) {
  return (
    <div className="tool-row" role="group" aria-label={p.group ?? p.label} data-testid={p.testid}>
      <span className="label row-label" aria-hidden>{p.label}</span>
      <div className="flex flex-wrap items-center gap-2 min-w-0">{p.children}</div>
    </div>
  );
}

/** A labelled row of the information panel below the field. */
export function InfoRow(p: { label: string; children: ReactNode; className?: string }) {
  return (
    <div className="info-row">
      <span className="label row-label">{p.label}</span>
      <div className={`min-w-0 ${p.className ?? ""}`}>{p.children}</div>
    </div>
  );
}
