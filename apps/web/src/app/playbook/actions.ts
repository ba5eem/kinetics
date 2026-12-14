"use server";

import type { PlayCollection, PlayDoc, StoredPlay } from "@kinetics/playbook";
import { callApi } from "@/lib/coach-api";
import { apiErrorText } from "@/lib/lab";

/**
 * Playbook changes (P06-M03). Like the other coach actions they run on the web server
 * with the caller's sign-in cookie. The API checks role, organization and
 * every play document.
 */

export type PlaybookResult<T> = { ok: true; data: T } | { ok: false; error: string; conflict?: StoredPlay };

const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const badId = <T,>(): PlaybookResult<T> => ({ ok: false, error: "Invalid id." });

async function call<T>(method: "POST" | "PUT" | "DELETE", path: string, body?: unknown): Promise<PlaybookResult<T>> {
  const res = await callApi(method, path, body);
  if (!(res instanceof Response)) return { ok: false, error: res.error };
  const text = await res.text();
  const json = text ? (JSON.parse(text) as unknown) : null;
  if (res.ok) return { ok: true, data: json as T };
  const j = (json ?? {}) as { error?: string; problems?: string[]; current?: StoredPlay };
  if (j.error === "version_conflict" && j.current)
    return { ok: false, error: "This play was changed elsewhere since you opened it. Load the saved version, or save yours as a copy.", conflict: j.current };
  if (j.error === "invalid_play" && j.problems) return { ok: false, error: `The play cannot be saved: ${j.problems.join(" ")}` };
  return { ok: false, error: apiErrorText(res.status, json) };
}

export async function createCollection(name: string, description = ""): Promise<PlaybookResult<PlayCollection>> {
  return call("POST", "/v1/playbook/collections", { name, description });
}

export async function updateCollection(id: string, name: string, description: string): Promise<PlaybookResult<PlayCollection>> {
  if (!ID_RE.test(id)) return badId();
  return call("PUT", `/v1/playbook/collections/${id}`, { name, description });
}

export async function deleteCollection(id: string): Promise<PlaybookResult<null>> {
  if (!ID_RE.test(id)) return badId();
  return call("DELETE", `/v1/playbook/collections/${id}`);
}

export async function reorderPlays(id: string, playIds: string[]): Promise<PlaybookResult<{ plays: StoredPlay[] }>> {
  if (!ID_RE.test(id) || !playIds.every((p) => ID_RE.test(p))) return badId();
  return call("PUT", `/v1/playbook/collections/${id}/order`, { playIds });
}

export async function createPlay(collectionId: string, document: PlayDoc): Promise<PlaybookResult<StoredPlay>> {
  if (!ID_RE.test(collectionId)) return badId();
  return call("POST", `/v1/playbook/collections/${collectionId}/plays`, { document });
}

export async function savePlay(id: string, document: PlayDoc, version: number): Promise<PlaybookResult<StoredPlay>> {
  if (!ID_RE.test(id)) return badId();
  return call("PUT", `/v1/playbook/plays/${id}`, { document, version });
}

export async function movePlay(id: string, collectionId: string): Promise<PlaybookResult<StoredPlay>> {
  if (!ID_RE.test(id) || !ID_RE.test(collectionId)) return badId();
  return call("POST", `/v1/playbook/plays/${id}/move`, { collectionId });
}

/**
 * Deletes the play as the coach saw it when confirming: in that collection, at that version. If it was
 * moved or changed since, the API keeps it and this says what changed (audit #51).
 */
export async function deletePlay(id: string, collectionId: string, version: number): Promise<PlaybookResult<null>> {
  if (!ID_RE.test(id) || !ID_RE.test(collectionId) || !Number.isInteger(version) || version < 1) return badId();
  const res = await callApi("DELETE", `/v1/playbook/plays/${id}?${new URLSearchParams({ collectionId, version: String(version) })}`);
  if (!(res instanceof Response)) return { ok: false, error: res.error };
  if (res.ok) return { ok: true, data: null };
  const text = await res.text();
  const json = text ? (JSON.parse(text) as unknown) : null;
  const j = (json ?? {}) as { error?: string; changed?: string[]; current?: StoredPlay };
  if (res.status === 409 && j.error === "play_changed" && j.current) {
    const what = [
      ...(j.changed?.includes("collection") ? ["moved to another collection"] : []),
      ...(j.changed?.includes("version") ? [`changed (now version ${j.current.version})`] : []),
    ];
    return { ok: false, error: `Not deleted: “${j.current.document.name}” was ${what.join(" and ") || "changed"} since you confirmed. The list now shows the current plays; delete again if you still want to.`, conflict: j.current };
  }
  return { ok: false, error: apiErrorText(res.status, json) };
}
