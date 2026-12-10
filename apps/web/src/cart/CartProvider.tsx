import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { MAX_LINE_QUANTITY } from '@orders-service/shared';
import { CART_KEY } from '../session/storage';

// Client-side cart (T-802 Q2): only product ids and quantities. Prices and totals always come from the server
// (catalog, and the quote in T-803), never from client-side maths.

export interface CartItem {
  productId: string;
  quantity: number;
}

interface StoredCart {
  customerId: string;
  items: CartItem[];
}

interface CartValue {
  items: CartItem[];
  /** Total quantity (header badge). */
  count: number;
  quantityOf: (productId: string) => number;
  /** Adds to an existing line; the line is capped at `max` (default 99). Returns the quantity actually in the cart. */
  add: (productId: string, quantity: number, max?: number) => number;
  setQuantity: (productId: string, quantity: number, max?: number) => void;
  remove: (productId: string) => void;
  clear: () => void;
}

const clamp = (n: number, max: number) => Math.max(1, Math.min(Math.floor(n), max, MAX_LINE_QUANTITY));

function readCart(customerId: string): CartItem[] {
  try {
    const raw = sessionStorage.getItem(CART_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as Partial<StoredCart>;
    if (parsed.customerId !== customerId || !Array.isArray(parsed.items)) return []; // another customer's cart
    return parsed.items.filter(
      (i): i is CartItem =>
        typeof i?.productId === 'string' &&
        Number.isInteger(i.quantity) &&
        i.quantity >= 1 &&
        i.quantity <= MAX_LINE_QUANTITY,
    );
  } catch {
    return [];
  }
}

const CartContext = createContext<CartValue | null>(null);

/** Mount with `key={customer.id}`: switching customer remounts it, so the in-memory cart resets too. */
export function CartProvider({ customerId, children }: { customerId: string; children: ReactNode }) {
  const [items, setItems] = useState<CartItem[]>(() => readCart(customerId));

  useEffect(() => {
    try {
      sessionStorage.setItem(CART_KEY, JSON.stringify({ customerId, items } satisfies StoredCart));
    } catch {
      /* storage unavailable: the cart still works until the tab is refreshed */
    }
  }, [customerId, items]);

  const quantityOf = useCallback(
    (productId: string) => items.find((i) => i.productId === productId)?.quantity ?? 0,
    [items],
  );

  const add = useCallback(
    (productId: string, quantity: number, max = MAX_LINE_QUANTITY) => {
      const next = clamp(quantityOf(productId) + quantity, max);
      setItems((current) =>
        current.some((i) => i.productId === productId)
          ? current.map((i) => (i.productId === productId ? { ...i, quantity: next } : i))
          : [...current, { productId, quantity: next }],
      );
      return next;
    },
    [quantityOf],
  );

  const setQuantity = useCallback((productId: string, quantity: number, max = MAX_LINE_QUANTITY) => {
    setItems((current) =>
      current.map((i) => (i.productId === productId ? { ...i, quantity: clamp(quantity, max) } : i)),
    );
  }, []);

  const remove = useCallback((productId: string) => {
    setItems((current) => current.filter((i) => i.productId !== productId));
  }, []);

  const clear = useCallback(() => setItems([]), []);

  const value = useMemo(
    () => ({
      items,
      count: items.reduce((sum, i) => sum + i.quantity, 0),
      quantityOf,
      add,
      setQuantity,
      remove,
      clear,
    }),
    [items, quantityOf, add, setQuantity, remove, clear],
  );
  return <CartContext.Provider value={value}>{children}</CartContext.Provider>;
}

export function useCart(): CartValue {
  const value = useContext(CartContext);
  if (!value) throw new Error('useCart must be used inside <CartProvider>');
  return value;
}
