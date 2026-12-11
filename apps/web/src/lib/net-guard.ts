/**
 * Host checks for the web server's privileged entry points.
 *
 * Session start/stop (Server Functions) are coach actions for the machine the
 * stack runs on. When the app is also published over HTTPS on the LAN (for the
 * iPhone publisher, P01-M04), those actions must not become reachable from the
 * network: they are refused unless the request is addressed to loopback.
 */
export function isLoopbackHost(hostHeader: string | null): boolean {
  if (!hostHeader) return false;
  const host = hostHeader.trim().toLowerCase();
  const name = host.startsWith("[") ? host.slice(0, host.indexOf("]") + 1) : host.split(":")[0]!;
  return name === "localhost" || name === "127.0.0.1" || name === "[::1]";
}

/** The routes the phone publisher may reach through the web server (everything else is refused). */
export function publisherRouteAllowed(method: string, path: string): boolean {
  const id = "[A-Za-z0-9_-]{1,64}";
  const rules: Array<[string, RegExp]> = [
    ["POST", /^v1\/telemetry$/],
    ["POST", /^v1\/sessions$/],
    ["POST", new RegExp(`^v1/sessions/${id}/devices$`)],
    ["POST", new RegExp(`^v1/sessions/${id}/end$`)],
    ["GET", new RegExp(`^v1/sessions/${id}$`)],
  ];
  return rules.some(([m, re]) => m === method && re.test(path));
}
