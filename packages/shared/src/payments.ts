import { z } from 'zod';
import type { Minor } from './domain';
import type { OrderDto } from './orders';

// Payments (T-401). The "provider" is simulated: the customer chooses the outcome.

export const PAYMENT_FAILURE_REASONS = [
  'card_declined',
  'insufficient_funds',
  'expired_card',
  'processing_error',
] as const;
export type PaymentFailureReason = (typeof PAYMENT_FAILURE_REASONS)[number];

/**
 * POST /api/orders/:id/payments body. A failure reason is only allowed (and defaults) on failure;
 * the amount is never sent: it is always the order's stored total.
 */
export const payOrderRequestSchema = z.discriminatedUnion('outcome', [
  z.object({ outcome: z.literal('success') }).strict(),
  z
    .object({
      outcome: z.literal('failure'),
      failureReason: z.enum(PAYMENT_FAILURE_REASONS).default('card_declined'),
    })
    .strict(),
]);
export type PayOrderRequest = z.infer<typeof payOrderRequestSchema>;

/** Order id in the URL; anything that is not a UUID can't be an order (→ 404, not a DB cast error). */
export const orderIdSchema = z.string().uuid();

export const PAYMENT_ATTEMPT_OUTCOMES = ['succeeded', 'failed'] as const;
export type PaymentAttemptOutcome = (typeof PAYMENT_ATTEMPT_OUTCOMES)[number];

export interface PaymentAttemptDto {
  id: string;
  outcome: PaymentAttemptOutcome;
  failureReason: PaymentFailureReason | null;
  amountMinor: Minor;
  /** ISO 8601, DB clock */
  createdAt: string;
}

/** 201 for a new attempt (success or failure), 200 for an Idempotency-Key replay: the original attempt + current order. */
export interface PayOrderResponseDto {
  attempt: PaymentAttemptDto;
  order: OrderDto;
}
