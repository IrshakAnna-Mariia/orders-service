# T-301 — Quote endpoint (order review before placing)
**Feature:** F03 Order creation · **Priority:** P0 · **Estimate:** 15 min · **Day/Block:** D1 2:55 · **Depends on:** T-201, T-202, T-102

## Context
Brief §7.1: "Customers should be able to review their order details, including products, quantities, discounts, taxes and the total amount payable." Server must be the source of truth for money.

## Scope
`POST /api/orders/quote { email, items:[{productId, quantity}], couponCode? }` → full price breakdown + warnings (stock), no side effects.

## Requirement questions
| # | Question | Proposed assumption | Risk | Decision |
|---|---|---|---|---|
| 1 | Is "review" before placing the order, after, or both? | Both: quote before placing (cart review), and order details page after (immutable snapshot) | med | |
| 2 | Quote vs final order mismatch (price/stock changed between)? | Order creation recomputes; if total differs from `expectedTotalMinor` sent by client → 409 `PRICE_CHANGED` with new quote (client shows "prices updated") | med | |
| 3 | Does the quote reserve stock? | No. Reservation only on order creation | low | |
| 4 | Invalid coupon in quote — error or quote without discount + warning? | 422 with code; UI shows inline error and lets remove coupon | low | |

## Acceptance criteria
- [ ] Same calculation function as order creation (shared)
- [ ] No DB writes
- [ ] Errors: unknown email 404, invalid coupon 422, unpriced product 422, insufficient stock reported as 409

## AI plan
Claude Code `/ticket T-301` together with T-302 (same service layer: `buildOrderDraft()` used by both).

## Notes & decisions
_(fill in)_
