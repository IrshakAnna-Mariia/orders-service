import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import {
  formatMoney,
  type Currency,
  type OrderLineDto,
  type QuoteDto,
  type QuoteRequest,
} from '@orders-service/shared';
import { ApiError } from '../api/client';
import { useCustomerProfile } from '../api/customers';
import { errorCode, errorMessage, errorProductIds, isCouponError } from '../api/errors';
import { useCreateOrder, useQuote } from '../api/orders';
import { useProducts } from '../api/products';
import { useCart, type CartItem } from '../cart/CartProvider';
import { AvailabilityBadge, maxQuantityFor } from '../components/AvailabilityBadge';
import { QuantityStepper } from '../components/QuantityStepper';
import { useDebouncedValue } from '../hooks/useDebouncedValue';
import { useCustomer } from '../session/SessionProvider';

const QUOTE_DEBOUNCE_MS = 300;

/** Display only: basis points → "20%" / "12.5%". */
const formatBps = (bps: number) =>
  new Intl.NumberFormat('en-GB', { style: 'percent', maximumFractionDigits: 2 }).format(bps / 10_000);

const sameItems = (a: CartItem[], b: CartItem[]) =>
  a.length === b.length &&
  a.every((x, i) => x.productId === b[i]!.productId && x.quantity === b[i]!.quantity);

/**
 * Cart + checkout review (T-802, T-803). Every amount shown comes from the server quote (POST /orders/quote,
 * debounced); the client never adds, multiplies, discounts or taxes money. Place order sends the total the customer
 * saw (`expectedTotalMinor`) and one Idempotency-Key per checkout attempt.
 */
