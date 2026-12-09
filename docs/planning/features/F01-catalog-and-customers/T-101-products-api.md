# T-101 — Products catalog API
**Feature:** F01 Catalog · **Priority:** P0 · **Estimate:** 20 min · **Day/Block:** D1 2:40 · **Depends on:** T-003

## Context
Brief §7.1: "Customers should be able to browse products". Product management is out of scope → read-only.

## Scope
`GET /api/products?currency=GBP|EUR&category=&q=` → `[{ id, name, shortDescription, category, priceMinor, currency, availability: 'in_stock'|'low_stock'|'backorder'|'out_of_stock', availableQuantity? }]`
`GET /api/products/:id`

## Requirement questions
| # | Question | Proposed assumption | Risk | Decision |
|---|---|---|---|---|
| 1 | Should products without a price in the customer's currency be shown? | Show greyed-out "Not available in your currency" OR hide. Proposal: API returns `priceMinor: null`, UI disables "Add" | low | |
| 2 | Show exact stock to customers? | No — show availability label; exact number only internally (business info). Low stock threshold = 5 | low | |
| 3 | Out-of-stock with `allowSellingWhenOutOfStock` — how to present? | "Available on backorder" label, still purchasable | low | |
| 4 | Is VAT-inclusive price expected in catalog (UK B2C usually shows incl. VAT)? | Catalog shows net price + "excl. VAT" label; final VAT on review step, because VAT depends on delivery country known only after email. Note as UX limitation | med | |
| 5 | Pagination needed? | Seed is small → no pagination now, but API shape allows adding `?cursor=` later (limitation) | low | |
| 6 | Negative `inStock` values in data? | Treat ≤0 as out of stock | low | |

## Acceptance criteria
- [ ] Returns price for requested currency; `null` when missing
- [ ] Availability computed correctly for 4 cases
- [ ] 400 on invalid currency (zod)

## Tests
Integration: list in GBP vs EUR; product with only GBP price; availability labels.

## AI plan
Cursor/Claude Code — routine. Let AI write it; you review the availability mapping.

## Notes & decisions
_(fill in)_
