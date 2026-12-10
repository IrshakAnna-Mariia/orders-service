import type { CustomerDto } from '@orders-service/shared';

/** sessionStorage keys: per tab, survives a refresh, cleared when the tab closes (T-801 Q1). */
export const SESSION_KEY = 'orders-service.session';
/** The cart (T-802) lives under this key, so switching customer can clear it. */
export const CART_KEY = 'orders-service.cart';

export interface StoredSession {
  email: string;
  customer: CustomerDto;
}

export function readSession(): StoredSession | null {
  try {
    const raw = sessionStorage.getItem(SESSION_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<StoredSession>;
    return typeof parsed.email === 'string' && parsed.customer && typeof parsed.customer.id === 'string'
      ? (parsed as StoredSession)
      : null;
  } catch {
    return null; // corrupted or blocked storage: start unidentified
  }
}

export function writeSession(session: StoredSession | null) {
  try {
    if (session) sessionStorage.setItem(SESSION_KEY, JSON.stringify(session));
    else sessionStorage.removeItem(SESSION_KEY);
  } catch {
    // storage unavailable (e.g. private mode quota): the session still works for this page view
  }
}
