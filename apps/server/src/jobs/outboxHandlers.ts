import type { Db } from '../db/pool';
import type { Mailer } from '../email/mailer';
import { renderOrderConfirmation } from '../email/orderConfirmation';
import { loadOrderDto } from '../services/orderReadModel';
import type { OutboxHandlers } from './outbox';

/** Handler registry by event type. Unknown types are dead-lettered by the relay; new types need no migration. */
export function createOutboxHandlers({ db, mailer }: { db: Db; mailer: Mailer }): OutboxHandlers {
  return {
    // Confirmation email (brief §7.3) from the order snapshot, to the address stored on the order.
    'order.paid': async (event) => {
      if (!event.orderId) throw new Error('order.paid event without order_id');
      const order = await loadOrderDto(db, event.orderId);
      await mailer.send(renderOrderConfirmation(order, event.id));
    },
  };
}
