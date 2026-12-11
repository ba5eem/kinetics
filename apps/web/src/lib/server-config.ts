import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { parseEnv } from "node:util";

/**
 * Server-only settings for the web app's own calls to the API (session start
 * and stop). Never imported by client components; the token never reaches the
 * browser. In Docker these come from the environment; in host development the
 * token falls back to the repository's root .env (only that one key is read).
 */
export function serverApiConfig(): { baseUrl: string; token: string | null } {
  const baseUrl = (process.env.INTERNAL_API_URL ?? process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:4000").replace(/\/$/, "");
  let token = process.env.DEV_INGEST_TOKEN ?? null;
  if (!token) {
    const file = resolve(process.cwd(), "../../.env");
    if (existsSync(file)) token = parseEnv(readFileSync(file, "utf8")).DEV_INGEST_TOKEN ?? null;
  }
  return { baseUrl, token };
}
