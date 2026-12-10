# orders-service — Orders module

An Orders module for an existing UK/IE e-commerce app, where customers and products are already seeded:

- **Checkout:** browse and add to cart, review a server-side quote (VAT by delivery country, personal coupons), then place an order that reserves stock.
- **Payment:** simulate a successful or failed payment. Unpaid orders expire after 10 minutes, even with the browser closed.
- **After payment:** get a confirmation email (delivered at least once, with retries) and request a full refund (processed in the background).
- **Order list:** see your orders with live statuses.

**Stack:**

- Node 22 + TypeScript.
- Express 5 API and a separate worker process.
- PostgreSQL 16 (`pg` with plain SQL migrations).
- React 18 + Vite + TanStack Query + Tailwind.
- zod schemas shared by API and web.
- Vitest + supertest against a real Postgres.
- Docker Compose for Postgres and Mailpit.

## Quick start

You need **Node 20+** (22 recommended, see `.nvmrc`) and **Docker**.

```bash
cp .env.example .env
docker compose up -d        # Postgres :5432 (dev + test DBs) and Mailpit (SMTP :1025, UI :8025)
npm install
npm run db:migrate
npm run db:seed             # seeded customers, coupons and products (apps/server/seed/*.json)
npm run dev                 # API + worker + web in one terminal
```

| What                  | URL                              |
| --------------------- | -------------------------------- |
| Web app               | http://localhost:5173            |
| API (health check)    | http://localhost:3000/api/health |
| Mailpit (sent emails) | http://localhost:8025            |

## 2-minute demo

**Setup.**

1. In `.env`, set `PAYMENT_TTL_SECONDS=60` (orders expire after 1 minute) and `EMAIL_FAILURE_RATE=0.6` (60 % of email sends fail with a temporary error).
2. Run `npm run db:reset` for fresh stock and unused coupons.
3. Restart `npm run dev`.

**Demo customers** (pick one under "Demo customers" on the start page, or type the email):

| Customer      | Email                    | Ships to / pays in | Coupons                                                                |
| ------------- | ------------------------ | ------------------ | ---------------------------------------------------------------------- |
| Oliver Smith  | oliver.smith@example.com | GB, GBP (20 % VAT) | `WELCOME10` (10 %, all), `SOFA20` (20 %, furniture), `OLD15` (expired) |
| Aoife Murphy  | aoife.murphy@example.ie  | IE, EUR (23 % VAT) | `TECH15` (15 %, electronics), `FREEBIE` (100 %)                        |
| Harry Jones   | harry.jones@example.com  | GB, EUR            | none; can't buy the GBP-only Smart Kettle                              |
| Siobhan Kelly | siobhan.kelly@example.ie | IE, GBP (23 % VAT) | `HALF12` (12.5 %, rounding demo)                                       |

**Script.**

1. **Order and coupon (0:00).**
   - As **Oliver**, add the _Oslo 3-Seater Sofa_ and 2 × _Noise-Cancelling Headphones_, then open the cart.
   - Type `OLD15`: you get an inline "expired" error.
   - Pick the `SOFA20` chip: only the sofa line is discounted. All amounts come from the server quote.
   - Click **Place order**.
2. **Payment (0:30).** On the order page a 60 s countdown is running.
   - Click **Simulate failed payment**: the attempt appears in the timeline and the order stays pending.
   - Click **Simulate successful payment**: the order is paid and confirmed.
3. **Email with retries (0:45).** The timeline's email badge shows _Retrying (attempt n)_ until it says _Sent_. Open Mailpit to see the confirmation. A failed email never affects the payment.
4. **Refund (1:00).** Click **Request full refund** and confirm. The status goes _refund pending_ → _refunded_, and a refund email arrives in Mailpit.
5. **Expiry (1:15).**
   - Switch to **Aoife** and order the _55" 4K Smart TV_ with `TECH15`. Don't pay, and close the tab.
   - About 60 s later, reopen http://localhost:5173 and identify as Aoife again (the session is per tab). Under My orders the order is _expired_. Its stock is back and `TECH15` is usable again.
6. **Mailpit down (1:30).**
   - Run `docker compose stop mailpit`, then pay a new order.
   - The email shows _Retrying_, but the payment is unaffected.
   - Run `docker compose start mailpit` within about 20 s: the email goes _Sent_.
   - Leave it stopped longer and it ends _Failed after 5 attempts_ (retries after about 2, 4, 8 and 16 s). The order stays paid.

**Other settings.**

- `REFUND_DECLINE_RATE=1` shows a declined refund: the order goes back to paid with the reason.
- `REFUND_DELAY_MS=5000` keeps _refund pending_ on screen longer.
- Restore the defaults afterwards: `PAYMENT_TTL_SECONDS=600`, `EMAIL_FAILURE_RATE=0`.

## Tests

```bash
npm test                          # shared unit tests, then server integration tests (needs docker compose up)
npm run test -w packages/shared   # pricing, coupons and status logic only (no database)
npm run typecheck
```

- Server tests run against the real `orders-service_test` database. The schema is rebuilt from the migrations on every run.
- They include concurrency tests: the last item, the same coupon and parallel payments against expiry.
- Test scenarios, the mutation checks and what's out of scope: [docs/TESTING.md](docs/TESTING.md).

## Project structure

