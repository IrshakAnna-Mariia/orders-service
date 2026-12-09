# T-804 — Orders list, order details, statuses & actions
**Feature:** F08 Frontend · **Priority:** P0 · **Estimate:** 35 min · **Day/Block:** D2 4:00 · **Depends on:** T-401, T-501, T-701

## Context
Brief §7.5: list orders, view details, current order & payment statuses, perform available actions.

## Scope
- `GET /api/orders?email=` (API part: add if not done, sorted desc, cursor pagination optional) → list: date, short id, items count, total, status badges. Table on desktop, cards on mobile
- Details: snapshot lines, discount, VAT, total; status badges (order + payment); timeline (created, attempts, paid, email sent, refund…); countdown to `expiresAt` while pending
- Actions driven by server: API returns `availableActions: ['pay','refund']` → UI renders buttons from it (single source of truth for rules!)
  - Pending: "Simulate successful payment" / "Simulate failed payment"
  - Paid: "Request full refund" (confirm dialog)
- Polling with TanStack Query `refetchInterval` while `pending` or `refund_pending`
- Email notification status (sent / retrying / failed) — great to show outbox behaviour

## Requirement questions
| # | Question | Proposed assumption | Risk | Decision |
|---|---|---|---|---|
| 1 | "Previously created orders" — of the current customer or all? | Current customer's (by email). Admin view out of scope | med | |
| 2 | Real-time updates: polling vs SSE/WebSocket? | Polling (3s) — simple, works across multiple API instances without sticky sessions/pub-sub. SSE noted as improvement | low | |
| 3 | Show attempts history? | Yes, compact | low | |
| 4 | Countdown hits 0 before server updates? | UI shows "Expired" (from effectiveStatus on next poll) and hides pay buttons immediately when timer ends | low | |

## Acceptance criteria
- [ ] Full happy path via UI: identify → add products → coupon → place → pay fail → pay success → email visible in Mailpit → refund → refunded
- [ ] Expiry path: place order, close tab, reopen after TTL → expired
- [ ] Buttons reflect `availableActions` only

## AI plan
Cursor for components. Then ask Claude Code: `Walk through the UI flows against brief §7.5 and acceptance criteria; list anything missing.` (AI as QA).

## Notes & decisions
_(fill in)_
