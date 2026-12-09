# T-1003 — Decisions, assumptions, limitations, production readiness, AI usage
**Feature:** F10 Docs · **Priority:** P0 · **Estimate:** 25 min · **Day/Block:** D2 5:35 · **Depends on:** all

## Scope (brief §8.4, §8.6, §8.7 — keep each short!)
### `docs/DECISIONS.md` (or section in README)
Format per decision: *Decision · Alternatives considered · Why · Trade-off*. Candidates:
1. Monorepo with shared zod/types/pricing
2. Express over NestJS
3. PostgreSQL over MongoDB
4. Transactional outbox over direct queue publish (dual-write)
5. Expiration sweeper over per-order delayed jobs / timers
6. Conditional UPDATEs (optimistic, row locks) over SERIALIZABLE / app-level locks
7. Stock reserved at order creation
8. Integer minor units, per-line half-up rounding, discount before VAT
9. Polling over WebSockets on FE
10. `availableActions` from server

### `docs/ASSUMPTIONS.md` — finalise from tickets (already started in T-004)

### Known limitations (honest list)
No auth (anyone with email sees orders) · no pagination · single currency per customer · VAT rates hardcoded · simulated payment is synchronous · email retries short · no admin tools for dead letters (only script) · no rate limiting · FE tests minimal.

### `docs/PRODUCTION.md`
Auth & authorization · secrets management · CI/CD (lint, typecheck, tests with Postgres service, migrations step) · containerise api/worker, separate deployments · managed Postgres + PgBouncer + backups · migrations strategy (expand/contract) · broker for outbox at scale · real PSP: webhooks + signature verification + reconciliation · ESP with bounces · observability: metrics (outbox lag, dead count, expiry lag, payment success rate), tracing, alerting · rate limiting, CORS, helmet · GDPR (email PII in logs/outbox payloads, retention) · load testing.

### `docs/AI_USAGE.md` — structure
1. Tools & roles (Claude chat for planning, Claude Code + subagents/skills/commands/hooks, Cursor, Copilot)
2. How the workflow was configured (point to `.claude/`, `.cursor/`, CLAUDE.md) — 5 lines
3. Per stage (analyse / research / implement / review / fix): 1 representative example each, from `docs/ai-log.md`
4. **Where AI was wrong and how I caught it** (2 examples)
5. How I kept ownership (rules from AI_WORKFLOW §10)
6. Link to the planning chat

## Requirement questions
| # | Question | Proposed assumption | Risk | Decision |
|---|---|---|---|---|
| 1 | How long should docs be? | Brief: "practical and concise" → each doc ≤ 1–2 screens; tables over prose | med | |

## AI plan
Let AI draft from your tickets' Notes & decisions and ai-log (that's why you filled them!), then you edit for your voice. Final: `architecture-reviewer` + you read everything once aloud.

## Notes & decisions
_(fill in)_
