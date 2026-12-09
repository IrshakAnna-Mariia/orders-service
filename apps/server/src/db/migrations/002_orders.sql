-- 002_orders.sql — Orders module: orders, order items, payment attempts, refunds, outbox.
-- Statuses are text + CHECK, not enums: a forward-only migration can swap a CHECK inside one transaction,
-- while a new enum value cannot be used in the transaction that adds it.
-- Coupon redemption lives here (orders_coupon_live_uq), not as columns on discount_coupons: one source of truth,
-- released automatically on expiry, and no ALTER on a table owned by the customers module.

CREATE TABLE orders (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  customer_id          text NOT NULL REFERENCES customers(id),          -- every order belongs to an existing customer (§7.1)
  -- Snapshots (A-15): later customer/coupon changes never alter a placed order.
  customer_email       text NOT NULL,
  customer_name        text NOT NULL,
  delivery_country     text NOT NULL CHECK (delivery_country IN ('GB', 'IE')),   -- only supported markets
  currency             text NOT NULL CHECK (currency IN ('GBP', 'EUR')),         -- only supported currencies
  vat_rate_bps         integer NOT NULL CHECK (vat_rate_bps BETWEEN 0 AND 10000), -- rate snapshot; 2000 = 20%
  coupon_id            uuid NULL REFERENCES discount_coupons(id),       -- coupon used; also the redemption lock (see index below)
  coupon_code          text NULL,
  coupon_discount_bps  integer NULL CHECK (coupon_discount_bps BETWEEN 1 AND 10000), -- 12.5% → 1250, stays integer
  coupon_category      text NULL CHECK (coupon_category IN ('furniture', 'electronics')),
  -- bigint: 50 lines × 99 × large prices can exceed int4. Totals = sums of order_items.
  subtotal_minor       bigint NOT NULL CHECK (subtotal_minor >= 0),
  discount_minor       bigint NOT NULL CHECK (discount_minor >= 0),
  vat_minor            bigint NOT NULL CHECK (vat_minor >= 0),
  total_minor          bigint NOT NULL CHECK (total_minor >= 0),        -- 0 allowed (100% coupon)
  payment_status       text NOT NULL DEFAULT 'pending'
    CHECK (payment_status IN ('pending', 'paid', 'expired', 'refund_pending', 'refunded')),
  order_status         text NOT NULL DEFAULT 'awaiting_payment'
    CHECK (order_status IN ('awaiting_payment', 'confirmed', 'cancelled', 'refunded')),
  idempotency_key      text NULL,
  created_at           timestamptz NOT NULL DEFAULT now(),
  updated_at           timestamptz NOT NULL DEFAULT now(),
  expires_at           timestamptz NOT NULL,                            -- set once at insert: now() + TTL (DB clock, A-10)
  paid_at              timestamptz NULL,
  expired_at           timestamptz NULL,
  refunded_at          timestamptz NULL,

  -- Money invariants: a pricing bug fails the INSERT instead of storing a wrong total.
  CONSTRAINT orders_discount_le_subtotal   CHECK (discount_minor <= subtotal_minor),
  CONSTRAINT orders_total_reconciles       CHECK (total_minor = subtotal_minor - discount_minor + vat_minor),
  -- Coupon snapshot is all-or-nothing.
  CONSTRAINT orders_coupon_snapshot_whole  CHECK (
    (coupon_id IS NULL) = (coupon_code IS NULL) AND (coupon_code IS NULL) = (coupon_discount_bps IS NULL)),
  CONSTRAINT orders_no_discount_wo_coupon  CHECK (coupon_code IS NOT NULL OR discount_minor = 0),
  CONSTRAINT orders_expires_after_created  CHECK (expires_at > created_at),
  -- Only the status pairs from the order-state-machine skill: catches a transition that updates one column but not the other.
  CONSTRAINT orders_status_pair CHECK ((payment_status, order_status) IN (
    ('pending', 'awaiting_payment'), ('paid', 'confirmed'), ('refund_pending', 'confirmed'),
    ('refunded', 'refunded'), ('expired', 'cancelled'))),
  -- Timestamps match status, so the timeline in the UI can trust them.
  CONSTRAINT orders_paid_at_matches     CHECK ((paid_at IS NOT NULL) = (payment_status IN ('paid', 'refund_pending', 'refunded'))),
  CONSTRAINT orders_expired_at_matches  CHECK ((expired_at IS NOT NULL) = (payment_status = 'expired')),
  CONSTRAINT orders_refunded_at_matches CHECK ((refunded_at IS NOT NULL) = (payment_status = 'refunded')),
  -- POST /orders replay. Creation takes pg_advisory_xact_lock(customer:key) FIRST, then looks the key up here: a
  -- concurrent duplicate waits on the lock and then finds the committed order. This constraint is the backstop
  -- (a violation is retried once → replay). NULLs don't collide. (Comment corrected after review; no schema change.)
  CONSTRAINT orders_idempotency_uq UNIQUE (customer_id, idempotency_key)
);

