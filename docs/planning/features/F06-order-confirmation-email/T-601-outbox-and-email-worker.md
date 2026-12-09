# T-601 — Transactional outbox & confirmation email with retries
**Feature:** F06 Confirmation email · **Priority:** P0 · **Estimate:** 45 min · **Day/Block:** D2 1:45 · **Depends on:** T-401, T-501

## Context
Brief §7.3: email after successful payment, with order details; must not delay payment; failures must not affect payment/order; handle temporary failures without losing notifications; simulated locally.

## Scope
- `outbox_events` written in the payment transaction (T-401)
- Outbox relay loop in worker: claim batch with `FOR UPDATE SKIP LOCKED` + lease, dispatch by `type` to handlers, retry with exponential backoff + jitter, `dead` after 5 attempts
- `OrderPaidEmailHandler`: render HTML + text email (lines, qty, unit price, discount, VAT, total, currency, order id) from DB snapshot; send via Nodemailer → Mailpit
- `FlakyTransport` wrapper: `EMAIL_FAILURE_RATE=0.5` to demonstrate retries
- `GET /api/orders/:id` exposes `notifications: [{type, status, attempts}]` (nice for UI/demo)

## Requirement questions
| # | Question | Proposed assumption | Risk | Decision |
|---|---|---|---|---|
| 1 | Delivery guarantee? | At-least-once; duplicate email possible in rare crash-after-send case → dedupe via event id (Message-ID header = event id, plus `done` check) | med | |
| 2 | How many retries, what backoff? | 5 attempts: ~2s, 4s, 8s, 16s, 32s (+jitter), cap 5 min. Prod: longer (hours) | low | |
| 3 | What after final failure? | `dead` status, error log/alert; manual replay endpoint or script (`npm run outbox:replay <id>`) — P2 | med | |
| 4 | Which emails besides confirmation? | Confirmation required; refund confirmation optional (same mechanism) | low | |
| 5 | Email language/currency format? | English; currency formatted with `en-GB`/`en-IE` locale | low | |
| 6 | Send to customer's email at the time of order or current? | Snapshot email on order | low | |
| 7 | Permanent vs temporary errors (invalid address vs SMTP down)? | Classify: 5xx permanent → dead immediately; network/4xx → retry. Document even if simplified | low | |

## Acceptance criteria
- [ ] Payment response returns before email is sent (worker can be stopped entirely)
- [ ] With Mailpit stopped → payment ok, event retries; start Mailpit → email arrives (no loss)
- [ ] With `EMAIL_FAILURE_RATE=1` → event ends `dead` after 5 attempts; order stays `paid`
- [ ] Two relay instances → each email sent once (claim test)
- [ ] Crash after claim (lease expiry) → event picked up again

## Implementation ideas
See skill `background-jobs` for the claim SQL. Handlers registry: `Record<EventType, (event) => Promise<void>>`. Inject `now` and transport for tests.

## Tests
`processOutboxBatchOnce()` with fake transport: success → done; failure → pending + next_attempt_at in the future + attempts=1; 5 failures → dead; concurrent claims don't overlap.

## AI plan
- Research step (log it!): `Compare for this project: transactional outbox in Postgres vs BullMQ (Redis) vs pg-boss. Criteria: atomicity with payment TX, infra, multi-instance, ops. Give a recommendation table.` → you decide → DECISIONS.
- `/ticket T-601`; `code-reviewer`; demo the Mailpit-stop scenario and screenshot for README.

## Notes & decisions
_(fill in)_
