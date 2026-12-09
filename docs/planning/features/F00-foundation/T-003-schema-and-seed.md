# T-003 — Database schema, migrations & seed
**Feature:** F00 Foundation · **Priority:** P0 · **Estimate:** 30 min · **Day/Block:** D1 1:10 · **Depends on:** T-002

## Context
Brief §6: existing customers/products are given as initial data; their structure "reflects existing business rules". Brief explicitly allows modifying/extending data structures.

## Scope
Prisma schema + first migration for: `customers`, `discount_coupons` (normalised out of customer JSON), `products` (flatten `priceList` into `price_gbp_minor`, `price_eur_minor`), `orders`, `order_items`, `payment_attempts`, `refunds`, `outbox_events`. Seed script loading the provided data idempotently (upsert by id).

## Requirement questions
| # | Question | Proposed assumption | Risk | Decision |
|---|---|---|---|---|
| 1 | **Where is the seed data?** The PDF mentions it but doesn't include it. | Check the email/attachments from orders-service. If missing — ask recruiter, and meanwhile create a realistic seed covering all edge cases (see below), clearly labelled | high | |
| 2 | Is customer email unique? Case-sensitive? | Unique, compared case-insensitively (store lowercased + `citext` or unique index on `lower(email)`) | med | |
| 3 | Coupon codes: unique globally or per customer? | Per customer: UNIQUE(customer_id, lower(code)) | low | |
| 4 | Keep coupons as JSON on customer or separate table? | Separate table — needed to mark redemption atomically and avoid JSON race conditions | low | |
| 5 | Seed data inconsistencies (GB+EUR customer, product with no price in a currency, negative stock, discount >100)? | Don't "fix" data silently: seed as-is, enforce rules at order time; log warnings in seed; document in ASSUMPTIONS | med | |
| 6 | IDs: keep given string ids? | Yes for customers/products (string PK). Orders: UUID v4 (or ULID for sortability) + human `orderNumber` optional | low | |
| 7 | Should `completedOrdersCount`/`abandonedOrdersCount` be maintained by the Orders module? | Yes — they're the strongest hint of hidden rules: paid → completed++, expired → abandoned++. Refund → no change (or decrement?) → see T-701 | med | |

## Acceptance criteria
- [ ] `npm run db:migrate && npm run db:seed` works on empty DB; running seed twice doesn't duplicate
- [ ] CHECK constraints: `in_stock` integer, quantity > 0, money ≥ 0, statuses in allowed set
- [ ] Indexes: `orders(payment_status, expires_at)`, `orders(customer_id, created_at desc)`, `outbox_events(status, next_attempt_at)`
- [ ] FK + UNIQUE constraints as in questions above
- [ ] `npm run db:reset` for demos

## Implementation ideas
- Use Prisma enums for statuses (maps to Postgres enums) or text + CHECK (easier to migrate; pick one and note why).
- If no seed was provided, include: GB/GBP customer, IE/EUR customer, an inconsistent GB/EUR customer, coupons (valid all-category, valid furniture-only, expired, 100%), products (in stock, out of stock + allow overselling, out of stock no overselling, GBP-only, uncategorised, last item with stock 1).
- `version` column on products is optional (not needed with conditional updates).

## Tests
Seed idempotency check (manual is fine); schema covered by integration tests later.

## AI plan
- **Plan mode is essential here**: ask for schema proposal → review against PLAN.md §2 → then generate.
- After migration: `architecture-reviewer` on `prisma/schema.prisma` ("check constraints and indexes for the worker queries"). Log any real finding with `/ai-log`.
- Prompt: `Propose a Prisma schema for the entities in PLAN §2. Explain each index and constraint in one line. Use text+CHECK or enums—tell me trade-offs. Don't write the migration yet.`

## Definition of done
Migration + seed committed; ER summary pasted into docs/ARCHITECTURE.md draft.

## Notes & decisions
_(fill in)_