-- Coupon single use (A-05/A-06): at most one non-expired order per coupon. Two concurrent orders with the same coupon →
-- the second INSERT gets a unique violation → COUPON_ALREADY_USED. Expiry releases it automatically (row leaves the
-- predicate); a refunded order keeps it (A-06). Also serves "is this coupon in use?" in customer lookup.
CREATE UNIQUE INDEX orders_coupon_live_uq ON orders (coupon_id)
  WHERE coupon_id IS NOT NULL AND payment_status <> 'expired';
-- Expiration sweeper: WHERE payment_status = 'pending' AND expires_at <= now() ORDER BY expires_at LIMIT n FOR UPDATE SKIP LOCKED.
-- Partial: only pending orders are indexed, so it stays tiny no matter how many paid/expired orders pile up.
CREATE INDEX orders_pending_expires_at_idx ON orders (expires_at) WHERE payment_status = 'pending';
-- "My orders" list: WHERE customer_id = $1 ORDER BY created_at DESC (keyset cursor can be added later).
CREATE INDEX orders_customer_created_idx ON orders (customer_id, created_at DESC);


CREATE TABLE order_items (
  order_id             uuid NOT NULL REFERENCES orders(id),
  product_id           text NOT NULL REFERENCES products(id),           -- needed to release stock on expiry
  product_name         text NOT NULL,                                   -- name snapshot
  product_category     text NULL CHECK (product_category IN ('furniture', 'electronics')), -- shows why a line was discounted
  unit_price_minor     integer NOT NULL CHECK (unit_price_minor >= 0),  -- net price snapshot in order currency
  quantity             integer NOT NULL CHECK (quantity > 0),           -- 1..99 limit stays in zod (A-16)
  line_subtotal_minor  bigint NOT NULL,
  line_discount_minor  bigint NOT NULL CHECK (line_discount_minor >= 0),
  line_net_minor       bigint NOT NULL,
  line_vat_minor       bigint NOT NULL CHECK (line_vat_minor >= 0),
  line_total_minor     bigint NOT NULL,
  -- One row per product per order: duplicate cart lines must be merged before insert (T-201 Q7).
  -- Also serves "items of order X" and the sweeper's stock release (WHERE order_id = ANY($ids)) via its order_id prefix.
  PRIMARY KEY (order_id, product_id),
  -- Line arithmetic (the rounding itself is covered by pricing unit tests).
  CONSTRAINT order_items_subtotal_calc  CHECK (line_subtotal_minor = unit_price_minor::bigint * quantity),
  CONSTRAINT order_items_discount_le    CHECK (line_discount_minor <= line_subtotal_minor),
  CONSTRAINT order_items_net_calc       CHECK (line_net_minor = line_subtotal_minor - line_discount_minor),
  CONSTRAINT order_items_total_calc     CHECK (line_total_minor = line_net_minor + line_vat_minor)
);
-- No index on order_items(product_id) / orders(coupon_id) for FK checks: products and coupons are never deleted
-- (owned by other modules, read-only here). Add one if that changes.


