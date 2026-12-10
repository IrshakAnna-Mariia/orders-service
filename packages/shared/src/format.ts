import type { Currency, Minor } from './domain';

const LOCALE: Record<Currency, string> = { GBP: 'en-GB', EUR: 'en-IE' };

/**
 * Display only (emails, UI): integer minor units → "£1,234.56" / "€1,234.56".
 * Never use the result, or the division inside, for calculations.
 */
export function formatMoney(minor: Minor, currency: Currency): string {
  return new Intl.NumberFormat(LOCALE[currency], { style: 'currency', currency }).format(minor / 100);
}
