# AI-assisted development

How AI tools were used in this assessment (brief §4, §8.7). The examples come from `docs/ai-log.md`. Its entries were reconstructed from the Claude Code session transcript, with prompts quoted verbatim; the reasons under "My evaluation" are mine to write.

## 1. Tools and their roles

| Tool                                 | Role                                                                                                                                                                                          | Where it is configured                                    |
| ------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------- |
| Claude Code (CLI / Cursor extension) | Main agent: reads tickets, proposes plans, implements after approval, runs typecheck and tests, drafts commit messages and ticket notes.                                                      | `CLAUDE.md`, `.claude/`                                   |
| Claude Code subagents                | Specialised read-only or scoped reviewers: `requirements-analyst` (Opus), `architecture-reviewer` (Opus), `code-reviewer` (Sonnet), `test-engineer` (Sonnet, the only one that writes files). | `.claude/agents/*.md`                                     |
| Cursor                               | Editor; project rules mirror `CLAUDE.md` and the frontend skill so in-editor suggestions follow the same conventions.                                                                         | `.cursor/rules/project.mdc`, `.cursor/rules/frontend.mdc` |

## 2. How the workflow was configured

- **`CLAUDE.md`**: stack and commands, non-negotiable rules (integer money, conditional status UPDATEs, no timers in the API, outbox for side effects, snapshots, shared zod schemas), workflow (one ticket at a time, plan first), and a "Do not" list (no new infra, ORM or DB mocks without asking).
- **Skills** (`.claude/skills/`): domain rules loaded on demand: `money-and-pricing`, `order-state-machine`, `background-jobs`, `frontend-conventions`, `ai-usage-log`.
- **Subagents** (`.claude/agents/`): `requirements-analyst`, `architecture-reviewer`, `code-reviewer`, `test-engineer`, each with limited tools and a defined output format.
- **Commands** (`.claude/commands/`): `/ticket T-XXX` (questions → plan → STOP → implement → verify → draft notes), `/review` (code-reviewer on `git diff main...HEAD`, report only), `/ai-log` (append an entry to `docs/ai-log.md`).
- **Settings and hooks** (`.claude/settings.json`): test, typecheck, lint, db and read-only git commands allowed; reading `.env` and `git push` denied; a PostToolUse hook runs Prettier on every edited `.ts`, `.tsx`, `.json` or `.md` file.

## 3. One example per stage

Each example is an entry in `docs/ai-log.md`; prompts are quoted verbatim.

### Analyse: payment edge cases before writing T-401

> Use the requirements-analyst subagent on docs/brief.md §7.2–7.3 and docs/planning/features/F04-payments/T-401-payment-simulation.md. Focus only on concurrency and failure edge cases: double payment, payment exactly at the deadline, retry after failure, network retries.

- **AI output:** two high-risk gaps. A client retrying with the same key while the first request is still running would get 409 although the payment succeeded, so replay must be checked before any status check. Reusing a key after a failed attempt would replay the failure forever, so one key per attempt.
- **Outcome:** assumptions A-21 to A-24; an advisory lock on (order, key) with the replay lookup before the status UPDATE; the key made required; failed attempts guarded by the same `pending AND expires_at > now()` condition (commit 9ae7184).
- **My evaluation:** Accepted: both high-risk cases would have shown a customer an error for a payment that succeeded, or blocked them from ever paying, and the fix reused the lock-then-look-up pattern already proven in T-302.

### Research: how to send the confirmation email

> Compare three options for sending the confirmation email in this project: (1) transactional outbox table in Postgres + polling worker, (2) BullMQ on Redis, (3) pg-boss.
> Criteria: atomicity with the payment transaction (dual-write problem), extra infrastructure, behaviour with multiple worker instances, crash recovery, operational complexity.
> Give a recommendation table, then a 3-sentence conclusion.

- **AI output:** recommended the outbox table: the event commits with the payment, there's no new infrastructure, and `SKIP LOCKED` plus a lease handles several workers. BullMQ can't commit together with Postgres (dual write) and needs Redis; pg-boss is atomic only if every call passes the transaction client.
- **Outcome:** T-601 implemented the outbox relay with leases, backoff with jitter and dead letters (commit 031cdb3).
- **My evaluation:** Accepted: only the outbox is atomic with the payment without adding Redis or a library that owns its own schema, and the table, dedupe key and lease columns already existed from T-003.

### Implement: order creation (T-302)

> /ticket T-302
> Also cover T-301 (quote) — both must use the same buildDraft function so the quote always equals the order.
>
> - one transaction; stock reserved with conditional UPDATE (in_stock >= qty OR allow_selling_when_out_of_stock), products locked in id order to avoid deadlocks
>   Show me the plan and the SQL statements first.

