import { useMutation, useQuery } from '@tanstack/react-query';
import type { CustomerDto, CustomerLookupRequest, DemoCustomerDto } from '@orders-service/shared';
import { request } from './client';

export const customersApi = {
  /** POST keeps the email out of URLs and access logs (A-20). */
  lookup: (body: CustomerLookupRequest) =>
    request<CustomerDto>('/customers/lookup', { method: 'POST', body: JSON.stringify(body) }),
  demoCustomers: () => request<DemoCustomerDto[]>('/demo/customers'),
};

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
