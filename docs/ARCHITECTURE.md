# Architecture

One TypeScript codebase, two server processes:

- **API** (`apps/server/src/api.ts`): Express HTTP. It is stateless: no timers and nothing in memory between requests.
- **Worker** (`apps/server/src/worker.ts`): the expiration sweeper, plus the outbox relay that sends emails and processes refunds.

PostgreSQL is the single source of truth. It also holds the job queue: the `outbox_events` table and the `expires_at` column on orders. Because of this, any number of API or worker instances can run at once, and a restart loses nothing.

## 1. Production architecture

Solid lines are flows that exist in the code today. Dashed lines and grey boxes exist only in production.

```mermaid
flowchart LR
  B["Browser<br/>React SPA"]
  CDN["CDN / static hosting<br/>built SPA (vite build)"]:::prod
  LB["Load balancer<br/>TLS, health check GET /api/health"]:::prod

  subgraph APIS["API deployment: N stateless instances (src/api.ts)"]
    A1["API instance 1<br/>Express, zod validation"]
    AN["API instance N"]
  end

  subgraph WRK["Worker deployment: scaled separately (src/worker.ts)"]
    WS["Expiration sweeper<br/>every 5 s, batches of 100"]
    WO["Outbox relay<br/>every 1 s, SKIP LOCKED + 30 s lease<br/>handlers: order.paid, order.refunded, refund.requested"]
  end

  PG[("PostgreSQL primary<br/>orders, payment_attempts, refunds,<br/>outbox_events, products, customers")]
  PGR[("Read replica")]:::prod
  MQ[["Message broker<br/>SQS / RabbitMQ"]]:::prod
  OTHER["Other services<br/>analytics, fulfilment"]:::prod
  ESP["Email provider<br/>(local: Mailpit over SMTP)"]
  PSP["Payment / refund provider<br/>(local: simulated gateways)"]
  OBS["Observability<br/>log shipping, metrics, traces, alerts"]:::prod

  B -->|static assets| CDN
  B -->|"REST /api, polls 3 s while payment, refund or email is open"| LB
  LB --> A1 & AN
  A1 & AN -->|"one transaction per change: conditional UPDATEs, outbox INSERT on payment and refund request"| PG
  A1 & AN -.->|"catalog, order list"| PGR
  PG -.->|streaming replication| PGR
  A1 & AN -->|"charge (simulated in-process today)"| PSP
  PSP -.->|"signed webhooks"| LB
  WS -->|"expire overdue orders, release stock"| PG
  WO -->|"claim / complete / retry events"| PG
  WO -->|"confirmation + refund emails"| ESP
  WO -->|"refund (simulated in-process today)"| PSP
  WO -.->|"publish events at scale"| MQ
  MQ -.-> OTHER
  A1 & AN & WS & WO -->|"pino logs (stdout)"| OBS

  classDef prod fill:#eeeeee,stroke:#888,stroke-dasharray:4 3,color:#333
```

| Component          | Responsibility                                                                                                                                                                                                                                                          |
| ------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Web app            | Reads totals only from the server quote. Sends an `Idempotency-Key` on writes. Shows buttons only from `availableActions`. Polls every 3 s while an order is awaiting payment or a refund is pending; the order page also polls until its emails are sent or dead.      |
| API instances      | Validate input. Run each business change as one transaction, with conditional `UPDATE`s for status and stock. A successful payment and a refund request also write their `outbox_events` row in that transaction. Never wait on email or the refund provider.           |
| Expiration sweeper | Expires pending orders past `expires_at` (DB clock). Releases stock and the coupon, and increments `abandoned_orders_count`. Safe to run on several workers at once.                                                                                                    |
| Outbox relay       | Delivers each event at least once. Retries with backoff and jitter, and marks an event dead after 5 attempts. A lease plus an `attempts` fence recovers events from crashed workers.                                                                                    |
| PostgreSQL         | System of record and queue. Integrity rules are database constraints: status pairs, money arithmetic within a row (order totals = sum of lines is checked by integration tests, not the database), one success per order, one active refund, one live order per coupon. |

## 2. Implemented locally / simulated / needed for production

