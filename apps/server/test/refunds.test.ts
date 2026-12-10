import { randomUUID } from 'node:crypto';
import { afterAll, describe, expect, it } from 'vitest';
import pino from 'pino';
import supertest from 'supertest';
import type { OrderDto, RefundOrderResponseDto } from '@orders-service/shared';
import { createApp } from '../src/app';
import { createPool } from '../src/db/pool';
import type { MailMessage, Mailer } from '../src/email/mailer';
import { messageIdFor } from '../src/email/orderConfirmation';
import { processOutboxBatchOnce, type OutboxEvent } from '../src/jobs/outbox';
import { createDeadLetterHooks, createOutboxHandlers } from '../src/jobs/outboxHandlers';
import { createRefundRequestedHandler, REFUND_NOT_PROCESSED_REASON } from '../src/jobs/refundProcessing';
import { SimulatedRefundGateway, type RefundGateway, type RefundResult } from '../src/services/refundGateway';
import { createCoupon, createCustomer, createProduct, stockOf } from './helpers/fixtures';

// T-701 refunds against the real test database (never mocked). The refund provider and the mail transport are
// fakes; the relay is the real one. It processes every due event in the database, so assertions only look at
// this file's own orders and refunds.
const db = createPool(process.env.DATABASE_URL!, 20);
const api = supertest(createApp({ db, logger: pino({ level: 'silent' }), paymentTtlSeconds: 600 }));
afterAll(() => db.end());

class FakeMailer implements Mailer {
  sent: MailMessage[] = [];
  async send(message: MailMessage) {
    this.sent.push(message);
  }
}

/** Provider fake: answers with `next` (a result, or throws for a technical error) and counts calls per refund. */
class FakeRefundGateway implements RefundGateway {
  calls: string[] = [];
  constructor(public next: RefundResult | Error = { outcome: 'succeeded' }) {}
  async refund({ refundId }: { refundId: string }): Promise<RefundResult> {
    this.calls.push(refundId);
    if (this.next instanceof Error) throw this.next;
    return this.next;
  }
}

const relay = (gateway: RefundGateway, mailer: Mailer = new FakeMailer(), maxAttempts = 5) =>
  processOutboxBatchOnce(db, {
    handlers: createOutboxHandlers({ db, mailer, refundGateway: gateway }),
    deadLetterHooks: createDeadLetterHooks({ db }),
    batchSize: 100,
    maxAttempts,
    random: () => 0,
  });

async function drain(gateway: RefundGateway, mailer: Mailer = new FakeMailer()) {
  for (let i = 0; i < 50; i++) if ((await relay(gateway, mailer)).claimed === 0) return;
  throw new Error('outbox did not drain');
}

/** A paid GB order (1 × 1000 net, 10% coupon: total 1080) with its customer, product and coupon. */
async function paidOrder() {
  const customer = await createCustomer(db);
  const product = await createProduct(db, { gbp: 1000, inStock: 5 });
  const coupon = await createCoupon(db, customer.id);
  const placed = await api.post('/api/orders').send({
    email: customer.email,
    items: [{ productId: product, quantity: 1 }],
    couponCode: coupon.code,
  });
  const order = placed.body as OrderDto;
  const paid = await api
    .post(`/api/orders/${order.id}/payments`)
    .set('Idempotency-Key', randomUUID())
    .send({ outcome: 'success' });
  expect(paid.status).toBe(201);
  return { customer, product, coupon, order: paid.body.order as OrderDto };
}

const refund = (orderId: string, key: string | null = randomUUID(), body: object = {}) => {
  const req = api.post(`/api/orders/${orderId}/refunds`);
  if (key !== null) req.set('Idempotency-Key', key);
  return req.send(body);
};

async function state(orderId: string) {
  const { rows } = await db.query(
    `SELECT o.payment_status, o.order_status, o.refunded_at,
            c.completed_orders_count AS completed, c.abandoned_orders_count AS abandoned,
            (SELECT count(*)::int FROM refunds WHERE order_id = o.id) AS refunds,
            (SELECT count(*)::int FROM outbox_events WHERE order_id = o.id AND type = 'refund.requested') AS requested_events,
            (SELECT count(*)::int FROM outbox_events WHERE order_id = o.id AND type = 'order.refunded') AS refunded_events
     FROM orders o JOIN customers c ON c.id = o.customer_id WHERE o.id = $1`,
    [orderId],
  );
  return rows[0] as {
    payment_status: string;
    order_status: string;
    refunded_at: Date | null;
    completed: number;
    abandoned: number;
    refunds: number;
    requested_events: number;
    refunded_events: number;
  };
}

