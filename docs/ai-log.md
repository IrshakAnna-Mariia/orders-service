# AI interaction log (raw material for AI_USAGE.md)

<!-- Append entries with /ai-log. Format: see .claude/skills/ai-usage-log/SKILL.md -->

The entries below were reconstructed on 2026-12-10 from the Claude Code session transcript: prompts verbatim, times local (UTC+2), commits from `git log`. "My evaluation" gives my decision and the reason for it.

## 2026-12-09 21:38 — T-004 — analyse

**Tool:** Claude Code (`requirements-analyst` subagent)
**Prompt (excerpt):**

> Use the requirements-analyst subagent on docs/brief.md and all ticket files in docs/planning/features.
> Output only items that are NOT already covered by the "Requirement questions" tables in the tickets or by docs/ASSUMPTIONS.md.
> Group by brief section, mark risk (low/med/high) and suggest an assumption for each.

**AI output (summary):** 24 uncovered items (2 high, 7 med, 15 low), e.g. seed coupon `HALF12` is 12.5 %, so a whole-percent formula breaks; zero-total orders have no defined flow. The main agent checked the claims and corrected two: `pg` already parses `numeric` to a number (`pool.ts`), and `init.sql` does quote the test DB name.
**My evaluation:** accepted: the high-risk gaps (the 12.5 % coupon, zero-total orders) had to be decided before the schema and pricing were written, and the two wrong claims had already been corrected against the repo.
**Outcome:** coupon and VAT rates stored as basis points; assumptions recorded in `docs/ASSUMPTIONS.md` (commit 4ba17c5).

## 2026-12-09 21:54 — T-003 — review

**Tool:** Claude Code (`architecture-reviewer` subagent)
**Prompt (excerpt):**

> Use the architecture-reviewer subagent on apps/server/src/db/migrations/002_orders.sql against the multi-instance, restart and concurrency requirements in docs/brief.md §5. Report only; do not edit.

**AI output (summary):** No blockers; 6 should-fix. Key ones: a dead `refund.requested` event would leave a refund stuck forever; coupon redemption stored in two places (columns on `discount_coupons` + orders); the outbox lease had no fence, so a slow worker could finish an event another worker re-claimed.
**My evaluation:** accepted: each finding was a real multi-instance or restart failure, and fixing it in the schema before any code depended on it was the cheapest point to do so.
**Outcome:** coupon single-use moved to the partial unique index `orders_coupon_live_uq`; outbox lease = `next_attempt_at` with `attempts` as fencing token; 12 schema tests (commit 06791a8). The dead-refund case became the T-701 dead-letter hook.

## 2026-12-09 22:14 — T-003 — review

**Tool:** Claude Code (`/review` → `code-reviewer` subagent)
**Prompt (excerpt):**

> Use the code-reviewer subagent to review `git diff main...HEAD` (and uncommitted changes if any).
> Then summarise: Blockers / Should fix / Nits / Test gaps. For each blocker propose a minimal fix but DO NOT apply it until I say which ones to fix.

**AI output (summary):** No blockers; 5 should-fix, 5 nits. E.g. `orders_coupon_snapshot_whole` ignored `coupon_category`; nothing kept `orders.updated_at` current; no CHECK tied outbox `processed_at` to done/dead. The main agent found one of its test-gap claims wrong when checking against the code.
**My evaluation:** accepted: the cheap schema guarantees (should-fix 1 and 3, nit 6) went straight into `004_review_fixes.sql`, and the key-reuse finding was handled in T-302 with a request hash.
**Outcome:** `004_review_fixes.sql` (commit 54ea8de): coupon snapshot CHECK incl. category, `updated_at` trigger, outbox `processed_at` CHECK.

## 2026-12-09 22:26 — T-302 — implement

**Tool:** Claude Code (`/ticket` command)
**Prompt (excerpt):**

> /ticket T-302
> Also cover T-301 (quote) — both must use the same buildDraft function so the quote always equals the order.
>
> - one transaction; stock reserved with conditional UPDATE (in_stock >= qty OR allow_selling_when_out_of_stock), products locked in id order to avoid deadlocks
>   Show me the plan and the SQL statements first.

