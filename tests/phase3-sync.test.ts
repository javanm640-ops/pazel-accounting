import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { createServer, type Server } from 'node:http';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { openDb } from '../src/main/db';
import { AccountingService } from '../src/main/service';
import { backoffMs, maskApiKey, normalizeBaseUrl, sellableQty } from '../src/shared/siteSync';

const KEY = 'secret-test-key-1234';
let s: AccountingService;
let server: Server | null = null;
let baseUrl = '';
let received: any[] = [];
let appliedUuids = new Set<string>();
let ordersByCursor: Record<string, any> = {};
let failEventsTimes = 0;
let applyThenFailTimes = 0;

function startMock(): Promise<string> {
  received = []; appliedUuids = new Set(); ordersByCursor = {}; failEventsTimes = 0; applyThenFailTimes = 0;
  server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    const send = (code: number, body: any) => {
      res.writeHead(code, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    if (req.headers['x-api-key'] !== KEY) return send(401, { message: 'کلید اشتباه است' });
    if (url.pathname === '/api/accounting-sync/ping') return send(200, { ok: true, serverTime: new Date().toISOString(), version: '1' });
    if (url.pathname === '/api/accounting-sync/orders') {
      const cursor = url.searchParams.get('cursor') ?? '0';
      return send(200, ordersByCursor[cursor] ?? { orders: [], nextCursor: cursor, hasMore: false });
    }
    if (url.pathname === '/api/accounting-sync/events' && req.method === 'POST') {
      let raw = '';
      req.on('data', c => { raw += c; });
      req.on('end', () => {
        const body = JSON.parse(raw || '{}');
        received.push(body);
        if (failEventsTimes > 0) { failEventsTimes--; return send(500, { message: 'Internal server error' }); }
        const accepted: string[] = [], duplicates: string[] = [];
        for (const e of body.events ?? []) {
          if (appliedUuids.has(e.eventUuid)) duplicates.push(e.eventUuid);
          else { appliedUuids.add(e.eventUuid); accepted.push(e.eventUuid); }
        }
        if (applyThenFailTimes > 0) { applyThenFailTimes--; return send(500, { message: 'پاسخ گم شد' }); }
        return send(200, { accepted, duplicates, rejected: [] });
      });
      return;
    }
    return send(404, { message: 'not found' });
  });
  return new Promise(resolve => server!.listen(0, '127.0.0.1', () => {
    const addr: any = server!.address();
    baseUrl = `http://127.0.0.1:${addr.port}`;
    resolve(baseUrl);
  }));
}
const enable = () => s.saveSyncSettings({ enabled: true, baseUrl, apiKey: KEY });
function seedStock(qty = 10, safetyStock = 2) {
  const p = s.createProduct({ category: 'عمومی', name: 'عسل', barcode: '111', unit: 'count', storePriceRials: 1000, sitePriceRials: 1200, safetyStock });
  const sup = s.createSupplier({ name: 'تأمین‌کننده' });
  s.postPurchase({ supplierId: sup, lines: [{ productId: p.id, qty, unitPriceRials: 500 }] });
  return p;
}
const noSleep = async () => {};

beforeEach(() => { s = new AccountingService(openDb(':memory:')); });
afterEach(async () => { if (server) await new Promise(r => server!.close(r)); server = null; });

describe('phase3 helpers + settings safety', () => {
  it('sellable, backoff, mask, https-only url', () => {
    expect(sellableQty(10, 2)).toBe(8);
    expect(sellableQty(2, 2)).toBe(0);
    expect(sellableQty(1, 2)).toBe(0);
    expect(backoffMs(1)).toBe(1000); expect(backoffMs(3)).toBe(4000);
    expect(maskApiKey(KEY)).not.toContain('secret');
    expect(normalizeBaseUrl('https://pazelsalamati.ir/')).toBe('https://pazelsalamati.ir');
    expect(() => normalizeBaseUrl('http://pazelsalamati.ir')).toThrow('HTTPS');
    expect(normalizeBaseUrl('http://127.0.0.1:9999/')).toBe('http://127.0.0.1:9999');
  });
  it('api key stored but never returned, listed, or audited in plain text', async () => {
    await startMock();
    expect(s.getSyncSettings().state).toBe('disabled');
    const st = enable();
    expect(st.hasApiKey).toBe(true);
    expect(JSON.stringify(st)).not.toContain(KEY);
    expect(s.getSetting('sync_api_key')).toBe('');
    expect(JSON.stringify(s.listSettings())).not.toContain(KEY);
    expect(JSON.stringify(s.listAuditLog(50))).not.toContain(KEY);
    expect(st.apiKeyMasked.endsWith('1234')).toBe(true);
    // ذخیرهٔ دوباره بدون کلید، کلید قبلی را نگه می‌دارد
    s.saveSyncSettings({ enabled: true, baseUrl });
    expect(s.getSyncSettings().hasApiKey).toBe(true);
  });
  it('test connection ok with right key, 401 with wrong key', async () => {
    await startMock(); enable();
    expect((await s.testSyncConnection()).ok).toBe(true);
    await expect(s.testSyncConnection({ baseUrl, apiKey: 'wrong' })).rejects.toThrow('کلید اشتباه');
  });
});

