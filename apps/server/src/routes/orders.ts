import { Router } from 'express';
import {
  createOrderRequestSchema,
  idempotencyKeySchema,
  orderIdSchema,
  orderSearchRequestSchema,
  payOrderRequestSchema,
  refundOrderRequestSchema,
  quoteRequestSchema,
} from '@orders-service/shared';
import type { Db } from '../db/pool';
import type { Logger } from '../lib/logger';
import { AppError } from '../lib/errors';
import { findCustomerIdByEmail } from '../services/customerService';
import { findOrderDto, listCustomerOrders, orderNotFound } from '../services/orderReadModel';
import { createOrder, quoteOrder } from '../services/orderService';
import type { PaymentGateway } from '../services/paymentGateway';
import { payOrder } from '../services/paymentService';
import { requestRefund } from '../services/refundService';

export interface OrdersRouterDeps {
  db: Db;
  logger: Logger;
  paymentTtlSeconds: number;
  lockTimeoutMs?: number | undefined;
  paymentGateway: PaymentGateway;
}

export function ordersRouter({
  db,
  logger,
  paymentTtlSeconds,
  lockTimeoutMs,
  paymentGateway,
}: OrdersRouterDeps) {
  const router = Router();

  // T-301: review before placing. Same buildDraft as order creation; no side effects.
  router.post('/quote', async (req, res) => {
    const request = quoteRequestSchema.parse(req.body);
    res.json(await quoteOrder(db, request));
  });

  // T-804: the customer's orders, newest first. POST keeps the email out of URLs and logs (A-20); never logged.
  router.post('/search', async (req, res) => {
    const { email, cursor, limit } = orderSearchRequestSchema.parse(req.body);
    const customerId = await findCustomerIdByEmail(db, email);
    if (!customerId)
      throw new AppError('CUSTOMER_NOT_FOUND', 404, "We couldn't find a customer with this email");
    res.json(await listCustomerOrders(db, customerId, { cursor, limit }));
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

  /** A malformed id can't be an order: 404 rather than a uuid cast error. */
  const parseOrderId = (raw: string) => {
    const parsed = orderIdSchema.safeParse(raw);
    if (!parsed.success) throw orderNotFound();
    return parsed.data;
  };

  // Order details: stored snapshot + effective (deadline-aware) status, available actions, payment attempts.
  router.get('/:id', async (req, res) => {
    const order = await findOrderDto(db, parseOrderId(req.params.id));
    if (!order) throw orderNotFound();
    res.json(order);
  });

  // T-401: simulated payment. Idempotency-Key is required: one key = one attempt; 201 new attempt, 200 replay.
  router.post('/:id/payments', async (req, res) => {
    const orderId = parseOrderId(req.params.id);
    const request = payOrderRequestSchema.parse(req.body);
    const rawKey = req.get('Idempotency-Key');
    if (rawKey === undefined) {
      throw new AppError('IDEMPOTENCY_KEY_REQUIRED', 400, 'Payments need an Idempotency-Key header');
    }
    const idempotencyKey = idempotencyKeySchema.parse(rawKey);

    const { attempt, order, replayed } = await payOrder(db, paymentGateway, orderId, request, {
      idempotencyKey,
      lockTimeoutMs,
    });
    logger.info(
      {
        orderId,
        attemptId: attempt.id,
        outcome: attempt.outcome,
        replayed,
        paymentStatus: order.paymentStatus,
      },
      replayed ? 'payment replayed' : 'payment attempt recorded',
    );
    res.status(replayed ? 200 : 201).json({ attempt, order });
  });

  // T-701: full refund request. Recorded here (202), processed by the worker; same Idempotency-Key rules as payments.
  router.post('/:id/refunds', async (req, res) => {
    const orderId = parseOrderId(req.params.id);
    refundOrderRequestSchema.parse(req.body ?? {});
    const rawKey = req.get('Idempotency-Key');
    if (rawKey === undefined) {
      throw new AppError('IDEMPOTENCY_KEY_REQUIRED', 400, 'Refunds need an Idempotency-Key header');
    }
    const idempotencyKey = idempotencyKeySchema.parse(rawKey);

    const { refund, order, replayed } = await requestRefund(db, orderId, { idempotencyKey, lockTimeoutMs });
    logger.info(
      { orderId, refundId: refund.id, replayed, paymentStatus: order.paymentStatus },
      replayed ? 'refund request replayed' : 'refund requested',
    );
    res.status(replayed ? 200 : 202).json({ refund, order });
  });

  return router;
}
