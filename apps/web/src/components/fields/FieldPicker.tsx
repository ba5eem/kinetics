"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import type { FieldChoice } from "@kinetics/telemetry";
import { getJson } from "@/lib/api";
import { fieldChoiceLabels } from "@/lib/fields";
import { fieldStyle, inputCls, secondaryCls } from "../lab/ui";

type ListState = { state: "loading" } | { state: "error"; message: string } | { state: "ready"; fields: FieldChoice[] };

/**
 * Which field a new session starts on (P07-M03): the built-in fictional demo field, or a calibrated
 * American football field of one of the organization's venues. The value is a field id, or "" for the demo field.
 *
 * #141: loading, a failed list (with Retry) and an empty list are told apart. A chosen field that is no longer
 * offered (deleted, recalibrated out of use) stays selected, shown as unavailable, and blocks the form (the select
 * is invalid) until the coach chooses again: it never silently becomes the demo field. `refreshKey` re-reads the
 * list (the forms bump it after a refused start).
 * #142: options are grouped by venue, and each option names field and venue as separate quoted parts.
 */
export function FieldPicker({ id, name, value, onChange, refreshKey = 0 }: { id: string; name?: string; value: string; onChange: (v: string) => void; refreshKey?: number }) {
  const [list, setList] = useState<ListState>({ state: "loading" });
  const [retries, setRetries] = useState(0);
  // The text of each field when it was chosen, so a choice that disappears is still named.
  const [chosen, setChosen] = useState<Record<string, string>>({});
  const select = useRef<HTMLSelectElement>(null);
  useEffect(() => {
    const ac = new AbortController();
    getJson<{ fields: FieldChoice[] }>("/v1/fields", ac.signal).then(
      (r) => setList({ state: "ready", fields: r.fields }),
      (e: Error) => { if (!ac.signal.aborted) setList({ state: "error", message: e.message }); },
    );
    return () => ac.abort();
  }, [refreshKey, retries]);

  const fields = list.state === "ready" ? list.fields : [];
  const labels = fieldChoiceLabels(fields);
  const offered = value === "" || labels.has(value);
  const unavailable = list.state === "ready" && !offered;
  const problem = unavailable ? "The field you chose is no longer available (deleted, or no longer calibrated for sessions). Choose a field again." : "";
  useEffect(() => {
    select.current?.setCustomValidity(problem);
  }, [problem]);

  const venues: { venueId: string; venueName: string; synthetic: boolean; fields: FieldChoice[] }[] = [];
  for (const f of fields) {
    const v = venues.find((x) => x.venueId === f.venueId);
    if (v) v.fields.push(f);
    else venues.push({ venueId: f.venueId, venueName: f.venueName, synthetic: f.synthetic, fields: [f] });
  }
  const hintId = `${id}-hint`;
  return (
    <div className="flex flex-col gap-1 min-w-0">
      <label htmlFor={id} className="text-sm font-semibold">Field</label>
      <select
        ref={select}
        id={id}
        name={name}
        className={inputCls}
        style={fieldStyle}
        value={value}
        aria-invalid={unavailable || undefined}
        aria-describedby={hintId}
        onChange={(e) => {
          const v = e.target.value;
          const text = labels.get(v);
          if (text) setChosen((m) => (m[v] === text ? m : { ...m, [v]: text }));
          onChange(v);
        }}
        data-tip="Field: where the session takes place; its calibration places every position on the field"
      >
        <option value="">Built-in demo field (fictional)</option>
        {!offered && (
          <option value={value} disabled>
            {list.state === "ready" ? "Unavailable: " : ""}{chosen[value] ?? "the field chosen before"}{list.state === "ready" ? " (choose again)" : ""}
          </option>
        )}
        {venues.map((v) => (
          <optgroup key={v.venueId} label={`Venue: ${v.venueName}${v.synthetic ? " (synthetic venue)" : ""}`}>
            {v.fields.map((f) => (
              <option key={f.id} value={f.id}>{labels.get(f.id)}</option>
            ))}
          </optgroup>
        ))}
      </select>
      <span id={hintId} className="text-xs" style={{ color: "var(--text-2)" }} data-testid="field-picker-state" data-state={list.state}>
        {list.state === "loading" && "Loading your venues' fields… "}
        {list.state === "ready" && (list.fields.length === 0 ? "No calibrated venue fields yet: " : "Calibrated American football fields only. ")}
        {list.state !== "error" && <Link href="/venues" className="min-h-11 min-w-11 px-1 inline-flex items-center underline" data-tip="Venues: add a venue and calibrate its fields">Venues</Link>}
      </span>
      {list.state === "error" && (
        <div role="alert" className="flex flex-wrap items-center gap-2 text-sm" data-testid="field-picker-error">
          <span>⚠ Your venues&apos; fields could not be loaded ({list.message}). Only the demo field is listed.</span>
          <button type="button" className={secondaryCls} style={{ borderColor: "var(--border)", color: "var(--text)" }} onClick={() => { setList({ state: "loading" }); setRetries((n) => n + 1); }} data-tip="Retry: load your venues' fields again">
            Retry
          </button>
        </div>
      )}
      {unavailable && (
        <p role="alert" className="text-sm" data-testid="field-picker-unavailable">⚠ {problem}</p>
      )}
    </div>
  );
}
