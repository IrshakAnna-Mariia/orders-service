# T-701 — Full refund request & simulated processing
**Feature:** F07 Refunds · **Priority:** P0 (sync fallback allowed) · **Estimate:** 30 min · **Day/Block:** D2 2:30 · **Depends on:** T-401, T-601

## Context
Brief §7.4: customer can request a full refund for a successfully paid order; processing simulated locally; partial refunds out of scope.

## Scope
- `POST /api/orders/:id/refunds` (+ Idempotency-Key): conditional `paid → refund_pending`, insert `refunds(requested, amount = total)`, outbox `refund.requested` — one TX → 202 Accepted
- Worker handler `refund.requested`: simulated gateway (configurable delay/failure `REFUND_FAILURE_RATE`) → success: `refund_pending → refunded`, order `refunded`, refund `succeeded`, outbox `order.refunded` (email, optional) | failure: back to `paid`, refund `failed` with reason (customer can retry)

## Requirement questions
| # | Question | Proposed assumption | Risk | Decision |
|---|---|---|---|---|
| 1 | Time limit for refund requests (e.g. 14/30 days)? | None for assessment; note as business question for PM (UK consumer rights: 14-day cancellation for online orders) | med | |
| 2 | Is the refund instant or async? | Async (realistic: providers process refunds asynchronously) → `refund_pending` visible in UI | med | |
| 3 | Restock on refund? | No — goods may not be returned yet; stock management is another team's domain. Document | med | |
| 4 | Coupon returned on refund? | No (see T-202 Q4) | low | |
| 5 | Counters: `completedOrdersCount--` on refund? | Don't change (order was completed, then refunded). Document; ask PM | low | |
| 6 | Refund approval by admin needed? | No — auto-approved (customer self-service) | med | |
| 7 | Refund failure handling? | Return to `paid`, show reason, allow retry; automatic retries via outbox for technical errors | low | |
| 8 | Refund amount incl. VAT? | Full amount paid (total incl. VAT) | low | |

## Acceptance criteria
- [ ] Only `paid` orders can request refund; else 409 with code
- [ ] Double click → one refund (conditional update + idempotency)
- [ ] Refund completes asynchronously; UI shows pending → refunded
- [ ] Failure path returns order to paid with reason

## Cut option
If short on time: process synchronously in the API (still conditional updates) and describe async design in ARCHITECTURE.md as "production design".

## AI plan
Mostly reuse of patterns → good candidate to let AI implement with minimal guidance and then **verify with tests** (shows delegation + validation).

## Notes & decisions
_(fill in)_
