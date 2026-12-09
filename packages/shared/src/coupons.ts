import type { Category } from "./index";
import { BPS_100, type PriceCoupon } from "./pricing";

/**
 * Coupon eligibility — pure function (ASSUMPTIONS A-05/A-06, skill money-and-pricing).
 * Single use is enforced in the DB (orders_coupon_live_uq): `inUse` here is a hint for a clear error message;
 * a race between this check and the INSERT is decided by the unique index (→ COUPON_ALREADY_USED in T-302).
 */

/** One of the ordering customer's coupons, as loaded from the DB. */
export interface CustomerCoupon {
  id: string;
  code: string;
  expired: boolean;
  /** As stored, e.g. 12.5 (numeric(5,2)). */
  discountPercentage: number;
  /** null = applies to every line, including uncategorised products. */
  category: Category | null;
  /** Held by a non-expired order (pending, paid, refund_pending or refunded). */
  inUse: boolean;
}

export type CouponRejection =
  | "COUPON_NOT_FOUND"
  | "COUPON_EXPIRED"
  | "COUPON_INVALID"
  | "COUPON_ALREADY_USED"
  | "COUPON_NOT_APPLICABLE";

export type CouponEligibility =
  | { ok: true; couponId: string; code: string; pricing: PriceCoupon }
  | { ok: false; reason: CouponRejection };

export interface CouponEligibilityInput {
  /** As typed by the customer. */
  code: string;
  /** ONLY the ordering customer's coupons — this is how ownership is enforced. */
  coupons: CustomerCoupon[];
  /** Category of every cart line (null = uncategorised). */
  lineCategories: (Category | null)[];
}

const PERCENT = /^(\d+)(?:\.(\d{1,2}))?$/;

/**
 * Percentage → basis points without float maths: reads the decimal digits (12.5 → "12.5" → 12 × 100 + 50 = 1250).
 * Returns null for anything that is not a non-negative number with at most 2 decimals (e.g. 12.555, NaN, 1e-7).
 * Range (0 < p ≤ 100) is checked by the caller.
 */
export function percentToBps(pct: number): number | null {
  if (!Number.isFinite(pct)) return null;
  const match = PERCENT.exec(String(pct));
  if (!match) return null;
  const bps = Number(match[1]) * 100 + Number((match[2] ?? "").padEnd(2, "0"));
  return Number.isSafeInteger(bps) ? bps : null;
}

const normalise = (code: string) => code.trim().toLowerCase();

/**
 * Checks the requested coupon code against the customer's coupons and the cart.
 * When several rules fail, the most basic reason wins: not found → expired → invalid → already used → not applicable.
 */
export function checkCouponEligibility({
  code,
  coupons,
  lineCategories,
}: CouponEligibilityInput): CouponEligibility {
  const wanted = normalise(code);
  const coupon = wanted
    ? coupons.find((c) => normalise(c.code) === wanted)
    : undefined;
  if (!coupon) return { ok: false, reason: "COUPON_NOT_FOUND" };
  if (coupon.expired) return { ok: false, reason: "COUPON_EXPIRED" };

  const discountBps = percentToBps(coupon.discountPercentage);
  if (discountBps === null || discountBps < 1 || discountBps > BPS_100)
    return { ok: false, reason: "COUPON_INVALID" };

  if (coupon.inUse) return { ok: false, reason: "COUPON_ALREADY_USED" };

  const applies = lineCategories.some(
    (category) => coupon.category === null || category === coupon.category,
  );
  if (!applies) return { ok: false, reason: "COUPON_NOT_APPLICABLE" };

  return {
    ok: true,
    couponId: coupon.id,
    code: coupon.code,
    pricing: { discountBps, category: coupon.category },
  };
}
