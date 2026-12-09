---
name: money-and-pricing
description: Rules for prices, currencies, discount coupons, VAT and rounding in the Orders module. Use whenever code or tests compute, display or store money, quotes, coupons or taxes.
---
# Money & pricing rules

## Representation
- All amounts are **integer minor units** (pence / cents). Type alias `Minor = number` (must be `Number.isSafeInteger`).
- Currency comes from `customer.orderCurrency` ("GBP" | "EUR"). Price source: `product.priceList.gbpMinor` / `eurMinor`.
- A product with no price in the customer's currency is **not purchasable** for that customer (hidden or disabled in catalog, rejected by API with 422 `PRODUCT_NOT_PRICED_IN_CURRENCY`).
- Prices in the catalog exclude VAT.
- VAT rate by **delivery country**, stored as basis points: GB = 2000 (20%), IE = 2300 (23%). Config in `packages/shared/src/vat.ts`. Snapshot `vat_rate_bps` on the order.
- Formatting only at the UI edge: `Intl.NumberFormat(locale, { style: 'currency', currency })` on `minor / 100`.

## Algorithm (per line, then sum)
```
lineSubtotal = unitPrice * qty
lineDiscount = isEligible(line, coupon) ? roundHalfUp(lineSubtotal * pct / 100) : 0
lineNet      = lineSubtotal - lineDiscount
lineVat      = roundHalfUp(lineNet * vatBps / 10000)
lineTotal    = lineNet + lineVat
order totals = sums of the line fields (so totals always reconcile with lines)
```
- `roundHalfUp(x) = Math.floor(x + 0.5)` for non-negative x; implement with integer math where possible: `Math.floor((a * b + c/2) / c)`.
- Discount is applied **before** VAT (VAT is charged on the actual consideration).

## Coupon eligibility (all must hold)
1. Coupon belongs to the ordering customer (`customer.discountCoupons`), matched by code case-insensitively, trimmed.
2. `expired === false`.
3. Not already redeemed (`redeemed_at IS NULL`) — assumption: single use, reserved at order creation, released if the order expires.
4. `0 < discountPercentage <= 100`.
5. `category === null` → applies to all lines; otherwise only to lines whose product category equals coupon category. If no line is eligible → reject with 422 `COUPON_NOT_APPLICABLE` (don't silently create an order with 0 discount).
6. Max one coupon per order.

## Error codes (API)
`CUSTOMER_NOT_FOUND` (404), `COUPON_NOT_FOUND` / `COUPON_EXPIRED` / `COUPON_ALREADY_USED` / `COUPON_NOT_APPLICABLE` (422), `INSUFFICIENT_STOCK` (409), `PRODUCT_NOT_PRICED_IN_CURRENCY` (422), `VALIDATION_ERROR` (400).

## Mandatory test cases
- single line GBP no coupon; EUR IE 23%
- rounding: a line where pct discount gives .5 minor → rounds up; VAT .5 → rounds up
- category coupon on mixed cart (only matching lines discounted)
- null-category coupon on mixed cart incl. uncategorised product
- 100% coupon → total 0, VAT 0
- totals equal the sum of lines
- quantity large (e.g. 999) stays safe integer
