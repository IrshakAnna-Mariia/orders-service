# Testing

Brief §8.5 asks for test _scenarios_ and _approach_ over coverage. This document explains which risks are tested,
where, why, and what is deliberately left out.

## Running the tests

```bash
docker compose up -d   # Postgres 16 + Mailpit
npm test               # shared unit tests, then server integration tests
npm run test -w packages/shared   # pricing/coupons only, no database needed
```

- Server tests run against a **real Postgres database**, `orders-service_test`, on the same server as `DATABASE_URL`.
  `test/globalSetup.ts` drops and re-creates the schema from the migrations once per run, so every run starts
  from a clean schema built by the same forward-only migrations as production.
- If Postgres is not reachable, the run stops immediately with a message saying how to start it. If your Postgres is
  published on another port (`POSTGRES_PORT`), point `DATABASE_URL` in `.env` (or `TEST_DATABASE_URL`) at it.
- Test files share one database, so they run sequentially (`fileParallelism: false`). Inside a file, tests run
  concurrently against the pool wherever a scenario needs it.
- Isolation without truncation: every test creates its own customers, products and coupons with random ids
  (`test/helpers/fixtures.ts`). Seed rows are never changed, and assertions only look at the test's own rows. This
  matters for the sweeper and the outbox relay, which process _every_ due row in the database.
- The outbox test "delivers through real SMTP to Mailpit" also needs Mailpit (`docker compose up -d` starts it).

## Test pyramid

| Layer           | Where                                                                            | Tests | What                                                                                                                                                                              | Why this layer                                                                                                 |
| --------------- | -------------------------------------------------------------------------------- | ----: | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| Unit            | `packages/shared/src/*.test.ts`                                                  |   155 | Pricing table (VAT, coupons, per-line half-up rounding), seeded property invariants with a BigInt oracle, coupon eligibility, zod schemas, `effectiveStatus` / `availableActions` | Pure money and state logic: highest bug density, milliseconds to run, shared by API and UI                     |
| Schema          | `apps/server/test/schema.test.ts`                                                |    36 | CHECK / UNIQUE / FK constraints: status pairs, reconciling totals, one live order per coupon, one success per order, outbox dedupe                                                | The database is the last line of defence; constraints have to reject what the code should never write          |
| API integration | `orders`, `payments`, `refunds`, `customers`, `products`, `orderList`, `health`  |   110 | HTTP contract via supertest on `createApp()` (no port), error codes, idempotency replays, "nothing written" on every rejection                                                    | Transactions, conditional UPDATEs and constraints can't be trusted on mocks                                    |
| Concurrency     | the `— concurrency` describes, `expiration.test.ts` races, outbox crash recovery |    17 | Parallel requests and workers on real row locks (details below)                                                                                                                   | The exact risks in brief §5; most production incidents in this domain are races                                |
| Worker          | `expiration.test.ts`, `outbox.test.ts`, `refunds.test.ts`                        |    28 | Sweeper, outbox relay (retry, backoff, dead letter, lease), refund processing                                                                                                     | Background behaviour tested by calling `runOnce`-style functions directly: no sleeping, no running worker loop |
| Frontend        | —                                                                                |     0 | Not tested (see below)                                                                                                                                                            |                                                                                                                |
| E2E             | —                                                                                |     0 | Not tested (see below)                                                                                                                                                            |                                                                                                                |

Server total: 191 tests, about 7 s. Shared: 155 tests, under 1 s.

## Critical scenarios

