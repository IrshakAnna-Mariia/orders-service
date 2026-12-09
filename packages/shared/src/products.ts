import { z } from 'zod';
import { CATEGORIES, CURRENCIES, type Category, type Currency, type Minor } from './domain';

/** Stock of 1..LOW_STOCK_THRESHOLD (non-backorderable) is shown as "Only N left" (T-101 Q2). */
export const LOW_STOCK_THRESHOLD = 5;

export const AVAILABILITIES = ['in_stock', 'low_stock', 'backorder', 'out_of_stock'] as const;
export type Availability = (typeof AVAILABILITIES)[number];

/** Category filter values; `uncategorised` selects products whose category is null. */
export const PRODUCT_CATEGORY_FILTERS = [...CATEGORIES, 'uncategorised'] as const;
export type ProductCategoryFilter = (typeof PRODUCT_CATEGORY_FILTERS)[number];

/** GET /api/products */
export const productListQuerySchema = z.object({
  currency: z.enum(CURRENCIES),
  category: z.enum(PRODUCT_CATEGORY_FILTERS).optional(),
  /** Case-insensitive substring of the product name; empty = no filter. */
  q: z
    .string()
    .trim()
    .max(100)
    .optional()
    .transform((v) => v || undefined),
});
export type ProductListQuery = z.infer<typeof productListQuerySchema>;

/** GET /api/products/:id */
export const productParamsSchema = z.object({ id: z.string().min(1).max(100) });
export const productQuerySchema = z.object({ currency: z.enum(CURRENCIES) });
export type ProductQuery = z.infer<typeof productQuerySchema>;

export interface ProductDto {
  id: string;
  name: string;
  shortDescription: string;
  category: Category | null;
  currency: Currency;
  /** Net price (excl. VAT) in `currency`; null = not sold in this currency. */
  priceMinor: Minor | null;
  availability: Availability;
  /** Only for `low_stock` (exact stock is not exposed otherwise). */
  availableQuantity?: number;
  /** Priced in this currency and not out of stock. */
  purchasable: boolean;
}
