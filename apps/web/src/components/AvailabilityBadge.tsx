import { MAX_LINE_QUANTITY, type Availability, type ProductDto } from '@orders-service/shared';

const STYLES: Record<Availability, string> = {
  in_stock: 'bg-green-50 text-green-700 ring-green-600/20',
  low_stock: 'bg-amber-50 text-amber-800 ring-amber-600/20',
  backorder: 'bg-sky-50 text-sky-700 ring-sky-600/20',
  out_of_stock: 'bg-gray-100 text-gray-600 ring-gray-500/20',
};

export function availabilityLabel(product: Pick<ProductDto, 'availability' | 'availableQuantity'>): string {
  switch (product.availability) {
    case 'in_stock':
      return 'In stock';
    case 'low_stock':
      return `Only ${product.availableQuantity} left`;
    case 'backorder':
      return 'Available on backorder';
    case 'out_of_stock':
      return 'Out of stock';
  }
}

export function AvailabilityBadge({
  product,
}: {
  product: Pick<ProductDto, 'availability' | 'availableQuantity'>;
}) {
  return (
    <span
      className={`inline-flex items-center rounded-full px-2 py-0.5 text-xs font-medium ring-1 ring-inset ${STYLES[product.availability]}`}
    >
      {availabilityLabel(product)}
    </span>
  );
}

/** Max quantity the UI allows (T-802 Q1): the "only N left" count for low stock, else 99. The server re-checks. */
export function maxQuantityFor(product: Pick<ProductDto, 'availability' | 'availableQuantity'>): number {
  if (product.availability === 'low_stock' && product.availableQuantity) {
    return Math.min(product.availableQuantity, MAX_LINE_QUANTITY);
  }
  return MAX_LINE_QUANTITY;
}