**AI output (summary):** Plan + SQL, then implementation: shared `buildDraft` for quote and order, products locked in id order, coupon row lock + unique index backstop, advisory lock on (customer, key) for idempotency, request hash → 422 on key reuse (migration 003), `PRICE_CHANGED` 409. Server tests 80, orders suite stable over 5 runs.
**My evaluation:** accepted: the plan met every requirement I set (one transaction, id-ordered locks, DB-clock expiry, idempotent duplicates), and the parallel-order tests showed stock and coupons can't be oversold.
**Outcome:** commit 99e0e9f.

## 2026-12-09 22:42 — T-302 — review

**Tool:** Claude Code (`/review` → `code-reviewer` subagent)
**Prompt (excerpt):**

> Use the code-reviewer subagent to review `git diff main...HEAD` (and uncommitted changes if any).
> Then summarise: Blockers / Should fix / Nits / Test gaps. For each blocker propose a minimal fix but DO NOT apply it until I say which ones to fix.

**AI output (summary):** 3 should-fix in AI-written code: the 002 comment described `ON CONFLICT DO NOTHING` but the code uses a per-key lock (someone trusting it could remove the lock → 500s); no lock timeout, so one stuck row lock could exhaust the pool; a false "consistent snapshot" comment on the quote.
**My evaluation:** accepted: all three findings were real risks in code about to be merged, and each had a small, testable fix.
**Outcome:** see the fix entry below.

## 2026-12-09 22:45 — T-302 — fix

**Tool:** Claude Code
**Prompt (excerpt):**

> fix

**AI output (summary):** 5 s transaction `lock_timeout` → 503 `SERVICE_BUSY`; duplicate-key backstop retried once → replay/422 instead of 500; comments corrected. New tests incl. a duplicate-key test proven by mutation (retry removed → "expected 500 to be 422") and a lock-timeout test with a row held locked; race tests passed 3 runs in a row.
**My evaluation:** accepted: a hung connection pool or a 500 on a retried order would be production incidents, and the mutation-checked tests showed the fixes actually work.
**Outcome:** commit 2a918d1.

## 2026-12-09 22:50 — T-401 — analyse

**Tool:** Claude Code (`requirements-analyst` subagent)
**Prompt (excerpt):**

> Use the requirements-analyst subagent on docs/brief.md §7.2–7.3 and docs/planning/features/F04-payments/T-401-payment-simulation.md. Focus only on concurrency and failure edge cases: double payment, payment exactly at the deadline, retry after failure, network retries.

**AI output (summary):** High risk: a concurrent retry with the same key would get 409 although the payment succeeded (replay must be checked before status); reusing a key after a failure would replay the failure forever (one key per attempt). Medium: a failure could be recorded after the order was paid or expired; deadline = payment transaction start; browser-clock countdown.
**My evaluation:** accepted: both high-risk cases would have shown a customer an error for a payment that succeeded, or blocked them from ever paying, and the fix reused the lock-then-look-up pattern already proven in T-302.
**Outcome:** A-21 to A-24 in `docs/ASSUMPTIONS.md`; advisory lock + replay before status check, required key, guarded failure UPDATE (commit 9ae7184); `serverTime` for the countdown later in T-804.

## 2026-12-10 14:20 — T-601 — research

**Tool:** Claude Code
**Prompt (excerpt):**

> Compare three options for sending the confirmation email in this project: (1) transactional outbox table in Postgres + polling worker, (2) BullMQ on Redis, (3) pg-boss.
> Criteria: atomicity with the payment transaction (dual-write problem), extra infrastructure, behaviour with multiple worker instances, crash recovery, operational complexity.
> Give a recommendation table, then a 3-sentence conclusion.

**AI output (summary):** Recommended (1): atomic with the payment, no new infrastructure, `SKIP LOCKED` + lease for multiple workers. BullMQ can't commit with Postgres (dual write) and CLAUDE.md forbids Redis without asking; pg-boss is atomic only if every call passes the transaction client.
**My evaluation:** accepted: only the outbox is atomic with the payment without adding Redis or a library that owns its own schema, and the table, dedupe key and lease columns already existed from T-003.
**Outcome:** outbox relay with leases, backoff + jitter, dead letters (commit 031cdb3).

## 2026-12-10 15:16 — T-804 — implement

**Tool:** Claude Code
**Prompt (excerpt):**

