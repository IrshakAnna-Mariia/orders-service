import { z } from 'zod';
import type { Category, Currency, DeliveryCountry } from './domain';

/** POST /api/customers/lookup — POST keeps the email out of URLs and access logs. Normalised: trim + lowercase (A-01). */
export const customerLookupSchema = z.object({
  email: z.string().trim().toLowerCase().email().max(254),
});
export type CustomerLookupRequest = z.infer<typeof customerLookupSchema>;

/**
 * Why a coupon can't be applied right now (independent of the cart):
 * expired · invalid (bad percentage data) · reserved (held by a pending order, may come back on expiry) ·
 * already_used (held by a paid / refunded order).
 */
export const COUPON_UNUSABLE_REASONS = ['expired', 'invalid', 'reserved', 'already_used'] as const;
export type CouponUnusableReason = (typeof COUPON_UNUSABLE_REASONS)[number];

export interface CouponDto {
  code: string;
  /** For display only (e.g. 12.5); pricing uses basis points on the server. */
  discountPercentage: number;
  /** null = applies to every product. */
  category: Category | null;
  usable: boolean;
  reason?: CouponUnusableReason;
}

export interface CustomerDto {
  id: string;
  name: string;
  email: string;
  deliveryCountry: DeliveryCountry;
  orderCurrency: Currency;
  /** Standard VAT rate for the delivery country, in basis points (2000 = 20%). */
  vatRateBps: number;
  coupons: CouponDto[];
}

/** GET /api/demo/customers (dev only): quick-pick list on the identify screen, so reviewers needn't open seed files. */
export interface DemoCustomerDto {
  name: string;
  email: string;
  deliveryCountry: DeliveryCountry;
  orderCurrency: Currency;
}
