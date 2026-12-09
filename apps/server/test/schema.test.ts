import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createPool } from '../src/db/pool';
import { createCoupon, createCustomer, createProduct, type TestCustomer } from './helpers/fixtures';

// Schema-level guarantees from 002_orders.sql (+ 003, 004), checked against the real test database (never mocked).
// These are backstops: application code must not rely on hitting them, but a bug that slips past it fails here.
// Every test uses its own customers, coupons and products, so no seed row is read or changed.
const db = createPool(process.env.DATABASE_URL!);
afterAll(() => db.end());

let customer: TestCustomer;
let productId: string;
beforeAll(async () => {
  customer = await createCustomer(db);
  productId = await createProduct(db);
});

type Row = Record<string, unknown>;

const pendingOrder = (): Row => ({
  customer_id: customer.id,
  customer_email: customer.email,
  customer_name: customer.name,
  delivery_country: 'GB',
  currency: 'GBP',
  vat_rate_bps: 2000,
  subtotal_minor: 1000,
  discount_minor: 0,
  vat_minor: 200,
  total_minor: 1200,
});

/** A fresh 10% coupon for the shared customer, as the order's coupon snapshot with matching totals. */
async function withCoupon(): Promise<Row> {
  const coupon = await createCoupon(db, customer.id);
  return {
    coupon_id: coupon.id,
    coupon_code: coupon.code,
    coupon_discount_bps: 1000,
    discount_minor: 100,
    vat_minor: 180,
    total_minor: 1080,
  };
}

/**
 * Inserts an order; overrides replace or add columns. expires_at defaults to now() + 10 minutes and can be
 * overridden with an interval relative to now() via `expiresIn` (e.g. '-1 minute'). Returns the order id.
 */
async function insertOrder(overrides: Row = {}, expiresIn = '10 minutes'): Promise<string> {
  const row = { ...pendingOrder(), ...overrides };
  const cols = Object.keys(row);
  const values = Object.values(row);
  const { rows } = await db.query<{ id: string }>(
    `INSERT INTO orders (${cols.join(', ')}, expires_at)
     VALUES (${cols.map((_, i) => `$${i + 1}`).join(', ')}, now() + $${cols.length + 1}::interval)
     RETURNING id`,
    [...values, expiresIn],
  );
  return rows[0]!.id;
}

const paid: Row = {
  payment_status: 'paid',
  order_status: 'confirmed',
  paid_at: new Date(),
};

/** A line matching the default order totals: 500 × 2, no discount, VAT 200. Overrides replace columns. */
async function insertItem(orderId: string, overrides: Row = {}) {
  const row: Row = {
    order_id: orderId,
    product_id: productId,
    product_name: 'Test product',
    unit_price_minor: 500,
    quantity: 2,
    line_subtotal_minor: 1000,
    line_discount_minor: 0,
    line_net_minor: 1000,
    line_vat_minor: 200,
    line_total_minor: 1200,
    ...overrides,
  };
  const cols = Object.keys(row);
  return db.query(
    `INSERT INTO order_items (${cols.join(', ')}) VALUES (${cols.map((_, i) => `$${i + 1}`).join(', ')})`,
    Object.values(row),
  );
}

async function expectConstraint(promise: Promise<unknown>, constraint: string) {
  await expect(promise).rejects.toMatchObject({ constraint });
}

