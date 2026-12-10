import { useCallback, useRef } from 'react';
import {
  keepPreviousData,
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
  type MutateOptions,
  type UseMutationResult,
} from '@tanstack/react-query';
import type {
  CreateOrderRequest,
  OrderDto,
  OrderListDto,
  OrderSearchRequest,
  PayOrderRequest,
  PayOrderResponseDto,
  QuoteDto,
  QuoteRequest,
  RefundOrderResponseDto,
} from '@orders-service/shared';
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

// ---- T-804: orders list, details, payment and refund ----

/** Something is still moving on the server: keep polling (payment window open, refund or email in flight). */
export function isOrderInFlight(order: OrderDto): boolean {
  return (
    order.effectivePaymentStatus === 'pending' ||
    order.effectivePaymentStatus === 'refund_pending' ||
    order.notifications.some((n) => n.status === 'pending' || n.status === 'processing')
  );
}

const POLL_MS = 3_000;

/** The current order from a 409 (payments/refunds carry it in `details.order`), if any. */
export function orderFromError(error: unknown): OrderDto | undefined {
  return error instanceof ApiError ? (error.details as { order?: OrderDto } | undefined)?.order : undefined;
}

export const orderKeys = {
  list: (email: string) => ['orders', email] as const,
  detail: (id: string) => ['order', id] as const,
};

export function useOrders(email: string) {
  return useInfiniteQuery({
    queryKey: orderKeys.list(email),
    queryFn: ({ pageParam }) =>
      request<OrderListDto>('/orders/search', {
        method: 'POST',
        body: JSON.stringify({
          email,
          ...(pageParam ? { cursor: pageParam } : {}),
        } satisfies OrderSearchRequest),
      }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    refetchInterval: (query) =>
      query.state.data?.pages.some((p) =>
        p.items.some(
          (o) => o.effectivePaymentStatus === 'pending' || o.effectivePaymentStatus === 'refund_pending',
        ),
      )
        ? POLL_MS
        : false,
    meta: { inlineErrors: true },
  });
}

export function useOrder(id: string) {
  return useQuery({
    queryKey: orderKeys.detail(id),
    queryFn: () => request<OrderDto>(`/orders/${encodeURIComponent(id)}`),
    refetchInterval: (query) => (query.state.data && isOrderInFlight(query.state.data) ? POLL_MS : false),
    retry: retryTransient,
    meta: { inlineErrors: true },
  });
}

/** Put the server's latest order into the details cache and mark lists stale. */
function useStoreOrder() {
  const queryClient = useQueryClient();
  return (order: OrderDto) => {
    queryClient.setQueryData(orderKeys.detail(order.id), order);
    void queryClient.invalidateQueries({ queryKey: ['orders'] });
  };
}

/**
 * Adds `submit`: like `mutate`, but ignores calls while one is in flight. `isPending` (which disables the buttons)
 * only re-renders after TanStack's setTimeout(0) notify, so a fast double click can land before the button is
 * disabled; with a new Idempotency-Key per click (A-22) that would be a second attempt. The ref closes that gap.
 */
function useSingleFlight<TData, TVariables>(mutation: UseMutationResult<TData, Error, TVariables>) {
  const inFlight = useRef(false);
  const { mutate } = mutation;
  const submit = useCallback(
    (variables: TVariables, options?: MutateOptions<TData, Error, TVariables>) => {
      if (inFlight.current) return;
      inFlight.current = true;
      mutate(variables, {
        ...options,
        onSettled: (...args) => {
          inFlight.current = false;
          options?.onSettled?.(...args);
        },
      });
    },
    [mutate],
  );
  return { ...mutation, submit };
}

/**
 * One click = one attempt = one new Idempotency-Key (A-22). Call `submit` (single flight across both pay buttons),
 * not `mutate`; the buttons are also disabled while pending.
 */
export function usePayOrder(orderId: string) {
  const store = useStoreOrder();
  const mutation = useMutation({
    mutationFn: (body: PayOrderRequest) =>
      request<PayOrderResponseDto>(`/orders/${encodeURIComponent(orderId)}/payments`, {
        method: 'POST',
        body: JSON.stringify(body),
        idempotencyKey: crypto.randomUUID(),
      }),
    onSuccess: (res) => store(res.order),
    onError: (error) => {
      const order = orderFromError(error);
      if (order) store(order);
    },
  });
  return useSingleFlight(mutation);
}

/** Call `submit`, not `mutate`: a double click on "Refund" sends one request. */
export function useRequestRefund(orderId: string) {
  const store = useStoreOrder();
  const mutation = useMutation({
    mutationFn: () =>
      request<RefundOrderResponseDto>(`/orders/${encodeURIComponent(orderId)}/refunds`, {
        method: 'POST',
        body: JSON.stringify({}),
        idempotencyKey: crypto.randomUUID(),
      }),
    onSuccess: (res) => store(res.order),
    onError: (error) => {
      const order = orderFromError(error);
      if (order) store(order);
    },
  });
  return useSingleFlight(mutation);
}
