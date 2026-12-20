import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { openDb } from '../src/main/db';
import { AccountingService } from '../src/main/service';
import { localIsoDate } from '../src/shared/jalali';
import { today } from '../src/main/service/core';

describe('تاریخ امروز به ساعت تهران، نه لندن', () => {
  const tz = process.env.TZ;
  beforeEach(() => { process.env.TZ = 'Asia/Tehran'; });
  afterEach(() => { vi.useRealTimers(); process.env.TZ = tz; });
  it('at 01:00 Tehran (still yesterday in London) the date is today', () => {
    vi.useFakeTimers(); vi.setSystemTime(new Date('2026-12-20T21:30:00Z')); // ۱ بامداد ۳۰ آذر تهران
    expect(new Date().toISOString().slice(0, 10)).toBe('2026-12-20');
    expect(localIsoDate()).toBe('2026-12-21');
    expect(today()).toBe('2026-12-21');
  });
  it('a sale posted at 01:00 Tehran gets the Tehran date', () => {
    vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date('2026-12-20T21:30:00Z'));
    const s: any = new AccountingService(openDb(':memory:'));
    const sup = s.createSupplier({ name: 'ت' });
    const p = s.createProduct({ category: 'ع', name: 'ک', barcode: '1', unit: 'count', storePriceRials: 2000, sitePriceRials: 2000 });
    s.postPurchase({ supplierId: sup, lines: [{ productId: p.id, qty: 5, unitPriceRials: 1000 }] });
    const d = s.postSale({ lines: [{ productId: p.id, qty: 1 }], payments: [{ method: 'cash', amountRials: 2000 }] });
    expect(s.one('SELECT date_iso FROM documents WHERE id=?', d).date_iso).toBe('2026-12-21');
  });
});

describe('تخفیف فروش جدا از مرجوعی', () => {
  let s: any; let cus: number; let pid: number;
  const bal = (code: string) => Number(s.one('SELECT COALESCE(SUM(debit_rials-credit_rials),0) b FROM journal_lines WHERE account_code=?', code).b);
  beforeEach(() => {
    s = new AccountingService(openDb(':memory:'));
    const sup = s.createSupplier({ name: 'ت' }); cus = s.createCustomer({ name: 'م' });
    pid = s.createProduct({ category: 'ع', name: 'ک', barcode: '1', unit: 'count', storePriceRials: 2000, sitePriceRials: 2000 }).id;
    s.postPurchase({ supplierId: sup, lines: [{ productId: pid, qty: 10, unitPriceRials: 1000 }] });
  });
  it('invoice discount goes to 4025, return goes to 4020; P&L total is unchanged', () => {
    const sale = s.postSale({ lines: [{ productId: pid, qty: 5 }], discountAmountRials: 1000, payments: [{ method: 'cash', amountRials: 9000 }] });
    s.postSalesReturn({ originalDocumentId: sale, lines: [{ productId: pid, qty: 1 }] , payments: [{ method: 'cash', amountRials: 1800 }] });
    // مرجوعی به مبلغ خالص (بعد از تخفیف) برمی‌گردد؛ تخفیف داده‌شده سر جایش در ۴۰۲۵ می‌ماند.
    expect(bal('4025')).toBe(1000);
    expect(bal('4020')).toBe(1800);
  });
  it('customer settlement offset counts as discount, not return', () => {
    const sale = s.postSale({ customerId: cus, lines: [{ productId: pid, qty: 5 }] });
    s.recordPartyPayment({ partyType: 'customer', partyId: cus, payment: { method: 'offset', amountRials: 500 }, allocations: [{ documentId: sale, amountRials: 500 }] });
    expect(bal('4025')).toBe(500);
    expect(bal('4020')).toBe(0);
  });
  it('income statement keeps the same total and shows the split', () => {
    const today0 = s.one('SELECT MAX(date_iso) d FROM documents').d;
    const sale = s.postSale({ lines: [{ productId: pid, qty: 5 }], discountAmountRials: 1000, payments: [{ method: 'cash', amountRials: 9000 }] });
    s.postSalesReturn({ originalDocumentId: sale, lines: [{ productId: pid, qty: 1 }], payments: [{ method: 'cash', amountRials: 1800 }] });
    const inc = s.buildIncome('2000-01-01', '2100-01-01');
    expect(inc.salesReturns).toBe(inc.salesReturnsOnly + inc.salesDiscounts);
    expect(inc.salesDiscounts).toBe(bal('4025'));
    expect(inc.netRevenue).toBe(inc.sales - inc.salesReturns + inc.serviceRevenue);
    expect(today0).toBeTruthy();
  });
  it('existing databases get the new account and the renamed 4020', () => {
    expect(s.one("SELECT name FROM accounts WHERE code='4025'").name).toBe('تخفیفات فروش');
    expect(s.one("SELECT name FROM accounts WHERE code='4020'").name).toBe('برگشت از فروش');
    expect(s.one("SELECT statement_line l FROM accounts WHERE code='4025'").l).toBe('sales_returns');
  });
});
