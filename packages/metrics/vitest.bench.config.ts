import { defineConfig } from "vitest/config";

/** `pnpm --filter @kinetics/metrics bench`: benchmarks only (not part of `pnpm test`). */
export default defineConfig({ test: { include: ["src/**/*.bench.ts"], testTimeout: 600_000 } });
