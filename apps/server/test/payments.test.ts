import { randomUUID } from 'node:crypto';
import { afterAll, describe, expect, it } from 'vitest';
import pino from 'pino';
import supertest from 'supertest';
import type { OrderDto, PayOrderResponseDto } from '@orders-service/shared';
import { createApp } from '../src/app';
import { createPool } from '../src/db/pool';
import { createCustomer, createProduct } from './helpers/fixtures';

// T-401 payments, against the real test database (never mocked). Every test creates its own customer,
// product and order. No worker runs here: an outbox row still 'pending' after a 201 shows the payment
// never waits for email.
const db = createPool(process.env.DATABASE_URL!, 20);
const app = (lockTimeoutMs?: number) =>
  supertest(
    createApp({
      db,
      logger: pino({ level: 'silent' }),
      paymentTtlSeconds: 600,
      lockTimeoutMs,
    }),
  );
const api = app();
afterAll(() => db.end());

type Body = Record<string, unknown>;

/** A fresh pending GB order: 1 × 1000 net → total 1200. */
async function pendingOrder() {
  const customer = await createCustomer(db);
  const product = await createProduct(db, { gbp: 1000, inStock: 5 });
  const res = await api.post('/api/orders').send({
    email: customer.email,
    items: [{ productId: product, quantity: 1 }],
  });
  expect(res.status).toBe(201);
  return { customer, product, order: res.body as OrderDto };
}

const pay = (
  orderId: string,
  body: Body = { outcome: 'success' },
  key: string | null = randomUUID(),
  client = api,
) => {
  const req = client.post(`/api/orders/${orderId}/payments`);
  if (key !== null) req.set('Idempotency-Key', key);
  return req.send(body);
};

/** Moves the deadline into the past without the sweeper: the order is still stored as 'pending'. */
async function lapse(orderId: string) {
  await db.query(
    `UPDATE orders SET created_at = now() - interval '11 minutes', expires_at = now() - interval '1 minute'
     WHERE id = $1 AND payment_status = 'pending'`,
    [orderId],
  );
}

async function dbState(orderId: string, customerId: string) {
  const { rows } = await db.query(
    `SELECT o.payment_status, o.order_status, o.paid_at, o.expires_at,
            (SELECT completed_orders_count FROM customers WHERE id = $2) AS completed,
            (SELECT count(*)::int FROM payment_attempts WHERE order_id = $1) AS attempts,
            (SELECT count(*)::int FROM payment_attempts WHERE order_id = $1 AND outcome = 'succeeded') AS successes,
            (SELECT count(*)::int FROM outbox_events WHERE order_id = $1 AND type = 'order.paid') AS paid_events,
            (SELECT count(*)::int FROM outbox_events WHERE order_id = $1) AS outbox_total
     FROM orders o WHERE o.id = $1`,
    [orderId, customerId],
  );
  return rows[0] as {
    payment_status: string;
    order_status: string;
    paid_at: Date | null;
    expires_at: Date;
    completed: number;
    attempts: number;
    successes: number;
    paid_events: number;
    outbox_total: number;
  };
}

/** Attempt outcomes as stored, oldest first (attempts of one order are sequential in the tests using this). */
async function storedOutcomes(orderId: string) {
  const { rows } = await db.query<{ outcome: string }>(
    `SELECT outcome FROM payment_attempts WHERE order_id = $1 ORDER BY created_at, id`,
    [orderId],
  );
  return rows.map((r) => r.outcome);
}