> Implement T-804: orders list (table on desktop, cards on mobile) and order details: lines, discount, VAT, total, order + payment status badges, countdown to expiresAt, buttons rendered only from availableActions (simulate success/failure payment, request refund with confirm), activity timeline (attempts, email status, refunds). Poll every 3s while payment is pending, refund is pending or an email is not yet sent.

**AI output (summary):** `POST /api/orders/search` with keyset pagination, `serverTime` for the countdown, list and details pages. AI mistake caught: its first paging test still passed with the id tie-break removed, because the tied orders landed on the same page. A mutation check exposed it; the tie was moved onto a page boundary and the broken version then failed (2 pages instead of 3).
**My evaluation:** accepted: the plan matched the ticket, and the test that couldn't fail was caught and fixed before the commit.
**Outcome:** commit 94a42ab.

## 2026-12-10 15:25 — T-804 — review

**Tool:** Claude Code
**Prompt (excerpt):**

> Walk through the web app flows in apps/web against docs/brief.md §7.1–7.5 and the acceptance criteria in docs/planning/features/F08-frontend. List anything missing or inconsistent (loading/error/empty states, mobile layout, double-submit protection). Do not edit files.

**AI output (summary):** All brief items covered; 5 should-fix. Two real bugs: one failed background poll replaced the whole order page with an error panel; a fast double-click could record two payment attempts, because TanStack re-renders the disabled button only after `setTimeout(0)`. Its first check of that timing was at the wrong layer; re-tested the way `useMutation` subscribes, which confirmed the gap.
**My evaluation:** modified: I fixed only items 1 and 2, because they could blank the order page or record a duplicate payment attempt, while the rest are layout and wording polish that can wait.
**Outcome:** last known data kept with a "Couldn't refresh" notice; single-flight guard on pay/refund (commit 3e76388).

## 2026-12-10 22:59 — T-901 — review

**Tool:** Claude Code
**Prompt (excerpt):**

> Mutation check: temporarily remove "AND expires_at > now()" from the payment UPDATE and run the tests. Tell me which tests fail. Then restore the code exactly and confirm all tests pass again. Repeat for removing "FOR UPDATE SKIP LOCKED" from the outbox claim.

**AI output (summary):** Each mutation caught by exactly one test: the expiry guard (success and failure UPDATEs, mutated separately) by "ORDER_EXPIRED past the deadline even before the sweeper ran"; `SKIP LOCKED` by "3 relays in parallel never send the same event twice" (3/3 runs). Restored code verified identical to HEAD, 189/189 pass. Gap noted: no test races a payment against the sweeper at the deadline.
**My evaluation:** accepted: it showed each critical guard is caught by a test, and the missing payment-vs-sweeper race test at the deadline is now a known gap rather than a hidden one.
**Outcome:** no code change.

## 2026-12-10 23:04 — T-1002 — implement

**Tool:** Claude Code
**Prompt (excerpt):**

> Create docs/ARCHITECTURE.md:
>
> 1. a mermaid flowchart of the PRODUCTION architecture (LB, N stateless API instances, Postgres primary + replica, worker deployment with expiration sweeper and outbox relay, broker, email and payment providers, observability);
>    Base everything on the actual code — no features that don't exist.

**AI output (summary):** Architecture doc with 4 mermaid diagrams (all validated with the mermaid parser), implemented/simulated/needed table and decisions table. AI mistake: the file was first written into a look-alike "Interview" folder outside the repo; caught by checking the path, then moved.
**My evaluation:** accepted: the doc covered everything brief §8.3 asks for, and the folder slip was caught before the commit.
**Outcome:** commit 3e03bcf.

## 2026-12-10 23:08 — T-1002 — review

**Tool:** Claude Code (`architecture-reviewer` subagent)
**Prompt (excerpt):**

> Use the architecture-reviewer subagent to check that docs/ARCHITECTURE.md matches the code exactly (every component, flow and claim). List mismatches only.

**AI output (summary):** 9 mismatches in the AI-written doc (3 misleading, 6 imprecise), e.g. "every business change writes an outbox row" (only payment success and refund request do), "money arithmetic enforced by the database" (only within a row), "pino JSON logs with orderId" (pretty text in development, request log has no orderId).
**My evaluation:** accepted: every mismatch was a claim the code doesn't back, and an architecture doc is only worth something if it is accurate.
**Outcome:** all 9 corrected (commit 43fd1e8).
