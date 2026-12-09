# T-302 — Create order (transaction, stock reservation, coupon redemption, idempotency)
**Feature:** F03 Order creation · **Priority:** P0 · **Estimate:** 45 min · **Day/Block:** D1 3:00 · **Depends on:** T-301

## Context
Brief §7.1 + §5 ("multiple customers simultaneously", "multiple instances"). The core write path — correctness under concurrency matters more than features.

## Scope
`POST /api/orders` (header `Idempotency-Key` optional) body `{ email, items, couponCode?, expectedTotalMinor? }` → 201 `OrderDto`
In ONE transaction:
1. Load customer by email (404 if missing)
2. Load products, merge duplicate lines, validate priced in currency
3. Compute quote (shared)
4. Reserve stock per line (conditional UPDATE, ordered by product id)
5. Redeem coupon (conditional UPDATE)
6. Insert order (+ snapshots, `expires_at = now() + interval '10 minutes'`) and items
Any step fails → rollback → proper error code.

## Requirement questions
| # | Question | Proposed assumption | Risk | Decision |
|---|---|---|---|---|
| 1 | **When is stock decremented** — on creation, on payment? | Reserve on creation, release on expiry. Prevents overselling during the 10-min window. Alt: decrement on payment (risk: paid order w/o stock) | high | |
| 2 | Products with `allowSellingWhenOutOfStock` — decrement into negative? | Yes, `in_stock` may go negative (= backorder count). On expiry, add back | med | |
| 3 | Partial availability (want 3, have 2)? | Reject whole order with 409 listing items; no partial orders | low | |
| 4 | Can a customer have several pending orders at once? | Yes (no rule against it). Could limit later | low | |
| 5 | Is `deliveryCountry` taken from customer or chosen per order? | From customer (no address management in scope); snapshot on order | med | |
| 6 | What's the payment deadline exactly — 10 min from creation (brief says so)? Server clock or DB clock? | `created_at + 10 min`, both set by DB `now()` → consistent across instances | low | |
| 7 | Double-click / network retry creates two orders? | `Idempotency-Key` header → UNIQUE on orders; replay returns existing order (200) | med | |
| 8 | Max lines per order? | 1..50 (zod) | low | |
| 9 | Order number shown to customer? | UUID internally, short display `#` + first 8 chars (or sequence) | low | |

## Acceptance criteria
- [ ] Order with multiple products/quantities + coupon created; totals = quote
- [ ] Unknown email → 404, nothing written
- [ ] Last item: 2 concurrent orders for stock=1 → exactly one 201, one 409; stock never < 0 for non-overselling products
- [ ] Same coupon concurrently → one wins
- [ ] Same Idempotency-Key twice → one order
- [ ] `expires_at` = created_at + 10 min

## Implementation ideas
- Layering: `routes/orders.ts` (http + zod) → `services/orderService.ts` (transaction orchestration) → `repositories/*` (SQL). Keep it simple, no DI framework.
- `prisma.$transaction(async tx => {...}, { isolationLevel: 'ReadCommitted' })` is enough because every critical write is a conditional UPDATE (explain this on interview: we rely on row locks, not on isolation level).
- Map domain errors with a small `AppError(code, httpStatus, details)` class.

## Tests
Integration (supertest + real DB): happy path, 404, insufficient stock, concurrency stock=1 (`Promise.all` of 5 requests), coupon race, idempotency replay.

## AI plan
- `/ticket T-302` in plan mode. Check the plan uses conditional UPDATEs (skill `order-state-machine`). If AI proposes `findUnique → if → update` for stock → that's an "AI wrong" log entry.
- After: `/review`.

## Definition of done
Integration tests green; curl example in README.

## Notes & decisions
_(fill in)_
