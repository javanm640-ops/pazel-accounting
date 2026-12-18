import { describe, expect, it } from 'vitest';
import { wrapApi } from '../src/shared/apiWrap';

describe('wrapApi over contextBridge-like object', () => {
  it('does not crash on read-only non-configurable properties (getSetting crash)', async () => {
    const raw: Record<string, any> = {};
    // دقیقاً مثل contextBridge: ویژگی read-only و non-configurable
    Object.defineProperty(raw, 'getSetting', {
      value: async (k: string) => `value:${k}`, writable: false, configurable: false, enumerable: true,
    });
    Object.defineProperty(raw, 'listProducts', {
      value: async () => undefined, writable: false, configurable: false, enumerable: true,
    });
    Object.defineProperty(raw, 'listCheques', {
      value: async () => [{ id: 1 }], writable: false, configurable: false, enumerable: true,
    });
    const api = wrapApi(raw, new Set(['listProducts', 'listCheques']));
    await expect(api.getSetting('theme')).resolves.toBe('value:theme');
    await expect(api.listProducts()).resolves.toEqual([]);
    await expect(api.listCheques()).resolves.toEqual([{ id: 1 }]);
  });
});