- **AI output:** the plan and SQL first, then the code: one `buildDraft` for quote and order, products locked in id order, a coupon row lock with a unique-index backstop, an advisory lock on (customer, key) so concurrent duplicates return the same order, and a request hash so a reused key with a different cart gets 422.
- **Outcome:** commit 99e0e9f; the parallel-order tests (last item, same coupon, same key) passed 5 runs in a row.
- **My evaluation:** Accepted: the plan met every requirement I set (one transaction, id-ordered locks, DB-clock expiry, idempotent duplicates), and the parallel-order tests showed stock and coupons can't be oversold.

### Review: schema against multi-instance and restart requirements

> Use the architecture-reviewer subagent on apps/server/src/db/migrations/002_orders.sql against the multi-instance, restart and concurrency requirements in docs/brief.md §5. Report only; do not edit.

- **AI output:** no blockers, 6 should-fix. Among them: coupon use was stored in two places that could disagree; the outbox lease had no fence, so a slow worker could finish an event another worker had re-claimed; a dead `refund.requested` event would leave the order stuck in `refund_pending`.
- **Outcome:** coupon single use moved to the partial unique index `orders_coupon_live_uq`; `attempts` became the lease's fencing token (commit 06791a8); the stuck-refund case became the T-701 dead-letter hook.
- **My evaluation:** Accepted: each finding was a real multi-instance or restart failure, and fixing it in the schema before any code depended on it was the cheapest point to do so.

### Fix: review findings on order creation

> fix

This was my reply to a `/review` run on T-302. The `code-reviewer` subagent had found three should-fix items: a migration comment describing `ON CONFLICT DO NOTHING` when the code uses a lock (removing the lock on that basis would turn duplicates into 500s); no lock timeout, so one stuck row lock could exhaust the connection pool; and a false "consistent snapshot" comment.

- **AI output:** a 5 s transaction `lock_timeout` returning 503 `SERVICE_BUSY`, a one-time retry on a duplicate key (replay or 422 instead of 500), and corrected comments. The new duplicate-key test was mutation-checked: with the retry removed it fails with "expected 500 to be 422".
- **Outcome:** commit 2a918d1.
- **My evaluation:** Accepted: a hung connection pool or a 500 on a retried order would be production incidents, and the mutation-checked tests showed the fixes actually work.

## 4. Where AI was wrong and how I caught it

| What the AI got wrong                                                                                                                                                            | How it was caught                                                                                                 | What changed                                                                                                 |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| Its first keyset-pagination test (T-804) still passed with the id tie-break removed: the orders with equal timestamps landed on the same page, so the test couldn't see the bug. | Mutation check: break the code on purpose and confirm a test fails.                                               | The tie was moved onto a page boundary; the broken version now fails (2 pages instead of 3). Commit 94a42ab. |
| Its own `docs/ARCHITECTURE.md` made 9 claims the code doesn't support, e.g. "every business change writes an outbox row" and "money arithmetic enforced by the database".        | A second agent, `architecture-reviewer`, checked the doc against the code with "List mismatches only".            | All 9 corrected (commit 43fd1e8).                                                                            |
| AI-written order-creation code had a misleading comment about how duplicates are handled and no lock timeout.                                                                    | `/review` (`code-reviewer` subagent) before the PR.                                                               | Lock timeout → 503, duplicate-key backstop, comments fixed (commit 2a918d1).                                 |
| The `requirements-analyst` subagent claimed `pg` returns `numeric` as a string.                                                                                                  | The main agent checked each claim against the repo (`pool.ts` already parses it to a number).                     | The claim was dropped; the real issue it pointed to (a 12.5 % coupon) stayed and led to basis-point rates.   |
| The double-click check in the web QA walk-through was first run at the wrong layer and didn't show the problem.                                                                  | Re-tested the way `useMutation` actually subscribes, which showed the button only disables after `setTimeout(0)`. | Single-flight guard on pay and refund (commit 3e76388).                                                      |

**What I learned:** a passing test or a confident document proves nothing until something independent checks it (a deliberate mutation, a second reviewer agent, or the code itself), so I made those checks a routine step rather than an exception.

## 5. How I kept ownership

These checkpoints are built into the configuration:

- **Requirements decided by me.** `/ticket` stops at unanswered requirement questions and high-risk assumptions. Decisions in `docs/ASSUMPTIONS.md` may only be proposed by the AI, never changed silently (`CLAUDE.md`).
- **Plan approved before code.** `/ticket` stops after the plan; implementation starts only after my approval or edits.
- **Evidence instead of claims.** Every acceptance criterion is reported with the test or command that proves it; typecheck and tests run after each change.
- **Review findings are reported, not applied.** `/review` and the review subagents only report; I choose which findings get fixed.
- **My words in the record.** The AI only drafts a ticket's "Notes & decisions"; I rewrite it. The `/ai-log` "My evaluation" field must come from me; the skill forbids inventing it.
- **Guard rails.** No `git push` and no reading `.env` (denied in settings). Integration tests run against a real Postgres, never a mocked database.

Beyond these rules, I asked for mutation checks on the critical guards and an independent subagent review of every AI-written branch and document; next time I would log each interaction with `/ai-log` as it happens instead of reconstructing the log at the end.