describe('phase3 push', () => {
  it('pushes stock with sellable qty, no site price; acked only after 2xx; state uptodate', async () => {
    await startMock(); const p = seedStock(10, 2); enable();
    const r: any = await s.syncNow({ sleepFn: noSleep });
    expect(r.ok).toBe(true);
    expect(r.pushed).toBeGreaterThan(0);
    const ev = received.flatMap(b => b.events).find((e: any) => e.type === 'stock_changed');
    expect(ev.payload).toMatchObject({ productId: p.id, stockQty: 10, safetyStock: 2, sellableQty: 8, siteInStock: true });
    expect(ev.payload.sitePriceRials).toBeUndefined();
    expect(ev.eventUuid).toBeTruthy(); expect(ev.sequence).toBeGreaterThan(0);
    expect(ev.cutoffSiteSeq).toBe(0);
    expect(s.getSyncSettings()).toMatchObject({ pendingCount: 0, state: 'uptodate' });
    expect(s.listSyncEvents('acked').length).toBe(r.pushed);
  });
  it('sellable is 0 when stock reaches safety stock', async () => {
    await startMock(); const p = seedStock(10, 2); enable();
    s.postSale({ lines: [{ productId: p.id, qty: 8 }], payments: [{ method: 'cash', amountRials: 8000 }] });
    await s.syncNow({ sleepFn: noSleep });
    const evs = received.flatMap(b => b.events).filter((e: any) => e.type === 'stock_changed');
    expect(evs[evs.length - 1].payload).toMatchObject({ stockQty: 2, sellableQty: 0, siteInStock: false });
  });
  it('site price goes only via approved price_changed event', async () => {
    await startMock(); const p = seedStock(5, 1); enable();
    await s.syncNow({ sleepFn: noSleep });
    received = [];
    const cur = s.getProduct(p.id);
    s.updateProduct(p.id, { name: cur.name, barcode: cur.barcode, unit: 'count', storePriceRials: 1000, sitePriceRials: 1500, safetyStock: 1 });
    await s.syncNow({ sleepFn: noSleep });
    const ev = received.flatMap(b => b.events).find((e: any) => e.type === 'price_changed');
    expect(ev.payload).toMatchObject({ sitePriceRials: 1500, previousSitePriceRials: 1200, approved: true });
  });
  it('retries with backoff and resend of same uuid has no double effect', async () => {
    await startMock(); seedStock(5, 1); enable();
    applyThenFailTimes = 1; // سرور اعمال می‌کند ولی پاسخ 500 می‌دهد؛ ارسال دوباره duplicate می‌شود
    const delays: number[] = [];
    const r: any = await s.syncNow({ sleepFn: async ms => { delays.push(ms); }, baseDelayMs: 10 });
    expect(r.ok).toBe(true);
    expect(delays).toEqual([10]);
    expect(received.length).toBe(2);
    expect(received[0].events[0].eventUuid).toBe(received[1].events[0].eventUuid);
    expect(appliedUuids.size).toBe(received[0].events.length);
    expect(s.getSyncSettings().pendingCount).toBe(0);
  });
  it('shows Persian message instead of Internal server error', async () => {
    await startMock(); seedStock(5, 1); enable(); failEventsTimes = 1;
    const r: any = await s.syncNow({ sleepFn: noSleep, maxAttempts: 1 });
    expect(r.ok).toBe(false);
    expect(r.error).toContain('خطای داخلی سایت');
    expect(JSON.stringify(s.listSyncEvents())).not.toContain('Internal server error');
  });
  it('offline keeps the queue; later sync drains it', async () => {
    await startMock(); seedStock(5, 1);
    s.saveSyncSettings({ enabled: true, baseUrl: 'http://127.0.0.1:1', apiKey: KEY });
    const r: any = await s.syncNow({ sleepFn: noSleep, maxAttempts: 2, baseDelayMs: 1 });
    expect(r.ok).toBe(false);
    expect(s.getSyncSettings().state).toBe('offline');
    expect(s.getSyncSettings().pendingCount).toBeGreaterThan(0);
    enable();
    const r2: any = await s.syncNow({ sleepFn: noSleep });
    expect(r2.ok).toBe(true);
    expect(s.getSyncSettings()).toMatchObject({ pendingCount: 0, state: 'uptodate' });
  });
});

