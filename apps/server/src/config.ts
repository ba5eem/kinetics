import { z } from "zod";

const envSchema = z.object({
  DATABASE_URL: z.string().min(1),
  /** Development-only shared ingestion token. Replaced by per-device credentials in P07. */
  DEV_INGEST_TOKEN: z.string().min(16, "DEV_INGEST_TOKEN must be at least 16 characters"),
  PORT: z.coerce.number().int().min(0).max(65535).default(4000),
  /** Default binds to loopback only: read endpoints are unauthenticated until P07. */
  HOST: z.string().default("127.0.0.1"),
  WEB_ORIGIN: z.string().default("http://localhost:3000"),
  LOG_LEVEL: z.enum(["fatal", "error", "warn", "info", "debug", "trace", "silent"]).default("info"),
});

export type Config = z.output<typeof envSchema>;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const r = envSchema.safeParse(env);
  if (!r.success) {
    const issues = r.error.issues.map((i) => `  ${i.path.join(".")}: ${i.message}`).join("\n");
    throw new Error(`Invalid server configuration:\n${issues}\nSee .env.example.`);
  }
  return r.data;
}
