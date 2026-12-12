/**
 * The browser reaches the API through the web server, at the same origin: `/v1/…` is forwarded to
 * the API (next.config.ts rewrites), so the sign-in cookie is first-party and the live WebSocket
 * goes the same way (P07-M01, D-041).
 */
export const API_URL = "";

/** Raised when the API answers 401: the sign-in has ended. The account context then sends the person to sign in. */
export const SIGNED_OUT_EVENT = "kinetics:signed-out";

export const liveUrl = (sessionId: string) => {
  const { protocol, host } = window.location;
  return `${protocol === "https:" ? "wss" : "ws"}://${host}/v1/sessions/${encodeURIComponent(sessionId)}/live`;
};

export async function getJson<T>(path: string, signal?: AbortSignal): Promise<T> {
  const res = await fetch(`${API_URL}${path}`, { signal, cache: "no-store", credentials: "same-origin" });
  if (res.status === 401 && typeof window !== "undefined") window.dispatchEvent(new Event(SIGNED_OUT_EVENT));
  if (!res.ok) throw new Error(`${res.status} ${res.statusText}`);
  return (await res.json()) as T;
}

/** JSON request from the browser with the sign-in cookie (account pages, the phone publisher). */
export async function sendJson<T>(method: "POST" | "PUT" | "DELETE", path: string, body?: unknown): Promise<{ status: number; data: T | null }> {
  const res = await fetch(`${API_URL}${path}`, {
    method,
    credentials: "same-origin",
    cache: "no-store",
    headers: body === undefined ? {} : { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let data: T | null = null;
  try {
    data = text ? (JSON.parse(text) as T) : null;
  } catch {
    /* not JSON */
  }
  return { status: res.status, data };
}
