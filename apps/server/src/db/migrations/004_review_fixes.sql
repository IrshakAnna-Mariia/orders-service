-- 004_review_fixes.sql — schema review follow-ups for 002_orders.sql (forward-only: 002 is already applied).
--
-- Not enforced by the database (documented decision): orders.subtotal/discount/vat/total = sums of order_items.
-- A CHECK can't look at other rows, and a deferred constraint trigger would add a cross-row read to every insert
-- for a guarantee the single writer (buildDraft → createOrder, one transaction) already gives. It is asserted by
-- the integration tests instead (orders.test.ts: "order totals equal the sums of its lines").

-- 1. The coupon snapshot is all-or-nothing, including coupon_category: a category without a coupon is meaningless.
--    (coupon_category itself may be NULL with a coupon: NULL means "all products".)
ALTER TABLE orders DROP CONSTRAINT orders_coupon_snapshot_whole;
ALTER TABLE orders ADD CONSTRAINT orders_coupon_snapshot_whole CHECK (
  (coupon_id IS NULL) = (coupon_code IS NULL)
  AND (coupon_code IS NULL) = (coupon_discount_bps IS NULL)
  AND (coupon_id IS NOT NULL OR coupon_category IS NULL));

-- 2. orders.updated_at follows every UPDATE, so no status transition can forget it.
--    now() = transaction start: every row changed by one transaction gets the same timestamp.
CREATE FUNCTION set_updated_at() RETURNS trigger LANGUAGE plpgsql AS $fn$
BEGIN
  NEW.updated_at := now();
  RETURN NEW;
END;
$fn$;

CREATE TRIGGER orders_set_updated_at
  BEFORE UPDATE ON orders
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- 3. Outbox: processed_at is set exactly when the event reaches a final status (done or dead),
--    like refunds_processed_at_matches. Catches a relay that finishes an event without stamping it, or the reverse.
ALTER TABLE outbox_events ADD CONSTRAINT outbox_events_processed_at_matches
  CHECK ((processed_at IS NOT NULL) = (status IN ('done', 'dead')));
