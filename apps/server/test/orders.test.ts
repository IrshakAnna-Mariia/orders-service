import { randomUUID } from 'node:crypto';
import { afterAll, describe, expect, it } from 'vitest';
import pino from 'pino';
import supertest from 'supertest';
import type { CustomerDto, OrderDto, QuoteDto } from '@orders-service/shared';
import { createApp } from '../src/app';
import { createPool } from '../src/db/pool';
import { createCoupon, createCustomer, createProduct, orderCount, stockOf } from './helpers/fixtures';

// Integration tests against the real test database (never mocked). Every test creates its own customers,
// products and coupons, so concurrency tests can't be disturbed by other tests or files.
const db = createPool(process.env.DATABASE_URL!, 20); // headroom for the parallel-request tests
const TTL = 600;
const api = supertest(createApp({ db, logger: pino({ level: 'silent' }), paymentTtlSeconds: TTL }));
afterAll(() => db.end());

type Body = Record<string, unknown>;
const quote = (body: Body) => api.post('/api/orders/quote').send(body);
const place = (body: Body, idempotencyKey?: string) => {
  const req = api.post('/api/orders');
  if (idempotencyKey !== undefined) req.set('Idempotency-Key', idempotencyKey);
  return req.send(body);
};

/**
 * GB customer, two products and a 10% all-products coupon. Hand-computed (same rules as pricing C03/C08):
 *   gift   1005 × 1: discount 100.5 → 101, net 904, VAT 180.8 → 181, total 1085
 *   sofa  74900 × 1: discount 7490,         net 67410, VAT 13482,      total 80892
 *   order: subtotal 75905, discount 7591, VAT 13663, total 81977
 */
async function standardCart() {
  const customer = await createCustomer(db);
  const gift = await createProduct(db, { gbp: 1005, inStock: 5 });
  const sofa = await createProduct(db, {
    gbp: 74900,
    category: 'furniture',
    inStock: 8,
    name: 'Oslo Sofa',
  });
  const coupon = await createCoupon(db, customer.id, {
    discountPercentage: 10,
  });
  const body = {
    email: customer.email,
    items: [
      { productId: gift, quantity: 1 },
      { productId: sofa, quantity: 1 },
    ],
    couponCode: coupon.code.toLowerCase(), // matched case-insensitively
  };
  return { customer, gift, sofa, coupon, body };
}

/** Row counts straight from the DB (not via the API) for the "nothing written / exactly one" assertions. */
async function itemRowsFor(productId: string): Promise<number> {
  const { rows } = await db.query<{ n: number }>(
    `SELECT count(*)::int AS n FROM order_items WHERE product_id = $1`,
    [productId],
  );
  return rows[0]!.n;
}
async function orderRowsFor(customerId: string): Promise<number> {
  const { rows } = await db.query<{ n: number }>(
    `SELECT count(*)::int AS n FROM orders WHERE customer_id = $1`,
    [customerId],
  );
  return rows[0]!.n;
}
async function orderItemCount(): Promise<number> {
  const { rows } = await db.query<{ n: number }>(`SELECT count(*)::int AS n FROM order_items`);
  return rows[0]!.n;
}

