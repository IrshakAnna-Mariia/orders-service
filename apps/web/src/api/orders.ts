import { keepPreviousData, useMutation, useQuery } from '@tanstack/react-query';
import type { CreateOrderRequest, OrderDto, QuoteDto, QuoteRequest } from '@orders-service/shared';
import { ApiError, request } from './client';

export const ordersApi = {
  /** Price breakdown for the cart; no side effects on the server. */
  quote: (body: QuoteRequest) =>
    request<QuoteDto>('/orders/quote', { method: 'POST', body: JSON.stringify(body) }),
  /** 201 created / 200 replayed (same Idempotency-Key): both return the order. */
  create: (body: CreateOrderRequest, idempotencyKey: string) =>
    request<OrderDto>('/orders', { method: 'POST', body: JSON.stringify(body), idempotencyKey }),
};

/** Don't retry what the server rejected on purpose (4xx); retry transient failures once. */
const retryTransient = (failureCount: number, error: unknown) =>
  !(error instanceof ApiError && error.status >= 400 && error.status < 500) && failureCount < 1;

/**
 * Server quote for the cart (the only source of totals on the client). Keeps the previous quote on screen while
 * the next one loads; errors are rendered inline by the cart page (no global toast).
 */
export function useQuote(body: QuoteRequest | null) {
  return useQuery({
    queryKey: ['quote', body],
    queryFn: () => ordersApi.quote(body!),
    enabled: body !== null,
    placeholderData: keepPreviousData,
    staleTime: 0,
    retry: retryTransient,
    meta: { inlineErrors: true },
  });
}

export function useCreateOrder() {
  return useMutation({
    mutationFn: ({ body, idempotencyKey }: { body: CreateOrderRequest; idempotencyKey: string }) =>
      ordersApi.create(body, idempotencyKey),
  });
}
