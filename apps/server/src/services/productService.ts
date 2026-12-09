import {
  LOW_STOCK_THRESHOLD,
  type Availability,
  type Category,
  type Currency,
  type ProductDto,
  type ProductListQuery,
} from '@orders-service/shared';
import type { Db } from '../db/pool';

interface ProductRow {
  id: string;
  name: string;
  short_description: string;
  in_stock: number;
  allow_selling_when_out_of_stock: boolean;
  category: Category | null;
  price_gbp_minor: number | null;
  price_eur_minor: number | null;
}

const SELECT_PRODUCTS = `SELECT id, name, short_description, in_stock, allow_selling_when_out_of_stock, category,
  price_gbp_minor, price_eur_minor FROM products`;

/** Maps raw stock to what customers see; exact stock is only exposed for low, non-backorderable stock (T-101 Q2/Q3/Q6). */
export function toAvailability(
  inStock: number,
  allowSellingWhenOutOfStock: boolean,
): { availability: Availability; availableQuantity?: number } {
  if (inStock <= 0)
    return {
      availability: allowSellingWhenOutOfStock ? 'backorder' : 'out_of_stock',
    };
  if (inStock <= LOW_STOCK_THRESHOLD && !allowSellingWhenOutOfStock) {
    return { availability: 'low_stock', availableQuantity: inStock };
  }
  return { availability: 'in_stock' };
}

function toDto(row: ProductRow, currency: Currency): ProductDto {
  const priceMinor = currency === 'GBP' ? row.price_gbp_minor : row.price_eur_minor;
  const stock = toAvailability(row.in_stock, row.allow_selling_when_out_of_stock);
  return {
    id: row.id,
    name: row.name,
    shortDescription: row.short_description,
    category: row.category,
    currency,
    priceMinor,
    ...stock,
    purchasable: priceMinor !== null && stock.availability !== 'out_of_stock',
  };
}

export async function listProducts(
  db: Db,
  { currency, category, q }: ProductListQuery,
): Promise<ProductDto[]> {
  const where: string[] = [];
  const params: unknown[] = [];
  if (category === 'uncategorised') {
    where.push('category IS NULL');
  } else if (category) {
    params.push(category);
    where.push(`category = $${params.length}`);
  }
  if (q) {
    // position() is a literal substring match: no LIKE wildcards to escape.
    params.push(q);
    where.push(`position(lower($${params.length}) in lower(name)) > 0`);
  }
  const sql = `${SELECT_PRODUCTS} ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY name, id`;
  const { rows } = await db.query<ProductRow>(sql, params);
  return rows.map((row) => toDto(row, currency));
}

export async function getProduct(db: Db, id: string, currency: Currency): Promise<ProductDto | null> {
  const { rows } = await db.query<ProductRow>(`${SELECT_PRODUCTS} WHERE id = $1`, [id]);
  return rows[0] ? toDto(rows[0], currency) : null;
}
