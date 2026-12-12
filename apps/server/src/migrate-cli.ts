import pg from "pg";
import { migrate } from "./migrate";

const url = process.env.DATABASE_URL;
if (!url) throw new Error("DATABASE_URL is required");
const pool = new pg.Pool({ connectionString: url });
const applied = await migrate(pool, console.log);
console.log(applied.length ? `${applied.length} migration(s) applied` : "database is up to date");
await pool.end();
