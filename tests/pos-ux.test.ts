import { describe, it, expect } from 'vitest';
import { cashChange, isScannerSequence, parseHeldSales, quickCashAmounts, stockWarning } from '../src/shared/posUx';

describe('صندوق سریع — باقی پول', () => {
  it('دریافتی بیشتر: باقی پول حساب می‌شود ولی پرداختی ثبت‌شده همان مبلغ فاکتور است', () => {
    // فاکتور ۴۳۰ هزار تومان، مشتری ۵۰۰ هزار تومان داده (ریال)
    expect(cashChange(4_300_000, 5_000_000)).toEqual({
      receivedRials: 5_000_000, recordedRials: 4_300_000, changeRials: 700_000, remainingRials: 0,
    });
  });
  it('دریافتی دقیق و کمتر از فاکتور', () => {
    expect(cashChange(4_300_000, 4_300_000).changeRials).toBe(0);
    expect(cashChange(4_300_000, 4_000_000)).toMatchObject({ recordedRials: 4_000_000, remainingRials: 300_000 });
    expect(cashChange(4_300_000, null)).toMatchObject({ receivedRials: 4_300_000, changeRials: 0 });
  });
  it('دکمه‌های سریع: دقیق + گرد به اسکناس رایج، بدون تکرار', () => {
    expect(quickCashAmounts(4_300_000)).toEqual([4_300_000, 4_500_000, 5_000_000]);
    expect(quickCashAmounts(5_000_000)).toEqual([5_000_000]);
    expect(quickCashAmounts(0)).toEqual([]);
  });
});

describe('صندوق سریع — فاکتور نگه‌داشته', () => {
  it('بعد از بستن و بازکردن برنامه (خواندن دوباره از ذخیره) برمی‌گردد', () => {
    const held = [{
      id: 1, label: 'مشتری عسل', savedAt: '2026-12-20T15:00:00.000Z',
      lines: [{ productId: 7, qty: 2 }, { productId: 9, qty: 500 }],
      customerId: 3, discPct: 5, discAmt: 0, shipping: 0,
      method: 'cash', combined: false, parts: { cash: 0, card_reader: 0, card_to_card: 0 },
    }];
    expect(parseHeldSales(JSON.stringify(held))).toEqual(held);
  });
  it('دادهٔ خراب و ردیف بی‌کالا کنار می‌رود، برنامه نمی‌ترکد', () => {
    expect(parseHeldSales(null)).toEqual([]);
    expect(parseHeldSales('خراب')).toEqual([]);
    expect(parseHeldSales(JSON.stringify([{ id: 1, lines: [] }, { id: 2, lines: [{ productId: 0, qty: 1 }] }]))).toEqual([]);
  });
});

describe('صندوق سریع — اسکن از هر جای صفحه', () => {
  it('توالی سریع اسکنر شناخته می‌شود، تایپ دستی نه', () => {
    expect(isScannerSequence([0, 12, 25, 38, 50, 63])).toBe(true);
    expect(isScannerSequence([0, 180, 390, 700])).toBe(false); // تایپ انسان
    expect(isScannerSequence([0, 10, 20])).toBe(false); // خیلی کوتاه
    expect(isScannerSequence([0, 10, 20, 400])).toBe(false); // مکث وسط کار
  });
});

describe('صندوق سریع — هشدار موجودی', () => {
  it('تمام‌شده، بیشتر از موجودی و حالت عادی', () => {
    expect(stockWarning(1, 0)).toBe('out');
    expect(stockWarning(3, 2)).toBe('over');
    expect(stockWarning(2, 2)).toBeNull();
    expect(stockWarning(0, 0)).toBeNull();
  });
});
