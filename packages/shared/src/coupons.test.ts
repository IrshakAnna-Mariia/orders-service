import { describe, expect, it } from 'vitest';
import type { Category } from './index';
import {
  checkCouponEligibility,
  percentToBps,
  type CouponEligibility,
  type CouponEligibilityInput,
  type CustomerCoupon,
} from './coupons';

// Rules: ASSUMPTIONS A-05/A-06, skill money-and-pricing "Coupon eligibility". Fixtures mirror apps/server/seed/customers.json.

const coupon = (
  code: string,
  discountPercentage: number,
  category: Category | null,
  overrides: Partial<CustomerCoupon> = {},
): CustomerCoupon => ({
  id: `cpn_${code.toLowerCase()}`,
  code,
  expired: false,
  discountPercentage,
  category,
  inUse: false,
  ...overrides,
});

const WELCOME10 = coupon('WELCOME10', 10, null);
const SOFA20 = coupon('SOFA20', 20, 'furniture');
const OLD15 = coupon('OLD15', 15, null, { expired: true });
const TECH15 = coupon('TECH15', 15, 'electronics');
const FREEBIE = coupon('FREEBIE', 100, null);
const HALF12 = coupon('HALF12', 12.5, null);

/** cus_001 (Oliver Smith) owns WELCOME10, SOFA20 and the expired OLD15. */
const cus001 = [WELCOME10, SOFA20, OLD15];

const MIXED: (Category | null)[] = ['furniture', 'electronics', null];
const ELECTRONICS_ONLY: (Category | null)[] = ['electronics', 'electronics'];
const UNCATEGORISED_ONLY: (Category | null)[] = [null];

const accepted = (c: CustomerCoupon, discountBps: number): CouponEligibility => ({
  ok: true,
  couponId: c.id,
  code: c.code,
  pricing: { discountBps, category: c.category },
});
const rejected = (reason: Extract<CouponEligibility, { ok: false }>['reason']): CouponEligibility => ({
  ok: false,
  reason,
});

