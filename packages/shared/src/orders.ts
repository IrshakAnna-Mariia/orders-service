import { z } from 'zod';
import type { Category, Currency, DeliveryCountry, Minor } from './domain';
import { customerLookupSchema } from './customers';
import type { PaymentAttemptDto } from './payments';
import type { RefundDto } from './refunds';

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

/** What the customer can do with an order right now; the UI renders buttons from this list only. */
export type OrderAction = 'pay' | 'refund';

/** Outbox delivery state of a notification about this order (e.g. the confirmation email). */
export interface NotificationDto {
  type: string;
  status: 'pending' | 'processing' | 'done' | 'dead';
  attempts: number;
  /** ISO 8601, DB clock: when the event was written (same transaction as the change that caused it). */
  createdAt: string;
  /** ISO 8601, DB clock: when it was delivered (done) or given up on (dead); null while pending/processing. */
  processedAt: string | null;
}

/**
 * Status as the customer should see it: a pending order past its deadline is already expired, even if the
 * sweeper hasn't materialised that yet (payment is rejected by the same `expires_at > now()` guard).
 * `lapsed` = `expires_at <= now()` evaluated by the database clock.
 */
export function effectiveStatus(
  paymentStatus: PaymentStatus,
  orderStatus: OrderStatus,
  lapsed: boolean,
): { paymentStatus: PaymentStatus; orderStatus: OrderStatus } {
  return paymentStatus === 'pending' && lapsed
    ? { paymentStatus: 'expired', orderStatus: 'cancelled' }
    : { paymentStatus, orderStatus };
}

/** Actions allowed by the state machine for an (effective) payment status. */
export function availableActions(effectivePaymentStatus: PaymentStatus): OrderAction[] {
  switch (effectivePaymentStatus) {
    case 'pending':
      return ['pay'];
    case 'paid':
      return ['refund'];
    default:
      return [];
  }
}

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
  /** ISO 8601, DB clock; null until paid */
  paidAt: string | null;
  /** ISO 8601, DB clock; null until refunded */
  refundedAt: string | null;
  /** Stored status with the deadline applied (see effectiveStatus): what the UI shows. */
  effectivePaymentStatus: PaymentStatus;
  effectiveOrderStatus: OrderStatus;
  availableActions: OrderAction[];
  /** Oldest first. */
  paymentAttempts: PaymentAttemptDto[];
  /** Oldest first; e.g. order.paid → confirmation email (T-601). */
  notifications: NotificationDto[];
  /** Oldest first: failed (declined) refunds stay listed, a new request is allowed after one. */
  refunds: RefundDto[];
  /** ISO 8601, DB clock at read time: lets the UI count down to `expiresAt` without trusting the browser clock. */
  serverTime: string;
}

/** Opaque keyset cursor for the orders list ("<created_at µs>_<id>"). */
export const orderCursorSchema = z.string().regex(/^\d{1,19}_[0-9a-f-]{36}$/, 'Invalid cursor');

export const ORDER_LIST_DEFAULT_LIMIT = 20;
export const ORDER_LIST_MAX_LIMIT = 50;

/**
 * POST /api/orders/search — the customer's orders, newest first (A-14). POST, not GET ?email=, so the email stays
 * out of URLs and access logs (A-20), like customer lookup.
 */
export const orderSearchRequestSchema = z.object({
  email: customerLookupSchema.shape.email,
  cursor: orderCursorSchema.optional(),
  limit: z.number().int().min(1).max(ORDER_LIST_MAX_LIMIT).default(ORDER_LIST_DEFAULT_LIMIT),
});
export type OrderSearchRequest = z.input<typeof orderSearchRequestSchema>;

export interface OrderSummaryDto {
  id: string;
  /** ISO 8601, DB clock */
  createdAt: string;
  /** ISO 8601, DB clock */
  expiresAt: string;
  /** Total quantity across lines. */
  itemsCount: number;
  currency: Currency;
  totalMinor: Minor;
  effectivePaymentStatus: PaymentStatus;
  effectiveOrderStatus: OrderStatus;
}

export interface OrderListDto {
  items: OrderSummaryDto[];
  /** Pass back as `cursor` for the next page; null on the last page. */
  nextCursor: string | null;
}
