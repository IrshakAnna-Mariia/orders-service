import {
  calculatePrice,
  checkCouponEligibility,
  vatRateBpsFor,
  type Category,
  type CouponRejection,
  type Currency,
  type DeliveryCountry,
  type OrderItem,
  type PriceCoupon,
  type PriceLine,
} from '@orders-service/shared';
import type { DbClient } from '../db/pool';
import { AppError } from '../lib/errors';

// buildDraft is shared by the quote (T-301) and order creation (T-302): the same rows and the same pure
// composeDraft, so the quote always equals the order. Only the row locks differ (forUpdate).

export interface DraftCustomer {
  id: string;
  name: string;
  email: string;
  deliveryCountry: DeliveryCountry;
  currency: Currency;
}

export interface DraftProductRow {
  id: string;
  name: string;
  category: Category | null;
  in_stock: number;
  allow_selling_when_out_of_stock: boolean;
  price_gbp_minor: number | null;
  price_eur_minor: number | null;
}

export interface DraftCouponRow {
  id: string;
  code: string;
  expired: boolean;
  discount_percentage: number;
  category: Category | null;
  /** Held by a non-expired order. */
  in_use: boolean;
}

export interface DraftRequest {
  /** Already merged and validated by orderItemsSchema. */
  items: OrderItem[];
  couponCode?: string | undefined;
}

export interface DraftLine extends PriceLine {
  productName: string;
  category: Category | null;
  unitPriceMinor: number;
  quantity: number;
}

export interface OrderDraft {
  customer: DraftCustomer;
  vatRateBps: number;
  coupon: {
    id: string;
    code: string;
    discountBps: number;
    category: Category | null;
  } | null;
  lines: DraftLine[];
  subtotalMinor: number;
  discountMinor: number;
  vatMinor: number;
  totalMinor: number;
  /** Product ids that can't be reserved right now (quote → warning, order → 409). */
  shortages: string[];
}

const COUPON_MESSAGES: Record<CouponRejection, string> = {
  COUPON_NOT_FOUND: 'Coupon not found',
  COUPON_EXPIRED: 'This coupon has expired',
  COUPON_INVALID: 'This coupon cannot be used',
  COUPON_ALREADY_USED: 'This coupon has already been used',
  COUPON_NOT_APPLICABLE: 'This coupon does not apply to any product in your cart',
};

export async function findCustomerByEmail(tx: DbClient, email: string): Promise<DraftCustomer | null> {
  // Email already trimmed + lowercased by the zod schema; served by customers_email_lower_uq.
  const { rows } = await tx.query<{
    id: string;
    name: string;
    email: string;
    delivery_country: DeliveryCountry;
    order_currency: Currency;
  }>(`SELECT id, name, email, delivery_country, order_currency FROM customers WHERE lower(email) = $1`, [
    email,
  ]);
  const c = rows[0];
  return c
    ? {
        id: c.id,
        name: c.name,
        email: c.email,
        deliveryCountry: c.delivery_country,
        currency: c.order_currency,
      }
    : null;
}

/**
 * Loads products and the requested coupon, then prices the cart.
 * forUpdate (order creation, inside its transaction): locks products in id order, then the coupon row —
 * the same lock order in every transaction, so concurrent orders can't deadlock.
 */
