"use client";

import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState, useTransition } from "react";
import { CORNERS, type Corner } from "@kinetics/field";
import { POINT_SOURCES, type CalibrateFieldInput, type FieldCalibrationRecord, type PointSource, type Venue, type VenueField } from "@kinetics/telemetry";
import { calibrateField, deleteField, renameField } from "@/app/venues/actions";
import { CoachOnly, useCanEdit } from "@/components/account/CoachOnly";
import { getJson } from "@/lib/api";
import { fmtTime } from "@/lib/format";
import { KIND_TEXT, MAX_FIX_SPREAD_M, SOURCE_TEXT, averageFixes, axisText, bearingText, formatAccuracyInput, metresText, parseAccuracyInput, parseCoordinatePair, parseDegrees, qualityText, scaleText, sizeText, type Fix } from "@/lib/fields";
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

/**
 * Several fixes standing on a corner (up to 5, or what arrives within 15 s), averaged. Returns a function that
 * cancels the measurement (#139): the watch and timer stop and `onDone` is never called.
 */
function sampleHere(onDone: (f: Fix | null, problem?: string) => void): () => void {
  if (typeof navigator === "undefined" || !("geolocation" in navigator)) {
    onDone(null, "This browser cannot give a location.");
    return () => {};
  }
  const fixes: Fix[] = [];
  let finished = false;
  const stop = () => {
    finished = true;
    navigator.geolocation.clearWatch(watch);
    clearTimeout(timer);
  };
  const finish = (problem?: string) => {
    if (finished) return;
    stop();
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
  return () => {
    if (!finished) stop();
  };
}

/** "Corner A latitude: …" from a parseDegrees problem. */
const degreeProblem = (where: string, problem: string) => `${where} ${problem}.`;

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
  // #138: every change to the calibration draft (typing, a measurement, a method switch, a source) bumps this; a fit
  // check or save answers only for the draft it was sent with.
  const draftRev = useRef(0);
  // #139: the one measurement running, if any; cancelled when superseded, on a method switch, a change to that corner,
  // leaving the page or opening another field.
  const measuring = useRef<{ corner: Corner; cancel: () => void } | null>(null);
  const stopMeasuring = useCallback((why?: string) => {
    const m = measuring.current;
    if (!m) return;
    measuring.current = null;
    m.cancel();
    setLocating(null);
    if (why) setStatus(why);
  }, []);
  useEffect(() => () => stopMeasuring(), [id, stopMeasuring]);
  /** A change to the draft: earlier fit checks and "saved" notices no longer describe it. */
  const touch = () => {
    draftRev.current += 1;
    setPreview(null);
    setStatus(null);
  };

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
      <main className="flex-1 w-full max-w-5xl mx-auto p-6 flex flex-col gap-5 min-w-0 [overflow-wrap:anywhere]">
        <VenuesHeader trail={[]} title="Field" />
        {error ? <ErrorText>{error}</ErrorText> : <p>Loading the field…</p>}
      </main>
    );
  }

  const sources = POINT_SOURCES.filter((s) => (s === "synthetic") === venue.synthetic);

  /** The request for the current form, or a problem to show. */
  const buildInput = (dryRun: boolean): CalibrateFieldInput | string => {
    // #140: one rule for every box: decimal degrees (parseDegrees), with the reason when a value is refused.
    if (method === "manual") {
      const lat = parseDegrees(manual.lat, "lat");
      if ("problem" in lat) return degreeProblem("Corner A", lat.problem);
      const lon = parseDegrees(manual.lon, "lon");
      if ("problem" in lon) return degreeProblem("Corner A", lon.problem);
      const bearing = parseDegrees(manual.bearing, "bearing");
      if ("problem" in bearing) return `Bearing: degrees from true north, 0 to less than 360 (${bearing.problem}).`;
      return { method: "manual", originLat: lat.value, originLon: lon.value, bearingDeg: bearing.value, source: manual.source, dryRun, expectedRevision: field.calibrationRevision };
    }
    const points = [];
    for (const c of CORNERS) {
      const r = rows[c];
      if (!r.lat.trim() && !r.lon.trim()) continue;
      const lat = parseDegrees(r.lat, "lat");
      if ("problem" in lat) return degreeProblem(`Corner ${c}`, lat.problem);
      const lon = parseDegrees(r.lon, "lon");
      if ("problem" in lon) return degreeProblem(`Corner ${c}`, lon.problem);
      const acc = parseAccuracyInput(r.accuracy);
      if ("problem" in acc) return `Corner ${c}: ${acc.problem}.`;
      points.push({ corner: c, lat: lat.value, lon: lon.value, source: r.source, accuracyM: acc.value });
    }
    if (points.length < 2) return "Give at least two corners (all four is best: they check each other).";
    return { method: "corners", points, dryRun, expectedRevision: field.calibrationRevision };
  };

  const submit = (dryRun: boolean) => {
    setError(null);
    setStatus(null);
    // #139: a reading still arriving would be silently left out of what is checked or saved.
    if (measuring.current) return setError(`Corner ${measuring.current.corner} is still being measured. Wait for it, or stop it, before checking or saving.`);
    const input = buildInput(dryRun);
    if (typeof input === "string") return setError(input);
    // #138: the draft is read-only while this is sent; the answer is used only if the draft is still the one sent.
    const sentRev = draftRev.current;
    run(async () => {
      const r = await calibrateField(field.id, input);
      const current = draftRev.current === sentRev;
      if (!r.ok) {
        // Audit #131: someone else calibrated meanwhile. Show what is stored now; keep the coach's entries, and
        // base a new save on the revision now shown, so replacing it is a deliberate second save.
        if (r.code === "calibration_changed" && r.current) setField(r.current as VenueField);
        return setError(r.error);
      }
      if (!r.data.saved) {
        if (!current) return setStatus("The fit check answered for entries you have since changed, so it is not shown. Check the fit again.");
        setPreview(r.data.calibration);
        setStatus("Fit checked, not saved yet.");
        return;
      }
      setPreview(null);
      if (r.data.field) setField(r.data.field);
      setStatus(current
        ? "Calibration saved. Sessions started from now on use it; earlier sessions keep the position they started with."
        : "Calibration saved as it was when you pressed Save; your later changes below are not saved.");
    });
  };

  /** #139: a change to one corner only, on the latest rows (never a snapshot); it cancels a measurement of that corner. */
  const setRow = (c: Corner, patch: Partial<Row>) => {
    touch();
    if (measuring.current?.corner === c) stopMeasuring(`Measuring corner ${c} stopped because you changed it; your entry is kept.`);
    setRows((cur) => (cur ? { ...cur, [c]: { ...cur[c], ...patch } } : cur));
  };
  const setManualPart = (patch: Partial<typeof manual>) => {
    touch();
    setManual((m) => ({ ...m, ...patch }));
  };
  /**
   * #140: a complete "lat, lon" pair pasted into a latitude or longitude box fills both; a malformed pair fills
   * neither. A single value pastes as usual, and typing only ever changes the box typed in.
   */
  const pastePair = (e: React.ClipboardEvent<HTMLInputElement>, apply: (lat: string, lon: string) => void) => {
    const p = parseCoordinatePair(e.clipboardData.getData("text"));
    if (p === null) return;
    e.preventDefault();
    if ("problem" in p) return setError(p.problem);
    setError(null);
    apply(String(p.lat), String(p.lon));
  };
  const measure = (c: Corner) => {
    if (measuring.current?.corner === c) return stopMeasuring(`Measuring corner ${c} stopped; nothing was changed.`);
    stopMeasuring();
    setError(null);
    setLocating(c);
    const m = { corner: c, cancel: () => {} };
    measuring.current = m;
    m.cancel = sampleHere((f, problem) => {
      if (measuring.current !== m) return; // superseded or cancelled: a late result is ignored
      measuring.current = null;
      setLocating(null);
      if (!f) return setError(`Corner ${c}: ${problem}`);
      // Only this corner changes, on the rows as they are now: edits made meanwhile to other corners are kept.
      touch();
      setRows((cur) => (cur ? { ...cur, [c]: { lat: f.lat.toFixed(7), lon: f.lon.toFixed(7), source: "walked", accuracy: formatAccuracyInput(f.accuracyM) } } : cur));
    });
  };

  return (
    <main className="flex-1 w-full max-w-5xl mx-auto p-6 flex flex-col gap-5 min-w-0 [overflow-wrap:anywhere]">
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
          : field.kind !== "american_football"
            ? field.calibration?.quality === "no_bearing"
              ? "its saved corners cannot fix the bearing; sessions cannot use it yet (the coaching field draws American football only)"
              : field.calibration
                ? "calibrated; sessions cannot use it yet (the coaching field draws American football only)"
                : "not calibrated yet; sessions cannot use it yet (the coaching field draws American football only)"
            : field.calibration?.quality === "no_bearing"
              ? "its saved corners cannot fix the bearing; calibrate it again before sessions can use it"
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
                <input type="radio" name="method" value={m} checked={method === m} disabled={pending} onChange={() => {
                  touch();
                  stopMeasuring(measuring.current ? `Measuring corner ${measuring.current.corner} stopped: you switched method.` : undefined);
                  setMethod(m);
                }} />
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
                          readOnly={pending}
                          placeholder="39.10432"
                          data-tip={`Corner ${c} latitude: decimal degrees (−90 to 90); paste a “lat, lon” pair to fill both`}
                          onPaste={(e) => pastePair(e, (lat, lon) => setRow(c, { lat, lon }))}
                          onChange={(e) => setRow(c, { lat: e.target.value })}
                        />
                      </td>
                      <td className="pr-2 py-1">
                        <input aria-label={`Corner ${c} longitude`} inputMode="decimal" className={`${cell} min-w-[8.5rem]`} style={fieldStyle} value={rows[c].lon} readOnly={pending} placeholder="-95.60127" data-tip={`Corner ${c} longitude: decimal degrees (−180 to 180); paste a “lat, lon” pair to fill both`} onPaste={(e) => pastePair(e, (lat, lon) => setRow(c, { lat, lon }))} onChange={(e) => setRow(c, { lon: e.target.value })} />
                      </td>
                      <td className="pr-2 py-1">
                        <select aria-label={`Corner ${c} source`} className={`${cell} min-w-[9rem]`} style={fieldStyle} value={rows[c].source} disabled={pending} data-tip={`Corner ${c} source: how this corner position was obtained`} onChange={(e) => setRow(c, { source: e.target.value as PointSource })}>
                          {sources.map((s) => <option key={s} value={s}>{SOURCE_TEXT[s]}</option>)}
                        </select>
                      </td>
                      <td className="pr-2 py-1 w-24">
                        <input aria-label={`Corner ${c} reported accuracy in metres`} inputMode="decimal" className={cell} style={fieldStyle} value={rows[c].accuracy} readOnly={pending} placeholder="—" data-tip={`Corner ${c} accuracy: optional reported horizontal accuracy in metres (above 0, up to 1,000 m, or blank if unknown)`} onChange={(e) => setRow(c, { accuracy: e.target.value })} />
                      </td>
                      <td className="py-1">
                        <button
                          type="button"
                          className={secondaryCls}
                          style={{ borderColor: "var(--border)", color: "var(--text)" }}
                          disabled={venue.synthetic || (locating !== null && locating !== c) || !canEdit || pending}
                          aria-label={locating === c ? `Stop measuring corner ${c}` : undefined}
                          data-tip={venue.synthetic
                            ? "Measure here: not for a synthetic venue, which takes synthetic positions only"
                            : locating === c
                              ? `Stop measuring: cancel the measurement of corner ${c}; nothing changes`
                              : `Measure here: stand on corner ${c} and average up to five fixes from this device (needs location permission and HTTPS)`}
                          onClick={() => measure(c)}
                        >
                          {locating === c ? "Measuring… Stop" : "Measure here"}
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
                <input id="manual-lat" inputMode="decimal" className={inputCls} style={fieldStyle} value={manual.lat} readOnly={pending} data-tip="Corner A latitude: decimal degrees (−90 to 90); paste a “lat, lon” pair to fill both" onPaste={(e) => pastePair(e, (lat, lon) => setManualPart({ lat, lon }))} onChange={(e) => setManualPart({ lat: e.target.value })} />
              </Field>
              <Field label="Corner A longitude" htmlFor="manual-lon" className="w-44">
                <input id="manual-lon" inputMode="decimal" className={inputCls} style={fieldStyle} value={manual.lon} readOnly={pending} data-tip="Corner A longitude: decimal degrees (−180 to 180); paste a “lat, lon” pair to fill both" onPaste={(e) => pastePair(e, (lat, lon) => setManualPart({ lat, lon }))} onChange={(e) => setManualPart({ lon: e.target.value })} />
              </Field>
              <Field label="Bearing of the length (° true)" htmlFor="manual-bearing" className="w-48" hint="From A toward B, clockwise from north">
                <input id="manual-bearing" inputMode="decimal" className={inputCls} style={fieldStyle} value={manual.bearing} readOnly={pending} data-tip="Bearing: compass direction from corner A to corner B in degrees clockwise from true north (0 to less than 360)" onChange={(e) => setManualPart({ bearing: e.target.value })} />
              </Field>
              <Field label="Source" htmlFor="manual-source" className="w-56">
                <select id="manual-source" className={inputCls} style={fieldStyle} value={manual.source} disabled={pending} data-tip="Source: how the origin and bearing were obtained" onChange={(e) => setManualPart({ source: e.target.value as PointSource })}>
                  {sources.map((s) => <option key={s} value={s}>{SOURCE_TEXT[s]}</option>)}
                </select>
              </Field>
            </div>
          )}

          {locating && (
            <p className="text-sm" role="status" data-testid="measuring-note">
              Measuring corner {locating}… Check fit and Save wait until it finishes or you stop it.
            </p>
          )}
          <div className="flex flex-wrap gap-2">
            <button type="button" disabled={pending || locating !== null} className={secondaryCls} style={{ borderColor: "var(--border)", color: "var(--text)" }} onClick={() => submit(true)} data-tip="Check fit: work out where the field lies and how well the corners agree, without saving">
              Check fit
            </button>
            <button type="button" disabled={pending || locating !== null} className={primaryCls} style={{ background: "var(--accent)", color: "var(--on-accent)" }} onClick={() => submit(false)} data-tip="Save calibration: use this position for sessions started from now on; earlier sessions keep theirs">
              {pending ? "Working…" : "Save calibration"}
            </button>
          </div>
          <p className="text-xs" style={{ color: "var(--text-2)" }}>
            Decimal degrees (WGS84) with a point for decimals, as phones and web maps give them; a &ldquo;lat, lon&rdquo; pair pasted into
            either box fills both, by hand or from corners. Positions from a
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
                <input id="field-rename" required maxLength={60} className={inputCls} style={fieldStyle} value={newName} onChange={(e) => setNewName(e.target.value)} data-tip="Field name: unique name for this field within the venue (up to 60 characters)" />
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