| #   | Scenario                                                                             | Test                                                                                                                                                                                                                                                                                                                                                       | Why it matters                                                                                                                                                                                                                                     |
| --- | ------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | Pricing table                                                                        | `pricing.test.ts`: `calculatePrice` cases C01–C20+, invariants over seeded random carts, `roundHalfUpDiv` against a BigInt oracle                                                                                                                                                                                                                          | Money is the most expensive place to be wrong. Rounding per line vs per order, discount before VAT, and 23% IE VAT all change the total by a penny in edge cases; the table pins each rule and the invariants catch what the table didn't think of |
| 2   | Create order with coupon → totals match the quote                                    | `orders.test.ts` "creates the order with snapshots; totals equal the quote; stock and coupon are reserved"                                                                                                                                                                                                                                                 | The customer agrees to the review screen's total. If quote and order were computed differently, we would charge a different amount from the one shown                                                                                              |
| 3   | Unknown email → 404, nothing written                                                 | `orders.test.ts` "404 for an unknown email, nothing written" (order, item and stock counts unchanged)                                                                                                                                                                                                                                                      | Proves validation happens before any write in the transaction; a half-written order would reserve stock for nobody                                                                                                                                 |
| 4   | Last item: N parallel orders → 1 success                                             | `orders.test.ts` "last item: 8 parallel orders → exactly one 201, seven 409; stock exactly 0, one order row"                                                                                                                                                                                                                                               | Classic oversell race (brief §5). Read-then-write passes every serial test and fails here (see mutation checks)                                                                                                                                    |
| 5   | Double payment in parallel → 1 paid, 1 outbox event                                  | `payments.test.ts` "6 parallel payments with different keys → exactly one success; one order.paid; counter +1"; "5 parallel requests with the same key …"                                                                                                                                                                                                  | Double click or retry must never charge twice, send two confirmations or double-count `completedOrdersCount`                                                                                                                                       |
| 6   | Pay after deadline (still `pending`) → 409 `ORDER_EXPIRED`                           | `payments.test.ts` "ORDER_EXPIRED past the deadline even before the sweeper ran"; `expiration.test.ts` "payment vs expiration sweep at the deadline" (10 rounds, exactly one of paid/expired)                                                                                                                                                              | The sweeper runs every few seconds, so there is always a window where an order is overdue but still stored as `pending`. The deadline is enforced in the payment's own UPDATE (DB clock), not by the sweeper (A-10, A-21)                          |
| 7   | Expiration sweep releases stock and coupon once; idempotent; parallel-safe           | `expiration.test.ts`: "expires a lapsed order …", "running it twice changes nothing more", "two workers in parallel: every order expired exactly once", "coupon released exactly once" (sweeps after the coupon moved to a new order never free it), "expiration sweep vs a new order reusing the coupon" (10 rounds, never two live orders on one coupon) | Releasing stock twice silently creates inventory; freeing a coupon held by a newer order makes it reusable. Several workers may run at once, and a worker may restart in the middle of a sweep                                                     |
| 8   | Payment succeeds while email is failing → order paid; outbox retried; dead after max | `outbox.test.ts` "failure → pending, attempts 1, next_attempt_at in the future", "max attempts → dead; the order stays paid", "EMAIL_FAILURE_RATE=1 (FlakyMailer) → dead after max attempts, order still paid", "a permanent SMTP error (5xx) → dead on the first attempt"                                                                                 | A broken SMTP server must never block or roll back a payment. The API has no mailer dependency at all; the email is an `order.paid` outbox row written in the payment transaction (brief §7.3, A-12)                                               |
| 9   | Refund only from paid; double refund → one                                           | `refunds.test.ts` "409 ORDER_NOT_PAID for a pending / lapsed / expired order", "409 REFUND_IN_PROGRESS … ORDER_ALREADY_REFUNDED", "5 parallel refund requests (different keys) → exactly one refund"                                                                                                                                                       | Refunding money that was never taken, or refunding twice, is a direct financial loss                                                                                                                                                               |

Other concurrency and failure tests worth knowing about:

- **Same coupon, 5 parallel orders** → one wins, four get `422 COUPON_ALREADY_USED` (`orders.test.ts`).
- **Opposite line order in parallel does not deadlock** (`orders.test.ts`): products are locked in id order.
- **503 `SERVICE_BUSY` instead of hanging** when a row stays locked (`orders.test.ts`, `payments.test.ts`):
  `lock_timeout` bounds every request.
- **Payment transaction is atomic**: if the outbox insert fails, nothing of the payment is kept (`payments.test.ts`).
- **Outbox: 3 relays in parallel never send one event twice; a crashed claim is re-claimed after its lease; the
  crashed worker's late finish is rejected (fencing)** (`outbox.test.ts`).
- **Refund provider decline or technical error never leaves an order stuck in `refund_pending`** (`refunds.test.ts`).

## Determinism

- **Time is controlled through the database, not fake timers.** All deadlines use the DB clock (`now()`), so tests
  move `created_at` / `expires_at` / `next_attempt_at` into the past with an UPDATE (`lapse()`, `makeDue()`). No test
  waits for a real deadline to pass.
- **Workers are tested one pass at a time** (`runExpirationSweepOnce`, `processOutboxBatchOnce`). The worker's
  polling loop is not started in tests.
