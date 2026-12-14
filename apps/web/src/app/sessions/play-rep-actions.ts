"use server";

import type { Assignment, AttackDir, PlacementFit, PlayRep, SuggestResponse } from "@kinetics/metrics";
import { callApi } from "@/lib/coach-api";
import { apiErrorText } from "@/lib/lab";

/**
 * Planned versus executed plays (P06-M04). Like the other coach actions these run on the web
 * server with the caller's sign-in cookie. The API checks role, organization and
 * every placement against the play and the session.
 */

export type RepResult<T> = { ok: true; data: T } | { ok: false; error: string; conflict?: PlayRep; fitChanged?: PlacementFit };

const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const badId = <T,>(): RepResult<T> => ({ ok: false, error: "Invalid id." });

async function call<T>(method: "POST" | "PUT" | "DELETE", path: string, body?: unknown): Promise<RepResult<T>> {
  const res = await callApi(method, path, body);
  if (!(res instanceof Response)) return { ok: false, error: res.error };
  const text = await res.text();
  const json = text ? (JSON.parse(text) as unknown) : null;
  if (res.ok) return { ok: true, data: json as T };
  const j = (json ?? {}) as { error?: string; problems?: string[]; current?: PlayRep; fit?: PlacementFit };
  if (j.error === "version_conflict" && j.current) return { ok: false, error: "This rep was changed elsewhere since you opened it. The saved version is shown.", conflict: j.current };
  if (j.error === "fit_changed" && j.fit) return { ok: false, error: "The stored positions now give a different alignment from the one shown. Nothing was saved.", fitChanged: j.fit };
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
  /** With a null spot: the coach's direction (the spot is fitted for it), or null to fit both. */
  dir: AttackDir | null;
  assignments: Assignment[];
  /** With a fitted spot: the fit the coach was shown; the API refuses (fit_changed) when it no longer holds (#71). */
  expectFit?: { spot: { x: number; y: number }; dir: AttackDir };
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
