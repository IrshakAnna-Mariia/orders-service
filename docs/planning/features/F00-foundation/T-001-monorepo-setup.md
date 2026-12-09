# T-001 — Monorepo & tooling setup
**Feature:** F00 Foundation · **Priority:** P0 · **Estimate:** 20 min · **Day/Block:** D1 0:40 · **Depends on:** —

## Context
Brief §2, §3: Node.js + TS backend, React frontend, must run locally. Reviewers will clone and run it — setup friction is the first impression.

## Scope
- GitHub repo, `main` + feature branches
- npm workspaces: `apps/server`, `apps/web`, `packages/shared` (name `@orders-service/shared`)
- TypeScript strict in all packages, shared `tsconfig.base.json`
- ESLint + Prettier, `.editorconfig`, `.nvmrc` (Node 22 LTS)
- Root scripts: `dev` (concurrently: api, worker, web), `test`, `typecheck`, `lint`, `db:*`
- `.env.example` per app; `.gitignore` incl. `.env`
- `apps/server`: Express skeleton with `GET /health` (checks DB), pino, zod, error-handling middleware with `{ error: { code, message, details } }` format
- `apps/server/src/worker.ts`: empty loop skeleton with graceful shutdown
- `apps/web`: Vite React TS + React Router + TanStack Query + chosen UI lib; Vite proxy `/api` → server

## Out of scope
CI pipeline (mention in PRODUCTION.md), Docker images for apps (only infra deps in Docker).

## Requirement questions
| # | Question | Proposed assumption | Risk | Decision |
|---|---|---|---|---|
| 1 | Should the apps themselves run in Docker or only dependencies? | Only Postgres + Mailpit in Docker; apps run with `npm run dev` for fast iteration. Optional full `docker compose --profile app` if time remains | low | |
| 2 | Single repo or separate FE/BE repos? (brief allows "repository or repositories") | Single monorepo — shared types, one setup guide | low | |
| 3 | Which Node version will reviewers have? | Pin `.nvmrc` + `engines` field; document in README | low | |

## Acceptance criteria
- [ ] `npm install` at root installs everything
- [ ] `npm run dev` starts api (:3000), worker, web (:5173) with one command
- [ ] `GET /api/health` returns `{status:'ok', db:'ok'}`
- [ ] `npm run typecheck` and `npm run lint` pass
- [ ] `@orders-service/shared` importable from both apps

## Implementation ideas
- `concurrently -n api,worker,web -c blue,magenta,green ...` for readable dev logs.
- Server: `tsx watch src/api.ts` and `tsx watch src/worker.ts` (no build step in dev).
- Shared package: either build with `tsc -b` or point `exports` to `src/index.ts` and rely on tsx/vite — the latter is faster to set up.
- Express 5 handles async errors natively; if Express 4, add an `asyncHandler` wrapper.

## Tests
- Smoke: health endpoint integration test (added in T-901 setup).

## AI plan
- Claude Code: `/ticket T-001`. Plan mode — check it doesn't add NestJS/Redis (CLAUDE.md forbids).
- Good place to note in ai-log how you constrained scaffolding ("AI proposed X, I simplified to Y").
- Prompt: `Scaffold the monorepo described in CLAUDE.md. Show me the file tree and package.json scripts first; do not install anything yet.`

## Definition of done
Merged to main; README "Quick start" draft has the real commands.

## Notes & decisions
_(fill in)_
