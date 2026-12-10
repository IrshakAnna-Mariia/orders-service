import { useEffect, useState, type ReactNode } from 'react';
import { Link, useParams } from 'react-router-dom';
import {
  formatMoney,
  PAYMENT_FAILURE_REASONS,
  type OrderDto,
  type PaymentFailureReason,
  type PaymentStatus,
} from '@orders-service/shared';
import { ApiError } from '../api/client';
import { errorMessage } from '../api/errors';
import { useOrder, usePayOrder, useRequestRefund } from '../api/orders';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { RefreshProblem } from '../components/RefreshProblem';
import { Countdown, useRemainingMs } from '../components/Countdown';
import { EmailStatusBadge, OrderStatusBadge, PaymentStatusBadge } from '../components/StatusBadge';
import { formatBps, formatDateTime, formatTime, shortId } from '../lib/format';

const FAILURE_LABELS: Record<PaymentFailureReason, string> = {
  card_declined: 'Card declined',
  insufficient_funds: 'Insufficient funds',
  expired_card: 'Expired card',
  processing_error: 'Processing error',
};

const EMAIL_LABELS: Record<string, string> = {
  'order.paid': 'Order confirmation email',
  'order.refunded': 'Refund confirmation email',
};

/** Order details (T-804): stored snapshot, statuses, countdown, server-driven actions and activity timeline. */
export function OrderDetailsPage() {
  const { id = '' } = useParams();
  const order = useOrder(id);

  if (order.isPending) {
    return (
      <div
        aria-label="Loading order"
        className="h-64 animate-pulse rounded-xl border border-gray-200 bg-white"
      />
    );
  }
  // Full-page error only when there is nothing to show yet: a failed background poll keeps the last known order.
  if (order.data === undefined) {
    const notFound = order.error instanceof ApiError && order.error.status === 404;
    return (
      <div role="alert" className="rounded-xl border border-gray-200 bg-white p-8 text-center">
        <p className={notFound ? 'font-medium' : 'text-sm text-red-700'}>
          {notFound ? "We couldn't find this order." : errorMessage(order.error)}
        </p>
        <div className="mt-4 flex justify-center gap-3">
          {!notFound && (
            <button
              type="button"
              onClick={() => order.refetch()}
              className="rounded-lg border border-gray-300 px-4 py-2 text-sm font-medium hover:bg-gray-100"
            >
              Retry
            </button>
          )}
          <Link
            to="/orders"
            className="rounded-lg px-4 py-2 text-sm font-medium text-indigo-600 hover:underline"
          >
            Back to my orders
          </Link>
        </div>
      </div>
    );
  }
  return (
    <>
      {order.isError && (
        <RefreshProblem
          error={order.error}
          retrying={order.isFetching}
          onRetry={() => void order.refetch()}
        />
      )}
      <OrderDetails
        order={order.data}
        receivedAt={order.dataUpdatedAt}
        onLapsed={() => void order.refetch()}
      />
    </>
  );
}