const cases: [string, CouponEligibilityInput, CouponEligibility][] = [
  // ---- accepted
  [
    'null-category coupon on a mixed cart',
    { code: 'WELCOME10', coupons: cus001, lineCategories: MIXED },
    accepted(WELCOME10, 1000),
  ],
  [
    'category coupon with one matching line',
    { code: 'SOFA20', coupons: cus001, lineCategories: MIXED },
    accepted(SOFA20, 2000),
  ],
  [
    'electronics coupon on an electronics cart',
    { code: 'TECH15', coupons: [TECH15], lineCategories: ELECTRONICS_ONLY },
    accepted(TECH15, 1500),
  ],
  [
    '12.5% coupon converts to 1250 bps',
    { code: 'HALF12', coupons: [HALF12], lineCategories: MIXED },
    accepted(HALF12, 1250),
  ],
  [
    '100% coupon converts to 10000 bps',
    { code: 'FREEBIE', coupons: [FREEBIE], lineCategories: MIXED },
    accepted(FREEBIE, 10000),
  ],
  [
    'null-category coupon on an uncategorised-only cart',
    { code: 'WELCOME10', coupons: cus001, lineCategories: UNCATEGORISED_ONLY },
    accepted(WELCOME10, 1000),
  ],
  [
    'code matched case-insensitively',
    { code: 'welcome10', coupons: cus001, lineCategories: MIXED },
    accepted(WELCOME10, 1000),
  ],
  [
    'code trimmed before matching',
    { code: '  Sofa20 \t', coupons: cus001, lineCategories: MIXED },
    accepted(SOFA20, 2000),
  ],

  // ---- COUPON_NOT_FOUND (ownership: only this customer's coupons are passed in)
  ['empty code', { code: '', coupons: cus001, lineCategories: MIXED }, rejected('COUPON_NOT_FOUND')],
  [
    'whitespace-only code',
    { code: '   ', coupons: cus001, lineCategories: MIXED },
    rejected('COUPON_NOT_FOUND'),
  ],
  ['typo', { code: 'WELCOME1', coupons: cus001, lineCategories: MIXED }, rejected('COUPON_NOT_FOUND')],
  [
    "another customer's code (HALF12 belongs to cus_004)",
    { code: 'HALF12', coupons: cus001, lineCategories: MIXED },
    rejected('COUPON_NOT_FOUND'),
  ],
  [
    'customer has no coupons',
    { code: 'WELCOME10', coupons: [], lineCategories: MIXED },
    rejected('COUPON_NOT_FOUND'),
  ],

  // ---- COUPON_EXPIRED
  [
    'expired coupon (OLD15)',
    { code: 'OLD15', coupons: cus001, lineCategories: MIXED },
    rejected('COUPON_EXPIRED'),
  ],

  // ---- COUPON_INVALID (bad data: percentage must be 0 < p <= 100 with at most 2 decimals)
  [
    '0%',
    { code: 'ZERO', coupons: [coupon('ZERO', 0, null)], lineCategories: MIXED },
    rejected('COUPON_INVALID'),
  ],
  [
    'negative %',
    { code: 'NEG', coupons: [coupon('NEG', -5, null)], lineCategories: MIXED },
    rejected('COUPON_INVALID'),
  ],
  [
    'above 100%',
    {
      code: 'BIG',
      coupons: [coupon('BIG', 100.5, null)],
      lineCategories: MIXED,
    },
    rejected('COUPON_INVALID'),
  ],
  [
    'more than 2 decimals',
    {
      code: 'ODD',
      coupons: [coupon('ODD', 12.555, null)],
      lineCategories: MIXED,
    },
    rejected('COUPON_INVALID'),
  ],
  [
    'NaN %',
    {
      code: 'NAN',
      coupons: [coupon('NAN', Number.NaN, null)],
      lineCategories: MIXED,
    },
    rejected('COUPON_INVALID'),
  ],

  // ---- COUPON_ALREADY_USED (held by a non-expired order)
  [
    'coupon in use by another order',
    {
      code: 'WELCOME10',
      coupons: [{ ...WELCOME10, inUse: true }],
      lineCategories: MIXED,
    },
    rejected('COUPON_ALREADY_USED'),
  ],

  // ---- COUPON_NOT_APPLICABLE
  [
    'furniture coupon on an electronics-only cart',
    { code: 'SOFA20', coupons: cus001, lineCategories: ELECTRONICS_ONLY },
    rejected('COUPON_NOT_APPLICABLE'),
  ],
  [
    'category coupon on an uncategorised-only cart',
    { code: 'SOFA20', coupons: cus001, lineCategories: UNCATEGORISED_ONLY },
    rejected('COUPON_NOT_APPLICABLE'),
  ],
  [
    'empty cart',
    { code: 'WELCOME10', coupons: cus001, lineCategories: [] },
    rejected('COUPON_NOT_APPLICABLE'),
  ],

  // ---- precedence when several rules fail: not found → expired → invalid → already used → not applicable
  [
    'expired AND in use → EXPIRED',
    {
      code: 'OLD15',
      coupons: [{ ...OLD15, inUse: true }],
      lineCategories: MIXED,
    },
    rejected('COUPON_EXPIRED'),
  ],
  [
    'expired AND not applicable → EXPIRED',
    {
      code: 'X',
      coupons: [coupon('X', 10, 'furniture', { expired: true })],
      lineCategories: ELECTRONICS_ONLY,
    },
    rejected('COUPON_EXPIRED'),
  ],
  [
    'expired AND invalid % → EXPIRED',
    {
      code: 'X',
      coupons: [coupon('X', 0, null, { expired: true })],
      lineCategories: MIXED,
    },
    rejected('COUPON_EXPIRED'),
  ],
  [
    'invalid % AND in use → INVALID',
    {
      code: 'X',
      coupons: [coupon('X', 150, null, { inUse: true })],
      lineCategories: MIXED,
    },
    rejected('COUPON_INVALID'),
  ],
  [
    'in use AND not applicable → ALREADY_USED',
    {
      code: 'SOFA20',
      coupons: [{ ...SOFA20, inUse: true }],
      lineCategories: ELECTRONICS_ONLY,
    },
    rejected('COUPON_ALREADY_USED'),
  ],
];

describe('checkCouponEligibility', () => {
  it.each(cases)('%s', (_name, input, expected) => {
    expect(checkCouponEligibility(input)).toEqual(expected);
  });

  it('every rejection reason is distinct and covered above', () => {
    const reasons = new Set(cases.map(([, , r]) => (r.ok ? null : r.reason)).filter(Boolean));
    expect([...reasons].sort()).toEqual([
      'COUPON_ALREADY_USED',
      'COUPON_EXPIRED',
      'COUPON_INVALID',
      'COUPON_NOT_APPLICABLE',
      'COUPON_NOT_FOUND',
    ]);
  });

  it('is pure: frozen input, same result on repeat calls', () => {
    const input: CouponEligibilityInput = Object.freeze({
      code: 'SOFA20',
      coupons: Object.freeze(cus001.map((c) => Object.freeze({ ...c }))) as CustomerCoupon[],
      lineCategories: Object.freeze([...MIXED]) as (Category | null)[],
    });
    expect(checkCouponEligibility(input)).toEqual(checkCouponEligibility(input));
  });
});

describe('percentToBps (no float maths: reads the decimal digits)', () => {
  it.each([
    [10, 1000],
    [12.5, 1250],
    [0.07, 7],
    [33.33, 3333],
    [100, 10000],
    [0, 0],
    [100.5, 10050], // conversion only; the range check happens in checkCouponEligibility
    [100.01, 10001], // just over 100%: converted exactly; rejected later as invalid
    [-0, 0], // String(-0) is '0'
  ])('%d%% → %i bps', (pct, bps) => {
    expect(percentToBps(pct)).toBe(bps);
  });

  it.each([12.555, 1e-7, 1e21, -5, Number.NaN, Number.POSITIVE_INFINITY, 0.1 + 0.2, 1e20])(
    '%d → null',
    (pct) => {
      expect(percentToBps(pct)).toBeNull();
    },
  );
});
