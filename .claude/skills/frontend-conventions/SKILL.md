---
name: frontend-conventions
description: Conventions for the React web app in apps/web - data fetching with TanStack Query, polling, server-side quotes, idempotent mutations, error messages, responsive layout and loading/empty/error states. Use whenever writing or reviewing code in apps/web/**/*.ts(x).
---
# Frontend conventions (apps/web)

Mirrors `.cursor/rules/frontend.mdc`. Keep the two in sync.

- Data fetching only via TanStack Query hooks in `src/api/` (one file per resource). Query keys: `['orders', email]`, `['order', id]`, `['products', currency]`.
- Order details page polls (`refetchInterval` 3-5s) while `payment_status` is `pending` or `refund_pending`; stop otherwise.
- Server is the source of truth for prices: cart shows server quote (`POST /orders/quote`), never computes totals client-side.
- Mutations: disable buttons while pending; send `Idempotency-Key` (`crypto.randomUUID()`) generated once per user action.
- Map API error codes to human messages in one place (`src/api/errors.ts`).
- Import request/response types and zod schemas from `@orders-service/shared`; never duplicate API types in the web app.
- Money arrives as integer minor units; format only for display via `Intl.NumberFormat`. See skill `money-and-pricing`.
- Styling: Tailwind CSS v4 utility classes (`@tailwindcss/vite`, `@import 'tailwindcss'` in `src/styles.css`); no other CSS files or CSS-in-JS. Mobile-first: base classes for 375px, `sm:`/`lg:` for larger screens.
- Responsive: test at 375px and 1280px. Tables collapse to cards on mobile.
- Every screen handles loading, empty and error states.