describe('POST /api/orders/:id/payments — success', () => {
  it('pays: paid/confirmed, paid_at, attempt = order total, counter +1, one order.paid event — all in one TX', async () => {
    const { customer, order } = await pendingOrder();
    const res = await pay(order.id);

    expect(res.status).toBe(201);
    const body = res.body as PayOrderResponseDto;
    expect(body.attempt).toMatchObject({
      outcome: 'succeeded',
      failureReason: null,
      amountMinor: 1200,
    });
    expect(body.order).toMatchObject({
      id: order.id,
      paymentStatus: 'paid',
      orderStatus: 'confirmed',
      effectivePaymentStatus: 'paid',
      availableActions: ['refund'],
    });
    expect(body.order.paidAt).not.toBeNull();
    expect(body.order.paymentAttempts).toEqual([body.attempt]);

    const state = await dbState(order.id, customer.id);
    expect(state).toMatchObject({
      payment_status: 'paid',
      order_status: 'confirmed',
      completed: 1,
      attempts: 1,
      successes: 1,
      paid_events: 1,
    });
    expect(state.paid_at!.getTime()).toBeLessThan(state.expires_at.getTime());

    // The email is NOT sent inline: the event waits for the worker (T-601), untouched.
    const { rows } = await db.query(
      `SELECT status, attempts, dedupe_key, payload FROM outbox_events WHERE order_id = $1`,
      [order.id],
    );
    expect(rows).toEqual([
      {
        status: 'pending',
        attempts: 0,
        dedupe_key: `order.paid:${order.id}`,
        payload: { orderId: order.id },
      },
    ]);
  });

  it('one transaction: if the outbox insert fails, nothing of the payment is kept', async () => {
    const { customer, order } = await pendingOrder();
    // Sabotage: the order.paid event for this order "already exists", so the payment's own INSERT fails.
    await db.query(
      `INSERT INTO outbox_events (type, order_id, dedupe_key, status, processed_at)
       VALUES ('order.paid', $1::uuid, 'order.paid:' || $1::text, 'dead', now())`,
      [order.id],
    );

    const res = await pay(order.id);
    expect(res.status).toBe(500);
    expect(await dbState(order.id, customer.id)).toMatchObject({
      payment_status: 'pending',
      order_status: 'awaiting_payment',
      paid_at: null,
      completed: 0,
      attempts: 0,
    });
  });
});

describe('POST /api/orders/:id/payments — failure and retry', () => {
  it('a failure is recorded, the order stays pending, and a new attempt can succeed', async () => {
    const { customer, order } = await pendingOrder();

    const failed = await pay(order.id, {
      outcome: 'failure',
      failureReason: 'insufficient_funds',
    });
    expect(failed.status).toBe(201);
    expect(failed.body.attempt).toMatchObject({
      outcome: 'failed',
      failureReason: 'insufficient_funds',
    });
    expect(failed.body.order).toMatchObject({
      paymentStatus: 'pending',
      availableActions: ['pay'],
    });
    expect(await dbState(order.id, customer.id)).toMatchObject({
      completed: 0,
      attempts: 1,
      paid_events: 0,
      outbox_total: 0,
    });

    const defaulted = await pay(order.id, { outcome: 'failure' });
    expect(defaulted.body.attempt.failureReason).toBe('card_declined');

    const ok = await pay(order.id);
    expect(ok.status).toBe(201);
    expect((ok.body as PayOrderResponseDto).order.paymentAttempts.map((a) => a.outcome)).toEqual([
      'failed',
      'failed',
      'succeeded',
    ]);
    expect(await dbState(order.id, customer.id)).toMatchObject({
      payment_status: 'paid',
      completed: 1,
      attempts: 3,
      successes: 1,
      outbox_total: 1, // only the success wrote an event
    });
    expect(await storedOutcomes(order.id)).toEqual(['failed', 'failed', 'succeeded']);
  });

  it('a failure on a paid order is rejected, not recorded after the payment', async () => {
    const { customer, order } = await pendingOrder();
    await pay(order.id);
    const res = await pay(order.id, { outcome: 'failure' });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('ORDER_ALREADY_PAID');
    expect(await dbState(order.id, customer.id)).toMatchObject({ attempts: 1 });
  });
});

