import pg from "pg";
import { buildApp } from "./app";
import { loadConfig } from "./config";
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
const app = await buildApp({ pool, config });

const shutdown = async () => {
  await app.close();
  await pool.end();
  process.exit(0);
};
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);

await app.listen({ port: config.PORT, host: config.HOST });
