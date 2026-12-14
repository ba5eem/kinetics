"use client";

import { useRouter } from "next/navigation";
import { useCallback, useEffect, useState, useTransition } from "react";
import { CORNERS, type Corner } from "@kinetics/field";
import { POINT_SOURCES, type CalibrateFieldInput, type FieldCalibrationRecord, type PointSource, type Venue, type VenueField } from "@kinetics/telemetry";
import { calibrateField, deleteField, renameField } from "@/app/venues/actions";
import { CoachOnly, useCanEdit } from "@/components/account/CoachOnly";
import { getJson } from "@/lib/api";
import { fmtTime } from "@/lib/format";
import { KIND_TEXT, MAX_FIX_SPREAD_M, SOURCE_TEXT, averageFixes, axisText, bearingText, metresText, parseCoordinate, qualityText, scaleText, sizeText, type Fix } from "@/lib/fields";
import { Card, ErrorText, Field, fieldStyle, inputCls, primaryCls, secondaryCls } from "../lab/ui";
import { SyntheticChip } from "../SyntheticChip";
import { ConfirmButton } from "../teams/ConfirmButton";
import { CornerKey, FieldPlan } from "./FieldPlan";
import { CalibrationBadge, VenuesHeader, VenuesNotice } from "./shared";

const cell = "min-h-11 rounded-lg border px-2 w-full";

interface Row { lat: string; lon: string; source: PointSource; accuracy: string }
const CORNER_TEXT: Record<Corner, string> = {
  A: "A · top left (origin)",
  B: "B · top right",
  C: "C · bottom right",
  D: "D · bottom left",
};

/** Several fixes standing on a corner (up to 5, or what arrives within 15 s), averaged. */
function sampleHere(onDone: (f: Fix | null, problem?: string) => void) {
  if (typeof navigator === "undefined" || !("geolocation" in navigator)) return onDone(null, "This browser cannot give a location.");
  const fixes: Fix[] = [];
  let finished = false;
  const finish = (problem?: string) => {
    if (finished) return;
    finished = true;
    navigator.geolocation.clearWatch(watch);
    clearTimeout(timer);
    const avg = averageFixes(fixes);
    const spread = fixes.length > 0 && !avg ? `The location fixes were more than ${MAX_FIX_SPREAD_M} m apart, so they were not averaged. Stand still on the corner and try again.` : undefined;
    onDone(avg, avg ? undefined : spread ?? problem ?? "No location arrived.");
  };
  const watch = navigator.geolocation.watchPosition(
    (p) => {
      fixes.push({ lat: p.coords.latitude, lon: p.coords.longitude, accuracyM: Number.isFinite(p.coords.accuracy) && p.coords.accuracy > 0 ? p.coords.accuracy : null });
      if (fixes.length >= 5) finish();
    },
    (e) => finish(e.code === e.PERMISSION_DENIED ? "Location permission was refused." : `No location (${e.message}).`),
    { enableHighAccuracy: true, maximumAge: 0, timeout: 15000 },
  );
  const timer = setTimeout(() => finish("No location arrived within 15 s."), 15000);
}

function rowsFrom(c: FieldCalibrationRecord | null, source: PointSource): Record<Corner, Row> {
  const blank = Object.fromEntries(CORNERS.map((k) => [k, { lat: "", lon: "", source, accuracy: "" }])) as Record<Corner, Row>;
  for (const p of c?.points ?? []) blank[p.corner] = { lat: String(p.lat), lon: String(p.lon), source: p.source, accuracy: p.accuracyM === null ? "" : String(p.accuracyM) };
  return blank;
}

