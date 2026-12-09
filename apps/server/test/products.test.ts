import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import pino from 'pino';
import supertest from 'supertest';
import type { ProductDto } from '@orders-service/shared';
import { createApp } from '../src/app';
import { createPool } from '../src/db/pool';
import { seed } from '../src/db/seed';

// Integration tests against the real test database. Availability cases use products created here (unique ids),
// so they don't depend on seed stock that later tickets change.
const db = createPool(process.env.DATABASE_URL!);
const api = supertest(createApp({ db, logger: pino({ level: 'silent' }) }));
const tag = randomUUID().slice(0, 8);

interface TestProduct {
  key: string;
  inStock: number;
  allowSellingWhenOutOfStock?: boolean;
  category?: 'furniture' | 'electronics' | null;
  gbp?: number | null;
  eur?: number | null;
  name?: string;
}
const idOf = (key: string) => `tst_${tag}_${key}`;

async function insertProduct(p: TestProduct) {
  await db.query(
    `INSERT INTO products (id, name, short_description, in_stock, allow_selling_when_out_of_stock, category, price_gbp_minor, price_eur_minor)
     VALUES ($1, $2, 'test product', $3, $4, $5, $6, $7)`,
    [
      idOf(p.key),
      p.name ?? `Test ${tag} ${p.key}`,
      p.inStock,
      p.allowSellingWhenOutOfStock ?? false,
      p.category ?? null,
      p.gbp === undefined ? 1000 : p.gbp,
      p.eur === undefined ? 1200 : p.eur,
    ],
  );
}

beforeAll(async () => {
  await seed(db);
  for (const p of [
    { key: 'plenty', inStock: 6 },
    { key: 'low', inStock: 5 },
    { key: 'last', inStock: 1 },
    { key: 'low_backorderable', inStock: 3, allowSellingWhenOutOfStock: true },
    { key: 'backorder', inStock: 0, allowSellingWhenOutOfStock: true },
    { key: 'oversold', inStock: -2, allowSellingWhenOutOfStock: true },
    { key: 'sold_out', inStock: 0 },
    { key: 'negative', inStock: -1 },
    { key: 'gbp_only', inStock: 10, eur: null },
    { key: 'percent', inStock: 10, name: `Test ${tag} 100% cotton` },
  ] satisfies TestProduct[]) {
    await insertProduct(p);
  }
});
afterAll(() => db.end());

const getProduct = async (key: string, currency = 'GBP') => {
  const res = await api.get(`/api/products/${idOf(key)}`).query({ currency });
  expect(res.status).toBe(200);
  return res.body as ProductDto;
};

describe('GET /api/products/:id — availability', () => {
  it.each([
    ['plenty', 'in_stock', undefined, true],
    ['low', 'low_stock', 5, true],
    ['last', 'low_stock', 1, true],
    ['low_backorderable', 'in_stock', undefined, true], // an exact count would mislead: it can still be ordered beyond it
    ['backorder', 'backorder', undefined, true],
    ['oversold', 'backorder', undefined, true],
    ['sold_out', 'out_of_stock', undefined, false],
    ['negative', 'out_of_stock', undefined, false],
  ] as const)('%s → %s', async (key, availability, availableQuantity, purchasable) => {
    const p = await getProduct(key);
    expect(p.availability).toBe(availability);
    expect(p.availableQuantity).toBe(availableQuantity);
    expect(p.purchasable).toBe(purchasable);
  });

  it('never exposes the exact stock outside low_stock', async () => {
    const p = await getProduct('plenty');
    expect(p).not.toHaveProperty('availableQuantity');
    expect(p).not.toHaveProperty('inStock');
  });

  it('returns the price in the requested currency and null when the product is not sold in it', async () => {
    expect(await getProduct('gbp_only', 'GBP')).toMatchObject({
      currency: 'GBP',
      priceMinor: 1000,
      purchasable: true,
    });
    expect(await getProduct('gbp_only', 'EUR')).toMatchObject({
      currency: 'EUR',
      priceMinor: null,
      purchasable: false,
    });
  });

  it('404 PRODUCT_NOT_FOUND for an unknown id', async () => {
    const res = await api.get('/api/products/does_not_exist').query({ currency: 'GBP' });
    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe('PRODUCT_NOT_FOUND');
  });

  it('400 when currency is missing', async () => {
    const res = await api.get(`/api/products/${idOf('plenty')}`);
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION_ERROR');
  });
});

describe('GET /api/products — list', () => {
  const list = async (query: Record<string, string>) => {
    const res = await api.get('/api/products').query(query);
    expect(res.status).toBe(200);
    return res.body as ProductDto[];
  };

  it('returns seed products with prices in the requested currency (GBP vs EUR)', async () => {
    const gbp = await list({ currency: 'GBP' });
    const eur = await list({ currency: 'EUR' });
    const find = (items: ProductDto[], id: string) => items.find((p) => p.id === id);

    expect(find(gbp, 'prd_sofa')).toMatchObject({
      currency: 'GBP',
      priceMinor: 74900,
      category: 'furniture',
    });
    expect(find(eur, 'prd_sofa')).toMatchObject({
      currency: 'EUR',
      priceMinor: 86900,
    });
    // Smart Kettle is GBP-only: visible to EUR customers but not purchasable
    expect(find(gbp, 'prd_kettle')).toMatchObject({
      priceMinor: 7999,
      purchasable: true,
    });
    expect(find(eur, 'prd_kettle')).toMatchObject({
      priceMinor: null,
      purchasable: false,
    });
  });

  it('filters by category, including uncategorised', async () => {
    const furniture = await list({ currency: 'GBP', category: 'furniture' });
    expect(furniture.length).toBeGreaterThan(0);
    expect(furniture.every((p) => p.category === 'furniture')).toBe(true);

    const uncategorised = await list({
      currency: 'GBP',
      category: 'uncategorised',
    });
    expect(uncategorised.map((p) => p.id)).toContain('prd_giftcard_box');
    expect(uncategorised.every((p) => p.category === null)).toBe(true);
  });

  it('searches names case-insensitively', async () => {
    const result = await list({ currency: 'GBP', q: 'SOFA' });
    expect(result.map((p) => p.id)).toContain('prd_sofa');
    expect(result.every((p) => p.name.toLowerCase().includes('sofa'))).toBe(true);
  });

  it('treats % in the search as a literal character, not a wildcard', async () => {
    const result = await list({ currency: 'GBP', q: '%' });
    expect(result.map((p) => p.id)).toEqual([idOf('percent')]);
  });

  it('ignores an empty search', async () => {
    const all = await list({ currency: 'GBP' });
    expect(await list({ currency: 'GBP', q: '  ' })).toHaveLength(all.length);
  });

  it.each([
    ['missing currency', {}],
    ['unsupported currency', { currency: 'USD' }],
    ['lower-case currency', { currency: 'gbp' }],
    ['unknown category', { currency: 'GBP', category: 'toys' }],
  ])('400 VALIDATION_ERROR for %s', async (_name, query) => {
    const res = await api.get('/api/products').query(query);
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION_ERROR');
  });

  it('400 when currency is given twice', async () => {
    const res = await api.get('/api/products?currency=GBP&currency=EUR');
    expect(res.status).toBe(400);
  });
});
