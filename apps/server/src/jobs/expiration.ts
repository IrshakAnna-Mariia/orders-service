import { DEFAULT_LOCK_TIMEOUT_MS, setLockTimeout, withTransaction, type Db } from '../db/pool';
import type { Logger } from '../lib/logger';

// T-501 expiration sweeper (brief §7.2): unpaid orders become expired after their deadline, without any
// customer activity. Runs in the worker process; state lives in the DB, so restarts lose nothing and any number
// of workers can run it at once.

export interface ExpirationSweepOptions {
  /** Orders per transaction: keeps transactions (and row locks) short. */
  batchSize?: number;
  lockTimeoutMs?: number;
  logger?: Logger;
}

export interface ExpirationSweepResult {
  expiredOrderIds: string[];
}

/**
 * Expires every overdue pending order, one batch transaction at a time, until a batch comes back short
 * (catch-up after downtime happens in a single call).
 */
export async function runExpirationSweepOnce(
  db: Db,
  { batchSize = 100, lockTimeoutMs = DEFAULT_LOCK_TIMEOUT_MS, logger }: ExpirationSweepOptions = {},
): Promise<ExpirationSweepResult> {
  const expiredOrderIds: string[] = [];
  for (;;) {
    const batch = await expireBatch(db, batchSize, lockTimeoutMs);
    expiredOrderIds.push(...batch);
    for (const orderId of batch) logger?.info({ job: 'expiration', orderId }, 'order expired');
    if (batch.length < batchSize) break;
  }
  if (expiredOrderIds.length)
    logger?.info({ job: 'expiration', count: expiredOrderIds.length }, 'sweep done');
  return { expiredOrderIds };
}

/**
 * One transaction. Lock order: orders (SKIP LOCKED) → products (id order) → customers (id order), so two
 * sweepers can't deadlock each other, and nothing here waits on a lock a payment or an order creation could
 * be waiting on in turn (payment: order → customer; creation: products → coupon, no existing order).
 */
async function expireBatch(db: Db, batchSize: number, lockTimeoutMs: number): Promise<string[]> {
  return withTransaction(db, async (tx) => {
    await setLockTimeout(tx, lockTimeoutMs);

    // Rows another worker or an in-flight payment holds are skipped, never waited for: the payment then either
    // pays (and this order is no longer due) or finds nothing changed; the next sweep picks up what's left.
    // The conditional WHERE is the transition guard itself (now() = this transaction's start, DB clock).
    const expired = await tx.query<{ id: string; customer_id: string }>(
      `WITH due AS (
         SELECT id FROM orders
         WHERE payment_status = 'pending' AND expires_at <= now()
         ORDER BY expires_at
         LIMIT $1
         FOR UPDATE SKIP LOCKED
       )
       UPDATE orders o
       SET payment_status = 'expired', order_status = 'cancelled', expired_at = now()
       FROM due
       WHERE o.id = due.id AND o.payment_status = 'pending'
       RETURNING o.id, o.customer_id`,
      [batchSize],
    );
    const ids = expired.rows.map((r) => r.id);
    if (ids.length === 0) return [];

    // Release stock only for the orders THIS transaction expired: a second run (or a second worker) gets other
    // ids or none, so stock is never released twice. Backorderable products get it back too, even below zero (A-07).
    await tx.query(
      `SELECT id FROM products
       WHERE id IN (SELECT product_id FROM order_items WHERE order_id = ANY($1::uuid[]))
       ORDER BY id FOR UPDATE`,
      [ids],
    );
    await tx.query(
      `UPDATE products p SET in_stock = p.in_stock + r.qty
       FROM (SELECT product_id, sum(quantity)::int AS qty
             FROM order_items WHERE order_id = ANY($1::uuid[]) GROUP BY product_id) r
       WHERE p.id = r.product_id`,
      [ids],
    );

    // The coupon needs no statement: orders_coupon_live_uq only covers non-expired orders, so the status change
    // above released it (A-06).

    // abandoned_orders_count (A-11), one increment per expired order.
    const customerIds = expired.rows.map((r) => r.customer_id);
    await tx.query(`SELECT id FROM customers WHERE id = ANY($1::text[]) ORDER BY id FOR UPDATE`, [
      customerIds,
    ]);
    await tx.query(
      `UPDATE customers c SET abandoned_orders_count = c.abandoned_orders_count + r.n
       FROM (SELECT id, count(*)::int AS n FROM unnest($1::text[]) AS id GROUP BY id) r
       WHERE c.id = r.id`,
      [customerIds],
    );
    return ids;
  });
}
