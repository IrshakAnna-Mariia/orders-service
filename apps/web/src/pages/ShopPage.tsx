import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { formatMoney, type ProductCategoryFilter, type ProductDto } from '@orders-service/shared';
import { errorMessage } from '../api/errors';
import { useProducts } from '../api/products';
import { useCart } from '../cart/CartProvider';
import { AvailabilityBadge, maxQuantityFor } from '../components/AvailabilityBadge';
import { QuantityStepper } from '../components/QuantityStepper';
import { useCustomer } from '../session/SessionProvider';

const FILTERS: { value: ProductCategoryFilter | undefined; label: string }[] = [
  { value: undefined, label: 'All' },
  { value: 'furniture', label: 'Furniture' },
  { value: 'electronics', label: 'Electronics' },
  { value: 'uncategorised', label: 'Other' },
];

const CATEGORY_LABEL: Record<string, string> = { furniture: 'Furniture', electronics: 'Electronics' };

/** Catalog in the customer's currency, net prices (A-18), filter by category, add to cart (T-802). */
export function ShopPage() {
  const customer = useCustomer();
  const [category, setCategory] = useState<ProductCategoryFilter | undefined>(undefined);
  const products = useProducts(customer.orderCurrency, category);
  const cart = useCart();

  return (
    <div className="pb-20 sm:pb-0">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="text-2xl font-semibold">Shop</h1>
          <p className="text-sm text-gray-600">
            Prices in {customer.orderCurrency}, excl. VAT. VAT for {customer.deliveryCountry} is added at
            checkout.
          </p>
        </div>
        <div
          role="group"
          aria-label="Filter by category"
          className="-mx-4 flex gap-2 overflow-x-auto px-4 pb-1 sm:mx-0 sm:px-0"
        >
          {FILTERS.map((f) => {
            const active = f.value === category;
            return (
              <button
                key={f.label}
                type="button"
                aria-pressed={active}
                onClick={() => setCategory(f.value)}
                className={`shrink-0 rounded-full border px-4 py-1.5 text-sm font-medium focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 ${
                  active
                    ? 'border-indigo-600 bg-indigo-600 text-white'
                    : 'border-gray-300 bg-white text-gray-700 hover:bg-gray-100'
                }`}
              >
                {f.label}
              </button>
            );
          })}
        </div>
      </div>

      <div className="mt-5">
        {products.isPending ? (
          <ul aria-label="Loading products" className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {Array.from({ length: 6 }, (_, i) => (
              <li key={i} className="h-56 animate-pulse rounded-xl border border-gray-200 bg-white" />
            ))}
          </ul>
        ) : products.isError ? (
          <div role="alert" className="rounded-xl border border-red-200 bg-white p-6 text-center">
            <p className="text-sm text-red-700">{errorMessage(products.error)}</p>
            <button
              type="button"
              onClick={() => products.refetch()}
              className="mt-3 rounded-lg border border-gray-300 px-4 py-2 text-sm font-medium hover:bg-gray-100"
            >
              Retry
            </button>
          </div>
        ) : products.data.length === 0 ? (
          <p className="rounded-xl border border-gray-200 bg-white p-8 text-center text-sm text-gray-600">
            No products in this category.
          </p>
        ) : (
          <ul className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {products.data.map((p) => (
              <li key={p.id}>
                <ProductCard
                  product={p}
                  inCart={cart.quantityOf(p.id)}
                  onAdd={(qty) => cart.add(p.id, qty, maxQuantityFor(p))}
                />
              </li>
            ))}
          </ul>
        )}
      </div>

      {cart.count > 0 && (
        // Mobile: sticky "View cart" (T-802 AC); on larger screens the header badge is enough.
        <div className="fixed inset-x-0 bottom-0 z-40 border-t border-gray-200 bg-white/95 p-3 backdrop-blur sm:hidden">
          <Link
            to="/cart"
            className="flex w-full items-center justify-center rounded-lg bg-indigo-600 px-4 py-3 text-base font-medium text-white hover:bg-indigo-700"
          >
            View cart ({cart.count})
          </Link>
        </div>
      )}
    </div>
  );
}

function ProductCard({
  product,
  inCart,
  onAdd,
}: {
  product: ProductDto;
  inCart: number;
  onAdd: (quantity: number) => number;
}) {
  const max = Math.max(1, maxQuantityFor(product) - inCart);
  const [quantity, setQuantity] = useState(1);
  const [added, setAdded] = useState(false);
  const unpriced = product.priceMinor === null;
  const disabled = !product.purchasable || inCart >= maxQuantityFor(product);

  useEffect(() => {
    if (!added) return;
    const t = setTimeout(() => setAdded(false), 1500);
    return () => clearTimeout(t);
  }, [added]);
  useEffect(() => setQuantity((q) => Math.min(q, max)), [max]);

  const reason = unpriced
    ? 'Not available in your currency'
    : product.availability === 'out_of_stock'
      ? 'Out of stock'
      : inCart >= maxQuantityFor(product)
        ? 'Maximum quantity already in your cart'
        : null;

  return (
    <article
      aria-label={product.name}
      className={`flex h-full flex-col rounded-xl border bg-white p-4 shadow-sm ${product.purchasable ? 'border-gray-200' : 'border-gray-200 opacity-75'}`}
    >
      <div className="flex items-start justify-between gap-2">
        <h2 className="font-medium text-gray-900">{product.name}</h2>
        {product.category && (
          <span className="shrink-0 rounded-full bg-gray-100 px-2 py-0.5 text-xs text-gray-600">
            {CATEGORY_LABEL[product.category] ?? product.category}
          </span>
        )}
      </div>
      <p className="mt-1 flex-1 text-sm text-gray-600">{product.shortDescription}</p>

      <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
        {unpriced ? (
          <span className="text-sm text-gray-500">No price in {product.currency}</span>
        ) : (
          <p>
            <span className="text-lg font-semibold">
              {formatMoney(product.priceMinor!, product.currency)}
            </span>{' '}
            <span className="text-xs text-gray-500">excl. VAT</span>
          </p>
        )}
        <AvailabilityBadge product={product} />
      </div>

      <div className="mt-4 flex items-center gap-2">
        <QuantityStepper
          value={quantity}
          max={max}
          onChange={setQuantity}
          label={product.name}
          disabled={disabled}
        />
        <button
          type="button"
          disabled={disabled}
          onClick={() => {
            onAdd(quantity);
            setQuantity(1);
            setAdded(true);
          }}
          className="h-10 flex-1 rounded-lg bg-indigo-600 px-3 text-sm font-medium text-white hover:bg-indigo-700 focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:bg-gray-300"
        >
          {added ? 'Added ✓' : 'Add to cart'}
        </button>
      </div>
      <p aria-live="polite" className="mt-2 min-h-5 text-xs text-gray-500">
        {reason ?? (inCart > 0 ? `In cart: ${inCart}` : '')}
      </p>
    </article>
  );
}
