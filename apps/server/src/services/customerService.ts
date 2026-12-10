import {
  BPS_100,
  percentToBps,
  vatRateBpsFor,
  type Category,
  type CouponDto,
  type CouponUnusableReason,
  type Currency,
  type CustomerDto,
  type DeliveryCountry,
} from '@orders-service/shared';
import type { Db } from '../db/pool';

interface CustomerRow {
  id: string;
  name: string;
  email: string;
  delivery_country: DeliveryCountry;
  order_currency: Currency;
}

interface CouponRow {
  code: string;
  expired: boolean;
  discount_percentage: number;
  category: Category | null;
  /** payment_status of the non-expired order holding the coupon, if any. */
  holder_status: string | null;
}

/** Same precedence as checkCouponEligibility: expired → invalid → in use (reserved / already used). */
function unusableReason(c: CouponRow): CouponUnusableReason | undefined {
  if (c.expired) return 'expired';
  const bps = percentToBps(c.discount_percentage);
  if (bps === null || bps < 1 || bps > BPS_100) return 'invalid';
  if (c.holder_status === 'pending') return 'reserved';
  if (c.holder_status !== null) return 'already_used';
  return undefined;
}

function toCouponDto(c: CouponRow): CouponDto {
  const reason = unusableReason(c);
  return {
    code: c.code,
    discountPercentage: c.discount_percentage,
    category: c.category,
    usable: reason === undefined,
    ...(reason ? { reason } : {}),
  };
}

/** Customer id only (orders list); @param email already normalised by customerLookupSchema. */
export async function findCustomerIdByEmail(db: Db, email: string): Promise<string | null> {
  const { rows } = await db.query<{ id: string }>(`SELECT id FROM customers WHERE lower(email) = $1`, [
    email,
  ]);
  return rows[0]?.id ?? null;
}

/** @param email already normalised (trimmed, lowercased) by customerLookupSchema. */
export async function lookupCustomer(db: Db, email: string): Promise<CustomerDto | null> {
  // lower(email) is served by the unique index customers_email_lower_uq.
  const { rows } = await db.query<CustomerRow>(
    `SELECT id, name, email, delivery_country, order_currency FROM customers WHERE lower(email) = $1`,
    [email],
  );
  const customer = rows[0];
  if (!customer) return null;

  // The holding order is the coupon's single non-expired order (same predicate as orders_coupon_live_uq).
  const coupons = await db.query<CouponRow>(
    `SELECT dc.code, dc.expired, dc.discount_percentage, dc.category, o.payment_status AS holder_status
     FROM discount_coupons dc
     LEFT JOIN orders o ON o.coupon_id = dc.id AND o.payment_status <> 'expired'
     WHERE dc.customer_id = $1
     ORDER BY dc.code`,
    [customer.id],
  );

  return {
    id: customer.id,
    name: customer.name,
    email: customer.email,
    deliveryCountry: customer.delivery_country,
    orderCurrency: customer.order_currency,
    vatRateBps: vatRateBpsFor(customer.delivery_country),
    coupons: coupons.rows.map(toCouponDto),
  };
}
