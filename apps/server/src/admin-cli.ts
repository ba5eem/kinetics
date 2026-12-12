import { parseArgs } from "node:util";
import { randomBytes } from "node:crypto";
import pg from "pg";
import { hashPassword, OWASP_SCRYPT, passwordProblem } from "./auth/crypto";
import * as auth from "./auth/repo";
import { migrate } from "./migrate";

/**
 * Administration from the machine that runs Kinetics (P07-M01, docs/security.md §2):
 *   create-org      a further organization with its first administrator
 *   reset-password  a new password for an account (e.g. the only administrator forgot theirs)
 *   list-orgs       organizations and their number of accounts
 * Generated passwords are printed once; the person must change them after signing in.
 * In Docker: docker compose exec server pnpm admin <command> …
 */

const USAGE = `Usage:
  pnpm admin create-org --name "Riverside High" --admin coach.lee [--display "Coach Lee"]
  pnpm admin reset-password --username coach.lee
  pnpm admin list-orgs`;

const { values, positionals } = parseArgs({
  args: process.argv.slice(2).filter((a) => a !== "--"),
  allowPositionals: true,
  options: { name: { type: "string" }, admin: { type: "string" }, display: { type: "string" }, username: { type: "string" } },
});

/** 24 characters from an alphabet without look-alikes, in groups of four (about 118 bits). */
function generatedPassword(): string {
  const alphabet = "23456789abcdefghjkmnpqrstuvwxyz";
  const b = randomBytes(24);
  let s = "";
  for (let i = 0; i < 24; i++) s += alphabet[b[i]! % alphabet.length];
  return s.match(/.{4}/g)!.join("-");
}

const url = process.env.DATABASE_URL;
if (!url) {
  console.error("DATABASE_URL is not set.");
  process.exit(2);
}
const pool = new pg.Pool({ connectionString: url });
const scrypt = { ...OWASP_SCRYPT, logN: Number(process.env.KINETICS_SCRYPT_LOG_N ?? OWASP_SCRYPT.logN) };
try {
  await migrate(pool);
  const [command] = positionals;
  if (command === "create-org") {
    const name = values.name?.trim();
    const username = values.admin?.trim().toLowerCase();
    if (!name || !username || !/^[a-z0-9][a-z0-9._-]{2,39}$/.test(username)) {
      console.error(`${USAGE}\n\n--name (1–100 characters) and --admin (3–40: letters, digits, . _ -) are required.`);
      process.exit(2);
    }
    const password = generatedPassword();
    const r = await auth.createOrganizationWithAdmin(pool, {
      orgName: name.slice(0, 100), username, displayName: (values.display?.trim() || username).slice(0, 80),
      passwordHash: await hashPassword(password, scrypt), claimExisting: false,
    });
    if ("conflict" in r) {
      console.error(r.conflict === "username" ? `The username ${username} is taken.` : "Not created.");
      process.exit(1);
    }
    await auth.audit(pool, { orgId: r.orgId, actor: null, label: "command line", action: "account.create", outcome: "ok", targetType: "account", targetId: r.account.id, detail: { username, role: "admin", via: "create-org" } });
    console.log(`Created organization "${name}" (${r.orgId}) with administrator ${username}.\nTemporary password (shown once): ${password}\nSign in and change it under Account.`);
  } else if (command === "reset-password") {
    const username = values.username?.trim().toLowerCase() ?? "";
    const account = await auth.findAccountForSignIn(pool, username);
    if (!account) {
      console.error(`No account named ${username}.`);
      process.exit(1);
    }
    const password = generatedPassword();
    if (passwordProblem(password)) throw new Error("generated password rejected");
    await auth.setPasswordHash(pool, account.id, await hashPassword(password, scrypt));
    const ended = await auth.revokeAccountSessions(pool, account.id);
    await auth.audit(pool, { orgId: account.orgId, actor: null, label: "command line", action: "account.password_reset", outcome: "ok", targetType: "account", targetId: account.id, detail: { username, via: "command line" } });
    console.log(`New temporary password for ${username} (shown once): ${password}\n${ended} sign-in(s) ended. Sign in and change it under Account.`);
  } else if (command === "list-orgs") {
    const { rows } = await pool.query<{ id: string; name: string; accounts: string }>(
      "SELECT o.id, o.name, count(a.id) AS accounts FROM organization o LEFT JOIN account a ON a.org_id = o.id GROUP BY o.id ORDER BY o.created_at",
    );
    for (const r of rows) console.log(`${r.id.padEnd(20)} ${r.accounts.padStart(3)} account(s)  ${r.name}`);
    if (!rows.length) console.log("No organizations yet: open /setup in the web app.");
  } else {
    console.error(USAGE);
    process.exit(2);
  }
} finally {
  await pool.end();
}
