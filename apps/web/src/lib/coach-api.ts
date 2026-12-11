import { headers } from "next/headers";
import { isLoopbackHost } from "@/lib/net-guard";
import { serverApiConfig } from "@/lib/server-config";

/**
 * The web server's own calls to the API with the development token, for coach
 * actions (sessions, Simulation Lab). Server-only: imported by Server Functions
 * and route handlers, never by client components, and not itself a Server
 * Function (so it cannot be called directly from a browser).
 */
export async function callApi(method: "POST" | "PUT" | "DELETE" | "GET", path: string, body?: unknown): Promise<Response | { error: string }> {
  // Coach actions are for the machine the stack runs on, never for the LAN/HTTPS publisher endpoint (D-020).
  const h = await headers();
  if (!isLoopbackHost(h.get("x-forwarded-host") ?? h.get("host"))) {
    return { error: "This can only be done from the computer running Kinetics (http://localhost)." };
  }
  const { baseUrl, token } = serverApiConfig();
  if (!token) {
    return { error: "The web server has no DEV_INGEST_TOKEN, so it cannot make changes. Set it (see README) and restart." };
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

