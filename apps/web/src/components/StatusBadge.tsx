import type { NotificationDto, OrderStatus, PaymentStatus } from '@orders-service/shared';

const BASE =
  'inline-flex items-center rounded-full px-2 py-0.5 text-xs font-medium ring-1 ring-inset whitespace-nowrap';

const PAYMENT: Record<PaymentStatus, { label: string; style: string }> = {
  pending: { label: 'Awaiting payment', style: 'bg-amber-50 text-amber-800 ring-amber-600/20' },
  paid: { label: 'Paid', style: 'bg-green-50 text-green-700 ring-green-600/20' },
  expired: { label: 'Expired', style: 'bg-gray-100 text-gray-600 ring-gray-500/20' },
  refund_pending: { label: 'Refund pending', style: 'bg-sky-50 text-sky-700 ring-sky-600/20' },
  refunded: { label: 'Refunded', style: 'bg-violet-50 text-violet-700 ring-violet-600/20' },
};

const ORDER: Record<OrderStatus, { label: string; style: string }> = {
  awaiting_payment: { label: 'Awaiting payment', style: 'bg-amber-50 text-amber-800 ring-amber-600/20' },
  confirmed: { label: 'Confirmed', style: 'bg-green-50 text-green-700 ring-green-600/20' },
  cancelled: { label: 'Cancelled', style: 'bg-gray-100 text-gray-600 ring-gray-500/20' },
  refunded: { label: 'Refunded', style: 'bg-violet-50 text-violet-700 ring-violet-600/20' },
};

export function PaymentStatusBadge({ status }: { status: PaymentStatus }) {
  const { label, style } = PAYMENT[status];
  return <span className={`${BASE} ${style}`}>Payment: {label}</span>;
}

export function OrderStatusBadge({ status }: { status: OrderStatus }) {
  const { label, style } = ORDER[status];
  return <span className={`${BASE} ${style}`}>Order: {label}</span>;
}

/** Outbox delivery state of an email, in customer words (sent / sending / retrying / failed). */
export function emailStatus(n: NotificationDto): { label: string; style: string } {
  switch (n.status) {
    case 'done':
      return { label: 'Sent', style: 'bg-green-50 text-green-700 ring-green-600/20' };
    case 'dead':
      return {
        label: `Failed after ${n.attempts} ${n.attempts === 1 ? 'attempt' : 'attempts'}`,
        style: 'bg-red-50 text-red-700 ring-red-600/20',
      };
    default:
      return n.attempts > 0
        ? {
            label: `Retrying (attempt ${n.attempts + 1})`,
            style: 'bg-amber-50 text-amber-800 ring-amber-600/20',
          }
        : { label: 'Sending…', style: 'bg-sky-50 text-sky-700 ring-sky-600/20' };
  }
}

export function EmailStatusBadge({ notification }: { notification: NotificationDto }) {
  const { label, style } = emailStatus(notification);
  return <span className={`${BASE} ${style}`}>{label}</span>;
}
