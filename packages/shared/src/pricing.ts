import type { Category, DeliveryCountry, Minor } from "./index";

/**
 * Pricing engine — pure functions, integer minor units only (see skill money-and-pricing, ASSUMPTIONS A-03/A-04).
 * Per line: subtotal = unit × qty → discount (eligible lines only) → net → VAT on net → total.
 * Order totals are sums of the line fields, so they always reconcile with the lines.
 * Rates are basis points (1 bps = 0.01%): 20% VAT = 2000, a 12.5% coupon = 1250.
 * No floats, no toFixed: rounding uses BigInt integer division.
 */

/** 100% in basis points. */
export const BPS_100 = 10_000;

/** Standard VAT rate per delivery country, in basis points (A-03). */
export const VAT_RATE_BPS: Readonly<Record<DeliveryCountry, number>> = {
  GB: 2000,
  IE: 2300,
};

export interface PriceLineInput {
  productId: string;
  category: Category | null;
  /** Net unit price (excl. VAT) in the order currency. */
  unitPriceMinor: Minor;
  quantity: number;
}

/** An already-eligible coupon (eligibility is checked elsewhere). `category: null` applies to every line. */
export interface PriceCoupon {
  discountBps: number;
  category: Category | null;
}

export interface PriceInput {
  vatBps: number;
  lines: PriceLineInput[];
  coupon?: PriceCoupon;
}

export interface PriceLine {
  productId: string;
  subtotalMinor: Minor;
  discountMinor: Minor;
  netMinor: Minor;
  vatMinor: Minor;
  totalMinor: Minor;
}

export interface PriceResult {
  /** Same order as the input lines. */
  lines: PriceLine[];
  subtotalMinor: Minor;
  discountMinor: Minor;
  vatMinor: Minor;
  totalMinor: Minor;
}

const MAX_SAFE = BigInt(Number.MAX_SAFE_INTEGER);

function assertInt(
  name: string,
  value: number,
  min: number,
  max = Number.MAX_SAFE_INTEGER,
): void {
  if (!Number.isSafeInteger(value) || value < min || value > max) {
    throw new RangeError(
      `${name} must be an integer in [${min}, ${max}], got ${value}`,
    );
  }
}

function assertSafe(name: string, value: number): number {
  if (!Number.isSafeInteger(value))
    throw new RangeError(`${name} exceeds the safe integer range`);
  return value;
}

/**
 * a × b / c rounded half-up, for non-negative integers (c > 0): floor((2ab + c) / 2c).
 * BigInt keeps the intermediate 2ab exact far beyond 2^53; only the result must be a safe integer.
 */
export function roundHalfUpDiv(a: number, b: number, c: number): number {
  assertInt("a", a, 0);
  assertInt("b", b, 0);
  assertInt("c", c, 1);
  const result = (2n * BigInt(a) * BigInt(b) + BigInt(c)) / (2n * BigInt(c));
  if (result > MAX_SAFE)
    throw new RangeError(
      "roundHalfUpDiv result exceeds the safe integer range",
    );
  return Number(result);
}

/** Standard VAT rate for the order's delivery country, in basis points. */
export function vatRateBpsFor(country: DeliveryCountry): number {
  if (!Object.hasOwn(VAT_RATE_BPS, country))
    throw new RangeError(`No VAT rate for delivery country "${country}"`);
  return VAT_RATE_BPS[country];
}

function priceLine(
  line: PriceLineInput,
  vatBps: number,
  coupon: PriceCoupon | undefined,
): PriceLine {
  assertInt(`quantity of ${line.productId}`, line.quantity, 1);
  assertInt(`unitPriceMinor of ${line.productId}`, line.unitPriceMinor, 0);

  const subtotalMinor = assertSafe(
    `subtotal of ${line.productId}`,
    line.unitPriceMinor * line.quantity,
  );
  const eligible =
    coupon !== undefined &&
    (coupon.category === null || coupon.category === line.category);
  const discountMinor = eligible
    ? roundHalfUpDiv(subtotalMinor, coupon.discountBps, BPS_100)
    : 0;
  const netMinor = subtotalMinor - discountMinor; // discount ≤ subtotal because discountBps ≤ 100%
  const vatMinor = roundHalfUpDiv(netMinor, vatBps, BPS_100); // VAT on the discounted net (A-04)
  const totalMinor = assertSafe(
    `total of ${line.productId}`,
    netMinor + vatMinor,
  );

  return {
    productId: line.productId,
    subtotalMinor,
    discountMinor,
    netMinor,
    vatMinor,
    totalMinor,
  };
}

function sum(
  lines: PriceLine[],
  key: keyof Omit<PriceLine, "productId">,
): Minor {
  return lines.reduce((acc, l) => assertSafe(`order ${key}`, acc + l[key]), 0);
}

/**
 * Prices a cart. Inputs are trusted values (validated by zod and loaded from the DB); invalid ones throw RangeError.
 * Coupon eligibility (ownership, expiry, single use, at least one matching line) is the caller's job.
 */
export function calculatePrice(input: PriceInput): PriceResult {
  const { lines, vatBps, coupon } = input;
  if (lines.length === 0) throw new RangeError("lines must not be empty");
  assertInt("vatBps", vatBps, 0, BPS_100);
  if (coupon) assertInt("coupon.discountBps", coupon.discountBps, 1, BPS_100);

  const priced = lines.map((line) => priceLine(line, vatBps, coupon));
  return {
    lines: priced,
    subtotalMinor: sum(priced, "subtotalMinor"),
    discountMinor: sum(priced, "discountMinor"),
    vatMinor: sum(priced, "vatMinor"),
    totalMinor: sum(priced, "totalMinor"),
  };
}
