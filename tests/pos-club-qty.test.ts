import { describe, it, expect, beforeEach } from 'vitest';
import * as fs from 'node:fs';
import { openDb } from '../src/main/db';
import { AccountingService } from '../src/main/service';
import { normalizeIranMobile, parseHeldSales, stepQty } from '../src/shared/posUx';

describe('صندوق — دکمه + و − مقدار', () => {
  it('عددی یک‌یک کم و زیاد می‌شود و صفر یعنی حذف ردیف', () => {
    expect(stepQty(1, 'count', 1)).toBe(2);
    expect(stepQty(2, 'count', -1)).toBe(1);
    expect(stepQty(1, 'count', -1)).toBe(0);
  });
  it('وزنی نیم‌کیلو نیم‌کیلو (گرم عدد صحیح) و زیر صفر نمی‌رود', () => {
    expect(stepQty(500, 'weight', 1)).toBe(1000);
    expect(stepQty(1000, 'weight', -1)).toBe(500);
    expect(stepQty(500, 'weight', -1)).toBe(0);
    expect(stepQty(0, 'weight', -1)).toBe(0);
  });
});

describe('صندوق — شماره موبایل باشگاه مشتریان', () => {
  it('رقم فارسی، +98 و 0098 و فاصله یکدست می‌شوند', () => {
    expect(normalizeIranMobile('۰۹۱۲۳۴۵۶۷۸۹')).toBe('09123456789');
    expect(normalizeIranMobile('+98 912 345 6789')).toBe('09123456789');
    expect(normalizeIranMobile('00989123456789')).toBe('09123456789');
    expect(normalizeIranMobile('9123456789')).toBe('09123456789');
  });
  it('شماره نامعتبر رد می‌شود', () => {
    expect(normalizeIranMobile('123')).toBeNull();
    expect(normalizeIranMobile('08123456789')).toBeNull();
    expect(normalizeIranMobile('')).toBeNull();
  });

  let s: any;
  beforeEach(() => { s = new AccountingService(openDb(':memory:')); });
  it('بار اول در باشگاه ثبت می‌شود، بار دوم همان مشتری برمی‌گردد و تکراری ساخته نمی‌شود', () => {
    const a = s.findOrCreateClubCustomer('۰۹۱۲۳۴۵۶۷۸۹');
    expect(a.created).toBe(true);
    expect(a.mobile).toBe('09123456789');
    const b = s.findOrCreateClubCustomer('+989123456789');
    expect(b).toMatchObject({ id: a.id, created: false });
    expect(s.listCustomers().filter((c: any) => c.mobile === '09123456789')).toHaveLength(1);
  });
  it('مشتری قدیمی با همان شماره پیدا می‌شود و نامش برمی‌گردد', () => {
    const id = s.createCustomer({ name: 'مشتری قدیمی', mobile: '09120000000' });
    expect(s.findOrCreateClubCustomer('09120000000')).toMatchObject({ id, name: 'مشتری قدیمی', created: false });
  });
  it('شماره نامعتبر خطای فارسی می‌دهد و مشتری نمی‌سازد', () => {
    expect(() => s.findOrCreateClubCustomer('123')).toThrow(/شماره موبایل درست نیست/);
    expect(s.listCustomers()).toHaveLength(0);
  });
});

describe('صفحهٔ فروش — بدون دسته‌بندی، با + و − و موبایل باشگاه', () => {
  const src = fs.readFileSync('src/renderer/pages/Sale.tsx', 'utf8');
  it('دسته‌بندی در صفحهٔ فروش نیست', () => {
    expect(src).not.toContain('CategorySelect');
    expect(src).not.toContain('catFilter');
    expect(src).not.toContain('دسته');
  });
  it('دکمه‌های کم و زیاد مقدار و کادر موبایل باشگاه هست', () => {
    expect(src).toContain('کم کردن مقدار');
    expect(src).toContain('زیاد کردن مقدار');
    expect(src).toContain('باشگاه مشتریان');
    expect(src).toContain('findOrCreateClubCustomer');
  });
  it('شماره موبایل در فاکتور نگه‌داشته می‌ماند', () => {
    const held = parseHeldSales(JSON.stringify([{
      id: 1, label: 'x', savedAt: '', lines: [{ productId: 1, qty: 1 }], customerId: 0,
      clubMobile: '09123456789', discPct: 0, discAmt: 0, shipping: 0,
      method: 'cash', combined: false, parts: { cash: 0, card_reader: 0, card_to_card: 0 },
    }]));
    expect(held[0].clubMobile).toBe('09123456789');
  });
});
