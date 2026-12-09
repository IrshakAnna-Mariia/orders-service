---
name: order-state-machine
description: Order and payment statuses, allowed transitions, and the race-safe way to change them (payments, expiry, refunds, stock release, customer counters). Use for any code touching order/payment status.
---
# Order state machine

## Statuses
- `payment_status`: `pending` | `paid` | `expired` | `refund_pending` | `refunded`
- `order_status`: `awaiting_payment` | `confirmed` | `cancelled` | `refunded`

## Allowed transitions
| Trigger | From (payment) | To (payment / order) | Side effects in same TX |
|---|---|---|---|
| create order | — | pending / awaiting_payment | reserve stock, reserve coupon, `expires_at = now()+10m` |
| pay success | pending AND `expires_at > now()` | paid / confirmed | insert payment_attempt, `completed_orders_count++`, outbox `order.paid` (email) |
| pay failure | pending AND not expired | pending (unchanged) | insert payment_attempt(failed) |
| expiry sweep | pending AND `expires_at <= now()` | expired / cancelled | release reserved stock, release coupon, `abandoned_orders_count++` |
| request refund | paid | refund_pending / confirmed | insert refund(requested), outbox `refund.requested` |
| refund processed ok | refund_pending | refunded / refunded | refund succeeded, outbox `order.refunded` (email, optional) |
| refund processed fail | refund_pending | paid / confirmed | refund failed (+ reason), allow retry |
Anything else → 409 `INVALID_ORDER_STATE` with current status in the body.

## The only allowed way to transition
```sql
UPDATE orders
SET payment_status = 'paid', order_status = 'confirmed', paid_at = now(), updated_at = now()
WHERE id = $1 AND payment_status = 'pending' AND expires_at > now()
RETURNING *;
```
- 0 rows → re-read the order and return 409 (or 410/409 `ORDER_EXPIRED` if expired).
- Use the DB clock (`now()`) for the deadline comparison, not the app clock, so multiple instances agree.
- Wrap transition + side effects in one transaction (`withTransaction` from `db/pool.ts`).
- Never: read the status, check it in JS, then UPDATE (read-then-write race).

## Idempotency
- `POST /orders/:id/payments` and `/refunds` accept `Idempotency-Key` header. Store key on payment_attempts/refunds with UNIQUE(order_id, idempotency_key); a replay returns the original result.
- Worker steps must be safe to run twice (conditional WHERE makes them no-ops).

## Stock
- Reserve: `UPDATE products SET in_stock = in_stock - $qty WHERE id=$id AND (in_stock >= $qty OR allow_selling_when_out_of_stock) RETURNING id` — 0 rows → 409 INSUFFICIENT_STOCK, rollback.
- Lock products in a stable order (sort by id) to avoid deadlocks on multi-line orders.
- Release on expiry: `in_stock = in_stock + qty` (see ASSUMPTIONS for overselling products).
