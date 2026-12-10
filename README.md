# orders-service — Orders module

> Status: **base setup** — technologies wired up, no Orders features yet. Work is planned in
> [docs/planning/features](docs/planning/features) (one folder per feature, one file per ticket).

**Stack:** Node.js 22 + TypeScript + Express 5 · PostgreSQL 16 (`pg`, SQL migrations) · React 18 + Vite + React Router + TanStack Query · zod · pino · Vitest + supertest · npm workspaces · Docker Compose (Postgres + Mailpit).

## Quick start

Prerequisites: **Node 20+** (22 recommended, `.nvmrc`) and **Docker**.

```bash
cp .env.example .env
docker compose up -d       # Postgres :5432 (dbs: orders-service, orders-service_test) + Mailpit :1025 / UI :8025
npm install
npm run db:migrate
npm run db:seed            # existing customers & products (apps/server/seed/*.json)
npm run dev                # API :3000 + worker + web :5173
```

Open http://localhost:5173 — the page shows API/DB status. API health: http://localhost:3000/api/health.

**Demo: fast payment expiry.** Unpaid orders expire 10 minutes after creation (brief §7.2). To watch it happen in seconds, set
`PAYMENT_TTL_SECONDS=30` in `.env` before `npm run dev`: the worker's expiration sweeper (every `EXPIRATION_SWEEP_INTERVAL_MS`,
default 5 s) then marks an unpaid order `expired` within ~35 s, releases its stock and coupon, and bumps the customer's
abandoned count, with the browser closed. The API already shows it as expired from the deadline itself.

## Scripts (root)
| Script | |
|---|---|
| `npm run dev` | API, worker and web together (concurrently) |
| `npm test` | Shared unit tests + server tests against the real `orders-service_test` DB |
| `npm run typecheck` | `tsc` in every workspace |
| `npm run db:migrate` / `db:seed` / `db:reset` | Apply SQL migrations / upsert seed data / drop + recreate (dev only) |
| `npm run build` | Production build of the web app |
| `npm run format` | Prettier |

## Structure
```
packages/shared        code shared by API and web (constants, zod schemas, DTO types)
apps/server
  src/api.ts           HTTP entrypoint — stateless Express API
  src/worker.ts        background entrypoint — job loops with graceful shutdown
  src/app.ts           Express app factory (routes, error handling) — also used by tests
  src/config.ts        env config validated with zod
  src/db/              pg pool + transactions, forward-only SQL migrations, seed, reset
  src/lib/             logger (pino), AppError
  test/                integration tests (real Postgres, recreated per run)
  seed/                existing customers/products in the data structures from the brief
apps/web               React SPA (Vite dev server proxies /api to :3000)
docker-compose.yml     Postgres + Mailpit
.claude/ .cursor/      AI workflow config: agents, skills, commands, hooks, rules
docs/                  assumptions, AI log, planning (features & tickets)
```

## Conventions
- Errors: `{ "error": { "code", "message", "details?" } }`, thrown as `AppError` and mapped in `app.ts`.
- New DB changes: add `apps/server/src/db/migrations/00N_name.sql` (applied once, in order, inside a transaction).
- New worker job: add a `runOnce` function + register it with `loop(...)` in `worker.ts`.
- Commits: `type(T-XXX): summary`.

## No Docker?
Point `DATABASE_URL` to any local Postgres 14+ with databases `orders-service` and `orders-service_test` (tests use `TEST_DATABASE_URL` or `postgres://orders-service:orders-service@localhost:5432/orders-service_test`).
