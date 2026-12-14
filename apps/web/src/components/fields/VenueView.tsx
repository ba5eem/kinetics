"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useState, useTransition } from "react";
import { DEFAULT_SIZE, FIELD_SIZE_RULES } from "@kinetics/field";
import type { FieldKindValue, Venue } from "@kinetics/telemetry";
import { createField, deleteVenue, updateVenue } from "@/app/venues/actions";
import { CoachOnly } from "@/components/account/CoachOnly";
import { getJson } from "@/lib/api";
import { KIND_TEXT, axisText, sizeText } from "@/lib/fields";
import { Card, ErrorText, Field, fieldStyle, inputCls, primaryCls, secondaryCls } from "../lab/ui";
import { SyntheticChip } from "../SyntheticChip";
import { ConfirmButton } from "../teams/ConfirmButton";
import { CalibrationBadge, VenuesHeader, VenuesNotice } from "./shared";

const KINDS: FieldKindValue[] = ["american_football", "soccer", "custom"];
const KIND_TIP: Record<FieldKindValue, string> = {
  american_football: "American football: 120 × 53⅓ yd with end zones (NFHS); the only kind sessions can use so far",
  soccer: "Soccer: a pitch within IFAB Law 1 (90–120 m long, 45–90 m wide); stored and calibrated, not yet drawn in sessions",
  custom: "Custom area: any rectangle 10–300 m a side, e.g. a practice grid; stored and calibrated, not yet drawn in sessions",
};

