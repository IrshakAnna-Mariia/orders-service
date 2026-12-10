import { Link } from 'react-router-dom';
import { formatMoney } from '@orders-service/shared';
import { errorMessage } from '../api/errors';
import { useOrders } from '../api/orders';
import { OrderStatusBadge, PaymentStatusBadge } from '../components/StatusBadge';
import { RefreshProblem } from '../components/RefreshProblem';
import { formatDateTime, shortId } from '../lib/format';
import { useCustomer } from '../session/SessionProvider';

/** My orders (T-804): table on desktop, cards on mobile; newest first, "Load more" for older pages. */
export function OrdersPage() {
  const customer = useCustomer();
  const orders = useOrders(customer.email);

  if (orders.isPending) {
    return (
      <div aria-label="Loading orders" className="space-y-3">
        {[0, 1, 2].map((i) => (
          <div key={i} className="h-20 animate-pulse rounded-xl border border-gray-200 bg-white" />
        ))}
      </div>
    );
  }
  // Full-page error only without data: a failed background poll keeps the list on screen (with a notice below).
  if (orders.data === undefined) {
    return (
      <div role="alert" className="rounded-xl border border-red-200 bg-white p-6 text-center">
        <p className="text-sm text-red-700">{errorMessage(orders.error)}</p>
        <button
          type="button"
          onClick={() => orders.refetch()}
          className="mt-3 rounded-lg border border-gray-300 px-4 py-2 text-sm font-medium hover:bg-gray-100"
        >
          Retry
        </button>
      </div>
    );
  }

  const items = orders.data.pages.flatMap((p) => p.items);
  if (items.length === 0) {
    return (
      <section className="rounded-xl border border-gray-200 bg-white p-8 text-center shadow-sm">
        <h1 className="text-xl font-semibold">No orders yet</h1>
        <p className="mt-2 text-sm text-gray-600">Orders you place will appear here.</p>
        <Link
          to="/shop"
          className="mt-4 inline-block rounded-lg bg-indigo-600 px-4 py-2.5 text-sm font-medium text-white hover:bg-indigo-700"
        >
          Go to the shop
        </Link>
      </section>
    );
  }

  return (
    <section aria-labelledby="orders-heading">
      <h1 id="orders-heading" className="text-2xl font-semibold">
        My orders
      </h1>
      {orders.isError && (
        <div className="mt-3">
          <RefreshProblem
            error={orders.error}
            retrying={orders.isFetching}
            onRetry={() => void orders.refetch()}
          />
        </div>
      )}

      {/* Desktop: table */}
      <div className="mt-4 hidden overflow-hidden rounded-xl border border-gray-200 bg-white shadow-sm md:block">
        <table className="w-full text-left text-sm">
          <thead className="bg-gray-50 text-xs uppercase tracking-wide text-gray-500">
            <tr>
              <th scope="col" className="px-4 py-3 font-medium">
                Date
              </th>
              <th scope="col" className="px-4 py-3 font-medium">
                Order
              </th>
              <th scope="col" className="px-4 py-3 text-right font-medium">
                Items
              </th>
              <th scope="col" className="px-4 py-3 text-right font-medium">
                Total
              </th>
              <th scope="col" className="px-4 py-3 font-medium">
                Status
              </th>
            </tr>
          </thead>
          <tbody className="divide-y divide-gray-200">
            {items.map((o) => (
              <tr key={o.id} className="hover:bg-gray-50">
                <td className="whitespace-nowrap px-4 py-3 text-gray-600">{formatDateTime(o.createdAt)}</td>
                <td className="px-4 py-3">
                  <Link
                    to={`/orders/${o.id}`}
                    className="font-mono font-medium text-indigo-600 hover:underline"
                    aria-label={`Order ${shortId(o.id)}, view details`}
                  >
                    #{shortId(o.id)}
                  </Link>
                </td>
                <td className="px-4 py-3 text-right tabular-nums">{o.itemsCount}</td>
                <td className="px-4 py-3 text-right font-medium tabular-nums">
                  {formatMoney(o.totalMinor, o.currency)}
                </td>
                <td className="px-4 py-3">
                  <div className="flex flex-wrap gap-1.5">
                    <OrderStatusBadge status={o.effectiveOrderStatus} />
                    <PaymentStatusBadge status={o.effectivePaymentStatus} />
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {/* Mobile: cards */}
      <ul className="mt-4 space-y-3 md:hidden">
        {items.map((o) => (
          <li key={o.id}>
            <Link
              to={`/orders/${o.id}`}
              className="block rounded-xl border border-gray-200 bg-white p-4 shadow-sm hover:border-indigo-300 focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-400"
            >
              <div className="flex items-baseline justify-between gap-3">
                <span className="font-mono font-medium text-indigo-600">#{shortId(o.id)}</span>
                <span className="font-semibold tabular-nums">{formatMoney(o.totalMinor, o.currency)}</span>
              </div>
              <p className="mt-1 text-sm text-gray-600">
                {formatDateTime(o.createdAt)} · {o.itemsCount} {o.itemsCount === 1 ? 'item' : 'items'}
              </p>
              <div className="mt-2 flex flex-wrap gap-1.5">
                <OrderStatusBadge status={o.effectiveOrderStatus} />
                <PaymentStatusBadge status={o.effectivePaymentStatus} />
              </div>
            </Link>
          </li>
        ))}
      </ul>

      {orders.hasNextPage && (
        <div className="mt-4 text-center">
          <button
            type="button"
            onClick={() => orders.fetchNextPage()}
            disabled={orders.isFetchingNextPage}
            className="rounded-lg border border-gray-300 bg-white px-4 py-2 text-sm font-medium hover:bg-gray-100 disabled:opacity-50"
          >
            {orders.isFetchingNextPage ? 'Loading…' : 'Load more'}
          </button>
        </div>
      )}
    </section>
  );
}
