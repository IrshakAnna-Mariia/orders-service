import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createPool, withTransaction, type Db } from './pool';
import { loadConfig } from '../config';

const SEED_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../seed');

interface SeedCoupon {
  code: string;
  expired: boolean;
  discountPercentage: number;
  category: 'furniture' | 'electronics' | null;
}
interface SeedCustomer {
  id: string;
  name: string;
  email: string;
  deliveryCountry: 'GB' | 'IE';
  orderCurrency: 'GBP' | 'EUR';
  completedOrdersCount: number;
  abandonedOrdersCount: number;
  discountCoupons: SeedCoupon[];
}
interface SeedProduct {
  id: string;
  name: string;
  shortDescription: string;
  inStock: number;
  allowSellingWhenOutOfStock: boolean;
  category: 'furniture' | 'electronics' | null;
  priceList: { gbpMinor?: number; eurMinor?: number };
}

export async function loadSeedFiles() {
  const read = async <T>(file: string) => JSON.parse(await readFile(path.join(SEED_DIR, file), 'utf8')) as T;
  return {
    customers: await read<SeedCustomer[]>('customers.json'),
    products: await read<SeedProduct[]>('products.json'),
  };
}

/** Idempotent seed: upserts customers, coupons and products by id. Does not touch orders. */
export async function seed(db: Db, data?: { customers: SeedCustomer[]; products: SeedProduct[] }) {
  const { customers, products } = data ?? (await loadSeedFiles());
  await withTransaction(db, async (tx) => {
    for (const c of customers) {
      await tx.query(
        `INSERT INTO customers (id, name, email, delivery_country, order_currency, completed_orders_count, abandoned_orders_count)
         VALUES ($1, $2, $3, $4, $5, $6, $7)
         ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name, email = EXCLUDED.email,
           delivery_country = EXCLUDED.delivery_country, order_currency = EXCLUDED.order_currency,
           completed_orders_count = EXCLUDED.completed_orders_count, abandoned_orders_count = EXCLUDED.abandoned_orders_count`,
        [
          c.id,
          c.name,
          c.email.trim().toLowerCase(),
          c.deliveryCountry,
          c.orderCurrency,
          c.completedOrdersCount,
          c.abandonedOrdersCount,
        ],
      );
      for (const coupon of c.discountCoupons) {
        await tx.query(
          `INSERT INTO discount_coupons (customer_id, code, expired, discount_percentage, category)
           VALUES ($1, $2, $3, $4, $5)
           ON CONFLICT (customer_id, lower(code)) DO UPDATE SET expired = EXCLUDED.expired,
             discount_percentage = EXCLUDED.discount_percentage, category = EXCLUDED.category`,
          [c.id, coupon.code, coupon.expired, coupon.discountPercentage, coupon.category],
        );
      }
    }
    for (const p of products) {
      await tx.query(
        `INSERT INTO products (id, name, short_description, in_stock, allow_selling_when_out_of_stock, category, price_gbp_minor, price_eur_minor)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
         ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name, short_description = EXCLUDED.short_description,
           in_stock = EXCLUDED.in_stock, allow_selling_when_out_of_stock = EXCLUDED.allow_selling_when_out_of_stock,
           category = EXCLUDED.category, price_gbp_minor = EXCLUDED.price_gbp_minor, price_eur_minor = EXCLUDED.price_eur_minor`,
        [
          p.id,
          p.name,
          p.shortDescription,
          p.inStock,
          p.allowSellingWhenOutOfStock,
          p.category,
          p.priceList.gbpMinor ?? null,
          p.priceList.eurMinor ?? null,
        ],
      );
    }
  });
  return { customers: customers.length, products: products.length };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const db = createPool(loadConfig().DATABASE_URL);
  seed(db)
    .then((r) => console.log(`seeded ${r.customers} customers, ${r.products} products`))
    .catch((e) => {
      console.error(e);
      process.exitCode = 1;
    })
    .finally(() => db.end());
}
