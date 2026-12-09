import { randomUUID } from 'node:crypto';
import type { Category } from '@orders-service/shared';
import type { Db } from '../../src/db/pool';

// Test fixtures with unique ids: tests never depend on (or change) seed rows, and files sharing the test DB
// can't interfere through stock levels or coupon reservations.

export interface TestCustomer {
  id: string;
  email: string;
  name: string;
}

export async function createCustomer(db: Db, opts: { country?: 'GB' | 'IE' } = {}): Promise<TestCustomer> {
  const id = `tst_${randomUUID()}`;
  const email = `${id}@example.com`;
  const country = opts.country ?? 'GB';
  await db.query(
    `INSERT INTO customers (id, name, email, delivery_country, order_currency) VALUES ($1, 'Test Customer', $2, $3, $4)`,
    [id, email, country, country === 'GB' ? 'GBP' : 'EUR'],
  );
  return { id, email, name: 'Test Customer' };
}

export interface TestProductOptions {
  inStock?: number;
  allowSellingWhenOutOfStock?: boolean;
  category?: Category | null;
  gbp?: number | null;
  eur?: number | null;
  name?: string;
}

export async function createProduct(db: Db, opts: TestProductOptions = {}): Promise<string> {
  const id = `tst_${randomUUID()}`;
  await db.query(
    `INSERT INTO products (id, name, short_description, in_stock, allow_selling_when_out_of_stock, category,
       price_gbp_minor, price_eur_minor)
     VALUES ($1, $2, 'test product', $3, $4, $5, $6, $7)`,
    [
      id,
      opts.name ?? `Test product ${id.slice(4, 12)}`,
      opts.inStock ?? 10,
      opts.allowSellingWhenOutOfStock ?? false,
      opts.category ?? null,
      opts.gbp === undefined ? 1000 : opts.gbp,
      opts.eur === undefined ? 1200 : opts.eur,
    ],
  );
  return id;
}

export async function createCoupon(
  db: Db,
  customerId: string,
  opts: {
    discountPercentage?: number;
    category?: Category | null;
    expired?: boolean;
  } = {},
): Promise<{ id: string; code: string }> {
  const code = `T${randomUUID().slice(0, 8).toUpperCase()}`;
  const { rows } = await db.query<{ id: string }>(
    `INSERT INTO discount_coupons (customer_id, code, expired, discount_percentage, category)
     VALUES ($1, $2, $3, $4, $5) RETURNING id`,
    [customerId, code, opts.expired ?? false, opts.discountPercentage ?? 10, opts.category ?? null],
  );
  return { id: rows[0]!.id, code };
}

export async function stockOf(db: Db, productId: string): Promise<number> {
  const { rows } = await db.query<{ in_stock: number }>(`SELECT in_stock FROM products WHERE id = $1`, [
    productId,
  ]);
  return rows[0]!.in_stock;
}

export async function orderCount(db: Db, customerId?: string): Promise<number> {
  const { rows } = customerId
    ? await db.query<{ n: number }>(`SELECT count(*)::int AS n FROM orders WHERE customer_id = $1`, [
        customerId,
      ])
    : await db.query<{ n: number }>(`SELECT count(*)::int AS n FROM orders`);
  return rows[0]!.n;
}
