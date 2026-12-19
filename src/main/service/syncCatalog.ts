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

/** همگام‌سازی کاتالوگ سایت: صف رویداد، دریافت دسته/کالا/عکس/موجودی از سایت. */
export function SyncCatalogMixin(Base: typeof ServiceCore): any {
  return class extends Base {
    // روش‌های حوزه‌های دیگر روی همین نمونه‌اند؛ تایپ دقیق در هسته است.
    [key: string]: any;
  queueSyncEvent(eventType: string, entityType: string, entityId: number | null, payload: Record<string, unknown> = {}, uuid?: string): number {
    const id = uuid ?? randomUUID();
    this.db.prepare(`INSERT OR IGNORE INTO sync_events(event_uuid,event_type,entity_type,entity_id,payload_json) VALUES (?,?,?,?,?)`)
      .run(id, eventType, entityType, entityId, JSON.stringify(payload));
    return Number(this.one('SELECT id FROM sync_events WHERE event_uuid=?', id).id);
  }
  /** موجودی اطمینان مؤثر: مقدار خود کالا، وگرنه پیش‌فرض سراسری (وزنی: کیلو ← گرم). */
  safetyFor(p: { safetyStock?: number; unit: string }): number {
    return p.safetyStock || Number(this.rawSetting('safety_stock_default', '2')) * (p.unit === 'weight' ? 1000 : 1);
  }
  queueStockSync(productIds: number[], documentId: number | null): void {
    for (const pid of [...new Set(productIds)]) {
      const prod = this.getProduct(pid);
      const safety = this.safetyFor(prod);
      const sellable = sellableQty(prod.stockQty, safety);
      // قیمت سایت عمداً در رویداد موجودی نیست؛ فقط رویداد price_changedِ تأییدشده قیمت می‌فرستد.
      this.queueSyncEvent('stock_changed', 'product', pid, {
        productId: pid, siteProductId: prod.siteProductId ?? null, barcode: prod.barcode, unit: prod.unit, documentId,
        stockQty: prod.stockQty, safetyStock: safety,
        sellableQty: sellable, siteAvailableQty: sellable, siteInStock: sellable > 0,
      });
    }
  }
  listSyncEvents(status?: string, limit = 300) {
    const rows = status ? this.all('SELECT * FROM sync_events WHERE status=? ORDER BY id LIMIT ?', status, limit)
      : this.all('SELECT * FROM sync_events ORDER BY id DESC LIMIT ?', limit);
    return rows.map((r: any) => ({ ...r, last_error: r.last_error ? this.sanitizeSyncError(r.last_error) : r.last_error }));
  }
  markSyncEvent(id: number, outcome: 'sent' | 'acked' | 'failed', error?: string): void {
    const now = new Date().toISOString();
    if (outcome === 'sent') this.db.prepare("UPDATE sync_events SET status='sent', attempts=attempts+1, sent_at=?, last_error=NULL WHERE id=? AND status IN ('pending','failed')").run(now, id);
    else if (outcome === 'acked') this.db.prepare("UPDATE sync_events SET status='acked', acked_at=?, sent_at=COALESCE(sent_at,?), last_error=NULL, next_retry_at=NULL WHERE id=? AND status<>'acked'").run(now, now, id);
    else {
      const attempts = Number(this.one('SELECT attempts FROM sync_events WHERE id=?', id)?.attempts ?? 0) + 1;
      const nextRetry = new Date(Date.now() + backoffMs(attempts)).toISOString();
      this.db.prepare("UPDATE sync_events SET status='failed', attempts=?, last_error=?, next_retry_at=? WHERE id=? AND status<>'acked'")
        .run(attempts, this.sanitizeSyncError(error ?? 'ارسال ناموفق'), nextRetry, id);
    }
  }
  /** خطای همگام‌سازی بدون کلید API ذخیره/نمایش داده می‌شود، حتی اگر سرور آن را برگرداند. */
  sanitizeSyncError(msg: string, extraKey?: string): string {
    let out = String(msg ?? '').trim();
    for (const key of [this.syncApiKey(), extraKey ?? ''])
      if (key) out = out.split(key).join('•••');
    if (/internal server error/i.test(out)) return 'خطای داخلی سایت؛ رویداد در صف می‌ماند و دوباره ارسال می‌شود';
    if (/^cannot (get|post|put|delete|patch) /i.test(out)) return 'این بخش همگام‌سازی هنوز روی سایت فعال نشده است؛ بقیهٔ کارها سالم‌اند';
    if (/unauthorized|forbidden|invalid api key/i.test(out)) return 'کلید اتصال سایت اشتباه یا باطل است؛ کلید درست را وارد کنید';
    if (/bad request|validation/i.test(out)) return 'سایت دادهٔ ارسالی را نپذیرفت؛ رویداد در صف می‌ماند';
    if (out && !/[؀-ۿ]/.test(out)) return 'همگام‌سازی با سایت ناموفق بود؛ رویداد در صف می‌ماند و دوباره ارسال می‌شود';
    return out.slice(0, 500);
  }
  /** خروجی موجودی قابل فروش سایت با موجودی اطمینان (برای بررسی دستی؛ ارسال واقعی با صف رویداد است). */
  siteStockExport() {
    return this.listProducts().map((p: any) => {
      const safety = this.safetyFor(p);
      const sellable = sellableQty(p.stockQty, safety);
      return { productId: p.id, name: p.name, barcode: p.barcode, unit: p.unit, stockQty: p.stockQty,
        safetyStock: safety, sellableQty: sellable, siteAvailableQty: sellable, siteInStock: sellable > 0,
        sitePriceRials: p.sitePriceRials };
    });
  }

  // ---------- فاز ۳: همگام‌سازی سایت (کلاینت؛ قرارداد در docs/site-sync-contract.md) ----------
  syncPendingCount(): number {
    return Number(this.one("SELECT COUNT(*) n FROM sync_events WHERE status IN ('pending','failed','sent')").n);
  }
  syncState(): SyncState {
    if (this.rawSetting('sync_enabled', '0') !== '1') return 'disabled';
    if (this.syncing) return 'syncing';
    const lastStatus = this.rawSetting('sync_last_status');
    if (lastStatus === 'error')
      return this.rawSetting('sync_last_error_kind') === 'network' ? 'offline' : 'error';
    if (lastStatus === 'ok' && this.syncPendingCount() === 0) return 'uptodate';
    if (this.syncPendingCount() > 0) return 'offline'; // در صف است و هنوز تأیید نگرفته
    return 'uptodate';
  }
  /** تنظیمات و وضعیت همگام‌سازی برای رابط؛ کلید API فقط ماسک‌شده برمی‌گردد. */
  getSyncSettings() {
    const state = this.syncState();
    const key = this.syncApiKey();
    let lastCatalogSyncResult: CatalogImportResult | null = null;
    try { lastCatalogSyncResult = JSON.parse(this.rawSetting('sync_catalog_last_result') || 'null'); } catch { lastCatalogSyncResult = null; }
    return {
      enabled: this.rawSetting('sync_enabled', '0') === '1',
      baseUrl: this.rawSetting('sync_base_url'),
      hasApiKey: !!key, apiKeyMasked: maskApiKey(key),
      // کلید رمزشده روی این کامپیوتر/کاربر ویندوز باز نشد (مثلاً بعد از انتقال دیتابیس): باید دوباره وارد شود.
      apiKeyUnreadable: this.syncApiKeyUnreadable(),
      state, stateFa: SYNC_STATE_FA[state],
      lastSyncAt: this.rawSetting('sync_last_at') || null,
      lastSyncStatus: this.rawSetting('sync_last_status') || null,
      lastError: this.rawSetting('sync_last_error') ? this.sanitizeSyncError(this.rawSetting('sync_last_error')) : null,
      pendingCount: this.syncPendingCount(),
      failedCount: Number(this.one("SELECT COUNT(*) n FROM sync_events WHERE status='failed'").n),
      ackedCount: Number(this.one("SELECT COUNT(*) n FROM sync_events WHERE status='acked'").n),
      cursor: this.rawSetting('sync_cursor', '0'),
      cutoffSiteSeq: this.cutoffSiteSeq(),
      pendingOrdersCount: Number(this.one("SELECT COUNT(*) n FROM site_orders WHERE status IN ('pending','needs_decision')").n),
      lastCatalogSyncAt: this.rawSetting('sync_catalog_last_at') || null,
      lastCatalogSyncResult,
    };
  }
  getSyncStatus() { return this.getSyncSettings(); }
  saveSyncSettings(input: { enabled?: boolean; baseUrl?: string; apiKey?: string; clearApiKey?: boolean }) {
    this.requireManager('change_settings');
    const baseUrl = input.baseUrl === undefined ? this.rawSetting('sync_base_url') : normalizeBaseUrl(input.baseUrl);
    const enabled = input.enabled === undefined ? this.rawSetting('sync_enabled', '0') === '1' : !!input.enabled;
    if (enabled && !baseUrl) throw new Error('برای فعال کردن همگام‌سازی، نشانی API سایت را وارد کنید');
    const newKey = input.clearApiKey ? '' : (input.apiKey?.trim() ? input.apiKey.trim() : this.syncApiKey());
    if (enabled && !newKey) throw new Error('برای فعال کردن همگام‌سازی، کلید API را وارد کنید');
    this.tx(() => {
      this.writeSetting('sync_enabled', enabled ? '1' : '0');
      this.writeSetting('sync_base_url', baseUrl);
      if (input.clearApiKey || input.apiKey?.trim()) {
        const old = this.syncApiKey();
        this.storeSyncApiKey(newKey);
        this.audit(this.actor(), 'update', 'settings', null, 'sync_api_key', maskApiKey(old), maskApiKey(newKey));
      }
      this.audit(this.actor(), 'update', 'settings', null, 'sync_enabled', null, enabled ? '1' : '0');
      this.audit(this.actor(), 'update', 'settings', null, 'sync_base_url', null, baseUrl);
    });
    return this.getSyncSettings();
  }
  syncConfig(override?: { baseUrl?: string; apiKey?: string }): { baseUrl: string; apiKey: string } {
    const baseUrl = override?.baseUrl?.trim() ? normalizeBaseUrl(override.baseUrl) : this.rawSetting('sync_base_url');
    const apiKey = override?.apiKey?.trim() ? override.apiKey.trim() : this.syncApiKey();
    if (!baseUrl) throw new Error('نشانی API سایت تنظیم نشده است؛ اول آن را در تنظیمات همگام‌سازی وارد کنید');
    if (!apiKey && this.syncApiKeyUnreadable())
      throw new Error('کلید اتصال سایت روی این کامپیوتر قابل خواندن نیست (دیتابیس از کامپیوتر یا کاربر ویندوز دیگری آمده)؛ کلید را دوباره در تنظیمات همگام‌سازی وارد کنید');
    if (!apiKey) throw new Error('کلید API سایت تنظیم نشده است؛ اول آن را در تنظیمات همگام‌سازی وارد کنید');
    return { baseUrl, apiKey };
  }
  async syncRequest(cfg: { baseUrl: string; apiKey: string }, path: string,
    init: { method?: string; body?: unknown } = {}, fetchFn?: SyncFetch): Promise<any> {
    const doFetch: SyncFetch = fetchFn ?? ((globalThis as any).fetch as SyncFetch);
    if (!doFetch) throw Object.assign(new Error('امکان اتصال شبکه در این محیط نیست'), { kind: 'network' });
    let res: SyncFetchResponse;
    try {
      const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
      const timer = ctrl ? setTimeout(() => ctrl.abort(), 20000) : null;
      try {
        res = await doFetch(cfg.baseUrl + path, {
          method: init.method ?? 'GET',
          headers: { 'Content-Type': 'application/json', 'X-Api-Key': cfg.apiKey, Authorization: `Bearer ${cfg.apiKey}` },
          body: init.body === undefined ? undefined : JSON.stringify(init.body),
          signal: ctrl?.signal,
        });
      } finally { if (timer) clearTimeout(timer); }
    } catch (e: any) {
      throw Object.assign(new Error('اتصال به سایت برقرار نشد (آفلاین یا نشانی اشتباه)'), { kind: 'network', cause: e });
    }
    let data: any = null;
    try { data = await res.json(); } catch { try { data = { message: await res.text() }; } catch { data = null; } }
    if (!res.ok) {
      const rawMsg = String(data?.message ?? data?.error ?? '');
      const msg = this.sanitizeSyncError(
        /^Cannot (GET|POST|PUT|DELETE|PATCH) /.test(rawMsg)
          ? 'این بخش همگام‌سازی هنوز روی سایت فعال نشده است؛ بقیهٔ کارها سالم‌اند'
          : rawMsg || `پاسخ سایت: ${res.status}`, cfg.apiKey);
      throw Object.assign(new Error(msg), { kind: res.status === 401 || res.status === 403 ? 'auth' : 'http', status: res.status });
    }
    return data ?? {};
  }
  /** تست اتصال با تنظیمات ذخیره‌شده یا مقادیر در حال ویرایش؛ چیزی ذخیره نمی‌شود. */
  async testSyncConnection(input?: { baseUrl?: string; apiKey?: string }, opts: SyncRunOptions = {}) {
    const cfg = this.syncConfig(input);
    const data = await this.syncRequest(cfg, '/api/accounting-sync/ping', {}, opts.fetchFn);
    return { ok: true, message: 'اتصال به سایت برقرار است', serverTime: data.serverTime ?? null, version: data.version ?? null };
  }
  /**
   * دریافت کاتالوگ سایت (دسته‌بندی + کالا) و اعمال در یک تراکنش.
   * نشانی/کلید از تنظیمات ذخیره‌شده می‌آید (رابط قبل از صدا زدن ذخیره می‌کند)؛
   * مقدار در حال ویرایش هم مثل تست اتصال پذیرفته می‌شود. فعال بودن همگام‌سازی
   * خودکار شرط نیست تا دریافت اول با یک کلیک بعد از وارد کردن کلید انجام شود.
   * قیمت خرید، قیمت فروشگاه و حداقل/اطمینان موجودی دست نمی‌خورد.
   * موجودی سایت کامل وارد برنامه می‌شود: بار اول موجودی افتتاحیه و بارهای بعد
   * با یک سند تعدیل انبار (علت «همگام‌سازی موجودی سایت») موجودی هر کالا دقیقاً
   * به عدد سایت می‌رسد و هرگز منفی نمی‌شود. عکس هر کالا هم روی همین کامپیوتر
   * دانلود می‌شود تا آفلاین دیده شود؛ خطای عکس یک کالا بقیه را متوقف نمی‌کند.
   */
  async importCatalogFromSite(
    input?: { baseUrl?: string; apiKey?: string } & SyncRunOptions,
    opts: SyncRunOptions = {},
  ): Promise<CatalogImportResult> {
    this.requirePerm('settings', 'edit');
    const cfg = this.syncConfig(input);
    let data: any;
    try {
      data = await this.syncRequest(cfg, '/api/accounting-sync/catalog', {}, opts.fetchFn ?? input?.fetchFn);
    } catch (e: any) {
      if (e?.status === 401 || e?.status === 403)
        throw new Error('کلید API سایت اشتباه یا باطل است؛ کلید درست را وارد کنید');
      if (e?.kind === 'network')
        throw new Error('اتصال به سایت برقرار نشد؛ اینترنت و نشانی سایت را بررسی کنید');
      throw new Error(this.sanitizeSyncError(
        e?.status ? `دریافت محصولات از سایت ناموفق بود (پاسخ سایت: ${e.status})` : 'دریافت محصولات از سایت ناموفق بود',
        cfg.apiKey));
    }
    if (!data || data.ok === false || !Array.isArray(data.categories) || !Array.isArray(data.products))
      throw new Error('پاسخ سایت قالب کاتالوگ معتبر ندارد؛ دسته‌بندی و کالا دریافت نشد');
    // قبل از اعمال دریافت سایت، بکاپ کامل گرفته می‌شود تا هر اتفاقی برگشت‌پذیر باشد.
    if (this.dbPath) eventBackup(this.db, this.dbPath, 'site-import');
    const { result, imageJobs } = this.applySiteCatalog(data);
    const img = await this.downloadCatalogImages(cfg, imageJobs,
      opts.imageFetchFn ?? input?.imageFetchFn ?? opts.fetchFn ?? input?.fetchFn,
      opts.imageDir ?? input?.imageDir);
    result.imagesDownloaded = img.downloaded;
    result.imagesSkipped = img.skipped;
    result.imagesFailed = img.failed;
    result.categoryImagesDownloaded = img.catDownloaded;
    result.categoryImagesSkipped = img.catSkipped;
    result.categoryImagesFailed = img.catFailed;
    if (img.catFailed > 0)
      result.warnings.push(`عکس ${img.catFailed} دسته‌بندی دانلود نشد؛ دریافت بعدی دوباره تلاش می‌کند`);
    result.imageFailExamples = img.failExamples;
    if (img.failed > 0)
      result.warnings.push(`عکس ${img.failed} کالا دانلود نشد (مثلاً ${img.failExamples.slice(0, 3).join('، ')})؛ دریافت بعدی دوباره تلاش می‌کند`);
    this.writeSetting('sync_catalog_last_at', result.syncedAt);
    this.writeSetting('sync_catalog_last_result', JSON.stringify(result));
    this.audit(this.actor(), 'catalog_import', 'site_catalog', null, 'catalog', null, JSON.stringify({
      categoriesCreated: result.categoriesCreated, categoriesUpdated: result.categoriesUpdated,
      productsCreated: result.productsCreated, productsUpdated: result.productsUpdated,
      productsLinked: result.productsLinked, inactive: result.inactive,
      stockUpdated: result.stockUpdated, stockAdjustmentDocId: result.stockAdjustmentDocId,
      imagesDownloaded: result.imagesDownloaded, imagesSkipped: result.imagesSkipped,
      imagesFailed: result.imagesFailed,
    }));
    return result;
  }
  /** پوشهٔ عکس کالاها کنار دیتابیس (داخل دادهٔ برنامه) تا با بکاپ/جابه‌جایی گم نشود. */
  productImageDir(override?: string): string {
    if (override) return override;
    if (this.dbPath && this.dbPath !== ':memory:')
      return path.join(path.dirname(path.resolve(this.dbPath)), 'product-images');
    return path.join(os.tmpdir(), 'pazel-product-images');
  }
  /**
   * دانلود عکس کالاهای سایت روی همین کامپیوتر؛ هر کالا جدا و خطایش فقط خودش را
   * رد می‌کند. عکسِ قبلاً دانلودشده با همان نشانی دوباره دانلود نمی‌شود.
   */
  async downloadCatalogImages(
    cfg: { baseUrl: string; apiKey: string },
    jobs: { productId: number; name: string; siteProductId: string; imageUrl: string;
      localPath: string | null; sourceUrl: string | null; kind?: 'product' | 'category' }[],
    fetchFn?: SyncFetch, imageDirOverride?: string,
  ): Promise<{ downloaded: number; skipped: number; failed: number; failExamples: string[];
    catDownloaded: number; catSkipped: number; catFailed: number }> {
    const doFetch: SyncFetch | undefined = fetchFn ?? ((globalThis as any).fetch as SyncFetch);
    const dir = this.productImageDir(imageDirOverride);
    let downloaded = 0, skipped = 0, failed = 0;
    let catDownloaded = 0, catSkipped = 0, catFailed = 0;
    const failExamples: string[] = [];
    const queue = [...jobs];
    const worker = async () => {
      for (;;) {
        const job = queue.shift();
        if (!job) return;
        try {
          const url = new URL(job.imageUrl, cfg.baseUrl + '/');
          const localHost = ['localhost', '127.0.0.1', '::1'].includes(url.hostname);
          if (url.protocol !== 'https:' && !(url.protocol === 'http:' && localHost))
            throw new Error('نشانی عکس امن نیست');
          if (job.sourceUrl === url.href && job.localPath && fs.existsSync(job.localPath)) {
            if (job.kind === 'category') catSkipped++; else skipped++; continue;
          }
          if (!doFetch) throw new Error('امکان اتصال شبکه نیست');
          const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
          const timer = ctrl ? setTimeout(() => ctrl.abort(), 30000) : null;
          let res: SyncFetchResponse;
          try {
            res = await doFetch(url.href, { method: 'GET', headers: { Accept: 'image/*' }, signal: ctrl?.signal });
          } finally { if (timer) clearTimeout(timer); }
          if (!res.ok || !res.arrayBuffer) throw new Error(`پاسخ عکس: ${res.status}`);
          const ctype = String(res.headers?.get?.('content-type') ?? '').toLowerCase();
          const extByType: Record<string, string> = {
            'image/jpeg': '.jpg', 'image/png': '.png', 'image/webp': '.webp', 'image/gif': '.gif',
          };
          const urlExt = path.extname(url.pathname).toLowerCase();
          const ext = extByType[ctype.split(';')[0].trim()]
            ?? (['.jpg', '.jpeg', '.png', '.webp', '.gif'].includes(urlExt) ? (urlExt === '.jpeg' ? '.jpg' : urlExt) : null);
          if (!ext) throw new Error('قالب عکس پشتیبانی نمی‌شود');
          const buf = Buffer.from(await res.arrayBuffer());
          if (!buf.length || buf.length > 10 * 1024 * 1024) throw new Error('حجم عکس معتبر نیست');
          const jobDir = job.kind === 'category'
            ? path.join(path.dirname(dir), 'category-images') : dir;
          fs.mkdirSync(jobDir, { recursive: true });
          const safeId = job.siteProductId.replace(/[^\w-]/g, '_').slice(0, 60) || String(job.productId);
          const hash = createHash('sha1').update(url.href).digest('hex').slice(0, 10);
          const target = path.join(jobDir, `site-${safeId}-${hash}${ext}`);
          const tmp = target + '.tmp-' + randomUUID().slice(0, 8);
          fs.writeFileSync(tmp, buf);
          fs.renameSync(tmp, target);
          if (job.kind === 'category') {
            this.db.prepare('UPDATE categories SET local_image_path=?, image_source_url=? WHERE id=?')
              .run(target, url.href, job.productId);
            catDownloaded++;
          } else {
            this.db.prepare('UPDATE products SET local_image_path=?, image_source_url=? WHERE id=?')
              .run(target, url.href, job.productId);
            downloaded++;
          }
        } catch {
          if (job.kind === 'category') catFailed++;
          else { failed++; if (failExamples.length < 10) failExamples.push(job.name); }
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(6, Math.max(1, jobs.length)) }, () => worker()));
    return { downloaded, skipped, failed, failExamples, catDownloaded, catSkipped, catFailed };
  }
  /**
   * اعمال کاتالوگ دریافتی؛ کالا و دسته و تعدیل موجودی در یک تراکنش ثبت می‌شود.
   * دانلود عکس بیرون تراکنش و بعد از آن انجام می‌شود (کار شبکه داخل تراکنش نمی‌رود).
   */
  applySiteCatalog(data: any): {
    result: CatalogImportResult;
    imageJobs: { productId: number; name: string; siteProductId: string; imageUrl: string;
      localPath: string | null; sourceUrl: string | null; kind?: 'product' | 'category' }[];
  } {
    const syncedAt = new Date().toISOString();
    return this.tx(() => {
      const warnings: string[] = [];
      let suppressedWarnings = 0;
      const warn = (msg: string) => { if (warnings.length < 50) warnings.push(msg); else suppressedWarnings++; };

      // ---- دسته‌بندی‌ها: تطبیق با شناسهٔ سایت ----
      let categoriesCreated = 0, categoriesUpdated = 0, categoriesUnchanged = 0;
      const categoryImageJobs: { productId: number; name: string; siteProductId: string; imageUrl: string;
        localPath: string | null; sourceUrl: string | null; kind: 'category' }[] = [];
      const categoryNameBySiteId = new Map<string, string>();
      const categoryIdBySiteId = new Map<string, number>();
      const seenCategoryIds = new Set<string>();
      for (const c of data.categories) {
        const siteCategoryId = String(c?.siteCategoryId ?? '').trim();
        const name = String(c?.name ?? '').trim();
        if (!siteCategoryId || !name) { warn('یک دسته‌بندی سایت بدون شناسه یا نام رد شد'); continue; }
        if (seenCategoryIds.has(siteCategoryId)) { warn(`دسته‌بندی «${name}» در پاسخ سایت تکراری بود و فقط یک بار اعمال شد`); continue; }
        seenCategoryIds.add(siteCategoryId);
        categoryNameBySiteId.set(siteCategoryId, name);
        const slug = String(c.slug ?? '').trim() || null;
        const sortOrder = Math.trunc(Number(c.sortOrder ?? 0)) || 0;
        const active = c.isActive === false || c.isActive === 0 ? 0 : 1;
        const imageUrl = String(c.imageUrl ?? '').trim() || null;
        const existing = this.one('SELECT * FROM categories WHERE site_category_id=?', siteCategoryId);
        let categoryId: number;
        if (!existing) {
          categoryId = this.run('INSERT INTO categories(site_category_id,name,slug,sort_order,active,image_url) VALUES (?,?,?,?,?,?)',
            siteCategoryId, name, slug, sortOrder, active, imageUrl);
          categoriesCreated++;
        } else {
          categoryId = existing.id;
          if (existing.name !== name || (existing.slug ?? null) !== slug || existing.sort_order !== sortOrder
            || existing.active !== active || (existing.image_url ?? null) !== imageUrl) {
            this.db.prepare('UPDATE categories SET name=?,slug=?,sort_order=?,active=?,image_url=? WHERE id=?')
              .run(name, slug, sortOrder, active, imageUrl, existing.id);
            categoriesUpdated++;
          } else categoriesUnchanged++;
        }
        categoryIdBySiteId.set(siteCategoryId, categoryId);
        if (imageUrl) categoryImageJobs.push({
          productId: categoryId, name, siteProductId: siteCategoryId, imageUrl,
          localPath: existing?.local_image_path ?? null,
          sourceUrl: existing?.image_source_url ?? null, kind: 'category',
        });
      }

      // ---- کالاها ----
      const allProducts = this.all('SELECT * FROM products');
      const bySiteId = new Map<string, any>();
      const unlinkedByName = new Map<string, any[]>();
      for (const p of allProducts) {
        if (p.site_product_id) bySiteId.set(String(p.site_product_id), p);
        else {
          const key = normalizeCatalogName(p.name);
          unlinkedByName.set(key, [...(unlinkedByName.get(key) ?? []), p]);
        }
      }
      const barcodeOwner = new Map<string, number>();
      for (const r of this.all('SELECT id, barcode FROM products WHERE barcode IS NOT NULL AND barcode<>\'\''))
        barcodeOwner.set(String(r.barcode), r.id);
      for (const r of this.all('SELECT product_id, barcode FROM product_barcodes'))
        if (!barcodeOwner.has(String(r.barcode))) barcodeOwner.set(String(r.barcode), r.product_id);
      const localStock = new Map<number, number>();
      const localStockValue = new Map<number, number>();
      for (const r of this.all(
        'SELECT product_id, COALESCE(SUM(qty),0) q, COALESCE(SUM(amount_rials),0) v FROM stock_movements GROUP BY product_id')) {
        localStock.set(Number(r.product_id), Number(r.q));
        localStockValue.set(Number(r.product_id), Number(r.v));
      }
      // تعدیل‌های موجودی این دریافت؛ آخر کار در یک سند تعدیل انبار ثبت می‌شوند.
      const stockAdjustments: { productId: number; name: string; local: number; target: number;
        delta: number; avgCostScaled: number; valueRials: number }[] = [];
      let stockUnchangedCount = 0;
      const imageJobs: { productId: number; name: string; siteProductId: string; imageUrl: string;
        localPath: string | null; sourceUrl: string | null }[] = [];

      let productsCreated = 0, productsUpdated = 0, productsLinked = 0, productsUnchanged = 0, inactive = 0;
      let stockDiffCount = 0;
      const stockDiffExamples: CatalogImportResult['stockDiffExamples'] = [];
      const seenProductIds = new Set<string>();
      const claimedLocalIds = new Set<number>();

      for (const sp of data.products) {
        const siteProductId = String(sp?.siteProductId ?? '').trim();
        const name = String(sp?.name ?? '').trim();
        if (!siteProductId || !name) { warn('یک کالای سایت بدون شناسه یا نام رد شد'); continue; }
        if (seenProductIds.has(siteProductId)) { warn(`کالای «${name}» در پاسخ سایت تکراری بود و فقط یک بار اعمال شد`); continue; }
        seenProductIds.add(siteProductId);

        const active = sp.isActive === false || sp.isActive === 0 ? 0 : 1;
        if (!active) inactive++;
        const siteCategoryId = String(sp.siteCategoryId ?? '').trim() || null;
        const categoryName = String(sp.categoryName ?? '').trim()
          || (siteCategoryId ? categoryNameBySiteId.get(siteCategoryId) ?? '' : '');
        if (siteCategoryId && !categoryNameBySiteId.has(siteCategoryId) && !String(sp.categoryName ?? '').trim())
          warn(`دسته‌بندی کالای «${name}» در فهرست دسته‌بندی‌های سایت نبود`);
        const unitLabel = String(sp.unit ?? '').trim() || null;
        const siteUnit = catalogUnitKind(unitLabel);
        const sitePriceRials = tomanToRials(sp.sitePriceToman);
        if (sitePriceRials === null) warn(`قیمت سایت کالای «${name}» معتبر نبود`);
        const compareAtRials = 'compareAtPriceToman' in sp ? tomanToRials(sp.compareAtPriceToman) : undefined;
        const stockRaw = Number(sp.stockQuantity);
        const siteStock = sp.stockQuantity === null || sp.stockQuantity === undefined || !Number.isFinite(stockRaw)
          ? null : Math.trunc(stockRaw);
        const slug = String(sp.slug ?? '').trim() || null;
        const imageUrl = String(sp.imageUrl ?? '').trim() || null;
        const barcode = String(sp.barcode ?? '').trim() || null;

        let existing = bySiteId.get(siteProductId) ?? null;
        let linkedNow = false;
        if (!existing) {
          const candidates = (unlinkedByName.get(normalizeCatalogName(name)) ?? [])
            .filter((p: any) => !claimedLocalIds.has(p.id));
          if (candidates.length === 1) { existing = candidates[0]; linkedNow = true; }
          else if (candidates.length > 1)
            warn(`برای «${name}» چند کالای هم‌نامِ وصل‌نشده در برنامه هست؛ کالای تازه ساخته شد تا اشتباه وصل نشود`);
        }

        let productId: number;
        if (!existing) {
          const price = sitePriceRials ?? 0;
          let useBarcode: string | null = null;
          if (barcode) {
            if (barcodeOwner.has(barcode)) warn(`بارکد کالای «${name}» قبلاً روی کالای دیگری است و ثبت نشد`);
            else useBarcode = barcode;
          }
          productId = this.run(`INSERT INTO products(name,barcode,unit,store_price_rials,site_price_rials,min_stock,
            category,category_id,purchase_price_rials,safety_stock,active,site_product_id,site_category_id,site_slug,
            site_stock_qty,site_image_url,site_unit_label,site_compare_at_price_rials,site_synced_at)
            VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
            name, useBarcode, siteUnit, price, price, 2,
            categoryName || null, siteCategoryId ? categoryIdBySiteId.get(siteCategoryId) ?? null : null, 0, 0, active, siteProductId, siteCategoryId, slug,
            siteStock, imageUrl, unitLabel, compareAtRials ?? null, syncedAt);
          if (useBarcode) {
            this.run('INSERT OR IGNORE INTO product_barcodes(product_id,barcode) VALUES (?,?)', productId, useBarcode);
            barcodeOwner.set(useBarcode, productId);
          }
          productsCreated++;
        } else {
          productId = existing.id;
          if (existing.unit !== siteUnit)
            warn(`واحد «${name}» در سایت ${unitLabel ?? '—'} است ولی در برنامه ${existing.unit === 'weight' ? 'وزنی' : 'عددی'} مانده و خودکار عوض نشد`);
          // بارکد موجود دست نمی‌خورد؛ فقط اگر خالی و آزاد باشد از سایت پر می‌شود.
          let fillBarcode: string | null = null;
          if (barcode && !existing.barcode) {
            const owner = barcodeOwner.get(barcode);
            if (owner === undefined || owner === productId) fillBarcode = barcode;
            else warn(`بارکد کالای «${name}» قبلاً روی کالای دیگری است و ثبت نشد`);
          }
          const next = {
            name,
            category: categoryName || (siteCategoryId ? existing.category ?? null : null),
            category_id: siteCategoryId ? categoryIdBySiteId.get(siteCategoryId) ?? existing.category_id ?? null : existing.category_id ?? null,
            site_product_id: siteProductId,
            site_category_id: siteCategoryId,
            site_slug: slug,
            site_price_rials: sitePriceRials ?? existing.site_price_rials,
            site_compare_at_price_rials: compareAtRials === undefined
              ? existing.site_compare_at_price_rials ?? null : compareAtRials,
            site_stock_qty: siteStock ?? existing.site_stock_qty ?? null,
            site_image_url: imageUrl,
            site_unit_label: unitLabel,
            active,
            barcode: fillBarcode ?? existing.barcode ?? null,
          };
          const changed = Object.entries(next).some(([k, v]) => (existing[k] ?? null) !== v);
          // فقط مشخصات سایت به‌روز می‌شود؛ قیمت فروشگاه/خرید، حداقل و اطمینان موجودی و واحد حفظ می‌شود.
          this.db.prepare(`UPDATE products SET name=?,category=?,category_id=?,site_product_id=?,site_category_id=?,site_slug=?,
            site_price_rials=?,site_compare_at_price_rials=?,site_stock_qty=?,site_image_url=?,site_unit_label=?,
            active=?,barcode=?,site_synced_at=? WHERE id=?`)
            .run(next.name, next.category, next.category_id, next.site_product_id, next.site_category_id, next.site_slug,
              next.site_price_rials, next.site_compare_at_price_rials, next.site_stock_qty, next.site_image_url,
              next.site_unit_label, next.active, next.barcode, syncedAt, productId);
          if (fillBarcode) {
            this.run('INSERT OR IGNORE INTO product_barcodes(product_id,barcode) VALUES (?,?)', productId, fillBarcode);
            barcodeOwner.set(fillBarcode, productId);
          }
          if (linkedNow) productsLinked++;
          else if (changed) productsUpdated++;
          else productsUnchanged++;
        }
        claimedLocalIds.add(productId);
        bySiteId.set(siteProductId, { id: productId });

        if (imageUrl) imageJobs.push({
          productId, name, siteProductId, imageUrl,
          localPath: existing?.local_image_path ?? null,
          sourceUrl: existing?.image_source_url ?? null,
        });

        // موجودی سایت کامل وارد برنامه می‌شود (وزنی: کیلوگرم سایت ← گرم برنامه).
        const local = localStock.get(productId) ?? 0;
        if (siteStock !== null) {
          const localUnit = existing?.unit ?? siteUnit;
          const target = siteStockToLocalQty(siteStock, unitLabel, localUnit);
          if (target !== local) {
            stockDiffCount++;
            if (stockDiffExamples.length < 10)
              stockDiffExamples.push({ name, siteStock: target, localStock: local });
            const valueRials = localStockValue.get(productId) ?? 0;
            stockAdjustments.push({
              productId, name, local, target, delta: target - local, valueRials,
              avgCostScaled: local > 0 ? Math.round((valueRials * COST_SCALE) / local) : 0,
            });
          } else stockUnchangedCount++;
        }
      }

      // یک سند تعدیل انبار برای همهٔ اختلاف‌ها؛ علت ثابت و قابل گزارش‌گیری.
      let stockAdjustmentDocId: number | null = null;
      if (stockAdjustments.length) {
        const reason = 'همگام‌سازی موجودی سایت';
        const amounts = stockAdjustments.map((a: any) => {
          if (a.delta > 0) return Math.round((a.delta * a.avgCostScaled) / COST_SCALE);
          if (a.target === 0) return Math.max(0, a.valueRials); // صفر شدن: کل ارزش باقی‌مانده خارج شود
          const amt = Math.round((Math.abs(a.delta) * a.avgCostScaled) / COST_SCALE);
          return a.valueRials > 0 ? Math.min(amt, a.valueRials) : amt;
        });
        const incTotal = amounts.reduce((s, v, i) => s + (stockAdjustments[i].delta > 0 ? v : 0), 0);
        const decTotal = amounts.reduce((s, v, i) => s + (stockAdjustments[i].delta < 0 ? v : 0), 0);
        stockAdjustmentDocId = this.insertDocument('stock_adjustment', today(), null, null,
          { total: incTotal + decTotal }, null, reason);
        stockAdjustments.forEach((a, i) => {
          const amount = amounts[i];
          const lineId = this.run(`INSERT INTO document_lines(document_id,product_id,qty,unit_price_rials,gross_rials,discount_rials,net_rials,cost_rials,qty_base)
            VALUES (?,?,?,?,?,0,?,?,?)`,
            stockAdjustmentDocId, a.productId, Math.abs(a.delta), 0, amount, amount, amount, Math.abs(a.delta));
          this.run('INSERT INTO stock_movements(product_id,document_id,document_line_id,qty,unit_cost_scaled,amount_rials,movement_type) VALUES (?,?,?,?,?,?,?)',
            a.productId, stockAdjustmentDocId, lineId, a.delta, a.avgCostScaled,
            a.delta > 0 ? amount : -amount, 'stock_adjustment');
        });
        const jLines: JLine[] = [];
        if (incTotal > 0) jLines.push({ account: this.acc('inventory'), debit: incTotal }, { account: this.acc('inventory_adjustment'), credit: incTotal });
        if (decTotal > 0) jLines.push({ account: this.acc('inventory_shortage'), debit: decTotal }, { account: this.acc('inventory'), credit: decTotal });
        if (jLines.length) this.journal(stockAdjustmentDocId, today(), 'تعدیل موجودی: ' + reason, jLines);
        this.audit(this.actor(), 'create', 'document', stockAdjustmentDocId, 'stock_adjustments', null,
          String(stockAdjustments.length));
        // رویداد ارسال موجودی به سایت ساخته نمی‌شود: منبع این موجودی خود سایت است.
      }
      if (suppressedWarnings > 0) warnings.push(`و ${suppressedWarnings} هشدار دیگر`);

      const result: CatalogImportResult = {
        ok: true, syncedAt,
        serverTime: data.serverTime ? String(data.serverTime) : null,
        version: data.version === undefined || data.version === null ? null : String(data.version),
        categoriesCreated, categoriesUpdated, categoriesUnchanged,
        productsCreated, productsUpdated, productsLinked, linked: productsLinked,
        productsUnchanged, inactive, productsInactive: inactive,
        stockDiffCount, stockDiffExamples, warnings,
        stockUpdated: stockAdjustments.length, stockUnchangedCount, stockAdjustmentDocId,
        imagesDownloaded: 0, imagesSkipped: 0, imagesFailed: 0, imageFailExamples: [],
        categoryImagesDownloaded: 0, categoryImagesSkipped: 0, categoryImagesFailed: 0,
      };
      return { result, imageJobs: [...categoryImageJobs, ...imageJobs] };
    });
  }
  /** دسته‌بندی‌های واردشده از سایت با عکس محلی و تعداد کالا. */
  listCategories() {
    return this.all(`SELECT c.*, (SELECT COUNT(*) FROM products p WHERE p.category_id=c.id AND p.active=1) product_count,
        (SELECT COUNT(*) FROM products p WHERE p.category_id=c.id) product_count_all
      FROM categories c ORDER BY c.active DESC, c.sort_order, c.name`)
      .map((c: any) => ({
        id: c.id, name: c.name, slug: c.slug ?? null, sortOrder: c.sort_order,
        active: c.active, imageUrl: c.image_url ?? null, siteImageUrl: c.image_url ?? null,
        localImagePath: c.local_image_path ?? null, productCount: Number(c.product_count ?? 0),
        siteCategoryId: c.site_category_id ?? null,
      }));
  }
  /**
   * نقطهٔ برش (watermark): آخرین شمارهٔ رویداد سایت که اثرش در موجودی برنامه هست.
   * سفارش پرداخت‌شده‌ای که هنوز تبدیل نشده، نقطهٔ برش را قبل از خودش نگه می‌دارد تا
   * سایت آن را از موجودی اعلامی کم کند و فروش دو بار کم نشود.
   */
  cutoffSiteSeq(): number {
    const cursor = Number(this.rawSetting('sync_cursor', '0')) || 0;
    const row = this.one(`SELECT MIN(site_seq) m FROM site_orders
      WHERE status IN ('pending','needs_decision') AND site_seq IS NOT NULL
        AND lower(COALESCE(payment_status,'')) IN ('paid','completed','success')`);
    if (row?.m === null || row?.m === undefined) return cursor;
    return Math.max(0, Math.min(cursor, Number(row.m) - 1));
  }
  async pushSyncEvents(cfg: { baseUrl: string; apiKey: string }, opts: SyncRunOptions): Promise<number> {
    let pushed = 0;
    for (;;) {
      const rows = this.all(`SELECT * FROM sync_events WHERE status IN ('pending','failed','sent') ORDER BY id LIMIT 100`);
      if (!rows.length) return pushed;
      if (opts.auto && rows[0].next_retry_at && rows[0].next_retry_at > new Date().toISOString()
        && rows.every((r: any) => r.next_retry_at && r.next_retry_at > new Date().toISOString())) return pushed;
      const cutoff = this.cutoffSiteSeq();
      const events = rows.map((r: any) => ({
        eventUuid: r.event_uuid, sequence: r.id, type: r.event_type,
        entityType: r.entity_type, entityId: r.entity_id,
        occurredAt: r.created_at, cutoffSiteSeq: cutoff,
        payload: JSON.parse(r.payload_json || '{}'),
      }));
      const data = await this.syncRequest(cfg, '/api/accounting-sync/events', { method: 'POST', body: { events } }, opts.fetchFn);
      const accepted: string[] | null = Array.isArray(data.accepted) || Array.isArray(data.duplicates)
        ? [...(data.accepted ?? []), ...(data.duplicates ?? [])] : null;
      const rejected = new Map<string, string>((Array.isArray(data.rejected) ? data.rejected : [])
        .map((x: any) => [String(x.eventUuid ?? x.uuid), String(x.error ?? 'سایت رویداد را نپذیرفت')]));
      let ackedNow = 0;
      for (const r of rows) {
        if (rejected.has(r.event_uuid)) this.markSyncEvent(r.id, 'failed', rejected.get(r.event_uuid));
        else if (accepted === null || accepted.includes(r.event_uuid)) { this.markSyncEvent(r.id, 'acked'); ackedNow++; }
        else this.markSyncEvent(r.id, 'failed', 'سایت این رویداد را تأیید نکرد؛ دوباره ارسال می‌شود');
      }
      pushed += ackedNow;
      if (ackedNow === 0) throw Object.assign(new Error('سایت هیچ رویدادی را تأیید نکرد'), { kind: 'http' });
      if (rows.length < 100) return pushed;
    }
  }
  };
}
