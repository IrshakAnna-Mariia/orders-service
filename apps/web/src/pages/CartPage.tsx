import { Link } from 'react-router-dom';
import { formatMoney } from '@orders-service/shared';
import { errorMessage } from '../api/errors';
import { useProducts } from '../api/products';
import { useCart } from '../cart/CartProvider';
import { AvailabilityBadge, maxQuantityFor } from '../components/AvailabilityBadge';
import { QuantityStepper } from '../components/QuantityStepper';
import { useCustomer } from '../session/SessionProvider';

/**
 * Cart (T-802): lines with unit prices, quantity edit and remove. No totals here: the server quote with VAT and
 * coupon comes on the review step (T-803); the client never computes money.
 */
export function CartPage() {
  const customer = useCustomer();
  const cart = useCart();
  const products = useProducts(customer.orderCurrency);

  if (cart.items.length === 0) {
    return (
      <section className="rounded-xl border border-gray-200 bg-white p-8 text-center shadow-sm">
        <h1 className="text-xl font-semibold">Your cart is empty</h1>
        <p className="mt-2 text-sm text-gray-600">Add some products to get started.</p>
        <Link
          to="/shop"
          className="mt-4 inline-block rounded-lg bg-indigo-600 px-4 py-2.5 text-sm font-medium text-white hover:bg-indigo-700"
        >
          Go to the shop
        </Link>
      </section>
    );
  }

  if (products.isPending) {
    return (
      <div
        aria-label="Loading cart"
        className="h-48 animate-pulse rounded-xl border border-gray-200 bg-white"
      />
    );
  }
  if (products.isError) {
    return (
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
    );
  }

  const byId = new Map(products.data.map((p) => [p.id, p]));
  const hasUnavailable = cart.items.some((i) => !byId.get(i.productId)?.purchasable);

  return (
    <div className="grid gap-6 lg:grid-cols-[1fr_20rem]">
      <section aria-labelledby="cart-heading">
        <h1 id="cart-heading" className="text-2xl font-semibold">
          Cart
        </h1>
        <ul className="mt-4 divide-y divide-gray-200 rounded-xl border border-gray-200 bg-white shadow-sm">
          {cart.items.map((item) => {
            const product = byId.get(item.productId);
            const name = product?.name ?? 'Unknown product';
            return (
              <li key={item.productId} className="flex flex-col gap-3 p-4 sm:flex-row sm:items-center">
                <div className="min-w-0 flex-1">
                  <p className="font-medium text-gray-900">{name}</p>
                  {product && product.priceMinor !== null ? (
                    <p className="text-sm text-gray-600">
                      {formatMoney(product.priceMinor, product.currency)} each, excl. VAT
                    </p>
                  ) : (
                    <p className="text-sm text-red-700">
                      {product ? 'Not available in your currency' : 'No longer available'}: please remove it.
                    </p>
                  )}
                  {product && (
                    <div className="mt-1">
                      <AvailabilityBadge product={product} />
                    </div>
                  )}
                </div>
                <div className="flex items-center gap-3">
                  <QuantityStepper
                    value={item.quantity}
                    max={product ? maxQuantityFor(product) : item.quantity}
                    onChange={(q) =>
                      cart.setQuantity(item.productId, q, product ? maxQuantityFor(product) : undefined)
                    }
                    label={name}
                    disabled={!product?.purchasable}
                  />
                  <button
                    type="button"
                    onClick={() => cart.remove(item.productId)}
                    className="rounded-md px-2 py-2 text-sm font-medium text-red-600 hover:bg-red-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-red-400"
                    aria-label={`Remove ${name} from cart`}
                  >
                    Remove
                  </button>
                </div>
              </li>
            );
          })}
        </ul>
        <Link to="/shop" className="mt-3 inline-block text-sm font-medium text-indigo-600 hover:underline">
          ← Continue shopping
        </Link>
      </section>

      <aside className="h-fit rounded-xl border border-gray-200 bg-white p-5 shadow-sm lg:sticky lg:top-6">
        <h2 className="font-semibold">Summary</h2>
        <p className="mt-1 text-sm text-gray-600">
          {cart.count} {cart.count === 1 ? 'item' : 'items'}. Totals incl. VAT and your coupon are calculated
          on the next step.
        </p>
        {hasUnavailable && (
          <p role="alert" className="mt-3 text-sm text-red-700">
            Remove unavailable products to continue.
          </p>
        )}
        <button
          type="button"
          disabled
          title="Arrives with T-803"
          className="mt-4 w-full rounded-lg bg-indigo-600 px-4 py-3 text-sm font-medium text-white disabled:cursor-not-allowed disabled:bg-gray-300"
        >
          Review order (T-803)
        </button>
      </aside>
    </div>
  );
}
