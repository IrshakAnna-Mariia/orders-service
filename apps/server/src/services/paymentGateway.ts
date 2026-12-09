import type { Currency, PaymentFailureReason, PayOrderRequest } from '@orders-service/shared';

// Where a real provider (e.g. Stripe) would plug in. The simulation is synchronous and instant, so it runs
// inside the payment transaction. A real provider is slow and asynchronous: charge outside the transaction,
// confirm via a signed, idempotent webhook, and reconcile with a job (to be written up in docs/PRODUCTION.md, T-1003).

export interface ChargeRequest {
  orderId: string;
  amountMinor: number;
  currency: Currency;
  /** Forwarded so the provider can deduplicate retries too. */
  idempotencyKey: string;
  /** Simulation only: the outcome the customer chose. */
  simulate: PayOrderRequest;
}

export type ChargeResult =
  { outcome: 'succeeded' } | { outcome: 'failed'; failureReason: PaymentFailureReason };

export interface PaymentGateway {
  charge(request: ChargeRequest): Promise<ChargeResult>;
}

/** No provider (brief §7.2): returns the outcome the customer asked for. */
export class SimulatedGateway implements PaymentGateway {
  async charge({ simulate }: ChargeRequest): Promise<ChargeResult> {
    return simulate.outcome === 'success'
      ? { outcome: 'succeeded' }
      : { outcome: 'failed', failureReason: simulate.failureReason };
  }
}
