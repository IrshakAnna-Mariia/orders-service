import type { Db } from '../db/pool';
import type { Mailer } from '../email/mailer';
import { renderOrderConfirmation, renderRefundConfirmation } from '../email/orderConfirmation';
import type { Logger } from '../lib/logger';
import { loadOrderDto } from '../services/orderReadModel';
import type { RefundGateway } from '../services/refundGateway';
import type { OutboxHandlers } from './outbox';
import { createRefundDeadLetterHook, createRefundRequestedHandler } from './refundProcessing';

export interface OutboxHandlerDeps {
  db: Db;
  mailer: Mailer;
  /** Needed for 'refund.requested'; without it those events have no handler. */
  refundGateway?: RefundGateway;
  logger?: Logger;
}

/** Handler registry by event type. Unknown types are dead-lettered by the relay; new types need no migration. */
export function createOutboxHandlers({
  db,
  mailer,
  refundGateway,
  logger,
}: OutboxHandlerDeps): OutboxHandlers {
  const handlers: OutboxHandlers = {
    // Confirmation email (brief §7.3) from the order snapshot, to the address stored on the order.
    'order.paid': async (event) => {
      if (!event.orderId) throw new Error('order.paid event without order_id');
      const order = await loadOrderDto(db, event.orderId);
      await mailer.send(renderOrderConfirmation(order, event.id));
    },
    // Refund confirmation email (T-701, optional).
    'order.refunded': async (event) => {
      if (!event.orderId) throw new Error('order.refunded event without order_id');
      const order = await loadOrderDto(db, event.orderId);
      await mailer.send(renderRefundConfirmation(order, event.id));
    },
  };
  // Refund processing (T-701): the provider call happens here, in the worker, never in the request.
  if (refundGateway)
    handlers['refund.requested'] = createRefundRequestedHandler({ db, gateway: refundGateway, logger });
  return handlers;
}

/** Repairs business state before an event is dead-lettered (see OutboxRelayOptions.deadLetterHooks). */
export function createDeadLetterHooks({ db, logger }: { db: Db; logger?: Logger }): OutboxHandlers {
  return { 'refund.requested': createRefundDeadLetterHook({ db, logger }) };
}
