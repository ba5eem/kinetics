import { timingSafeEqual } from "node:crypto";
import { publisherRouteAllowed } from "@/lib/net-guard";
import { serverApiConfig } from "@/lib/server-config";

/**
 * Same-origin gateway for the phone publisher (/publish). The phone reaches
 * the web app over HTTPS; this forwards a small allowlist of API calls to the
 * internal API. Every request must carry the development ingestion token,
 * which is checked here as well as by the API. It is never added on the
 * phone's behalf (D-020).
 */
async function forward(req: Request, ctx: { params: Promise<{ path: string[] }> }): Promise<Response> {
  const path = (await ctx.params).path.join("/");
  if (!publisherRouteAllowed(req.method, path)) return Response.json({ error: "not_found" }, { status: 404 });
  const { baseUrl, token } = serverApiConfig();
  if (!token) return Response.json({ error: "publisher_disabled", detail: "the web server has no DEV_INGEST_TOKEN" }, { status: 503 });
  const got = Buffer.from((req.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, ""));
  const expected = Buffer.from(token);
  if (got.length !== expected.length || !timingSafeEqual(got, expected)) return Response.json({ error: "unauthorized" }, { status: 401 });

  const body = req.method === "POST" ? await req.text() : undefined;
  if (body !== undefined && body.length > 1024 * 1024) return Response.json({ error: "payload_too_large" }, { status: 413 });
  let res: Response;
  try {
    res = await fetch(`${baseUrl}/${path}`, {
      method: req.method,
      headers: { authorization: `Bearer ${token}`, ...(body ? { "content-type": "application/json" } : {}) },
      body: body || undefined,
      cache: "no-store",
    });
  } catch {
    return Response.json({ error: "api_unreachable" }, { status: 502 });
  }
  return new Response(await res.text(), { status: res.status, headers: { "content-type": "application/json" } });
}

export const GET = forward;
export const POST = forward;