function OrderDetails({
  order,
  receivedAt,
  onLapsed,
}: {
  order: OrderDto;
  receivedAt: number;
  onLapsed: () => void;
}) {
  const money = (minor: number) => formatMoney(minor, order.currency);
  const remainingMs = useRemainingMs(order.expiresAt, order.serverTime, receivedAt);
  const isPending = order.effectivePaymentStatus === 'pending';
  // Q4: when the countdown ends, stop offering payment at once; the next poll brings the server's "expired".
  const lapsedLocally = isPending && remainingMs <= 0;
  useEffect(() => {
    if (lapsedLocally) onLapsed();
    // only on the transition to lapsed (onLapsed is a new function every render)
  }, [lapsedLocally]);

  const paymentStatus: PaymentStatus = lapsedLocally ? 'expired' : order.effectivePaymentStatus;
  const orderStatus = lapsedLocally ? 'cancelled' : order.effectiveOrderStatus;
  // Buttons come only from the server's availableActions (never from local status rules)…
  const canPay = order.availableActions.includes('pay') && !lapsedLocally; // …minus a deadline that just passed
  const canRefund = order.availableActions.includes('refund');

  return (
    <div className="space-y-6">
      <div>
        <Link to="/orders" className="text-sm font-medium text-indigo-600 hover:underline">
          ← My orders
        </Link>
        <div className="mt-2 flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
          <h1 className="text-2xl font-semibold">
            Order <span className="font-mono">#{shortId(order.id)}</span>
          </h1>
          <div className="flex flex-wrap gap-1.5" aria-live="polite">
            <OrderStatusBadge status={orderStatus} />
            <PaymentStatusBadge status={paymentStatus} />
          </div>
        </div>
        <p className="mt-1 text-sm text-gray-600">Placed {formatDateTime(order.createdAt)}</p>
      </div>

      <div className="grid gap-6 lg:grid-cols-[1fr_22rem]">
        <div className="space-y-6">
          <OrderLines order={order} money={money} />
          <Timeline order={order} money={money} />
        </div>
        <aside className="h-fit space-y-4 rounded-xl border border-gray-200 bg-white p-5 shadow-sm lg:sticky lg:top-6">
          {isPending && !lapsedLocally && <Countdown remainingMs={remainingMs} />}
          {lapsedLocally && (
            <p className="rounded-lg bg-gray-100 px-3 py-2 text-sm text-gray-700">
              The payment window has closed. This order can no longer be paid.
            </p>
          )}
          {order.effectivePaymentStatus === 'refund_pending' && (
            <p className="rounded-lg bg-sky-50 px-3 py-2 text-sm text-sky-800" aria-live="polite">
              Your refund of {money(order.totalMinor)} is being processed…
            </p>
          )}
          {canPay && <PayActions orderId={order.id} total={money(order.totalMinor)} />}
          {canRefund && <RefundAction orderId={order.id} total={money(order.totalMinor)} />}
          {!canPay && !canRefund && !lapsedLocally && order.effectivePaymentStatus !== 'refund_pending' && (
            <p className="text-sm text-gray-600">No actions are available for this order.</p>
          )}
        </aside>
      </div>
    </div>
  );
}

function OrderLines({ order, money }: { order: OrderDto; money: (minor: number) => string }) {
  return (
    <section aria-labelledby="lines-heading" className="rounded-xl border border-gray-200 bg-white shadow-sm">
      <h2 id="lines-heading" className="border-b border-gray-200 px-4 py-3 font-semibold">
        Items
      </h2>
      <ul className="divide-y divide-gray-200">
        {order.lines.map((l) => (
          <li key={l.productId} className="flex items-start justify-between gap-4 px-4 py-3 text-sm">
            <div className="min-w-0">
              <p className="font-medium text-gray-900">{l.productName}</p>
              <p className="text-gray-600">
                {l.quantity} × {money(l.unitPriceMinor)}
                {l.discountMinor > 0 && (
                  <span className="text-green-700"> · coupon −{money(l.discountMinor)}</span>
                )}
              </p>
            </div>
            <p className="shrink-0 font-medium tabular-nums">{money(l.netMinor)}</p>
          </li>
        ))}
      </ul>
      <dl className="space-y-1 border-t border-gray-200 px-4 py-3 text-sm">
        <div className="flex justify-between">
          <dt className="text-gray-600">Subtotal</dt>
          <dd className="tabular-nums">{money(order.subtotalMinor)}</dd>
        </div>
        {order.discountMinor > 0 && (
          <div className="flex justify-between text-green-700">
            <dt>
              Discount{order.coupon ? ` (${order.coupon.code}, ${formatBps(order.coupon.discountBps)})` : ''}
            </dt>
            <dd className="tabular-nums">−{money(order.discountMinor)}</dd>
          </div>
        )}
        <div className="flex justify-between">
          <dt className="text-gray-600">
            VAT {formatBps(order.vatRateBps)} ({order.deliveryCountry})
          </dt>
          <dd className="tabular-nums">{money(order.vatMinor)}</dd>
        </div>
        <div className="flex justify-between border-t border-gray-200 pt-2 text-base font-semibold">
          <dt>Total</dt>
          <dd className="tabular-nums">{money(order.totalMinor)}</dd>
        </div>
      </dl>
      <p className="px-4 pb-3 text-xs text-gray-500">Prices as they were when the order was placed.</p>
    </section>
  );
}

