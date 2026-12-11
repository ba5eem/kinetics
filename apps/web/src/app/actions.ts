"use server";

import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { SYNTHETIC_DEMO_FIELD } from "@kinetics/field";
import type { SessionSummary } from "@kinetics/telemetry";
import { isLoopbackHost } from "@/lib/net-guard";
import { serverApiConfig } from "@/lib/server-config";

/**
 * Session start/stop for the walking skeleton. Server Functions are reachable
 * by direct POST, so they run with the development token only and the web app
 * is published on loopback (D-019). Real coach authentication arrives in P07.
 */

export type ActionResult = { error: string } | null;

const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

async function callApi(method: "POST", path: string, body?: unknown): Promise<Response | { error: string }> {
  // Coach actions are for the machine the stack runs on, never for the LAN/HTTPS publisher endpoint (D-020).
  const h = await headers();
  if (!isLoopbackHost(h.get("x-forwarded-host") ?? h.get("host"))) {
    return { error: "Sessions can only be started or ended from the computer running Kinetics (http://localhost)." };
  }
  const { baseUrl, token } = serverApiConfig();
  if (!token) {
    return { error: "The web server has no DEV_INGEST_TOKEN, so it cannot start or end sessions. Set it (see README) and restart." };
  }
  try {
    return await fetch(`${baseUrl}${path}`, {
      method,
      headers: { authorization: `Bearer ${token}`, ...(body === undefined ? {} : { "content-type": "application/json" }) },
      body: body === undefined ? undefined : JSON.stringify(body),
      cache: "no-store",
    });
  } catch (e) {
    return { error: `Cannot reach the API at ${baseUrl} (${(e as Error).message}).` };
  }
}

/** Starts a synthetic session on the demo field. Real (non-synthetic) sessions wait for P07. */
export async function startSession(_prev: ActionResult, formData: FormData): Promise<ActionResult> {
  const name = String(formData.get("name") ?? "").trim();
  if (name.length < 1 || name.length > 120) return { error: "Give the session a name (1–120 characters)." };
  const res = await callApi("POST", "/v1/sessions", { name, synthetic: true, field: SYNTHETIC_DEMO_FIELD });
  if (!(res instanceof Response)) return res;
  if (!res.ok) return { error: `The API refused to start the session (${res.status}).` };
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
