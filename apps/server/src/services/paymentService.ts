import type { Currency, PaymentStatus, PayOrderRequest, PayOrderResponseDto } from '@orders-service/shared';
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
import {
  loadOrderDto,
  orderNotFound,
  PAYMENT_ATTEMPT_COLUMNS,
  toAttemptDto,
  type PaymentAttemptRow,
} from './orderReadModel';
import type { ChargeResult, PaymentGateway } from './paymentGateway';

export interface PayOrderOptions {
  idempotencyKey: string;
  /** Max wait for any lock before giving up with 503. Default 5000. */
  lockTimeoutMs?: number | undefined;
}

export type PayOrderResult = PayOrderResponseDto & { replayed: boolean };

/**
 * Simulated payment (T-401). One key = one attempt: a replay returns the original attempt (+ the current order),
 * whatever happened to the order since. Two backstops around the transaction, as in createOrder:
 * - unique violation on payment_attempts_idempotency_uq (only if the advisory lock were bypassed) → retried once,
 *   which finds the committed attempt → replay or 422, never a 500;
 * - lock_timeout → 503 SERVICE_BUSY; nothing is stored, so the client retries with the same key.
 */
export async function payOrder(
  db: Db,
  gateway: PaymentGateway,
  orderId: string,
  request: PayOrderRequest,
  options: PayOrderOptions,
): Promise<PayOrderResult> {
  try {
    try {
      return await payOnce(db, gateway, orderId, request, options);
    } catch (error) {
      if (!isUniqueViolation(error, 'payment_attempts_idempotency_uq')) throw error;
      return await payOnce(db, gateway, orderId, request, options);
    }
  } catch (error) {
    if (isLockTimeout(error)) throw serviceBusy();
    throw error;
  }
}

/** The attempt a request asks for, as stored: used to tell a replay from a reused key. */
function requestedAttempt(request: PayOrderRequest) {
  return request.outcome === 'success'
    ? { outcome: 'succeeded', failureReason: null }
    : { outcome: 'failed', failureReason: request.failureReason };
}

/**
 * Lock order, identical in every transaction touching an order: (order, key) advisory lock → order row
 * (conditional UPDATE) → customer row (counter). The T-501 sweeper takes order rows before customer rows too.
 */
async function payOnce(
  db: Db,
  gateway: PaymentGateway,
  orderId: string,
  request: PayOrderRequest,
  { idempotencyKey, lockTimeoutMs = DEFAULT_LOCK_TIMEOUT_MS }: PayOrderOptions,
): Promise<PayOrderResult> {
  return withTransaction(db, async (tx) => {
    await setLockTimeout(tx, lockTimeoutMs);

    // 1. Same key in flight elsewhere (any instance) → wait here, then see its committed attempt below.
    await tx.query(`SELECT pg_advisory_xact_lock(hashtextextended($1, 0))`, [
      `pay:${orderId}:${idempotencyKey}`,
    ]);

    // 2. Replay check BEFORE any status check: a replay is never a 409, even if the order is paid/expired now.
    const prior = await tx.query<PaymentAttemptRow>(
      `SELECT ${PAYMENT_ATTEMPT_COLUMNS} FROM payment_attempts WHERE order_id = $1 AND idempotency_key = $2`,
      [orderId, idempotencyKey],
    );
    if (prior.rows[0]) {
      const stored = prior.rows[0];
      const wanted = requestedAttempt(request);
      if (stored.outcome !== wanted.outcome || stored.failure_reason !== wanted.failureReason) {
        throw new AppError(
          'IDEMPOTENCY_KEY_REUSED',
          422,
          'This Idempotency-Key was already used for a different payment request',
        );
      }
      return {
        attempt: toAttemptDto(stored),
        order: await loadOrderDto(tx, orderId),
        replayed: true,
      };
    }

    // 3. Amount = stored total snapshot (immutable; reading it is not a status check).
    const found = await tx.query<{ total_minor: number; currency: Currency }>(
      `SELECT total_minor, currency FROM orders WHERE id = $1`,
      [orderId],
    );
    const order = found.rows[0];
    if (!order) throw orderNotFound();

    const charge: ChargeResult = await gateway.charge({
      orderId,
      amountMinor: order.total_minor,
      currency: order.currency,
      idempotencyKey,
      simulate: request,
    });

    // 4. The only status-dependent step: one conditional UPDATE per outcome, DB clock for the deadline.
    //    Failure leaves the status unchanged but still has to be pending and in time, so a failed attempt
    //    can never be recorded after the order was paid or expired.
    const guarded =
      charge.outcome === 'succeeded'
        ? await tx.query<{ customer_id: string }>(
            `UPDATE orders SET payment_status = 'paid', order_status = 'confirmed', paid_at = now()
             WHERE id = $1 AND payment_status = 'pending' AND expires_at > now()
             RETURNING customer_id`,
            [orderId],
          )
        : await tx.query<{ customer_id: string }>(
            `UPDATE orders SET updated_at = now()
             WHERE id = $1 AND payment_status = 'pending' AND expires_at > now()
             RETURNING customer_id`,
            [orderId],
          );
    if (guarded.rowCount !== 1) await rejectPayment(tx, orderId);
    const customerId = guarded.rows[0]!.customer_id;

    const inserted = await tx.query<PaymentAttemptRow>(
      `INSERT INTO payment_attempts (order_id, outcome, failure_reason, amount_minor, idempotency_key)
       VALUES ($1, $2, $3, $4, $5)
       RETURNING ${PAYMENT_ATTEMPT_COLUMNS}`,
      [
        orderId,
        charge.outcome,
        charge.outcome === 'failed' ? charge.failureReason : null,
        order.total_minor,
        idempotencyKey,
      ],
    );

    if (charge.outcome === 'succeeded') {
      await tx.query(
        `UPDATE customers SET completed_orders_count = completed_orders_count + 1 WHERE id = $1`,
        [customerId],
      );
      // Confirmation email goes through the outbox (T-601): committed with the payment, sent by the worker.
      // Plain INSERT: a second order.paid for the same order is a bug, so the unique dedupe_key fails the payment.
      await tx.query(
        `INSERT INTO outbox_events (type, order_id, dedupe_key, payload)
         VALUES ('order.paid', $1::uuid, 'order.paid:' || $1::text, jsonb_build_object('orderId', $1::text))`,
        [orderId],
      );
    }

    return {
      attempt: toAttemptDto(inserted.rows[0]!),
      order: await loadOrderDto(tx, orderId),
      replayed: false,
    };
  });
}

/** 0 rows updated: explain why with the current order in the body. Nothing has been written. */
async function rejectPayment(tx: DbClient, orderId: string): Promise<never> {
  const { rows } = await tx.query<{
    payment_status: PaymentStatus;
    lapsed: boolean;
  }>(`SELECT payment_status, expires_at <= now() AS lapsed FROM orders WHERE id = $1`, [orderId]);
  const current = rows[0];
  if (!current) throw orderNotFound();
  const details = { order: await loadOrderDto(tx, orderId) };

  if (current.payment_status === 'paid') {
    throw new AppError('ORDER_ALREADY_PAID', 409, 'This order has already been paid', details);
  }
  if (current.payment_status === 'expired' || (current.payment_status === 'pending' && current.lapsed)) {
    throw new AppError('ORDER_EXPIRED', 409, 'The payment window for this order has closed', details);
  }
  throw new AppError(
    'INVALID_ORDER_STATE',
    409,
    `An order in status "${current.payment_status}" can't be paid`,
    details,
  );
}