| Component            | Implemented locally                                                                                                                                                                                              | Simulated                                                                                                 | Needed for production                                                                                                                                                    |
| -------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| API                  | Express, stateless; graceful shutdown on SIGTERM. `GET /api/health` checks the DB.                                                                                                                               | —                                                                                                         | N instances behind a load balancer with TLS. Add auth, rate limiting, CORS and security headers.                                                                         |
| Worker               | Separate process (`npm run dev` starts it). Job loops survive a failing iteration. Graceful shutdown finishes the in-flight iteration.                                                                           | —                                                                                                         | A separate deployment with ≥ 2 replicas (already safe: SKIP LOCKED and leases). Add a liveness probe, which doesn't exist yet. Autoscale on outbox backlog.              |
| PostgreSQL           | Postgres 16 in Docker. Forward-only SQL migrations, serialised with an advisory lock.                                                                                                                            | —                                                                                                         | Managed Postgres with backups, point-in-time recovery and a connection pooler. Run migrations as a release step (expand/contract).                                       |
| Read replica         | —                                                                                                                                                                                                                | —                                                                                                         | Optional: only for catalog and order-list reads. Order details and writes stay on the primary (polling must not read stale status).                                      |
| Scheduler for expiry | Sweeper loop in the worker. The deadline lives in `orders.expires_at`, not in timers.                                                                                                                            | —                                                                                                         | Same design. Alert on sweeper lag.                                                                                                                                       |
| Queue                | Transactional outbox table, polled with `FOR UPDATE SKIP LOCKED`. Retries, backoff, dead letters.                                                                                                                | —                                                                                                         | Enough at current scale. Add a broker only when other services need the events or polling gets too heavy. A tool to re-run dead events. A cleanup job for `done` events. |
| Email                | Nodemailer → Mailpit. Message-ID taken from the event id.                                                                                                                                                        | Failures injected with `EMAIL_FAILURE_RATE` (temporary SMTP 421).                                         | An email provider (SES, Postmark…), bounce/complaint webhooks, sender domain setup (SPF/DKIM).                                                                           |
| Payments             | Idempotent `POST /orders/:id/payments`, deadline guard, attempt history.                                                                                                                                         | `SimulatedGateway` returns the outcome the customer chose, synchronously, inside the payment transaction. | Real payment provider: charge outside the DB transaction, confirm with a signed, idempotent webhook, and run a reconciliation job.                                       |
| Refunds              | Request in the API (202). Processing in the worker through the outbox. A dead-letter hook returns the order to `paid`.                                                                                           | `SimulatedRefundGateway`: `REFUND_DECLINE_RATE`, `REFUND_DELAY_MS`.                                       | Real provider refund API, with the refund id as the idempotency key. Provider webhooks.                                                                                  |
| Identity             | Customer looked up by email. Email kept out of URLs and logs (A-20).                                                                                                                                             | Demo customer picker (dev only, `/api/demo/customers`).                                                   | Authentication and authorisation. Today anyone who knows an email or order id can see that customer's orders (A-20, A-25).                                               |
| Observability        | pino logs: JSON when `NODE_ENV` is not `development`, pretty-printed in development. Order-level lines carry `orderId`. The request log has method, URL, status and duration (the order id only inside the URL). | —                                                                                                         | Log shipping. Metrics: outbox backlog, dead events, sweeper lag, payment success rate. Tracing and alerting.                                                             |
| Frontend hosting     | Vite dev server that proxies `/api`.                                                                                                                                                                             | —                                                                                                         | Static build on a CDN, under the same origin as the API or with CORS configured.                                                                                         |

## 3. Sequence diagrams

### 3.1 Payment → outbox → confirmation email (with retry)

```mermaid
sequenceDiagram
  autonumber
  participant UI as Web app
  participant API as API instance
  participant DB as PostgreSQL
  participant R as Outbox relay (worker)
  participant M as Email provider

  UI->>API: POST /api/orders/:id/payments, Idempotency-Key, outcome success
  API->>DB: BEGIN, pg_advisory_xact_lock(order, key), look up key for replay
  API->>API: gateway.charge() (simulated)
  API->>DB: UPDATE orders SET paid WHERE pending AND expires_at > now()
  API->>DB: INSERT payment_attempts, completed_orders_count + 1
  API->>DB: INSERT outbox_events order.paid (dedupe_key order.paid:id)
  API->>DB: COMMIT
  API-->>UI: 201 attempt + order (email status pending)

  loop every 1 s
    R->>DB: claim due events FOR UPDATE SKIP LOCKED, status processing, attempts + 1, lease 30 s
  end
  R->>DB: load order snapshot
  R->>M: send confirmation, Message-ID from event id
  alt temporary error (e.g. SMTP 421, timeout)
    M-->>R: error
    R->>DB: status pending, retry after 2 s x 2^(attempt-1) + up to 25% jitter, capped at 5 min before jitter (6.25 min with it)
    Note over R,DB: next poll after the backoff repeats steps 9-11. Failing attempt 5 marks the event dead.
  else permanent error (SMTP 5xx)
    M-->>R: error
    R->>DB: status dead, last_error
  else accepted
    M-->>R: ok
    R->>DB: status done, processed_at (only WHERE attempts = claimed attempt)
  end
  Note over R,DB: If the worker dies mid-send, the lease expires and another relay re-claims the event. At least once: a duplicate keeps the same Message-ID.

  UI->>API: GET /api/orders/:id (polls every 3 s until email is sent or dead)
  API-->>UI: notifications with type, status, attempts
```

