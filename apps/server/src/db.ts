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

/**
 * Runs the reads in `fn` on one REPEATABLE READ, READ ONLY transaction: every statement sees the same committed
 * state, so a response assembled from several queries never mixes two versions of the data (audits #134, #137).
 */
export async function snapshot<T>(pool: Pool, fn: (c: PoolClient) => Promise<T>): Promise<T> {
  const c = await pool.connect();
  try {
    await c.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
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
