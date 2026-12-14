/**
 * The browser reaches the API through the web server, at the same origin: `/v1/…` is forwarded to
 * the API (next.config.ts rewrites), so the sign-in cookie is first-party and the live WebSocket
 * goes the same way (P07-M01, D-041).
 */
export const API_URL = "";

/** Raised when the API answers 401: the sign-in has ended. The account context then sends the person to sign in. */
export const SIGNED_OUT_EVENT = "kinetics:signed-out";
/**
 * Raised when the API answers 403: the role may have changed since the page read it (audit #97). The account
 * context then reads the sign-in status again, so the bar and the role-aware controls catch up.
 */
export const FORBIDDEN_EVENT = "kinetics:forbidden";

const announce = (status: number) => {
  if (typeof window === "undefined") return;
  if (status === 401) window.dispatchEvent(new Event(SIGNED_OUT_EVENT));
  else if (status === 403) window.dispatchEvent(new Event(FORBIDDEN_EVENT));
};

export const liveUrl = (sessionId: string) => {
  const { protocol, host } = window.location;
  return `${protocol === "https:" ? "wss" : "ws"}://${host}/v1/sessions/${encodeURIComponent(sessionId)}/live`;
};

export async function getJson<T>(path: string, signal?: AbortSignal): Promise<T> {
  const res = await fetch(`${API_URL}${path}`, { signal, cache: "no-store", credentials: "same-origin" });
  announce(res.status);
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
  // A 401 here is also a wrong password on the sign-in and setup forms, so only a refusal (403) is announced.
  if (res.status === 403) announce(res.status);
  const text = await res.text();
  let data: T | null = null;
  try {
    data = text ? (JSON.parse(text) as T) : null;
  } catch {
    /* not JSON */
  }
  return { status: res.status, data };
}

/**
 * `sendJson` that never throws (audit #98): when no answer arrives (no connection, a reset connection) the status
 * is `null`, which means the outcome is UNKNOWN — the server may or may not have made the change. Callers check
 * the current state before offering a retry, so a lost acknowledgement does not lead to a duplicate.
 */
export async function trySendJson<T>(method: "POST" | "PUT" | "DELETE", path: string, body?: unknown): Promise<{ status: number | null; data: T | null }> {
  try {
    return await sendJson<T>(method, path, body);
  } catch {
    return { status: null, data: null };
  }
}
