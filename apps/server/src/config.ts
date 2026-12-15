import { z } from "zod";
import { SETUP_CODE_MAX, SETUP_CODE_MIN } from "./auth/crypto";

const envSchema = z.object({
  DATABASE_URL: z.string().min(1),
  PORT: z.coerce.number().int().min(0).max(65535).default(4000),
  /** Default binds to loopback only; in Docker the API is reachable only on the internal network (browsers use the web server). */
  HOST: z.string().default("127.0.0.1"),
  /** Browser origins (comma-separated) allowed besides the web server's own host, e.g. the HTTPS address phones use. */
  WEB_ORIGIN: z.string().default("http://localhost:3000"),
  /**
   * First-run setup code (P07-M01). When no account exists, the server prints a random one at start;
   * set this to choose it (automated installs, tests). Ignored once an administrator exists.
   */
  // Empty counts as unset: Docker Compose passes `${KINETICS_SETUP_CODE:-}` as "" when it is not set.
  KINETICS_SETUP_CODE: z.preprocess(
    (v) => (typeof v === "string" && v.trim() === "" ? undefined : v),
    // The messages never repeat the configured value (audit #91).
    z
      .string()
      .trim()
      .min(SETUP_CODE_MIN, `KINETICS_SETUP_CODE must be ${SETUP_CODE_MIN} to ${SETUP_CODE_MAX} characters (it is too short)`)
      .max(SETUP_CODE_MAX, `KINETICS_SETUP_CODE must be ${SETUP_CODE_MIN} to ${SETUP_CODE_MAX} characters (it is too long)`)
      .optional(),
  ),
  /** scrypt cost as log2 N; 17 (OWASP minimum) unless a slow machine needs less. Tests use less. */
  KINETICS_SCRYPT_LOG_N: z.coerce.number().int().min(10).max(20).default(17),
  /** Hours a device credential works at most (P07-M04); it also stops when its session ends. */
  KINETICS_DEVICE_CREDENTIAL_HOURS: z.coerce.number().int().min(1).max(24).default(12),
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
