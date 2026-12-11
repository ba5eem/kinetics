import pg from "pg";
import { buildApp } from "./app";
import { loadConfig } from "./config";
import { LabManager } from "./lab/manager";
import { migrate } from "./migrate";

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
const lab = new LabManager({ pool, token: config.DEV_INGEST_TOKEN, log: { warn: (m) => console.warn(m), error: (m) => console.error(m) } });
const orphans = await lab.recover();
if (orphans.length) console.warn(`Simulation Lab: ${orphans.length} run(s) from a previous start marked interrupted.`);
const app = await buildApp({ pool, config, lab });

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