```
packages/shared            zod schemas + DTO types, pricing (integer minor units), coupon rules, status logic
apps/server
  src/api.ts               HTTP entrypoint: stateless Express API
  src/worker.ts            background entrypoint: expiration sweeper + outbox relay (emails, refunds)
  src/app.ts               Express app factory (routes, error mapping), also used by tests
  src/routes/              HTTP layer: validate with zod, call a service
  src/services/            business logic: orders, payments, refunds, read model, simulated gateways
  src/jobs/                worker jobs: expiration.ts, outbox.ts, outboxHandlers.ts, refundProcessing.ts
  src/email/               Nodemailer mailer + email templates
  src/db/                  pg pool, forward-only SQL migrations, migrate / seed / reset
  seed/                    existing customers and products (brief data structures)
  test/                    integration tests against real Postgres
apps/web/src
  api/                     TanStack Query hooks per resource, error-code messages
  pages/ components/       Identify, Shop, Cart, Orders, Order details; badges, countdown, dialogs
  session/ cart/           current customer and per-customer cart (sessionStorage)
docs/                      architecture, assumptions, testing, AI usage, brief, tickets
.claude/ .cursor/          AI workflow config: CLAUDE.md rules, skills, subagents, commands, hooks
```

## API

All routes are under `/api`. Errors look like `{ "error": { "code", "message", "details?" } }`. A `409` from a payment or refund carries the current order in `details.order`.

| Method | Path                                  | Purpose                                           | Notes                                                                                                     |
| ------ | ------------------------------------- | ------------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| GET    | `/health`                             | API + DB health                                   |                                                                                                           |
| GET    | `/products?currency=GBP&category=&q=` | Catalog in one currency                           | Net prices; availability badge data                                                                       |
| GET    | `/products/:id?currency=GBP`          | One product                                       | 404 `PRODUCT_NOT_FOUND`                                                                                   |
| POST   | `/customers/lookup`                   | Identify by email                                 | Returns the customer + coupons, each marked usable or with the reason it is not; 404 `CUSTOMER_NOT_FOUND` |
| GET    | `/demo/customers`                     | Quick-pick demo customers                         | Only when `NODE_ENV` is not `production`                                                                  |
| POST   | `/orders/quote`                       | Price a cart (lines, discount, VAT, total)        | Nothing is stored                                                                                         |
| POST   | `/orders`                             | Place an order, reserving stock and coupon        | Optional `Idempotency-Key`; 201 / 200 on replay; 409 `PRICE_CHANGED` or `INSUFFICIENT_STOCK`              |
| POST   | `/orders/search`                      | A customer's orders, newest first                 | Body `{ email, cursor?, limit? }`, keyset cursor; POST keeps the email out of URLs                        |
| GET    | `/orders/:id`                         | Order details                                     | Effective status, `availableActions`, attempts, emails, refunds, `serverTime`                             |
| POST   | `/orders/:id/payments`                | Simulate a payment, `{ outcome, failureReason? }` | `Idempotency-Key` required; 201 / 200 on replay; 409 `ORDER_EXPIRED` or `ORDER_ALREADY_PAID`              |
| POST   | `/orders/:id/refunds`                 | Request a full refund                             | `Idempotency-Key` required; 202 / 200 on replay; processed by the worker                                  |

Busy locks return `503 SERVICE_BUSY`, and nothing is stored, so retry with the same key.

## Troubleshooting

| Problem                                                    | Fix                                                                                                                                                                                                            |
| ---------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Port 5432, 1025 or 8025 already in use                     | Set `POSTGRES_PORT` / `MAILPIT_SMTP_PORT` / `MAILPIT_UI_PORT` before `docker compose up -d`, and update `DATABASE_URL` / `SMTP_PORT` in `.env` to match.                                                       |
| Port 3000 in use                                           | Set `API_PORT` in `.env` and start the web app with `VITE_API_URL=http://localhost:<port>` so the Vite proxy follows.                                                                                          |
| `db:migrate` or tests can't connect                        | Postgres isn't ready yet: check `docker compose ps` (wait for _healthy_) and that `DATABASE_URL` matches the port.                                                                                             |
| Tests fail with "Test database not reachable"              | Run `docker compose up -d`. The test DB `orders-service_test` is created by `docker/postgres/init.sql` on the first start of a fresh volume. With an old volume, run `docker compose down -v` and start again. |
| Outbox test fails on SMTP                                  | Mailpit isn't running: `docker compose up -d mailpit`.                                                                                                                                                         |
| Coupon "already used" or products out of stock after demos | `npm run db:reset` (drops and recreates schema + seed; dev only).                                                                                                                                              |
| Emails never arrive                                        | Check the worker is running (`npm run dev` starts it) and `EMAIL_FAILURE_RATE` is not `1`. The order page shows each email's status.                                                                           |
| Asked to identify again after reopening the browser        | Expected: the session lives in `sessionStorage`, one per tab.                                                                                                                                                  |

## Docs

- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md): production architecture, implemented / simulated / needed for production, sequence and state diagrams, technical decisions.
- [docs/ASSUMPTIONS.md](docs/ASSUMPTIONS.md): business assumptions (A-01 to A-25) and open questions.
- [docs/TESTING.md](docs/TESTING.md): test approach, scenario map, mutation checks.
- [docs/AI_USAGE.md](docs/AI_USAGE.md): how AI tools were used, with examples and mistakes. Raw log: [docs/ai-log.md](docs/ai-log.md).
- [docs/brief.md](docs/brief.md): the assessment brief.
- [docs/planning/features](docs/planning/features): features and tickets, including each ticket's notes and decisions.
- [CLAUDE.md](CLAUDE.md): project rules for AI agents (also the short list of non-negotiables).
