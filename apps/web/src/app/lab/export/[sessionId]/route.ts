import { headers } from "next/headers";
import { isLoopbackHost } from "@/lib/net-guard";
import { serverApiConfig } from "@/lib/server-config";

/**
 * Telemetry export download (P03-M04). The API's export needs the token, so the
 * web server fetches it on the coach's behalf: loopback only, like every coach action.
 */
export async function GET(req: Request, ctx: RouteContext<"/lab/export/[sessionId]">): Promise<Response> {
  const { sessionId } = await ctx.params;
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(sessionId)) return Response.json({ error: "invalid_session_id" }, { status: 400 });
  const h = await headers();
  if (!isLoopbackHost(h.get("x-forwarded-host") ?? h.get("host"))) {
    return Response.json({ error: "Exports can only be downloaded on the computer running Kinetics (http://localhost)." }, { status: 403 });
  }
  const format = new URL(req.url).searchParams.get("format") === "json" ? "json" : "csv";
  const { baseUrl, token } = serverApiConfig();
  if (!token) return Response.json({ error: "the web server has no DEV_INGEST_TOKEN" }, { status: 503 });
  let res: Response;
  try {
    res = await fetch(`${baseUrl}/v1/sessions/${sessionId}/export?format=${format}`, { headers: { authorization: `Bearer ${token}` }, cache: "no-store" });
  } catch {
    return Response.json({ error: "api_unreachable" }, { status: 502 });
  }
  const out = new Headers();
  for (const k of ["content-type", "content-disposition", "x-kinetics-synthetic"]) {
    const v = res.headers.get(k);
    if (v) out.set(k, v);
  }
  return new Response(res.body, { status: res.status, headers: out });
}
