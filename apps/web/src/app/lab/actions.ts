"use server";

import type { CreateLabRun, LabInjection, LabPreview, LabRun, LabTeam, LabTeamMember } from "@kinetics/telemetry";
import { callApi } from "@/lib/coach-api";
import { apiErrorText } from "@/lib/lab";

/**
 * Simulation Lab changes (P03-M04). Like session start/stop, they run on the web
 * server with the development token and only for requests addressed to
 * loopback. The API validates every payload (strict schemas).
 */

export type LabResult<T> = { ok: true; data: T } | { ok: false; error: string };

const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

async function lab<T>(method: "POST" | "PUT" | "DELETE", path: string, body?: unknown): Promise<LabResult<T>> {
  const res = await callApi(method, path, body);
  if (!(res instanceof Response)) return { ok: false, error: res.error };
  const text = await res.text();
  const json = text ? (JSON.parse(text) as unknown) : null;
  if (!res.ok) return { ok: false, error: apiErrorText(res.status, json) };
  return { ok: true, data: json as T };
}

const badId = <T,>(): LabResult<T> => ({ ok: false, error: "Invalid id." });

export async function createTeam(name: string, seed: number): Promise<LabResult<LabTeam>> {
  return lab("POST", "/v1/lab/teams", { name, generate: { seed } });
}

export async function saveTeam(id: string, name: string, members: LabTeamMember[]): Promise<LabResult<LabTeam>> {
  if (!ID_RE.test(id)) return badId();
  return lab("PUT", `/v1/lab/teams/${id}`, { name, members });
}

export async function deleteTeam(id: string): Promise<LabResult<null>> {
  if (!ID_RE.test(id)) return badId();
  return lab("DELETE", `/v1/lab/teams/${id}`);
}

export async function previewRun(req: Omit<CreateLabRun, "name" | "rate">): Promise<LabResult<LabPreview>> {
  return lab("POST", "/v1/lab/preview", req);
}

export async function startRun(req: CreateLabRun): Promise<LabResult<LabRun>> {
  return lab("POST", "/v1/lab/runs", req);
}

export async function controlRun(
  id: string,
  c: { action: "pause" | "resume" | "stop" } | { action: "speed"; rate: number },
): Promise<LabResult<LabRun>> {
  if (!ID_RE.test(id)) return badId();
  return lab("POST", `/v1/lab/runs/${id}/control`, c);
}

export async function disconnectDevice(id: string, device: number, durationS: number | null): Promise<LabResult<LabInjection>> {
  if (!ID_RE.test(id)) return badId();
  return lab("POST", `/v1/lab/runs/${id}/disconnect`, { device, durationS });
}

export async function reproduceRun(id: string): Promise<LabResult<LabRun>> {
  if (!ID_RE.test(id)) return badId();
  return lab("POST", `/v1/lab/runs/${id}/reproduce`, {});
}
