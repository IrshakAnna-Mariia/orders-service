# T-901 — Test strategy & critical scenario tests
**Feature:** F09 Testing · **Priority:** P0 · **Estimate:** 45 min (+ tests written along the way) · **Day/Block:** D2 4:30 · **Depends on:** T-302, T-401, T-501, T-601

## Context
Brief §8.5: "more interested in your choice of test scenarios and testing approach than coverage".

## Scope
- Test infra: Vitest workspace, `orders-service_test` DB, `beforeEach` truncate + fixtures, `createApp()` factory for supertest (no listening port), injectable clock/transport
- `docs/TESTING.md`: pyramid explanation + scenario table (why each matters)

## Test pyramid (what & why)
| Layer | What | Why |
|---|---|---|
| Unit (shared) | pricing, coupon eligibility, state-transition table | Pure money logic — highest bug density, cheapest tests |
| Integration (API + real Postgres) | create order, pay, refund, errors | Transactions/constraints can't be trusted on mocks |
| Concurrency | last-item stock, double pay, pay vs expire, coupon race, 2 workers claiming outbox | The exact risks from brief §5 |
| Worker | expiration sweep idempotency, outbox retries/backoff/dead, lease recovery | Background behaviour without sleeping (call `runOnce`) |
| Frontend (optional P2) | 1–2 RTL tests: checkout shows server totals; actions from `availableActions` | Shows FE testing habit |
| E2E (P2, likely cut) | Playwright happy path | Described as next step |

## Critical scenarios (must have)
1. Pricing table cases (T-201)
2. Order creation happy path with coupon → totals match quote
3. Unknown email → 404, no rows written
4. Last item: N parallel orders → 1 success
5. Double payment parallel → 1 paid, 1 outbox event
6. Pay after deadline (status still pending) → 409 ORDER_EXPIRED
7. Expiration sweep: releases stock & coupon once; idempotent; parallel-safe
8. Payment succeeds while email transport is failing → order paid; outbox retried; dead after max
9. Refund only from paid; double refund → one

## Requirement questions
| # | Question | Proposed assumption | Risk | Decision |
|---|---|---|---|---|
| 1 | Will reviewers run tests without Docker? | Tests need Postgres → documented; `npm test` checks DB connectivity and prints a clear message | low | |
| 2 | Coverage target? | None; report coverage for information only | low | |

## Acceptance criteria
- [ ] `npm test` green from clean clone (after docker compose up + migrate)
- [ ] Tests are deterministic (no sleeps, injected clock)
- [ ] TESTING.md lists scenarios + what's intentionally not tested

## AI plan
- Run in **parallel** in a git worktree (see AI_WORKFLOW §7): `test-engineer` writes integration/concurrency tests while you build UI.
- Mutation check (great validation example): ask AI to deliberately break the conditional UPDATE (remove `AND expires_at > now()`) → confirm a test fails → revert. Log it: "verified tests actually catch the race".

## Notes & decisions
_(fill in)_
