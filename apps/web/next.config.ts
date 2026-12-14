import type { NextConfig } from "next";

// Where the web server reaches the API. Read when the app is built (`next build`) or when `next dev` starts.
const apiUrl = (process.env.INTERNAL_API_URL ?? "http://localhost:4000").replace(/\/$/, "");

const nextConfig: NextConfig = {
  cacheComponents: true,
  partialPrefetching: true,
  // Workspace packages are TypeScript source; Next compiles them.
  transpilePackages: ["@kinetics/field", "@kinetics/metrics", "@kinetics/telemetry"],
  // The browser reaches the API at the same origin (P07-M01, D-041): the sign-in cookie is first-party
  // and the live WebSocket upgrade is forwarded too.
  async rewrites() {
    return [{ source: "/v1/:path*", destination: `${apiUrl}/v1/:path*` }];
  },
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
