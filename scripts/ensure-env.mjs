// Creates .env from .env.example on first run, with a random development token.
// Never overwrites an existing .env.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";

const root = new URL("../", import.meta.url);
const env = new URL(".env", root);
if (!existsSync(env)) {
  const example = readFileSync(new URL(".env.example", root), "utf8");
  const token = randomBytes(24).toString("hex");
  writeFileSync(env, example.replace(/^DEV_INGEST_TOKEN=.*$/m, `DEV_INGEST_TOKEN=${token}`), { mode: 0o600 });
  console.log("Created .env with a random DEV_INGEST_TOKEN (local development only). Edit DATABASE_URL there if needed.");
}
