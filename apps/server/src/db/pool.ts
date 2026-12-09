import pg from 'pg';

// bigint (int8) -> number: money in minor units stays far below 2^53.
pg.types.setTypeParser(pg.types.builtins.INT8, (v) => Number(v));
// numeric -> number (e.g. coupon percentages)
pg.types.setTypeParser(pg.types.builtins.NUMERIC, (v) => Number(v));

export type Db = pg.Pool;
export type DbClient = pg.PoolClient;
export type Queryable = Pick<pg.Pool, 'query'> | Pick<pg.PoolClient, 'query'>;

export function createPool(connectionString: string, max = 10): Db {
  return new pg.Pool({ connectionString, max });
}

/** Runs fn inside a transaction. Rolls back on any error. */
export async function withTransaction<T>(db: Db, fn: (client: DbClient) => Promise<T>): Promise<T> {
  const client = await db.connect();
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

export const DEFAULT_LOCK_TIMEOUT_MS = 5000;

/** Transaction-local lock_timeout: applies to every lock wait in this transaction, resets at COMMIT/ROLLBACK. */
export async function setLockTimeout(tx: DbClient, ms: number): Promise<void> {
  await tx.query(`SELECT set_config('lock_timeout', $1, true)`, [`${ms}ms`]);
}

/** SQLSTATE 55P03 lock_not_available: raised when lock_timeout expires. */
export function isLockTimeout(error: unknown): boolean {
  return (error as { code?: string })?.code === '55P03';
}

/** True for Postgres unique-constraint violations (optionally for a specific constraint). */
export function isUniqueViolation(error: unknown, constraint?: string): boolean {
  const e = error as { code?: string; constraint?: string };
  return e?.code === '23505' && (!constraint || e.constraint === constraint);
}
