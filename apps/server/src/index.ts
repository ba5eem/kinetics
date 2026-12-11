import pg from "pg";
import { buildApp } from "./app";
import { loadConfig } from "./config";
import { migrate } from "./migrate";

const config = loadConfig();
const pool = new pg.Pool({ connectionString: config.DATABASE_URL });
await migrate(pool, (m) => console.log(m));
const app = await buildApp({ pool, config });

const shutdown = async () => {
  await app.close();
  await pool.end();
  process.exit(0);
};
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);

await app.listen({ port: config.PORT, host: config.HOST });
