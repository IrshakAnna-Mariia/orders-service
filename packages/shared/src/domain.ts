// Domain constants and primitive types. Kept free of imports so every shared module can depend on it
// without creating an import cycle through index.ts.
export const CURRENCIES = ['GBP', 'EUR'] as const;
export type Currency = (typeof CURRENCIES)[number];

export const DELIVERY_COUNTRIES = ['GB', 'IE'] as const;
export type DeliveryCountry = (typeof DELIVERY_COUNTRIES)[number];

export const CATEGORIES = ['furniture', 'electronics'] as const;
export type Category = (typeof CATEGORIES)[number];

/** Money is always stored and calculated in integer minor units (pence / cents). */
export type Minor = number;