describe('POST /api/orders/:id/payments — rejected (409, nothing written)', () => {
  it('ORDER_EXPIRED past the deadline even before the sweeper ran (success and failure alike)', async () => {
    const { customer, order } = await pendingOrder();
    await lapse(order.id);

    for (const body of [{ outcome: 'success' }, { outcome: 'failure' }]) {
      const res = await pay(order.id, body);
      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe('ORDER_EXPIRED');
      expect(res.body.error.details.order).toMatchObject({
        paymentStatus: 'pending', // stored: not swept yet
        effectivePaymentStatus: 'expired', // what the customer sees
        availableActions: [],
      });
    }
    expect(await dbState(order.id, customer.id)).toMatchObject({
      payment_status: 'pending', // still stored as pending: only the sweeper may change it
      order_status: 'awaiting_payment',
      paid_at: null,
      completed: 0,
      attempts: 0,
      successes: 0,
      paid_events: 0,
      outbox_total: 0,
    });
  });

  it('ORDER_EXPIRED once the sweeper has expired the order', async () => {
    const { order } = await pendingOrder();
    await lapse(order.id);
    await db.query(
      `UPDATE orders SET payment_status = 'expired', order_status = 'cancelled', expired_at = now()
       WHERE id = $1 AND payment_status = 'pending' AND expires_at <= now()`,
      [order.id],
    );
    const res = await pay(order.id);
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('ORDER_EXPIRED');
  });

  it('ORDER_ALREADY_PAID for a second payment with a new key; counter and outbox untouched', async () => {
    const { customer, order } = await pendingOrder();
    await pay(order.id);
    const res = await pay(order.id);
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('ORDER_ALREADY_PAID');
    expect(res.body.error.details.order.paymentStatus).toBe('paid');
    expect(await dbState(order.id, customer.id)).toMatchObject({
      completed: 1,
      attempts: 1,
      paid_events: 1,
    });
  });

  it('INVALID_ORDER_STATE for a refunded order', async () => {
    const { order } = await pendingOrder();
    await pay(order.id);
    await db.query(
      `UPDATE orders SET payment_status = 'refunded', order_status = 'refunded', refunded_at = now()
       WHERE id = $1 AND payment_status = 'paid'`,
      [order.id],
    );
    const res = await pay(order.id);
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('INVALID_ORDER_STATE');
  });

  it('404 ORDER_NOT_FOUND for an unknown or malformed order id', async () => {
    for (const id of [randomUUID(), 'not-a-uuid']) {
      const res = await pay(id);
      expect(res.status).toBe(404);
      expect(res.body.error.code).toBe('ORDER_NOT_FOUND');
    }
  });

  it.each<[string, Body]>([
    ['an unknown outcome', { outcome: 'maybe' }],
    ['a failure reason on a success', { outcome: 'success', failureReason: 'card_declined' }],
    ['a client-sent amount', { outcome: 'success', amountMinor: 1 }],
  ])('400 VALIDATION_ERROR for %s', async (_, body) => {
    const { order } = await pendingOrder();
    const res = await pay(order.id, body);
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION_ERROR');
  });
});

describe('POST /api/orders/:id/payments — idempotency', () => {
  it('400 IDEMPOTENCY_KEY_REQUIRED without the header', async () => {
    const { order } = await pendingOrder();
    const res = await pay(order.id, { outcome: 'success' }, null);
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('IDEMPOTENCY_KEY_REQUIRED');
  });

  it('a replayed success returns the original attempt with 200 and writes nothing', async () => {
    const { customer, order } = await pendingOrder();
    const key = randomUUID();
    const first = await pay(order.id, { outcome: 'success' }, key);
    const afterFirst = await dbState(order.id, customer.id);
    const replay = await pay(order.id, { outcome: 'success' }, key);
    expect(first.status).toBe(201);
    expect(replay.status).toBe(200);
    expect(replay.body).toEqual(first.body);
    // Nothing written by the replay: the whole state equals the one right after the first call.
    expect(await dbState(order.id, customer.id)).toEqual(afterFirst);
    expect(afterFirst).toMatchObject({ completed: 1, attempts: 1, successes: 1, outbox_total: 1 });
  });

  it('a replayed failure returns the stored failure (one key = one attempt)', async () => {
    const { customer, order } = await pendingOrder();
    const key = randomUUID();
    const first = await pay(order.id, { outcome: 'failure' }, key);
    const replay = await pay(order.id, { outcome: 'failure' }, key);
    expect(replay.status).toBe(200);
    expect(replay.body.attempt).toEqual(first.body.attempt);
    expect(await dbState(order.id, customer.id)).toMatchObject({
      payment_status: 'pending',
      attempts: 1,
    });
  });

  it('422 IDEMPOTENCY_KEY_REUSED when the same key comes with a different outcome or reason', async () => {
    const { customer, order } = await pendingOrder();
    const key = randomUUID();
    await pay(order.id, { outcome: 'failure', failureReason: 'card_declined' }, key);

    for (const body of [{ outcome: 'success' }, { outcome: 'failure', failureReason: 'expired_card' }]) {
      const res = await pay(order.id, body, key);
      expect(res.status).toBe(422);
      expect(res.body.error.code).toBe('IDEMPOTENCY_KEY_REUSED');
    }
    expect(await dbState(order.id, customer.id)).toMatchObject({
      payment_status: 'pending',
      attempts: 1,
    });
  });

  it('a replay is never a 409: after a refund it returns the original attempt and the current order', async () => {
    const { order } = await pendingOrder();
    const key = randomUUID();
    const first = await pay(order.id, { outcome: 'success' }, key);
    await db.query(
      `UPDATE orders SET payment_status = 'refunded', order_status = 'refunded', refunded_at = now()
       WHERE id = $1 AND payment_status = 'paid'`,
      [order.id],
    );
    const replay = await pay(order.id, { outcome: 'success' }, key);
    expect(replay.status).toBe(200);
    expect(replay.body.attempt).toEqual(first.body.attempt);
    expect(replay.body.order.paymentStatus).toBe('refunded');
  });

  it('a rejected request stores nothing, so its key is judged fresh next time', async () => {
    const { order } = await pendingOrder();
    const key = randomUUID();
    expect((await pay(order.id, { outcome: 'success', amountMinor: 1 }, key)).status).toBe(400);
    expect((await pay(order.id, { outcome: 'success' }, key)).status).toBe(201);
  });

  it('keys are scoped per order', async () => {
    const [a, b] = [await pendingOrder(), await pendingOrder()];
    const key = randomUUID();
    expect((await pay(a.order.id, { outcome: 'success' }, key)).status).toBe(201);
    expect((await pay(b.order.id, { outcome: 'success' }, key)).status).toBe(201);
  });
});

