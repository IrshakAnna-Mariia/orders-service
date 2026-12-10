import {
  availableActions,
  effectiveStatus,
  type Category,
  type Currency,
  type DeliveryCountry,
  type NotificationDto,
  type OrderDto,
  type OrderStatus,
  type PaymentAttemptDto,
  type PaymentAttemptOutcome,
  type PaymentFailureReason,
  type PaymentStatus,
  type RefundDto,
  type RefundStatus,
} from '@orders-service/shared';
import type { Queryable } from '../db/pool';
import { AppError } from '../lib/errors';

// Read model for one order: the stored snapshot (never recomputed from current product data) plus the
// derived, deadline-aware fields the UI needs. Used by order creation, payments and GET /orders/:id.

interface OrderRow {
  id: string;
  customer_name: string;
  customer_email: string;
  delivery_country: DeliveryCountry;
  currency: Currency;
  vat_rate_bps: number;
  coupon_code: string | null;
  coupon_discount_bps: number | null;
  coupon_category: Category | null;
  subtotal_minor: number;
  discount_minor: number;
  vat_minor: number;
  total_minor: number;
  payment_status: PaymentStatus;
  order_status: OrderStatus;
  created_at: Date;
  expires_at: Date;
  paid_at: Date | null;
  refunded_at: Date | null;
  /** expires_at <= now(), by the DB clock (same clock as the payment guard and the sweeper). */
  lapsed: boolean;
}

interface OrderItemRow {
  product_id: string;
  product_name: string;
  product_category: Category | null;
  unit_price_minor: number;
  quantity: number;
  line_subtotal_minor: number;
  line_discount_minor: number;
  line_net_minor: number;
  line_vat_minor: number;
  line_total_minor: number;
}

export interface PaymentAttemptRow {
  id: string;
  outcome: PaymentAttemptOutcome;
  failure_reason: PaymentFailureReason | null;
  amount_minor: number;
  created_at: Date;
}

export interface RefundRow {
  id: string;
  order_id: string;
  status: RefundStatus;
  amount_minor: number;
  failure_reason: string | null;
  requested_at: Date;
  processed_at: Date | null;
}

export const REFUND_COLUMNS =
  'id, order_id, status, amount_minor, failure_reason, requested_at, processed_at';

export function toRefundDto(r: RefundRow): RefundDto {
  return {
    id: r.id,
    status: r.status,
    amountMinor: r.amount_minor,
    failureReason: r.failure_reason,
    requestedAt: r.requested_at.toISOString(),
    processedAt: r.processed_at?.toISOString() ?? null,
  };
}

export const PAYMENT_ATTEMPT_COLUMNS = 'id, outcome, failure_reason, amount_minor, created_at';

export function toAttemptDto(a: PaymentAttemptRow): PaymentAttemptDto {
  return {
    id: a.id,
    outcome: a.outcome,
    failureReason: a.failure_reason,
    amountMinor: a.amount_minor,
    createdAt: a.created_at.toISOString(),
  };
}

/** The order as stored plus effective status, actions and payment attempts; null if it doesn't exist. */
export async function findOrderDto(q: Queryable, orderId: string): Promise<OrderDto | null> {
  const { rows } = await q.query<OrderRow>(
    `SELECT *, expires_at <= now() AS lapsed FROM orders WHERE id = $1`,
    [orderId],
  );
  const o = rows[0];
  if (!o) return null;

  const items = await q.query<OrderItemRow>(
    `SELECT * FROM order_items WHERE order_id = $1 ORDER BY product_id`,
    [orderId],
  );
  const attempts = await q.query<PaymentAttemptRow>(
    `SELECT ${PAYMENT_ATTEMPT_COLUMNS} FROM payment_attempts WHERE order_id = $1 ORDER BY created_at, id`,
    [orderId],
  );
  const notifications = await q.query<NotificationDto>(
    `SELECT type, status, attempts FROM outbox_events WHERE order_id = $1 ORDER BY created_at, id`,
    [orderId],
  );
  const refunds = await q.query<RefundRow>(
    `SELECT ${REFUND_COLUMNS} FROM refunds WHERE order_id = $1 ORDER BY requested_at, id`,
    [orderId],
  );
  const effective = effectiveStatus(o.payment_status, o.order_status, o.lapsed);

  return {
    id: o.id,
    paymentStatus: o.payment_status,
    orderStatus: o.order_status,
    customer: { name: o.customer_name, email: o.customer_email },
    deliveryCountry: o.delivery_country,
    currency: o.currency,
    vatRateBps: o.vat_rate_bps,
    coupon:
      o.coupon_code === null
        ? null
        : {
            code: o.coupon_code,
            discountBps: o.coupon_discount_bps!,
            category: o.coupon_category,
          },
    lines: items.rows.map((i) => ({
      productId: i.product_id,
      productName: i.product_name,
      category: i.product_category,
      unitPriceMinor: i.unit_price_minor,
      quantity: i.quantity,
      subtotalMinor: i.line_subtotal_minor,
      discountMinor: i.line_discount_minor,
      netMinor: i.line_net_minor,
      vatMinor: i.line_vat_minor,
      totalMinor: i.line_total_minor,
    })),
    subtotalMinor: o.subtotal_minor,
    discountMinor: o.discount_minor,
    vatMinor: o.vat_minor,
    totalMinor: o.total_minor,
    createdAt: o.created_at.toISOString(),
    expiresAt: o.expires_at.toISOString(),
    paidAt: o.paid_at?.toISOString() ?? null,
    refundedAt: o.refunded_at?.toISOString() ?? null,
    effectivePaymentStatus: effective.paymentStatus,
    effectiveOrderStatus: effective.orderStatus,
    availableActions: availableActions(effective.paymentStatus),
    paymentAttempts: attempts.rows.map(toAttemptDto),
    notifications: notifications.rows,
    refunds: refunds.rows.map(toRefundDto),
  };
}

export const orderNotFound = () => new AppError('ORDER_NOT_FOUND', 404, "We couldn't find this order");

/** Like findOrderDto, for an order known to exist (or 404). */
export async function loadOrderDto(q: Queryable, orderId: string): Promise<OrderDto> {
  const order = await findOrderDto(q, orderId);
  if (!order) throw orderNotFound();
  return order;
}