describe('phase3 pull + conversion', () => {
  const order = (pid: number, over: any = {}) => ({
    siteOrderId: 'ORD-1', eventId: 'ev-1', siteSeq: 5, version: 1, status: 'paid', paymentStatus: 'paid',
    customer: { name: 'مشتری سایت', phone: '09120000000', address: 'مشهد' },
    items: [{ lineId: '1', accountingProductId: pid, barcode: '111', name: 'عسل', qty: 2, unitPriceRials: 1200, totalRials: 2400 }],
    shippingRials: 600, discountRials: 0, totalRials: 3000,
    createdAt: '2026-12-18T10:00:00.000Z', ...over,
  });
  it('pull dedupes by site order id, persists cursor, cutoff waits for conversion', async () => {
    await startMock(); const p = seedStock(10, 2); enable();
    ordersByCursor['0'] = { orders: [order(p.id)], nextCursor: '5', hasMore: false };
    const r: any = await s.syncNow({ sleepFn: noSleep });
    expect(r.ok).toBe(true); expect(r.pulled.created).toBe(1);
    expect(s.getSyncSettings().cursor).toBe('5');
    expect(s.listSiteOrders()).toHaveLength(1);
    expect(s.listSiteOrders()[0].effectiveStatus).toBe('pending');
    // نقطهٔ برش قبل از سفارش تبدیل‌نشده می‌ایستد تا سایت آن را کم کند
    expect(s.cutoffSiteSeq()).toBe(4);
    // دریافت دوبارهٔ همان سفارش اثر دوم ندارد
    expect(s.importSiteOrders([order(p.id)])).toMatchObject({ created: 0 });
    expect(s.listSiteOrders()).toHaveLength(1);
    const r2: any = await s.syncNow({ sleepFn: noSleep });
    expect(r2.pulled.created).toBe(0);
    expect(s.getProduct(p.id).stockQty).toBe(10); // هنوز تبدیل نشده، موجودی دست نخورده
  });
  it('conversion deducts stock exactly once, gateway receivable, settled invoice', async () => {
    await startMock(); const p = seedStock(10, 2); enable();
    ordersByCursor['0'] = { orders: [order(p.id)], nextCursor: '5', hasMore: false };
    await s.syncNow({ sleepFn: noSleep });
    const docId = s.convertSiteOrder('ORD-1');
    expect(s.getProduct(p.id).stockQty).toBe(8);
    const doc = s.getDocument(docId);
    expect(doc.site_order_id).toBe('ORD-1');
    expect(doc.total_rials).toBe(3000);
    expect(s.invoiceBalance(docId).balanceRials).toBe(0);
    const trial = Object.fromEntries(s.trialBalance().map(t => [t.code, t.balance]));
    expect(trial['1050']).toBe(3000); // مطالبات از درگاه، نه بدهی مشتری
    expect(trial['1030'] ?? 0).toBe(0);
    expect(s.cutoffSiteSeq()).toBe(5); // بعد از تبدیل، نقطهٔ برش از سفارش رد می‌شود
    // تبدیل دوباره: همان سند، بدون کسر دوم
    expect(s.convertSiteOrder('ORD-1')).toBe(docId);
    expect(s.getProduct(p.id).stockQty).toBe(8);
    expect(s.listSiteOrders()[0].effectiveStatus).toBe('converted');
    // رویداد موجودی تازه برای سایت صف شده است
    expect(s.listSyncEvents('pending').some((e: any) => e.event_type === 'stock_changed')).toBe(true);
  });
  it('unpaid order cannot convert; shortage goes to needs-decision; manager can force', async () => {
    await startMock(); const p = seedStock(3, 0); enable();
    s.importSiteOrders([order(p.id, { siteOrderId: 'ORD-U', siteSeq: 6, paymentStatus: 'unpaid', status: 'pending' })]);
    expect(() => s.convertSiteOrder('ORD-U')).toThrow('پرداخت نشده');
    s.importSiteOrders([order(p.id, {
      siteOrderId: 'ORD-S', siteSeq: 7,
      items: [{ lineId: '1', accountingProductId: p.id, name: 'عسل', qty: 9, unitPriceRials: 1200, totalRials: 10800 }],
      shippingRials: 0, totalRials: 10800,
    })]);
    const listed = s.listSiteOrders().find((o: any) => o.site_order_id === 'ORD-S');
    expect(listed.effectiveStatus).toBe('needs_decision');
    expect(listed.shortage[0]).toMatchObject({ needQty: 9, stockQty: 3 });
    expect(() => s.convertSiteOrder('ORD-S')).toThrow('موجودی کافی');
    expect(s.getProduct(p.id).stockQty).toBe(3); // بی‌صدا منفی نشد
    const docId = s.convertSiteOrder('ORD-S', { allowShortage: true });
    expect(docId).toBeGreaterThan(0);
    expect(s.getProduct(p.id).stockQty).toBe(-6);
  });
  it('unknown product needs mapping; cancelled-after-conversion needs decision, no auto reversal', async () => {
    await startMock(); const p = seedStock(10, 2); enable();
    s.importSiteOrders([order(9999, { siteOrderId: 'ORD-X', siteSeq: 8,
      items: [{ lineId: '9', barcode: 'nope', name: 'ناشناخته', qty: 1, unitPriceRials: 1200, totalRials: 1200 }],
      shippingRials: 0, totalRials: 1200 })]);
    expect(s.listSiteOrders()[0].unknownProduct).toBe(true);
    expect(() => s.convertSiteOrder('ORD-X')).toThrow('پیدا نشد');
    const docId = s.convertSiteOrder('ORD-X', { mappings: { '9': p.id } });
    expect(s.getProduct(p.id).stockQty).toBe(9);
    s.importSiteOrders([order(p.id, { siteOrderId: 'ORD-X', siteSeq: 9, version: 2, status: 'cancelled', paymentStatus: 'refunded' })]);
    const listed = s.listSiteOrders()[0];
    expect(listed.effectiveStatus).toBe('needs_decision');
    expect(listed.document_id).toBe(docId);
    expect(s.getProduct(p.id).stockQty).toBe(9); // برگشت خودکار انجام نشد
  });
  it('dashboard/startup surface pending site orders', async () => {
    await startMock(); const p = seedStock(10, 2); enable();
    s.importSiteOrders([order(p.id)]);
    expect(s.dashboardCards().siteOrders).toHaveLength(1);
    expect(s.startupReminders().siteOrders).toHaveLength(1);
    expect(s.getSyncSettings().pendingOrdersCount).toBe(1);
  });
});