describe('POST /api/orders/:id/payments — concurrency', () => {
  it('6 parallel payments with different keys → exactly one success; one order.paid; counter +1', async () => {
    const { customer, order } = await pendingOrder();
    const results = await Promise.all(Array.from({ length: 6 }, () => pay(order.id)));

    const statuses = results.map((r) => r.status).sort();
    expect(statuses).toEqual([201, 409, 409, 409, 409, 409]);
    for (const r of results.filter((r) => r.status === 409)) {
      expect(r.body.error.code).toBe('ORDER_ALREADY_PAID');
    }
    expect(await dbState(order.id, customer.id)).toMatchObject({
      payment_status: 'paid',
      completed: 1,
      attempts: 1,
      successes: 1,
      paid_events: 1,
      outbox_total: 1, // the losers wrote nothing, of any type
    });
  });

  it('5 parallel requests with the same key (network retries) → one attempt, same result everywhere, no 409', async () => {
    const { customer, order } = await pendingOrder();
    const key = randomUUID();
    const results = await Promise.all(
      Array.from({ length: 5 }, () => pay(order.id, { outcome: 'success' }, key)),
    );

    expect(results.map((r) => r.status).sort()).toEqual([200, 200, 200, 200, 201]);
    expect(new Set(results.map((r) => r.body.attempt.id)).size).toBe(1);
    expect(await dbState(order.id, customer.id)).toMatchObject({
      completed: 1,
      attempts: 1,
      paid_events: 1,
    });
  });

  it('pay vs expiry sweep at the deadline → exactly one wins, every time', async () => {
    // The sweeper arrives in T-501; its transition is this conditional UPDATE.
    const sweep = (orderId: string) =>
      db.query(
        `UPDATE orders SET payment_status = 'expired', order_status = 'cancelled', expired_at = now()
         WHERE id = $1 AND payment_status = 'pending' AND expires_at <= now()`,
        [orderId],
      );
    const outcomes = { paid: 0, expired: 0 };

    for (let i = 0; i < 12; i++) {
      const { customer, order } = await pendingOrder();
      // Deadline a few ms from now; the sweeper keeps trying until the order is no longer pending.
      await db.query(
        `UPDATE orders SET created_at = now() - interval '10 minutes', expires_at = clock_timestamp() + $2::interval
         WHERE id = $1`,
        [order.id, `${(i % 4) * 5} milliseconds`],
      );
      let swept = 0;
      const sweeper = (async () => {
        for (let n = 0; n < 50; n++) {
          swept += (await sweep(order.id)).rowCount ?? 0;
          const { rows } = await db.query(`SELECT payment_status FROM orders WHERE id = $1`, [order.id]);
          if (rows[0].payment_status !== 'pending') return;
        }
      })();
      const [res] = await Promise.all([pay(order.id), sweeper]);

      const state = await dbState(order.id, customer.id);
      if (res.status === 201) {
        outcomes.paid++;
        expect(swept).toBe(0);
        expect(state).toMatchObject({
          payment_status: 'paid',
          completed: 1,
          paid_events: 1,
        });
        expect(state.paid_at!.getTime()).toBeLessThan(state.expires_at.getTime());
      } else {
        outcomes.expired++;
        expect(res.status).toBe(409);
        expect(res.body.error.code).toBe('ORDER_EXPIRED');
        expect(swept).toBe(1);
        expect(state).toMatchObject({
          payment_status: 'expired',
          completed: 0,
          attempts: 0,
          paid_events: 0,
        });
      }
    }
    expect(outcomes.paid + outcomes.expired).toBe(12);
  });

  it('503 SERVICE_BUSY instead of hanging when the order row stays locked; the same key works afterwards', async () => {
    const { customer, order } = await pendingOrder();
    const busy = app(200);
    const key = randomUUID();

    const holder = await db.connect();
    try {
      await holder.query('BEGIN');
      await holder.query(`SELECT id FROM orders WHERE id = $1 FOR UPDATE`, [order.id]);
      const res = await pay(order.id, { outcome: 'success' }, key, busy);
      expect(res.status).toBe(503);
      expect(res.body.error.code).toBe('SERVICE_BUSY');
    } finally {
      await holder.query('ROLLBACK');
      holder.release();
    }
    expect(await dbState(order.id, customer.id)).toMatchObject({
      payment_status: 'pending',
      attempts: 0,
    });
    expect((await pay(order.id, { outcome: 'success' }, key, busy)).status).toBe(201);
  });
});

