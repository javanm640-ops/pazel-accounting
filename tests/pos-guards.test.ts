import { describe, it, expect, beforeEach } from 'vitest';
import * as fs from 'node:fs';
import { openDb } from '../src/main/db';
import { AccountingService } from '../src/main/service';
import { cleanMobileInput, cleanPct, mobileHint } from '../src/shared/posUx';

// بررسی صندوق فروشگاهی (۲۹ آذر ۱۴۰۵)
let s: any; let pid: number;
beforeEach(() => {
  s = new AccountingService(openDb(':memory:'));
  const sup = s.createSupplier({ name: 'ت' });
  pid = s.createProduct({ category: 'ع', name: 'عسل', barcode: '1', unit: 'count', storePriceRials: 2000, sitePriceRials: 2000 }).id;
  s.postPurchase({ supplierId: sup, lines: [{ productId: pid, qty: 10, unitPriceRials: 1000 }] });
});
const sale = (extra: any = {}) => s.postSale({ lines: [{ productId: pid, qty: 1 }], payments: [{ method: 'cash', amountRials: 2000 }], ...extra });

describe('۱. فاکتور دو بار ثبت نمی‌شود', () => {
  it('same cart id twice returns the same invoice; stock and cash move once', () => {
    const a = sale({ clientRequestId: 'cart-1' });
    const b = sale({ clientRequestId: 'cart-1' });
    expect(b).toBe(a);
    expect(s.all("SELECT id FROM documents WHERE doc_type='sale'")).toHaveLength(1);
    expect(s.stockOf(pid).qty).toBe(9);
  });
  it('a different cart is a new invoice; a failed save does not burn the id', () => {
    expect(() => sale({ clientRequestId: 'cart-2', payments: [{ method: 'cash', amountRials: 9999 }] })).toThrow(/بیشتر است/);
    const a = sale({ clientRequestId: 'cart-2' });
    const b = sale({ clientRequestId: 'cart-3' });
    expect(a).not.toBe(b);
  });
});

describe('۳. مشتری باشگاه فقط همراه فاکتور ساخته می‌شود', () => {
  it('lookup creates nothing and shows no name', () => {
    s.createCustomer({ name: 'خانم احمدی', mobile: '09120000000' });
    expect(s.clubLookup('09120000000')).toEqual({ mobile: '09120000000', member: true });
    expect(s.clubLookup('09121111111')).toEqual({ mobile: '09121111111', member: false });
    expect(s.listCustomers()).toHaveLength(1);
  });
  it('a new member is created with the sale, named by the mobile; an old member is reused', () => {
    const d = sale({ clubMobile: '۰۹۱۲۱۱۱۱۱۱۱' });
    const c = s.one('SELECT c.name, c.mobile FROM documents d JOIN customers c ON c.id=d.party_id WHERE d.id=?', d);
    expect(c).toEqual({ name: 'باشگاه 09121111111', mobile: '09121111111' });
    sale({ clubMobile: '+989121111111' });
    expect(s.listCustomers()).toHaveLength(1);
  });
  it('a sale that fails creates no club customer', () => {
    expect(() => sale({ clubMobile: '09123333333', payments: [{ method: 'cash', amountRials: 99999 }] })).toThrow();
    expect(s.listCustomers()).toHaveLength(0);
  });
  it('club mobile can carry a credit sale', () => {
    const d = s.postSale({ lines: [{ productId: pid, qty: 1 }], clubMobile: '09124444444' });
    expect(s.invoiceBalance(d).balanceRials).toBe(2000);
  });
});

describe('۴ و ۵. تخفیف درصدی و پیام‌های فارسی', () => {
  it('percent is clamped to 0–100 with two decimals', () => {
    expect(cleanPct(12.345)).toBe(12.35);
    expect(cleanPct(150)).toBe(100);
    expect(cleanPct(-3)).toBe(0);
    expect(cleanPct(NaN)).toBe(0);
  });
  it('sale errors are Persian', () => {
    expect(() => s.postSale({ lines: [] })).toThrow(/دست‌کم یک کالا/);
    expect(() => sale({ payments: [{ method: 'cash', amountRials: 5000 }] })).toThrow(/پول دریافتی از مبلغ فاکتور بیشتر است/);
    expect(() => s.postSale({ lines: [{ productId: pid, qty: 1 }] })).toThrow(/نسیه/);
  });
});

