import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { afterAll, describe, expect, it } from 'vitest';
import pino from 'pino';
import supertest from 'supertest';
import type { OrderDto } from '@orders-service/shared';
import { createApp } from '../src/app';
import { createPool } from '../src/db/pool';
import { runExpirationSweepOnce } from '../src/jobs/expiration';
import { createCoupon, createCustomer, createProduct, stockOf, type TestCustomer } from './helpers/fixtures';

// T-501 expiration sweeper against the real test database (never mocked). The sweeper processes EVERY overdue
// order in the database (including ones other test files left lapsed), so assertions only look at this
// file's own orders.
const db = createPool(process.env.DATABASE_URL!, 20);
const api = supertest(createApp({ db, logger: pino({ level: 'silent' }), paymentTtlSeconds: 600 }));
afterAll(() => db.end());

type Item = { productId: string; quantity: number };

async function placeOrder(customer: TestCustomer, items: Item[], couponCode?: string): Promise<OrderDto> {
  const res = await api.post('/api/orders').send({ email: customer.email, items, couponCode });
  expect(res.status).toBe(201);
  return res.body as OrderDto;
}

/** Moves the deadline into the past (as if 11 minutes went by): still stored as 'pending'. */
async function lapse(...orderIds: string[]) {
  await db.query(
    `UPDATE orders SET created_at = now() - interval '11 minutes', expires_at = now() - interval '1 minute'
     WHERE id = ANY($1::uuid[]) AND payment_status = 'pending'`,
    [orderIds],
  );
}

async function statusOf(orderId: string) {
  const { rows } = await db.query<{
    payment_status: string;
    order_status: string;
    expired_at: Date | null;
  }>(`SELECT payment_status, order_status, expired_at FROM orders WHERE id = $1`, [orderId]);
  return rows[0]!;
}

async function countersOf(customerId: string) {
  const { rows } = await db.query<{ abandoned: number; completed: number }>(
    `SELECT abandoned_orders_count AS abandoned, completed_orders_count AS completed FROM customers WHERE id = $1`,
    [customerId],
  );
  return rows[0]!;
}

const pay = (orderId: string) =>
  api
    .post(`/api/orders/${orderId}/payments`)
    .set('Idempotency-Key', randomUUID())
    .send({ outcome: 'success' });