describe('orders constraints', () => {
  it('accepts a consistent pending order', async () => {
    await expect(insertOrder()).resolves.toMatch(/^[0-9a-f-]{36}$/);
  });

  it('accepts a consistent order with a coupon', async () => {
    await expect(insertOrder(await withCoupon())).resolves.toBeTruthy();
  });

  it('rejects an unknown customer (foreign key)', async () => {
    await expectConstraint(insertOrder({ customer_id: `tst_${randomUUID()}` }), 'orders_customer_id_fkey');
  });

  it('rejects a payment/order status pair outside the state machine', async () => {
    await expectConstraint(insertOrder({ ...paid, order_status: 'awaiting_payment' }), 'orders_status_pair');
  });

  it('rejects a paid order without paid_at, and paid_at on a pending order', async () => {
    await expectConstraint(insertOrder({ ...paid, paid_at: null }), 'orders_paid_at_matches');
    await expectConstraint(insertOrder({ paid_at: new Date() }), 'orders_paid_at_matches');
  });

  it('rejects an expired order without expired_at, and expired_at on a pending order', async () => {
    await expectConstraint(
      insertOrder({ payment_status: 'expired', order_status: 'cancelled' }),
      'orders_expired_at_matches',
    );
    await expectConstraint(insertOrder({ expired_at: new Date() }), 'orders_expired_at_matches');
  });

  it('rejects a refunded order without refunded_at, and refunded_at on a paid order', async () => {
    await expectConstraint(
      insertOrder({
        ...paid,
        payment_status: 'refunded',
        order_status: 'refunded',
      }),
      'orders_refunded_at_matches',
    );
    await expectConstraint(insertOrder({ ...paid, refunded_at: new Date() }), 'orders_refunded_at_matches');
  });

  it('rejects an order that expires before it was created', async () => {
    await expectConstraint(insertOrder({}, '-1 minute'), 'orders_expires_after_created');
  });

  it('rejects totals that do not reconcile', async () => {
    await expectConstraint(insertOrder({ total_minor: 1300 }), 'orders_total_reconciles');
  });

  it('rejects a discount larger than the subtotal', async () => {
    await expectConstraint(
      insertOrder({
        ...(await withCoupon()),
        discount_minor: 1100,
        vat_minor: 0,
        total_minor: 0,
      }),
      'orders_discount_le_subtotal',
    );
  });

  it('rejects a discount without a coupon snapshot', async () => {
    await expectConstraint(
      insertOrder({ discount_minor: 100, vat_minor: 180, total_minor: 1080 }),
      'orders_no_discount_wo_coupon',
    );
  });

  it.each([
    ['coupon_id', { coupon_id: null }],
    ['coupon_code', { coupon_code: null }],
    ['coupon_discount_bps', { coupon_discount_bps: null }],
  ])('rejects a coupon snapshot without %s', async (_, missing) => {
    await expectConstraint(
      insertOrder({ ...(await withCoupon()), ...missing }),
      'orders_coupon_snapshot_whole',
    );
  });

  it('rejects a coupon category without a coupon (004)', async () => {
    await expectConstraint(insertOrder({ coupon_category: 'furniture' }), 'orders_coupon_snapshot_whole');
  });

  it('rejects an idempotency key without its request hash, and the reverse (003)', async () => {
    await expectConstraint(
      insertOrder({ idempotency_key: randomUUID() }),
      'orders_idempotency_hash_with_key',
    );
    await expectConstraint(
      insertOrder({ idempotency_request_hash: 'h' }),
      'orders_idempotency_hash_with_key',
    );
  });

  it('rejects a repeated idempotency key for the same customer only', async () => {
    const key = randomUUID();
    await insertOrder({ idempotency_key: key, idempotency_request_hash: 'h' });
    await expectConstraint(
      insertOrder({ idempotency_key: key, idempotency_request_hash: 'h' }),
      'orders_idempotency_uq',
    );
    const other = await createCustomer(db, { country: 'IE' });
    await expect(
      insertOrder({
        customer_id: other.id,
        customer_email: other.email,
        delivery_country: 'IE',
        currency: 'EUR',
        vat_rate_bps: 2300,
        vat_minor: 230,
        total_minor: 1230,
        idempotency_key: key,
        idempotency_request_hash: 'h',
      }),
    ).resolves.toBeTruthy();
  });

  it('sets updated_at on every UPDATE (004 trigger), leaving created_at alone', async () => {
    const { rows } = await db.query<{
      id: string;
      created_at: Date;
      updated_at: Date;
    }>(
      `INSERT INTO orders (customer_id, customer_email, customer_name, delivery_country, currency, vat_rate_bps,
         subtotal_minor, discount_minor, vat_minor, total_minor, expires_at, created_at, updated_at)
       VALUES ($1, $2, $3, 'GB', 'GBP', 2000, 1000, 0, 200, 1200, now() + interval '10 minutes',
         now() - interval '1 hour', now() - interval '1 hour')
       RETURNING id, created_at, updated_at`,
      [customer.id, customer.email, customer.name],
    );
    const before = rows[0]!;

    // The UPDATE does not mention updated_at: the trigger must set it.
    const updated = await db.query<{
      created_at: Date;
      updated_at: Date;
      now: Date;
    }>(
      `UPDATE orders SET payment_status = 'paid', order_status = 'confirmed', paid_at = now()
       WHERE id = $1 AND payment_status = 'pending'
       RETURNING created_at, updated_at, now() AS now`,
      [before.id],
    );
    expect(updated.rowCount).toBe(1);
    const after = updated.rows[0]!;
    expect(after.created_at).toEqual(before.created_at);
    expect(after.updated_at).toEqual(after.now);
    expect(after.updated_at.getTime()).toBeGreaterThan(before.updated_at.getTime());
  });
});

