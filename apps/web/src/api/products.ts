import { useQuery } from '@tanstack/react-query';
import type { Currency, ProductCategoryFilter, ProductDto } from '@orders-service/shared';
import { request } from './client';

export const productsApi = {
  list: (currency: Currency, category?: ProductCategoryFilter) => {
    const params = new URLSearchParams({ currency });
    if (category) params.set('category', category);
    return request<ProductDto[]>(`/products?${params}`);
  },
};

/** Catalog in the customer's currency; the server filters by category. */
export function useProducts(currency: Currency, category?: ProductCategoryFilter) {
  return useQuery({
    queryKey: ['products', currency, category ?? 'all'],
    queryFn: () => productsApi.list(currency, category),
  });
}
