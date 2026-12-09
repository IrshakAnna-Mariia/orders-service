import { Router } from 'express';
import { createOrderRequestSchema, idempotencyKeySchema, quoteRequestSchema } from '@orders-service/shared';
import type { Db } from '../db/pool';
import type { Logger } from '../lib/logger';
import { createOrder, quoteOrder } from '../services/orderService';

export interface OrdersRouterDeps {
  db: Db;
  logger: Logger;
  paymentTtlSeconds: number;
  lockTimeoutMs?: number | undefined;
}

export function ordersRouter({ db, logger, paymentTtlSeconds, lockTimeoutMs }: OrdersRouterDeps) {
  const router = Router();

  // T-301: review before placing. Same buildDraft as order creation; no side effects.
  router.post('/quote', async (req, res) => {
    const request = quoteRequestSchema.parse(req.body);
    res.json(await quoteOrder(db, request));
  });

  // T-302: place an order. Optional Idempotency-Key: 201 when created, 200 when replayed.
  router.post('/', async (req, res) => {
    const request = createOrderRequestSchema.parse(req.body);
    const idempotencyKey = idempotencyKeySchema.optional().parse(req.get('Idempotency-Key'));
    const { order, replayed } = await createOrder(db, request, {
      idempotencyKey,
      paymentTtlSeconds,
      lockTimeoutMs,
    });
    logger.info(
      {
        orderId: order.id,
        replayed,
        totalMinor: order.totalMinor,
        currency: order.currency,
      },
      replayed ? 'order replayed' : 'order created',
    );
    res.status(replayed ? 200 : 201).json(order);
  });

  return router;
}
