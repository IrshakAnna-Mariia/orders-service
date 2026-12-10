import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import pino from 'pino';
import supertest from 'supertest';
import type { CustomerDto } from '@orders-service/shared';
import { createApp } from '../src/app';
import { createPool } from '../src/db/pool';
import { seed } from '../src/db/seed';

// Integration tests against the real test database. Each test creates its own customer and coupons (unique ids),
// so coupon reservations made by other test files can't leak in.
const db = createPool(process.env.DATABASE_URL!);
const api = supertest(createApp({ db, logger: pino({ level: 'silent' }) }));

beforeAll(() => seed(db));
afterAll(() => db.end());

interface TestCoupon {
  code: string;
  discountPercentage?: number;
  expired?: boolean;
  category?: 'furniture' | 'electronics' | null;
  /** Payment status of an order holding this coupon. */
  heldBy?: 'pending' | 'paid' | 'refunded' | 'expired';
}

const ORDER_STATUS = {
  pending: 'awaiting_payment',
  paid: 'confirmed',
  refunded: 'refunded',
  expired: 'cancelled',
} as const;

/** Creates a customer (with a mixed-case email) and its coupons; optionally an order holding each coupon. */
async function createCustomer(opts: { country?: 'GB' | 'IE'; coupons?: TestCoupon[] } = {}) {
  const id = `tst_${randomUUID()}`;
  const email = `Test.${id}@Example.COM`;
  const country = opts.country ?? 'GB';
  const currency = country === 'GB' ? 'GBP' : 'EUR';
  await db.query(
    `INSERT INTO customers (id, name, email, delivery_country, order_currency) VALUES ($1, 'Test Customer', $2, $3, $4)`,
    [id, email, country, currency],
  );
  for (const c of opts.coupons ?? []) {
    const { rows } = await db.query<{ id: string }>(
      `INSERT INTO discount_coupons (customer_id, code, expired, discount_percentage, category)
       VALUES ($1, $2, $3, $4, $5) RETURNING id`,
      [id, c.code, c.expired ?? false, c.discountPercentage ?? 10, c.category ?? null],
    );
    if (c.heldBy) {
      const paidAt = ['paid', 'refunded'].includes(c.heldBy) ? 'now()' : 'NULL';
      await db.query(
        `INSERT INTO orders (customer_id, customer_email, customer_name, delivery_country, currency, vat_rate_bps,
           coupon_id, coupon_code, coupon_discount_bps, subtotal_minor, discount_minor, vat_minor, total_minor,
           payment_status, order_status, expires_at, paid_at, expired_at, refunded_at)
         VALUES ($1, $2, 'Test Customer', $3, $4, 2000, $5, $6, 1000, 1000, 100, 180, 1080, $7, $8,
           now() + interval '10 minutes', ${paidAt},
           ${c.heldBy === 'expired' ? 'now()' : 'NULL'}, ${c.heldBy === 'refunded' ? 'now()' : 'NULL'})`,
        [id, email.toLowerCase(), country, currency, rows[0]!.id, c.code, c.heldBy, ORDER_STATUS[c.heldBy]],
      );
    }
  }
  return { id, email };
}

const lookup = (body: unknown) => api.post('/api/customers/lookup').send(body as object);

describe('POST /api/customers/lookup', () => {
  it('finds a customer by email regardless of case and surrounding whitespace', async () => {
    const { id, email } = await createCustomer();
    const res = await lookup({ email: `  ${email.toUpperCase()} \t` });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      id,
      email,
      deliveryCountry: 'GB',
      orderCurrency: 'GBP',
      coupons: [],
    });
  });

  it.each([
    ['GB', 2000],
    ['IE', 2300],
  ] as const)('returns the VAT rate for delivery country %s (%i bps)', async (country, vatRateBps) => {
    const { email } = await createCustomer({ country });
    const res = await lookup({ email });
    expect(res.body.vatRateBps).toBe(vatRateBps);
  });

  it('finds a seed customer', async () => {
    const res = await lookup({ email: 'Oliver.Smith@example.com' });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      id: 'cus_001',
      deliveryCountry: 'GB',
      orderCurrency: 'GBP',
    });
    expect((res.body as CustomerDto).coupons.find((c) => c.code === 'OLD15')).toEqual({
      code: 'OLD15',
      discountPercentage: 15,
      category: null,
      usable: false,
      reason: 'expired',
    });
  });

  it('404 CUSTOMER_NOT_FOUND for an unknown email', async () => {
    const res = await lookup({ email: `nobody-${randomUUID()}@example.com` });
    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe('CUSTOMER_NOT_FOUND');
  });

  it.each([
    ['malformed email', { email: 'not-an-email' }],
    ['empty email', { email: '   ' }],
    ['missing email', {}],
    ['non-string email', { email: 42 }],
  ])('400 VALIDATION_ERROR for %s', async (_name, body) => {
    const res = await lookup(body);
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION_ERROR');
  });

  it('400 for a request without a JSON body', async () => {
    const res = await api.post('/api/customers/lookup');
    expect(res.status).toBe(400);
  });
});

