# Business assumptions (draft v0 — finalise in T-004)

| ID | Area | Assumption | Why | Brief § |
|---|---|---|---|---|
| A-01 | Identity | Customer identified by email (trimmed, case-insensitive); no auth | Auth out of scope | 6, 7.1 |
| A-02 | Currency | Order currency = `customer.orderCurrency`; products without a price in it can't be ordered | Data model | 6.1, 6.2 |
| A-03 | VAT | Rate by delivery country: GB 20%, IE 23%; snapshot on order | "standard rate in delivery country" | 7.1 |
| A-04 | Pricing | Discount before VAT; per-line half-up rounding; totals = sum of lines | VAT on actual consideration; reconcilable | 7.1 |
| A-05 | Coupons | Eligible = owned by customer, not expired, not used, matches ≥1 line category (null = all); one per order | "eligible" undefined | 6.1, 7.1 |
| A-06 | Coupons | Single-use; reserved at order creation; released on expiry; not returned on refund | Personal coupons | 7.1 |
| A-07 | Stock | Reserved at creation (atomic), released on expiry; overselling products may go negative | Avoid oversell in 10-min window | 6.2 |
| A-08 | Stock | No restock on refund | Return logistics out of scope | 7.4 |
| A-09 | Payment | Failed attempt keeps order `pending`; retries allowed until expiry | Expiry rule needs pending | 7.2 |
| A-10 | Expiry | Deadline = created_at + 10 min (DB clock); payment after deadline rejected even before sweeper runs | Consistency across instances | 7.2 |
| A-11 | Counters | paid → completedOrdersCount++, expired → abandonedOrdersCount++; refund changes neither | Fields imply these rules | 6.1 |
| A-12 | Email | At-least-once confirmation via outbox; 5 retries with backoff, then dead | Must not lose notifications | 7.3 |
| A-13 | Refund | Full amount incl. VAT; async; auto-approved; no time limit | Self-service, simulated | 7.4 |
| A-14 | Orders list | Shows current customer's orders only | No admin role in scope | 7.5 |
| A-15 | Delivery country | Taken from customer, snapshotted on order | No address management | 6.1 |
| A-16 | Limits | qty 1–99 per line, ≤ 50 lines; duplicate products merged | Sanity limits | — |
| A-17 | Catalog | Low stock = 1–5 units (non-backorderable) → "only N left"; exact stock never shown otherwise | Avoids exposing stock; still helps the customer | 7.1 |
| A-18 | Catalog | Catalog shows net prices (excl. VAT); VAT appears at review; lookup returns vatRateBps | VAT depends on delivery country, known after identification | 6.2, 7.1 |
| A-19 | Coupons | Lookup reasons: expired · invalid · reserved (pending order, may return on expiry) · already_used (paid/refunded) | Customer understands why a coupon is unavailable | 7.1 |
| A-20 | Identity | No auth: anyone who knows an email can look up that customer (production gap #1); email kept out of URLs and logs | Auth out of scope | 6 |
| A-21 | Payment | Deadline judged by the DB clock in the payment's own conditional UPDATE (`expires_at > now()`, transaction start); a pending order past it is shown as expired (`effectivePaymentStatus`) before the sweeper runs; `paid_at < expires_at` always | One clock for all instances; sweeper lag invisible to the customer | 7.2 |
| A-22 | Payment | `Idempotency-Key` required on payments; one key = one attempt (success or failure); a replay returns the original attempt + the current order (200), never a 409; same key with a different outcome/reason → 422; rejected requests (400/409/503) store nothing | Safe network retries; a retried click needs a new key | 7.2, 5 |
| A-23 | Payment | A simulated failure is a recorded result (201 + attempt `failed`), not an error; reasons from a fixed list (default `card_declined`); a failure is only recorded while the order is pending and in time | Attempt history stays truthful | 7.2 |
| A-24 | Payment | 409 codes when a payment can't apply: `paid` → `ORDER_ALREADY_PAID`; `expired` or pending past deadline → `ORDER_EXPIRED`; `refund_pending`/`refunded` → `INVALID_ORDER_STATE`; body carries the current order | UI can explain and refresh | 7.2 |
| A-25 | Payment | Anyone with the order id can view or pay the order (no auth; ids are random UUIDs) | Auth out of scope | 6 |

## Open questions I would ask the PM
1. Coupons: single-use? returned on expiry/refund?
2. Stock: reserve on order or decrement on payment?
3. Refund window and restocking policy?
4. Should catalog prices be shown incl. VAT (UK B2C convention)?
5. Should expired/refunded orders trigger customer emails?