describe('coupon single use (orders_coupon_live_uq)', () => {
  it('allows one live order per coupon, and frees the coupon when that order expires', async () => {
    const coupon = await withCoupon();
    const first = await insertOrder(coupon);
    await expectConstraint(insertOrder(coupon), 'orders_coupon_live_uq');

    const expired = await db.query(
      `UPDATE orders SET payment_status = 'expired', order_status = 'cancelled', expired_at = now()
       WHERE id = $1 AND payment_status = 'pending'`,
      [first],
    );
    expect(expired.rowCount).toBe(1);
    const second = await insertOrder(coupon);

    // A paid (and later refunded) order keeps the coupon (A-06).
    const paidUpdate = await db.query(
      `UPDATE orders SET payment_status = 'paid', order_status = 'confirmed', paid_at = now()
       WHERE id = $1 AND payment_status = 'pending'`,
      [second],
    );
    expect(paidUpdate.rowCount).toBe(1);
    await expectConstraint(insertOrder(coupon), 'orders_coupon_live_uq');
  });
});

describe('order_items constraints', () => {
  it('accepts a consistent line', async () => {
    const orderId = await insertOrder();
    await expect(insertItem(orderId)).resolves.toBeTruthy();
  });

  it.each<[string, Row, string]>([
    [
      'subtotal is not unit price × quantity',
      { line_subtotal_minor: 999, line_net_minor: 999, line_total_minor: 1199 },
      'order_items_subtotal_calc',
    ],
    [
      'discount exceeds the subtotal',
      {
        line_discount_minor: 1001,
        line_net_minor: -1,
        line_vat_minor: 0,
        line_total_minor: -1,
      },
      'order_items_discount_le',
    ],
    [
      'net is not subtotal − discount',
      { line_net_minor: 900, line_total_minor: 1100 },
      'order_items_net_calc',
    ],
    ['total is not net + VAT', { line_total_minor: 1201 }, 'order_items_total_calc'],
    [
      'quantity is 0',
      {
        quantity: 0,
        line_subtotal_minor: 0,
        line_net_minor: 0,
        line_vat_minor: 0,
        line_total_minor: 0,
      },
      'order_items_quantity_check',
    ],
  ])('rejects a line whose %s', async (_, overrides, constraint) => {
    const orderId = await insertOrder();
    await expectConstraint(insertItem(orderId, overrides), constraint);
  });

  it('rejects the same product twice in one order (lines must be merged first)', async () => {
    const orderId = await insertOrder();
    await insertItem(orderId);
    await expectConstraint(insertItem(orderId), 'order_items_pkey');
  });

  it('rejects an unknown product (foreign key)', async () => {
    const orderId = await insertOrder();
    await expectConstraint(
      insertItem(orderId, { product_id: `tst_${randomUUID()}` }),
      'order_items_product_id_fkey',
    );
  });
});

describe('payment attempts', () => {
  const attempt = (orderId: string, outcome: 'succeeded' | 'failed', extra: Row = {}) => {
    const row: Row = {
      order_id: orderId,
      outcome,
      amount_minor: 1200,
      ...extra,
    };
    const cols = Object.keys(row);
    return db.query(
      `INSERT INTO payment_attempts (${cols.join(', ')}) VALUES (${cols.map((_, i) => `$${i + 1}`).join(', ')})`,
      Object.values(row),
    );
  };

  it('stores at most one successful attempt per order, after any number of failures', async () => {
    const orderId = await insertOrder();
    await attempt(orderId, 'failed', { failure_reason: 'declined' });
    await attempt(orderId, 'failed', { failure_reason: 'declined' });
    await attempt(orderId, 'succeeded');
    await expectConstraint(attempt(orderId, 'succeeded'), 'payment_attempts_one_success_uq');
  });

  it('rejects a failure reason on a successful attempt', async () => {
    const orderId = await insertOrder();
    await expectConstraint(
      attempt(orderId, 'succeeded', { failure_reason: 'x' }),
      'payment_attempts_reason_on_failure',
    );
  });

  it('rejects a repeated idempotency key for the same order', async () => {
    const orderId = await insertOrder();
    const key = randomUUID();
    await attempt(orderId, 'failed', {
      failure_reason: 'declined',
      idempotency_key: key,
    });
    await expectConstraint(
      attempt(orderId, 'failed', {
        failure_reason: 'declined',
        idempotency_key: key,
      }),
      'payment_attempts_idempotency_uq',
    );
  });
});