function Residuals({ c }: { c: FieldCalibrationRecord }) {
  if (c.points.length === 0) return null;
  return (
    <div className="relative max-w-full overflow-x-auto" tabIndex={0} role="region" aria-label="Measured corners (scrolls sideways on narrow screens)">
    <table className="text-sm" data-testid="residuals">
      <caption className="text-left font-semibold pb-1">Measured corners and how well they fit</caption>
      <thead>
        <tr className="text-left" style={{ color: "var(--text-2)" }}>
          <th scope="col" className="pr-3">Corner</th>
          <th scope="col" className="pr-3">Latitude, longitude</th>
          <th scope="col" className="pr-3">Source</th>
          <th scope="col" className="pr-3">Reported accuracy</th>
          <th scope="col" className="pr-3">Off by</th>
        </tr>
      </thead>
      <tbody>
        {c.points.map((p) => (
          <tr key={p.corner} className="border-t" style={{ borderColor: "var(--border)" }}>
            <th scope="row" className="pr-3 text-left">{p.corner}</th>
            <td className="pr-3 num">{p.lat.toFixed(6)}, {p.lon.toFixed(6)}</td>
            <td className="pr-3">{SOURCE_TEXT[p.source]}</td>
            <td className="pr-3 num">{p.accuracyM === null ? "not reported" : `± ${metresText(p.accuracyM)}`}</td>
            <td className="pr-3 num">{metresText(p.residualM)}</td>
          </tr>
        ))}
      </tbody>
    </table>
    </div>
  );
}

function CalibrationSummary({ field, c, title }: { field: VenueField; c: FieldCalibrationRecord; title: string }) {
  const q = qualityText(c);
  const scale = scaleText(c.scale);
  if (c.quality === "no_bearing") {
    // The fitted bearing is arbitrary here: show the diagnostics, never a field drawn at that bearing.
    return (
      <div className="flex flex-col gap-3">
        <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm" data-testid="calibration-summary">
          <dt style={{ color: "var(--text-2)" }}>Fit</dt>
          <dd><span aria-hidden="true" className="font-bold">{q.symbol}</span> <b>{q.label}</b>: {q.detail}</dd>
          {c.scale !== null && (<><dt style={{ color: "var(--text-2)" }}>Size check</dt><dd className="num">Measured corners span {(c.scale * 100).toFixed(1)} % of the field&apos;s size.</dd></>)}
        </dl>
        <Residuals c={c} />
      </div>
    );
  }
  return (
    <div className="flex flex-wrap gap-5">
      <FieldPlan lengthM={field.lengthM} widthM={field.widthM} calibration={c} label={`${title}: ${field.name} drawn north up. ${axisText(c.bearingDeg)}; the length points ${bearingText(c.bearingDeg)} from corner A.`} />
      <div className="flex flex-col gap-3 flex-1 min-w-0 basis-64">
        <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm" data-testid="calibration-summary">
          <dt style={{ color: "var(--text-2)" }}>Fit</dt>
          <dd><span aria-hidden="true" className="font-bold">{q.symbol}</span> <b>{q.label}</b>: {q.detail}</dd>
          {c.rmsM !== null && (<><dt style={{ color: "var(--text-2)" }}>Typical error</dt><dd className="num">{metresText(c.rmsM)} (root mean square), largest {metresText(c.maxResidualM!)}</dd></>)}
          {scale && (<><dt style={{ color: "var(--text-2)" }}>Size check</dt><dd>{scale}</dd></>)}
          <dt style={{ color: "var(--text-2)" }}>Length points</dt>
          <dd className="num">{bearingText(c.bearingDeg)} from A · {axisText(c.bearingDeg)}</dd>
          <dt style={{ color: "var(--text-2)" }}>Corner A</dt>
          <dd className="num">{c.originLat.toFixed(6)}, {c.originLon.toFixed(6)}</dd>
          {c.manualSource && (<><dt style={{ color: "var(--text-2)" }}>Source</dt><dd>{SOURCE_TEXT[c.manualSource]}</dd></>)}
        </dl>
        <Residuals c={c} />
      </div>
    </div>
  );
}

