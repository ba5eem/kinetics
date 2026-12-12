"use server";

import type { Assignment, AttackDir, PlayRep, SuggestResponse } from "@kinetics/metrics";
import { callApi } from "@/lib/coach-api";
import { apiErrorText } from "@/lib/lab";

/**
 * Planned versus executed plays (P06-M04). Like the other coach actions these run on the web
 * server with the development token, only for requests addressed to loopback. The API checks
 * every placement against the play and the session.
 */

export type RepResult<T> = { ok: true; data: T } | { ok: false; error: string; conflict?: PlayRep };

const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const badId = <T,>(): RepResult<T> => ({ ok: false, error: "Invalid id." });

async function call<T>(method: "POST" | "PUT" | "DELETE", path: string, body?: unknown): Promise<RepResult<T>> {
  const res = await callApi(method, path, body);
  if (!(res instanceof Response)) return { ok: false, error: res.error };
  const text = await res.text();
  const json = text ? (JSON.parse(text) as unknown) : null;
  if (res.ok) return { ok: true, data: json as T };
  const j = (json ?? {}) as { error?: string; problems?: string[]; current?: PlayRep };
  if (j.error === "version_conflict" && j.current) return { ok: false, error: "This rep was changed elsewhere since you opened it. The saved version is shown.", conflict: j.current };
  if (j.problems?.length) return { ok: false, error: j.problems.join(" ") };
  if (j.error === "play_not_found") return { ok: false, error: "That play is no longer in the playbook." };
  return { ok: false, error: apiErrorText(res.status, json) };
}

/** Snaps of a play in a time range, or at a moment, with the suggested athletes, spot and direction. */
export async function suggestReps(sessionId: string, playId: string, range: { from: string; to: string } | { at: string }): Promise<RepResult<SuggestResponse>> {
  if (!ID_RE.test(sessionId) || !ID_RE.test(playId)) return badId();
  return call("POST", `/v1/sessions/${sessionId}/plays/suggest`, { playId, ...range });
}

export interface Placement {
  label: string | null;
  snapAt: string;
  /** null: fit from the athletes' alignment. */
  spot: { x: number; y: number } | null;
  dir: AttackDir | null;
  assignments: Assignment[];
}

export async function createRep(sessionId: string, playId: string, p: Placement): Promise<RepResult<PlayRep>> {
  if (!ID_RE.test(sessionId) || !ID_RE.test(playId)) return badId();
  return call("POST", `/v1/sessions/${sessionId}/plays`, { playId, ...p });
}

export async function updateRep(sessionId: string, repId: string, p: Placement, version: number): Promise<RepResult<PlayRep>> {
  if (!ID_RE.test(sessionId) || !ID_RE.test(repId)) return badId();
  return call("PUT", `/v1/sessions/${sessionId}/plays/${repId}`, { ...p, version });
}

export async function deleteRep(sessionId: string, repId: string): Promise<RepResult<null>> {
  if (!ID_RE.test(sessionId) || !ID_RE.test(repId)) return badId();
  return call("DELETE", `/v1/sessions/${sessionId}/plays/${repId}`);
}
