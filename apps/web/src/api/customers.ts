import { useMutation, useQuery } from '@tanstack/react-query';
import type { CustomerDto, CustomerLookupRequest, DemoCustomerDto } from '@orders-service/shared';
import { request } from './client';

export const customersApi = {
  /** POST keeps the email out of URLs and access logs (A-20). */
  lookup: (body: CustomerLookupRequest) =>
    request<CustomerDto>('/customers/lookup', { method: 'POST', body: JSON.stringify(body) }),
  demoCustomers: () => request<DemoCustomerDto[]>('/demo/customers'),
};

/**
 * Fresh customer profile for the checkout (coupon chips): the session copy is a snapshot taken at identification,
 * so a coupon reserved by a newer order would still look usable. Shows the snapshot until the refetch lands.
 */
export function useCustomerProfile(initial: CustomerDto) {
  return useQuery({
    queryKey: ['customer', initial.email],
    queryFn: () => customersApi.lookup({ email: initial.email }),
    initialData: initial,
    initialDataUpdatedAt: 0, // treat the snapshot as stale → refetch on mount
  });
}

export function useLookupCustomer() {
  return useMutation({ mutationFn: customersApi.lookup });
}

/** Quick-pick list for reviewers; only requested in dev builds (the endpoint doesn't exist in production). */
export function useDemoCustomers() {
  return useQuery({
    queryKey: ['demo-customers'],
    queryFn: customersApi.demoCustomers,
    enabled: import.meta.env.DEV,
    staleTime: Infinity,
  });
}
