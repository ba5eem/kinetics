// Creates .env from .env.example on first run. Never overwrites an existing .env.
// The file holds no secret by default: the first-run setup code is printed by the server (P07-M01).
import { copyFileSync, existsSync } from "node:fs";

const root = new URL("../", import.meta.url);
const env = new URL(".env", root);
if (!existsSync(env)) {
  copyFileSync(new URL(".env.example", root), env);
  console.log("Created .env from .env.example. Edit DATABASE_URL there if needed.");
}
