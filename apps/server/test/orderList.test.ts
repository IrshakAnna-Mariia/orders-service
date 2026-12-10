import { randomUUID } from 'node:crypto';
import { afterAll, describe, expect, it } from 'vitest';
import pino from 'pino';
import supertest from 'supertest';
import type { OrderDto, OrderListDto } from '@orders-service/shared';
import { createApp } from '../src/app';
import { createPool } from '../src/db/pool';
import { createCustomer, createProduct, type TestCustomer } from './helpers/fixtures';

// T-804: POST /api/orders/search (the customer's orders, newest first) and the details fields the UI needs
// (serverTime, notification timestamps). Real test database, never mocked.
const db = createPool(process.env.DATABASE_URL!, 10);
const api = supertest(createApp({ db, logger: pino({ level: 'silent' }), paymentTtlSeconds: 600 }));
afterAll(() => db.end());

async function placeOrder(customer: TestCustomer, product: string, quantity = 1): Promise<OrderDto> {
  const res = await api
    .post('/api/orders')
    .send({ email: customer.email, items: [{ productId: product, quantity }] });
  expect(res.status).toBe(201);
  return res.body as OrderDto;
}

const search = (body: Record<string, unknown>) => api.post('/api/orders/search').send(body);

describe('POST /api/orders/search', () => {
  it("returns only the customer's orders, newest first, with summary fields", async () => {
    const alice = await createCustomer(db);
    const bob = await createCustomer(db);
    const product = await createProduct(db, { gbp: 1000, inStock: 50 });
    const a1 = await placeOrder(alice, product, 2);
    const a2 = await placeOrder(alice, product, 3);
    await placeOrder(bob, product);

    const res = await search({ email: alice.email.toUpperCase() }); // case-insensitive, like lookup
    expect(res.status).toBe(200);
    const body = res.body as OrderListDto;
    expect(body.items.map((o) => o.id)).toEqual([a2.id, a1.id]);
    expect(body.nextCursor).toBeNull();
    expect(body.items[0]).toEqual({
      id: a2.id,
      createdAt: a2.createdAt,
      expiresAt: a2.expiresAt,
      itemsCount: 3,
      currency: 'GBP',
      totalMinor: a2.totalMinor,
      effectivePaymentStatus: 'pending',
      effectiveOrderStatus: 'awaiting_payment',
    });
  });

  it('shows a pending order past its deadline as expired before any sweep (DB clock)', async () => {
    const customer = await createCustomer(db);
    const order = await placeOrder(customer, await createProduct(db, { gbp: 500 }));
    await db.query(
      `UPDATE orders SET created_at = now() - interval '11 minutes', expires_at = now() - interval '1 minute'
       WHERE id = $1`,
      [order.id],
    );

    const [summary] = (await search({ email: customer.email })).body.items as OrderListDto['items'];
    expect(summary).toMatchObject({ effectivePaymentStatus: 'expired', effectiveOrderStatus: 'cancelled' });
    const stored = await db.query(`SELECT payment_status FROM orders WHERE id = $1`, [order.id]);
    expect(stored.rows[0].payment_status).toBe('pending'); // nothing was written by the read
  });

  it('pages with a keyset cursor: no gaps or duplicates, even with identical created_at', async () => {
    const customer = await createCustomer(db);
    const product = await createProduct(db, { gbp: 100, inStock: 50 });
    const ids: string[] = [];
    for (let i = 0; i < 5; i++) ids.push((await placeOrder(customer, product)).id);
    // ids[2] and ids[3] share a timestamp and, with limit 2, sit at positions 2 and 3 (newest first): the page
    // boundary falls inside the tie, so only the (created_at, id) tie-break keeps the second one from being skipped.
    await db.query(
      `UPDATE orders SET created_at = (SELECT created_at FROM orders WHERE id = $1) WHERE id = $2`,
      [ids[3], ids[2]],
    );

    const seen: string[] = [];
    let cursor: string | null = null;
    let pages = 0;
    do {
      const res = await search({ email: customer.email, limit: 2, ...(cursor ? { cursor } : {}) });
      expect(res.status).toBe(200);
      const body = res.body as OrderListDto;
      seen.push(...body.items.map((o) => o.id));
      cursor = body.nextCursor;
      pages++;
    } while (cursor);

    const full = (await search({ email: customer.email })).body as OrderListDto;
    expect(pages).toBe(3);
    expect(seen).toEqual(full.items.map((o) => o.id));
    expect(new Set(seen).size).toBe(5);
    expect([...seen].sort()).toEqual([...ids].sort());
  });

  it('returns an empty list for a customer without orders', async () => {
    const customer = await createCustomer(db);
    const res = await search({ email: customer.email });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ items: [], nextCursor: null });
  });

  it('404 for an unknown email; 400 for bad input', async () => {
    const unknown = await search({ email: `nobody-${randomUUID()}@example.com` });
    expect(unknown.status).toBe(404);
    expect(unknown.body.error.code).toBe('CUSTOMER_NOT_FOUND');

    const customer = await createCustomer(db);
    for (const body of [
      {},
      { email: 'not-an-email' },
      { email: customer.email, limit: 0 },
      { email: customer.email, limit: 51 },
      { email: customer.email, cursor: "1'; DROP TABLE orders; --" },
    ]) {
      const res = await search(body);
      expect(res.status, JSON.stringify(body)).toBe(400);
      expect(res.body.error.code).toBe('VALIDATION_ERROR');
    }
  });
});

describe('GET /api/orders/:id (T-804 fields)', () => {
  it('includes serverTime (DB clock) and notification timestamps', async () => {
    const customer = await createCustomer(db);
    const order = await placeOrder(customer, await createProduct(db, { gbp: 1000 }));
    const paid = await api
      .post(`/api/orders/${order.id}/payments`)
      .set('Idempotency-Key', randomUUID())
      .send({ outcome: 'success' });
    expect(paid.status).toBe(201);

    const res = await api.get(`/api/orders/${order.id}`);
    const body = res.body as OrderDto;
    const { rows } = await db.query<{ now: Date }>(`SELECT now()`);
    expect(Math.abs(Date.parse(body.serverTime) - rows[0]!.now.getTime())).toBeLessThan(5_000);
    expect(body.notifications).toEqual([
      {
        type: 'order.paid',
        status: 'pending',
        attempts: 0,
        createdAt: expect.any(String),
        processedAt: null,
      },
    ]);
    expect(Date.parse(body.notifications[0]!.createdAt)).toBeGreaterThanOrEqual(Date.parse(body.createdAt));
  });
});
