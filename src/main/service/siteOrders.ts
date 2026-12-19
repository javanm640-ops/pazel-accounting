import type { Db } from '../db';
import { COST_SCALE, assertInt, lineAmountRials, scaledCostPerQty } from '../../shared/format';
import type { ChequeInput, DocLineInput, PartyInput, PaymentInput, Product, ProductInput, PurchaseInput, ReturnInput, SaleInput } from '../../shared/types';
import { createHash, randomUUID } from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { decryptBackup, encryptBackup, hashPassword, verifyPassword } from '../backupCrypto';
import { backupInfo, ensureDailyBackup, eventBackup } from '../dataSafety';
import { ACTION_FA, MODULE_FA, PERMISSION_ACTIONS, PERMISSION_MODULES, SENSITIVE_FA, SENSITIVE_PERMISSIONS, hasPerm, legacyRoleKey, permKey, type GuardedAction, type PermissionAction, type PermissionModule, type Role, type SensitivePermission } from '../../shared/auth';
import { dueAlarms, overdueCount, snoozeUntilMs, sortNotes } from '../../shared/reminders';
import { backoffMs, catalogUnitKind, isSecretSetting, maskApiKey, normalizeBaseUrl, normalizeCatalogName, sellableQty, siteStockToLocalQty, tomanToRials, SYNC_STATE_FA, type CatalogImportResult, type SyncState } from '../../shared/siteSync';
import { normalizeSiteDiscounts, normalizeSiteReturns, normalizeSiteSettlements } from '../../shared/siteSection';

import { allocateMoney, today, ServiceCore, type JLine, type SyncFetch, type SyncFetchResponse, type SyncRunOptions } from './core';
import { PARTY_COLS } from './partyCols';