describe('phase3 UI + contract guards', () => {
  const read = (f: string) => readFileSync(join(process.cwd(), f), 'utf8');
  it('settings UI, orders panel, real sync states in topbar', () => {
    const page = read('src/renderer/pages/SiteSync.tsx');
    for (const t of ['تست اتصال', 'همگام‌سازی الان', 'کلید API', 'سفارش‌های سایت', 'نیازمند تصمیم', 'type="password"'])
      expect(page).toContain(t);
    const app = read('src/renderer/App.tsx');
    expect(app).toContain('sync-dot');
    expect(app).toContain('getSyncStatus');
    expect(app).not.toContain('همگام‌سازی سایت هنوز فعال نیست');
    const css = read('src/renderer/styles.css');
    for (const t of ['sync-disabled', 'sync-offline', 'sync-syncing', 'sync-uptodate', 'sync-error'])
      expect(css).toContain(t);
    const shared = read('src/shared/siteSync.ts');
    for (const t of ['غیرفعال', 'آفلاین', 'در حال همگام‌سازی', 'به‌روز', 'خطا']) expect(shared).toContain(t);
  });
  it('contract doc documents endpoints, auth, idempotency, cutoff', () => {
    const doc = read('docs/site-sync-contract.md');
    for (const t of ['/api/accounting-sync/ping', '/api/accounting-sync/events', '/api/accounting-sync/orders',
      'X-Api-Key', 'eventUuid', 'cutoffSiteSeq', 'sellableQty', 'price_changed', 'pending-approval'])
      expect(doc).toContain(t);
  });
});
