import { describe, it, expect } from 'vitest';
import { parseSellerId } from '@/app/lib/sellerIdInput';

describe('parseSellerId', () => {
  it('nimmt eine Zahl, wie sie ist', () => {
    expect(parseSellerId(4711)).toBe(4711);
  });

  it('liest einen Ziffern-String als Zahl', () => {
    expect(parseSellerId('4711')).toBe(4711);
  });

  it('liefert null, wenn keine Zahl darin steht', () => {
    for (const bad of ['abc', '', NaN, undefined, null, true, {}]) {
      expect(parseSellerId(bad)).toBeNull();
    }
  });
});