export async function buildDraft(
  tx: DbClient,
  customer: DraftCustomer,
  request: DraftRequest,
  { forUpdate }: { forUpdate: boolean },
): Promise<OrderDraft> {
  const lock = forUpdate ? ' FOR UPDATE' : '';

  // ORDER BY id + FOR UPDATE: rows are locked in id order (LockRows runs above the Sort).
  const products = await tx.query<DraftProductRow>(
    `SELECT id, name, category, in_stock, allow_selling_when_out_of_stock, price_gbp_minor, price_eur_minor
     FROM products WHERE id = ANY($1::text[]) ORDER BY id${lock}`,
    [request.items.map((i) => i.productId)],
  );

  const coupons: DraftCouponRow[] = [];
  if (request.couponCode !== undefined) {
    // Only this customer's coupons (ownership); served by discount_coupons_customer_code_uq.
    // With forUpdate the row lock is the single-use gate: a concurrent order with the same coupon waits here.
    const found = await tx.query<Omit<DraftCouponRow, 'in_use'>>(
      `SELECT id, code, expired, discount_percentage, category
       FROM discount_coupons WHERE customer_id = $1 AND lower(code) = $2${lock}`,
      [customer.id, request.couponCode.trim().toLowerCase()],
    );
    for (const coupon of found.rows) {
      // Separate statement AFTER the lock: in READ COMMITTED it gets a fresh snapshot, so it sees an order
      // committed by the transaction we waited for. Same predicate as orders_coupon_live_uq (the backstop).
      const held = await tx.query<{ in_use: boolean }>(
        `SELECT EXISTS (SELECT 1 FROM orders WHERE coupon_id = $1 AND payment_status <> 'expired') AS in_use`,
        [coupon.id],
      );
      coupons.push({ ...coupon, in_use: held.rows[0]!.in_use });
    }
  }

  return composeDraft(customer, products.rows, coupons, request);
}

/** Pure: validates the cart against the loaded rows and prices it (integer maths in calculatePrice). */
export function composeDraft(
  customer: DraftCustomer,
  products: DraftProductRow[],
  coupons: DraftCouponRow[],
  request: DraftRequest,
): OrderDraft {
  const byId = new Map(products.map((p) => [p.id, p]));
  const missing = request.items.filter((i) => !byId.has(i.productId)).map((i) => i.productId);
  if (missing.length) {
    throw new AppError('PRODUCT_NOT_FOUND', 422, 'Some products do not exist', {
      productIds: missing,
    });
  }

  const rows = request.items.map((item) => ({
    item,
    product: byId.get(item.productId)!,
  }));
  const priceOf = (p: DraftProductRow) =>
    customer.currency === 'GBP' ? p.price_gbp_minor : p.price_eur_minor;
  const unpriced = rows.filter((r) => priceOf(r.product) === null).map((r) => r.item.productId);
  if (unpriced.length) {
    throw new AppError(
      'PRODUCT_NOT_PRICED_IN_CURRENCY',
      422,
      `Some products are not sold in ${customer.currency}`,
      { productIds: unpriced, currency: customer.currency },
    );
  }

  let coupon: OrderDraft['coupon'] = null;
  let pricingCoupon: PriceCoupon | undefined;
  if (request.couponCode !== undefined) {
    const result = checkCouponEligibility({
      code: request.couponCode,
      coupons: coupons.map((c) => ({
        id: c.id,
        code: c.code,
        expired: c.expired,
        discountPercentage: c.discount_percentage,
        category: c.category,
        inUse: c.in_use,
      })),
      lineCategories: rows.map((r) => r.product.category),
    });
    if (!result.ok) throw new AppError(result.reason, 422, COUPON_MESSAGES[result.reason]);
    coupon = { id: result.couponId, code: result.code, ...result.pricing };
    pricingCoupon = result.pricing;
  }

  const vatRateBps = vatRateBpsFor(customer.deliveryCountry);
  const priced = calculatePrice({
    vatBps: vatRateBps,
    lines: rows.map((r) => ({
      productId: r.item.productId,
      category: r.product.category,
      unitPriceMinor: priceOf(r.product)!,
      quantity: r.item.quantity,
    })),
    coupon: pricingCoupon,
  });

  return {
    customer,
    vatRateBps,
    coupon,
    lines: priced.lines.map((line, i) => {
      const { item, product } = rows[i]!;
      return {
        ...line,
        productName: product.name,
        category: product.category,
        unitPriceMinor: priceOf(product)!,
        quantity: item.quantity,
      };
    }),
    subtotalMinor: priced.subtotalMinor,
    discountMinor: priced.discountMinor,
    vatMinor: priced.vatMinor,
    totalMinor: priced.totalMinor,
    shortages: rows
      .filter((r) => !(r.product.in_stock >= r.item.quantity || r.product.allow_selling_when_out_of_stock))
      .map((r) => r.item.productId),
  };
}