const refundEventId = async (refundId: string) =>
  (
    await db.query<{ id: string }>(`SELECT id FROM outbox_events WHERE dedupe_key = $1`, [
      `refund.requested:${refundId}`,
    ])
  ).rows[0]!.id;
const makeDue = (eventId: string) =>
  db.query(`UPDATE outbox_events SET next_attempt_at = now() WHERE id = $1`, [eventId]);

describe('POST /api/orders/:id/refunds — request', () => {
  it('202: paid → refund_pending, refund for the full total, one refund.requested event; nothing else changes', async () => {
    const { order, product } = await paidOrder();
    const res = await refund(order.id);

    expect(res.status).toBe(202);
    const body = res.body as RefundOrderResponseDto;
    expect(body.refund).toMatchObject({
      status: 'requested',
      amountMinor: 1080,
      failureReason: null,
      processedAt: null,
    });
    expect(body.order).toMatchObject({
      paymentStatus: 'refund_pending',
      orderStatus: 'confirmed',
      effectivePaymentStatus: 'refund_pending',
      availableActions: [],
      refunds: [body.refund],
    });
    expect(await state(order.id)).toMatchObject({
      payment_status: 'refund_pending',
      completed: 1,
      abandoned: 0,
      refunds: 1,
      requested_events: 1,
      refunded_events: 0,
    });
    expect(await stockOf(db, product)).toBe(4); // A-08: no restock on refund
  });

  it.each([
    ['a pending (unpaid) order', 'pending'],
    ['an order past its deadline', 'lapsed'],
    ['an expired order', 'expired'],
  ])('409 ORDER_NOT_PAID for %s; nothing written', async (_, kind) => {
    const customer = await createCustomer(db);
    const product = await createProduct(db);
    const placed = await api.post('/api/orders').send({
      email: customer.email,
      items: [{ productId: product, quantity: 1 }],
    });
    const orderId = placed.body.id as string;
    if (kind !== 'pending') {
      await db.query(
        `UPDATE orders SET created_at = now() - interval '11 minutes', expires_at = now() - interval '1 minute' WHERE id = $1`,
        [orderId],
      );
    }
    if (kind === 'expired') {
      await db.query(
        `UPDATE orders SET payment_status = 'expired', order_status = 'cancelled', expired_at = now()
         WHERE id = $1 AND payment_status = 'pending'`,
        [orderId],
      );
    }
    const res = await refund(orderId);
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('ORDER_NOT_PAID');
    expect(res.body.error.details.order.id).toBe(orderId);
    expect((await state(orderId)).refunds).toBe(0);
  });

  it('409 REFUND_IN_PROGRESS while a refund is pending, 409 ORDER_ALREADY_REFUNDED once refunded', async () => {
    const { order } = await paidOrder();
    await refund(order.id);
    const again = await refund(order.id);
    expect(again.status).toBe(409);
    expect(again.body.error.code).toBe('REFUND_IN_PROGRESS');

    await drain(new FakeRefundGateway());
    const after = await refund(order.id);
    expect(after.status).toBe(409);
    expect(after.body.error.code).toBe('ORDER_ALREADY_REFUNDED');
    expect((await state(order.id)).refunds).toBe(1);
  });

  it('404 for an unknown or malformed order id', async () => {
    for (const id of [randomUUID(), 'nope']) {
      const res = await refund(id);
      expect(res.status).toBe(404);
      expect(res.body.error.code).toBe('ORDER_NOT_FOUND');
    }
  });

  it('400 without an Idempotency-Key, and for a client-sent amount (full refunds only)', async () => {
    const { order } = await paidOrder();
    const noKey = await refund(order.id, null);
    expect(noKey.status).toBe(400);
    expect(noKey.body.error.code).toBe('IDEMPOTENCY_KEY_REQUIRED');
    const amount = await refund(order.id, randomUUID(), { amountMinor: 1 });
    expect(amount.status).toBe(400);
    expect(amount.body.error.code).toBe('VALIDATION_ERROR');
    expect((await state(order.id)).payment_status).toBe('paid');
  });

  it('a replay (double click / network retry) returns the original refund with 200 and writes nothing', async () => {
    const { order } = await paidOrder();
    const key = randomUUID();
    const first = await refund(order.id, key);
    const replay = await refund(order.id, key);
    expect([first.status, replay.status]).toEqual([202, 200]);
    expect(replay.body.refund).toEqual(first.body.refund);
    expect(await state(order.id)).toMatchObject({
      refunds: 1,
      requested_events: 1,
    });
  });
});

