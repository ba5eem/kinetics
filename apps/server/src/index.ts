import pg from "pg";
import { buildApp } from "./app";
import { loadConfig } from "./config";
import { LabManager } from "./lab/manager";
import { migrate } from "./migrate";
import { newSetupCode, OWASP_SCRYPT } from "./auth/crypto";
import { countAccounts } from "./auth/repo";

const config = loadConfig();
const pool = new pg.Pool({ connectionString: config.DATABASE_URL });
try {
  await migrate(pool, (m) => console.log(m));
} catch (e) {
  const err = e as { code?: string; message?: string };
  const safeUrl = config.DATABASE_URL.replace(/:\/\/([^:@/]+):[^@/]*@/, "://$1:***@");
  console.error(`\nCannot use the database at ${safeUrl}\n  ${err.code ?? ""} ${err.message ?? e}`);
  console.error(
    "\nStart PostgreSQL first, e.g. `pnpm db:up` (Docker), or point DATABASE_URL in .env at your own server." +
      "\nThe database and role must exist (see README → Quick start).\n",
  );
  process.exit(1);
}
const lab = new LabManager({ pool, log: { warn: (m) => console.warn(m), error: (m) => console.error(m) } });
const orphans = await lab.recover();
if (orphans.length) console.warn(`Simulation Lab: ${orphans.length} run(s) from a previous start marked interrupted.`);
// First run (P07-M01): with no account yet, the first administrator is created with a one-time setup code.
const setupCode = config.KINETICS_SETUP_CODE ?? newSetupCode();
if ((await countAccounts(pool)) === 0) {
  console.log(
    "\n┌───────────────────────────────────────────────────────────────┐" +
      "\n│ Kinetics first-run setup                                      │" +
      "\n│ Open the web app and go to /setup. Setup code:                │" +
      `\n│   ${(config.KINETICS_SETUP_CODE ? "(the value of KINETICS_SETUP_CODE)" : setupCode).padEnd(60)}│` +
      "\n│ The code works until the first administrator exists.          │" +
      "\n└───────────────────────────────────────────────────────────────┘\n",
  );
}
if (config.KINETICS_SCRYPT_LOG_N < OWASP_SCRYPT.logN) console.warn(`KINETICS_SCRYPT_LOG_N=${config.KINETICS_SCRYPT_LOG_N} is below the OWASP minimum (17). Use it only for tests.`);
const app = await buildApp({
  pool,
  config,
  lab,
  auth: { setupCode, scrypt: { ...OWASP_SCRYPT, logN: config.KINETICS_SCRYPT_LOG_N } },
  enrollment: { deviceCredentialHours: config.KINETICS_DEVICE_CREDENTIAL_HOURS },
});

const shutdown = async () => {
  await app.close();
  await pool.end();
  process.exit(0);
};
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);

await app.listen({ port: config.PORT, host: config.HOST });
// Lab phantoms post to this server's own ingestion API, like any device.
const selfHost = ["0.0.0.0", "::", ""].includes(config.HOST) ? "127.0.0.1" : config.HOST.includes(":") ? `[${config.HOST}]` : config.HOST;
lab.baseUrl = `http://${selfHost}:${config.PORT}`;
