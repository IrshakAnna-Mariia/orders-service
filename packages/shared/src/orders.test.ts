import { describe, expect, it } from 'vitest';
import { createOrderRequestSchema, idempotencyKeySchema, mergeItems, quoteRequestSchema } from './orders';

const base = {
  email: ' Someone@Example.com ',
  items: [{ productId: 'a', quantity: 1 }],
};

describe('mergeItems', () => {
  it('adds up duplicate products and keeps first-seen order', () => {
    expect(
      mergeItems([
        { productId: 'b', quantity: 1 },
        { productId: 'a', quantity: 2 },
        { productId: 'b', quantity: 3 },
      ]),
    ).toEqual([
      { productId: 'b', quantity: 4 },
      { productId: 'a', quantity: 2 },
    ]);
  });
});

describe('quoteRequestSchema', () => {
  it('normalises email, merges items and drops an empty coupon code', () => {
    const parsed = quoteRequestSchema.parse({
      ...base,
      items: [
        { productId: 'a', quantity: 1 },
        { productId: 'a', quantity: 2 },
      ],
      couponCode: '   ',
    });
    expect(parsed).toEqual({
      email: 'someone@example.com',
      items: [{ productId: 'a', quantity: 3 }],
    });
  });

  it.each([
    ['no items', { ...base, items: [] }],
    ['quantity 0', { ...base, items: [{ productId: 'a', quantity: 0 }] }],
    ['quantity 100', { ...base, items: [{ productId: 'a', quantity: 100 }] }],
    ['fractional quantity', { ...base, items: [{ productId: 'a', quantity: 1.5 }] }],
    [
      'quantity above 99 after merging',
      {
        ...base,
        items: [
          { productId: 'a', quantity: 60 },
          { productId: 'a', quantity: 60 },
        ],
      },
    ],
    [
      '51 lines',
      {
        ...base,
        items: Array.from({ length: 51 }, (_, i) => ({
          productId: `p${i}`,
          quantity: 1,
        })),
      },
    ],
    ['malformed email', { ...base, email: 'nope' }],
  ])('rejects %s', (_name, body) => {
    expect(quoteRequestSchema.safeParse(body).success).toBe(false);
  });
});

describe('createOrderRequestSchema', () => {
  it('accepts an expected total in minor units', () => {
    expect(createOrderRequestSchema.parse({ ...base, expectedTotalMinor: 1200 }).expectedTotalMinor).toBe(
      1200,
    );
  });

  it.each([-1, 10.5, '1200'])('rejects expectedTotalMinor %s', (expectedTotalMinor) => {
    expect(createOrderRequestSchema.safeParse({ ...base, expectedTotalMinor }).success).toBe(false);
  });
});

describe('idempotencyKeySchema', () => {
  it.each(['abc', 'e3b0c442-98fc-1c14-9afb-f4c8996fb924', 'x'.repeat(100)])('accepts %s', (key) => {
    expect(idempotencyKeySchema.safeParse(key).success).toBe(true);
  });

  it.each(['', 'has space', 'x'.repeat(101), 'naïve'])('rejects %j', (key) => {
    expect(idempotencyKeySchema.safeParse(key).success).toBe(false);
  });
});
