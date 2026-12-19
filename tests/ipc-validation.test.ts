import { describe, expect, it } from 'vitest';
import { validateIpcArgs } from '../src/main/ipcValidation';

describe('اعتبارسنجی ورودی IPC', () => {
  it('ورودی سالم رد می‌شود', () => {
    expect(() => validateIpcArgs('postSale', [{ lines: [{ productId: 1, qty: 2 }] }])).not.toThrow();
    expect(() => validateIpcArgs('payCheque', [5])).not.toThrow();
    expect(() => validateIpcArgs('login', [1, 'رمز'])).not.toThrow();
    expect(() => validateIpcArgs('listProducts', [])).not.toThrow();
  });
  it('شناسهٔ نامعتبر و نوع اشتباه رد می‌شود', () => {
    expect(() => validateIpcArgs('payCheque', ['5'])).toThrow('ورودی نامعتبر');
    expect(() => validateIpcArgs('payCheque', [-1])).toThrow('ورودی نامعتبر');
    expect(() => validateIpcArgs('postSale', ['x'])).toThrow('ورودی نامعتبر');
    expect(() => validateIpcArgs('createCategory', [42])).toThrow('ورودی نامعتبر');
  });
  it('تابع و نمونهٔ کلاس و عدد بی‌نهایت رد می‌شود', () => {
    expect(() => validateIpcArgs('postSale', [{ f: () => 1 }])).toThrow('ورودی نامعتبر');
    expect(() => validateIpcArgs('postSale', [{ d: new Date() }])).toThrow('ورودی نامعتبر');
    expect(() => validateIpcArgs('postSale', [{ n: Infinity }])).toThrow('ورودی نامعتبر');
  });
});
