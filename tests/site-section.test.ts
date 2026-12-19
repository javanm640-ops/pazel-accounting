import { describe, it, expect, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { openDb } from '../src/main/db';
import { AccountingService } from '../src/main/service';
import {
  moneyToRials, normalizeSiteDiscounts, normalizeSiteReturns,
  normalizeSiteSettlements, shippingMethodFa, siteOrderStatusFa,
} from '../src/shared/siteSection';

const KEY = 'secret-test-key-1234';
let s: AccountingService;
let calls: { url: string; method: string; body: any; headers: any }[] = [];

type Handler = (url: string, init: any) => { status?: number; body?: any };
function mockFetch(handler: Handler) {
  return async (url: string, init: any = {}) => {
    const body = init.body ? JSON.parse(init.body) : undefined;
    calls.push({ url, method: init.method ?? 'GET', body, headers: init.headers });
    const r = handler(url, init);
    const status = r.status ?? 200;
    return {
      ok: status >= 200 && status < 300, status,
      json: async () => r.body ?? { ok: true },
      text: async () => JSON.stringify(r.body ?? {}),
    };
  };
}
const pathOf = (url: string) => new URL(url).pathname;

beforeEach(() => {
  s = new AccountingService(openDb(':memory:'));
  calls = [];
  // کلید و نشانی ذخیره است ولی همگام‌سازی خودکار خاموش است.
  s.saveSyncSettings({ enabled: false, baseUrl: 'https://pazelsalamati.ir', apiKey: KEY });
});

const siteOrder = (extra: any = {}) => ({
  siteOrderId: 'ORD-1', siteSeq: 1, version: 1, status: 'paid', paymentStatus: 'paid',
  customer: { name: 'مشتری سایت', phone: '09120000000', address: 'مشهد' },
  items: [{ lineId: '1', barcode: '111', name: 'عسل', qty: 1, unitPriceRials: 10000, totalRials: 10000 }],
  shippingRials: 1990000, discountRials: 0, totalRials: 2000000,
  shippingMethod: 'post', trackingCode: null,
  createdAt: '2026-12-19T10:00:00.000Z', ...extra,
});

describe('site section: orders pull + shipping', () => {
  it('pulls orders manually even when auto-sync is off; badge count and shipping fields exposed', async () => {
    const fetchFn = mockFetch(url => pathOf(url) === '/api/accounting-sync/orders'
      ? { body: { orders: [siteOrder()], nextCursor: '1', hasMore: false } }
      : { status: 404, body: { message: 'not found' } });
    const r = await s.pullSiteOrdersNow({ fetchFn: fetchFn as any });
    expect(r.created).toBe(1);
    expect(r.pendingOrdersCount).toBe(1);
    expect(calls[0].headers['X-Api-Key']).toBe(KEY);
    const orders = s.listSiteOrders();
    expect(orders).toHaveLength(1);
    expect(orders[0].shippingMethod).toBe('post');
    expect(orders[0].trackingCode).toBeNull();
    expect(shippingMethodFa(orders[0].shippingMethod)).toBe('پست پیشتاز');
    // دریافت دوباره سفارش تکراری نمی‌سازد.
    const again = await s.pullSiteOrdersNow({ fetchFn: mockFetch(() => ({
      body: { orders: [siteOrder()], nextCursor: '1', hasMore: false },
    })) as any });
    expect(again.created).toBe(0);
    expect(s.listSiteOrders()).toHaveLength(1);
  });

  it('registers tracking code on site first, then updates local payload/status', async () => {
    s.importSiteOrders([siteOrder()]);
    const fetchFn = mockFetch(url => pathOf(url) === '/api/accounting-sync/orders/ORD-1/shipping'
      ? { body: { ok: true, order: { status: 'shipped', trackingCode: 'TRK-99' } } }
      : { status: 404, body: {} });
    const updated = await s.registerSiteTrackingCode('ORD-1', ' TRK-99 ', { fetchFn: fetchFn as any });
    expect(calls[0].method).toBe('POST');
    expect(calls[0].body).toEqual({ trackingCode: 'TRK-99' });
    expect(updated.trackingCode).toBe('TRK-99');
    expect(updated.order_status).toBe('shipped');
    expect(siteOrderStatusFa(updated.order_status)).toBe('ارسال‌شده');
  });

  it('tracking failure changes nothing locally; empty code and unknown order rejected', async () => {
    s.importSiteOrders([siteOrder()]);
    const fetchFn = mockFetch(() => ({ status: 500, body: { message: 'خطای موقت سایت' } }));
    await expect(s.registerSiteTrackingCode('ORD-1', 'TRK-1', { fetchFn: fetchFn as any }))
      .rejects.toThrow('خطای موقت سایت');
    expect(s.listSiteOrders()[0].trackingCode).toBeNull();
    await expect(s.registerSiteTrackingCode('ORD-1', '  ')).rejects.toThrow('کد رهگیری را وارد کنید');
    await expect(s.registerSiteTrackingCode('ORD-X', 'TRK-1')).rejects.toThrow('پیدا نشد');
  });
});

describe('site section: returns + settlements', () => {
  it('returns list normalized defensively (toman and generic amounts become rials)', async () => {
    const fetchFn = mockFetch(url => pathOf(url) === '/api/accounting-sync/returns'
      ? { body: { returns: [
        { id: 7, orderId: 'ORD-1', customer: { name: 'الف', phone: '0912' }, status: 'approved',
          reason: 'خرابی', amountToman: 250000, items: [{}, {}], createdAt: '2026-12-18T09:00:00Z' },
        { id: 8, siteOrderId: 'ORD-2', status: 'requested', refundAmount: 100000 },
        { id: 9, status: 'rejected' },
      ] } }
      : { status: 404, body: {} });
    const r = await s.listSiteReturns({ fetchFn: fetchFn as any });
    expect(r.returns).toHaveLength(3);
    expect(r.returns[0]).toMatchObject({ id: '7', siteOrderId: 'ORD-1', amountRials: 2500000, itemsCount: 2 });
    expect(r.returns[1].amountRials).toBe(1000000);
    expect(r.returns[2].amountRials).toBeNull(); // مبلغ ساختگی ساخته نمی‌شود
    expect(normalizeSiteReturns([])).toEqual([]);
    expect(normalizeSiteReturns({})).toEqual([]);
  });

  it('settlements list + totals; net derived from amount-fee when site omits it', async () => {
    const fetchFn = mockFetch(() => ({ body: { settlements: [
      { id: 1, settledAt: '2026-12-17T08:00:00Z', reference: 'STL-1', status: 'settled',
        amount: 1000000, fee: 5000, net: 995000, orderCount: 4 },
      { id: 2, date: '2026-12-18', status: 'settled', amountToman: 500000, feeToman: 2500 },
    ] } }));
    const r = await s.listSiteSettlements({ fetchFn: fetchFn as any });
    expect(r.settlements[0]).toMatchObject({ amountRials: 10000000, feeRials: 50000, netRials: 9950000 });
    expect(r.settlements[1].netRials).toBe(4975000);
    expect(r.totals).toEqual({ count: 2, amountRials: 15000000, feeRials: 75000, netRials: 14925000 });
    // جمع خود سایت اگر بیاید همان مبناست.
    const withTotals = normalizeSiteSettlements({ settlements: [], totals: { count: 9, amount: 10, fee: 1, net: 9 } });
    expect(withTotals.totals).toEqual({ count: 9, amountRials: 100, feeRials: 10, netRials: 90 });
    expect(moneyToRials({ amountRials: 123 }, ['amountRials'], [], ['amount'])).toBe(123);
  });
});

describe('site section: discounts', () => {
  const discountsBody = {
    products: [
      { siteProductId: 101, name: 'عسل', categoryName: 'عسل', priceToman: 480000,
        compareAtPrice: 550000, isPuzzleTime: true, isActive: true, stockQuantity: 7 },
      { id: 102, name: 'ارده', price: 990000, compareAtPriceToman: null, isPuzzleTime: false },
    ],
    coupons: [
      { id: 5, code: 'PAZEL10', type: 'percent', value: 10, minOrderAmount: 500000,
        maxDiscount: 100000, usageLimit: 50, usedCount: 3, expiresAt: '2027-01-01', isActive: true },
      { code: 'FIX50', discountType: 'fixed', amount: 50000, isActive: false },
    ],
    puzzleTime: {
      mode: 'selected-categories', categoryIds: [10],
      categories: [{ id: 10, name: 'عسل' }, { id: 11, name: 'کره مغزیجات', selected: true }],
    },
  };

  it('discounts normalized: compareAtPrice toman, coupon kinds, puzzle categories', async () => {
    const fetchFn = mockFetch(url => pathOf(url) === '/api/accounting-sync/discounts'
      ? { body: discountsBody } : { status: 404, body: {} });
    const r = await s.getSiteDiscounts({ fetchFn: fetchFn as any });
    expect(r.products[0]).toMatchObject({ siteProductId: '101', priceToman: 480000, compareAtPriceToman: 550000, isPuzzleTime: true });
    expect(r.products[1].compareAtPriceToman).toBeNull();
    expect(r.coupons[0]).toMatchObject({ id: '5', type: 'percent', value: 10, minOrderToman: 500000 });
    expect(r.coupons[1]).toMatchObject({ id: null, type: 'fixed', value: 50000, isActive: false });
    expect(r.puzzleTime.mode).toBe('selected-categories');
    expect(r.puzzleTime.categories).toEqual([
      { id: '10', name: 'عسل', selected: true },
      { id: '11', name: 'کره مغزیجات', selected: true },
    ]);
    expect(normalizeSiteDiscounts(null).products).toEqual([]);
  });

  it('product discount edit posts compareAtPrice (toman) + isPuzzleTime and updates local price', async () => {
    // کالای محلی وصل‌شده به سایت از مسیر کاتالوگ ساخته می‌شود.
    const catalogFetch = mockFetch(() => ({ body: { ok: true, categories: [{ siteCategoryId: 10, name: 'عسل' }],
      products: [{ siteProductId: 101, name: 'عسل', sitePriceToman: 480000, compareAtPriceToman: null,
        stockQuantity: 3, unit: 'عدد', siteCategoryId: 10, isActive: true }] } }));
    await s.importCatalogFromSite({ fetchFn: catalogFetch as any });
    const fetchFn = mockFetch(() => ({ body: { ok: true } }));
    await s.updateSiteDiscountProduct(
      { siteProductId: '101', compareAtPrice: 550000, isPuzzleTime: true }, { fetchFn: fetchFn as any });
    expect(pathOf(calls.at(-1)!.url)).toBe('/api/accounting-sync/discounts/product');
    expect(calls.at(-1)!.body).toEqual(
      { productId: '101', siteProductId: '101', compareAtPrice: 550000, compareAtPriceToman: 550000, isPuzzleTime: true });
    expect(s.listProducts()[0].siteCompareAtPriceRials).toBe(5500000);
    // خالی یعنی حذف تخفیف خط‌خورده.
    await s.updateSiteDiscountProduct(
      { siteProductId: '101', compareAtPrice: null, isPuzzleTime: false }, { fetchFn: fetchFn as any });
    expect(calls.at(-1)!.body.compareAtPrice).toBeNull();
    expect(s.listProducts()[0].siteCompareAtPriceRials).toBeNull();
    await expect(s.updateSiteDiscountProduct({ siteProductId: '101', compareAtPrice: -5 }))
      .rejects.toThrow('قیمت خط‌خورده');
  });

  it('coupon create/edit posts canonical body; invalid percent rejected before network', async () => {
    const fetchFn = mockFetch(() => ({ body: { ok: true } }));
    await s.saveSiteCoupon({ code: ' PAZEL10 ', type: 'percent', value: 10,
      minOrderAmount: 500000, maxDiscount: 100000, usageLimit: 50,
      expiresAt: '2027-01-01', isActive: true }, { fetchFn: fetchFn as any });
    expect(pathOf(calls.at(-1)!.url)).toBe('/api/accounting-sync/discounts/coupon');
    expect(calls.at(-1)!.body).toEqual({ code: 'PAZEL10', type: 'percent', discountType: 'PERCENT', value: 10,
      minOrderAmount: 500000, maxDiscount: 100000, maxDiscountAmount: 100000, usageLimit: 50,
      expiresAt: '2027-01-01', isActive: true });
    await s.saveSiteCoupon({ id: '5', code: 'PAZEL10', type: 'percent', value: 15 },
      { fetchFn: fetchFn as any });
    expect(calls.at(-1)!.body.id).toBe(5);
    const before = calls.length;
    await expect(s.saveSiteCoupon({ code: 'X', type: 'percent', value: 150 }))
      .rejects.toThrow('۱۰۰');
    await expect(s.saveSiteCoupon({ code: '', type: 'fixed', value: 1000 }))
      .rejects.toThrow('کد کوپن');
    expect(calls.length).toBe(before);
  });

  it('puzzle-time mode + categories posted, duplicates removed', async () => {
    const fetchFn = mockFetch(() => ({ body: { ok: true } }));
    const r = await s.updateSitePuzzleTime(
      { mode: 'selected-categories', categoryIds: [10, '10', 11, ''] }, { fetchFn: fetchFn as any });
    expect(pathOf(calls.at(-1)!.url)).toBe('/api/accounting-sync/discounts/puzzle-time');
    expect(calls.at(-1)!.body).toEqual(
      { mode: 'selected', categoryIds: ['10', '11'], categories: ['10', '11'] });
    expect(r.categoryIds).toEqual(['10', '11']);
  });
});

describe('site section: errors are Persian and honest', () => {
  it('401 becomes key error; missing endpoint says not active yet; no fake data', async () => {
    await expect(s.listSiteReturns({ fetchFn: mockFetch(() => (
      { status: 401, body: { message: 'unauthorized' } })) as any }))
      .rejects.toThrow('کلید API سایت اشتباه یا باطل است');
    await expect(s.listSiteSettlements({ fetchFn: mockFetch(() => (
      { status: 404, body: { message: 'Cannot GET /api/accounting-sync/settlements' } })) as any }))
      .rejects.toThrow('هنوز روی سایت فعال نشده است');
    await expect(s.getSiteDiscounts({ fetchFn: (async () => { throw new Error('socket hang up'); }) as any }))
      .rejects.toThrow('اتصال به سایت برقرار نشد');
  });
});

describe('site section: UI + IPC wiring guards', () => {
  const read = (f: string) => readFileSync(join(process.cwd(), f), 'utf8');
  it('nav section سایت between عملیات فروشگاه and مالی, with badge and top shortcut', () => {
    const app = read('src/renderer/App.tsx');
    const shop = app.indexOf("title: 'عملیات فروشگاه'");
    const site = app.indexOf("title: 'سایت'");
    const finance = app.indexOf("title: 'مالی'");
    expect(shop).toBeGreaterThan(-1);
    expect(site).toBeGreaterThan(shop);
    expect(finance).toBeGreaterThan(site);
    for (const label of ['سفارش‌های سایت', 'ارسال و کد رهگیری', 'مرجوعی‌های سایت',
      'تخفیف‌های سایت', 'تسویهٔ زرین‌پال', 'وضعیت اتصال سایت'])
      expect(app).toContain(label);
    // سفارش سایت دیگر زیر فروش و صندوق نیست.
    expect(app.slice(shop, site)).not.toContain('site-orders');
    expect(app).toContain('nav-count-badge');
    expect(app).toContain('pendingOrdersCount');
    expect(app).toContain('count-badge');
  });
  it('pages, pull button and IPC methods wired end to end', () => {
    const page = read('src/renderer/pages/SiteSection.tsx');
    for (const t of ['ارسال و کد رهگیری', 'مرجوعی‌های سایت', 'تخفیف‌های سایت',
      'تسویهٔ زرین‌پال', 'وضعیت اتصال سایت', 'کوپن‌های تخفیف سایت', 'پازل تایم'])
      expect(page).toContain(t);
    const sync = read('src/renderer/pages/SiteSync.tsx');
    expect(sync).toContain('دریافت سفارش‌های سایت');
    expect(sync).toContain('pullSiteOrdersNow');
    for (const f of ['src/main/main.ts', 'src/main/preload.ts']) {
      const src = read(f);
      for (const m of ['pullSiteOrdersNow', 'registerSiteTrackingCode', 'listSiteReturns',
        'getSiteDiscounts', 'updateSiteDiscountProduct', 'saveSiteCoupon',
        'updateSitePuzzleTime', 'listSiteSettlements'])
        expect(src).toContain(m);
    }
  });
});