describe('refunds', () => {
  const request = `INSERT INTO refunds (order_id, amount_minor, idempotency_key) VALUES ($1, 1200, $2) RETURNING id`;

  it('allows one active refund per order, and a new one after a failure', async () => {
    const orderId = await insertOrder(paid);
    const { rows } = await db.query<{ id: string }>(request, [orderId, null]);
    await expectConstraint(db.query(request, [orderId, null]), 'refunds_one_active_uq');

    const failed = await db.query(
      `UPDATE refunds SET status = 'failed', failure_reason = 'declined', processed_at = now()
       WHERE id = $1 AND status = 'requested'`,
      [rows[0]!.id],
    );
    expect(failed.rowCount).toBe(1);
    await expect(db.query(request, [orderId, null])).resolves.toBeTruthy();
  });

  it('rejects a processed refund without processed_at, and processed_at on a requested one', async () => {
    const orderId = await insertOrder(paid);
    const { rows } = await db.query<{ id: string }>(request, [orderId, null]);
    await expectConstraint(
      db.query(`UPDATE refunds SET status = 'succeeded' WHERE id = $1`, [rows[0]!.id]),
      'refunds_processed_at_matches',
    );
    await expectConstraint(
      db.query(`UPDATE refunds SET processed_at = now() WHERE id = $1`, [rows[0]!.id]),
      'refunds_processed_at_matches',
    );
  });

  it('rejects a failure reason on a refund that did not fail', async () => {
    const orderId = await insertOrder(paid);
    await expectConstraint(
      db.query(`INSERT INTO refunds (order_id, amount_minor, failure_reason) VALUES ($1, 1200, 'x')`, [
        orderId,
      ]),
      'refunds_reason_on_failure',
    );
  });

  it('rejects a repeated idempotency key for the same order', async () => {
    const orderId = await insertOrder(paid);
    const key = randomUUID();
    const { rows } = await db.query<{ id: string }>(request, [orderId, key]);
    // Fail the first one so refunds_one_active_uq doesn't fire first.
    await db.query(
      `UPDATE refunds SET status = 'failed', failure_reason = 'declined', processed_at = now()
       WHERE id = $1 AND status = 'requested'`,
      [rows[0]!.id],
    );
    await expectConstraint(db.query(request, [orderId, key]), 'refunds_idempotency_uq');
  });
});

describe('outbox_events', () => {
  const enqueue = `INSERT INTO outbox_events (type, order_id, dedupe_key) VALUES ('order.paid', $1::uuid, 'order.paid:' || $1::text) RETURNING id`;

  it('rejects the same business fact twice (dedupe_key)', async () => {
    const orderId = await insertOrder(paid);
    await db.query(enqueue, [orderId]);
    await expectConstraint(db.query(enqueue, [orderId]), 'outbox_events_dedupe_uq');
  });

  it('sets processed_at exactly when the event is done or dead (004)', async () => {
    const orderId = await insertOrder(paid);
    const { rows } = await db.query<{ id: string }>(enqueue, [orderId]);
    const id = rows[0]!.id;

    await expectConstraint(
      db.query(`UPDATE outbox_events SET status = 'done' WHERE id = $1`, [id]),
      'outbox_events_processed_at_matches',
    );
    await expectConstraint(
      db.query(`UPDATE outbox_events SET processed_at = now() WHERE id = $1`, [id]),
      'outbox_events_processed_at_matches',
    );
    await expect(
      db.query(`UPDATE outbox_events SET status = 'dead', processed_at = now() WHERE id = $1`, [id]),
    ).resolves.toMatchObject({ rowCount: 1 });
  });
});
