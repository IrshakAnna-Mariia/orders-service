# T-401 — Payment simulation (success / failure) with race-safe transitions
**Feature:** F04 Payments · **Priority:** P0 · **Estimate:** 60 min · **Day/Block:** D2 0:00 · **Depends on:** T-302

## Context
Brief §7.2: simulate successful and unsuccessful attempts; no provider. §7.3: success triggers confirmation email that must not delay payment. §5: concurrency, multiple instances.

## Scope
`POST /api/orders/:id/payments { outcome: 'success'|'failure', failureReason? }` + `Idempotency-Key`
- success: conditional transition pending→paid (only if not expired) + payment_attempt + `completed_orders_count++` + outbox `order.paid` — one transaction
- failure: payment_attempt(failed) only; order remains pending
- Response returns updated order; < 100 ms, no email work inline

Simulation design: the "provider" is a `PaymentGateway` interface with a `SimulatedGateway` implementation (outcome chosen by the user / request). Shows where a real Stripe adapter would plug in.

## Requirement questions
| # | Question | Proposed assumption | Risk | Decision |
|---|---|---|---|---|
| 1 | After a failed attempt, can the customer retry? | Yes, unlimited retries until expiry. Attempts history visible in order details | med | |
| 2 | Should a failed attempt change status to "failed"? | No — `payment_status` stays `pending` (otherwise it couldn't expire per §7.2). Last attempt result shown separately. Alternative: `failed` as retryable status — document why rejected | med | |
| 3 | Does the 10-min window reset after a failed attempt? | No — always from creation (brief: "after its creation") | low | |
| 4 | Payment arrives at 10:00.5 while sweeper hasn't run yet? | Rejected: guard `expires_at > now()` in the UPDATE. Order shown as expired even before sweeper materialises the status (API computes `effectiveStatus`) | high | |
| 5 | Pay an already-paid order? | 409 `ORDER_ALREADY_PAID`; with same Idempotency-Key → return original success (200) | med | |
| 6 | Who is allowed to pay? | Anyone with the order link (no auth) — documented limitation | low | |
| 7 | Should a simulated provider be async (webhook-like)? | Synchronous simulation is enough; mention in PRODUCTION.md that real providers use async webhooks → needs signature verification + idempotent webhook handler + reconciliation job | med | |
| 8 | Is payment amount validated? | Amount always = order total snapshot; client doesn't send amount | low | |

## Acceptance criteria
- [ ] success → paid/confirmed, paid_at set, outbox event created in same TX, counter incremented
- [ ] failure → attempt stored, status pending, can retry
- [ ] expired (by time, even if status not yet swept) → 409 `ORDER_EXPIRED`
- [ ] **Concurrency:** 5 parallel successful payments → exactly one success; outbox has exactly one `order.paid`
- [ ] **Race:** pay vs expiry sweep at boundary → exactly one wins (test by setting `expires_at` to now ± small delta and running both concurrently)
- [ ] Response doesn't wait for email (email worker stopped → payment still 200)

## Implementation ideas
```sql
UPDATE orders SET payment_status='paid', order_status='confirmed', paid_at=now(), updated_at=now()
WHERE id=$1 AND payment_status='pending' AND expires_at > now()
RETURNING id;
```
0 rows → reload → decide 409 code (`ORDER_EXPIRED` / `ORDER_ALREADY_PAID` / `INVALID_ORDER_STATE`).
`payment_attempts UNIQUE(order_id, idempotency_key)`.

## AI plan
- Before coding: `Use the requirements-analyst subagent on brief §7.2 and this ticket — focus on concurrency and failure edge cases.`
- `/ticket T-401`, then `test-engineer` for the race tests.
- `/review` — specifically ask "find any read-then-write".

## Notes & decisions
_(fill in)_