describe('runExpirationSweepOnce', () => {
  it('expires a lapsed order: status, stock (all lines, incl. backorder), coupon and counter released', async () => {
    const customer = await createCustomer(db);
    const sofa = await createProduct(db, { inStock: 5, category: 'furniture' });
    const lamp = await createProduct(db, { inStock: 3 });
    const backorder = await createProduct(db, {
      inStock: 0,
      allowSellingWhenOutOfStock: true,
    });
    const coupon = await createCoupon(db, customer.id);
    const order = await placeOrder(
      customer,
      [
        { productId: sofa, quantity: 2 },
        { productId: lamp, quantity: 3 },
        { productId: backorder, quantity: 4 },
      ],
      coupon.code,
    );
    expect([await stockOf(db, sofa), await stockOf(db, lamp), await stockOf(db, backorder)]).toEqual([
      3, 0, -4,
    ]);

    await lapse(order.id);
    const { expiredOrderIds } = await runExpirationSweepOnce(db);

    expect(expiredOrderIds).toContain(order.id);
    const status = await statusOf(order.id);
    expect(status).toMatchObject({
      payment_status: 'expired',
      order_status: 'cancelled',
    });
    expect(status.expired_at).not.toBeNull();
    expect([await stockOf(db, sofa), await stockOf(db, lamp), await stockOf(db, backorder)]).toEqual([
      5, 3, 0,
    ]);
    expect(await countersOf(customer.id)).toEqual({
      abandoned: 1,
      completed: 0,
    });

    // The coupon is usable again: a new order with it is accepted.
    await placeOrder(customer, [{ productId: sofa, quantity: 1 }], coupon.code);

    // The API shows the stored status now, not only the effective one.
    const details = (await api.get(`/api/orders/${order.id}`)).body as OrderDto;
    expect(details).toMatchObject({
      paymentStatus: 'expired',
      effectivePaymentStatus: 'expired',
      availableActions: [],
    });
  });

  it('leaves pending orders within their deadline and paid orders alone', async () => {
    const customer = await createCustomer(db);
    const product = await createProduct(db, { inStock: 5 });
    const inTime = await placeOrder(customer, [{ productId: product, quantity: 1 }]);
    const paid = await placeOrder(customer, [{ productId: product, quantity: 1 }]);
    expect((await pay(paid.id)).status).toBe(201);
    await db.query(
      `UPDATE orders SET created_at = now() - interval '11 minutes', expires_at = now() - interval '1 minute'
       WHERE id = $1`,
      [paid.id],
    ); // a paid order past its deadline is still paid

    const { expiredOrderIds } = await runExpirationSweepOnce(db);

    expect(expiredOrderIds).not.toContain(inTime.id);
    expect(expiredOrderIds).not.toContain(paid.id);
    expect((await statusOf(inTime.id)).payment_status).toBe('pending');
    expect((await statusOf(paid.id)).payment_status).toBe('paid');
    expect(await stockOf(db, product)).toBe(3);
    expect(await countersOf(customer.id)).toEqual({
      abandoned: 0,
      completed: 1,
    });
  });

  it('running it twice changes nothing more: stock and counter released exactly once', async () => {
    const customer = await createCustomer(db);
    const product = await createProduct(db, { inStock: 5 });
    const order = await placeOrder(customer, [{ productId: product, quantity: 2 }]);
    await lapse(order.id);

    expect((await runExpirationSweepOnce(db)).expiredOrderIds).toContain(order.id);
    expect((await runExpirationSweepOnce(db)).expiredOrderIds).not.toContain(order.id);

    expect(await stockOf(db, product)).toBe(5);
    expect(await countersOf(customer.id)).toEqual({
      abandoned: 1,
      completed: 0,
    });
  });

  it('two workers in parallel: every order expired exactly once, stock released once', async () => {
    const customer = await createCustomer(db);
    const product = await createProduct(db, { inStock: 12 });
    const orders = [];
    for (let i = 0; i < 6; i++)
      orders.push(await placeOrder(customer, [{ productId: product, quantity: 2 }]));
    expect(await stockOf(db, product)).toBe(0);
    const ids = orders.map((o) => o.id);
    await lapse(...ids);

    const [a, b] = await Promise.all([
      runExpirationSweepOnce(db, { batchSize: 2 }),
      runExpirationSweepOnce(db, { batchSize: 2 }),
    ]);

    const mine = [...a.expiredOrderIds, ...b.expiredOrderIds].filter((id) => ids.includes(id));
    expect(mine.sort()).toEqual([...ids].sort()); // each exactly once across both workers
    expect(await stockOf(db, product)).toBe(12);
    expect(await countersOf(customer.id)).toEqual({
      abandoned: 6,
      completed: 0,
    });
  });

  it('catches up after downtime: more overdue orders than one batch are all expired by one call', async () => {
    const customer = await createCustomer(db);
    const product = await createProduct(db, { inStock: 5 });
    const ids = [];
    for (let i = 0; i < 5; i++)
      ids.push((await placeOrder(customer, [{ productId: product, quantity: 1 }])).id);
    await lapse(...ids);

    const { expiredOrderIds } = await runExpirationSweepOnce(db, {
      batchSize: 2,
    });

    expect(ids.every((id) => expiredOrderIds.includes(id))).toBe(true);
    expect(await stockOf(db, product)).toBe(5);
    expect(await countersOf(customer.id)).toEqual({
      abandoned: 5,
      completed: 0,
    });
  });
});

/** Orders that still hold the coupon (the rows orders_coupon_live_uq covers). */
async function liveOrdersWithCoupon(couponId: string): Promise<string[]> {
  const { rows } = await db.query<{ id: string }>(
    `SELECT id FROM orders WHERE coupon_id = $1 AND payment_status <> 'expired'`,
    [couponId],
  );
  return rows.map((r) => r.id);
}

describe('runExpirationSweepOnce — coupon released exactly once', () => {
  it("after the coupon moved to a new order, more sweeps (serial and parallel) never free it or that order's stock", async () => {
    const customer = await createCustomer(db);
    const product = await createProduct(db, { inStock: 5 });
    const coupon = await createCoupon(db, customer.id);

    const first = await placeOrder(customer, [{ productId: product, quantity: 2 }], coupon.code);
    await lapse(first.id);
    expect((await runExpirationSweepOnce(db)).expiredOrderIds).toContain(first.id);
    expect(await stockOf(db, product)).toBe(5);

    // The released coupon is reserved again by a new, in-time order.
    const second = await placeOrder(customer, [{ productId: product, quantity: 1 }], coupon.code);
    expect(await stockOf(db, product)).toBe(4);

    const runs = [
      await runExpirationSweepOnce(db),
      await runExpirationSweepOnce(db),
      ...(await Promise.all([runExpirationSweepOnce(db), runExpirationSweepOnce(db)])),
    ];
    const touched = runs
      .flatMap((r) => r.expiredOrderIds)
      .filter((id) => id === first.id || id === second.id);
    expect(touched).toEqual([]);

    expect(await liveOrdersWithCoupon(coupon.id)).toEqual([second.id]);
    expect((await statusOf(second.id)).payment_status).toBe('pending');
    expect(await stockOf(db, product)).toBe(4);
    expect(await countersOf(customer.id)).toEqual({ abandoned: 1, completed: 0 });

    const third = await api.post('/api/orders').send({
      email: customer.email,
      items: [{ productId: product, quantity: 1 }],
      couponCode: coupon.code,
    });
    expect(third.status).toBe(422);
    expect(third.body.error.code).toBe('COUPON_ALREADY_USED');
  });
});

