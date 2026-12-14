import { parseArgs } from "node:util";
import { randomBytes } from "node:crypto";
import pg from "pg";
import { hashPassword, OWASP_SCRYPT, passwordProblem } from "./auth/crypto";
import * as auth from "./auth/repo";
import { tx } from "./db";
import { migrate } from "./migrate";

/**
 * Administration from the machine that runs Kinetics (P07-M01, docs/security.md §2):
 *   create-org      a further organization with its first administrator; on a first run with data
 *                   from before organizations it stops unless --claim-existing (audit #85)
 *   claim-org       the first administrator of an organization that has no account (recovery, audit #85)
 *   reset-password  a new password for an account (e.g. the only administrator forgot theirs)
 *   list-orgs       organizations, their number of accounts, and data without an administrator
 * Each change and its audit event commit together (audit #87).
 * Generated passwords are printed once; the person must change them after signing in.
 * In Docker: docker compose exec server node_modules/.bin/tsx src/admin-cli.ts <command> …
 * Without Docker: pnpm --filter @kinetics/server admin <command> … from the repository root (or pnpm admin inside apps/server).
 */

const USAGE = `Usage:
  pnpm admin create-org --name "Riverside High" --admin coach.lee [--display "Coach Lee"] [--claim-existing]
  pnpm admin claim-org --org org_default --admin coach.lee [--display "Coach Lee"] [--name "Riverside High"]
  pnpm admin reset-password --username coach.lee
  pnpm admin list-orgs`;

const { values, positionals } = parseArgs({
  args: process.argv.slice(2).filter((a) => a !== "--"),
  allowPositionals: true,
  options: {
    name: { type: "string" }, admin: { type: "string" }, display: { type: "string" }, username: { type: "string" },
    org: { type: "string" }, "claim-existing": { type: "boolean" },
  },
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
    const r = await auth.createOrganizationWithAdmin(
      pool,
      {
        orgName: name.slice(0, 100), username, displayName: (values.display?.trim() || username).slice(0, 80),
        passwordHash: await hashPassword(password, scrypt), claimExisting: values["claim-existing"] === true,
      },
      (o) => ({ orgId: o.orgId, actor: null, label: "command line", action: "account.create", outcome: "ok", targetType: "account", targetId: o.account.id, detail: { username, role: "admin", via: "create-org", ...(o.claimed ? { claimedExistingData: true } : {}) } }),
    );
    if ("conflict" in r) {
      if (r.conflict === "unclaimed_data") {
        console.error(
          `Not created. This install has data recorded before organizations existed (organization ${r.unclaimed!.join(", ")}), and no administrator yet.\n` +
            "It belongs to the first organization. Either open /setup in the web app and create the first administrator there,\n" +
            `or run this command again with --claim-existing to make "${name}" that organization (its data stays; it is renamed).`,
        );
      } else if (r.conflict === "already_set_up") {
        console.error("Not created: --claim-existing only applies before the first account exists.");
      } else console.error(`The username ${username} is taken.`);
      process.exit(1);
    }
    console.log(
      `${r.claimed ? `Claimed the existing organization ${r.orgId} (data recorded before organizations) as "${name}"` : `Created organization "${name}" (${r.orgId})`} with administrator ${username}.\n` +
        `Temporary password (shown once): ${password}\nSign in and change it under Account.`,
    );
  } else if (command === "claim-org") {
    const orgId = values.org?.trim() ?? "";
    const username = values.admin?.trim().toLowerCase();
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(orgId) || !username || !/^[a-z0-9][a-z0-9._-]{2,39}$/.test(username)) {
      console.error(`${USAGE}\n\n--org (an organization without accounts, see list-orgs) and --admin are required.`);
      process.exit(2);
    }
    const password = generatedPassword();
    const r = await auth.claimOrganization(
      pool,
      { orgId, username, displayName: (values.display?.trim() || username).slice(0, 80), passwordHash: await hashPassword(password, scrypt), orgName: values.name?.trim().slice(0, 100) || undefined },
      (o) => ({ orgId: o.orgId, actor: null, label: "command line", action: "account.create", outcome: "ok", targetType: "account", targetId: o.account.id, detail: { username, role: "admin", via: "claim-org" } }),
    );
    if ("conflict" in r) {
      console.error(
        r.conflict === "not_found" ? `No organization ${orgId}.` : r.conflict === "has_accounts" ? `Organization ${orgId} already has accounts: its administrators manage it.` : `The username ${username} is taken.`,
      );
      process.exit(1);
    }
    console.log(`Organization ${orgId} now has administrator ${username}.\nTemporary password (shown once): ${password}\nSign in and change it under Account.`);
  } else if (command === "reset-password") {
    const username = values.username?.trim().toLowerCase() ?? "";
    const account = await auth.findAccountForSignIn(pool, username);
    if (!account) {
      console.error(`No account named ${username}.`);
      process.exit(1);
    }
    const password = generatedPassword();
    if (passwordProblem(password)) throw new Error("generated password rejected");
    const hash = await hashPassword(password, scrypt);
    const ended = await tx(pool, async (c) => {
      await auth.setPasswordHash(c, account.id, hash);
      const n = await auth.revokeAccountSessions(c, account.id);
      await auth.audit(c, { orgId: account.orgId, actor: null, label: "command line", action: "account.password_reset", outcome: "ok", targetType: "account", targetId: account.id, detail: { username, via: "command line" } });
      return n;
    });
    console.log(`New temporary password for ${username} (shown once): ${password}\n${ended} sign-in(s) ended. Sign in and change it under Account.`);
  } else if (command === "list-orgs") {
    const { rows } = await pool.query<{ id: string; name: string; accounts: string }>(
      "SELECT o.id, o.name, count(a.id) AS accounts FROM organization o LEFT JOIN account a ON a.org_id = o.id GROUP BY o.id ORDER BY o.created_at",
    );
    for (const r of rows) console.log(`${r.id.padEnd(20)} ${r.accounts.padStart(3)} account(s)  ${r.name}`);
    if (!rows.length) console.log("No organizations yet: open /setup in the web app.");
    for (const o of await auth.unclaimedOrganizations(pool))
      console.log(
        `\n${o.id} has no administrator (${o.sessions} session(s), ${o.labTeams} lab team(s), ${o.collections} playbook collection(s)).\n` +
          `Give it one: pnpm admin claim-org --org ${o.id} --admin <username>   (docs/security.md, "Data from before organizations")`,
      );
  } else {
    console.error(USAGE);
    process.exit(2);
  }
} finally {
  await pool.end();
}
