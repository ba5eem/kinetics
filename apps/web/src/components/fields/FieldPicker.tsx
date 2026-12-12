"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import type { FieldChoice } from "@kinetics/telemetry";
import { getJson } from "@/lib/api";
import { fieldStyle, inputCls } from "../lab/ui";

/**
 * Which field a new session starts on (P07-M03): the built-in fictional demo field, or a calibrated
 * American football field of one of the organization's venues. The value is a field id, or "" for the demo field.
 */
export function FieldPicker({ id, name, value, onChange }: { id: string; name?: string; value?: string; onChange?: (v: string) => void }) {
  const [fields, setFields] = useState<FieldChoice[] | null>(null);
  useEffect(() => {
    const ac = new AbortController();
    getJson<{ fields: FieldChoice[] }>("/v1/fields", ac.signal).then(
      (r) => setFields(r.fields),
      () => { if (!ac.signal.aborted) setFields([]); },
    );
    return () => ac.abort();
  }, []);
  return (
    <div className="flex flex-col gap-1">
      <label htmlFor={id} className="text-sm font-semibold">Field</label>
      <select
        id={id}
        name={name}
        className={inputCls}
        style={fieldStyle}
        {...(onChange ? { value: value ?? "", onChange: (e: React.ChangeEvent<HTMLSelectElement>) => onChange(e.target.value) } : { defaultValue: "" })}
        data-tip="Field: where the session takes place; its calibration places every position on the field"
      >
        <option value="">Built-in demo field (fictional)</option>
        {fields?.map((f) => (
          <option key={f.id} value={f.id}>
            {f.venueName} · {f.name}{f.synthetic ? " (synthetic)" : ""}
          </option>
        ))}
      </select>
      <span className="text-xs" style={{ color: "var(--text-2)" }}>
        {fields?.length === 0 ? "No calibrated venue fields yet: " : "Calibrated American football fields only. "}
        <Link href="/venues" className="min-h-11 min-w-11 px-1 inline-flex items-center underline" data-tip="Venues: add a venue and calibrate its fields">Venues</Link>
      </span>
    </div>
  );
}