CREATE TABLE payment_attempts (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id         uuid NOT NULL REFERENCES orders(id),
  outcome          text NOT NULL CHECK (outcome IN ('succeeded', 'failed')),
  failure_reason   text NULL,
  amount_minor     bigint NOT NULL CHECK (amount_minor >= 0),           -- always the order total; client never sends it
  idempotency_key  text NULL,
  created_at       timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT payment_attempts_reason_on_failure CHECK (outcome = 'failed' OR failure_reason IS NULL),
  -- Replay of POST /orders/:id/payments returns the original attempt. Its order_id prefix also serves the attempts history.
  CONSTRAINT payment_attempts_idempotency_uq UNIQUE (order_id, idempotency_key)
);
-- Backstop for double payment: even if the conditional UPDATE were wrong, a second success can't be stored.
CREATE UNIQUE INDEX payment_attempts_one_success_uq ON payment_attempts (order_id) WHERE outcome = 'succeeded';


CREATE TABLE refunds (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),           -- also the gateway idempotency key (T-701)
  order_id         uuid NOT NULL REFERENCES orders(id),
  status           text NOT NULL DEFAULT 'requested' CHECK (status IN ('requested', 'succeeded', 'failed')),
  amount_minor     bigint NOT NULL CHECK (amount_minor >= 0),           -- full total incl. VAT (A-13); 0 allowed
  failure_reason   text NULL,
  idempotency_key  text NULL,
  requested_at     timestamptz NOT NULL DEFAULT now(),
  processed_at     timestamptz NULL,
  CONSTRAINT refunds_processed_at_matches CHECK ((processed_at IS NULL) = (status = 'requested')),
  CONSTRAINT refunds_reason_on_failure    CHECK (status = 'failed' OR failure_reason IS NULL),
  -- Replay of POST /orders/:id/refunds; order_id prefix serves "refunds of order X".
  CONSTRAINT refunds_idempotency_uq UNIQUE (order_id, idempotency_key)
);
-- At most one in-flight or successful refund per order (no double refund); failed ones may repeat (retry after failure).
-- A dead refund.requested event must move its refund to 'failed' (T-701), or this index blocks retries forever.
CREATE UNIQUE INDEX refunds_one_active_uq ON refunds (order_id) WHERE status IN ('requested', 'succeeded');


CREATE TABLE outbox_events (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),           -- also the email Message-ID / dedupe key for at-least-once delivery
  type             text NOT NULL,          -- no CHECK: unknown types are dead-lettered by the handler registry; new types need no migration
  order_id         uuid NULL REFERENCES orders(id),                     -- every current event is about an order; used for logs + UI
  -- Every event declares the business fact it represents, e.g. 'order.paid:<orderId>', 'refund.requested:<refundId>'.
  dedupe_key       text NOT NULL,
  payload          jsonb NOT NULL DEFAULT '{}',
  status           text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'processing', 'done', 'dead')),
  attempts         integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),   -- also the lease fence: finish with WHERE attempts = $claimed
  -- Single "due" timestamp: for pending = when to (re)try (backoff); for processing = lease expiry
  -- (claim sets now() + 30s; past it, a crashed or slow worker's event is reclaimed).
  next_attempt_at  timestamptz NOT NULL DEFAULT now(),
  last_error       text NULL,
  created_at       timestamptz NOT NULL DEFAULT now(),
  processed_at     timestamptz NULL,
  -- The same business fact can't be enqueued twice (e.g. exactly one order.paid per order, T-401 AC).
  CONSTRAINT outbox_events_dedupe_uq UNIQUE (dedupe_key)
);
-- Outbox relay claim: WHERE status IN ('pending','processing') AND next_attempt_at <= now()
--   ORDER BY next_attempt_at LIMIT n FOR UPDATE SKIP LOCKED  → one ordered range scan, no sort, no OR.
-- Partial: done/dead events are never indexed, so the claim stays fast however large the table grows.
CREATE INDEX outbox_events_due_idx ON outbox_events (next_attempt_at) WHERE status IN ('pending', 'processing');
-- Order details: notifications [{type, status, attempts}] for one order (T-601).
CREATE INDEX outbox_events_order_idx ON outbox_events (order_id) WHERE order_id IS NOT NULL;