- **Randomness is injected**: backoff jitter takes `random: () => 0.5`; the flaky mailer and refund gateway take
  their failure rate as a parameter.
- **Fakes only at the process edge**: the mail transport and the refund provider are fakes (plus one real SMTP test
  against Mailpit). The database is never mocked.
- **The few deliberate sleeps**:
  - The two race tests (pay vs sweep, sweep vs coupon reuse) stagger both sides by 0–8 ms per round, so different
    rounds land on different sides of the race. They assert only invariants that must hold _whichever side wins_
    (exactly one of paid/expired; never two live orders on a coupon). Their pass/fail result does not depend on
    timing; only which branch runs does. A local run of the coupon race hit both branches (6 created, 4 rejected).
  - The fake mailer can be slowed down to widen the window in the parallel-relay test.
  - The Mailpit test polls the Mailpit API (up to 20 × 100 ms) because SMTP delivery is asynchronous.

## Do the tests catch real bugs? (mutation checks)

Guards were deliberately removed in production code, the relevant tests were run, and the change was reverted
(T-901). This answers the question "would a test fail if this safeguard disappeared?".

| Mutation                                                                             | Result                                                                                                                                                                    |
| ------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Payment: drop `AND expires_at > now()` from the conditional UPDATE                   | **Caught** by "ORDER_EXPIRED past the deadline even before the sweeper ran". The pay-vs-sweep race test passes, as expected: it checks mutual exclusion, not the deadline |
| Order creation: drop the stock condition from the reserving UPDATE only              | **Survives**, by design: `buildDraft` already locks the product rows `FOR UPDATE` and checks stock under the lock. The conditional UPDATE is a second guard               |
| Drop both the shortage check and the stock condition                                 | **Caught**: last-item race, `409 INSUFFICIENT_STOCK`, quote stock warning                                                                                                 |
| Drop the row lock _and_ the stock condition (plain read-then-write)                  | **Caught** by the last-item race (oversell)                                                                                                                               |
| Drop only the row lock, keep the conditional UPDATE                                  | No oversell (the UPDATE guard holds), but **caught** by "opposite line order in parallel does not deadlock": the id-ordered lock is what prevents deadlocks               |
| Outbox: drop lease fencing (`AND status = 'processing' AND attempts = $2`) on finish | **Caught** by both crash-recovery / fencing tests                                                                                                                         |
| Make `orders_coupon_live_uq` non-unique                                              | **Caught** by the schema test only: on the API path the coupon row lock already serialises coupon use, and the index is the backstop                                      |

## Intentionally not tested

| What                                                        | Why not                                                                                                                                                            | What would cover it                                                                                                                                                 |
| ----------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Frontend (React)                                            | Time-boxed. The UI renders server-computed totals and server-provided `availableActions`, so the money and state rules it shows are tested in `shared` and the API | React Testing Library: checkout shows the server quote's totals; order page renders exactly the actions in `availableActions`; polling stops when the order settles |
| End-to-end in a browser                                     | Slow and flaky compared to what it would add on top of the API tests                                                                                               | Playwright happy path: identify → cart → place → pay → confirmation email in Mailpit → refund                                                                       |
| Worker loop, scheduling and graceful shutdown (`worker.ts`) | Thin wiring around the tested one-pass functions; testing it would need real waiting                                                                               | A smoke test that starts the worker, sends SIGTERM and checks that the current batch finishes                                                                       |
| Load / performance, index usage at volume                   | Out of scope for the assessment                                                                                                                                    | k6 against the API with a large seeded dataset; `EXPLAIN` checks on the sweeper and order-list queries                                                              |
| Real payment / refund / email providers                     | Simulated by design (brief); only SMTP is exercised for real, via Mailpit                                                                                          | Provider sandbox contract tests                                                                                                                                     |
| Clock skew between instances                                | All deadline decisions use one clock, the database's (`now()`), so app-server clocks don't matter                                                                  | —                                                                                                                                                                   |
| Migration rollback                                          | Migrations are forward-only by decision                                                                                                                            | —                                                                                                                                                                   |
| Email HTML rendering across mail clients                    | Visual concern; content (recipient, subject, total) is asserted                                                                                                    | Litmus-style rendering checks                                                                                                                                       |
| Coverage percentage                                         | No target, not measured: we chose scenarios over coverage (T-901 Q2). A coverage number would not show whether the races above are tested                          | `@vitest/coverage-v8` for information, if wanted                                                                                                                    |
