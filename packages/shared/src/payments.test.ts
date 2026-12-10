import { describe, expect, it } from 'vitest';
import { availableActions, effectiveStatus, type PaymentStatus } from './orders';
import { orderIdSchema, payOrderRequestSchema } from './payments';

describe('payOrderRequestSchema', () => {
  it('accepts a success without a reason', () => {
    expect(payOrderRequestSchema.parse({ outcome: 'success' })).toEqual({
      outcome: 'success',
    });
  });

  it('defaults the failure reason to card_declined', () => {
    expect(payOrderRequestSchema.parse({ outcome: 'failure' })).toEqual({
      outcome: 'failure',
      failureReason: 'card_declined',
    });
  });

  it('keeps a known failure reason', () => {
    expect(
      payOrderRequestSchema.parse({
        outcome: 'failure',
        failureReason: 'insufficient_funds',
      }),
    ).toEqual({
      outcome: 'failure',
      failureReason: 'insufficient_funds',
    });
  });

  it.each([
    ['unknown outcome', { outcome: 'maybe' }],
    ['missing outcome', {}],
    ['free-text failure reason', { outcome: 'failure', failureReason: 'my card is broken' }],
    ['failure reason on a success', { outcome: 'success', failureReason: 'card_declined' }],
    ['client-sent amount', { outcome: 'success', amountMinor: 1 }],
  ])('rejects %s', (_, body) => {
    expect(payOrderRequestSchema.safeParse(body).success).toBe(false);
  });
});

describe('orderIdSchema', () => {
  it('accepts a UUID and rejects anything else', () => {
    expect(orderIdSchema.safeParse('3f2b8c1e-9a4d-4e6f-8b2a-1c3d5e7f9a0b').success).toBe(true);
    expect(orderIdSchema.safeParse('not-a-uuid').success).toBe(false);
    expect(orderIdSchema.safeParse("1' OR '1'='1").success).toBe(false);
  });
});

describe('effectiveStatus', () => {
  it('shows a lapsed pending order as expired/cancelled', () => {
    expect(effectiveStatus('pending', 'awaiting_payment', true)).toEqual({
      paymentStatus: 'expired',
      orderStatus: 'cancelled',
    });
  });

  it('keeps a pending order within its deadline as is', () => {
    expect(effectiveStatus('pending', 'awaiting_payment', false)).toEqual({
      paymentStatus: 'pending',
      orderStatus: 'awaiting_payment',
    });
  });

  it('never changes a non-pending status, whatever the deadline', () => {
    expect(effectiveStatus('paid', 'confirmed', true)).toEqual({
      paymentStatus: 'paid',
      orderStatus: 'confirmed',
    });
    expect(effectiveStatus('refunded', 'refunded', true)).toEqual({
      paymentStatus: 'refunded',
      orderStatus: 'refunded',
    });
  });
});

describe('availableActions', () => {
  it.each<[PaymentStatus, string[]]>([
    ['pending', ['pay']],
    ['paid', ['refund']],
    ['expired', []],
    ['refund_pending', []],
    ['refunded', []],
  ])('%s → %j', (status, actions) => {
    expect(availableActions(status)).toEqual(actions);
  });
});

describe('refundOrderRequestSchema', () => {
  it('accepts an empty body and rejects any field (full refunds only)', async () => {
    const { refundOrderRequestSchema } = await import('./refunds');
    expect(refundOrderRequestSchema.safeParse({}).success).toBe(true);
    expect(refundOrderRequestSchema.safeParse({ amountMinor: 100 }).success).toBe(false);
  });
});