/** P07-M03: one field: where it lies, and calibrating it from measured corners or by hand. */
export function FieldView({ id }: { id: string }) {
  const router = useRouter();
  const canEdit = useCanEdit();
  const [field, setField] = useState<VenueField | null>(null);
  const [venue, setVenue] = useState<Venue | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const [method, setMethod] = useState<"corners" | "manual">("corners");
  const [rows, setRows] = useState<Record<Corner, Row> | null>(null);
  const [manual, setManual] = useState({ lat: "", lon: "", bearing: "", source: "map" as PointSource });
  const [preview, setPreview] = useState<FieldCalibrationRecord | null>(null);
  const [locating, setLocating] = useState<Corner | null>(null);
  const [newName, setNewName] = useState<string | null>(null);
  const [pending, run] = useTransition();

  const load = useCallback(
    (signal?: AbortSignal) =>
      getJson<VenueField>(`/v1/fields/${encodeURIComponent(id)}`, signal)
        .then((f) => getJson<Venue>(`/v1/venues/${encodeURIComponent(f.venueId)}`, signal).then((v) => {
          setField(f);
          setVenue(v);
          const src: PointSource = v.synthetic ? "synthetic" : "walked";
          setRows(rowsFrom(f.calibration, src));
          setManual((m) => ({ ...m, source: v.synthetic ? "synthetic" : m.source === "synthetic" ? "map" : m.source }));
        }))
        .catch((e: Error) => {
          if (!signal?.aborted) setError(e.message.startsWith("404") ? "This field does not exist, or belongs to another organization." : `Cannot load the field (${e.message}).`);
        }),
    [id],
  );
  useEffect(() => {
    const ac = new AbortController();
    void load(ac.signal);
    return () => ac.abort();
  }, [load]);

  if (!field || !venue || !rows) {
    return (
      <main className="flex-1 w-full max-w-5xl mx-auto p-6 flex flex-col gap-5">
        <VenuesHeader trail={[]} title="Field" />
        {error ? <ErrorText>{error}</ErrorText> : <p>Loading the field…</p>}
      </main>
    );
  }

  const sources = POINT_SOURCES.filter((s) => (s === "synthetic") === venue.synthetic);

  /** The request for the current form, or a problem to show. */
  const buildInput = (dryRun: boolean): CalibrateFieldInput | string => {
    if (method === "manual") {
      const lat = Number(manual.lat);
      const lon = Number(manual.lon);
      const bearing = Number(manual.bearing);
      if (!manual.lat.trim() || !Number.isFinite(lat) || Math.abs(lat) > 90) return "Corner A latitude: decimal degrees, −90 to 90.";
      if (!manual.lon.trim() || !Number.isFinite(lon) || Math.abs(lon) > 180) return "Corner A longitude: decimal degrees, −180 to 180.";
      if (!manual.bearing.trim() || !Number.isFinite(bearing) || bearing < 0 || bearing >= 360) return "Bearing: degrees from true north, 0 to less than 360.";
      return { method: "manual", originLat: lat, originLon: lon, bearingDeg: bearing, source: manual.source, dryRun, expectedRevision: field.calibrationRevision };
    }
    const points = [];
    for (const c of CORNERS) {
      const r = rows[c];
      if (!r.lat.trim() && !r.lon.trim()) continue;
      const lat = Number(r.lat);
      const lon = Number(r.lon);
      if (!Number.isFinite(lat) || Math.abs(lat) > 90 || !r.lat.trim()) return `Corner ${c}: latitude in decimal degrees, −90 to 90.`;
      if (!Number.isFinite(lon) || Math.abs(lon) > 180 || !r.lon.trim()) return `Corner ${c}: longitude in decimal degrees, −180 to 180.`;
      const acc = r.accuracy.trim() ? Number(r.accuracy) : null;
      if (acc !== null && !(acc > 0 && acc <= 1000)) return `Corner ${c}: reported accuracy is metres above 0, or blank.`;
      points.push({ corner: c, lat, lon, source: r.source, accuracyM: acc });
    }
    if (points.length < 2) return "Give at least two corners (all four is best: they check each other).";
    return { method: "corners", points, dryRun, expectedRevision: field.calibrationRevision };
  };

  const submit = (dryRun: boolean) => {
    setError(null);
    setStatus(null);
    const input = buildInput(dryRun);
    if (typeof input === "string") return setError(input);
    run(async () => {
      const r = await calibrateField(field.id, input);
      if (!r.ok) {
        // Audit #131: someone else calibrated meanwhile. Show what is stored now; keep the coach's entries, and
        // base a new save on the revision now shown, so replacing it is a deliberate second save.
        if (r.code === "calibration_changed" && r.current) setField(r.current as VenueField);
        return setError(r.error);
      }
      if (!r.data.saved) {
        setPreview(r.data.calibration);
        setStatus("Fit checked, not saved yet.");
        return;
      }
      setPreview(null);
      if (r.data.field) setField(r.data.field);
      setStatus("Calibration saved. Sessions started from now on use it; earlier sessions keep the position they started with.");
    });
  };

  const setRow = (c: Corner, patch: Partial<Row>) => {
    setPreview(null);
    setRows({ ...rows, [c]: { ...rows[c], ...patch } });
  };

  return (
    <main className="flex-1 w-full max-w-5xl mx-auto p-6 flex flex-col gap-5">
      <VenuesHeader
        trail={[{ href: `/venues/${venue.id}`, label: venue.name, tip: `${venue.name}: this venue's fields` }]}
        title={field.name}
        chips={<>{venue.synthetic && <SyntheticChip />}<CalibrationBadge field={field} /></>}
      />
      <VenuesNotice />
      <p className="text-sm" data-testid="field-facts">
        {KIND_TEXT[field.kind]} · {sizeText(field.kind, field.lengthM, field.widthM)} ·{" "}
        {field.usableForSessions
          ? `sessions can start on it (${field.sessionCount} so far)`
          : field.calibration?.quality === "no_bearing"
            ? "its saved corners cannot fix the bearing; calibrate it again before sessions can use it"
            : field.calibration
            ? "calibrated; sessions cannot use it yet (the coaching field draws American football only)"
            : "calibrate it before sessions can use it"}
      </p>

      <Card title="Where this field lies" id="field-calibration">
        {field.calibration ? (
          <>
            <CalibrationSummary field={field} c={field.calibration} title="Saved calibration" />
            <p className="text-xs" style={{ color: "var(--text-2)" }}>
              {field.calibration.method === "corners" ? "Fitted from measured corners" : "Entered by hand"} on {fmtTime(field.calibration.calibratedAt)}.
            </p>
          </>
        ) : (
          <p className="text-sm">Not calibrated yet. Measure the corners below, or enter corner A and the bearing by hand.</p>
        )}
      </Card>

      <CoachOnly note="Calibrating a field needs the coach role.">
        <Card title={field.calibration ? "Calibrate again" : "Calibrate"} id="field-calibrate">
          <fieldset className="flex flex-wrap gap-1">
            <legend className="text-sm font-semibold mb-1">Method</legend>
            {(["corners", "manual"] as const).map((m) => (
              <label key={m} className="min-h-11 inline-flex items-center gap-2 rounded-full border px-4 cursor-pointer text-sm" style={{ borderColor: method === m ? "var(--accent)" : "var(--border)", fontWeight: method === m ? 700 : 400 }} data-tip={m === "corners" ? "From corners: give the measured position of two to four corners; a least-squares fit finds the field and shows how well they agree" : "By hand: type corner A's position and the bearing of the length; nothing checks it"}>
                <input type="radio" name="method" value={m} checked={method === m} onChange={() => { setMethod(m); setPreview(null); }} />
                {m === "corners" ? "From measured corners" : "Corner A and bearing by hand"}
              </label>
            ))}
          </fieldset>

          {method === "corners" ? (
            <div className="flex flex-wrap gap-5 items-start">
              <div className="flex flex-row flex-wrap gap-3 items-center">
                <CornerKey lengthM={field.lengthM} widthM={field.widthM} />
                <span className="text-xs max-w-64" style={{ color: "var(--text-2)" }}>Corners as the coaching field draws them. The length runs from A to B.</span>
              </div>
              <div className="relative w-full max-w-full overflow-x-auto">
              <table className="w-full text-sm min-w-[780px]">
                <caption className="sr-only">Measured corner positions</caption>
                <thead>
                  <tr className="text-left" style={{ color: "var(--text-2)" }}>
                    <th scope="col" className="pr-2">Corner</th>
                    <th scope="col" className="pr-2">Latitude</th>
                    <th scope="col" className="pr-2">Longitude</th>
                    <th scope="col" className="pr-2">Source</th>
                    <th scope="col" className="pr-2">Accuracy (m)</th>
                    <th scope="col"><span className="sr-only">Measure here</span></th>
                  </tr>
                </thead>
                <tbody>
                  {CORNERS.map((c) => (
                    <tr key={c} data-testid={`corner-${c}`}>
                      <th scope="row" className="pr-2 text-left whitespace-nowrap">{CORNER_TEXT[c]}</th>
                      <td className="pr-2 py-1">
                        <input
                          aria-label={`Corner ${c} latitude`}
                          inputMode="decimal"
                          className={`${cell} min-w-[8.5rem]`}
                          style={fieldStyle}
                          value={rows[c].lat}
                          placeholder="39.10432"
                          onChange={(e) => {
                            const p = parseCoordinate(e.target.value);
                            if (p.lat !== undefined && p.lon !== undefined) setRow(c, { lat: String(p.lat), lon: String(p.lon) });
                            else setRow(c, { lat: e.target.value });
                          }}
                        />
                      </td>
                      <td className="pr-2 py-1">
                        <input aria-label={`Corner ${c} longitude`} inputMode="decimal" className={`${cell} min-w-[8.5rem]`} style={fieldStyle} value={rows[c].lon} placeholder="-95.60127" onChange={(e) => setRow(c, { lon: e.target.value })} />
                      </td>
                      <td className="pr-2 py-1">
                        <select aria-label={`Corner ${c} source`} className={`${cell} min-w-[9rem]`} style={fieldStyle} value={rows[c].source} onChange={(e) => setRow(c, { source: e.target.value as PointSource })}>
                          {sources.map((s) => <option key={s} value={s}>{SOURCE_TEXT[s]}</option>)}
                        </select>
                      </td>
                      <td className="pr-2 py-1 w-24">
                        <input aria-label={`Corner ${c} reported accuracy in metres`} inputMode="decimal" className={cell} style={fieldStyle} value={rows[c].accuracy} placeholder="—" onChange={(e) => setRow(c, { accuracy: e.target.value })} />
                      </td>
                      <td className="py-1">
                        <button
                          type="button"
                          className={secondaryCls}
                          style={{ borderColor: "var(--border)", color: "var(--text)" }}
                          disabled={venue.synthetic || locating !== null || !canEdit}
                          data-tip={venue.synthetic
                            ? "Measure here: not for a synthetic venue, which takes synthetic positions only"
                            : `Measure here: stand on corner ${c} and average up to five fixes from this device (needs location permission and HTTPS)`}
                          onClick={() => {
                            setLocating(c);
                            setError(null);
                            sampleHere((f, problem) => {
                              setLocating(null);
                              if (!f) return setError(`Corner ${c}: ${problem}`);
                              setRow(c, { lat: f.lat.toFixed(7), lon: f.lon.toFixed(7), source: "walked", accuracy: f.accuracyM === null ? "" : f.accuracyM.toFixed(1) });
                            });
                          }}
                        >
                          {locating === c ? "Measuring…" : "Measure here"}
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              </div>
            </div>
          ) : (
            <div className="flex flex-wrap items-end gap-3">
              <Field label="Corner A latitude" htmlFor="manual-lat" className="w-44">
                <input id="manual-lat" inputMode="decimal" className={inputCls} style={fieldStyle} value={manual.lat} onChange={(e) => { setPreview(null); setManual({ ...manual, lat: e.target.value }); }} />
              </Field>
              <Field label="Corner A longitude" htmlFor="manual-lon" className="w-44">
                <input id="manual-lon" inputMode="decimal" className={inputCls} style={fieldStyle} value={manual.lon} onChange={(e) => { setPreview(null); setManual({ ...manual, lon: e.target.value }); }} />
              </Field>
              <Field label="Bearing of the length (° true)" htmlFor="manual-bearing" className="w-48" hint="From A toward B, clockwise from north">
                <input id="manual-bearing" inputMode="decimal" className={inputCls} style={fieldStyle} value={manual.bearing} onChange={(e) => { setPreview(null); setManual({ ...manual, bearing: e.target.value }); }} />
              </Field>
              <Field label="Source" htmlFor="manual-source" className="w-56">
                <select id="manual-source" className={inputCls} style={fieldStyle} value={manual.source} onChange={(e) => setManual({ ...manual, source: e.target.value as PointSource })}>
                  {sources.map((s) => <option key={s} value={s}>{SOURCE_TEXT[s]}</option>)}
                </select>
              </Field>
            </div>
          )}

          <div className="flex flex-wrap gap-2">
            <button type="button" disabled={pending} className={secondaryCls} style={{ borderColor: "var(--border)", color: "var(--text)" }} onClick={() => submit(true)} data-tip="Check fit: work out where the field lies and how well the corners agree, without saving">
              Check fit
            </button>
            <button type="button" disabled={pending} className={primaryCls} style={{ background: "var(--accent)", color: "var(--on-accent)" }} onClick={() => submit(false)} data-tip="Save calibration: use this position for sessions started from now on; earlier sessions keep theirs">
              {pending ? "Working…" : "Save calibration"}
            </button>
          </div>
          <p className="text-xs" style={{ color: "var(--text-2)" }}>
            Decimal degrees (WGS84), as phones and web maps give them; a pasted &ldquo;lat, lon&rdquo; pair fills both boxes. Positions from a
            phone are typically good to a few metres in the open; standing still on the corner while measuring, and measuring all four
            corners, both help. Nothing here is survey-grade unless the positions are.
          </p>
          {preview && (
            <section aria-labelledby="preview-title" className="flex flex-col gap-2 border-t pt-3" style={{ borderColor: "var(--border)" }} data-testid="calibration-preview">
              <h3 id="preview-title" className="font-semibold">Fit check (not saved)</h3>
              <CalibrationSummary field={field} c={preview} title="Fit check" />
            </section>
          )}
        </Card>
      </CoachOnly>

      <CoachOnly>
        <div className="flex flex-wrap gap-2 items-end">
          {newName === null ? (
            <button type="button" className={secondaryCls} style={{ borderColor: "var(--border)", color: "var(--text)" }} onClick={() => setNewName(field.name)} data-tip="Rename: change this field's name">Rename field</button>
          ) : (
            <form className="flex flex-wrap gap-2 items-end" onSubmit={(e) => {
              e.preventDefault();
              run(async () => {
                const r = await renameField(field.id, newName.trim());
                if (!r.ok) return setError(r.error);
                setField(r.data);
                setNewName(null);
              });
            }}>
              <Field label="Field name" htmlFor="field-rename" className="w-56">
                <input id="field-rename" required maxLength={60} className={inputCls} style={fieldStyle} value={newName} onChange={(e) => setNewName(e.target.value)} />
              </Field>
              <button type="submit" className={primaryCls} style={{ background: "var(--accent)", color: "var(--on-accent)" }} data-tip="Save: keep the new name">Save</button>
              <button type="button" className={secondaryCls} style={{ borderColor: "var(--border)", color: "var(--text)" }} onClick={() => setNewName(null)} data-tip="Cancel: keep the old name">Cancel</button>
            </form>
          )}
          <span className="flex-1" />
          <ConfirmButton
            label="Delete field"
            confirmLabel="Press again to delete"
            tip="Delete field: delete this field and its calibration; sessions keep the field position they started with"
            disabled={pending}
            armedFor={field.calibrationRevision}
            onConfirm={() => run(async () => {
              const r = await deleteField(field.id, field.calibrationRevision);
              if (!r.ok) {
                if (r.code === "calibration_changed" && r.current) setField(r.current as VenueField);
                return setError(r.error);
              }
              router.push(`/venues/${venue.id}`);
            })}
          />
        </div>
      </CoachOnly>
      {status && <p role="status" className="text-sm">{status}</p>}
      {error && <ErrorText>{error}</ErrorText>}
    </main>
  );
}
