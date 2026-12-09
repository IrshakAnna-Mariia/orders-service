import { createHash } from 'node:crypto';
import type {
  Category,
  CreateOrderRequest,
  Currency,
  DeliveryCountry,
  OrderDto,
  OrderLineDto,
  OrderStatus,
  PaymentStatus,
  QuoteDto,
  QuoteRequest,
} from '@orders-service/shared';
import { isUniqueViolation, withTransaction, type Db, type DbClient } from '../db/pool';
import { AppError } from '../lib/errors';
import { buildDraft, findCustomerByEmail, type DraftCustomer, type OrderDraft } from './orderDraft';

function toLineDto(l: OrderDraft['lines'][number]): OrderLineDto {
  return {
    productId: l.productId,
    productName: l.productName,
    category: l.category,
    unitPriceMinor: l.unitPriceMinor,
    quantity: l.quantity,
    subtotalMinor: l.subtotalMinor,
    discountMinor: l.discountMinor,
    netMinor: l.netMinor,
    vatMinor: l.vatMinor,
    totalMinor: l.totalMinor,
  };
}

function toQuoteDto(draft: OrderDraft): QuoteDto {
  return {
    currency: draft.customer.currency,
    deliveryCountry: draft.customer.deliveryCountry,
    vatRateBps: draft.vatRateBps,
    coupon: draft.coupon && {
      code: draft.coupon.code,
      discountBps: draft.coupon.discountBps,
      category: draft.coupon.category,
    },
    lines: draft.lines.map(toLineDto),
    subtotalMinor: draft.subtotalMinor,
    discountMinor: draft.discountMinor,
    vatMinor: draft.vatMinor,
    totalMinor: draft.totalMinor,
    warnings: draft.shortages.map((productId) => ({
      code: 'INSUFFICIENT_STOCK' as const,
      productId,
    })),
  };
}

async function requireCustomer(tx: DbClient, email: string): Promise<DraftCustomer> {
  const customer = await findCustomerByEmail(tx, email);
  if (!customer) throw new AppError('CUSTOMER_NOT_FOUND', 404, "We couldn't find a customer with this email");
  return customer;
}

/**
 * Price breakdown for review (T-301). Read-only transaction: no writes possible. Default READ COMMITTED, so each
 * query sees its own snapshot; fine for an advisory quote (createOrder re-reads everything under row locks).
 */
export async function quoteOrder(db: Db, request: QuoteRequest): Promise<QuoteDto> {
  return withTransaction(db, async (tx) => {
    await tx.query('SET TRANSACTION READ ONLY');
    const customer = await requireCustomer(tx, request.email);
    return toQuoteDto(await buildDraft(tx, customer, request, { forUpdate: false }));
  });
}

/** sha256 of the normalised request: a replayed Idempotency-Key must carry the same request. */
function requestHash(request: CreateOrderRequest): string {
  const items = [...request.items].sort((a, b) =>
    a.productId < b.productId ? -1 : a.productId > b.productId ? 1 : 0,
  );
  return createHash('sha256')
    .update(
      JSON.stringify({
        email: request.email,
        items,
        couponCode: request.couponCode?.toLowerCase() ?? null,
        expectedTotalMinor: request.expectedTotalMinor ?? null,
      }),
    )
    .digest('hex');
}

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
  idempotency_request_hash: string | null;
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

/** The order as stored (snapshots only — never recomputed from current product data). */
async function loadOrderDto(tx: DbClient, orderId: string): Promise<OrderDto> {
  const { rows } = await tx.query<OrderRow>(`SELECT * FROM orders WHERE id = $1`, [orderId]);
  const o = rows[0]!;
  const items = await tx.query<OrderItemRow>(
    `SELECT * FROM order_items WHERE order_id = $1 ORDER BY product_id`,
    [orderId],
  );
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
  };
}

export interface CreateOrderOptions {
  idempotencyKey?: string | undefined;
  paymentTtlSeconds: number;
  /** Max wait for any lock (idempotency key, product rows, coupon row) before giving up with 503. Default 5000. */
  lockTimeoutMs?: number | undefined;
}

export const DEFAULT_LOCK_TIMEOUT_MS = 5000;

/** SQLSTATE 55P03 lock_not_available: raised when lock_timeout expires. */
function isLockTimeout(error: unknown): boolean {
  return (error as { code?: string })?.code === '55P03';
}

/**
 * Places an order (see createOrderOnce). Two backstops around the transaction:
 * - a unique violation on orders_idempotency_uq (only possible if the advisory lock were bypassed) is retried once
 *   in a fresh transaction, where the replay path finds the committed order: 200 replay or 422, never a 500;
 * - lock_timeout (a stuck transaction holding a product/coupon row) → 503 SERVICE_BUSY instead of hanging
 *   while holding a pool connection.
 */
export async function createOrder(
  db: Db,
  request: CreateOrderRequest,
  options: CreateOrderOptions,
): Promise<{ order: OrderDto; replayed: boolean }> {
  try {
    try {
      return await createOrderOnce(db, request, options);
    } catch (error) {
      if (!isUniqueViolation(error, 'orders_idempotency_uq')) throw error;
      return await createOrderOnce(db, request, options);
    }
  } catch (error) {
    if (isLockTimeout(error)) {
      throw new AppError(
        'SERVICE_BUSY',
        503,
        'We are busy processing other orders for these items, please try again',
      );
    }
    throw error;
  }
}

/**
 * Places an order in ONE transaction (T-302). Lock order, identical in every transaction:
 * idempotency advisory lock → products (id order) → coupon row.
 * Returns replayed=true when an earlier request with the same Idempotency-Key already created the order.
 */
