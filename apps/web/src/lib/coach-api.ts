import { cookies } from "next/headers";
import { serverApiConfig } from "@/lib/server-config";

/**
 * The web server's calls to the API for a coach's changes (Server Functions). They carry the signed-in
 * person's own sign-in cookie, so the API applies that person's role and organization (P07-M01);
 * the web server has no credential of its own. Server-only: imported by Server Functions, never by
 * client components, and not itself a Server Function.
 */
export async function callApi(method: "POST" | "PUT" | "DELETE" | "GET", path: string, body?: unknown): Promise<Response | { error: string }> {
  const session = (await cookies()).get("kinetics_session")?.value;
  if (!session) return { error: "You are signed out. Sign in again to make changes." };
  const { baseUrl } = serverApiConfig();
  let res: Response;
  try {
    res = await fetch(`${baseUrl}${path}`, {
      method,
      headers: { cookie: `kinetics_session=${encodeURIComponent(session)}`, ...(body === undefined ? {} : { "content-type": "application/json" }) },
      body: body === undefined ? undefined : JSON.stringify(body),
      cache: "no-store",
    });
  } catch (e) {
    return { error: `Cannot reach the API at ${baseUrl} (${(e as Error).message}).` };
  }
  if (res.status === 401) return { error: "You are signed out. Sign in again to make changes." };
  if (res.status === 403) {
    const j = (await res.clone().json().catch(() => ({}))) as { needs?: string };
    if (j.needs) return { error: `Your role cannot do this (it needs ${j.needs === "admin" ? "an administrator" : `a ${j.needs}`}). Ask an administrator.` };
  }
  return res;
}