function PayActions({ orderId, total }: { orderId: string; total: string }) {
  const pay = usePayOrder(orderId);
  const [reason, setReason] = useState<PaymentFailureReason>('card_declined');
  const lastAttempt = pay.data?.attempt;

  return (
    <section aria-labelledby="pay-heading" className="space-y-3">
      <h2 id="pay-heading" className="font-semibold">
        Payment <span className="text-sm font-normal text-gray-500">(simulated)</span>
      </h2>
      <button
        type="button"
        onClick={() => pay.submit({ outcome: 'success' })}
        disabled={pay.isPending}
        className="w-full rounded-lg bg-green-600 px-4 py-3 text-sm font-medium text-white hover:bg-green-700 disabled:cursor-not-allowed disabled:opacity-50"
      >
        {pay.isPending ? 'Processing…' : `Simulate successful payment (${total})`}
      </button>
      <div className="flex gap-2">
        <label htmlFor="failure-reason" className="sr-only">
          Failure reason
        </label>
        <select
          id="failure-reason"
          value={reason}
          onChange={(e) => setReason(e.target.value as PaymentFailureReason)}
          disabled={pay.isPending}
          className="min-w-0 flex-1 rounded-lg border border-gray-300 bg-white px-2 py-2 text-sm"
        >
          {PAYMENT_FAILURE_REASONS.map((r) => (
            <option key={r} value={r}>
              {FAILURE_LABELS[r]}
            </option>
          ))}
        </select>
        <button
          type="button"
          onClick={() => pay.submit({ outcome: 'failure', failureReason: reason })}
          disabled={pay.isPending}
          className="rounded-lg border border-red-300 px-3 py-2 text-sm font-medium text-red-700 hover:bg-red-50 disabled:cursor-not-allowed disabled:opacity-50"
        >
          Simulate failed payment
        </button>
      </div>
      {lastAttempt?.outcome === 'failed' && !pay.isPending && (
        <p role="status" className="text-sm text-red-700">
          Payment failed: {FAILURE_LABELS[lastAttempt.failureReason ?? 'card_declined']}. You can try again.
        </p>
      )}
      {pay.isError && (
        <p role="alert" className="text-sm text-red-700">
          {errorMessage(pay.error)}
        </p>
      )}
    </section>
  );
}

function RefundAction({ orderId, total }: { orderId: string; total: string }) {
  const refund = useRequestRefund(orderId);
  const [confirming, setConfirming] = useState(false);

  return (
    <section aria-labelledby="refund-heading" className="space-y-3">
      <h2 id="refund-heading" className="font-semibold">
        Refund
      </h2>
      <button
        type="button"
        onClick={() => {
          refund.reset();
          setConfirming(true);
        }}
        disabled={refund.isPending}
        className="w-full rounded-lg border border-red-300 px-4 py-3 text-sm font-medium text-red-700 hover:bg-red-50 disabled:opacity-50"
      >
        Request full refund
      </button>
      {refund.isError && (
        <p role="alert" className="text-sm text-red-700">
          {errorMessage(refund.error)}
        </p>
      )}
      <ConfirmDialog
        open={confirming}
        title="Request a full refund?"
        confirmLabel={`Refund ${total}`}
        busy={refund.isPending}
        onCancel={() => setConfirming(false)}
        onConfirm={() => refund.submit(undefined, { onSettled: () => setConfirming(false) })}
      >
        We&apos;ll refund the full amount of <strong>{total}</strong> (including VAT) to your original payment
        method. This can&apos;t be undone.
      </ConfirmDialog>
    </section>
  );
}

