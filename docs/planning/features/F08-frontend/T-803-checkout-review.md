# T-803 — Checkout review (server quote, coupon, place order)
**Feature:** F08 Frontend · **Priority:** P0 · **Estimate:** 25 min · **Day/Block:** D2 3:45 · **Depends on:** T-802, T-301, T-302

## Scope
- On cart change → debounced `POST /orders/quote`; show lines (qty × unit, discount per line), subtotal, discount, VAT (rate %, country), total payable
- Coupon: chips of usable coupons + text input; apply/remove; inline errors by code (expired, already used, not applicable to cart)
- "Place order" → `POST /orders` with `Idempotency-Key` (generated once per checkout attempt) + `expectedTotalMinor` → navigate to `/orders/:id`
- Handle `PRICE_CHANGED` (show new quote, ask to confirm), `INSUFFICIENT_STOCK` (highlight lines)

## Requirement questions
| # | Question | Proposed assumption | Risk | Decision |
|---|---|---|---|---|
| 1 | Show "you'll have 10 minutes to pay" before placing? | Yes — sets expectations | low | |
| 2 | Is placing the order the same as paying? | No: two steps (create → pay on order page), matches brief's separate payment simulation | med | |

## Acceptance criteria
- [ ] Totals displayed only from server (no client math)
- [ ] Double-click on "Place order" creates one order
- [ ] All error codes have friendly messages

## Notes & decisions
_(fill in)_
