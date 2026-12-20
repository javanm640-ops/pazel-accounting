import { describe, it, expect, beforeEach } from 'vitest';
import * as fs from 'node:fs';
import { openDb } from '../src/main/db';
import { AccountingService } from '../src/main/service';
import { balanceLines, checkReceipt, code128B, methodLabel, payStatus, rcptMoney, rcptQty, STORE_ADDRESS } from '../src/shared/receipt';

let s: any; let honey: number; let almond: number; let cust: number;
beforeEach(() => {
  s = new AccountingService(openDb(':memory:'));
  const sup = s.createSupplier({ name: 'ت' });
  honey = s.createProduct({ category: 'ع', name: 'عسل', barcode: '1', unit: 'count', storePriceRials: 4_800_000, sitePriceRials: 4_800_000 }).id;
  almond = s.createProduct({ category: 'آ', name: 'بادام', barcode: '2', unit: 'weight', storePriceRials: 11_200_000, sitePriceRials: 11_200_000 }).id;
  s.postPurchase({ supplierId: sup, lines: [{ productId: honey, qty: 20, unitPriceRials: 1000 }, { productId: almond, qty: 5000, unitPriceRials: 1000 }] });
  cust = s.createCustomer({ name: 'خانم احمدی', mobile: '09120000000' });
});

describe('فیش: قالب اعداد', () => {
  it('Persian digits with ٬ separator, toman, minus sign', () => {
    expect(rcptMoney(9_600_000)).toBe('۹۶۰٬۰۰۰');
    expect(rcptMoney(-960_000)).toBe('−۹۶٬۰۰۰');
    expect(rcptMoney(10)).toBe('۱');
    expect(rcptMoney(9_600_000)).not.toContain(',');
  });
  it('weights: grams under a kilo, kilo with Persian decimal above', () => {
    expect(rcptQty(500, 'weight')).toBe('۵۰۰ گرم');
    expect(rcptQty(1250, 'weight')).toBe('۱٫۲۵ کیلو');
    expect(rcptQty(3, 'count')).toBe('۳');
  });
  it('payment method labels and combined', () => {
    expect(methodLabel(['card_reader'])).toBe('کارتخوان');
    expect(methodLabel(['cash', 'card_reader'])).toBe('ترکیبی: نقدی + کارتخوان');
    expect(methodLabel([])).toBe('نسیه');
  });
  it('address in two balanced lines, no lone word', () => {
    const [a, b] = balanceLines(STORE_ADDRESS);
    expect(b.split(' ').length).toBeGreaterThan(1);
    expect(Math.abs(a.length - b.length)).toBeLessThan(10);
  });
  it('Code128 barcode ends with stop pattern and has valid width', () => {
    const bars = code128B('S1254');
    expect(bars.slice(-7).join('')).toBe('2331112');
    expect(bars.reduce((a, b) => a + b, 0)).toBe(11 * (1 + 5 + 1) + 13);
  });
});

describe('فیش از فاکتور ثبت‌شده', () => {
  it('in-store sale with % discount: totals add up, no shipping line, discount in summary, savings = discount', () => {
    const id = s.postSale({ customerId: cust, discountPercentBp: 1000, lines: [{ productId: honey, qty: 2 }, { productId: almond, qty: 500 }],
      payments: [{ method: 'cash', amountRials: 13_680_000 }] });
    const r = s.getReceipt(id);
    expect(r.grossRials).toBe(9_600_000 + 5_600_000);
    expect(r.shippingRials).toBeNull();
    expect(r.invoiceDiscountRials).toBe(1_520_000);
    expect(r.lineDiscountRials).toBe(0);
    expect(r.totalRials).toBe(13_680_000);
    expect(checkReceipt(r)).toMatchObject({ ok: true, discountRials: 1_520_000 });
    expect(r.customer).toBe('خانم احمدی');
    expect(r.lines[1]).toMatchObject({ qty: 500, unit: 'weight' });
    expect(payStatus(r)).toBe('پرداخت‌شده');
    expect(r.time).toMatch(/^\d\d:\d\d$/);
    expect(r.points).toEqual({ earned: 13, balance: 13 });
  });
  it('store phone comes from settings', () => {
    s.setSetting('store_phone', '05138000000');
    const id = s.postSale({ lines: [{ productId: honey, qty: 1 }], payments: [{ method: 'cash', amountRials: 4_800_000 }] });
    const r = s.getReceipt(id);
    expect(r.storePhone).toBe('05138000000');
    expect(r.customer).toBeNull();
    expect(r.points).toBeNull();
  });
  it('mismatched totals are refused (no print)', () => {
    const id = s.postSale({ lines: [{ productId: honey, qty: 1 }], payments: [{ method: 'cash', amountRials: 4_800_000 }] });
    const r = s.getReceipt(id);
    expect(checkReceipt({ ...r, totalRials: r.totalRials + 10 }).ok).toBe(false);
    expect(checkReceipt({ ...r, lines: [{ ...r.lines[0], grossRials: 1 }] }).ok).toBe(false);
  });
  it('unpaid part shows as remaining', () => {
    const id = s.postSale({ customerId: cust, lines: [{ productId: honey, qty: 1 }], payments: [{ method: 'cash', amountRials: 1_000_000 }] });
    expect(payStatus(s.getReceipt(id))).toMatch(/^مانده/);
  });
  it('club points: 1 per 100,000 toman (1,000,000 rial), summed over sales', () => {
    s.postSale({ customerId: cust, lines: [{ productId: honey, qty: 5 }], payments: [{ method: 'cash', amountRials: 24_000_000 }] });
    const id = s.postSale({ customerId: cust, lines: [{ productId: honey, qty: 3 }], payments: [{ method: 'cash', amountRials: 14_400_000 }] });
    expect(s.getReceipt(id).points).toEqual({ earned: 14, balance: 38 });
  });
  it('receipt is only for sales; reading it changes nothing', () => {
    const id = s.postSale({ lines: [{ productId: honey, qty: 1 }], payments: [{ method: 'cash', amountRials: 4_800_000 }] });
    const before = JSON.stringify(s.all('SELECT * FROM journal_lines'));
    s.getReceipt(id);
    expect(JSON.stringify(s.all('SELECT * FROM journal_lines'))).toBe(before);
    const purchase = s.one("SELECT id FROM documents WHERE doc_type='purchase'").id;
    expect(() => s.getReceipt(purchase)).toThrow(/فروش/);
  });
});

describe('قالب فیش در برنامه', () => {
  it('no organic claim, no stars or double parens; required parts present', () => {
    const src = fs.readFileSync('src/renderer/Receipt.tsx', 'utf8');
    expect(src).not.toContain('ارگانیک');
    expect(src).not.toMatch(/\(\(به امید|\*محصولات/);
    for (const t of ['فروشگاه غذای سالم و رژیمی', 'سود شما از این فاکتور', 'سپاس از اعتماد شما', '@pazelsalamati2025', 'مرجوعی', 'قابل پرداخت'])
      expect(src).toContain(t);
    const sale = fs.readFileSync('src/renderer/pages/Sale.tsx', 'utf8');
    expect(sale).toContain('checkReceipt(doc)');
    expect(sale).not.toContain('ارگانیک');
  });
});
