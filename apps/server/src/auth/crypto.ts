import { createHash, randomBytes, scrypt as scryptCb, timingSafeEqual, type ScryptOptions } from "node:crypto";

/**
 * Password hashing and random tokens (P07-M01, docs/security.md).
 *
 * Passwords: scrypt from node:crypto with OWASP's minimum parameters (N = 2^17, r = 8, p = 1:
 * 128 MiB and a few hundred milliseconds per hash). The parameters are stored in each hash, so
 * they can be raised later and old hashes still verify. Tests lower N to stay fast.
 * Tokens: 32 random bytes; only their SHA-256 digest is stored.
 */

export interface ScryptParams {
  logN: number;
  r: number;
  p: number;
}
export const OWASP_SCRYPT: ScryptParams = { logN: 17, r: 8, p: 1 };
const KEY_LEN = 32;

function scrypt(password: string, salt: Buffer, p: ScryptParams): Promise<Buffer> {
  const N = 2 ** p.logN;
  // scrypt needs 128·N·r bytes; Node's default limit is 32 MiB.
  const opts: ScryptOptions = { N, r: p.r, p: p.p, maxmem: 128 * N * p.r + 16 * 1024 * 1024 };
  return new Promise((resolve, reject) => scryptCb(password.normalize("NFKC"), salt, KEY_LEN, opts, (e, key) => (e ? reject(e) : resolve(key))));
}

/** At most this many hashes at once: each holds 128 MiB, and a burst of sign-ins must not exhaust memory. */
const MAX_CONCURRENT = 2;
let running = 0;
const waiting: (() => void)[] = [];
async function limited<T>(f: () => Promise<T>): Promise<T> {
  if (running >= MAX_CONCURRENT) await new Promise<void>((r) => waiting.push(r));
  running++;
  try {
    return await f();
  } finally {
    running--;
    waiting.shift()?.();
  }
}

export async function hashPassword(password: string, params: ScryptParams = OWASP_SCRYPT): Promise<string> {
  const salt = randomBytes(16);
  const key = await limited(() => scrypt(password, salt, params));
  return `scrypt$${params.logN}$${params.r}$${params.p}$${salt.toString("base64url")}$${key.toString("base64url")}`;
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const m = /^scrypt\$(\d{1,2})\$(\d{1,2})\$(\d{1,2})\$([A-Za-z0-9_-]+)\$([A-Za-z0-9_-]+)$/.exec(stored);
  if (!m) return false;
  const params = { logN: Number(m[1]), r: Number(m[2]), p: Number(m[3]) };
  if (params.logN < 10 || params.logN > 20 || params.r < 1 || params.r > 32 || params.p < 1 || params.p > 16) return false;
  const expected = Buffer.from(m[5]!, "base64url");
  const key = await limited(() => scrypt(password, Buffer.from(m[4]!, "base64url"), params));
  return key.length === expected.length && timingSafeEqual(key, expected);
}

/** A random secret with a prefix that says what it is: kt_ API token, kd_ device credential, ks_ sign-in, kr_ enrollment request (P07-M04). */
export const newSecret = (prefix: "kt" | "kd" | "ks" | "kr") => `${prefix}_${randomBytes(32).toString("base64url")}`;
export const digest = (secret: string) => createHash("sha256").update(secret).digest();
export const newId = (prefix: string) => `${prefix}_${randomBytes(9).toString("base64url")}`;

/** Constant-time comparison of two strings (for the setup code). */
export function sameString(a: string, b: string): boolean {
  const x = digest(a);
  const y = digest(b);
  return timingSafeEqual(x, y);
}

/**
 * Supported setup-code length (audit #91): the same range is checked at start (config.ts), by the setup API
 * (auth/routes.ts) and by the browser form (SetupForm.tsx `maxLength`), so any code the server accepts can be typed.
 */
export const SETUP_CODE_MIN = 12;
export const SETUP_CODE_MAX = 40;

/** A setup code that is easy to type: 4 groups of 4 from an alphabet without look-alikes (about 79 bits). */
export function newSetupCode(): string {
  const alphabet = "23456789ABCDEFGHJKMNPQRSTUVWXYZ";
  const bytes = randomBytes(16);
  let s = "";
  for (let i = 0; i < 16; i++) s += alphabet[bytes[i]! % alphabet.length];
  return s.match(/.{4}/g)!.join("-");
}

export const PASSWORD_MIN = 15;
export const PASSWORD_MAX = 128;

/**
 * NIST SP 800-63B-4 rules for a password used alone: at least 15 characters, at least 64 allowed,
 * no composition rules, and a check against values that are commonly used or expected. Without a
 * network connection there is no breached-password corpus; the check covers repeated and sequential
 * characters and passwords made from the username or organization name (docs/security.md, limitations).
 */
export function passwordProblem(password: string, context: string[] = []): string | null {
  const length = [...password.normalize("NFKC")].length;
  if (length < PASSWORD_MIN) return `Use at least ${PASSWORD_MIN} characters. A few unrelated words make a good password.`;
  if (length > PASSWORD_MAX) return `Use at most ${PASSWORD_MAX} characters.`;
  const lower = password.toLowerCase();
  const compact = lower.replace(/[^a-z0-9]/g, "");
  if (new Set(compact).size <= 3) return "That password repeats too few characters. Choose something less predictable.";
  for (const run of ["0123456789", "abcdefghijklmnopqrstuvwxyz", "qwertyuiopasdfghjklzxcvbnm"]) {
    if (compact.length >= 8 && run.includes(compact.slice(0, 8))) {
      return "That password starts with a keyboard or alphabet sequence. Choose something less predictable.";
    }
  }
  for (const word of ["password", "kinetics", "football", "letmein", "welcome", "qwerty"]) {
    if (compact.replace(/\d+$/, "").replace(word, "").length < 4 && compact.includes(word)) return "That password is too common. Choose something less predictable.";
  }
  for (const c of context.map((x) => x.toLowerCase().replace(/[^a-z0-9]/g, "")).filter((x) => x.length >= 3)) {
    if (compact.includes(c) && compact.replace(c, "").length < 8) return "The password must not be made from the username or organization name.";
  }
  return null;
}