describe('POST /api/customers/lookup — coupons', () => {
  it('reports each coupon as usable or with the reason it is not', async () => {
    const { email } = await createCustomer({
      coupons: [
        { code: 'FREE10' },
        { code: 'HALF', discountPercentage: 12.5, category: 'furniture' },
        { code: 'OLD', expired: true },
        { code: 'BROKEN', discountPercentage: 0 },
        { code: 'PENDING', heldBy: 'pending' },
        { code: 'PAID', heldBy: 'paid' },
        { code: 'REFUNDED', heldBy: 'refunded' },
        { code: 'RELEASED', heldBy: 'expired' },
        { code: 'OLDHELD', expired: true, heldBy: 'pending' },
      ],
    });
    const res = await lookup({ email });
    expect(res.status).toBe(200);
    const byCode = Object.fromEntries((res.body as CustomerDto).coupons.map((c) => [c.code, c]));

    expect(byCode.FREE10).toEqual({
      code: 'FREE10',
      discountPercentage: 10,
      category: null,
      usable: true,
    });
    expect(byCode.HALF).toEqual({
      code: 'HALF',
      discountPercentage: 12.5,
      category: 'furniture',
      usable: true,
    });
    expect(byCode.OLD).toMatchObject({ usable: false, reason: 'expired' });
    expect(byCode.BROKEN).toMatchObject({ usable: false, reason: 'invalid' });
    expect(byCode.PENDING).toMatchObject({ usable: false, reason: 'reserved' });
    expect(byCode.PAID).toMatchObject({
      usable: false,
      reason: 'already_used',
    });
    expect(byCode.REFUNDED).toMatchObject({
      usable: false,
      reason: 'already_used',
    }); // not returned on refund (A-06)
    expect(byCode.RELEASED).toEqual({
      code: 'RELEASED',
      discountPercentage: 10,
      category: null,
      usable: true,
    });
    expect(byCode.OLDHELD).toMatchObject({ usable: false, reason: 'expired' }); // same precedence as checkCouponEligibility
  });

  it('lists coupons sorted by code', async () => {
    const { email } = await createCustomer({
      coupons: [{ code: 'ZED' }, { code: 'ALPHA' }, { code: 'MID' }],
    });
    const res = await lookup({ email });
    expect((res.body as CustomerDto).coupons.map((c) => c.code)).toEqual(['ALPHA', 'MID', 'ZED']);
  });

  it("never returns another customer's coupons", async () => {
    await createCustomer({ coupons: [{ code: 'NOTYOURS' }] });
    const { email } = await createCustomer({ coupons: [{ code: 'MINE' }] });
    const res = await lookup({ email });
    expect((res.body as CustomerDto).coupons.map((c) => c.code)).toEqual(['MINE']);
  });
});

describe('privacy', () => {
  it('keeps the email out of the request log', async () => {
    const lines: string[] = [];
    const logger = pino({ level: 'info' }, { write: (line: string) => void lines.push(line) });
    const app = supertest(createApp({ db, logger }));
    const { email } = await createCustomer();

    await app.post('/api/customers/lookup').send({ email });
    await app.post('/api/customers/lookup').send({ email: 'unknown-person@example.com' });

    expect(lines.length).toBeGreaterThan(0);
    const log = lines.join('\n').toLowerCase();
    expect(log).not.toContain(email.toLowerCase());
    expect(log).not.toContain('unknown-person@example.com');
  });
});

describe('GET /api/demo/customers (dev helper)', () => {
  it('lists seed customers (name, email, country, currency) when demo routes are enabled', async () => {
    const demo = supertest(createApp({ db, logger: pino({ level: 'silent' }), demoRoutes: true }));
    const res = await demo.get('/api/demo/customers');
    expect(res.status).toBe(200);
    expect(res.body.length).toBeGreaterThan(0);
    expect(res.body.length).toBeLessThanOrEqual(20);
    for (const c of res.body) {
      expect(Object.keys(c).sort()).toEqual(['deliveryCountry', 'email', 'name', 'orderCurrency']);
    }
  });

  it('does not exist unless enabled (production): 404', async () => {
    const res = await api.get('/api/demo/customers');
    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe('NOT_FOUND');
  });
});
