/**
 * Single configuration source for E2E API and web endpoints (#102).
 * Override with E2E_API_HOST, E2E_API_PORT, E2E_WEB_HOST, E2E_WEB_PORT for isolated runs
 * alongside a fresh E2E_DATABASE_URL without editing test sources.
 */
function parsePort(raw: string | undefined, fallback: number, name: string): number {
  if (!raw) return fallback;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1 || n > 65535) throw new Error(`Invalid ${name}: ${raw}`);
  return n;
}

export const API_HOST = process.env.E2E_API_HOST ?? "127.0.0.1";
export const WEB_HOST = process.env.E2E_WEB_HOST ?? "localhost";
export const API_PORT = parsePort(process.env.E2E_API_PORT, 4100, "E2E_API_PORT");
export const WEB_PORT = parsePort(process.env.E2E_WEB_PORT, 3100, "E2E_WEB_PORT");
export const API_BASE_URL = `http://${API_HOST}:${API_PORT}`;
export const WEB_BASE_URL = `http://${WEB_HOST}:${WEB_PORT}`;
