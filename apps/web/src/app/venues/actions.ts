"use server";

import type { CalibrateFieldInput, FieldCalibrationRecord, FieldKindValue, Venue, VenueField } from "@kinetics/telemetry";
import { callApi } from "@/lib/coach-api";
import { fieldErrorText } from "@/lib/fields";

/**
 * Venue, field and calibration changes (P07-M03). They run on the web server with the caller's own sign-in
 * cookie; the API checks role and organization and validates every payload.
 */

/** A refusal carries the API's error code and, for a conflict (audit #131, #132), the venue or field as it is now. */
export type FieldResult<T> = { ok: true; data: T } | { ok: false; error: string; code?: string; current?: unknown };

const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const REV_RE = /^[0-9a-f]{16}$/;
const bad = <T,>(): FieldResult<T> => ({ ok: false, error: "Invalid id." });

async function send<T>(method: "POST" | "PUT" | "DELETE", path: string, body?: unknown): Promise<FieldResult<T>> {
  const res = await callApi(method, path, body);
  if (!(res instanceof Response)) return { ok: false, error: res.error };
  const text = await res.text();
  const json = text ? (JSON.parse(text) as unknown) : null;
  if (!res.ok) {
    const j = json as { error?: string; current?: unknown } | null;
    return { ok: false, error: fieldErrorText(res.status, json), ...(j?.error ? { code: j.error } : {}), ...(j?.current !== undefined ? { current: j.current } : {}) };
  }
  return { ok: true, data: json as T };
}

export async function createVenue(name: string, notes: string, synthetic: boolean): Promise<FieldResult<Venue>> {
  return send("POST", "/v1/venues", { name, notes: notes.trim() ? notes.trim() : null, synthetic });
}

export async function updateVenue(id: string, name: string, notes: string): Promise<FieldResult<Venue>> {
  if (!ID_RE.test(id)) return bad();
  return send("PUT", `/v1/venues/${id}`, { name, notes: notes.trim() ? notes.trim() : null });
}

/** Deletes the venue as reviewed: `revision` is the one shown (audit #132); a changed venue answers `venue_changed`. */
export async function deleteVenue(id: string, revision: string): Promise<FieldResult<null>> {
  if (!ID_RE.test(id) || !REV_RE.test(revision)) return bad();
  return send("DELETE", `/v1/venues/${id}?revision=${revision}`);
}

export async function createField(venueId: string, f: { name: string; kind: FieldKindValue; lengthM?: number; widthM?: number }): Promise<FieldResult<VenueField>> {
  if (!ID_RE.test(venueId)) return bad();
  return send("POST", `/v1/venues/${venueId}/fields`, f);
}

export async function renameField(id: string, name: string): Promise<FieldResult<VenueField>> {
  if (!ID_RE.test(id)) return bad();
  return send("PUT", `/v1/fields/${id}`, { name });
}

/** Deletes the field as reviewed: `calibrationRevision` is the one shown (audit #132); a recalibrated field answers `calibration_changed`. */
export async function deleteField(id: string, calibrationRevision: number): Promise<FieldResult<null>> {
  if (!ID_RE.test(id) || !Number.isSafeInteger(calibrationRevision) || calibrationRevision < 0) return bad();
  return send("DELETE", `/v1/fields/${id}?revision=${calibrationRevision}`);
}

export async function calibrateField(id: string, input: CalibrateFieldInput): Promise<FieldResult<{ saved: boolean; calibration: FieldCalibrationRecord; field?: VenueField }>> {
  if (!ID_RE.test(id)) return bad();
  return send("PUT", `/v1/fields/${id}/calibration`, input);
}

/**
 * A fictional venue with one American football field, calibrated from four synthetic corners placed at the
 * built-in demo field's location. Created atomically on the server (#147) so collisions past 20, concurrent
 * clicks, and failures never leave stranded partial demos.
 */
export async function addDemoVenue(): Promise<FieldResult<Venue>> {
  return send<Venue>("POST", "/v1/venues/demo");
}