/** P07-M03: a venue and its fields. */
export function VenueView({ id }: { id: string }) {
  const router = useRouter();
  const [venue, setVenue] = useState<Venue | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const [add, setAdd] = useState({ name: "", kind: "american_football" as FieldKindValue, length: "", width: "" });
  const [edit, setEdit] = useState<{ name: string; notes: string } | null>(null);
  const [pending, run] = useTransition();

  const load = useCallback(
    (signal?: AbortSignal) =>
      getJson<Venue>(`/v1/venues/${encodeURIComponent(id)}`, signal).then(setVenue, (e: Error) => {
        if (!signal?.aborted) setError(e.message.startsWith("404") ? "This venue does not exist, or belongs to another organization." : `Cannot load the venue (${e.message}).`);
      }),
    [id],
  );
  useEffect(() => {
    const ac = new AbortController();
    void load(ac.signal);
    return () => ac.abort();
  }, [load]);

  if (!venue) {
    return (
      <main className="flex-1 w-full max-w-4xl mx-auto p-6 flex flex-col gap-5 min-w-0 [overflow-wrap:anywhere]">
        <VenuesHeader trail={[]} title="Venue" />
        {error ? <ErrorText>{error}</ErrorText> : <p>Loading the venue…</p>}
      </main>
    );
  }
  const rules = FIELD_SIZE_RULES[add.kind];
  const def = DEFAULT_SIZE[add.kind];

  return (
    <main className="flex-1 w-full max-w-4xl mx-auto p-6 flex flex-col gap-5 min-w-0 [overflow-wrap:anywhere]">
      <VenuesHeader trail={[{ href: `/venues/${venue.id}`, label: venue.name, tip: `${venue.name}: this venue's fields` }]} title={venue.name} chips={venue.synthetic ? <SyntheticChip /> : undefined} />
      <VenuesNotice />
      {venue.notes && <p className="text-sm" data-testid="venue-notes">{venue.notes}</p>}

      <Card title="Fields" id="venue-fields">
        {venue.fields.length === 0 && <p className="text-sm">No fields yet. Add one below, then calibrate it.</p>}
        {venue.fields.length > 0 && (
          <div className="relative max-w-full overflow-x-auto">
          <table className="w-full text-sm min-w-[560px]">
            <caption className="sr-only">Fields of {venue.name}</caption>
            <thead>
              <tr className="text-left" style={{ color: "var(--text-2)" }}>
                <th scope="col" className="py-1 pr-3">Field</th>
                <th scope="col" className="py-1 pr-3">Kind and size</th>
                <th scope="col" className="py-1 pr-3">Calibration</th>
                <th scope="col" className="py-1 pr-3">Orientation</th>
                <th scope="col" className="py-1 pr-3">Sessions</th>
              </tr>
            </thead>
            <tbody>
              {venue.fields.map((f) => (
                <tr key={f.id} data-testid="field-row" className="border-t" style={{ borderColor: "var(--border)" }}>
                  <td className="py-1 pr-3">
                    <Link href={`/fields/${f.id}`} className="min-h-11 min-w-11 inline-flex items-center font-semibold underline" data-tip={`${f.name}: open this field to calibrate it and see where it lies`}>{f.name}</Link>
                  </td>
                  <td className="py-1 pr-3">{KIND_TEXT[f.kind]} · {sizeText(f.kind, f.lengthM, f.widthM)}</td>
                  <td className="py-1 pr-3"><CalibrationBadge field={f} /></td>
                  <td className="py-1 pr-3">{f.calibration && f.calibration.quality !== "no_bearing" ? axisText(f.calibration.bearingDeg) : "—"}</td>
                  <td className="py-1 pr-3 num">{f.usableForSessions ? `Usable · ${f.sessionCount}` : f.kind !== "american_football" ? "Not drawn yet" : f.calibration?.quality === "no_bearing" ? "Calibrate again" : f.calibration ? "Not drawn yet" : "Calibrate first"}</td>
                </tr>
              ))}
            </tbody>
          </table>
          </div>
        )}
        <CoachOnly>
          <form
            className="flex flex-wrap items-end gap-3 border-t pt-3"
            style={{ borderColor: "var(--border)" }}
            onSubmit={(e) => {
              e.preventDefault();
              setError(null);
              run(async () => {
                const sized = add.kind === "american_football" ? {} : {
                  ...(add.length.trim() ? { lengthM: Number(add.length) } : {}),
                  ...(add.width.trim() ? { widthM: Number(add.width) } : {}),
                };
                const r = await createField(venue.id, { name: add.name.trim(), kind: add.kind, ...sized });
                if (!r.ok) return setError(r.error);
                router.push(`/fields/${r.data.id}`);
              });
            }}
          >
            <Field label="New field name" htmlFor="field-name" className="flex-1 min-w-[180px]">
              <input id="field-name" required maxLength={60} className={inputCls} style={fieldStyle} value={add.name} onChange={(e) => setAdd({ ...add, name: e.target.value })} placeholder="e.g. Main field" data-tip="Field name: unique name for this field within the venue (up to 60 characters)" />
            </Field>
            <fieldset className="flex flex-wrap gap-1">
              <legend className="text-sm font-semibold mb-1">Kind</legend>
              {KINDS.map((k) => (
                <label key={k} className="min-h-11 inline-flex items-center gap-2 rounded-full border px-3 cursor-pointer text-sm" style={{ borderColor: add.kind === k ? "var(--accent)" : "var(--border)", fontWeight: add.kind === k ? 700 : 400 }} data-tip={KIND_TIP[k]}>
                  <input type="radio" name="field-kind" value={k} checked={add.kind === k} onChange={() => setAdd({ ...add, kind: k })} />
                  {KIND_TEXT[k]}
                </label>
              ))}
            </fieldset>
            {add.kind !== "american_football" && (
              <>
                <Field label="Length (m)" htmlFor="field-length" className="w-32" hint={`${rules.length[0]}–${rules.length[1]}`}>
                  <input id="field-length" type="number" step="any" inputMode="decimal" className={inputCls} style={fieldStyle} value={add.length} onChange={(e) => setAdd({ ...add, length: e.target.value })} placeholder={String(def.lengthM)} data-tip={`Length: distance from corner A to corner B in metres (${rules.length[0]}–${rules.length[1]} m; leave blank for ${def.lengthM} m)`} />
                </Field>
                <Field label="Width (m)" htmlFor="field-width" className="w-32" hint={`${rules.width[0]}–${rules.width[1]}`}>
                  <input id="field-width" type="number" step="any" inputMode="decimal" className={inputCls} style={fieldStyle} value={add.width} onChange={(e) => setAdd({ ...add, width: e.target.value })} placeholder={String(def.widthM)} data-tip={`Width: distance from corner A to corner D in metres (${rules.width[0]}–${rules.width[1]} m; leave blank for ${def.widthM} m)`} />
                </Field>
              </>
            )}
            <button type="submit" disabled={pending || !add.name.trim()} className={primaryCls} style={{ background: "var(--accent)", color: "var(--on-accent)" }} data-tip="Add field: create the field and open it to calibrate where it lies">
              {pending ? "Adding…" : "Add field"}
            </button>
          </form>
          <p className="text-xs" style={{ color: "var(--text-2)" }}>
            {add.kind === "american_football"
              ? "American football: 120 × 53⅓ yd including both end zones (NFHS: 360 × 160 ft)."
              : `${KIND_TEXT[add.kind]}: stored and calibrated; sessions cannot use it yet (the coaching field draws American football only). Blank size: ${def.lengthM} × ${def.widthM} m.`}
          </p>
        </CoachOnly>
      </Card>

      <CoachOnly>
        <Card title="Venue details" id="venue-details">
          {!edit ? (
            <div className="flex flex-wrap gap-2">
              <button type="button" className={secondaryCls} style={{ borderColor: "var(--border)", color: "var(--text)" }} onClick={() => setEdit({ name: venue.name, notes: venue.notes ?? "" })} data-tip="Rename: change this venue's name or notes">
                Rename or edit notes
              </button>
              <span className="flex-1" />
              <ConfirmButton
                label="Delete venue"
                confirmLabel="Press again to delete"
                tip="Delete venue: delete this venue and its fields; sessions keep the field position they started with"
                disabled={pending}
                armedFor={venue.revision}
                onConfirm={() => run(async () => {
                  const r = await deleteVenue(venue.id, venue.revision);
                  if (!r.ok) {
                    // Audit #132: changed since it was shown; show the venue as it is now.
                    if (r.code === "venue_changed") await load();
                    return setError(r.error);
                  }
                  router.push("/venues");
                })}
              />
            </div>
          ) : (
            <form
              className="flex flex-wrap items-end gap-3"
              onSubmit={(e) => {
                e.preventDefault();
                run(async () => {
                  const r = await updateVenue(venue.id, edit.name.trim(), edit.notes);
                  if (!r.ok) return setError(r.error);
                  setVenue(r.data);
                  setEdit(null);
                  setStatus("Venue saved.");
                });
              }}
            >
              <Field label="Venue name" htmlFor="venue-edit-name" className="flex-1 min-w-[200px]">
                <input id="venue-edit-name" required maxLength={80} className={inputCls} style={fieldStyle} value={edit.name} onChange={(e) => setEdit({ ...edit, name: e.target.value })} data-tip="Venue name: unique name for this ground or complex in your organization (up to 80 characters)" />
              </Field>
              <Field label="Notes" htmlFor="venue-edit-notes" className="flex-1 min-w-[200px]">
                <input id="venue-edit-notes" maxLength={300} className={inputCls} style={fieldStyle} value={edit.notes} onChange={(e) => setEdit({ ...edit, notes: e.target.value })} data-tip="Notes: optional details such as access or landmarks (up to 300 characters)" />
              </Field>
              <button type="submit" disabled={pending || !edit.name.trim()} className={primaryCls} style={{ background: "var(--accent)", color: "var(--on-accent)" }} data-tip="Save: keep the new name and notes">Save</button>
              <button type="button" className={secondaryCls} style={{ borderColor: "var(--border)", color: "var(--text)" }} onClick={() => setEdit(null)} data-tip="Cancel: leave the venue as it was">Cancel</button>
            </form>
          )}
        </Card>
      </CoachOnly>
      {status && <p role="status" className="text-sm">{status}</p>}
      {error && <ErrorText>{error}</ErrorText>}
    </main>
  );
}
