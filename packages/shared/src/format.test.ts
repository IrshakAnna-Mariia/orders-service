import { describe, expect, it } from 'vitest';
import { formatMoney } from './format';

describe('formatMoney (display only)', () => {
  it.each([
    [0, 'GBP', '£0.00'],
    [5, 'GBP', '£0.05'],
    [81977, 'GBP', '£819.77'],
    [123456789, 'GBP', '£1,234,567.89'],
    [2410, 'EUR', '€24.10'],
    [-1200, 'GBP', '-£12.00'],
  ] as const)('%i %s → %s', (minor, currency, text) => {
    expect(formatMoney(minor, currency)).toBe(text);
  });
});
