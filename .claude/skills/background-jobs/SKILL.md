---
name: background-jobs
description: Worker process design - transactional outbox, polling with FOR UPDATE SKIP LOCKED, leases, retries with backoff, dead letters, expiration sweeper, graceful shutdown. Use when writing anything in apps/server/src/worker or outbox code.
---
# Background jobs

## Processes
- `api.ts` never runs timers for business logic. `worker.ts` runs loops: `expirationSweeper` (every 5s), `outboxRelay` (every 1s), each a pure-ish `runOnce(deps, now)` function + a loop wrapper, so tests call `runOnce` directly.
- N workers may run concurrently; everything below must be safe for that.

## Outbox
Table `outbox_events(id uuid, type text, payload jsonb, status, attempts int, next_attempt_at, locked_until, last_error, created_at)`.
Write the event in the same transaction as the business change.

Claim a batch (lease):
```sql
UPDATE outbox_events SET status='processing', locked_until = now() + interval '30 seconds', attempts = attempts + 1
WHERE id IN (
  SELECT id FROM outbox_events
  WHERE (status='pending' AND next_attempt_at <= now())
     OR (status='processing' AND locked_until < now())   -- crashed worker recovery
  ORDER BY created_at
  LIMIT 10
  FOR UPDATE SKIP LOCKED
)
RETURNING *;
```
Then process each event outside the claim transaction:
- success → `status='done'`
- failure → if attempts >= MAX_ATTEMPTS (5) → `status='dead'`, log error level; else `status='pending', next_attempt_at = now() + backoff(attempts)`, `backoff = min(base * 2^attempts, 5min) + jitter`.
Delivery is **at-least-once** → handlers are idempotent (e.g. email handler checks `notifications_sent(event_id)` or uses event id as Message-ID / dedupe key).

## Email handler
- Builds email from the **order snapshot** (lines, discount, VAT, total, currency).
- Sends via Nodemailer to Mailpit. `EMAIL_FAILURE_RATE` (0..1) env injects failures for demo/tests via a `FlakyTransport` wrapper.

## Expiration sweeper
Conditional bulk update in a transaction, `RETURNING id`, then for those ids release stock/coupon and bump `abandoned_orders_count`. Batch with LIMIT to keep transactions short. Index: `(payment_status, expires_at)`.

## Shutdown
On SIGTERM/SIGINT: stop scheduling new iterations, await the in-flight iteration, close the pg pool, exit. Leases cover hard kills.

## Logging
pino child logger per job: `{ job: 'outbox', eventId, type, attempt }`.