describe('GET /api/orders/:id', () => {
  it('a pending order within its deadline: pay is the only action', async () => {
    const { order } = await pendingOrder();
    const res = await api.get(`/api/orders/${order.id}`);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      id: order.id,
      paymentStatus: 'pending',
      effectivePaymentStatus: 'pending',
      effectiveOrderStatus: 'awaiting_payment',
      availableActions: ['pay'],
      paidAt: null,
      paymentAttempts: [],
    });
    expect(res.body).toEqual({ ...order, ...res.body }); // same snapshot as at creation
  });

  it('a pending order past its deadline is shown as expired before the sweeper runs; no actions', async () => {
    const { order } = await pendingOrder();
    await lapse(order.id);
    const res = await api.get(`/api/orders/${order.id}`);
    expect(res.body).toMatchObject({
      paymentStatus: 'pending',
      orderStatus: 'awaiting_payment',
      effectivePaymentStatus: 'expired',
      effectiveOrderStatus: 'cancelled',
      availableActions: [],
    });
  });

  it('a paid order: refund is the only action; attempts listed oldest first', async () => {
    const { order } = await pendingOrder();
    await pay(order.id, { outcome: 'failure', failureReason: 'expired_card' });
    await pay(order.id);
    const res = await api.get(`/api/orders/${order.id}`);
    expect(res.body).toMatchObject({
      effectivePaymentStatus: 'paid',
      effectiveOrderStatus: 'confirmed',
      availableActions: ['refund'],
    });
    expect(res.body.paidAt).not.toBeNull();
    expect(
      res.body.paymentAttempts.map((a: { outcome: string; failureReason: string | null }) => a),
    ).toMatchObject([
      { outcome: 'failed', failureReason: 'expired_card', amountMinor: 1200 },
      { outcome: 'succeeded', failureReason: null, amountMinor: 1200 },
    ]);
  });

  it('404 ORDER_NOT_FOUND for an unknown or malformed id', async () => {
    for (const id of [randomUUID(), 'nope']) {
      const res = await api.get(`/api/orders/${id}`);
      expect(res.status).toBe(404);
      expect(res.body.error.code).toBe('ORDER_NOT_FOUND');
    }
  });
});