interface TimelineEvent {
  at: string;
  title: string;
  detail?: string;
  tone: 'neutral' | 'good' | 'bad' | 'info';
  badge?: ReactNode;
}

const DOT: Record<TimelineEvent['tone'], string> = {
  neutral: 'bg-gray-400',
  good: 'bg-green-500',
  bad: 'bg-red-500',
  info: 'bg-sky-500',
};

function buildTimeline(order: OrderDto, money: (minor: number) => string): TimelineEvent[] {
  const events: TimelineEvent[] = [
    {
      at: order.createdAt,
      title: 'Order placed',
      detail: `Total ${money(order.totalMinor)}`,
      tone: 'neutral',
    },
  ];
  for (const a of order.paymentAttempts) {
    events.push(
      a.outcome === 'succeeded'
        ? { at: a.createdAt, title: 'Payment succeeded', detail: money(a.amountMinor), tone: 'good' }
        : {
            at: a.createdAt,
            title: 'Payment failed',
            detail: a.failureReason ? FAILURE_LABELS[a.failureReason] : undefined,
            tone: 'bad',
          },
    );
  }
  // Emails only: refund.requested is the worker's processing job, shown through the refunds below.
  for (const n of order.notifications) {
    const label = EMAIL_LABELS[n.type];
    if (!label) continue;
    events.push({
      at: n.processedAt ?? n.createdAt,
      title: label,
      tone: n.status === 'done' ? 'good' : n.status === 'dead' ? 'bad' : 'info',
      badge: <EmailStatusBadge notification={n} />,
    });
  }
  for (const r of order.refunds) {
    events.push({ at: r.requestedAt, title: 'Refund requested', detail: money(r.amountMinor), tone: 'info' });
    if (r.processedAt) {
      events.push(
        r.status === 'succeeded'
          ? { at: r.processedAt, title: 'Refunded', detail: money(r.amountMinor), tone: 'good' }
          : {
              at: r.processedAt,
              title: 'Refund failed',
              detail: r.failureReason ?? undefined,
              tone: 'bad',
            },
      );
    }
  }
  if (order.effectivePaymentStatus === 'expired') {
    events.push({
      at: order.expiresAt,
      title: 'Payment window closed',
      detail: 'Order cancelled',
      tone: 'neutral',
    });
  }
  // Stable sort by time: ties keep the order above (placed → payment → email → refund).
  return events
    .map((e, i) => ({ e, i }))
    .sort((x, y) => Date.parse(x.e.at) - Date.parse(y.e.at) || x.i - y.i)
    .map(({ e }) => e);
}

function Timeline({ order, money }: { order: OrderDto; money: (minor: number) => string }) {
  const events = buildTimeline(order, money);
  return (
    <section
      aria-labelledby="timeline-heading"
      className="rounded-xl border border-gray-200 bg-white p-4 shadow-sm"
    >
      <h2 id="timeline-heading" className="font-semibold">
        Activity
      </h2>
      <ol className="mt-3 space-y-3" aria-live="polite">
        {events.map((e, i) => (
          <li key={i} className="flex gap-3 text-sm">
            <span className={`mt-1.5 h-2 w-2 shrink-0 rounded-full ${DOT[e.tone]}`} aria-hidden="true" />
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-medium text-gray-900">{e.title}</span>
                {e.badge}
              </div>
              {e.detail && <p className="text-gray-600">{e.detail}</p>}
            </div>
            <time
              dateTime={e.at}
              className="shrink-0 text-xs tabular-nums text-gray-500"
              title={formatDateTime(e.at)}
            >
              {formatTime(e.at)}
            </time>
          </li>
        ))}
      </ol>
    </section>
  );
}
