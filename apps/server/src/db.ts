import type { Pool, PoolClient } from "pg";

/**
 * Runs `fn` in one transaction on one client: everything it writes, including the audit event of a
 * change (audit #87), commits together or not at all.
 */
export async function tx<T>(pool: Pool, fn: (c: PoolClient) => Promise<T>): Promise<T> {
  const c = await pool.connect();
  try {
    await c.query("BEGIN");
    const out = await fn(c);
    await c.query("COMMIT");
    return out;
  } catch (e) {
    await c.query("ROLLBACK").catch(() => {});
    throw e;
  } finally {
    c.release();
  }
}
