# T-801 — App shell, routing & "Who are you?" (email identification)
**Feature:** F08 Frontend · **Priority:** P0 · **Estimate:** 20 min · **Day/Block:** D2 3:00 · **Depends on:** T-102

## Context
Brief §3: usability and consistent experience across devices; §7.5: free to organise UI/flows. No auth → email-based "session".

## Scope
- Layout: header (customer name, currency, country, "switch customer"), responsive nav: Shop · Cart (badge) · My orders
- Routes: `/` identify, `/shop`, `/cart`, `/orders`, `/orders/:id`
- Identify screen: email input → `POST /customers/lookup` → store `{email, customer}` in context + `sessionStorage` (survives refresh, per tab)
- Demo helper: list of seed emails as quick-pick buttons (dev only, `import.meta.env.DEV`) — reviewers won't have to dig in seed files
- Global error boundary + toast for API errors (map codes → messages in `api/errors.ts`)

## Requirement questions
| # | Question | Proposed assumption | Risk | Decision |
|---|---|---|---|---|
| 1 | Persist "session" across reloads? | sessionStorage (per tab, cleared on close) | low | |
| 2 | Show seed emails on UI? | Yes in dev mode only, labelled "Demo customers" | low | |
| 3 | Route guard if not identified? | Redirect to `/` with return URL | low | |

## Acceptance criteria
- [ ] Works at 375px and 1280px
- [ ] Unknown email → inline error "We couldn't find a customer with this email"
- [ ] Switching customer clears cart

## AI plan
Cursor (your daily driver), rules in `.cursor/rules/frontend.mdc`. Fast generation; you focus on UX details.

## Notes & decisions
_(fill in)_