describe('شماره موبایل: فقط ۱۱ رقم درست', () => {
  it('keeps digits only, converts Persian digits and +98, never more than 11 digits', () => {
    expect(cleanMobileInput('۰۹۱۲-۳۴۵ ۶۷۸۹')).toBe('09123456789');
    expect(cleanMobileInput('+98 912 345 6789')).toBe('09123456789');
    expect(cleanMobileInput('00989123456789')).toBe('09123456789');
    expect(cleanMobileInput('9123456789')).toBe('09123456789');
    expect(cleanMobileInput('0912345678999')).toBe('09123456789');
    expect(cleanMobileInput('abc')).toBe('');
  });
  it('live hint until the number is complete and starts with 09', () => {
    expect(mobileHint('')).toBeNull();
    expect(mobileHint('0812')).toMatch(/۰۹/);
    expect(mobileHint('0912')).toMatch(/7 رقم دیگر/);
    expect(mobileHint('09123456789')).toBeNull();
  });
});

describe('صفحهٔ صندوق', () => {
  const src = fs.readFileSync('src/renderer/pages/Sale.tsx', 'utf8');
  it('locks while saving, sends a cart id, mobile box capped at 11, confirm names the payment method, shortcut keeps the chosen method', () => {
    expect(src).toContain('submittingRef');
    expect(src).toContain('clientRequestId: requestId');
    expect(src).toContain('maxLength={11}');
    expect(src).toContain('با پرداخت «${payLabel}»');
    expect(src).not.toContain("setMethod('cash'); setCashReceived(null); setConfirm(true)");
    expect(src).not.toContain('findOrCreateClubCustomer');
  });
});

import { cartCounts, cleanIpcError, needsBankAccount } from '../src/shared/posUx';
describe('صندوق: F2 ثبت و چاپ، تعداد اقلام، پیام حساب بانکی', () => {
  it('technical IPC prefix is removed from error messages', () => {
    expect(cleanIpcError("Error invoking remote method 'api:postSale': Error: اول حساب بانکی خودتان را بسازید")).toBe('اول حساب بانکی خودتان را بسازید');
    expect(cleanIpcError('پیام ساده')).toBe('پیام ساده');
  });
  it('card payments need a bank account; cash does not', () => {
    expect(needsBankAccount('card_reader', false, {})).toBe(true);
    expect(needsBankAccount('cash', false, {})).toBe(false);
    expect(needsBankAccount('cash', true, { cash: 1000, card_reader: 0, card_to_card: 0 })).toBe(false);
    expect(needsBankAccount('cash', true, { cash: 1000, card_reader: 500 })).toBe(true);
  });
  it('cart counts items, pieces and grams', () => {
    expect(cartCounts([{ qty: 3, unit: 'count' }, { qty: 2, unit: 'count' }, { qty: 1500, unit: 'weight' }]))
      .toEqual({ items: 3, countQty: 5, weightGrams: 1500 });
  });
  it('sale page: F2 opens confirm then posts and prints; card reader is default; count line; bank account warning', () => {
    const src = fs.readFileSync('src/renderer/pages/Sale.tsx', 'utf8');
    expect(src).toContain('e.key === cfgRef.current.submitKey');
    expect(src).toContain('printReceipt');
    expect(src).toContain('useState<string>(posCfg.defaultMethod)');
    expect(src).toContain('قلم');
    expect(src).toContain('ساخت حساب بانکی');
    const main = fs.readFileSync('src/main/main.ts', 'utf8');
    expect(main).toContain("'receipt:print'");
    expect(main).toContain('silent: true');
  });
});

