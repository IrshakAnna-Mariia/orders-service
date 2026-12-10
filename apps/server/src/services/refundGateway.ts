import { setTimeout as sleep } from 'node:timers/promises';
import type { Currency } from '@orders-service/shared';

// Port for the refund provider (brief §7.4: processing simulated locally). Called by the worker, never in a request.

export interface RefundRequest {
  /** Our refund id; forwarded as the provider's idempotency key, so a retried call can't refund twice. */
  refundId: string;
  orderId: string;
  amountMinor: number;
  currency: Currency;
}

/** A business outcome. Technical problems (timeouts, provider down) are thrown instead, so the outbox retries. */
export type RefundResult = { outcome: 'succeeded' } | { outcome: 'declined'; reason: string };

export interface RefundGateway {
  refund(request: RefundRequest): Promise<RefundResult>;
}

/** Simulation: declines a share of refunds (REFUND_DECLINE_RATE); REFUND_DELAY_MS makes 'refund_pending' visible. */
export class SimulatedRefundGateway implements RefundGateway {
  constructor(
    private readonly opts: { declineRate?: number; delayMs?: number; random?: () => number } = {},
  ) {}

  // The request is unused by the simulation; a real adapter sends it (refundId as the idempotency key).
  async refund(_request: RefundRequest): Promise<RefundResult> {
    if (this.opts.delayMs) await sleep(this.opts.delayMs);
    const random = this.opts.random ?? Math.random;
    return random() < (this.opts.declineRate ?? 0)
      ? { outcome: 'declined', reason: 'Refund declined by the payment provider (simulated)' }
      : { outcome: 'succeeded' };
  }
}