export function CartPage() {
  const customer = useCustomer();
  const cart = useCart();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const products = useProducts(customer.orderCurrency);
  const profile = useCustomerProfile(customer);

  // Coupon: `applied` goes into the quote; a COUPON_* error drops it and shows the message under the input.
  const [couponInput, setCouponInput] = useState('');
  const [appliedCoupon, setAppliedCoupon] = useState<string | undefined>();
  const [couponError, setCouponError] = useState<string | null>(null);

  // Quote: debounced cart items + coupon (applies immediately).
  const debouncedItems = useDebouncedValue(cart.items, QUOTE_DEBOUNCE_MS);
  const quoteRequest = useMemo<QuoteRequest | null>(
    () =>
      debouncedItems.length
        ? { email: customer.email, items: debouncedItems, couponCode: appliedCoupon }
        : null,
    [customer.email, debouncedItems, appliedCoupon],
  );
  const quote = useQuote(quoteRequest);

  useEffect(() => {
    if (quote.isError && isCouponError(quote.error)) {
      setCouponError(errorMessage(quote.error));
      setAppliedCoupon(undefined);
    }
  }, [quote.isError, quote.error]);

  // Place order
  const createOrder = useCreateOrder();
  const attempt = useRef<{ fingerprint: string; key: string } | null>(null);
  const [placeError, setPlaceError] = useState<unknown>(null);
  const [priceChanged, setPriceChanged] = useState<{ fromMinor: number; toMinor: number } | null>(null);

  // A changed cart or coupon invalidates the outcome of the last attempt (shortage highlights, price notice).
  useEffect(() => {
    setPlaceError(null);
    setPriceChanged(null);
  }, [cart.items, appliedCoupon]);

  const applyCoupon = (code: string) => {
    const trimmed = code.trim();
    if (!trimmed) return;
    setCouponError(null);
    setAppliedCoupon(trimmed);
    setCouponInput('');
  };
  const onCouponSubmit = (e: FormEvent) => {
    e.preventDefault();
    applyCoupon(couponInput);
  };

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

  const catalog = new Map(products.data.map((p) => [p.id, p]));
  const shownQuote: QuoteDto | undefined = quote.data;
  const quoteLines = new Map<string, OrderLineDto>(shownQuote?.lines.map((l) => [l.productId, l]) ?? []);
  // The quote on screen describes exactly the current cart and coupon, and nothing is loading.
  const quoteIsCurrent =
    !!shownQuote &&
    quote.isSuccess &&
    !quote.isPlaceholderData &&
    !quote.isFetching &&
    sameItems(debouncedItems, cart.items) &&
    (shownQuote.coupon?.code.toLowerCase() ?? undefined) === appliedCoupon?.toLowerCase();

  // Lines to highlight: quote errors (unknown / unpriced products), quote warnings and the last place-order error.
  const quoteErrorIds = quote.isError && !isCouponError(quote.error) ? errorProductIds(quote.error) : [];
  const shortageIds = new Set([
    ...(shownQuote?.warnings.map((w) => w.productId) ?? []),
    ...(errorCode(placeError) === 'INSUFFICIENT_STOCK' ? errorProductIds(placeError) : []),
  ]);
  const unavailableIds = new Set([
    ...quoteErrorIds,
    ...cart.items.filter((i) => !catalog.get(i.productId)?.purchasable).map((i) => i.productId),
  ]);
  const blocked = unavailableIds.size > 0 || shortageIds.size > 0;
  const canPlace = quoteIsCurrent && !blocked && !createOrder.isPending;

  const placeOrder = () => {
    if (!shownQuote || !canPlace) return;
    const body = {
      email: customer.email,
      items: cart.items,
      couponCode: appliedCoupon,
      expectedTotalMinor: shownQuote.totalMinor,
    };
    // One key per checkout attempt: the same request (double click, retry after a network error) reuses it, so the
    // server creates at most one order; any change to the request is a new attempt with a new key.
    const fingerprint = JSON.stringify(body);
    if (attempt.current?.fingerprint !== fingerprint)
      attempt.current = { fingerprint, key: crypto.randomUUID() };
    setPlaceError(null);
    createOrder.mutate(
      { body, idempotencyKey: attempt.current.key },
      {
        onSuccess: (order) => {
          navigate(`/orders/${order.id}`);
          cart.clear();
          queryClient.removeQueries({ queryKey: ['quote'] });
          void queryClient.invalidateQueries({ queryKey: ['customer'] }); // coupon is now reserved
          void queryClient.invalidateQueries({ queryKey: ['products'] }); // stock changed
        },
        onError: (error) => {
          setPlaceError(error);
          if (error instanceof ApiError && error.code === 'PRICE_CHANGED') {
            const next = (error.details as { quote?: QuoteDto } | undefined)?.quote;
            if (next && quoteRequest) {
              // Show the new prices right away; the customer confirms by placing again (new total → new key).
              queryClient.setQueryData(['quote', quoteRequest], next);
              setPriceChanged({ fromMinor: shownQuote.totalMinor, toMinor: next.totalMinor });
            } else void quote.refetch();
          } else if (errorCode(error) === 'INSUFFICIENT_STOCK') {
            void quote.refetch();
            void queryClient.invalidateQueries({ queryKey: ['products'] });
          }
        },
      },
    );
  };

  const currency: Currency = customer.orderCurrency;
  const money = (minor: number) => formatMoney(minor, currency);
  const usableCoupons = profile.data.coupons.filter((c) => c.usable);
  const placeErrorShown =
    placeError && errorCode(placeError) !== 'PRICE_CHANGED' ? errorMessage(placeError) : null;
  const quoteErrorShown = quote.isError && !isCouponError(quote.error) ? errorMessage(quote.error) : null;

  return (
    <div className="grid gap-6 lg:grid-cols-[1fr_22rem]">
      <section aria-labelledby="cart-heading">
        <h1 id="cart-heading" className="text-2xl font-semibold">
          Cart
        </h1>
        <ul className="mt-4 divide-y divide-gray-200 rounded-xl border border-gray-200 bg-white shadow-sm">
          {cart.items.map((item) => {
            const product = catalog.get(item.productId);
            const line = quoteLines.get(item.productId);
            const name = product?.name ?? line?.productName ?? 'Unknown product';
            const unavailable = unavailableIds.has(item.productId);
            const short = shortageIds.has(item.productId);
            const max = product ? maxQuantityFor(product) : item.quantity;
            return (
              <li
                key={item.productId}
                className={`flex flex-col gap-3 p-4 sm:flex-row sm:items-center ${
                  unavailable || short ? 'bg-red-50' : ''
                }`}
              >
                <div className="min-w-0 flex-1">
                  <p className="font-medium text-gray-900">{name}</p>
                  {line && !unavailable ? (
                    <p className="text-sm text-gray-600">
                      {line.quantity} × {money(line.unitPriceMinor)}
                      {line.discountMinor > 0 && (
                        <span className="text-green-700"> · coupon −{money(line.discountMinor)}</span>
                      )}
                    </p>
                  ) : null}
                  {unavailable && (
                    <p className="text-sm text-red-700">
                      {product ? 'Not available to order' : 'No longer available'}: please remove it.
                    </p>
                  )}
                  {short && !unavailable && (
                    <p className="text-sm text-red-700">
                      Not enough in stock for this quantity: please lower it.
                    </p>
                  )}
                  {product && (
                    <div className="mt-1">
                      <AvailabilityBadge product={product} />
                    </div>
                  )}
                </div>
                <div className="flex items-center justify-between gap-3 sm:justify-end">
                  <QuantityStepper
                    value={item.quantity}
                    max={Math.max(max, 1)}
                    onChange={(q) =>
                      cart.setQuantity(item.productId, q, product ? maxQuantityFor(product) : undefined)
                    }
                    label={name}
                    disabled={!product?.purchasable || createOrder.isPending}
                  />
                  <p className="w-24 text-right text-sm font-medium tabular-nums">
                    {line && !unavailable ? money(line.netMinor) : '—'}
                  </p>
                  <button
                    type="button"
                    onClick={() => cart.remove(item.productId)}
                    disabled={createOrder.isPending}
                    className="rounded-md px-2 py-2 text-sm font-medium text-red-600 hover:bg-red-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-red-400 disabled:opacity-50"
                    aria-label={`Remove ${name} from cart`}
                  >
                    Remove
                  </button>
                </div>
              </li>
            );
          })}
        </ul>
        <p className="mt-2 text-xs text-gray-500">Line amounts are after coupon, excluding VAT.</p>
        <Link to="/shop" className="mt-3 inline-block text-sm font-medium text-indigo-600 hover:underline">
          ← Continue shopping
        </Link>
      </section>

      <aside className="h-fit space-y-5 rounded-xl border border-gray-200 bg-white p-5 shadow-sm lg:sticky lg:top-6">
        {/* Coupon */}
        <section aria-labelledby="coupon-heading">
          <h2 id="coupon-heading" className="font-semibold">
            Coupon
          </h2>
          {appliedCoupon ? (
            <div className="mt-2 flex items-center justify-between rounded-lg bg-green-50 px-3 py-2 text-sm">
              <span>
                <span className="font-mono font-semibold">{shownQuote?.coupon?.code ?? appliedCoupon}</span>
                {shownQuote?.coupon && (
                  <span className="text-green-800">
                    {' '}
                    · {formatBps(shownQuote.coupon.discountBps)} off
                    {shownQuote.coupon.category ? ` ${shownQuote.coupon.category}` : ''}
                  </span>
                )}
              </span>
              <button
                type="button"
                onClick={() => setAppliedCoupon(undefined)}
                disabled={createOrder.isPending}
                className="font-medium text-red-600 hover:underline disabled:opacity-50"
              >
                Remove
              </button>
            </div>
          ) : (
            <>
              {usableCoupons.length > 0 && (
                <ul className="mt-2 flex flex-wrap gap-2" aria-label="Your coupons">
                  {usableCoupons.map((c) => (
                    <li key={c.code}>
                      <button
                        type="button"
                        onClick={() => applyCoupon(c.code)}
                        className="rounded-full border border-indigo-200 bg-indigo-50 px-3 py-1.5 text-xs font-medium text-indigo-700 hover:bg-indigo-100"
                      >
                        <span className="font-mono">{c.code}</span> · {c.discountPercentage}%
                        {c.category ? ` ${c.category}` : ''}
                      </button>
                    </li>
                  ))}
                </ul>
              )}
              <form onSubmit={onCouponSubmit} className="mt-2 flex gap-2">
                <label htmlFor="coupon" className="sr-only">
                  Coupon code
                </label>
                <input
                  id="coupon"
                  value={couponInput}
                  onChange={(e) => {
                    setCouponInput(e.target.value);
                    setCouponError(null);
                  }}
                  placeholder="Coupon code"
                  autoComplete="off"
                  maxLength={50}
                  aria-invalid={couponError ? true : undefined}
                  aria-describedby={couponError ? 'coupon-error' : undefined}
                  className="min-w-0 flex-1 rounded-lg border border-gray-300 px-3 py-2 text-sm focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-200"
                />
                <button
                  type="submit"
                  disabled={!couponInput.trim()}
                  className="rounded-lg border border-gray-300 px-3 py-2 text-sm font-medium hover:bg-gray-100 disabled:opacity-50"
                >
                  Apply
                </button>
              </form>
            </>
          )}
          {couponError && (
            <p id="coupon-error" role="alert" className="mt-2 text-sm text-red-700">
              {couponError}
            </p>
          )}
        </section>

        {/* Totals: server quote only */}
        <section aria-labelledby="summary-heading" aria-busy={!quoteIsCurrent && !quote.isError}>
          <div className="flex items-baseline justify-between">
            <h2 id="summary-heading" className="font-semibold">
              Summary
            </h2>
            {!quoteIsCurrent && !quote.isError && (
              <span className="text-xs text-gray-500" aria-live="polite">
                Updating…
              </span>
            )}
          </div>
          {shownQuote && !quote.isError ? (
            <dl className={`mt-2 space-y-1 text-sm ${quoteIsCurrent ? '' : 'opacity-60'}`}>
              <div className="flex justify-between">
                <dt className="text-gray-600">Subtotal</dt>
                <dd className="tabular-nums">{money(shownQuote.subtotalMinor)}</dd>
              </div>
              {shownQuote.discountMinor > 0 && (
                <div className="flex justify-between text-green-700">
                  <dt>Discount{shownQuote.coupon ? ` (${shownQuote.coupon.code})` : ''}</dt>
                  <dd className="tabular-nums">−{money(shownQuote.discountMinor)}</dd>
                </div>
              )}
              <div className="flex justify-between">
                <dt className="text-gray-600">
                  VAT {formatBps(shownQuote.vatRateBps)} ({shownQuote.deliveryCountry})
                </dt>
                <dd className="tabular-nums">{money(shownQuote.vatMinor)}</dd>
              </div>
              <div className="flex justify-between border-t border-gray-200 pt-2 text-base font-semibold">
                <dt>Total to pay</dt>
                <dd className="tabular-nums" aria-live="polite">
                  {money(shownQuote.totalMinor)}
                </dd>
              </div>
            </dl>
          ) : quoteErrorShown ? (
            <div role="alert" className="mt-2 text-sm text-red-700">
              <p>{quoteErrorShown}</p>
              {quoteErrorIds.length === 0 && (
                <button
                  type="button"
                  onClick={() => quote.refetch()}
                  className="mt-2 rounded-lg border border-gray-300 px-3 py-1.5 font-medium text-gray-800 hover:bg-gray-100"
                >
                  Retry
                </button>
              )}
            </div>
          ) : (
            <div aria-label="Calculating totals" className="mt-2 h-24 animate-pulse rounded-lg bg-gray-100" />
          )}
        </section>

        {priceChanged && (
          <p role="alert" className="rounded-lg bg-amber-50 p-3 text-sm text-amber-900">
            Prices have changed since you reviewed your order: the total is now{' '}
            <strong>{money(priceChanged.toMinor)}</strong> (was {money(priceChanged.fromMinor)}). Check the
            summary and confirm to place the order.
          </p>
        )}
        {blocked && !quoteErrorShown && (
          <p role="alert" className="text-sm text-red-700">
            {shortageIds.size > 0
              ? 'Lower the highlighted quantities to continue.'
              : 'Remove unavailable products to continue.'}
          </p>
        )}
        {placeErrorShown && errorCode(placeError) !== 'INSUFFICIENT_STOCK' && (
          <p role="alert" className="text-sm text-red-700">
            {placeErrorShown}
          </p>
        )}

        <div>
          <button
            type="button"
            onClick={placeOrder}
            disabled={!canPlace}
            className="w-full rounded-lg bg-indigo-600 px-4 py-3 text-sm font-medium text-white hover:bg-indigo-700 focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-400 disabled:cursor-not-allowed disabled:bg-gray-300"
          >
            {createOrder.isPending
              ? 'Placing order…'
              : priceChanged
                ? `Confirm and place order (${money(priceChanged.toMinor)})`
                : 'Place order'}
          </button>
          <p className="mt-2 text-xs text-gray-500">
            You&apos;ll pay on the next step. After placing the order you have a limited time to pay; the
            deadline is shown on the order page.
          </p>
        </div>
      </aside>
    </div>
  );
}
