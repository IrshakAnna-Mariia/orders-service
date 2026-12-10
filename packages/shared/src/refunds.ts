import { z } from 'zod';
import type { Minor } from './domain';
import type { OrderDto } from './orders';

// Refunds (T-701, brief §7.4): always the full order total incl. VAT (A-13); processed asynchronously by the worker.

/** POST /api/orders/:id/refunds body: nothing to choose (full refund only); an amount is rejected. */
export const refundOrderRequestSchema = z.object({}).strict();

export const REFUND_STATUSES = ['requested', 'succeeded', 'failed'] as const;
export type RefundStatus = (typeof REFUND_STATUSES)[number];

export interface RefundDto {
  id: string;
  status: RefundStatus;
  amountMinor: Minor;
  /** Why the refund failed (declined by the provider, or could not be processed); null otherwise. */
  failureReason: string | null;
  /** ISO 8601, DB clock */
  requestedAt: string;
  /** ISO 8601, DB clock; null while requested */
  processedAt: string | null;
}

/** 202 when accepted (processing continues in the worker), 200 for an Idempotency-Key replay. */
export interface RefundOrderResponseDto {
  refund: RefundDto;
  order: OrderDto;
}
