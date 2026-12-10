/** Display-only formatting shared by pages (money is formatted by `formatMoney` from the shared package). */

const dateTime = new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium', timeStyle: 'short' });
const time = new Intl.DateTimeFormat('en-GB', { timeStyle: 'medium' });

export const formatDateTime = (iso: string) => dateTime.format(new Date(iso));
export const formatTime = (iso: string) => time.format(new Date(iso));

/** First 8 characters of a UUID, upper-cased: enough to tell orders apart in a list. */
export const shortId = (id: string) => id.slice(0, 8).toUpperCase();

/** Basis points → "20%" / "12.5%". */
export const formatBps = (bps: number) =>
  new Intl.NumberFormat('en-GB', { style: 'percent', maximumFractionDigits: 2 }).format(bps / 10_000);
