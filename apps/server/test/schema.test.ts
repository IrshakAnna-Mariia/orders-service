import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createPool } from "../src/db/pool";
import { seed } from "../src/db/seed";

// Schema-level guarantees from 002_orders.sql, checked against the real test database (never mocked).
// These are backstops: application code must not rely on hitting them, but a bug that slips past it fails here.
const db = createPool(process.env.DATABASE_URL!);
afterAll(() => db.end());

let couponId: string;
beforeAll(async () => {
  await seed(db);
  const { rows } = await db.query<{ id: string }>(
    `SELECT id FROM discount_coupons WHERE customer_id = 'cus_001' AND lower(code) = 'welcome10'`,
  );
  couponId = rows[0]!.id;
});

type Row = Record<string, unknown>;

const pendingOrder: Row = {
  customer_id: "cus_001",
  customer_email: "oliver.smith@example.com",
  customer_name: "Oliver Smith",
  delivery_country: "GB",
  currency: "GBP",
  vat_rate_bps: 2000,
  subtotal_minor: 1000,
  discount_minor: 0,
  vat_minor: 200,
  total_minor: 1200,
};

const withCoupon = (): Row => ({
  coupon_id: couponId,
  coupon_code: "WELCOME10",
  coupon_discount_bps: 1000,
  discount_minor: 100,
  vat_minor: 180,
  total_minor: 1080,
});

/** Inserts an order (expires in 10 min by default); overrides replace or add columns. Returns its id. */
async function insertOrder(overrides: Row = {}): Promise<string> {
  const row = { ...pendingOrder, ...overrides };
  const cols = Object.keys(row);
  const { rows } = await db.query<{ id: string }>(
    `INSERT INTO orders (${cols.join(", ")}, expires_at)
     VALUES (${cols.map((_, i) => `$${i + 1}`).join(", ")}, now() + interval '10 minutes')
     RETURNING id`,
    Object.values(row),
  );
  return rows[0]!.id;
}

const paid: Row = {
  payment_status: "paid",
  order_status: "confirmed",
  paid_at: new Date(),
};

async function expectConstraint(promise: Promise<unknown>, constraint: string) {
  await expect(promise).rejects.toMatchObject({ constraint });
}

describe("orders constraints", () => {
  it("accepts a consistent pending order", async () => {
    await expect(insertOrder()).resolves.toMatch(/^[0-9a-f-]{36}$/);
  });

  it("rejects a payment/order status pair outside the state machine", async () => {
    await expectConstraint(
      insertOrder({ ...paid, order_status: "awaiting_payment" }),
      "orders_status_pair",
    );
  });

  it("rejects a paid order without paid_at", async () => {
    await expectConstraint(
      insertOrder({ ...paid, paid_at: null }),
      "orders_paid_at_matches",
    );
  });

  it("rejects totals that do not reconcile", async () => {
    await expectConstraint(
      insertOrder({ total_minor: 1300 }),
      "orders_total_reconciles",
    );
  });

  it("rejects a discount without a coupon snapshot", async () => {
    await expectConstraint(
      insertOrder({ discount_minor: 100, vat_minor: 180, total_minor: 1080 }),
      "orders_no_discount_wo_coupon",
    );
  });

  it("rejects a half-filled coupon snapshot", async () => {
    await expectConstraint(
      insertOrder({ ...withCoupon(), coupon_id: null }),
      "orders_coupon_snapshot_whole",
    );
  });

  it("rejects a repeated idempotency key for the same customer only", async () => {
    const key = randomUUID();
    await insertOrder({ idempotency_key: key });
    await expectConstraint(
      insertOrder({ idempotency_key: key }),
      "orders_idempotency_uq",
    );
    await expect(
      insertOrder({
        customer_id: "cus_002",
        customer_email: "other@example.com",
        delivery_country: "IE",
        currency: "EUR",
        vat_rate_bps: 2300,
        vat_minor: 230,
        total_minor: 1230,
        idempotency_key: key,
      }),
    ).resolves.toBeTruthy();
  });
});

describe("coupon single use (orders_coupon_live_uq)", () => {
  it("allows one live order per coupon, and frees the coupon when that order expires", async () => {
    const first = await insertOrder(withCoupon());
    await expectConstraint(insertOrder(withCoupon()), "orders_coupon_live_uq");

    await db.query(
      `UPDATE orders SET payment_status = 'expired', order_status = 'cancelled', expired_at = now()
       WHERE id = $1 AND payment_status = 'pending'`,
      [first],
    );
    const second = await insertOrder(withCoupon());

    // A paid (and later refunded) order keeps the coupon (A-06).
    await db.query(
      `UPDATE orders SET payment_status = 'paid', order_status = 'confirmed', paid_at = now() WHERE id = $1`,
      [second],
    );
    await expectConstraint(insertOrder(withCoupon()), "orders_coupon_live_uq");
  });
});

describe("order_items constraints", () => {
  it("rejects a line whose subtotal is not unit price × quantity", async () => {
    const orderId = await insertOrder();
    await expectConstraint(
      db.query(
        `INSERT INTO order_items (order_id, product_id, product_name, product_category, unit_price_minor, quantity,
           line_subtotal_minor, line_discount_minor, line_net_minor, line_vat_minor, line_total_minor)
         VALUES ($1, 'prd_sofa', 'Oslo 3-Seater Sofa', 'furniture', 500, 2, 999, 0, 999, 200, 1199)`,
        [orderId],
      ),
      "order_items_subtotal_calc",
    );
  });
});

describe("payment and refund backstops", () => {
  it("stores at most one successful payment attempt per order", async () => {
    const orderId = await insertOrder();
    const attempt = `INSERT INTO payment_attempts (order_id, outcome, amount_minor) VALUES ($1, 'succeeded', 1200)`;
    await db.query(attempt, [orderId]);
    await expectConstraint(
      db.query(attempt, [orderId]),
      "payment_attempts_one_success_uq",
    );
  });

  it("allows one active refund per order, and a new one after a failure", async () => {
    const orderId = await insertOrder(paid);
    const request = `INSERT INTO refunds (order_id, amount_minor) VALUES ($1, 1200) RETURNING id`;
    const { rows } = await db.query<{ id: string }>(request, [orderId]);
    await expectConstraint(
      db.query(request, [orderId]),
      "refunds_one_active_uq",
    );

    await db.query(
      `UPDATE refunds SET status = 'failed', failure_reason = 'declined', processed_at = now() WHERE id = $1`,
      [rows[0]!.id],
    );
    await expect(db.query(request, [orderId])).resolves.toBeTruthy();
  });
});

describe("outbox_events", () => {
  it("rejects the same business fact twice (dedupe_key)", async () => {
    const orderId = await insertOrder(paid);
    const enqueue = `INSERT INTO outbox_events (type, order_id, dedupe_key) VALUES ('order.paid', $1::uuid, 'order.paid:' || $1::text)`;
    await db.query(enqueue, [orderId]);
    await expectConstraint(
      db.query(enqueue, [orderId]),
      "outbox_events_dedupe_uq",
    );
  });
});
