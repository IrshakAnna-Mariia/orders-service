# T-102 — Customer lookup by email (session-less identification)
**Feature:** F01 Customers · **Priority:** P0 · **Estimate:** 15 min · **Day/Block:** D1 2:55 · **Depends on:** T-003

## Context
Brief §7.1: customer provides email when creating an order; unknown email → order cannot be created. Auth is out of scope (§6). We need email to know currency/country *before* checkout to show correct prices.

## Scope
`POST /api/customers/lookup { email }` → `{ id, name, deliveryCountry, orderCurrency, coupons: [{ code, discountPercentage, category, usable, reason? }] }` or 404 `CUSTOMER_NOT_FOUND`.
(POST to keep email out of URLs/logs.)

## Requirement questions
| # | Question | Proposed assumption | Risk | Decision |
|---|---|---|---|---|
| 1 | Without auth, anyone knowing an email can see that customer's orders/coupons. Acceptable? | Yes for the assessment (auth explicitly out of scope). Document as **#1 production gap**: real auth (session/JWT) or magic-link | high (prod) / low (here) | |
| 2 | Enter email at the start (to get currency) or at checkout (as in brief)? | Ask at the start ("Who are you?" step), then required again implicitly on order creation (server re-validates). Brief satisfied: email provided when creating the order | med | |
| 3 | Should we show available coupons to the customer, or must they type the code? | Show usable coupons as quick-apply chips + allow typing. Easier demo | low | |
| 4 | Email normalisation? | trim + lowercase | low | |
| 5 | Email enumeration (lookup reveals whether email exists)? | Accept here; prod: rate limit + auth | low | |

## Acceptance criteria
- [ ] Known email (any case/whitespace) → customer
- [ ] Unknown → 404 with `CUSTOMER_NOT_FOUND`
- [ ] Coupons include `usable=false, reason='expired'|'already_used'`

## AI plan
Quick — Cursor. Record question #1 in ASSUMPTIONS + PRODUCTION.md.

## Notes & decisions
_(fill in)_