### 3.2 Payment vs expiry at the deadline

Both sides change the order with a conditional statement on the same row, and the database decides which one wins. `now()` is the start time of each transaction, on the database clock (A-10, A-21).

```mermaid
sequenceDiagram
  participant P as Payment tx (API)
  participant O as orders row (expires_at = T)
  participant S as Sweeper tx (worker)

  alt payment transaction started before T and reaches the row first
    P->>O: UPDATE SET paid WHERE pending AND expires_at > now() (1 row, row locked)
    S->>O: SELECT WHERE pending AND expires_at <= now() FOR UPDATE SKIP LOCKED
    O-->>S: locked row skipped, not waited for
    P->>O: COMMIT, paid_at earlier than expires_at
    Note over S,O: The next sweep finds the order no longer pending. It is never expired.
  else sweeper locks the row first
    S->>O: SELECT FOR UPDATE SKIP LOCKED, then UPDATE SET expired, cancelled
    P->>O: UPDATE SET paid WHERE pending AND expires_at > now()
    Note over P,O: waits for the row lock (lock_timeout 5 s, else 503 SERVICE_BUSY)
    S->>O: release stock, abandoned_orders_count + 1, COMMIT
    O-->>P: WHERE re-checked on the new row version: expired, so 0 rows
    P->>P: ROLLBACK, 409 ORDER_EXPIRED, no attempt stored
  else payment transaction starts after T, before any sweep
    P->>O: UPDATE WHERE pending AND expires_at > now() (0 rows)
    P->>P: ROLLBACK, 409 ORDER_EXPIRED
    Note over P,O: Reads already show effectivePaymentStatus expired. The sweeper persists it later.
  end
```

A simulated _failed_ payment goes through the same guard (`WHERE pending AND expires_at > now()`), so no failed attempt is ever recorded after the deadline either.

## 4. Payment status state diagram

```mermaid
stateDiagram-v2
  [*] --> pending: POST /api/orders reserves stock and coupon, expires_at = now() + 10 min
  pending --> pending: failed payment attempt, recorded, before the deadline
  pending --> paid: successful payment before expires_at
  pending --> expired: sweeper after expires_at releases stock and coupon
  paid --> refund_pending: POST /api/orders/id/refunds
  refund_pending --> refunded: provider succeeded, worker
  refund_pending --> paid: provider declined, or retries exhausted
  expired --> [*]
  refunded --> [*]
```

- Every arrow after the first is one conditional `UPDATE ... WHERE payment_status = <expected>` that checks the affected row count. The first is the order `INSERT`, in the same transaction as the conditional stock `UPDATE`.
- `payment_status` and `order_status` change together. The `orders_status_pair` CHECK allows only these pairs:

  | `payment_status` | `order_status`     |
  | ---------------- | ------------------ |
  | `pending`        | `awaiting_payment` |
  | `paid`           | `confirmed`        |
  | `refund_pending` | `confirmed`        |
  | `refunded`       | `refunded`         |
  | `expired`        | `cancelled`        |

- A `pending` order past `expires_at` is returned as effectively `expired` before the sweeper runs.
- Customer counters:
  - `→ paid` increments `completed_orders_count`;
  - `→ expired` increments `abandoned_orders_count`;
  - refunds change neither (A-11).

## 5. Technical decisions

