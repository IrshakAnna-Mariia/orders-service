# T-1001 — README & setup instructions
**Feature:** F10 Docs · **Priority:** P0 · **Estimate:** 15 min · **Day/Block:** D2 5:15 · **Depends on:** all

## Scope (README sections)
1. One-paragraph overview + screenshot/GIF (optional)
2. Prerequisites (Node 22, Docker)
3. Quick start (copy-paste): `cp .env.example .env` → `docker compose up -d` → `npm i` → `npm run db:migrate && npm run db:seed` → `npm run dev`
4. URLs: web :5173, api :3000, Mailpit :8025
5. Demo script (2 min): customers to use, coupon codes, how to trigger failure/expiry fast (`PAYMENT_TTL_SECONDS=30`, `EMAIL_FAILURE_RATE=0.5`, stop Mailpit)
6. Running tests
7. Project structure
8. Links: ARCHITECTURE, ASSUMPTIONS, DECISIONS, TESTING, PRODUCTION, AI_USAGE, planning/features
9. Troubleshooting (ports busy, DB not ready)

## Requirement questions
| # | Question | Proposed assumption | Risk | Decision |
|---|---|---|---|---|
| 1 | Reviewer OS (Windows)? | Avoid bash-only scripts in npm scripts; use cross-platform tools (`dotenv-cli`, `concurrently`) | med | |

## Acceptance criteria
- [ ] **Fresh clone test** in a new folder following README literally — works
- [ ] All doc links valid

## AI plan
Ask Claude Code: `Act as a reviewer who has never seen this repo. Follow README literally in a fresh clone and report every friction point.` (validation via AI, then fix).

## Notes & decisions
_(fill in)_
