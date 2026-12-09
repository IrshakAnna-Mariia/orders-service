import { z } from 'zod';
import type { Category, Currency, DeliveryCountry, Minor } from './domain';
import { customerLookupSchema } from './customers';

/** Sanity limits (A-16). */
export const MAX_ORDER_LINES = 50;
export const MAX_LINE_QUANTITY = 99;

export interface OrderItem {
  productId: string;
  quantity: number;
}

/** Merges duplicate products (first occurrence keeps its position), summing quantities (T-201 Q7). */
export function mergeItems(items: OrderItem[]): OrderItem[] {
  const merged = new Map<string, number>();
  for (const { productId, quantity } of items) merged.set(productId, (merged.get(productId) ?? 0) + quantity);
  return [...merged].map(([productId, quantity]) => ({ productId, quantity }));
}

const orderItemSchema = z.object({
  productId: z.string().trim().min(1).max(100),
  quantity: z.number().int().min(1).max(MAX_LINE_QUANTITY),
});

export const orderItemsSchema = z
  .array(orderItemSchema)
  .min(1)
  .max(MAX_ORDER_LINES)
  .transform(mergeItems)
  .refine((items) => items.every((i) => i.quantity <= MAX_LINE_QUANTITY), {
    message: `Quantity per product must not exceed ${MAX_LINE_QUANTITY} (duplicate lines are added up)`,
  });

/** Optional; an empty string means "no coupon". Matched case-insensitively on the server. */
const couponCodeSchema = z
  .string()
  .trim()
  .max(50)
  .optional()
  .transform((v) => v || undefined);

/** POST /api/orders/quote — price breakdown before placing the order; no side effects. */
export const quoteRequestSchema = z.object({
  email: customerLookupSchema.shape.email,
  items: orderItemsSchema,
  couponCode: couponCodeSchema,
});
export type QuoteRequest = z.infer<typeof quoteRequestSchema>;

/** POST /api/orders */
export const createOrderRequestSchema = quoteRequestSchema.extend({
  /** Total the customer saw on the review screen; a different server total → 409 PRICE_CHANGED. */
  expectedTotalMinor: z.number().int().min(0).optional(),
});
export type CreateOrderRequest = z.infer<typeof createOrderRequestSchema>;

/** `Idempotency-Key` header: printable ASCII, no spaces. */
export const idempotencyKeySchema = z
  .string()
  .min(1)
  .max(100)
  .regex(/^[\x21-\x7E]+$/, 'Idempotency-Key must be printable ASCII without spaces');

export const PAYMENT_STATUSES = ['pending', 'paid', 'expired', 'refund_pending', 'refunded'] as const;
export type PaymentStatus = (typeof PAYMENT_STATUSES)[number];
export const ORDER_STATUSES = ['awaiting_payment', 'confirmed', 'cancelled', 'refunded'] as const;
export type OrderStatus = (typeof ORDER_STATUSES)[number];

export interface OrderLineDto {
  productId: string;
  productName: string;
  category: Category | null;
  unitPriceMinor: Minor;
  quantity: number;
  subtotalMinor: Minor;
  discountMinor: Minor;
  netMinor: Minor;
  vatMinor: Minor;
  totalMinor: Minor;
}

export interface AppliedCouponDto {
  code: string;
  /** 1250 = 12.5% */
  discountBps: number;
  category: Category | null;
}

export interface QuoteWarning {
  code: 'INSUFFICIENT_STOCK';
  productId: string;
}

export interface QuoteDto {
  currency: Currency;
  deliveryCountry: DeliveryCountry;
  vatRateBps: number;
  coupon: AppliedCouponDto | null;
  lines: OrderLineDto[];
  subtotalMinor: Minor;
  discountMinor: Minor;
  vatMinor: Minor;
  totalMinor: Minor;
  /** Placing the order would fail for these lines (the quote itself still shows totals). */
  warnings: QuoteWarning[];
}

export interface OrderDto {
  id: string;
  paymentStatus: PaymentStatus;
  orderStatus: OrderStatus;
  customer: { name: string; email: string };
  deliveryCountry: DeliveryCountry;
  currency: Currency;
  vatRateBps: number;
  coupon: AppliedCouponDto | null;
  lines: OrderLineDto[];
  subtotalMinor: Minor;
  discountMinor: Minor;
  vatMinor: Minor;
  totalMinor: Minor;
  /** ISO 8601, DB clock */
  createdAt: string;
  /** ISO 8601, DB clock: createdAt + PAYMENT_TTL_SECONDS */
  expiresAt: string;
}
