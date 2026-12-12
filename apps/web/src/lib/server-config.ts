/**
 * Server-only: where the web server reaches the API (Server Functions, the /v1 rewrite).
 * Never imported by client components.
 */
export function serverApiConfig(): { baseUrl: string } {
  return { baseUrl: (process.env.INTERNAL_API_URL ?? "http://localhost:4000").replace(/\/$/, "") };
}