/** سفارش‌های سایت، ارسال و کد رهگیری، مرجوعی، تخفیف و تسویهٔ زرین‌پال. */
export function SiteOrdersMixin(Base: typeof ServiceCore): any {
  return class extends Base {
    // روش‌های حوزه‌های دیگر روی همین نمونه‌اند؛ تایپ دقیق در هسته است.
    [key: string]: any;
  resolveSiteProduct(item: any): number | null {
    const pid = Number(item.accountingProductId ?? item.productId ?? 0);
    if (pid && this.one('SELECT id FROM products WHERE id=? AND active=1', pid)) return pid;
    const siteProductId = String(item.siteProductId ?? '').trim();
    if (siteProductId) {
      const bySite = this.one('SELECT id FROM products WHERE site_product_id=? AND active=1', siteProductId);
      if (bySite) return Number(bySite.id);
    }
    const barcode = String(item.barcode ?? '').trim();
    if (barcode) {
      const byBarcode = this.one('SELECT product_id FROM product_barcodes WHERE barcode=?', barcode)
        ?? this.one('SELECT id product_id FROM products WHERE barcode=?', barcode);
      if (byBarcode) return Number(byBarcode.product_id);
    }
    return null;
  }
  /** وارد کردن سفارش‌های سایت؛ تکراری با همان siteOrderId اثر دوم ندارد. */
  importSiteOrders(orders: any[]): { created: number; updated: number; skipped: number } {
    let created = 0, updated = 0, skipped = 0;
    this.tx(() => {
      for (const o of orders ?? []) {
        const siteOrderId = String(o.siteOrderId ?? o.id ?? '').trim();
        if (!siteOrderId) { skipped++; continue; }
        const version = Math.max(1, Math.trunc(Number(o.version ?? o.siteVersion ?? 1)) || 1);
        const existing = this.one('SELECT * FROM site_orders WHERE site_order_id=?', siteOrderId);
        if (existing && version < existing.site_version) { skipped++; continue; }
        const items = Array.isArray(o.items) ? o.items : (Array.isArray(o.lines) ? o.lines : []);
        const customer = o.customer ?? {};
        const phone = String(customer.phone ?? customer.mobile ?? o.customerPhone ?? '').replace(/[۰-۹]/g, (d: string) => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(d))).replace(/[\s-]/g, '') || null;
        const shipping = Math.trunc(Number(o.shippingRials ?? 0)) || 0;
        const discount = Math.trunc(Number(o.discountRials ?? 0)) || 0;
        const linesTotal = items.reduce((sum: number, it: any) =>
          sum + (Math.trunc(Number(it.totalRials ?? 0)) || Math.trunc(Number(it.qty ?? 0)) * Math.trunc(Number(it.unitPriceRials ?? 0))), 0);
        const total = Math.trunc(Number(o.totalRials ?? o.total ?? (linesTotal + shipping - discount))) || 0;
        const orderStatus = String(o.status ?? o.orderStatus ?? 'pending');
        const paymentStatus = String(o.paymentStatus ?? (o.paid ? 'paid' : 'unpaid'));
        const cancelled = ['cancelled', 'canceled', 'refunded', 'returned'].includes(orderStatus.toLowerCase());
        const fields = [o.eventId ?? o.siteEventId ?? null,
          o.siteSeq === undefined && o.seq === undefined ? null : Math.trunc(Number(o.siteSeq ?? o.seq)),
          version, orderStatus, paymentStatus,
          String(customer.name ?? o.customerName ?? '').trim() || null, phone,
          String(customer.address ?? o.customerAddress ?? '').trim() || null,
          total, shipping, discount, JSON.stringify(o), o.note ?? null,
          o.createdAt ?? null, o.updatedAt ?? null];
        if (existing?.status === 'converted') {
          // سند فروش ساخته شده؛ تغییر سایت فقط نمایشی است و موجودی دوباره دست نمی‌خورد.
          this.db.prepare(`UPDATE site_orders SET site_version=?, order_status=?, payment_status=?, payload_json=?,
            site_updated_at=?, status=?, decision_reason=? WHERE id=?`)
            .run(version, orderStatus, paymentStatus, JSON.stringify(o), o.updatedAt ?? null,
              cancelled ? 'needs_decision' : existing.status,
              cancelled ? 'سفارش تبدیل‌شده در سایت لغو/مرجوع شده؛ برگشت از فروش یا سند برگشتی با تصمیم مدیر لازم است' : existing.decision_reason,
              existing.id);
          updated++; continue;
        }
        let orderId: number;
        if (existing) {
          orderId = existing.id;
          this.db.prepare(`UPDATE site_orders SET site_event_id=COALESCE(?,site_event_id), site_seq=COALESCE(?,site_seq),
            site_version=?, order_status=?, payment_status=?, customer_name=?, customer_phone=?, customer_address=?,
            total_rials=?, shipping_rials=?, discount_rials=?, payload_json=?, note=?, site_created_at=?, site_updated_at=?,
            status=? WHERE id=?`)
            .run(...fields, cancelled ? 'cancelled' : (existing.status === 'dismissed' ? 'dismissed' : 'pending'), orderId);
          this.db.prepare('DELETE FROM site_order_lines WHERE site_order_id=?').run(orderId);
          updated++;
        } else {
          orderId = this.run(`INSERT INTO site_orders(site_order_id,site_event_id,site_seq,site_version,order_status,payment_status,
            customer_name,customer_phone,customer_address,total_rials,shipping_rials,discount_rials,payload_json,note,
            site_created_at,site_updated_at,status) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
            siteOrderId, ...fields, cancelled ? 'cancelled' : 'pending');
          created++;
          this.audit(this.actor(), 'create', 'site_order', orderId, 'site_order_id', null, siteOrderId);
        }
        if (phone) {
          const cust = this.one('SELECT id FROM customers WHERE mobile=? OR phone=? ORDER BY id LIMIT 1', phone, phone);
          if (cust) this.db.prepare('UPDATE site_orders SET customer_id=? WHERE id=?').run(cust.id, orderId);
        }
        items.forEach((it: any, idx: number) => {
          const qty = Math.trunc(Number(it.qty ?? it.quantity ?? 0));
          if (qty <= 0) return;
          const unitPrice = Math.trunc(Number(it.unitPriceRials ?? it.priceRials ?? 0)) || 0;
          this.run(`INSERT OR IGNORE INTO site_order_lines(site_order_id,site_line_id,product_id,site_product_id,barcode,name,qty,unit_price_rials,total_rials)
            VALUES (?,?,?,?,?,?,?,?,?)`, orderId, String(it.lineId ?? it.id ?? idx + 1),
            this.resolveSiteProduct(it), it.siteProductId === undefined ? null : String(it.siteProductId),
            it.barcode ?? null, it.name ?? null, qty, unitPrice,
            Math.trunc(Number(it.totalRials ?? 0)) || qty * unitPrice);
        });
      }
    });
    return { created, updated, skipped };
  }
  async pullSiteOrders(cfg: { baseUrl: string; apiKey: string }, opts: SyncRunOptions):
    Promise<{ created: number; updated: number; skipped: number }> {
    const totals = { created: 0, updated: 0, skipped: 0 };
    for (let page = 0; page < 50; page++) {
      const cursor = this.rawSetting('sync_cursor', '0');
      const data = await this.syncRequest(cfg,
        `/api/accounting-sync/orders?cursor=${encodeURIComponent(cursor)}&limit=100`, {}, opts.fetchFn);
      const orders = Array.isArray(data.orders) ? data.orders : (Array.isArray(data.events) ? data.events : []);
      const r = this.importSiteOrders(orders);
      totals.created += r.created; totals.updated += r.updated; totals.skipped += r.skipped;
      const next = data.nextCursor === undefined || data.nextCursor === null ? cursor : String(data.nextCursor);
      // نشانگر فقط بعد از وارد شدن موفق همین صفحه جلو می‌رود.
      if (next !== cursor) this.writeSetting('sync_cursor', next);
      if (!data.hasMore || !orders.length) break;
    }
    return totals;
  }
  /**
   * همگام‌سازی کامل: اول ارسال صف (با نقطهٔ برش فعلی)، بعد دریافت سفارش‌ها.
   * خطای شبکه صف را نگه می‌دارد و با backoff دوباره تلاش می‌شود؛ رویداد فقط با تأیید 2xx سایت ack می‌شود.
   */
  async syncNow(opts: SyncRunOptions = {}) {
    if (!opts.auto) this.requirePerm('settings', 'edit');
    if (this.syncing) return { ok: false, alreadyRunning: true, ...this.getSyncSettings() };
    if (this.rawSetting('sync_enabled', '0') !== '1') throw new Error('همگام‌سازی سایت غیرفعال است؛ اول در تنظیمات فعالش کنید');
    const cfg = this.syncConfig();
    const sleep = opts.sleepFn ?? ((ms: number) => new Promise<void>(r => setTimeout(r, ms)));
    const maxAttempts = Math.max(1, opts.maxAttempts ?? 3);
    this.syncing = true;
    try {
      let lastError: any = null;
      for (let attempt = 1; attempt <= maxAttempts; attempt++) {
        try {
          const pushed = await this.pushSyncEvents(cfg, opts);
          const pulled = await this.pullSiteOrders(cfg, opts);
          this.writeSetting('sync_last_at', new Date().toISOString());
          this.writeSetting('sync_last_status', 'ok');
          this.writeSetting('sync_last_error', '');
          this.writeSetting('sync_last_error_kind', '');
          return { ok: true, pushed, pulled, ...this.getSyncSettings() };
        } catch (e: any) {
          lastError = e;
          // رویدادهای صف برای تلاش بعدی علامت می‌خورند؛ هیچ‌کدام حذف نمی‌شوند.
          for (const r of this.all("SELECT id FROM sync_events WHERE status IN ('pending','sent')"))
            this.markSyncEvent(r.id, 'failed', e.message);
          const retryable = e.kind === 'network' || (e.kind === 'http' && (e.status ?? 500) >= 500);
          if (attempt < maxAttempts && retryable) await sleep(backoffMs(attempt, opts.baseDelayMs ?? 1000));
          else break;
        }
      }
      this.writeSetting('sync_last_at', new Date().toISOString());
      this.writeSetting('sync_last_status', 'error');
      this.writeSetting('sync_last_error', this.sanitizeSyncError(lastError?.message ?? 'همگام‌سازی ناموفق بود'));
      this.writeSetting('sync_last_error_kind', lastError?.kind ?? 'http');
      return { ok: false, error: this.sanitizeSyncError(lastError?.message ?? 'همگام‌سازی ناموفق بود'), ...this.getSyncSettings() };
    } finally { this.syncing = false; }
  }
  /** سفارش‌های سایت با ردیف‌ها و هشدار کسری/کالای ناشناخته برای تصمیم مدیر. */
  listSiteOrders(status?: string, limit = 200) {
    const rows = status
      ? this.all('SELECT * FROM site_orders WHERE status=? ORDER BY COALESCE(site_seq,id) DESC LIMIT ?', status, limit)
      : this.all('SELECT * FROM site_orders ORDER BY COALESCE(site_seq,id) DESC LIMIT ?', limit);
    return rows.map((o: any) => {
      const lines = this.all(`SELECT l.*, p.name product_name, p.unit FROM site_order_lines l
        LEFT JOIN products p ON p.id=l.product_id WHERE l.site_order_id=? ORDER BY l.id`, o.id)
        .map((l: any) => ({ ...l, stockQty: l.product_id ? this.stockOf(l.product_id).qty : null }));
      const paid = ['paid', 'completed', 'success'].includes(String(o.payment_status ?? '').toLowerCase());
      const unknown = lines.some((l: any) => !l.product_id);
      const shortage = lines.filter((l: any) => l.product_id && l.stockQty < l.qty)
        .map((l: any) => ({ productId: l.product_id, name: l.product_name ?? l.name, needQty: l.qty, stockQty: l.stockQty }));
      const effectiveStatus = ['pending', 'needs_decision'].includes(o.status) && paid && (unknown || shortage.length)
        ? 'needs_decision' : o.status;
      // روش ارسال و کد رهگیری داخل payload سایت است؛ دفاعی خوانده می‌شود.
      let payload: any = {};
      try { payload = JSON.parse(o.payload_json || '{}'); } catch { payload = {}; }
      const shippingMethod = payload.shippingMethod ?? payload.shipping?.method
        ?? payload.deliveryMethod ?? payload.shippingType ?? null;
      const trackingCode = payload.trackingCode ?? payload.shipping?.trackingCode
        ?? payload.shippingTrackingCode ?? null;
      return { ...o, payload_json: undefined, lines, paid, unknownProduct: unknown, shortage, effectiveStatus,
        shippingMethod: shippingMethod ? String(shippingMethod) : null,
        trackingCode: trackingCode ? String(trackingCode) : null };
    });
  }
  /**
   * تبدیل سفارش پرداخت‌شدهٔ سایت به سند فروش؛ دقیقاً یک بار.
   * موجودی همین‌جا و فقط همین‌جا کم می‌شود (حرکت انبار سند فروش) و رویداد موجودی
   * تازه با نقطهٔ برشِ شامل این سفارش به سایت می‌رود، پس سایت دوباره کم نمی‌کند.
   */
  convertSiteOrder(siteOrderId: string, opts: { mappings?: Record<string, number>; allowShortage?: boolean; dateIso?: string } = {}): number {
    this.requirePerm('sales', 'finalize');
    try { return this.tx(() => {
      const o = this.one('SELECT * FROM site_orders WHERE site_order_id=?', String(siteOrderId));
      if (!o) throw new Error('سفارش سایت پیدا نشد');
      if (o.status === 'converted' && o.document_id) return o.document_id; // تبدیل دوباره اثر دوم ندارد
      if (o.status === 'cancelled' || o.status === 'dismissed') throw new Error('این سفارش لغو/رد شده و قابل تبدیل نیست');
      const paid = ['paid', 'completed', 'success'].includes(String(o.payment_status ?? '').toLowerCase());
      if (!paid) throw new Error('سفارش سایت هنوز پرداخت نشده؛ تبدیل به فروش ممکن نیست');
      const lines = this.all('SELECT * FROM site_order_lines WHERE site_order_id=? ORDER BY id', o.id);
      if (!lines.length) throw new Error('سفارش سایت ردیف کالا ندارد');
      const saleLines = lines.map((l: any) => {
        const productId = Number(opts.mappings?.[l.site_line_id] ?? l.product_id ?? 0);
        if (!productId || !this.one('SELECT id FROM products WHERE id=? AND active=1', productId))
          throw new Error(`کالای «${l.name ?? l.site_line_id}» در برنامه پیدا نشد؛ اول آن را به یک کالا وصل کنید`);
        return { productId, qty: l.qty, unitPriceRials: l.unit_price_rials };
      });
      const need = new Map<number, number>();
      for (const l of saleLines) need.set(l.productId, (need.get(l.productId) ?? 0) + l.qty);
      const shortages = [...need].filter(([pid, qty]) => this.stockOf(pid).qty < qty);
      if (shortages.length && !opts.allowShortage) {
        this.db.prepare("UPDATE site_orders SET status='needs_decision', decision_reason=? WHERE id=?")
          .run('موجودی کافی نیست؛ کسری باید با تصمیم مدیر حل شود', o.id);
        throw new Error('موجودی کافی برای این سفارش نیست؛ در صف «نیازمند تصمیم» ماند تا مدیر تصمیم بگیرد');
      }
      let customerId = o.customer_id as number | null;
      if (!customerId && o.customer_phone) {
        const cust = this.one('SELECT id FROM customers WHERE mobile=? OR phone=? ORDER BY id LIMIT 1', o.customer_phone, o.customer_phone);
        customerId = cust?.id ?? null;
      }
      if (!customerId) {
        customerId = this.run(`INSERT INTO customers(${PARTY_COLS}) VALUES (${'?,'.repeat(18)}?)`,
          ...this.partyValues({ name: o.customer_name || 'مشتری سایت', mobile: o.customer_phone ?? undefined, address: o.customer_address ?? undefined }));
        this.audit(this.actor(), 'create', 'customer', customerId, 'name', null, o.customer_name || 'مشتری سایت');
      }
      const gross = saleLines.reduce((sum, l) => {
        const p = this.getProduct(l.productId);
        return sum + this.lineQtyAmount(l, p, l.unitPriceRials).gross;
      }, 0);
      const discount = gross + o.shipping_rials - o.total_rials;
      if (discount < 0) throw new Error('مبلغ سفارش سایت با جمع ردیف‌ها نمی‌خواند؛ نیازمند بررسی مدیر است');
      const docId = this.postSaleInner({
        customerId, dateIso: opts.dateIso, lines: saleLines,
        discountAmountRials: discount, shippingRials: o.shipping_rials,
        note: `سفارش سایت ${o.site_order_id}`,
      }, { siteOrderId: o.site_order_id, gatewayPaidRials: o.total_rials });
      this.db.prepare("UPDATE site_orders SET status='converted', document_id=?, customer_id=?, converted_at=?, decision_reason=NULL WHERE id=?")
        .run(docId, customerId, new Date().toISOString(), o.id);
      this.audit(this.actor(), 'convert', 'site_order', o.id, 'document_id', null, docId);
      return docId;
    }); } catch (e: any) {
      // علامت «نیازمند تصمیم» بعد از برگشت تراکنش ثبت می‌شود تا پاک نشود.
      if (String(e?.message ?? '').includes('موجودی کافی برای این سفارش نیست'))
        this.db.prepare("UPDATE site_orders SET status='needs_decision', decision_reason=? WHERE site_order_id=? AND status IN ('pending','needs_decision')")
          .run('موجودی کافی نیست؛ کسری باید با تصمیم مدیر حل شود', String(siteOrderId));
      throw e;
    }
  }
  dismissSiteOrder(siteOrderId: string, reason?: string): void {
    this.requireManager('change_settings');
    const o = this.one('SELECT * FROM site_orders WHERE site_order_id=?', String(siteOrderId));
    if (!o) throw new Error('سفارش سایت پیدا نشد');
    if (o.status === 'converted') throw new Error('سفارش تبدیل‌شده رد نمی‌شود؛ سند برگشتی ثبت کنید');
    this.tx(() => {
      this.db.prepare("UPDATE site_orders SET status='dismissed', decision_reason=? WHERE id=?")
        .run(reason?.trim() || 'با تصمیم مدیر رد شد', o.id);
      this.audit(this.actor(), 'dismiss', 'site_order', o.id, 'status', o.status, 'dismissed');
    });
  }

  // ---------- بخش «سایت»: کارهای روزانهٔ سایت (سفارش/ارسال/مرجوعی/تخفیف/تسویه) ----------
  /** خطای درخواست سایت به فارسی روشن؛ متن فارسی خود سایت حفظ می‌شود. */
  siteApiError(e: any, cfg: { apiKey: string }, whatFa: string): Error {
    if (e?.status === 401 || e?.status === 403)
      return new Error('کلید API سایت اشتباه یا باطل است؛ کلید درست را در تنظیمات همگام‌سازی وارد کنید');
    if (e?.kind === 'network')
      return new Error('اتصال به سایت برقرار نشد؛ اینترنت و نشانی سایت را بررسی کنید');
    const msg = this.sanitizeSyncError(String(e?.message ?? ''), cfg.apiKey);
    if (/[؀-ۿ]/.test(msg)) return new Error(msg);
    return new Error(e?.status ? `${whatFa} ناموفق بود (پاسخ سایت: ${e.status})` : `${whatFa} ناموفق بود`);
  }
  async siteApi(path: string, whatFa: string,
    init: { method?: string; body?: unknown } = {}, opts: SyncRunOptions = {}): Promise<any> {
    const cfg = this.syncConfig();
    try {
      return await this.syncRequest(cfg, path, init, opts.fetchFn);
    } catch (e: any) { throw this.siteApiError(e, cfg, whatFa); }
  }
  /**
   * دریافت سفارش‌های سایت با دکمهٔ دستی؛ همان pull همگام‌سازی است ولی فعال بودن
   * همگام‌سازی خودکار شرط نیست (مثل دریافت کاتالوگ). صف ارسال دست نمی‌خورد.
   */
  async pullSiteOrdersNow(opts: SyncRunOptions = {}) {
    this.requirePerm('sales', 'view');
    const cfg = this.syncConfig();
    let pulled: { created: number; updated: number; skipped: number };
    try {
      pulled = await this.pullSiteOrders(cfg, opts);
    } catch (e: any) { throw this.siteApiError(e, cfg, 'دریافت سفارش‌های سایت'); }
    this.writeSetting('sync_last_at', new Date().toISOString());
    this.writeSetting('sync_last_status', 'ok');
    this.writeSetting('sync_last_error', '');
    this.writeSetting('sync_last_error_kind', '');
    return { ok: true, ...pulled, ...this.getSyncSettings() };
  }
  /**
   * ثبت کد رهگیری ارسال روی سایت و به‌روز کردن نسخهٔ محلی سفارش.
   * اول سایت تأیید می‌کند، بعد payload محلی عوض می‌شود؛ خطای سایت یعنی هیچ تغییری.
   */
  async registerSiteTrackingCode(siteOrderId: string, trackingCode: string, opts: SyncRunOptions = {}) {
    this.requirePerm('sales', 'edit');
    const code = String(trackingCode ?? '').trim();
    if (!code) throw new Error('کد رهگیری را وارد کنید');
    const o = this.one('SELECT * FROM site_orders WHERE site_order_id=?', String(siteOrderId));
    if (!o) throw new Error('سفارش سایت پیدا نشد؛ اول سفارش‌ها را از سایت دریافت کنید');
    const data = await this.siteApi(
      `/api/accounting-sync/orders/${encodeURIComponent(String(siteOrderId))}/shipping`,
      'ثبت کد رهگیری روی سایت', { method: 'POST', body: { trackingCode: code } }, opts);
    const remote = (data && typeof data === 'object') ? (data.order ?? data) : {};
    const newStatus = String(remote.status ?? remote.orderStatus ?? remote.shippingStatus ?? '').trim() || null;
    let payload: any = {};
    try { payload = JSON.parse(o.payload_json || '{}'); } catch { payload = {}; }
    payload.trackingCode = String(remote.trackingCode ?? code);
    if (newStatus) { payload.status = newStatus; payload.shippingStatus = newStatus; }
    if (remote.shippingMethod) payload.shippingMethod = remote.shippingMethod;
    this.tx(() => {
      this.db.prepare('UPDATE site_orders SET payload_json=?, order_status=COALESCE(?,order_status) WHERE id=?')
        .run(JSON.stringify(payload), newStatus, o.id);
      this.audit(this.actor(), 'update', 'site_order', o.id, 'tracking_code', null, payload.trackingCode);
    });
    return this.listSiteOrders().find((x: any) => x.site_order_id === String(siteOrderId)) ?? null;
  }
  /** مرجوعی‌های سایت، زنده از سایت؛ چیزی در برنامه ذخیره نمی‌شود. */
  async listSiteReturns(opts: SyncRunOptions = {}) {
    this.requirePerm('sales', 'view');
    const data = await this.siteApi('/api/accounting-sync/returns', 'دریافت مرجوعی‌های سایت', {}, opts);
    return { ok: true, returns: normalizeSiteReturns(data) };
  }
  /** تخفیف‌های سایت: قیمت خط‌خورده/پازل تایم کالاها، کوپن‌ها و تنظیم پازل تایم. */
  async getSiteDiscounts(opts: SyncRunOptions = {}) {
    this.requirePerm('sales', 'view');
    const data = await this.siteApi('/api/accounting-sync/discounts', 'دریافت تخفیف‌های سایت', {}, opts);
    return { ok: true, ...normalizeSiteDiscounts(data) };
  }
  /**
   * ویرایش قیمت خط‌خورده (تومان؛ null یعنی حذف تخفیف) و نشان پازل تایم یک کالا روی سایت.
   * بعد از تأیید سایت، قیمت خط‌خوردهٔ محلی همان کالا هم به‌روز می‌شود.
   */
  async updateSiteDiscountProduct(
    input: { siteProductId?: string | number; productId?: string | number;
      compareAtPrice?: number | null; isPuzzleTime?: boolean },
    opts: SyncRunOptions = {}) {
    this.requirePerm('products', 'edit');
    const siteProductId = String(input?.siteProductId ?? input?.productId ?? '').trim();
    if (!siteProductId) throw new Error('کالای سایت مشخص نیست');
    let compareAtPrice: number | null = null;
    if (input.compareAtPrice !== null && input.compareAtPrice !== undefined) {
      compareAtPrice = Number(input.compareAtPrice);
      if (!Number.isFinite(compareAtPrice) || compareAtPrice < 0)
        throw new Error('قیمت خط‌خورده باید عددی مثبت به تومان باشد یا خالی بماند');
      compareAtPrice = Math.round(compareAtPrice);
      if (compareAtPrice === 0) compareAtPrice = null;
    }
    const body: Record<string, unknown> = {
      productId: siteProductId, siteProductId, compareAtPrice, compareAtPriceToman: compareAtPrice,
    };
    if (input.isPuzzleTime !== undefined) body.isPuzzleTime = !!input.isPuzzleTime;
    const data = await this.siteApi('/api/accounting-sync/discounts/product',
      'ثبت تخفیف کالا روی سایت', { method: 'POST', body }, opts);
    const local = this.one('SELECT id FROM products WHERE site_product_id=?', siteProductId);
    if (local)
      this.db.prepare('UPDATE products SET site_compare_at_price_rials=? WHERE id=?')
        .run(compareAtPrice === null ? null : compareAtPrice * 10, local.id);
    this.audit(this.actor(), 'update', 'site_discount_product', local?.id ?? null,
      'compare_at_price_toman', null, compareAtPrice === null ? 'حذف' : String(compareAtPrice));
    return { ok: true, siteProductId, compareAtPrice, isPuzzleTime: body.isPuzzleTime ?? null, response: data ?? null };
  }
  /** ساخت/ویرایش کوپن تخفیف سایت؛ id داشته باشد ویرایش است، نداشته باشد ساخت. */
  async saveSiteCoupon(input: {
    id?: string | number | null; code?: string; type?: string; value?: number;
    minOrderAmount?: number | null; maxDiscount?: number | null;
    usageLimit?: number | null; expiresAt?: string | null; isActive?: boolean;
  }, opts: SyncRunOptions = {}) {
    this.requirePerm('sales', 'edit');
    const code = String(input?.code ?? '').trim();
    if (!code) throw new Error('کد کوپن را وارد کنید');
    const type = ['percent', 'percentage'].includes(String(input.type ?? '').toLowerCase()) ? 'percent' : 'fixed';
    const value = Number(input.value);
    if (!Number.isFinite(value) || value <= 0)
      throw new Error(type === 'percent' ? 'درصد تخفیف کوپن را وارد کنید' : 'مبلغ تخفیف کوپن را به تومان وارد کنید');
    if (type === 'percent' && value > 100) throw new Error('درصد تخفیف کوپن نمی‌تواند از ۱۰۰ بیشتر باشد');
    const optNum = (v: unknown): number | null => {
      const n = Number(v);
      return v === null || v === undefined || v === '' || !Number.isFinite(n) || n <= 0 ? null : Math.round(n);
    };
    const body: Record<string, unknown> = {
      code, type, discountType: type === 'percent' ? 'PERCENT' : 'FIXED', value: Math.round(value),
      minOrderAmount: optNum(input.minOrderAmount),
      maxDiscount: type === 'percent' ? optNum(input.maxDiscount) : null,
      maxDiscountAmount: type === 'percent' ? optNum(input.maxDiscount) : null,
      usageLimit: optNum(input.usageLimit),
      expiresAt: String(input.expiresAt ?? '').trim() || null,
      isActive: input.isActive === undefined ? true : !!input.isActive,
    };
    if (input.id !== null && input.id !== undefined && String(input.id).trim() !== '')
      body.id = /^\d+$/.test(String(input.id).trim()) ? Number(input.id) : String(input.id).trim();
    const data = await this.siteApi('/api/accounting-sync/discounts/coupon',
      'ثبت کوپن روی سایت', { method: 'POST', body }, opts);
    this.audit(this.actor(), body.id ? 'update' : 'create', 'site_coupon', null, 'code', null, code);
    return { ok: true, coupon: body, response: data ?? null };
  }
  /** تنظیم حالت و دسته‌های پازل تایم سایت. */
  async updateSitePuzzleTime(
    input: { mode?: string; categoryIds?: (string | number)[] }, opts: SyncRunOptions = {}) {
    this.requirePerm('sales', 'edit');
    const mode = String(input?.mode ?? '').trim();
    if (!mode) throw new Error('حالت پازل تایم مشخص نیست');
    const categoryIds = [...new Set((input.categoryIds ?? [])
      .map(x => String(x).trim()).filter(Boolean))];
    const siteMode = mode === 'selected-categories' ? 'selected' : mode;
    const body = { mode: siteMode, categoryIds, categories: categoryIds };
    const data = await this.siteApi('/api/accounting-sync/discounts/puzzle-time',
      'ثبت تنظیم پازل تایم روی سایت', { method: 'POST', body }, opts);
    this.audit(this.actor(), 'update', 'site_puzzle_time', null, 'mode', null,
      `${mode} (${categoryIds.length} دسته)`);
    return { ok: true, mode, categoryIds, response: data ?? null };
  }
  /** تسویه‌های زرین‌پال از سایت با جمع مبلغ/کارمزد/خالص؛ فقط نمایش و تطبیق. */
  async listSiteSettlements(opts: SyncRunOptions = {}) {
    this.requirePerm('accounting', 'view');
    const data = await this.siteApi('/api/accounting-sync/settlements', 'دریافت تسویه‌های زرین‌پال', {}, opts);
    return { ok: true, ...normalizeSiteSettlements(data) };
  }

  };
}
