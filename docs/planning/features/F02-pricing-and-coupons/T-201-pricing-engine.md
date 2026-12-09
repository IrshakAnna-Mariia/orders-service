# T-201 — Pricing engine (pure functions, TDD)
**Feature:** F02 Pricing · **Priority:** P0 · **Estimate:** 35 min · **Day/Block:** D1 1:40 · **Depends on:** T-001

## Context
Brief §6.2 (prices in minor units, excl. VAT), §7.1 (VAT by delivery country, discounts, review totals). This is where most "silent" bugs hide → best ROI for tests, and the best place to show deliberate decisions.

## Scope
`packages/shared/src/pricing/`:
- `calculateQuote(input: { lines: {productId, category, unitPriceMinor, quantity}[], vatRateBps, coupon?: {percentage, category|null} }): Quote`
- `Quote = { lines: QuoteLine[], subtotalMinor, discountMinor, vatMinor, totalMinor }`
- `vatRateFor(country)`, `roundHalfUpDiv(numerator, denominator)`
No DB, no I/O — reused by API (authoritative) and FE (types only; FE always shows server quote).

## Requirement questions
| # | Question | Proposed assumption | Risk | Decision |
|---|---|---|---|---|
| 1 | Discount before or after VAT? | Before (VAT on discounted price) — standard UK/IE VAT treatment for retailer discounts | high | |
| 2 | Rounding mode and granularity (per line vs order)? | Per line, half-up; order totals = sum of lines (lines always reconcile; invoice-friendly) | med | |
| 3 | Which VAT rates? | Standard: GB 20%, IE 23%. Verify current rates (web search) and cite source in ASSUMPTIONS. Snapshot rate on order | med | |
| 4 | VAT rate keyed by delivery country or currency? | Delivery country (brief: "applicable in the order's delivery country"). GB customer paying EUR → still 20% | med | |
| 5 | Is VAT displayed per line or only total? | Both available in API; UI shows totals + per-line net | low | |
| 6 | Max quantity per line? | 1..99 (zod), prevents overflow and silly orders; document | low | |
| 7 | Same product twice in the cart? | Merge lines by productId before pricing | low | |

## Acceptance criteria
- [ ] All mandatory cases from skill `money-and-pricing` pass
- [ ] No floating-point anywhere in results (`Number.isSafeInteger` asserted in tests)
- [ ] `subtotal - discount + vat === total` invariant holds (property-style test with random carts, seeded)

## Implementation ideas
- `roundHalfUpDiv(a, b) = Math.floor((2*a + b) / (2*b))` for non-negative ints — pure integer math, no float.
- Discount: `roundHalfUpDiv(lineSubtotal * pct, 100)`; VAT: `roundHalfUpDiv(lineNet * bps, 10000)`.
- Optional: fast-check for property tests (if already familiar; otherwise simple seeded loop).

## Tests (write first)
| id | case | expected (hand-computed) |
|---|---|---|
| P1 | GBP 1×1000, GB, no coupon | net 1000, VAT 200, total 1200 |
| P2 | EUR 2×999, IE | net 1998, VAT 459.54→460, total 2458 |
| P3 | 10% coupon on 1×1005 GB | disc 100.5→101, net 904, VAT 180.8→181, total 1085 |
| P4 | furniture coupon 20%, cart furniture 1×5000 + electronics 1×3000 | disc 1000 only on furniture |
| P5 | null-category 15% on mixed incl. uncategorised | all lines discounted |
| P6 | 100% coupon | total 0 |
| P7 | qty 99 × 999999 | safe integer |
*(verify P2/P3 numbers by hand — that check itself is a nice "I validated AI output" example)*

## AI plan
1. `Use the test-engineer subagent in plan-only mode: design test cases for calculateQuote per the money-and-pricing skill.`
2. Review the table — **recompute 2–3 expected values by hand**. If AI got one wrong → `/ai-log` (great "AI was wrong" example).
3. Then `Implement calculateQuote to make these tests pass. Integer math only.`

## Definition of done
Tests green; pricing documented in DECISIONS section with the formula.

## Notes & decisions
_(fill in)_
