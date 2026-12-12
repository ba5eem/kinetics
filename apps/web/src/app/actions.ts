"use server";

import { redirect } from "next/navigation";
import { SYNTHETIC_DEMO_FIELD } from "@kinetics/field";
import { createSessionEventSchema, type SessionSummary } from "@kinetics/telemetry";
import { callApi } from "@/lib/coach-api";
import { fieldErrorText } from "@/lib/fields";

/**
 * Session start/stop. Server Functions are reachable by direct POST, so they carry the
 * caller's own sign-in cookie to the API, which checks their role and organization
 * (P07-M01, D-041).
 */

export type ActionResult = { error: string } | null;

const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

/** Starts a synthetic session on the chosen venue field, or the built-in demo field. Real (non-synthetic) team sessions wait for the owner to authorize real student data. */
export async function startSession(_prev: ActionResult, formData: FormData): Promise<ActionResult> {
  const name = String(formData.get("name") ?? "").trim();
  if (name.length < 1 || name.length > 120) return { error: "Give the session a name (1–120 characters)." };
  const fieldId = String(formData.get("fieldId") ?? "");
  if (fieldId && !ID_RE.test(fieldId)) return { error: "Invalid field." };
  // P07-M03: a calibrated venue field, or the built-in fictional demo field.
  const res = await callApi("POST", "/v1/sessions", { name, synthetic: true, ...(fieldId ? { fieldId } : { field: SYNTHETIC_DEMO_FIELD }) });
  if (!(res instanceof Response)) return res;
  if (!res.ok) {
    const code = ((await res.json().catch(() => null)) as { error?: string } | null)?.error;
    return { error: code ? fieldErrorText(res.status, { error: code }) : `The API refused to start the session (${res.status}).` };
  }
  const session = (await res.json()) as SessionSummary;
  redirect(`/sessions/${session.id}`);
}

/** Ends a session: the API then rejects all further telemetry for it. */
export async function endSession(sessionId: string): Promise<ActionResult> {
  if (!ID_RE.test(sessionId)) return { error: "Invalid session id." };
  const res = await callApi("POST", `/v1/sessions/${sessionId}/end`);
  if (!(res instanceof Response)) return res;
  if (!res.ok) return { error: `The API refused to end the session (${res.status}).` };
  return null;
}

/** Records a coach's mark, or a drill starting or ending, on the session's timeline (P04-M01). */
export async function addSessionEvent(
  sessionId: string,
  input: { kind: "mark" | "drill_start" | "drill_end"; label?: string | null; deviceId?: string | null; t?: string },
): Promise<ActionResult> {
  if (!ID_RE.test(sessionId)) return { error: "Invalid session id." };
  // Only these fields, and always from a coach: a browser cannot claim to be the simulator.
  const body = createSessionEventSchema.safeParse({
    kind: input.kind,
    label: input.label?.trim() ? input.label.trim() : null,
    deviceId: input.deviceId ?? null,
    ...(input.t ? { t: input.t } : {}),
    source: "coach",
  });
  if (!body.success) return { error: body.error.issues[0]?.message ?? "Invalid event." };
  const res = await callApi("POST", `/v1/sessions/${sessionId}/events`, body.data);
  if (!(res instanceof Response)) return res;
  if (res.status === 409) return { error: "The session has ended; nothing more can be recorded." };
  if (!res.ok) return { error: `The API refused the event (${res.status}).` };
  return null;
}
