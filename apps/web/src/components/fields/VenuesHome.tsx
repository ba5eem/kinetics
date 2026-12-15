"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState, useTransition } from "react";
import type { Venue } from "@kinetics/telemetry";
import { addDemoVenue, createVenue } from "@/app/venues/actions";
import { CoachOnly } from "@/components/account/CoachOnly";
import { getJson } from "@/lib/api";
import { KIND_TEXT } from "@/lib/fields";
import { Card, ErrorText, Field, fieldStyle, inputCls, primaryCls, secondaryCls } from "../lab/ui";
import { SyntheticChip } from "../SyntheticChip";
import { CalibrationBadge, VenuesHeader, VenuesNotice } from "./shared";

/** P07-M03: the organization's venues and their fields. */
export function VenuesHome() {
  const router = useRouter();
  const [venues, setVenues] = useState<Venue[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [form, setForm] = useState({ name: "", notes: "", synthetic: true });
  const [pending, start] = useTransition();

  useEffect(() => {
    const ac = new AbortController();
    getJson<{ venues: Venue[] }>("/v1/venues", ac.signal).then(
      (r) => setVenues(r.venues),
      (e: Error) => { if (!ac.signal.aborted) setError(`Cannot load venues (${e.message}).`); },
    );
    return () => ac.abort();
  }, []);

  return (
    <main className="flex-1 w-full max-w-4xl mx-auto p-6 flex flex-col gap-5 min-w-0 [overflow-wrap:anywhere]">
      <VenuesHeader trail={[]} title="Venues" />
      <VenuesNotice />
      <Card title="Your venues" id="venues-list">
        {!venues && !error && <p>Loading venues…</p>}
        {venues?.length === 0 && <p className="text-sm">No venues yet. Sessions use the built-in fictional demo field until you add one.</p>}
        {venues && venues.length > 0 && (
          <ul className="flex flex-col divide-y" style={{ borderColor: "var(--border)" }}>
            {venues.map((v) => (
              <li key={v.id} data-testid="venue-item" className="flex flex-col gap-1 py-2">
                <div className="flex flex-wrap items-center gap-3">
                  <Link href={`/venues/${v.id}`} className="min-h-11 min-w-11 inline-flex items-center font-semibold underline" data-tip={`${v.name}: open this venue's fields and their calibration`}>
                    {v.name}
                  </Link>
                  {v.synthetic && <SyntheticChip />}
                  <span className="flex-1" />
                  <span className="num text-sm" style={{ color: "var(--text-2)" }}>{v.fields.length} {v.fields.length === 1 ? "field" : "fields"}</span>
                </div>
                {v.fields.length > 0 && (
                  <ul className="flex flex-col gap-1 pl-4 text-sm">
                    {v.fields.map((f) => (
                      <li key={f.id} className="flex flex-wrap items-center gap-3">
                        <Link href={`/fields/${f.id}`} className="min-h-11 min-w-11 inline-flex items-center underline" data-tip={`${f.name}: open this field's calibration`}>{f.name}</Link>
                        <span style={{ color: "var(--text-2)" }}>{KIND_TEXT[f.kind]}</span>
                        <CalibrationBadge field={f} />
                      </li>
                    ))}
                  </ul>
                )}
              </li>
            ))}
          </ul>
        )}
      </Card>
      <CoachOnly note="Adding a venue needs the coach role.">
        <Card title="Add a venue" id="venue-new">
          <form
            className="flex flex-wrap items-end gap-3"
            onSubmit={(e) => {
              e.preventDefault();
              setError(null);
              start(async () => {
                const r = await createVenue(form.name.trim(), form.notes, form.synthetic);
                if (!r.ok) return setError(r.error);
                router.push(`/venues/${r.data.id}`);
              });
            }}
          >
            <Field label="Venue name" htmlFor="venue-name" className="flex-1 min-w-[220px]">
              <input id="venue-name" required maxLength={80} className={inputCls} style={fieldStyle} value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="e.g. Home stadium" data-tip="Venue name: unique name for this ground or complex in your organization (up to 80 characters)" />
            </Field>
            <Field label="Notes (optional)" htmlFor="venue-notes" className="flex-1 min-w-[220px]">
              <input id="venue-notes" maxLength={300} className={inputCls} style={fieldStyle} value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} placeholder="e.g. Behind the gym" data-tip="Notes: optional details such as access or landmarks (up to 300 characters)" />
            </Field>
            <label className="min-h-11 inline-flex items-center gap-2 text-sm" data-tip="Synthetic: a fictional venue for demonstrations; it takes synthetic positions only. Untick for a real place your organization uses">
              <input type="checkbox" checked={form.synthetic} onChange={(e) => setForm({ ...form, synthetic: e.target.checked })} />
              Synthetic (fictional) venue
            </label>
            <button type="submit" disabled={pending || !form.name.trim()} className={primaryCls} style={{ background: "var(--accent)", color: "var(--on-accent)" }} data-tip="Add venue: create the venue and open it to add its fields">
              {pending ? "Adding…" : "Add venue"}
            </button>
          </form>
          <div className="flex flex-wrap items-center gap-3">
            <button
              type="button"
              disabled={pending}
              className={secondaryCls}
              style={{ borderColor: "var(--border)", color: "var(--text)" }}
              data-tip="Add demo venue: create a fictional venue with one American football field, calibrated from four synthetic corners"
              onClick={() => {
                setError(null);
                start(async () => {
                  const r = await addDemoVenue();
                  if (!r.ok) return setError(r.error);
                  router.push(`/venues/${r.data.id}`);
                });
              }}
            >
              Add demo venue (synthetic)
            </button>
            <span className="text-xs" style={{ color: "var(--text-2)" }}>A fictional venue with a calibrated field, to try the screens.</span>
          </div>
        </Card>
      </CoachOnly>
      {error && <ErrorText>{error}</ErrorText>}
    </main>
  );
}
