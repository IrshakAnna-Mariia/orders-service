# Orders Service — project guide for AI agents

## What this is
Full-stack assessment: Orders module for an e-commerce app (UK/IE). Customers & products already exist (seeded).
Brief: `docs/brief.md`. Tickets: `docs/planning/features/F*/T-*.md`. Assumptions: `docs/ASSUMPTIONS.md`.

## Stack
- npm workspaces monorepo: `apps/server` (Express + TS), `apps/web` (Vite + React + TS), `packages/shared` (zod schemas, types, pricing)
- PostgreSQL 16 (Docker), `pg` driver with explicit SQL; forward-only SQL migrations in `apps/server/src/db/migrations`
- Two server processes from one codebase: `src/api.ts` (HTTP) and `src/worker.ts` (expiration sweeper, outbox relay, refund processor)
- Email: Nodemailer -> Mailpit (SMTP :1025, UI http://localhost:8025)
- Tests: Vitest + supertest against a real Postgres test DB

## Commands
- `docker compose up -d` — postgres + mailpit
- `npm run db:migrate` / `npm run db:seed` / `npm run db:reset`
- `npm run dev` — api + worker + web (one command)
- `npm test` — all tests; `npm run test -w packages/shared` — pricing only
- `npm run typecheck`, `npm run lint`

## Non-negotiable rules
- Money: integer minor units only. Never floats, never `toFixed` for calculations. Rounding = half-up, per line. Format only in the UI via `Intl.NumberFormat`. See skill `money-and-pricing`.
- Status changes: ONLY via conditional `UPDATE ... WHERE status = <expected>` and check affected rows. Never read-then-write. See skill `order-state-machine`.
- Never use `setTimeout`/in-memory timers or in-process cron in the API for business deadlines (expiry). The worker owns time-based work; state lives in the DB.
- Side effects after commit (email, refund processing) go through `outbox_events` written in the SAME transaction. Never `await sendEmail()` in a request handler. See skill `background-jobs`.
- Orders store snapshots (prices, names, VAT rate, coupon %) — never recompute a placed order from current product data.
- Validate all input with zod schemas from `packages/shared`. Import request/response types and schemas from `@orders-service/shared`; never duplicate API types in the web app.
- Frontend work in `apps/web`: follow skill `frontend-conventions`.
- Every handler/worker log line includes `orderId` when available (pino).

## Workflow
- One ticket at a time. Read the ticket file first; surface unanswered requirement questions before coding.
- Start in plan mode; wait for approval of the plan.
- After implementing: run typecheck + relevant tests, then update the ticket's "Notes & decisions" draft (the human finalises it).
- Commit message format: `type(T-XXX): summary` (feat, fix, test, docs, chore, refactor).

## Do not
- Do not add Redis, Kafka, NestJS, Next.js or new infra without asking.
- Do not modify `docs/ASSUMPTIONS.md` decisions silently — propose changes.
- Do not mock the database in integration tests.
- Do not introduce an ORM without asking (explicit SQL is a deliberate decision, see docs/ARCHITECTURE.md).
