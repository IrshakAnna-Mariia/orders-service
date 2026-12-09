# T-202 — Coupon eligibility & redemption rules
**Feature:** F02 Pricing · **Priority:** P0 · **Estimate:** 25 min · **Day/Block:** D1 2:15 · **Depends on:** T-201, T-003

## Context
Brief §6.1 (`DiscountCoupon{code, expired, discountPercentage, category}`), §7.1 ("apply an *eligible* discount coupon"). "Eligible" is undefined → you define it.

## Scope
- Pure `checkCouponEligibility(coupon, customerId, cartLines) → {ok:true} | {ok:false, code}` in shared
- Server-side redemption: mark coupon used atomically on order creation; release on expiry

## Requirement questions
| # | Question | Proposed assumption | Risk | Decision |
|---|---|---|---|---|
| 1 | What makes a coupon "eligible"? | belongs to customer + not expired + not redeemed + category matches ≥1 line + 0<pct≤100 | high | |
| 2 | Single-use or reusable? | Single-use (coupons live on the customer, look personal). Reserved at order creation | high | |
| 3 | If the order expires or payment fails, is the coupon returned? | Expired → released. Failed attempt → still reserved while order pending | med | |
| 4 | If the order is refunded, is the coupon returned? | No (simplest, prevents abuse). Document | med | |
| 5 | Can a coupon belong to another customer and be used by someone else? | No — coupons are scoped to their customer | med | |
| 6 | Category coupon on cart with no matching items? | Reject with `COUPON_NOT_APPLICABLE` (explicit feedback > silent 0) | low | |
| 7 | Stack multiple coupons? | No, max 1 | low | |
| 8 | `expired` is a boolean — is there also an expiry date? | Only the flag exists; we trust it (no date logic). Could the flag change between quote and order? → re-validate at creation | low | |
| 9 | Category coupon: discount on category items only, or whole order if any item matches? | Only matching lines (more natural; document) | med | |

## Acceptance criteria
- [ ] Each rejection reason has a distinct code and test
- [ ] Concurrent creation of two orders with the same coupon → exactly one succeeds (conditional `UPDATE discount_coupons SET redeemed_at=now(), redeemed_order_id=$o WHERE id=$c AND redeemed_at IS NULL`)
- [ ] Expired order releases coupon (tested in T-501)

## AI plan
`requirements-analyst` already covers this — compare. Skill `money-and-pricing` holds the rules; if you change any decision, update the skill (shows you keep AI context in sync).

## Notes & decisions
_(fill in)_
