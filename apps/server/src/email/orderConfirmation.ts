import { formatMoney, type OrderDto } from '@orders-service/shared';
import type { MailMessage } from './mailer';

const escapeHtml = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** RFC 5322 Message-ID from the outbox event id: the same event always produces the same Message-ID. */
export const messageIdFor = (eventId: string) => `<${eventId}@orders-service.local>`;

/**
 * Order confirmation (brief §7.3) rendered only from the order snapshot: names, prices, VAT rate and coupon as
 * they were when the order was placed, never current product data. Sent to the email stored on the order.
 */
export function renderOrderConfirmation(order: OrderDto, eventId: string): MailMessage {
  const money = (minor: number) => formatMoney(minor, order.currency);
  const vatPercent = `${order.vatRateBps / 100}%`;
  const shortId = order.id.slice(0, 8).toUpperCase();
  const couponLine = order.coupon
    ? `Coupon ${order.coupon.code} (${order.coupon.discountBps / 100}% off)`
    : null;

  const totals: [string, string][] = [
    ['Subtotal (excl. VAT)', money(order.subtotalMinor)],
    ['Discount', order.discountMinor ? `-${money(order.discountMinor)}` : money(0)],
    [`VAT ${vatPercent}`, money(order.vatMinor)],
    ['Total', money(order.totalMinor)],
  ];

  const text = [
    `Hi ${order.customer.name},`,
    '',
    `Thank you for your payment. Your order ${shortId} is confirmed.`,
    '',
    ...order.lines.map(
      (l) =>
        `- ${l.productName} × ${l.quantity} @ ${money(l.unitPriceMinor)}` +
        (l.discountMinor ? `, discount -${money(l.discountMinor)}` : '') +
        `, VAT ${money(l.vatMinor)}: ${money(l.totalMinor)}`,
    ),
    '',
    ...(couponLine ? [couponLine] : []),
    ...totals.map(([label, value]) => `${label}: ${value}`),
    '',
    `Delivery country: ${order.deliveryCountry} · Order id: ${order.id}`,
  ].join('\n');

  const cell = (v: string, align = 'left') => `<td style="padding:4px 8px;text-align:${align}">${v}</td>`;
  const html = `<!doctype html>
<html><body style="font-family:Arial,sans-serif;color:#222">
<p>Hi ${escapeHtml(order.customer.name)},</p>
<p>Thank you for your payment. Your order <strong>${shortId}</strong> is confirmed.</p>
<table style="border-collapse:collapse">
<thead><tr>${['Product', 'Qty', 'Unit price', 'Discount', 'VAT', 'Line total'].map((h) => `<th style="padding:4px 8px;text-align:left">${h}</th>`).join('')}</tr></thead>
<tbody>
${order.lines
  .map(
    (l) =>
      `<tr>${cell(escapeHtml(l.productName))}${cell(String(l.quantity), 'right')}${cell(money(l.unitPriceMinor), 'right')}${cell(l.discountMinor ? `-${money(l.discountMinor)}` : '—', 'right')}${cell(money(l.vatMinor), 'right')}${cell(money(l.totalMinor), 'right')}</tr>`,
  )
  .join('\n')}
</tbody>
</table>
${couponLine ? `<p>${escapeHtml(couponLine)}</p>` : ''}
<table style="border-collapse:collapse;margin-top:8px">
${totals.map(([label, value]) => `<tr>${cell(label)}${cell(label === 'Total' ? `<strong>${value}</strong>` : value, 'right')}</tr>`).join('\n')}
</table>
<p style="color:#666">Delivery country: ${order.deliveryCountry} · Order id: ${order.id}</p>
</body></html>`;

  return {
    messageId: messageIdFor(eventId),
    to: order.customer.email,
    subject: `Order ${shortId} confirmed: ${money(order.totalMinor)}`,
    text,
    html,
  };
}

/** Refund confirmation (T-701, optional email): the full amount paid, from the order snapshot. */
export function renderRefundConfirmation(order: OrderDto, eventId: string): MailMessage {
  const amount = formatMoney(order.totalMinor, order.currency);
  const shortId = order.id.slice(0, 8).toUpperCase();
  const text = [
    `Hi ${order.customer.name},`,
    '',
    `Your refund for order ${shortId} has been processed: ${amount} (incl. VAT) is on its way back to you.`,
    '',
    ...order.lines.map(
      (l) => `- ${l.productName} × ${l.quantity}: ${formatMoney(l.totalMinor, order.currency)}`,
    ),
    '',
    `Order id: ${order.id}`,
  ].join('\n');
  const html = `<!doctype html>
<html><body style="font-family:Arial,sans-serif;color:#222">
<p>Hi ${escapeHtml(order.customer.name)},</p>
<p>Your refund for order <strong>${shortId}</strong> has been processed: <strong>${amount}</strong> (incl. VAT) is on its way back to you.</p>
<ul>${order.lines.map((l) => `<li>${escapeHtml(l.productName)} × ${l.quantity}: ${formatMoney(l.totalMinor, order.currency)}</li>`).join('')}</ul>
<p style="color:#666">Order id: ${order.id}</p>
</body></html>`;
  return {
    messageId: messageIdFor(eventId),
    to: order.customer.email,
    subject: `Refund for order ${shortId}: ${amount}`,
    text,
    html,
  };
}
