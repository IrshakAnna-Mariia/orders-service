# T-002 — Local infrastructure (Docker Compose: Postgres + Mailpit)
**Feature:** F00 Foundation · **Priority:** P0 · **Estimate:** 10 min · **Day/Block:** D1 0:50 · **Depends on:** T-001

## Context
Brief §5: infra components may be implemented locally or simulated. We implement for real locally: Postgres (state + outbox queue) and Mailpit (SMTP sink, simulates email delivery with a web UI).

## Scope
`docker-compose.yml`:
- `postgres:16-alpine`, port 5432, volume, healthcheck (`pg_isready`), init script creating `orders-service` and `orders-service_test` DBs
- `axllent/mailpit`, ports 1025 (SMTP) and 8025 (UI)

## Requirement questions
| # | Question | Proposed assumption | Risk | Decision |
|---|---|---|---|---|
| 1 | Is Docker an acceptable requirement for reviewers? | Yes (standard), but document an alternative: any local Postgres 14+ via `DATABASE_URL`; email falls back to console transport if SMTP unavailable | low | |
| 2 | Real SMTP sink or console log for "simulated email"? | Mailpit — visible proof that emails are sent, and you can show retries by stopping the container (`docker compose stop mailpit`) — great live demo of failure handling | low | |

## Acceptance criteria
- [ ] `docker compose up -d` → both healthy
- [ ] `http://localhost:8025` opens Mailpit
- [ ] Test DB exists separately from dev DB

## Implementation ideas
- `docker/postgres/init.sql`: `CREATE DATABASE orders-service_test;`
- Port conflicts are the #1 reviewer issue → make ports configurable via env with defaults, mention in README troubleshooting.

## AI plan
Quick; Cursor or Claude Code. Learning goal for you (Docker): ask Claude to *explain* each line of the compose file and write the explanation in your own words in the ticket notes — useful for interview.

## Definition of done
Compose committed; README has the command.

## Notes & decisions
_(fill in)_
