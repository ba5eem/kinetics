/** Browser-visible API base URL (inlined at build time). */
export const API_URL = (process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:4000").replace(/\/$/, "");

export const liveUrl = (sessionId: string) =>
  `${API_URL.replace(/^http/, "ws")}/v1/sessions/${encodeURIComponent(sessionId)}/live`;

export async function getJson<T>(path: string, signal?: AbortSignal): Promise<T> {
  const res = await fetch(`${API_URL}${path}`, { signal, cache: "no-store" });
  if (!res.ok) throw new Error(`${res.status} ${res.statusText}`);
  return (await res.json()) as T;
}
