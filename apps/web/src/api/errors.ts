import { ApiError } from './client';

/** The one place where API error codes become human messages (frontend conventions). Add codes per feature. */
const MESSAGES: Record<string, string> = {
  CUSTOMER_NOT_FOUND: "We couldn't find a customer with this email",
  VALIDATION_ERROR: 'Please check your input and try again',
  NETWORK_ERROR: 'Cannot reach the server. Is the API running?',
  SERVICE_BUSY: 'We are busy right now, please try again in a moment',
  NOT_FOUND: 'This page or resource does not exist',
  INTERNAL_ERROR: 'Something went wrong on our side. Please try again.',
  // T-803 checkout
  COUPON_NOT_FOUND: "We don't recognise this coupon code",
  COUPON_EXPIRED: 'This coupon has expired',
  COUPON_INVALID: "This coupon can't be used",
  COUPON_ALREADY_USED: 'This coupon has already been used (or is held by an order awaiting payment)',
  COUPON_NOT_APPLICABLE: "This coupon doesn't apply to any product in your cart",
  PRICE_CHANGED: 'Prices have changed since you reviewed your order. Please check the new total.',
  INSUFFICIENT_STOCK:
    "Some products aren't available in the quantity you chose. Please lower the highlighted lines.",
  PRODUCT_NOT_FOUND: 'Some products in your cart no longer exist. Please remove the highlighted lines.',
  PRODUCT_NOT_PRICED_IN_CURRENCY:
    "Some products aren't sold in your currency. Please remove the highlighted lines.",
  IDEMPOTENCY_KEY_REUSED: 'Your cart changed while the order was being placed. Please try again.',
  // T-804 order actions (409s carry the current order; the page refreshes from it)
  ORDER_NOT_FOUND: "We couldn't find this order",
  ORDER_EXPIRED: 'The payment window for this order has closed, so it can no longer be paid.',
  ORDER_ALREADY_PAID: 'This order has already been paid.',
  INVALID_ORDER_STATE: "This order can't be paid in its current state.",
  ORDER_NOT_PAID: 'Only a paid order can be refunded.',
  ORDER_ALREADY_REFUNDED: 'This order has already been refunded.',
  REFUND_IN_PROGRESS: 'A refund for this order is already being processed.',
  IDEMPOTENCY_KEY_REQUIRED: 'Something went wrong sending your request. Please try again.',
};

export function errorMessage(error: unknown): string {
  if (error instanceof ApiError) return MESSAGES[error.code] ?? error.message ?? MESSAGES.INTERNAL_ERROR!;
  return MESSAGES.INTERNAL_ERROR!;
}

export const errorCode = (error: unknown): string | undefined =>
  error instanceof ApiError ? error.code : undefined;

export const isCouponError = (error: unknown) => errorCode(error)?.startsWith('COUPON_') ?? false;

/** `details.productIds` of INSUFFICIENT_STOCK / PRODUCT_NOT_FOUND / PRODUCT_NOT_PRICED_IN_CURRENCY. */
export function errorProductIds(error: unknown): string[] {
  if (!(error instanceof ApiError)) return [];
  const ids = (error.details as { productIds?: unknown } | undefined)?.productIds;
  return Array.isArray(ids) ? ids.filter((id): id is string => typeof id === 'string') : [];
}