/** Waits until some session is blocked on a lock inside an INSERT INTO orders (for deterministic race tests). */
async function waitForLockedInsert(timeoutMs = 3000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const { rows } = await db.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM pg_stat_activity
       WHERE wait_event_type = 'Lock' AND query LIKE 'INSERT INTO orders%'`,
    );
    if (rows[0]!.n > 0) return;
    await new Promise((resolve) => setImmediate(resolve));
  }
  throw new Error('no INSERT INTO orders blocked on a lock');
}

const STANDARD_TOTALS = {
  subtotalMinor: 75905,
  discountMinor: 7591,
  vatMinor: 13663,
  totalMinor: 81977,
};

describe('POST /api/orders/quote', () => {
  it('returns the full breakdown with the coupon applied and writes nothing', async () => {
    const { customer, gift, sofa, coupon, body } = await standardCart();
    const res = await quote(body);

    expect(res.status).toBe(200);
    const q = res.body as QuoteDto;
    expect(q).toMatchObject({
      currency: 'GBP',
      deliveryCountry: 'GB',
      vatRateBps: 2000,
      coupon: { code: coupon.code, discountBps: 1000, category: null },
      ...STANDARD_TOTALS,
      warnings: [],
    });
    expect(q.lines.map((l) => [l.productId, l.discountMinor, l.vatMinor, l.totalMinor])).toEqual([
      [gift, 101, 181, 1085],
      [sofa, 7490, 13482, 80892],
    ]);
    expect(await orderCount(db, customer.id)).toBe(0);
    expect(await stockOf(db, gift)).toBe(5);
  });

  it('warns about insufficient stock instead of failing, so the review screen still has totals', async () => {
    const customer = await createCustomer(db);
    const lamp = await createProduct(db, { inStock: 1 });
    const res = await quote({
      email: customer.email,
      items: [{ productId: lamp, quantity: 2 }],
    });
    expect(res.status).toBe(200);
    expect(res.body.warnings).toEqual([{ code: 'INSUFFICIENT_STOCK', productId: lamp }]);
    expect(res.body.totalMinor).toBe(2400); // 2 × 1000 + 20% VAT
  });

  it('404 CUSTOMER_NOT_FOUND for an unknown email', async () => {
    const product = await createProduct(db);
    const res = await quote({
      email: `nobody-${randomUUID()}@example.com`,
      items: [{ productId: product, quantity: 1 }],
    });
    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe('CUSTOMER_NOT_FOUND');
  });

  it('422 PRODUCT_NOT_FOUND lists the unknown product ids', async () => {
    const customer = await createCustomer(db);
    const res = await quote({
      email: customer.email,
      items: [{ productId: 'nope', quantity: 1 }],
    });
    expect(res.status).toBe(422);
    expect(res.body.error).toMatchObject({
      code: 'PRODUCT_NOT_FOUND',
      details: { productIds: ['nope'] },
    });
  });

  it("422 PRODUCT_NOT_PRICED_IN_CURRENCY when a product has no price in the customer's currency", async () => {
    const customer = await createCustomer(db, { country: 'IE' }); // EUR
    const kettle = await createProduct(db, { eur: null });
    const res = await quote({
      email: customer.email,
      items: [{ productId: kettle, quantity: 1 }],
    });
    expect(res.status).toBe(422);
    expect(res.body.error).toMatchObject({
      code: 'PRODUCT_NOT_PRICED_IN_CURRENCY',
      details: { productIds: [kettle] },
    });
  });

  it.each([
    [
      'COUPON_NOT_FOUND',
      async (customerId: string) => (await createCoupon(db, `${customerId}`)).code.slice(0, 4),
    ],
    [
      'COUPON_EXPIRED',
      async (customerId: string) => (await createCoupon(db, customerId, { expired: true })).code,
    ],
    [
      'COUPON_NOT_APPLICABLE',
      async (customerId: string) => (await createCoupon(db, customerId, { category: 'furniture' })).code,
    ],
  ])('422 %s', async (code, makeCoupon) => {
    const customer = await createCustomer(db);
    const product = await createProduct(db, { category: null });
    const res = await quote({
      email: customer.email,
      items: [{ productId: product, quantity: 1 }],
      couponCode: await makeCoupon(customer.id),
    });
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe(code);
  });

  it("422 COUPON_NOT_FOUND for another customer's coupon", async () => {
    const owner = await createCustomer(db);
    const other = await createCustomer(db);
    const coupon = await createCoupon(db, owner.id);
    const product = await createProduct(db);
    const res = await quote({
      email: other.email,
      items: [{ productId: product, quantity: 1 }],
      couponCode: coupon.code,
    });
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('COUPON_NOT_FOUND');
  });

  it('400 VALIDATION_ERROR for an empty cart', async () => {
    const customer = await createCustomer(db);
    const res = await quote({ email: customer.email, items: [] });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION_ERROR');
  });
});

describe('POST /api/orders — create', () => {
  it('creates the order with snapshots; totals equal the quote; stock and coupon are reserved', async () => {
    const { customer, gift, sofa, coupon, body } = await standardCart();
    const quoted = (await quote(body)).body as QuoteDto;

    const res = await place(body);
    expect(res.status).toBe(201);
    const order = res.body as OrderDto;
    expect(order).toMatchObject({
      paymentStatus: 'pending',
      orderStatus: 'awaiting_payment',
      customer: { email: customer.email, name: customer.name },
      deliveryCountry: 'GB',
      currency: 'GBP',
      vatRateBps: 2000,
      coupon: { code: coupon.code, discountBps: 1000, category: null },
      ...STANDARD_TOTALS,
    });
    // The quote and the order come from the same buildDraft → identical money.
    expect(order.totalMinor).toBe(quoted.totalMinor);
    expect(order.lines.map((l) => l.totalMinor).sort()).toEqual(quoted.lines.map((l) => l.totalMinor).sort());
    expect(order.lines.find((l) => l.productId === sofa)).toMatchObject({
      productName: 'Oslo Sofa',
      category: 'furniture',
      unitPriceMinor: 74900,
      quantity: 1,
    });

    expect(await stockOf(db, gift)).toBe(4);
    expect(await stockOf(db, sofa)).toBe(7);

    // DB-level facts: one order row holding the coupon, one item row per line.
    const { rows } = await db.query<{ coupon_id: string }>(`SELECT coupon_id FROM orders WHERE id = $1`, [
      order.id,
    ]);
    expect(rows).toEqual([{ coupon_id: coupon.id }]);
    expect(await orderRowsFor(customer.id)).toBe(1);
    expect(await itemRowsFor(gift)).toBe(1);
    expect(await itemRowsFor(sofa)).toBe(1);

    const lookup = (await api.post('/api/customers/lookup').send({ email: customer.email }))
      .body as CustomerDto;
    expect(lookup.coupons.find((c) => c.code === coupon.code)).toMatchObject({
      usable: false,
      reason: 'reserved',
    });
  });

  // Not enforced by the database (see 004_review_fixes.sql): asserted here on the stored rows, not the DTO.
  it('stores order totals equal to the sums of its lines', async () => {
    const { body } = await standardCart();
    const res = await place(body);
    expect(res.status).toBe(201);
    const { rows } = await db.query(
      `SELECT o.subtotal_minor, o.discount_minor, o.vat_minor, o.total_minor,
              sum(i.line_subtotal_minor) AS items_subtotal, sum(i.line_discount_minor) AS items_discount,
              sum(i.line_vat_minor) AS items_vat, sum(i.line_total_minor) AS items_total
       FROM orders o JOIN order_items i ON i.order_id = o.id
       WHERE o.id = $1
       GROUP BY o.id`,
      [(res.body as OrderDto).id],
    );
    const r = rows[0]!;
    expect([r.items_subtotal, r.items_discount, r.items_vat, r.items_total]).toEqual([
      r.subtotal_minor,
      r.discount_minor,
      r.vat_minor,
      r.total_minor,
    ]);
    expect(Number(r.total_minor)).toBe(STANDARD_TOTALS.totalMinor);
  });

  it('sets expires_at = created_at + PAYMENT_TTL_SECONDS using the DB clock', async () => {
    const { body } = await standardCart();
    const order = (await place(body)).body as OrderDto;
    const { rows } = await db.query<{ ttl: number }>(
      `SELECT extract(epoch FROM expires_at - created_at)::int AS ttl FROM orders WHERE id = $1`,
      [order.id],
    );
    expect(rows[0]!.ttl).toBe(TTL);
    expect(Date.parse(order.expiresAt) - Date.parse(order.createdAt)).toBe(TTL * 1000);
  });

  it('honours a different configured TTL', async () => {
    const shortApi = supertest(
      createApp({
        db,
        logger: pino({ level: 'silent' }),
        paymentTtlSeconds: 30,
      }),
    );
    const customer = await createCustomer(db);
    const product = await createProduct(db);
    const res = await shortApi.post('/api/orders').send({
      email: customer.email,
      items: [{ productId: product, quantity: 1 }],
    });
    expect(Date.parse(res.body.expiresAt) - Date.parse(res.body.createdAt)).toBe(30_000);
  });

  it('merges duplicate lines into one', async () => {
    const customer = await createCustomer(db);
    const product = await createProduct(db, { inStock: 10 });
    const res = await place({
      email: customer.email,
      items: [
        { productId: product, quantity: 1 },
        { productId: product, quantity: 2 },
      ],
    });
    expect(res.status).toBe(201);
    expect(res.body.lines).toHaveLength(1);
    expect(res.body.lines[0].quantity).toBe(3);
    expect(await stockOf(db, product)).toBe(7);
  });

  it('lets a backorderable product go below zero', async () => {
    const customer = await createCustomer(db);
    const chair = await createProduct(db, {
      inStock: 0,
      allowSellingWhenOutOfStock: true,
    });
    const res = await place({
      email: customer.email,
      items: [{ productId: chair, quantity: 2 }],
    });
    expect(res.status).toBe(201);
    expect(await stockOf(db, chair)).toBe(-2); // 0 - 2
    expect(await itemRowsFor(chair)).toBe(1);
  });

  /**
   * IE customer, EUR prices, 23% VAT, 10% coupon. Hand-computed, half-up per line, discount before VAT:
   *   a   167 × 1: subtotal 167,  discount 16.7 → 17,   net 150,  VAT 34.5 → 35,     total 185
   *   b  1005 × 2: subtotal 2010, discount 201,         net 1809, VAT 416.07 → 416,  total 2225
   *   order: subtotal 2177, discount 218, VAT 451, total 2410
   */
  it('IE order end to end: EUR prices, 23% VAT, half-up rounding stored per line', async () => {
    const customer = await createCustomer(db, { country: 'IE' });
    const a = await createProduct(db, { eur: 167, gbp: 999 });
    const b = await createProduct(db, { eur: 1005, gbp: 999 });
    const coupon = await createCoupon(db, customer.id, { discountPercentage: 10 });

    const res = await place({
      email: customer.email,
      items: [
        { productId: a, quantity: 1 },
        { productId: b, quantity: 2 },
      ],
      couponCode: coupon.code,
    });
    expect(res.status).toBe(201);
    const order = res.body as OrderDto;
    expect(order).toMatchObject({
      deliveryCountry: 'IE',
      currency: 'EUR',
      vatRateBps: 2300,
      subtotalMinor: 2177,
      discountMinor: 218,
      vatMinor: 451,
      totalMinor: 2410,
    });

    const { rows } = await db.query(
      `SELECT product_id, unit_price_minor, line_discount_minor, line_net_minor, line_vat_minor, line_total_minor
       FROM order_items WHERE order_id = $1 ORDER BY line_total_minor`,
      [order.id],
    );
    expect(rows).toEqual([
      {
        product_id: a,
        unit_price_minor: 167,
        line_discount_minor: 17,
        line_net_minor: 150,
        line_vat_minor: 35,
        line_total_minor: 185,
      },
      {
        product_id: b,
        unit_price_minor: 1005,
        line_discount_minor: 201,
        line_net_minor: 1809,
        line_vat_minor: 416,
        line_total_minor: 2225,
      },
    ]);
  });

  it('a coupon becomes usable again once its order expires', async () => {
    const { body } = await standardCart();
    const first = await place(body);
    expect(first.status).toBe(201);

    // What the expiration sweeper will do (T-501): conditional transition, stock release is not needed here.
    const expired = await db.query(
      `UPDATE orders SET payment_status = 'expired', order_status = 'cancelled', expired_at = now()
       WHERE id = $1 AND payment_status = 'pending'`,
      [(first.body as OrderDto).id],
    );
    expect(expired.rowCount).toBe(1);

    const second = await place(body);
    expect(second.status).toBe(201);
    expect((second.body as OrderDto).coupon).not.toBeNull();
  });

  it('a paid order keeps its coupon (422 COUPON_ALREADY_USED, A-06)', async () => {
    const { body } = await standardCart();
    const first = await place(body);
    const paidUpdate = await db.query(
      `UPDATE orders SET payment_status = 'paid', order_status = 'confirmed', paid_at = now()
       WHERE id = $1 AND payment_status = 'pending'`,
      [(first.body as OrderDto).id],
    );
    expect(paidUpdate.rowCount).toBe(1);

    const second = await place(body);
    expect(second.status).toBe(422);
    expect(second.body.error.code).toBe('COUPON_ALREADY_USED');
  });

  it('404 for an unknown email, nothing written', async () => {
    const product = await createProduct(db, { inStock: 3 });
    const ordersBefore = await orderCount(db); // test files run sequentially, so global counts are stable
    const itemsBefore = await orderItemCount();
    const res = await place({
      email: `nobody-${randomUUID()}@example.com`,
      items: [{ productId: product, quantity: 1 }],
    });
    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe('CUSTOMER_NOT_FOUND');
    expect(await orderCount(db)).toBe(ordersBefore);
    expect(await orderItemCount()).toBe(itemsBefore);
    expect(await itemRowsFor(product)).toBe(0);
    expect(await stockOf(db, product)).toBe(3);
  });

  it('409 INSUFFICIENT_STOCK rejects the whole order; nothing is reserved', async () => {
    // Three lines, only the middle one is short. The lines before AND after it in id order are processed
    // around the failing one, so a partial commit would show up as a changed stock level.
    const customer = await createCustomer(db);
    const plenty = await createProduct(db, { inStock: 10 });
    const scarce = await createProduct(db, { inStock: 1 });
    const other = await createProduct(db, { inStock: 7 });
    const res = await place({
      email: customer.email,
      items: [
        { productId: plenty, quantity: 3 },
        { productId: scarce, quantity: 2 },
        { productId: other, quantity: 1 },
      ],
    });
    expect(res.status).toBe(409);
    expect(res.body.error).toMatchObject({
      code: 'INSUFFICIENT_STOCK',
      details: { productIds: [scarce] },
    });
    expect(await stockOf(db, plenty)).toBe(10);
    expect(await stockOf(db, scarce)).toBe(1);
    expect(await stockOf(db, other)).toBe(7);
    expect(await orderRowsFor(customer.id)).toBe(0);
    for (const id of [plenty, scarce, other]) expect(await itemRowsFor(id)).toBe(0);
  });

  it('409 PRICE_CHANGED with the current quote when expectedTotalMinor differs; nothing written', async () => {
    const { customer, gift, body } = await standardCart();
    const res = await place({
      ...body,
      expectedTotalMinor: STANDARD_TOTALS.totalMinor + 1,
    });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('PRICE_CHANGED');
    expect(res.body.error.details.quote).toMatchObject(STANDARD_TOTALS);
    expect(await orderCount(db, customer.id)).toBe(0);
    expect(await stockOf(db, gift)).toBe(5);

    const ok = await place({
      ...body,
      expectedTotalMinor: STANDARD_TOTALS.totalMinor,
    });
    expect(ok.status).toBe(201);
  });

  it('422 for an unpriced product, nothing written', async () => {
    const customer = await createCustomer(db, { country: 'IE' });
    const kettle = await createProduct(db, { eur: null, inStock: 4 });
    const res = await place({
      email: customer.email,
      items: [{ productId: kettle, quantity: 1 }],
    });
    expect(res.status).toBe(422);
    expect(await stockOf(db, kettle)).toBe(4);
    expect(await orderCount(db, customer.id)).toBe(0);
  });

  it('a coupon used by a pending order cannot be used again (422 COUPON_ALREADY_USED)', async () => {
    const { body } = await standardCart();
    expect((await place(body)).status).toBe(201);
    const second = await place(body);
    expect(second.status).toBe(422);
    expect(second.body.error.code).toBe('COUPON_ALREADY_USED');
  });
});

describe('POST /api/orders — concurrency', () => {
  const statuses = (results: { status: number }[]) => results.map((r) => r.status).sort();

  it('last item: 8 parallel orders → exactly one 201, seven 409; stock exactly 0, one order row', async () => {
    const lamp = await createProduct(db, { inStock: 1 });
    const customers = await Promise.all(Array.from({ length: 8 }, () => createCustomer(db)));
    const results = await Promise.all(
      customers.map((c) => place({ email: c.email, items: [{ productId: lamp, quantity: 1 }] })),
    );
    expect(statuses(results)).toEqual([201, 409, 409, 409, 409, 409, 409, 409]);
    expect(
      results.filter((r) => r.status === 409).every((r) => r.body.error.code === 'INSUFFICIENT_STOCK'),
    ).toBe(true);
    expect(await stockOf(db, lamp)).toBe(0); // never negative: 1 - 1
    expect(await itemRowsFor(lamp)).toBe(1);
    const { rows } = await db.query<{ n: number }>(
      `SELECT count(DISTINCT order_id)::int AS n FROM order_items WHERE product_id = $1`,
      [lamp],
    );
    expect(rows[0]!.n).toBe(1);
    const winner = results.find((r) => r.status === 201)!.body as OrderDto;
    expect(winner.lines.map((l) => [l.productId, l.quantity])).toEqual([[lamp, 1]]);
  });

  it('same coupon: 5 parallel orders → exactly one 201, four 422 COUPON_ALREADY_USED, one order holds it', async () => {
    const customer = await createCustomer(db);
    const product = await createProduct(db, { inStock: 100 });
    const coupon = await createCoupon(db, customer.id);
    const body = {
      email: customer.email,
      items: [{ productId: product, quantity: 1 }],
      couponCode: coupon.code,
    };
    const results = await Promise.all(Array.from({ length: 5 }, () => place(body)));

    expect(statuses(results)).toEqual([201, 422, 422, 422, 422]);
    expect(
      results.filter((r) => r.status === 422).every((r) => r.body.error.code === 'COUPON_ALREADY_USED'),
    ).toBe(true);
    expect(await stockOf(db, product)).toBe(99); // the losers' stock reservations were rolled back
    const { rows } = await db.query<{ id: string }>(`SELECT id FROM orders WHERE coupon_id = $1`, [
      coupon.id,
    ]);
    expect(rows).toEqual([{ id: results.find((r) => r.status === 201)!.body.id }]);
    expect(await orderRowsFor(customer.id)).toBe(1);
    expect(await itemRowsFor(product)).toBe(1);
  });

  it('same Idempotency-Key: 5 parallel requests → one order, same id everywhere, stock reserved once', async () => {
    const customer = await createCustomer(db);
    const product = await createProduct(db, { inStock: 10 });
    const body = {
      email: customer.email,
      items: [{ productId: product, quantity: 2 }],
    };
    const key = randomUUID();
    const results = await Promise.all(Array.from({ length: 5 }, () => place(body, key)));

    expect(statuses(results)).toEqual([200, 200, 200, 200, 201]);
    expect(new Set(results.map((r) => r.body.id)).size).toBe(1);
    expect(await orderCount(db, customer.id)).toBe(1);
    expect(await stockOf(db, product)).toBe(8);
  });

  it('opposite line order in parallel does not deadlock', async () => {
    const p = await createProduct(db, { inStock: 100 });
    const q = await createProduct(db, { inStock: 100 });
    const customer = await createCustomer(db);
    const results = await Promise.all(
      Array.from({ length: 10 }, (_, i) =>
        place({
          email: customer.email,
          items:
            i % 2
              ? [
                  { productId: p, quantity: 1 },
                  { productId: q, quantity: 1 },
                ]
              : [
                  { productId: q, quantity: 1 },
                  { productId: p, quantity: 1 },
                ],
        }),
      ),
    );
    expect(results.every((r) => r.status === 201)).toBe(true);
    expect(await stockOf(db, p)).toBe(90);
    expect(await stockOf(db, q)).toBe(90);
  });
});

describe('POST /api/orders — idempotency', () => {
  it('a replay returns the same order with 200 and creates nothing new', async () => {
    const customer = await createCustomer(db);
    const product = await createProduct(db, { inStock: 10 });
    const body = {
      email: customer.email,
      items: [{ productId: product, quantity: 1 }],
    };
    const key = randomUUID();

    const first = await place(body, key);
    const second = await place(body, key);
    expect(first.status).toBe(201);
    expect(second.status).toBe(200);
    // Same order; only serverTime (the DB clock at read time, T-804) moves on.
    expect(second.body).toEqual({ ...first.body, serverTime: expect.any(String) });
    expect(await orderCount(db, customer.id)).toBe(1);
    expect(await itemRowsFor(product)).toBe(1);
    expect(await stockOf(db, product)).toBe(9);
  });

  it('422 IDEMPOTENCY_KEY_REUSED when the same key comes with a different request', async () => {
    const customer = await createCustomer(db);
    const product = await createProduct(db);
    const key = randomUUID();
    await place({ email: customer.email, items: [{ productId: product, quantity: 1 }] }, key);
    const res = await place({ email: customer.email, items: [{ productId: product, quantity: 2 }] }, key);
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('IDEMPOTENCY_KEY_REUSED');
    expect(await orderCount(db, customer.id)).toBe(1);
  });

  it('a replay returns the stored order even after it was paid, stock ran out and prices changed', async () => {
    const { customer, gift, sofa, body } = await standardCart(); // includes a coupon: no COUPON_ALREADY_USED on replay
    const key = randomUUID();
    const first = await place(body, key);
    expect(first.status).toBe(201);
    const created = first.body as OrderDto;

    await db.query(
      `UPDATE orders SET payment_status = 'paid', order_status = 'confirmed', paid_at = now()
       WHERE id = $1 AND payment_status = 'pending'`,
      [created.id],
    );
    await db.query(
      `UPDATE products SET in_stock = 0, price_gbp_minor = price_gbp_minor + 100 WHERE id = ANY($1)`,
      [[gift, sofa]],
    );

    const replay = await place(body, key);
    expect(replay.status).toBe(200);
    expect(replay.body).toMatchObject({
      id: created.id,
      paymentStatus: 'paid',
      orderStatus: 'confirmed',
      ...STANDARD_TOTALS, // snapshot, not recomputed from the new prices
    });
    expect(await orderCount(db, customer.id)).toBe(1);
    expect(await stockOf(db, gift)).toBe(0); // nothing reserved again
  });

  it('422 IDEMPOTENCY_KEY_REUSED when only expectedTotalMinor differs', async () => {
    const { customer, body } = await standardCart();
    const key = randomUUID();
    expect((await place({ ...body, expectedTotalMinor: STANDARD_TOTALS.totalMinor }, key)).status).toBe(201);
    const res = await place(body, key);
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('IDEMPOTENCY_KEY_REUSED');
    expect(await orderCount(db, customer.id)).toBe(1);
  });

  it('backstop: a key committed by a transaction that skipped the advisory lock → retried, never a 500', async () => {
    const customer = await createCustomer(db);
    const product = await createProduct(db, { inStock: 5 });
    const key = randomUUID();

    // A writer that does NOT take the advisory lock inserts the same key (different request hash), uncommitted.
    const rogue = await db.connect();
    try {
      await rogue.query('BEGIN');
      await rogue.query(
        `INSERT INTO orders (customer_id, customer_email, customer_name, delivery_country, currency, vat_rate_bps,
           subtotal_minor, discount_minor, vat_minor, total_minor, idempotency_key, idempotency_request_hash, expires_at)
         VALUES ($1, $2, $3, 'GB', 'GBP', 2000, 1000, 0, 200, 1200, $4, 'other-request', now() + interval '10 minutes')`,
        [customer.id, customer.email, customer.name, key],
      );

      // The API request passes its lookup (row not visible yet), then blocks on the unique index in its INSERT.
      const pending = place(
        { email: customer.email, items: [{ productId: product, quantity: 1 }] },
        key,
      ).then((r) => r);
      await waitForLockedInsert();
      await rogue.query('COMMIT');

      const res = await pending;
      // First attempt: 23505 on orders_idempotency_uq → rolled back; retry finds the committed row → hash differs.
      expect(res.status).toBe(422);
      expect(res.body.error.code).toBe('IDEMPOTENCY_KEY_REUSED');
      expect(await orderCount(db, customer.id)).toBe(1);
      expect(await stockOf(db, product)).toBe(5);
    } finally {
      await rogue.query('ROLLBACK').catch(() => undefined);
      rogue.release();
    }
  });

  it('keys are scoped per customer', async () => {
    const product = await createProduct(db);
    const key = randomUUID();
    const [a, b] = [await createCustomer(db), await createCustomer(db)];
    const ra = await place({ email: a.email, items: [{ productId: product, quantity: 1 }] }, key);
    const rb = await place({ email: b.email, items: [{ productId: product, quantity: 1 }] }, key);
    expect([ra.status, rb.status]).toEqual([201, 201]);
    expect(ra.body.id).not.toBe(rb.body.id);
  });

  it('a failed attempt stores nothing, so the same key can be retried', async () => {
    const customer = await createCustomer(db);
    const product = await createProduct(db, { inStock: 1 });
    const key = randomUUID();
    const body = {
      email: customer.email,
      items: [{ productId: product, quantity: 1 }],
    };
    expect((await place({ ...body, expectedTotalMinor: 1 }, key)).status).toBe(409);
    expect((await place(body, key)).status).toBe(201);
  });

  it('400 for an invalid Idempotency-Key header', async () => {
    const customer = await createCustomer(db);
    const product = await createProduct(db);
    const res = await place(
      { email: customer.email, items: [{ productId: product, quantity: 1 }] },
      'x'.repeat(101),
    );
    expect(res.status).toBe(400);
  });
});

describe('POST /api/orders — lock timeout', () => {
  // Short timeout so the test is fast; production default is 5 s (DEFAULT_LOCK_TIMEOUT_MS).
  const busyApi = supertest(
    createApp({ db, logger: pino({ level: 'silent' }), paymentTtlSeconds: TTL, lockTimeoutMs: 200 }),
  );

  it('503 SERVICE_BUSY instead of hanging when a product row stays locked; nothing written', async () => {
    const customer = await createCustomer(db);
    const product = await createProduct(db, { inStock: 5 });
    const body = { email: customer.email, items: [{ productId: product, quantity: 1 }] };

    const holder = await db.connect();
    try {
      await holder.query('BEGIN');
      await holder.query(`SELECT id FROM products WHERE id = $1 FOR UPDATE`, [product]);

      const started = Date.now();
      const res = await busyApi.post('/api/orders').send(body);
      expect(res.status).toBe(503);
      expect(res.body.error.code).toBe('SERVICE_BUSY');
      expect(Date.now() - started).toBeLessThan(3000);
    } finally {
      await holder.query('ROLLBACK');
      holder.release();
    }

    expect(await orderCount(db, customer.id)).toBe(0);
    expect(await stockOf(db, product)).toBe(5);
    // The timeout was transaction-local: the same pool places the order once the lock is gone.
    expect((await busyApi.post('/api/orders').send(body)).status).toBe(201);
  });
});