| Decision                                                                                                                                   | Alternatives                                                                     | Why                                                                                                                                                                                                                                                                                                          |
| ------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| API and worker as two processes from one codebase                                                                                          | Microservices; jobs inside the API process                                       | Different workloads, scaled and restarted separately. Shared code and types without the cost of a distributed system.                                                                                                                                                                                        |
| PostgreSQL with explicit SQL (`pg`)                                                                                                        | ORM (Prisma, TypeORM); MongoDB                                                   | Correctness depends on exact SQL: conditional updates, `SKIP LOCKED`, partial unique indexes, CHECK constraints. An ORM would hide it. The data is relational and needs transactions.                                                                                                                        |
| State changes only via conditional `UPDATE ... WHERE status = expected` plus a row-count check                                             | Read-then-write; `SERIALIZABLE` with retries; version column                     | One statement is atomic on every instance. Losing a race returns 0 rows (→ 409) instead of a corrupt state.                                                                                                                                                                                                  |
| Deadline in `orders.expires_at`, judged by the DB clock in the payment's own `UPDATE`                                                      | `setTimeout` in the API; a delayed message per order; app server clock           | Survives restarts and works on any number of instances, with a single clock. Payments are rejected on time even if the sweeper lags.                                                                                                                                                                         |
| Polling sweeper in the worker (`FOR UPDATE SKIP LOCKED`, batches)                                                                          | Per-order timers; pg_cron; a scheduler service                                   | No new infrastructure. Several workers never expire the same order twice. Catches up after downtime in one run.                                                                                                                                                                                              |
| Transactional outbox in Postgres                                                                                                           | Send email in the request handler; publish to a broker after commit (dual write) | The event commits with the payment or not at all. A slow or broken mail server never delays or undoes a payment. No lost notifications.                                                                                                                                                                      |
| Outbox lease via `next_attempt_at` + `attempts` as fencing token                                                                           | Holding a row lock while sending; leader election; advisory locks                | No transaction stays open while the handler runs. A crashed worker's events come back after 30 s. A stale worker can't overwrite a newer claim.                                                                                                                                                              |
| At-least-once delivery with a stable Message-ID; dead after 5 attempts; SMTP 5xx dead at once                                              | Exactly-once (not possible with SMTP); retrying forever                          | Honest guarantee: a duplicate can be detected by its Message-ID. Permanent errors don't waste retries.                                                                                                                                                                                                       |
| Refund processing as an outbox event handled in the worker                                                                                 | Calling the provider inside the request                                          | The request returns 202 quickly. Provider errors are retried. A dead-letter hook moves the order back to `paid` so it never sticks in `refund_pending`.                                                                                                                                                      |
| Idempotency keys: advisory transaction lock on (scope, key), key stored on the order / attempt / refund row, unique constraint as backstop | Unique constraint only; Redis                                                    | A concurrent duplicate waits, then replays the stored result. A reused key with a different request gets 422 (orders: request hash; payments: outcome and reason; refunds have no body). Required on payments and refunds, optional on order creation (the web app always sends one). No new infrastructure. |
| Stock and coupon reserved at order creation; released by expiry                                                                            | Decrement stock on payment                                                       | The customer can't pay for something sold out in the meantime. Expiry gives it back. A partial unique index makes a coupon single-use without extra columns (A-06, A-07).                                                                                                                                    |
| Money as integer minor units (`bigint`), per-line half-up rounding, discount before VAT, snapshots on the order                            | Floats/decimals; recomputing from current prices                                 | Exact, reconcilable totals. CHECK constraints catch arithmetic errors within a row; order totals = sum of lines is covered by integration tests. A placed order never changes when catalog prices or coupons change.                                                                                         |
| Statuses as `text` + CHECK, not enums                                                                                                      | Postgres enums                                                                   | A forward-only migration can swap a CHECK inside one transaction. A new enum value can't be used in the transaction that adds it.                                                                                                                                                                            |
| `lock_timeout` 5 s → 503 `SERVICE_BUSY`                                                                                                    | Waiting indefinitely                                                             | A stuck transaction can't hang requests. Nothing is stored, so the client can retry with the same key.                                                                                                                                                                                                       |
| Shared zod schemas and pricing in `packages/shared`                                                                                        | Duplicated types in the web app; OpenAPI codegen                                 | One definition of each request and response for both sides. The web app never computes money: totals come from the server quote.                                                                                                                                                                             |
| Keyset pagination for "my orders", via `POST /api/orders/search`                                                                           | Offset pagination; `GET ?email=`                                                 | Stable pages while new orders arrive. The email stays out of URLs and access logs (A-20).                                                                                                                                                                                                                    |
| Web app polls every 3 s while an order is pending or a refund or email is unsettled                                                        | WebSockets / server-sent events                                                  | Stateless API, no sticky sessions. Polling stops by itself once the order settles; a pending order polls for at most its 10-minute payment window.                                                                                                                                                           |
