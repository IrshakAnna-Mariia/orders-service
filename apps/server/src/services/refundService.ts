import type { PaymentStatus, RefundOrderResponseDto } from '@orders-service/shared';
import {
  DEFAULT_LOCK_TIMEOUT_MS,
  isLockTimeout,
  isUniqueViolation,
  setLockTimeout,
  withTransaction,
  type Db,
  type DbClient,
} from '../db/pool';
import { AppError, serviceBusy } from '../lib/errors';
import { loadOrderDto, orderNotFound, REFUND_COLUMNS, toRefundDto, type RefundRow } from './orderReadModel';

export interface RequestRefundOptions {
  idempotencyKey: string;
  lockTimeoutMs?: number | undefined;
}

export type RequestRefundResult = RefundOrderResponseDto & {
  replayed: boolean;
};

/**
 * Full refund request (T-701, brief §7.4). Only records the request: paid → refund_pending, a refunds row and a
 * 'refund.requested' outbox event, all in one transaction. The worker talks to the (simulated) provider later.
 * Same backstops as payments: a unique violation on the key is retried once (→ replay), lock timeout → 503.
 */
export async function requestRefund(
  db: Db,
  orderId: string,
  options: RequestRefundOptions,
): Promise<RequestRefundResult> {
  try {
    try {
      return await requestOnce(db, orderId, options);
    } catch (error) {
      if (!isUniqueViolation(error, 'refunds_idempotency_uq')) throw error;
      return await requestOnce(db, orderId, options);
    }
  } catch (error) {
    if (isLockTimeout(error)) throw serviceBusy();
    throw error;
  }
}

/** Lock order: (order, key) advisory lock → order row (conditional UPDATE) → new refund row. */
async function requestOnce(
  db: Db,
  orderId: string,
  { idempotencyKey, lockTimeoutMs = DEFAULT_LOCK_TIMEOUT_MS }: RequestRefundOptions,
): Promise<RequestRefundResult> {
  return withTransaction(db, async (tx) => {
    await setLockTimeout(tx, lockTimeoutMs);
    await tx.query(`SELECT pg_advisory_xact_lock(hashtextextended($1, 0))`, [
      `refund:${orderId}:${idempotencyKey}`,
    ]);

    // Replay before any status check: a double click or network retry gets the original refund, never a 409.
    const prior = await tx.query<RefundRow>(
      `SELECT ${REFUND_COLUMNS} FROM refunds WHERE order_id = $1 AND idempotency_key = $2`,
      [orderId, idempotencyKey],
    );
    if (prior.rows[0]) {
      return {
        refund: toRefundDto(prior.rows[0]),
        order: await loadOrderDto(tx, orderId),
        replayed: true,
      };
    }

    // The only status-dependent step. order_status stays 'confirmed' (refund_pending/confirmed is a valid pair).
    const updated = await tx.query<{ total_minor: number }>(
      `UPDATE orders SET payment_status = 'refund_pending'
       WHERE id = $1 AND payment_status = 'paid'
       RETURNING total_minor`,
      [orderId],
    );
    if (updated.rowCount !== 1) await rejectRefund(tx, orderId);

    // Full amount incl. VAT (A-13). refunds_one_active_uq backs up "one active refund per order".
    const inserted = await tx.query<RefundRow>(
      `INSERT INTO refunds (order_id, amount_minor, idempotency_key) VALUES ($1, $2, $3)
       RETURNING ${REFUND_COLUMNS}`,
      [orderId, updated.rows[0]!.total_minor, idempotencyKey],
    );
    const refund = inserted.rows[0]!;
    await tx.query(
      `INSERT INTO outbox_events (type, order_id, dedupe_key, payload)
       VALUES ('refund.requested', $1::uuid, 'refund.requested:' || $2::text,
               jsonb_build_object('refundId', $2::text, 'orderId', $1::text))`,
      [orderId, refund.id],
    );

    return {
      refund: toRefundDto(refund),
      order: await loadOrderDto(tx, orderId),
      replayed: false,
    };
  });
}

/** 0 rows updated: explain why, with the current order. Nothing has been written. */
async function rejectRefund(tx: DbClient, orderId: string): Promise<never> {
  const { rows } = await tx.query<{ payment_status: PaymentStatus }>(
    `SELECT payment_status FROM orders WHERE id = $1`,
    [orderId],
  );
  const current = rows[0];
  if (!current) throw orderNotFound();
  const details = { order: await loadOrderDto(tx, orderId) };

  switch (current.payment_status) {
    case 'refund_pending':
      throw new AppError(
        'REFUND_IN_PROGRESS',
        409,
        'A refund for this order is already being processed',
        details,
      );
    case 'refunded':
      throw new AppError('ORDER_ALREADY_REFUNDED', 409, 'This order has already been refunded', details);
    default: // pending or expired: never paid
      throw new AppError('ORDER_NOT_PAID', 409, 'Only a paid order can be refunded', details);
  }
}
