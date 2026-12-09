// Shared between API and web: domain constants, zod schemas and DTO types.
// Feature code (pricing, order schemas, DTOs) will be added here per ticket.
export const CURRENCIES = ['GBP', 'EUR'] as const;
export type Currency = (typeof CURRENCIES)[number];

export const DELIVERY_COUNTRIES = ['GB', 'IE'] as const;
export type DeliveryCountry = (typeof DELIVERY_COUNTRIES)[number];

export const CATEGORIES = ['furniture', 'electronics'] as const;
export type Category = (typeof CATEGORIES)[number];

/** Money is always stored and calculated in integer minor units (pence / cents). */
export type Minor = number;

export interface ApiErrorBody {
  error: { code: string; message: string; details?: unknown };
}

export interface HealthDto {
  status: 'ok';
  db: 'ok';
}

export * from './pricing';
export * from './coupons';
