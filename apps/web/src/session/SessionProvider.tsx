import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { CartProvider } from '../cart/CartProvider';
import type { CustomerDto } from '@orders-service/shared';
import { CART_KEY, readSession, writeSession } from './storage';

interface SessionValue {
  customer: CustomerDto | null;
  /** Remember the identified customer (after POST /customers/lookup). */
  identify: (customer: CustomerDto) => void;
  /** Forget the customer, their cart and all cached data of theirs. The caller navigates to "/". */
  switchCustomer: () => void;
}

const SessionContext = createContext<SessionValue | null>(null);

/** Email-based "session" (no auth in scope, A-20): the identified customer, kept in sessionStorage. */
export function SessionProvider({ children }: { children: ReactNode }) {
  const queryClient = useQueryClient();
  const [customer, setCustomer] = useState<CustomerDto | null>(() => readSession()?.customer ?? null);

  const identify = useCallback((next: CustomerDto) => {
    writeSession({ email: next.email, customer: next });
    setCustomer(next);
  }, []);

  const switchCustomer = useCallback(() => {
    writeSession(null);
    try {
      sessionStorage.removeItem(CART_KEY); // T-801 AC: switching customer clears the cart
    } catch {
      /* storage unavailable */
    }
    queryClient.clear(); // no orders/quotes of the previous customer survive in the cache
    setCustomer(null);
  }, [queryClient]);

  const value = useMemo(() => ({ customer, identify, switchCustomer }), [customer, identify, switchCustomer]);
  return (
    <SessionContext.Provider value={value}>
      {customer ? (
        // key: a different customer remounts the cart, so the previous customer's items can't survive in memory
        <CartProvider key={customer.id} customerId={customer.id}>
          {children}
        </CartProvider>
      ) : (
        children
      )}
    </SessionContext.Provider>
  );
}

export function useSession(): SessionValue {
  const value = useContext(SessionContext);
  if (!value) throw new Error('useSession must be used inside <SessionProvider>');
  return value;
}

/** For pages behind <RequireCustomer>: the customer is guaranteed. */
export function useCustomer(): CustomerDto {
  const { customer } = useSession();
  if (!customer) throw new Error('useCustomer used outside <RequireCustomer>');
  return customer;
}
