"use server";

import type { ConsentRecord, CreateEnrollmentInput, CreatedEnrollment, Enrollment, EnrollmentRequest, RecordConsentInput } from "@kinetics/telemetry";
import { callApi } from "@/lib/coach-api";
import { enrollErrorText } from "@/lib/enrollment";

/**
 * A coach's enrollment changes (P07-M04): codes, approvals, removing devices, consent records. They run on the
 * web server with the caller's own sign-in cookie; the API checks role and organization and validates payloads.
 */

/** A refusal carries the API's error code and, where given, what is on record now (e.g. overlapping consent, audit #150). */
export type EnrollResult<T> = { ok: true; data: T } | { ok: false; error: string; code?: string; current?: unknown };

const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const bad = <T,>(): EnrollResult<T> => ({ ok: false, error: "Invalid id." });

async function send<T>(path: string, body?: unknown): Promise<EnrollResult<T>> {
  const res = await callApi("POST", path, body);
  if (!(res instanceof Response)) return { ok: false, error: res.error };
  const text = await res.text();
  const json = text ? (JSON.parse(text) as unknown) : null;
  if (!res.ok) {
    const j = json as { error?: string; current?: unknown } | null;
    return { ok: false, error: enrollErrorText(res.status, json), ...(j?.error ? { code: j.error } : {}), ...(j?.current !== undefined ? { current: j.current } : {}) };
  }
  return { ok: true, data: json as T };
}

export async function createEnrollment(sessionId: string, input: CreateEnrollmentInput): Promise<EnrollResult<CreatedEnrollment>> {
  if (!ID_RE.test(sessionId)) return bad();
  return send(`/v1/sessions/${sessionId}/enrollments`, input);
}

export async function revokeEnrollment(id: string): Promise<EnrollResult<Enrollment>> {
  if (!ID_RE.test(id)) return bad();
  return send(`/v1/enrollments/${id}/revoke`);
}

export async function decideRequest(sessionId: string, requestId: string, approve: boolean): Promise<EnrollResult<EnrollmentRequest>> {
  if (!ID_RE.test(sessionId) || !ID_RE.test(requestId)) return bad();
  return send(`/v1/sessions/${sessionId}/enrollment-requests/${requestId}/${approve ? "approve" : "deny"}`);
}

/** Audit #152: cancels a join waiting for a decision or, once approved, for its device to collect the credential. */
export async function cancelRequest(sessionId: string, requestId: string): Promise<EnrollResult<EnrollmentRequest>> {
  if (!ID_RE.test(sessionId) || !ID_RE.test(requestId)) return bad();
  return send(`/v1/sessions/${sessionId}/enrollment-requests/${requestId}/cancel`);
}

export async function removeDevice(sessionId: string, deviceId: string): Promise<EnrollResult<{ revoked: number }>> {
  if (!ID_RE.test(sessionId) || !ID_RE.test(deviceId)) return bad();
  return send(`/v1/sessions/${sessionId}/devices/${deviceId}/revoke`);
}

export async function recordConsent(athleteId: string, input: RecordConsentInput): Promise<EnrollResult<ConsentRecord>> {
  if (!ID_RE.test(athleteId)) return bad();
  return send(`/v1/roster-athletes/${athleteId}/consents`, input);
}

/**
 * Withdraws consent. "athlete" (default): every open record of the athlete, and their devices stop. "scheduled_record"
 * (audit #162): only this entry, which has not taken effect yet; no device stops.
 */
export async function withdrawConsent(
  consentId: string, scope: "athlete" | "scheduled_record" = "athlete",
): Promise<EnrollResult<{ credentialsRevoked: number; withdrawnRecords: string[] }>> {
  if (!ID_RE.test(consentId)) return bad();
  return send(`/v1/consents/${consentId}/withdraw`, { scope });
}
