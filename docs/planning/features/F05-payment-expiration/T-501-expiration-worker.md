# T-501 — Worker process & automatic payment expiration
**Feature:** F05 Expiration · **Priority:** P0 · **Estimate:** 45 min · **Day/Block:** D2 1:00 · **Depends on:** T-401

## Context
Brief §7.2: unpaid for 10 min → payment status "expired", must not depend on customer activity or browser. §5: operations independent of API requests; restarts; multiple instances.

## Scope
- `apps/server/src/worker.ts`: starts loops (expiration sweeper every 5s, outbox relay — T-601, refunds — T-701), graceful shutdown, structured logs
- `runExpirationSweepOnce(db)`: in a transaction, `UPDATE orders SET payment_status='expired', order_status='cancelled' WHERE payment_status='pending' AND expires_at <= now() RETURNING id` (LIMIT batch via CTE), then release stock + coupon, `abandoned_orders_count++`, optional outbox `order.expired`
- API read model: `effectiveStatus` so UI never shows "pending" after deadline even if sweeper lags

## Requirement questions
| # | Question | Proposed assumption | Risk | Decision |
|---|---|---|---|---|
| 1 | Acceptable lag between 10:00 and status change? | ≤ sweep interval (5s). Exactness guaranteed by payment guard + effectiveStatus anyway | low | |
| 2 | Notify customer on expiry (email)? | Not required; optional outbox event `order.expired` (P2) | low | |
| 3 | Does expiry count as "abandoned" (`abandonedOrdersCount++`)? | Yes — the most plausible meaning of that field | med | |
| 4 | Expired order: can it be revived/paid later? | No — customer creates a new order | low | |
| 5 | Worker down for an hour, then restarts? | Sweeper catches up on all overdue orders on first run (batching) — no work lost because state is in DB | med | |
| 6 | Why not a delayed job per order (BullMQ delay / pg-boss startAfter)? | Possible & more precise, but needs extra infra; sweeper is simpler, idempotent and self-healing. Mention as alternative at scale (+ keep sweeper as safety net) | — | |

## Acceptance criteria
- [ ] Order created, not paid → after ≤ 10m+5s status `expired` with browser closed
- [ ] Stock and coupon released exactly once (run sweep twice → no double release)
- [ ] Two worker instances in parallel → no double processing (test calling `runOnce` concurrently)
- [ ] Worker restart doesn't lose expirations
- [ ] Demo helper: env `PAYMENT_TTL_SECONDS` (default 600) to show expiry in 30s during demo — documented

## Implementation ideas
- Concurrency safety comes from the conditional UPDATE: second worker's UPDATE matches 0 rows for already-expired ones. Releasing stock uses the RETURNING ids from *its own* update → no double release.
- `for (;;) { await runOnce(); await sleep(interval) }` with `AbortController` for shutdown; catch & log errors per iteration (worker must not die on one bad iteration).
- In prod: run as separate deployment; could use a leader-elected cron or pg advisory lock — mention.

## Tests
Unit-ish integration: insert order with `expires_at = now() - 1s`, call `runExpirationSweepOnce`, assert state, stock, coupon, counter; call twice → idempotent; run 2 in parallel.

## AI plan
- Skill `background-jobs` drives the design. Watch for AI adding `node-cron`/`setTimeout` in api.ts → reject & log.
- Interview learning: ask Claude "explain what happens in Postgres when two transactions run this UPDATE concurrently" — write the answer in your own words into Notes.

## Notes & decisions
_(fill in)_