async function createOrderOnce(
  db: Db,
  request: CreateOrderRequest,
  { idempotencyKey, paymentTtlSeconds, lockTimeoutMs = DEFAULT_LOCK_TIMEOUT_MS }: CreateOrderOptions,
): Promise<{ order: OrderDto; replayed: boolean }> {
  const hash = idempotencyKey === undefined ? null : requestHash(request);

  return withTransaction(db, async (tx) => {
    // Transaction-local (is_local = true): applies to every lock wait below, then resets at COMMIT/ROLLBACK.
    await tx.query(`SELECT set_config('lock_timeout', $1, true)`, [`${lockTimeoutMs}ms`]);
    const customer = await requireCustomer(tx, request.email);

    if (idempotencyKey !== undefined) {
      // Serialises requests with the same (customer, key) across all API instances; released at COMMIT/ROLLBACK.
      // A concurrent duplicate waits here, then finds the committed order below.
      await tx.query(`SELECT pg_advisory_xact_lock(hashtextextended($1, 0))`, [
        `${customer.id}:${idempotencyKey}`,
      ]);
      const existing = await tx.query<{
        id: string;
        idempotency_request_hash: string;
      }>(`SELECT id, idempotency_request_hash FROM orders WHERE customer_id = $1 AND idempotency_key = $2`, [
        customer.id,
        idempotencyKey,
      ]);
      const prior = existing.rows[0];
      if (prior) {
        if (prior.idempotency_request_hash !== hash) {
          throw new AppError(
            'IDEMPOTENCY_KEY_REUSED',
            422,
            'This Idempotency-Key was already used for a different request',
          );
        }
        return { order: await loadOrderDto(tx, prior.id), replayed: true };
      }
    }

    const draft = await buildDraft(tx, customer, request, { forUpdate: true });

    if (draft.shortages.length) {
      throw new AppError(
        'INSUFFICIENT_STOCK',
        409,
        'Some products are not available in the requested quantity',
        {
          productIds: draft.shortages,
        },
      );
    }
    if (request.expectedTotalMinor !== undefined && request.expectedTotalMinor !== draft.totalMinor) {
      throw new AppError('PRICE_CHANGED', 409, 'Prices have changed since you reviewed your order', {
        quote: toQuoteDto(draft),
      });
    }

    // Reserve stock: conditional UPDATE (rows already locked in id order by buildDraft). Fewer rows → rollback.
    const reserved = await tx.query<{ id: string }>(
      `UPDATE products AS p
       SET in_stock = p.in_stock - l.qty
       FROM unnest($1::text[], $2::int[]) AS l(id, qty)
       WHERE p.id = l.id AND (p.in_stock >= l.qty OR p.allow_selling_when_out_of_stock)
       RETURNING p.id`,
      [draft.lines.map((l) => l.productId), draft.lines.map((l) => l.quantity)],
    );
    if (reserved.rowCount !== draft.lines.length) {
      const ok = new Set(reserved.rows.map((r) => r.id));
      throw new AppError(
        'INSUFFICIENT_STOCK',
        409,
        'Some products are not available in the requested quantity',
        {
          productIds: draft.lines.map((l) => l.productId).filter((id) => !ok.has(id)),
        },
      );
    }

    let orderId: string;
    try {
      const inserted = await tx.query<{ id: string }>(
        `INSERT INTO orders (customer_id, customer_email, customer_name, delivery_country, currency, vat_rate_bps,
           coupon_id, coupon_code, coupon_discount_bps, coupon_category,
           subtotal_minor, discount_minor, vat_minor, total_minor,
           idempotency_key, idempotency_request_hash, expires_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16,
           now() + make_interval(secs => $17))
         RETURNING id`,
        [
          customer.id,
          customer.email,
          customer.name,
          customer.deliveryCountry,
          customer.currency,
          draft.vatRateBps,
          draft.coupon?.id ?? null,
          draft.coupon?.code ?? null,
          draft.coupon?.discountBps ?? null,
          draft.coupon?.category ?? null,
          draft.subtotalMinor,
          draft.discountMinor,
          draft.vatMinor,
          draft.totalMinor,
          idempotencyKey ?? null,
          hash,
          paymentTtlSeconds,
        ],
      );
      orderId = inserted.rows[0]!.id;
    } catch (error) {
      // Backstop: the coupon row lock should already have prevented this.
      if (isUniqueViolation(error, 'orders_coupon_live_uq')) {
        throw new AppError('COUPON_ALREADY_USED', 422, 'This coupon has already been used');
      }
      throw error;
    }

    await tx.query(
      `INSERT INTO order_items (order_id, product_id, product_name, product_category, unit_price_minor, quantity,
         line_subtotal_minor, line_discount_minor, line_net_minor, line_vat_minor, line_total_minor)
       SELECT $1::uuid, l.*
       FROM unnest($2::text[], $3::text[], $4::text[], $5::int[], $6::int[],
                   $7::bigint[], $8::bigint[], $9::bigint[], $10::bigint[], $11::bigint[]) AS l`,
      [
        orderId,
        draft.lines.map((l) => l.productId),
        draft.lines.map((l) => l.productName),
        draft.lines.map((l) => l.category),
        draft.lines.map((l) => l.unitPriceMinor),
        draft.lines.map((l) => l.quantity),
        draft.lines.map((l) => l.subtotalMinor),
        draft.lines.map((l) => l.discountMinor),
        draft.lines.map((l) => l.netMinor),
        draft.lines.map((l) => l.vatMinor),
        draft.lines.map((l) => l.totalMinor),
      ],
    );

    return { order: await loadOrderDto(tx, orderId), replayed: false };
  });
}
