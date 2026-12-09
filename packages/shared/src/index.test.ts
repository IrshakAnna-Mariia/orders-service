import { describe, expect, it } from 'vitest';
import { CURRENCIES, DELIVERY_COUNTRIES } from './index';

describe('shared package', () => {
  it('exposes supported currencies and countries', () => {
    expect(CURRENCIES).toEqual(['GBP', 'EUR']);
    expect(DELIVERY_COUNTRIES).toEqual(['GB', 'IE']);
  });
});
