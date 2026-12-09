# T-802 — Product catalog & cart
**Feature:** F08 Frontend · **Priority:** P0 · **Estimate:** 25 min · **Day/Block:** D2 3:20 · **Depends on:** T-801, T-101

## Scope
- Grid of product cards (name, short description, category chip, net price "excl. VAT" in customer currency, availability badge, qty stepper, Add)
- Unpriced products: disabled with "Not available in your currency"
- Filter by category (all / furniture / electronics / other)
- Cart: client state (Zustand or context + sessionStorage), qty edit, remove; cart page calls quote (T-803)

## Requirement questions
| # | Question | Proposed assumption | Risk | Decision |
|---|---|---|---|---|
| 1 | Limit qty in UI by availability? | Max = 99; for non-backorder products max = available (from API `availableQuantity` if exposed) — server re-validates anyway | low | |
| 2 | Cart persisted server-side? | No (client-side cart); order is the persisted entity | low | |
| 3 | Show VAT-inclusive estimate in catalog? | Optional: "≈ £12.00 incl. VAT" using country rate — P2 | low | |

## Acceptance criteria
- [ ] Add multiple products with different quantities
- [ ] Cart badge count updates; cart survives refresh
- [ ] Mobile: cards one per row, sticky "View cart" button

## AI plan
Cursor. Consider asking AI for an accessibility pass (labels, keyboard on qty stepper) — quick review step.

## Notes & decisions
_(fill in)_