describe('expiration sweep vs a new order reusing the coupon', () => {
  it('10 rounds in parallel: never two live orders on one coupon; the new order gets 201 or 422, never a 500', async () => {
    const outcomes = { created: 0, rejected: 0 };

    for (let i = 0; i < 10; i++) {
      const customer = await createCustomer(db);
      const product = await createProduct(db, { inStock: 5 });
      const coupon = await createCoupon(db, customer.id);
      const lapsed = await placeOrder(customer, [{ productId: product, quantity: 1 }], coupon.code);
      await lapse(lapsed.id);

      // Stagger both sides by 0–8 ms (varies per round) so either may reach the coupon first.
      const sweepDelay = (i % 5) * 2;
      const orderDelay = ((i * 3) % 5) * 2;
      const [sweep, next] = await Promise.all([
        sleep(sweepDelay).then(() => runExpirationSweepOnce(db)),
        sleep(orderDelay).then(() =>
          api.post('/api/orders').send({
            email: customer.email,
            items: [{ productId: product, quantity: 1 }],
            couponCode: coupon.code,
          }),
        ),
      ]);
      const nextTick = await runExpirationSweepOnce(db);

      // The lapsed order is expired exactly once, whichever side won.
      const expiredLapsed = [...sweep.expiredOrderIds, ...nextTick.expiredOrderIds].filter(
        (id) => id === lapsed.id,
      );
      expect(expiredLapsed).toEqual([lapsed.id]);
      expect(await countersOf(customer.id)).toEqual({ abandoned: 1, completed: 0 });

      const live = await liveOrdersWithCoupon(coupon.id);
      if (next.status === 201) {
        outcomes.created++;
        expect(live).toEqual([(next.body as OrderDto).id]);
        expect(await stockOf(db, product)).toBe(4); // lapsed order's unit back, new order's unit reserved
      } else {
        outcomes.rejected++;
        expect(next.status).toBe(422);
        expect(next.body.error.code).toBe('COUPON_ALREADY_USED');
        expect(live).toEqual([]);
        expect(await stockOf(db, product)).toBe(5); // the rejected order reserved nothing
        // The rejection was only "not yet": once the sweep committed, the same request succeeds.
        const retry = await api.post('/api/orders').send({
          email: customer.email,
          items: [{ productId: product, quantity: 1 }],
          couponCode: coupon.code,
        });
        expect(retry.status).toBe(201);
      }
    }
    expect(outcomes.created + outcomes.rejected).toBe(10);
  });
});

describe('payment vs expiration sweep at the deadline', () => {
  it('10 rounds, expires_at = now() + 5 ms, both in parallel: exactly one of paid/expired; stock consistent', async () => {
    const outcomes = { paid: 0, expired: 0 };

    for (let i = 0; i < 10; i++) {
      const customer = await createCustomer(db);
      const product = await createProduct(db, { inStock: 3 });
      const order = await placeOrder(customer, [{ productId: product, quantity: 2 }]); // stock 3 → 1
      await db.query(
        `UPDATE orders SET created_at = now() - interval '10 minutes', expires_at = clock_timestamp() + interval '5 milliseconds'
         WHERE id = $1`,
        [order.id],
      );

      // Stagger both sides by 0–8 ms (varies per round) so they land on either side of the 5 ms deadline.
      const payDelay = (i % 5) * 2;
      const sweepDelay = ((i * 3) % 5) * 2;
      const [payment, sweep] = await Promise.all([
        sleep(payDelay).then(() => pay(order.id)),
        sleep(sweepDelay).then(() => runExpirationSweepOnce(db)),
      ]);
      // The worker's next tick: settles an order that lapsed after this sweep looked but was not paid in time.
      const nextTick = await runExpirationSweepOnce(db);
      const expiredBySweeper = [...sweep.expiredOrderIds, ...nextTick.expiredOrderIds].filter(
        (id) => id === order.id,
      );

      const status = await statusOf(order.id);
      const counters = await countersOf(customer.id);
      if (payment.status === 201) {
        outcomes.paid++;
        expect(status.payment_status).toBe('paid');
        expect(expiredBySweeper).toEqual([]);
        expect(await stockOf(db, product)).toBe(1); // stays reserved for the paid order
        expect(counters).toEqual({ abandoned: 0, completed: 1 });
      } else {
        outcomes.expired++;
        expect(payment.status).toBe(409);
        expect(payment.body.error.code).toBe('ORDER_EXPIRED');
        expect(status.payment_status).toBe('expired');
        expect(expiredBySweeper).toEqual([order.id]); // expired exactly once
        expect(await stockOf(db, product)).toBe(3); // released exactly once
        expect(counters).toEqual({ abandoned: 1, completed: 0 });
      }
    }
    expect(outcomes.paid + outcomes.expired).toBe(10);
  });
});