describe('POST /api/orders/:id/refunds — concurrency', () => {
  it('5 parallel refund requests (different keys) → exactly one refund', async () => {
    const { order } = await paidOrder();
    const results = await Promise.all(Array.from({ length: 5 }, () => refund(order.id)));

    expect(results.map((r) => r.status).sort()).toEqual([202, 409, 409, 409, 409]);
    for (const r of results.filter((r) => r.status === 409))
      expect(r.body.error.code).toBe('REFUND_IN_PROGRESS');
    expect(await state(order.id)).toMatchObject({
      payment_status: 'refund_pending',
      refunds: 1,
      requested_events: 1,
    });
  });

  it('5 parallel requests with the same key → one refund, same id everywhere', async () => {
    const { order } = await paidOrder();
    const key = randomUUID();
    const results = await Promise.all(Array.from({ length: 5 }, () => refund(order.id, key)));

    expect(results.map((r) => r.status).sort()).toEqual([200, 200, 200, 200, 202]);
    expect(new Set(results.map((r) => r.body.refund.id)).size).toBe(1);
    expect(await state(order.id)).toMatchObject({
      refunds: 1,
      requested_events: 1,
    });
  });
});

describe('refund processing in the worker', () => {
  it('happy path: refund_pending → refunded; refund succeeded; one refund email; counters, stock and coupon unchanged', async () => {
    const { order, product, coupon, customer } = await paidOrder();
    const { refund: requested } = (await refund(order.id)).body as RefundOrderResponseDto;
    const gateway = new FakeRefundGateway();
    const mailer = new FakeMailer();

    await drain(gateway, mailer);

    expect(gateway.calls.filter((id) => id === requested.id)).toHaveLength(1);
    const s = await state(order.id);
    expect(s).toMatchObject({
      payment_status: 'refunded',
      order_status: 'refunded',
      completed: 1,
      abandoned: 0,
      refunded_events: 1,
    });
    expect(s.refunded_at).not.toBeNull();

    const details = (await api.get(`/api/orders/${order.id}`)).body as OrderDto;
    expect(details).toMatchObject({
      effectivePaymentStatus: 'refunded',
      availableActions: [],
    });
    expect(details.refundedAt).not.toBeNull();
    expect(details.refunds).toMatchObject([{ id: requested.id, status: 'succeeded', amountMinor: 1080 }]);
    expect(details.refunds[0]!.processedAt).not.toBeNull();

    const { rows } = await db.query<{ id: string }>(
      `SELECT id FROM outbox_events WHERE order_id = $1 AND type = 'order.refunded'`,
      [order.id],
    );
    const emails = mailer.sent.filter((m) => m.messageId === messageIdFor(rows[0]!.id));
    expect(emails).toHaveLength(1);
    expect(emails[0]).toMatchObject({
      to: customer.email,
      subject: `Refund for order ${order.id.slice(0, 8).toUpperCase()}: £10.80`,
    });

    expect(await stockOf(db, product)).toBe(4); // A-08
    // A-06: the coupon stays used — a new order with it is still rejected.
    const reuse = await api.post('/api/orders').send({
      email: customer.email,
      items: [{ productId: product, quantity: 1 }],
      couponCode: coupon.code,
    });
    expect(reuse.status).toBe(422);
    expect(reuse.body.error.code).toBe('COUPON_ALREADY_USED');
  });

  it('decline: back to paid with the reason; the customer can request again', async () => {
    const { order } = await paidOrder();
    const { refund: first } = (await refund(order.id)).body as RefundOrderResponseDto;

    await drain(
      new FakeRefundGateway({
        outcome: 'declined',
        reason: 'Card account closed',
      }),
    );

    expect(await state(order.id)).toMatchObject({
      payment_status: 'paid',
      order_status: 'confirmed',
      refunded_events: 0,
    });
    const details = (await api.get(`/api/orders/${order.id}`)).body as OrderDto;
    expect(details.availableActions).toEqual(['refund']);
    expect(details.refunds).toMatchObject([
      { id: first.id, status: 'failed', failureReason: 'Card account closed' },
    ]);

    const retry = await refund(order.id);
    expect(retry.status).toBe(202);
    await drain(new FakeRefundGateway());
    expect((await state(order.id)).payment_status).toBe('refunded');
    expect(
      ((await api.get(`/api/orders/${order.id}`)).body as OrderDto).refunds.map((r) => r.status),
    ).toEqual(['failed', 'succeeded']);
  });

  it('technical error: the outbox retries; the order stays refund_pending until the provider answers', async () => {
    const { order } = await paidOrder();
    const { refund: requested } = (await refund(order.id)).body as RefundOrderResponseDto;
    const eventId = await refundEventId(requested.id);
    const gateway = new FakeRefundGateway(new Error('provider timeout'));

    const result = await relay(gateway);
    expect(result.retried).toContain(eventId);
    expect((await state(order.id)).payment_status).toBe('refund_pending');
    const { rows } = await db.query(`SELECT status, attempts, last_error FROM outbox_events WHERE id = $1`, [
      eventId,
    ]);
    expect(rows[0]).toMatchObject({
      status: 'pending',
      attempts: 1,
      last_error: 'provider timeout',
    });

    gateway.next = { outcome: 'succeeded' };
    await makeDue(eventId);
    await drain(gateway);
    expect((await state(order.id)).payment_status).toBe('refunded');
  });

  it('dead after the last retry: the order goes back to paid, refund failed — never stuck in refund_pending', async () => {
    const { order } = await paidOrder();
    const { refund: requested } = (await refund(order.id)).body as RefundOrderResponseDto;
    const eventId = await refundEventId(requested.id);
    const gateway = new FakeRefundGateway(new Error('provider down'));

    for (let attempt = 1; attempt <= 3; attempt++) {
      await relay(gateway, new FakeMailer(), 3);
      await makeDue(eventId);
    }

    const { rows } = await db.query(`SELECT status, attempts FROM outbox_events WHERE id = $1`, [eventId]);
    expect(rows[0]).toEqual({ status: 'dead', attempts: 3 });
    expect(await state(order.id)).toMatchObject({
      payment_status: 'paid',
      order_status: 'confirmed',
    });
    const details = (await api.get(`/api/orders/${order.id}`)).body as OrderDto;
    expect(details.refunds).toMatchObject([{ status: 'failed', failureReason: REFUND_NOT_PROCESSED_REASON }]);
    expect(details.availableActions).toEqual(['refund']);
    expect((await refund(order.id)).status).toBe(202);
  });

  it('the handler is idempotent: a second delivery of the same event changes nothing and calls no provider', async () => {
    const { order } = await paidOrder();
    const { refund: requested } = (await refund(order.id)).body as RefundOrderResponseDto;
    const gateway = new FakeRefundGateway();
    const handler = createRefundRequestedHandler({ db, gateway });
    const event: OutboxEvent = {
      id: await refundEventId(requested.id),
      type: 'refund.requested',
      orderId: order.id,
      payload: { refundId: requested.id, orderId: order.id },
      attempts: 1,
    };

    await handler(event);
    await handler(event); // at-least-once: delivered again
    expect(gateway.calls).toEqual([requested.id]);
    expect(await state(order.id)).toMatchObject({
      payment_status: 'refunded',
      refunded_events: 1,
    });
  });
});

describe('SimulatedRefundGateway', () => {
  const request = {
    refundId: 'r',
    orderId: 'o',
    amountMinor: 1,
    currency: 'GBP' as const,
  };
  it('declines at REFUND_DECLINE_RATE', async () => {
    expect(await new SimulatedRefundGateway({ declineRate: 1 }).refund(request)).toMatchObject({
      outcome: 'declined',
    });
    expect(await new SimulatedRefundGateway({ declineRate: 0 }).refund(request)).toEqual({
      outcome: 'succeeded',
    });
    expect(
      await new SimulatedRefundGateway({
        declineRate: 0.5,
        random: () => 0.49,
      }).refund(request),
    ).toMatchObject({
      outcome: 'declined',
    });
  });
});