import { DEFAULT_POS_SETTINGS, parsePosSettings } from '../src/shared/posUx';
describe('چرخ‌دندهٔ تنظیمات صندوق', () => {
  it('defaults: card reader, F2, confirm on, auto print 1 copy', () => {
    expect(parsePosSettings(null)).toEqual(DEFAULT_POS_SETTINGS);
    expect(DEFAULT_POS_SETTINGS).toMatchObject({ defaultMethod: 'card_reader', submitKey: 'F2', confirmBeforeSave: true, autoPrint: true, printCopies: 1 });
  });
  it('keeps valid choices and repairs broken ones', () => {
    expect(parsePosSettings(JSON.stringify({ defaultMethod: 'cash', submitKey: 'F9', confirmBeforeSave: false, printCopies: 2 })))
      .toMatchObject({ defaultMethod: 'cash', submitKey: 'F9', confirmBeforeSave: false, printCopies: 2, autoPrint: true });
    expect(parsePosSettings(JSON.stringify({ defaultMethod: 'bitcoin', submitKey: 'F1', printCopies: 99, autoPrint: 'yes' })))
      .toMatchObject({ defaultMethod: 'card_reader', submitKey: 'F2', printCopies: 3, autoPrint: true });
    expect(parsePosSettings('{bad json')).toEqual(DEFAULT_POS_SETTINGS);
  });
  it('sale page has the gear and uses the settings', () => {
    const src = fs.readFileSync('src/renderer/pages/Sale.tsx', 'utf8');
    expect(src).toContain('تنظیمات صندوق');
    expect(src).toContain('name="settings"');
    expect(src).toContain('cfgRef.current.defaultMethod');
    expect(src).toContain('cfgRef.current.printCopies');
    expect(src).toContain('confirmBeforeSave');
  });
});

import { POS_SECTIONS } from '../src/shared/posUx';
describe('نحوهٔ نمایش صندوق', () => {
  it('everything is shown by default; hidden sections are remembered', () => {
    const d = parsePosSettings(null);
    expect(POS_SECTIONS.every(x => d.show[x.key])).toBe(true);
    const c = parsePosSettings(JSON.stringify({ show: { shipping: false, discountPct: false, thumbs: false } }));
    expect(c.show).toMatchObject({ shipping: false, discountPct: false, thumbs: false, customer: true });
  });
  it('the default payment method button can never be hidden', () => {
    const c = parsePosSettings(JSON.stringify({ defaultMethod: 'cash', show: { method_cash: false, method_credit: false } }));
    expect(c.show.method_cash).toBe(true);
    expect(c.show.method_credit).toBe(false);
  });
  it('sale page hides sections by these settings', () => {
    const src = fs.readFileSync('src/renderer/pages/Sale.tsx', 'utf8');
    for (const k of ['heldList', 'thumbs', 'clubMobile', 'customer', 'discountPct', 'discountAmt', 'shipping', 'holdBox', 'countLine', 'summaryLines', 'combined', 'shortcutsHelp'])
      expect(src).toContain(`show('${k}')`);
    expect(src).toContain('نحوهٔ نمایش');
  });
});

describe('انتخاب چاپگر و پیش‌نمایش', () => {
  it('printer and preview settings: default = Windows default printer, no preview', () => {
    expect(parsePosSettings(null)).toMatchObject({ printerName: '', previewBeforePrint: false });
    expect(parsePosSettings(JSON.stringify({ printerName: 'XP-80C', previewBeforePrint: true }))).toMatchObject({ printerName: 'XP-80C', previewBeforePrint: true });
    expect(parsePosSettings(JSON.stringify({ printerName: 123 })).printerName).toBe('');
  });
  it('main lists printers and prints to the chosen one; sale page has printer select, preview and test print', () => {
    const main = fs.readFileSync('src/main/main.ts', 'utf8');
    expect(main).toContain("'printers:list'");
    expect(main).toContain('getPrintersAsync');
    expect(main).toContain('deviceName');
    const src = fs.readFileSync('src/renderer/pages/Sale.tsx', 'utf8');
    expect(src).toContain('چاپگر فیش');
    expect(src).toContain('پیش‌نمایش فیش');
    expect(src).toContain('چاپ آزمایشی');
    expect(src).toContain('cfgRef.current.printerName');
  });
});
