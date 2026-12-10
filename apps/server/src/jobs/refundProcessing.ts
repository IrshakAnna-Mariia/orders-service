import { withTransaction, type Db } from '../db/pool';
import type { Logger } from '../lib/logger';
import { REFUND_COLUMNS, type RefundRow } from '../services/orderReadModel';
import type { RefundGateway } from '../services/refundGateway';
import type { OutboxEvent } from './outbox';

// T-701 worker side: handles 'refund.requested' outbox events. At-least-once delivery means this may run twice
// for the same refund; every step is a conditional UPDATE, so a second run changes nothing.

export const REFUND_NOT_PROCESSED_REASON = 'Refund could not be processed, please try again later';

interface RefundPayload {
  refundId: string;
}

async function loadRefund(
  db: Db,
  event: OutboxEvent,
): Promise<(RefundRow & { currency: 'GBP' | 'EUR' }) | null> {
  const { refundId } = event.payload as RefundPayload;
  if (!refundId) throw new Error('refund.requested event without refundId');
  const { rows } = await db.query<RefundRow & { currency: 'GBP' | 'EUR' }>(
    `SELECT ${REFUND_COLUMNS.split(', ')
      .map((c) => `r.${c}`)
      .join(', ')}, o.currency
     FROM refunds r JOIN orders o ON o.id = r.order_id WHERE r.id = $1`,
    [refundId],
  );
  return rows[0] ?? null;
}

/**
 * Applies the provider's answer in one transaction. Lock order as everywhere: order row first, then the refund row.
 * Either UPDATE missing its row means the state is not what this refund expects → throw, roll back.
 */
async function settleRefund(
  db: Db,
  refund: RefundRow,
  outcome: { succeeded: true } | { succeeded: false; reason: string },
): Promise<void> {
  await withTransaction(db, async (tx) => {
    if (outcome.succeeded) {
      const order = await tx.query(
        `UPDATE orders SET payment_status = 'refunded', order_status = 'refunded', refunded_at = now()
         WHERE id = $1 AND payment_status = 'refund_pending'`,
        [refund.order_id],
      );
      const updated = await tx.query(
        `UPDATE refunds SET status = 'succeeded', processed_at = now() WHERE id = $1 AND status = 'requested'`,
        [refund.id],
      );
      if (order.rowCount !== 1 || updated.rowCount !== 1) {
        throw new Error(`refund ${refund.id}: order not refund_pending or refund not requested`);
      }
      // Refund confirmation email (optional per ticket), through the same outbox relay.
      await tx.query(
        `INSERT INTO outbox_events (type, order_id, dedupe_key, payload)
         VALUES ('order.refunded', $1::uuid, 'order.refunded:' || $1::text,
                 jsonb_build_object('orderId', $1::text, 'refundId', $2::text))`,
        [refund.order_id, refund.id],
      );
    } else {
      // Back to paid (order_status stayed 'confirmed'): the customer may request again.
      const order = await tx.query(
        `UPDATE orders SET payment_status = 'paid' WHERE id = $1 AND payment_status = 'refund_pending'`,
        [refund.order_id],
      );
      const updated = await tx.query(
        `UPDATE refunds SET status = 'failed', failure_reason = $2, processed_at = now()
         WHERE id = $1 AND status = 'requested'`,
        [refund.id, outcome.reason],
      );
      if (order.rowCount !== 1 || updated.rowCount !== 1) {
        throw new Error(`refund ${refund.id}: order not refund_pending or refund not requested`);
      }
    }
  });
}

/** Outbox handler for 'refund.requested'. Technical errors from the gateway propagate → the outbox retries. */
export function createRefundRequestedHandler({
  db,
  gateway,
  logger,
}: {
  db: Db;
  gateway: RefundGateway;
  logger?: Logger;
}) {
  return async (event: OutboxEvent): Promise<void> => {
    const refund = await loadRefund(db, event);
    if (!refund) throw new Error('refund not found');
    if (refund.status !== 'requested') return; // already settled by an earlier delivery

    const result = await gateway.refund({
      refundId: refund.id,
      orderId: refund.order_id,
      amountMinor: refund.amount_minor,
      currency: refund.currency,
    });
    const log = logger?.child({
      job: 'refunds',
      orderId: refund.order_id,
      refundId: refund.id,
    });
    if (result.outcome === 'succeeded') {
      await settleRefund(db, refund, { succeeded: true });
      log?.info('refund succeeded');
    } else {
      await settleRefund(db, refund, {
        succeeded: false,
        reason: result.reason,
      });
      log?.warn({ reason: result.reason }, 'refund declined');
    }
  };
}

/**
 * Dead-letter hook for 'refund.requested': after the last retry, give the order back (paid, refund failed) instead
 * of leaving it in refund_pending forever (refunds_one_active_uq would block every new request).
 */
export function createRefundDeadLetterHook({ db, logger }: { db: Db; logger?: Logger }) {
  return async (event: OutboxEvent): Promise<void> => {
    const refund = await loadRefund(db, event);
    if (!refund || refund.status !== 'requested') return;
    await settleRefund(db, refund, {
      succeeded: false,
      reason: REFUND_NOT_PROCESSED_REASON,
    });
    logger?.error(
      { job: 'refunds', orderId: refund.order_id, refundId: refund.id },
      'refund gave up after retries',
    );
  };
}
