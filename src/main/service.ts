import type { Db } from './db';
import { COST_SCALE, assertInt, lineAmountRials, scaledCostPerQty } from '../shared/format';
import type { ChequeInput, DocLineInput, PartyInput, PaymentInput, Product, ProductInput, PurchaseInput, ReturnInput, SaleInput } from '../shared/types';
import { createHash, randomUUID } from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { decryptBackup, encryptBackup, hashPassword, verifyPassword } from './backupCrypto';
import { backupInfo, ensureDailyBackup, eventBackup } from './dataSafety';
import { ACTION_FA, MODULE_FA, PERMISSION_ACTIONS, PERMISSION_MODULES, SENSITIVE_FA, SENSITIVE_PERMISSIONS, hasPerm, legacyRoleKey, permKey, type GuardedAction, type PermissionAction, type PermissionModule, type Role, type SensitivePermission } from '../shared/auth';
import { dueAlarms, overdueCount, snoozeUntilMs, sortNotes } from '../shared/reminders';
import { backoffMs, catalogUnitKind, isSecretSetting, maskApiKey, normalizeBaseUrl, normalizeCatalogName, sellableQty, siteStockToLocalQty, tomanToRials, SYNC_STATE_FA, type CatalogImportResult, type SyncState } from '../shared/siteSync';
import { normalizeSiteDiscounts, normalizeSiteReturns, normalizeSiteSettlements } from '../shared/siteSection';

export interface SyncFetchResponse {
  ok: boolean; status: number; json(): Promise<any>; text(): Promise<string>;
  arrayBuffer?: () => Promise<ArrayBuffer>;
  headers?: { get(name: string): string | null };
}
export type SyncFetch = (url: string, init?: any) => Promise<SyncFetchResponse>;
export interface SyncRunOptions { fetchFn?: SyncFetch; sleepFn?: (ms: number) => Promise<void>; baseDelayMs?: number; maxAttempts?: number; auto?: boolean; imageDir?: string; imageFetchFn?: SyncFetch; }

interface JLine { account: string; tafziliType?: string | null; tafziliId?: number | null; debit?: number; credit?: number; }
const today = () => new Date().toISOString().slice(0, 10);

export class AccountingService {
  private currentUserId: number | null = null;
  private syncing = false;
  constructor(private db: Db, private dbPath?: string) {
    // پیش‌فرض: بدون صفحهٔ راه‌اندازی و بدون رمز؛ کاربر ۱ (مدیر کامل) کاربر جاری است
    // تا وقتی خود مدیر در تنظیمات رمز بگذارد و الزام ورود را روشن کند.
    if (!this.loginRequired()) this.currentUserId = 1;
  }
  /** کاربر جاری نشست؛ لاگ و سندها با همین کاربر ثبت می‌شوند. */
  actor(): number { return this.currentUserId ?? 1; }
  /** آیا برای دست‌کم یک کاربر رمز گذاشته شده؟ */
  authEnabled(): boolean {
    return !!this.one("SELECT id FROM users WHERE password_hash IS NOT NULL AND password_hash<>'' LIMIT 1");
  }
  /** الزام ورود فقط وقتی مدیر در تنظیمات روشن کرده و رمزی هم وجود دارد. */
  loginRequired(): boolean {
    try {
      const r = this.one("SELECT value FROM settings WHERE key='login_required'");
      return r?.value === '1' && this.authEnabled();
    } catch { return false; }
  }
  private bypassDepth = 0;
  /** مجوزهای کاربر جاری از دیتابیس خوانده می‌شود؛ تغییر نقش همان لحظه اثر دارد. */
  currentPermissions(): string[] {
    const u = this.one('SELECT role_id, role FROM users WHERE id=? AND active=1', this.actor());
    if (!u) return [];
    let roleId = u.role_id;
    if (!roleId) roleId = this.one('SELECT id FROM roles WHERE key=?', legacyRoleKey(u.role))?.id;
    if (!roleId) return [];
    return this.all('SELECT module, action FROM role_permissions WHERE role_id=?', roleId)
      .map((r: any) => permKey(r.module, r.action));
  }
  hasPermission(module: PermissionModule, action: PermissionAction): boolean {
    return hasPerm(this.currentPermissions(), module, action);
  }
  hasSensitive(key: SensitivePermission): boolean {
    return this.bypassDepth > 0 || hasPerm(this.currentPermissions(), 'sensitive', key);
  }
  requireSensitive(key: SensitivePermission): void {
    if (this.bypassDepth > 0) return;
    if (this.loginRequired() && !this.currentUserId) throw new Error('اول وارد برنامه شوید');
    if (!this.hasSensitive(key)) throw new Error(`اجازهٔ «${SENSITIVE_FA[key]}» را ندارید`);
  }
  private currentLimits() {
    const u = this.one('SELECT max_discount_bp, max_payment_rials, max_invoice_rials FROM users WHERE id=?', this.actor());
    return { maxDiscountBp: Number(u?.max_discount_bp ?? 0),
      maxPaymentRials: Number(u?.max_payment_rials ?? 0), maxInvoiceRials: Number(u?.max_invoice_rials ?? 0) };
  }
  private checkDocDate(dateIso: string): void {
    if (dateIso !== today()) this.requireSensitive('change_doc_date');
  }
  private checkInvoiceCap(totalRials: number): void {
    const cap = this.currentLimits().maxInvoiceRials;
    if (cap > 0 && totalRials > cap) throw new Error('مبلغ فاکتور از سقف مجاز شما بیشتر است');
  }
  private checkPaymentCap(amountRials: number): void {
    const cap = this.currentLimits().maxPaymentRials;
    if (cap > 0 && amountRials > cap) throw new Error('مبلغ پرداخت از سقف مجاز شما بیشتر است');
  }
  /** کنترل مجوز در بک‌اند؛ دستکاری درخواست از رابط هم از اینجا رد نمی‌شود. */
  requirePerm(module: PermissionModule, action: PermissionAction): void {
    if (this.bypassDepth > 0) return;
    if (this.loginRequired() && !this.currentUserId) throw new Error('اول وارد برنامه شوید');
    if (!this.hasPermission(module, action))
      throw new Error(`اجازهٔ «${ACTION_FA[action]}» در «${MODULE_FA[module]}» را ندارید`);
    this.db.prepare("UPDATE users SET last_activity_at=datetime('now') WHERE id=?").run(this.actor());
  }
  private withBypass<T>(fn: () => T): T {
    this.bypassDepth++;
    try { return fn(); } finally { this.bypassDepth--; }
  }
  private requireManager(action: GuardedAction): void {
    const map: Record<GuardedAction, [PermissionModule, PermissionAction]> = {
      void_document: ['journal_docs', 'void'], change_settings: ['settings', 'edit'],
      manage_users: ['users_roles', 'edit'], restore_backup: ['backup', 'approve'],
      decide_price: ['purchases', 'approve'],
    };
    this.requirePerm(...map[action]);
  }
  private docModule(docType: string): PermissionModule {
    return docType.startsWith('purchase') ? 'purchases' : docType.startsWith('sale') || docType.startsWith('sales') ? 'sales' : 'journal_docs';
  }

  private tx<T>(fn: () => T): T {
    this.db.exec('BEGIN');
    try { const r = fn(); this.db.exec('COMMIT'); return r; }
    catch (e) { this.db.exec('ROLLBACK'); throw e; }
  }
  private one<T = any>(sql: string, ...p: any[]): T { return this.db.prepare(sql).get(...p) as T; }
  private all<T = any>(sql: string, ...p: any[]): T[] { return this.db.prepare(sql).all(...p) as T[]; }
  private run(sql: string, ...p: any[]): number { return Number(this.db.prepare(sql).run(...p).lastInsertRowid); }


  // ---------- زیرساخت: تنظیمات، لاگ تغییرات، صف همگام‌سازی ----------
  /** خواندن خام تنظیم؛ فقط داخل فرایند اصلی. کلید API از مسیر عمومی برنمی‌گردد. */
  private rawSetting(key: string, fallback = ''): string {
    const r = this.one('SELECT value FROM settings WHERE key=?', key);
    return r?.value ?? fallback;
  }
  private writeSetting(key: string, value: string): void {
    this.db.prepare('INSERT INTO settings(key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(key, value);
  }
  getSetting(key: string, fallback = ''): string {
    if (isSecretSetting(key)) return fallback; // کلید API هرگز به رابط داده نمی‌شود
    return this.rawSetting(key, fallback);
  }
  setSetting(key: string, value: string, userId?: number): void {
    if (!['ui_theme', 'purchase_sound'].includes(key)) this.requireManager('change_settings');
    userId = userId ?? this.actor();
    const old = this.rawSetting(key);
    this.writeSetting(key, value);
    // مقدار محرمانه در لاگ تغییرات هم نوشته نمی‌شود.
    this.audit(userId, 'update', 'settings', null, key,
      isSecretSetting(key) ? maskApiKey(old) : old, isSecretSetting(key) ? maskApiKey(value) : value);
  }
  listSettings() {
    this.requirePerm('settings', 'view');
    return this.all('SELECT * FROM settings ORDER BY key')
      .map((r: any) => isSecretSetting(r.key) ? { ...r, value: maskApiKey(r.value) } : r);
  }
  audit(userId: number | null, action: string, entityType: string, entityId: number | null, field?: string | null, oldValue?: unknown, newValue?: unknown): void {
    this.run('INSERT INTO audit_log(user_id,action,entity_type,entity_id,field,old_value,new_value) VALUES (?,?,?,?,?,?,?)',
      userId, action, entityType, entityId, field ?? null,
      oldValue === undefined || oldValue === null ? null : String(oldValue),
      newValue === undefined || newValue === null ? null : String(newValue));
  }
  listAuditLog(limit = 300, filters: { userId?: number; action?: string; entityType?: string;
    entityId?: number; fromIso?: string; toIso?: string } = {}) {
    if (!this.hasPermission('accounting', 'view') && !this.hasPermission('users_roles', 'view'))
      this.requirePerm('accounting', 'view');
    const where: string[] = []; const params: any[] = [];
    if (filters.userId) { where.push('a.user_id=?'); params.push(filters.userId); }
    if (filters.action) { where.push('a.action=?'); params.push(filters.action); }
    if (filters.entityType) { where.push('a.entity_type=?'); params.push(filters.entityType); }
    if (filters.entityId) { where.push('a.entity_id=?'); params.push(filters.entityId); }
    if (filters.fromIso) { where.push('date(a.created_at)>=?'); params.push(filters.fromIso); }
    if (filters.toIso) { where.push('date(a.created_at)<=?'); params.push(filters.toIso); }
    return this.all(`SELECT a.*, u.name user_name, u.username, u.role user_role FROM audit_log a
      LEFT JOIN users u ON u.id=a.user_id ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
      ORDER BY a.id DESC LIMIT ?`, ...params, limit);
  }
  loginHistory(limit = 100) {
    if (!this.hasPermission('users_roles', 'view')) this.requirePerm('users_roles', 'view');
    return this.all(`SELECT a.*, u.name user_name, u.username FROM audit_log a
      LEFT JOIN users u ON u.id=a.user_id WHERE a.action IN ('login','logout','select_user')
      ORDER BY a.id DESC LIMIT ?`, limit);
  }
  userActivity(userId: number, limit = 100) {
    this.requirePerm('users_roles', 'view');
    return this.listAuditLog(limit, { userId });
  }
  /** لاگ تک‌تک فیلدهای عوض‌شده با مقدار قبلی ← بعدی. */
  private auditDiff(entityType: string, entityId: number, before: Record<string, any>, after: Record<string, any>, fields: string[]): void {
    for (const f of fields) {
      const o = before?.[f] ?? null, n = after?.[f] ?? null;
      if (String(o ?? '') !== String(n ?? '')) this.audit(this.actor(), 'update', entityType, entityId, f, o, n);
    }
  }
  /** رویداد همگام‌سازی سایت؛ uuid یکتا یعنی ارسال دوباره اثر دوم ندارد. */
  queueSyncEvent(eventType: string, entityType: string, entityId: number | null, payload: Record<string, unknown> = {}, uuid?: string): number {
    const id = uuid ?? randomUUID();
    this.db.prepare(`INSERT OR IGNORE INTO sync_events(event_uuid,event_type,entity_type,entity_id,payload_json) VALUES (?,?,?,?,?)`)
      .run(id, eventType, entityType, entityId, JSON.stringify(payload));
    return Number(this.one('SELECT id FROM sync_events WHERE event_uuid=?', id).id);
  }
  /** موجودی اطمینان مؤثر: مقدار خود کالا، وگرنه پیش‌فرض سراسری (وزنی: کیلو ← گرم). */
  private safetyFor(p: { safetyStock?: number; unit: string }): number {
    return p.safetyStock || Number(this.rawSetting('safety_stock_default', '2')) * (p.unit === 'weight' ? 1000 : 1);
  }
  private queueStockSync(productIds: number[], documentId: number | null): void {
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
  private sanitizeSyncError(msg: string, extraKey?: string): string {
    let out = String(msg ?? '').trim();
    for (const key of [this.rawSetting('sync_api_key'), extraKey ?? ''])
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
    return this.listProducts().map(p => {
      const safety = this.safetyFor(p);
      const sellable = sellableQty(p.stockQty, safety);
      return { productId: p.id, name: p.name, barcode: p.barcode, unit: p.unit, stockQty: p.stockQty,
        safetyStock: safety, sellableQty: sellable, siteAvailableQty: sellable, siteInStock: sellable > 0,
        sitePriceRials: p.sitePriceRials };
    });
  }

  // ---------- فاز ۳: همگام‌سازی سایت (کلاینت؛ قرارداد در docs/site-sync-contract.md) ----------
  private syncPendingCount(): number {
    return Number(this.one("SELECT COUNT(*) n FROM sync_events WHERE status IN ('pending','failed','sent')").n);
  }
  private syncState(): SyncState {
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
    const key = this.rawSetting('sync_api_key');
    let lastCatalogSyncResult: CatalogImportResult | null = null;
    try { lastCatalogSyncResult = JSON.parse(this.rawSetting('sync_catalog_last_result') || 'null'); } catch { lastCatalogSyncResult = null; }
    return {
      enabled: this.rawSetting('sync_enabled', '0') === '1',
      baseUrl: this.rawSetting('sync_base_url'),
      hasApiKey: !!key, apiKeyMasked: maskApiKey(key),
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
    const newKey = input.clearApiKey ? '' : (input.apiKey?.trim() ? input.apiKey.trim() : this.rawSetting('sync_api_key'));
    if (enabled && !newKey) throw new Error('برای فعال کردن همگام‌سازی، کلید API را وارد کنید');
    this.tx(() => {
      this.writeSetting('sync_enabled', enabled ? '1' : '0');
      this.writeSetting('sync_base_url', baseUrl);
      if (input.clearApiKey || input.apiKey?.trim()) {
        const old = this.rawSetting('sync_api_key');
        this.writeSetting('sync_api_key', newKey);
        this.audit(this.actor(), 'update', 'settings', null, 'sync_api_key', maskApiKey(old), maskApiKey(newKey));
      }
      this.audit(this.actor(), 'update', 'settings', null, 'sync_enabled', null, enabled ? '1' : '0');
      this.audit(this.actor(), 'update', 'settings', null, 'sync_base_url', null, baseUrl);
    });
    return this.getSyncSettings();
  }
  private syncConfig(override?: { baseUrl?: string; apiKey?: string }): { baseUrl: string; apiKey: string } {
    const baseUrl = override?.baseUrl?.trim() ? normalizeBaseUrl(override.baseUrl) : this.rawSetting('sync_base_url');
    const apiKey = override?.apiKey?.trim() ? override.apiKey.trim() : this.rawSetting('sync_api_key');
    if (!baseUrl) throw new Error('نشانی API سایت تنظیم نشده است؛ اول آن را در تنظیمات همگام‌سازی وارد کنید');
    if (!apiKey) throw new Error('کلید API سایت تنظیم نشده است؛ اول آن را در تنظیمات همگام‌سازی وارد کنید');
    return { baseUrl, apiKey };
  }
  private async syncRequest(cfg: { baseUrl: string; apiKey: string }, path: string,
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
  private productImageDir(override?: string): string {
    if (override) return override;
    if (this.dbPath && this.dbPath !== ':memory:')
      return path.join(path.dirname(path.resolve(this.dbPath)), 'product-images');
    return path.join(os.tmpdir(), 'pazel-product-images');
  }
  /**
   * دانلود عکس کالاهای سایت روی همین کامپیوتر؛ هر کالا جدا و خطایش فقط خودش را
   * رد می‌کند. عکسِ قبلاً دانلودشده با همان نشانی دوباره دانلود نمی‌شود.
   */
  private async downloadCatalogImages(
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
  private applySiteCatalog(data: any): {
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
        const amounts = stockAdjustments.map(a => {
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
        if (incTotal > 0) jLines.push({ account: '1040', debit: incTotal }, { account: '7010', credit: incTotal });
        if (decTotal > 0) jLines.push({ account: '6030', debit: decTotal }, { account: '1040', credit: decTotal });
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
  private async pushSyncEvents(cfg: { baseUrl: string; apiKey: string }, opts: SyncRunOptions): Promise<number> {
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
  private resolveSiteProduct(item: any): number | null {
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
  private async pullSiteOrders(cfg: { baseUrl: string; apiKey: string }, opts: SyncRunOptions):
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
        customerId = this.run(`INSERT INTO customers(${AccountingService.PARTY_COLS}) VALUES (${'?,'.repeat(18)}?)`,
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
  private siteApiError(e: any, cfg: { apiKey: string }, whatFa: string): Error {
    if (e?.status === 401 || e?.status === 403)
      return new Error('کلید API سایت اشتباه یا باطل است؛ کلید درست را در تنظیمات همگام‌سازی وارد کنید');
    if (e?.kind === 'network')
      return new Error('اتصال به سایت برقرار نشد؛ اینترنت و نشانی سایت را بررسی کنید');
    const msg = this.sanitizeSyncError(String(e?.message ?? ''), cfg.apiKey);
    if (/[؀-ۿ]/.test(msg)) return new Error(msg);
    return new Error(e?.status ? `${whatFa} ناموفق بود (پاسخ سایت: ${e.status})` : `${whatFa} ناموفق بود`);
  }
  private async siteApi(path: string, whatFa: string,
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

  private unitFactor(unitId?: number): { factor: number; unit: any | null } {
    if (!unitId) return { factor: 1, unit: null };
    const u = this.one('SELECT * FROM units WHERE id=? AND active=1', unitId);
    if (!u) throw new Error('واحد انتخاب‌شده وجود ندارد');
    return { factor: Number(u.base_factor), unit: u };
  }
  /** مقدار ردیف به واحد پایه (گرم/عدد) و مبلغ ردیف. */
  private lineQtyAmount(l: DocLineInput, p: Product, price: number): { qtyBase: number; gross: number } {
    const { factor } = this.unitFactor(l.unitId);
    const qtyBase = l.qtyBase ?? (l.unitId ? l.qty * factor : l.qty);
    assertInt(qtyBase, 'qty');
    if (qtyBase <= 0) throw new Error('مقدار باید مثبت باشد');
    const gross = l.unitId ? Math.round((qtyBase * price) / factor) : lineAmountRials(qtyBase, price, p.unit);
    return { qtyBase, gross };
  }

  // ---------- master data ----------
  /** دستهٔ کالا اجباری است: یا شناسهٔ دستهٔ موجود، یا نام دسته (ساخته/پیدا می‌شود). */
  private resolveCategory(input: { categoryId?: number | null; category?: string | null }): { id: number; name: string } {
    if (input.categoryId) {
      const c = this.one('SELECT * FROM categories WHERE id=?', input.categoryId);
      if (!c) throw new Error('دسته‌بندی انتخاب‌شده وجود ندارد');
      return { id: c.id, name: c.name };
    }
    const name = String(input.category ?? '').trim();
    if (!name) throw new Error('دسته‌بندی کالا را مشخص کنید');
    const existing = this.one('SELECT * FROM categories WHERE name=?', name);
    if (existing) return { id: existing.id, name: existing.name };
    const id = this.run('INSERT INTO categories(name,sort_order,active) VALUES (?,900,1)', name);
    return { id, name };
  }
  // ---------- یادداشت و یادآوری با آلارم ----------
  private requireLoggedIn(): void {
    if (this.loginRequired() && !this.currentUserId) throw new Error('اول وارد برنامه شوید');
  }
  private noteRow(r: any) {
    return { id: r.id, title: r.title, body: r.body, remindAtMs: r.remind_at_ms,
      snoozedUntilMs: r.snoozed_until_ms, lastAlarmedAtMs: r.last_alarmed_at_ms,
      status: r.status, createdBy: r.created_by, createdAt: r.created_at, doneAt: r.done_at };
  }
  listNotes(nowMs = Date.now()) {
    this.requireLoggedIn();
    const notes = sortNotes(this.all('SELECT * FROM notes').map((r: any) => this.noteRow(r)), nowMs);
    return { notes, overdueCount: overdueCount(notes, nowMs) };
  }
  createNote(input: { title: string; body?: string; remindAtMs?: number | null }) {
    this.requireLoggedIn();
    const title = String(input?.title ?? '').trim();
    if (!title) throw new Error('متن یادداشت را بنویسید');
    const remindAtMs = input.remindAtMs ? Math.round(Number(input.remindAtMs)) : null;
    if (remindAtMs !== null && !Number.isFinite(remindAtMs)) throw new Error('زمان یادآوری معتبر نیست');
    const id = this.tx(() => {
      const nid = this.run('INSERT INTO notes(title,body,remind_at_ms,created_by) VALUES (?,?,?,?)',
        title, String(input.body ?? '').trim() || null, remindAtMs, this.actor());
      this.audit(this.actor(), 'create', 'note', nid, 'title', null, title);
      return nid;
    });
    return this.noteRow(this.one('SELECT * FROM notes WHERE id=?', id));
  }
  completeNote(id: number) {
    this.requireLoggedIn();
    const n = this.one('SELECT * FROM notes WHERE id=?', id);
    if (!n) throw new Error('یادداشت پیدا نشد');
    this.db.prepare("UPDATE notes SET status='done', done_at=datetime('now') WHERE id=?").run(id);
    this.audit(this.actor(), 'complete', 'note', id, 'status', n.status, 'done');
    return this.listNotes();
  }
  snoozeNote(id: number, minutes: number, nowMs = Date.now()) {
    this.requireLoggedIn();
    const n = this.one('SELECT * FROM notes WHERE id=?', id);
    if (!n) throw new Error('یادداشت پیدا نشد');
    const until = snoozeUntilMs(nowMs, Number(minutes) || 10);
    // last_alarmed پاک می‌شود تا سررسید تازه دوباره آلارم بزند.
    this.db.prepare("UPDATE notes SET snoozed_until_ms=?, last_alarmed_at_ms=NULL, status='active', done_at=NULL WHERE id=?").run(until, id);
    this.audit(this.actor(), 'snooze', 'note', id, 'snoozed_until_ms', n.snoozed_until_ms, until);
    return this.listNotes(nowMs);
  }
  deleteNote(id: number) {
    this.requireLoggedIn();
    const n = this.one('SELECT * FROM notes WHERE id=?', id);
    if (!n) throw new Error('یادداشت پیدا نشد');
    this.db.prepare('DELETE FROM notes WHERE id=?').run(id);
    this.audit(this.actor(), 'delete', 'note', id, 'title', n.title, null);
    return this.listNotes();
  }
  /** آلارم‌های سررسیدشده (از جمله ازدست‌رفته هنگام بسته بودن برنامه)؛ همان لحظه «آلارم زده» علامت می‌خورند تا تکرار نشوند. */
  dueNoteAlarms(nowMs = Date.now()) {
    this.requireLoggedIn();
    const notes = this.all("SELECT * FROM notes WHERE status='active'").map((r: any) => this.noteRow(r));
    const due = dueAlarms(notes, nowMs);
    for (const n of due)
      this.db.prepare('UPDATE notes SET last_alarmed_at_ms=? WHERE id=?').run(nowMs, n.id);
    return { alarms: due, overdueCount: overdueCount(notes, nowMs) };
  }
  createCategory(name: string) {
    this.requirePerm('products', 'create');
    const clean = String(name ?? '').trim();
    if (!clean) throw new Error('نام دسته‌بندی را وارد کنید');
    const existing = this.one('SELECT * FROM categories WHERE name=?', clean);
    if (existing) return this.listCategories().find((c: any) => c.id === existing.id);
    const id = this.tx(() => {
      const cid = this.run('INSERT INTO categories(name,sort_order,active) VALUES (?,900,1)', clean);
      this.audit(this.actor(), 'create', 'category', cid, 'name', null, clean);
      return cid;
    });
    return this.listCategories().find((c: any) => c.id === id);
  }
  /** انتقال گروهی کالاها به یک دسته. */
  assignProductsCategory(productIds: number[], categoryId: number) {
    this.requirePerm('products', 'edit');
    const cat = this.one('SELECT * FROM categories WHERE id=?', categoryId);
    if (!cat) throw new Error('دسته‌بندی انتخاب‌شده وجود ندارد');
    const ids = [...new Set((productIds ?? []).map(Number).filter(Boolean))];
    if (!ids.length) throw new Error('کالایی انتخاب نشده است');
    this.tx(() => {
      for (const id of ids) {
        const before = this.one('SELECT category_id, category FROM products WHERE id=?', id);
        if (!before) continue;
        this.db.prepare('UPDATE products SET category_id=?, category=? WHERE id=?').run(cat.id, cat.name, id);
        this.audit(this.actor(), 'update', 'product', id, 'category', before.category ?? null, cat.name);
      }
    });
    return { updated: ids.length, categoryId: cat.id, categoryName: cat.name };
  }
  /** گزارش دسته‌بندی: تعداد کالا، ارزش موجودی، فروش و سود هر دسته. */
  categoryReport() {
    this.requirePerm('reports', 'view');
    const cats = this.listCategories();
    const sales = this.all(`SELECT p.category_id cid, COALESCE(SUM(dl.net_rials),0) net, COALESCE(SUM(dl.cost_rials),0) cost
      FROM document_lines dl JOIN documents d ON d.id=dl.document_id JOIN products p ON p.id=dl.product_id
      WHERE d.doc_type='sale' AND d.status='posted' GROUP BY p.category_id`);
    const saleBy = new Map(sales.map((r: any) => [r.cid, r]));
    return cats.map((c: any) => {
      const prods = this.all('SELECT id FROM products WHERE category_id=? AND active=1', c.id)
        .map((r: any) => this.getProduct(r.id));
      const s = saleBy.get(c.id);
      return { ...c, stockValueRials: prods.reduce((a: number, p: any) => a + p.stockValueRials, 0),
        lowStockCount: prods.filter((p: any) => p.stockQty <= (p.unit === 'weight' ? p.minStock * 1000 : p.minStock)).length,
        salesRials: Number(s?.net ?? 0), profitRials: this.hasSensitive('view_product_profit') ? Number(s?.net ?? 0) - Number(s?.cost ?? 0) : 0 };
    });
  }
  /** عکس انتخاب‌شده در فرم کالا را روی همین کامپیوتر ذخیره و مسیرش را برمی‌گرداند. */
  private saveProductPhoto(productId: number, imageDataUrl?: string | null): string | null {
    if (!imageDataUrl) return null;
    const m = /^data:(image\/(?:jpeg|png|webp|gif));base64,([A-Za-z0-9+/=]+)$/.exec(imageDataUrl.trim());
    if (!m) throw new Error('عکس کالا معتبر نیست؛ فقط JPG، PNG، WEBP یا GIF بگذارید');
    const buf = Buffer.from(m[2], 'base64');
    if (!buf.length) throw new Error('عکس کالا خالی است');
    if (buf.length > 5 * 1024 * 1024) throw new Error('حجم عکس کالا بیش از ۵ مگابایت است');
    const ext = m[1] === 'image/jpeg' ? '.jpg' : '.' + m[1].split('/')[1];
    const dir = this.productImageDir();
    fs.mkdirSync(dir, { recursive: true });
    const hash = createHash('sha1').update(buf).digest('hex').slice(0, 10);
    const target = path.join(dir, `local-${productId}-${hash}${ext}`);
    const tmp = target + '.tmp-' + randomUUID().slice(0, 8);
    fs.writeFileSync(tmp, buf); fs.renameSync(tmp, target);
    this.db.prepare('UPDATE products SET local_image_path=? WHERE id=?').run(target, productId);
    return target;
  }
  /**
   * انتشار کالا روی سایت با یک کلیک: ساخت یا به‌روزرسانی کالا و عکسش روی
   * pazelsalamati.ir از راه API همگام‌سازی (کلید اختصاصی). خطا فارسی برمی‌گردد
   * و کالای محلی سر جایش می‌ماند تا دوباره تلاش شود.
   */
  async publishProductToSite(productId: number, opts: SyncRunOptions & { baseUrl?: string; apiKey?: string } = {}) {
    this.requirePerm('products', 'edit');
    const p = this.getProductRaw(productId);
    const cat = p.categoryId ? this.one('SELECT name, site_category_id FROM categories WHERE id=?', p.categoryId) : null;
    const cfg = this.syncConfig(opts);
    let image: { fileName: string; mimeType: string; dataBase64: string } | null = null;
    if (p.localImagePath && fs.existsSync(p.localImagePath)) {
      const ext = path.extname(p.localImagePath).toLowerCase();
      const mime = ext === '.png' ? 'image/png' : ext === '.webp' ? 'image/webp' : ext === '.gif' ? 'image/gif' : 'image/jpeg';
      const buf = fs.readFileSync(p.localImagePath);
      if (buf.length > 5 * 1024 * 1024) throw new Error('حجم عکس کالا بیش از ۵ مگابایت است؛ عکس کوچک‌تری بگذارید');
      image = { fileName: path.basename(p.localImagePath), mimeType: mime, dataBase64: buf.toString('base64') };
    }
    let data: any;
    try {
      data = await this.syncRequest(cfg, '/api/accounting-sync/products', { method: 'POST', body: {
        localProductId: p.id, siteProductId: p.siteProductId ?? null, name: p.name,
        sitePriceToman: Math.round(p.sitePriceRials / 10),
        unitLabel: p.siteUnitLabel ?? (p.unit === 'weight' ? 'کیلوگرم' : 'عدد'),
        stockQuantity: p.unit === 'weight' ? Math.floor(Math.max(0, p.stockQty) / 1000) : Math.max(0, p.stockQty),
        siteCategoryId: cat?.site_category_id ?? null, categoryName: cat?.name ?? p.category ?? null,
        isActive: true, image,
      } }, opts.fetchFn);
    } catch (e: any) {
      if (e?.status === 401 || e?.status === 403) throw new Error('کلید API سایت اشتباه است؛ کالا روی سایت منتشر نشد');
      if (e?.kind === 'network') throw new Error('اتصال به سایت برقرار نشد؛ کالا در برنامه ذخیره شد ولی روی سایت منتشر نشد');
      throw new Error(this.sanitizeSyncError(e?.message || 'انتشار کالا روی سایت ناموفق بود', cfg.apiKey));
    }
    if (!data?.siteProductId) throw new Error('پاسخ سایت برای انتشار کالا کامل نبود');
    this.db.prepare('UPDATE products SET site_product_id=?, site_slug=?, site_image_url=COALESCE(?,site_image_url), site_synced_at=? WHERE id=?')
      .run(String(data.siteProductId), data.slug ?? null, data.imageUrl ?? null, new Date().toISOString(), productId);
    this.audit(this.actor(), 'publish_to_site', 'product', productId, 'site_product_id', p.siteProductId ?? null, String(data.siteProductId));
    return { ok: true, siteProductId: String(data.siteProductId), slug: data.slug ?? null,
      imageUrl: data.imageUrl ?? null, created: !!data.created,
      message: data.created ? 'کالا روی سایت ساخته شد' : 'کالا روی سایت به‌روز شد' };
  }
  createProduct(input: ProductInput): Product {
    this.requirePerm('products', 'create');
    assertInt(input.storePriceRials, 'storePriceRials'); assertInt(input.sitePriceRials, 'sitePriceRials');
    const cat = this.resolveCategory(input);
    const id = this.tx(() => {
      const pid = this.run('INSERT INTO products(name,barcode,unit,store_price_rials,site_price_rials,min_stock,tax_id,vat_rate_bp,category,category_id,purchase_price_rials,preferred_supplier_id,safety_stock,price_alert_threshold_bp) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
        input.name, input.barcode ?? null, input.unit, input.storePriceRials, input.sitePriceRials, input.minStock ?? 2, input.taxId ?? null, input.vatRateBp ?? 0, cat.name, cat.id, input.purchasePriceRials ?? 0,
        input.preferredSupplierId ?? null, input.safetyStock ?? 0, input.priceAlertThresholdBp ?? null);
      const codes = [...new Set([input.barcode, ...(input.barcodes ?? [])].filter(Boolean) as string[])];
      for (const c of codes) this.run('INSERT INTO product_barcodes(product_id,barcode) VALUES (?,?)', pid, c);
      this.audit(this.actor(), 'create', 'product', pid, 'name', null, input.name);
      return pid;
    });
    if (input.imageDataUrl) this.saveProductPhoto(id, input.imageDataUrl);
    return this.getProduct(id);
  }
  private getProductRaw(id: number): Product {
    const r = this.one('SELECT * FROM products WHERE id=?', id);
    if (!r) throw new Error('product not found');
    const s = this.stockOf(id);
    return { id: r.id, name: r.name, barcode: r.barcode, unit: r.unit, storePriceRials: r.store_price_rials, sitePriceRials: r.site_price_rials, minStock: r.min_stock, taxId: r.tax_id, vatRateBp: r.vat_rate_bp, category: r.category ?? null, categoryId: r.category_id ?? null, purchasePriceRials: r.purchase_price_rials ?? 0, preferredSupplierId: r.preferred_supplier_id ?? null, safetyStock: r.safety_stock ?? 0, priceAlertThresholdBp: r.price_alert_threshold_bp ?? null, barcodes: this.all('SELECT barcode FROM product_barcodes WHERE product_id=? ORDER BY id', id).map((x: any) => x.barcode), active: r.active, stockQty: s.qty, stockValueRials: s.valueRials, avgCostScaled: s.avgCostScaled,
      siteProductId: r.site_product_id ?? null, siteCategoryId: r.site_category_id ?? null, siteSlug: r.site_slug ?? null,
      siteStockQty: r.site_stock_qty ?? null, siteImageUrl: r.site_image_url ?? null, siteUnitLabel: r.site_unit_label ?? null,
      siteCompareAtPriceRials: r.site_compare_at_price_rials ?? null, siteSyncedAt: r.site_synced_at ?? null,
      localImagePath: r.local_image_path ?? null, imageSourceUrl: r.image_source_url ?? null };
  }
  /** نمای عمومی کالا؛ قیمت خرید و بهای تمام‌شده بدون مجوز حساس ماسک می‌شوند. */
  getProduct(id: number): Product {
    const p = this.getProductRaw(id);
    if (!this.hasSensitive('view_purchase_price')) p.purchasePriceRials = 0;
    if (!this.hasSensitive('view_cost')) { p.avgCostScaled = 0; p.stockValueRials = 0; }
    return p;
  }
  listProducts(): Product[] { return this.all('SELECT id FROM products WHERE active=1 ORDER BY name').map(r => this.getProduct(r.id)); }
  private partyValues(i: PartyInput): any[] {
    const fa2en = (v?: string) => (v ?? '').replace(/[۰-۹]/g, d => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(d))).replace(/[\s\-]/g, '');
    const name = (i.name ?? '').trim();
    if (!name) throw new Error('نام الزامی است');
    const mobile = fa2en(i.mobile);
    if (mobile && !/^09\d{9}$/.test(mobile)) throw new Error('شماره موبایل باید ۱۱ رقم و با ۰۹ شروع شود');
    const email = (i.email ?? '').trim();
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Error('ایمیل معتبر نیست');
    const postal = fa2en(i.postalCode);
    if (postal && !/^\d{10}$/.test(postal)) throw new Error('کد پستی باید ۱۰ رقم باشد');
    const national = fa2en(i.nationalId);
    if (national && !/^\d{10,11}$/.test(national)) throw new Error('کد ملی ۱۰ رقم و شناسه ملی ۱۱ رقم است');
    const economic = fa2en(i.economicCode);
    if (economic && !/^\d{10,14}$/.test(economic)) throw new Error('کد اقتصادی معتبر نیست');
    const iban = fa2en(i.iban).toUpperCase();
    if (iban && !/^IR\d{24}$/.test(iban)) throw new Error('شبا باید با IR و ۲۴ رقم باشد');
    const clean = (v?: string) => { const s = (v ?? '').trim(); return s || null; };
    return [name, i.partyType === 'company' ? 'company' : 'individual', clean(i.phone), mobile || null, email || null,
      clean(i.contactName), clean(i.address), clean(i.city), postal || null, national || null, economic || null,
      clean(i.registrationNumber), iban || null, clean(i.accountNumber),
      ['cash', 'credit', 'cheque'].includes(i.paymentTerms ?? '') ? i.paymentTerms : 'cash',
      Math.max(0, Math.round(i.paymentTermDays ?? 0)), Math.max(0, Math.round(i.creditLimitRials ?? 0)),
      clean(i.notes), i.active === false ? 0 : 1];
  }
  private static PARTY_COLS = 'name,party_type,phone,mobile,email,contact_name,address,city,postal_code,national_id,economic_code,registration_number,iban,account_number,payment_terms,payment_term_days,credit_limit_rials,notes,active';
  createCustomer(i: PartyInput): number {
    this.requirePerm('parties', 'create');
    const id = this.run(`INSERT INTO customers(${AccountingService.PARTY_COLS}) VALUES (${'?,'.repeat(18)}?)`, ...this.partyValues(i));
    this.audit(this.actor(), 'create', 'customer', id, 'name', null, i.name.trim());
    return id;
  }
  createSupplier(i: PartyInput): number {
    this.requirePerm('parties', 'create');
    const id = this.run(`INSERT INTO suppliers(${AccountingService.PARTY_COLS}) VALUES (${'?,'.repeat(18)}?)`, ...this.partyValues(i));
    this.audit(this.actor(), 'create', 'supplier', id, 'name', null, i.name.trim());
    return id;
  }
  private updateParty(table: 'customers' | 'suppliers', entity: string, id: number, i: PartyInput): number {
    const before = this.one(`SELECT * FROM ${table} WHERE id=?`, id);
    if (!before) throw new Error(entity === 'supplier' ? 'تأمین‌کننده وجود ندارد' : 'مشتری وجود ندارد');
    const cols = AccountingService.PARTY_COLS.split(',');
    const values = this.partyValues(i);
    this.tx(() => {
      this.db.prepare(`UPDATE ${table} SET ${cols.map(c => c + '=?').join(',')} WHERE id=?`).run(...values, id);
      const after = Object.fromEntries(cols.map((c, idx) => [c, values[idx]]));
      this.auditDiff(entity, id, before, after, cols);
    });
    return id;
  }
  updateCustomer(id: number, i: PartyInput): number { this.requirePerm('parties', 'edit'); return this.updateParty('customers', 'customer', id, i); }
  updateSupplier(id: number, i: PartyInput): number { this.requirePerm('parties', 'edit'); return this.updateParty('suppliers', 'supplier', id, i); }
  listCustomers() { return this.all('SELECT * FROM customers ORDER BY name'); }
  listSuppliers() { return this.all('SELECT * FROM suppliers ORDER BY name'); }
  listBankAccounts(includeInactive = false) {
    const rows = this.all(`SELECT * FROM bank_accounts ${includeInactive ? '' : 'WHERE active=1'} ORDER BY id`);
    return rows.map((r: any) => {
      const allowed = r.kind === 'cash' ? this.hasSensitive('view_cashbox_balance') : this.hasSensitive('view_bank_balance');
      return allowed ? r : { ...r, account_number: null, iban: null, account_holder: null };
    });
  }

  stockOf(productId: number): { qty: number; valueRials: number; avgCostScaled: number } {
    const r = this.one('SELECT COALESCE(SUM(qty),0) q, COALESCE(SUM(amount_rials),0) v FROM stock_movements WHERE product_id=?', productId);
    const qty = Number(r.q), valueRials = Number(r.v);
    return { qty, valueRials, avgCostScaled: qty > 0 ? Math.round((valueRials * COST_SCALE) / qty) : 0 };
  }
  lowStock(): Product[] { return this.listProducts().filter(p => p.stockQty <= (p.unit === 'weight' ? p.minStock * 1000 : p.minStock)); }

  // ---------- helpers ----------
  private nextNumber(docType: string): number { return Number(this.one('SELECT COALESCE(MAX(doc_number),0)+1 n FROM documents WHERE doc_type=?', docType).n); }
  private insertDocument(docType: string, dateIso: string, partyType: string | null, partyId: number | null, fields: Partial<Record<string, number>>, reversalOf: number | null, note?: string, extra: Record<string, unknown> = {}): number {
    const id = this.run(`INSERT INTO documents(doc_type,doc_number,date_iso,party_type,party_id,gross_rials,discount_percent_bp,discount_amount_rials,shipping_rials,freight_rials,total_rials,reversal_of,note,
      supplier_invoice_no,invoice_date_iso,received_date_iso,due_date_iso,payment_terms,vat_rials,attachment_path,finalized_at,finalized_by)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`, docType, this.nextNumber(docType), dateIso, partyType, partyId,
      fields.gross ?? 0, fields.discountPercentBp ?? 0, fields.discountAmount ?? 0, fields.shipping ?? 0, fields.freight ?? 0, fields.total ?? 0, reversalOf, note ?? null,
      extra.supplierInvoiceNo ?? null, extra.invoiceDateIso ?? null, extra.receivedDateIso ?? null, extra.dueDateIso ?? null,
      extra.paymentTerms ?? null, extra.vatRials ?? 0, extra.attachmentPath ?? null, new Date().toISOString(), this.actor());
    this.audit(this.actor(), 'create', 'document', id, 'doc_type', null, docType);
    return id;
  }
  private journal(documentId: number | null, dateIso: string, description: string, lines: JLine[]): number {
    const clean = lines.filter(l => (l.debit ?? 0) !== 0 || (l.credit ?? 0) !== 0);
    const d = clean.reduce((s, l) => s + (l.debit ?? 0), 0), c = clean.reduce((s, l) => s + (l.credit ?? 0), 0);
    if (d !== c) throw new Error(`journal not balanced: debit ${d} != credit ${c}`);
    if (clean.length === 0) return 0;
    for (const l of clean) {
      const acc = this.one('SELECT tafzili_type FROM accounts WHERE code=?', l.account);
      if (!acc) throw new Error(`unknown account ${l.account}`);
      if (acc.tafzili_type && l.tafziliType !== acc.tafzili_type) throw new Error(`account ${l.account} requires tafzili ${acc.tafzili_type}`);
    }
    const entryId = this.run('INSERT INTO journal_entries(document_id,date_iso,description) VALUES (?,?,?)', documentId, dateIso, description);
    for (const l of clean) this.run('INSERT INTO journal_lines(entry_id,account_code,tafzili_type,tafzili_id,debit_rials,credit_rials) VALUES (?,?,?,?,?,?)', entryId, l.account, l.tafziliType ?? null, l.tafziliId ?? null, l.debit ?? 0, l.credit ?? 0);
    return entryId;
  }
  private paymentAccount(p: PaymentInput): JLine {
    if (p.method === 'offset') return { account: '7010' }; // تهاتر/تخفیف تسویه
    if (p.method === 'cash') return { account: '1010', tafziliType: 'bank', tafziliId: p.bankAccountId ?? 3 };
    return { account: '1020', tafziliType: 'bank', tafziliId: p.bankAccountId ?? 1 };
  }
  private recordPayments(documentId: number, partyType: string | null, partyId: number | null, dateIso: string, payments: PaymentInput[]): number {
    let sum = 0;
    for (const p of payments) {
      assertInt(p.amountRials, 'payment amount'); if (p.amountRials <= 0) throw new Error('payment must be positive');
      const pid = this.run('INSERT INTO payments(document_id,party_type,party_id,method,amount_rials,bank_account_id,date_iso,created_by,created_at) VALUES (?,?,?,?,?,?,?,?,?)',
        documentId, partyType, partyId, p.method, p.amountRials, p.bankAccountId ?? (p.method === 'cash' ? 3 : 1), p.dateIso ?? dateIso, this.actor(), new Date().toISOString());
      const doc = this.one('SELECT doc_type FROM documents WHERE id=?', documentId);
      if (doc && ['purchase', 'sale'].includes(doc.doc_type))
        this.run('INSERT OR IGNORE INTO payment_allocations(payment_id,document_id,amount_rials) VALUES (?,?,?)', pid, documentId, p.amountRials);
      sum += p.amountRials;
    }
    return sum;
  }
  /** Allocate an integer total across weights exactly (largest remainder). */
  static allocate(total: number, weights: number[]): number[] {
    const w = weights.reduce((s, x) => s + x, 0);
    if (w === 0) return weights.map(() => 0);
    const raw = weights.map(x => (total * x) / w);
    const base = raw.map(Math.floor);
    let rest = total - base.reduce((s, x) => s + x, 0);
    const order = raw.map((r, i) => [r - base[i], i] as const).sort((a, b) => b[0] - a[0]);
    for (const [, i] of order) { if (rest <= 0) break; base[i]++; rest--; }
    return base;
  }

  // ---------- sale ----------
  postSale(input: SaleInput): number { this.requirePerm('sales', 'finalize'); return this.tx(() => this.postSaleInner(input)); }
  /** ثبت فروش داخل تراکنش جاری؛ سفارش سایت با پرداخت درگاه و شناسهٔ سفارش می‌آید. */
  private postSaleInner(input: SaleInput, internal: { siteOrderId?: string; gatewayPaidRials?: number } = {}): number {
      const date = input.dateIso ?? today();
      if (!input.lines.length) throw new Error('sale needs at least one line');
      const prepared = input.lines.map(l => {
        const p = this.getProduct(l.productId);
        const price = l.unitPriceRials ?? p.storePriceRials;
        const { qtyBase, gross } = this.lineQtyAmount(l, p, price);
        const pctDisc = Math.round((gross * (input.discountPercentBp ?? 0)) / 10000);
        return { p, qty: qtyBase, unitId: l.unitId ?? null, price, gross, pctDisc, afterPct: gross - pctDisc };
      });
      const amountDisc = input.discountAmountRials ?? 0; assertInt(amountDisc, 'discountAmountRials');
      const alloc = AccountingService.allocate(amountDisc, prepared.map(x => x.afterPct));
      const gross = prepared.reduce((s, x) => s + x.gross, 0);
      const discount = prepared.reduce((s, x) => s + x.pctDisc, 0) + amountDisc;
      const shipping = input.shippingRials ?? 0;
      const total = gross - discount + shipping;
      if (total < 0) throw new Error('sale total cannot be negative');
      const payments = input.payments ?? [];
      const gatewayPaid = internal.gatewayPaidRials ?? 0;
      const paid = payments.reduce((s, p) => s + p.amountRials, 0) + gatewayPaid;
      const credit = total - paid;
      if (credit < 0) throw new Error('payments exceed sale total');
      if (credit > 0 && !input.customerId) throw new Error('credit sale requires a customer');
      if (!internal.siteOrderId) {
        this.checkDocDate(date);
        this.checkInvoiceCap(total);
        for (const pay of payments) this.checkPaymentCap(pay.amountRials);
        if (discount > 0) {
          this.requireSensitive('apply_discount');
          const capBp = this.currentLimits().maxDiscountBp;
          if (capBp > 0 && gross > 0 && Math.round((discount * 10000) / gross) > capBp)
            throw new Error('تخفیف از سقف مجاز شما بیشتر است');
        }
        if (credit > 0) this.requireSensitive('credit_sale');
        for (const x of prepared) {
          if (x.price < x.p.storePriceRials) this.requireSensitive('sell_below_price');
          if (x.qty > this.stockOf(x.p.id).qty) this.requireSensitive('sell_negative_stock');
        }
      }
      const docId = this.insertDocument('sale', date, input.customerId ? 'customer' : null, input.customerId ?? null,
        { gross, discountPercentBp: input.discountPercentBp ?? 0, discountAmount: amountDisc, shipping, total }, null, input.note);
      if (internal.siteOrderId)
        this.db.prepare('UPDATE documents SET site_order_id=? WHERE id=?').run(internal.siteOrderId, docId);
      let cogs = 0;
      prepared.forEach((x, i) => {
        const stock = this.stockOf(x.p.id);
        const cost = x.qty >= stock.qty && stock.qty > 0 ? stock.valueRials : Math.round((x.qty * stock.avgCostScaled) / COST_SCALE);
        cogs += cost;
        const net = x.afterPct - alloc[i];
        const lineId = this.run('INSERT INTO document_lines(document_id,product_id,qty,unit_price_rials,gross_rials,discount_rials,net_rials,cost_rials,unit_id,qty_base) VALUES (?,?,?,?,?,?,?,?,?,?)',
          docId, x.p.id, x.qty, x.price, x.gross, x.pctDisc + alloc[i], net, cost, x.unitId, x.qty);
        this.run('INSERT INTO stock_movements(product_id,document_id,document_line_id,qty,unit_cost_scaled,amount_rials,movement_type) VALUES (?,?,?,?,?,?,?)',
          x.p.id, docId, lineId, -x.qty, stock.avgCostScaled, -cost, 'sale');
      });
      this.recordPayments(docId, input.customerId ? 'customer' : null, input.customerId ?? null, date, payments);
      if (gatewayPaid > 0) {
        // پرداخت آنلاین سایت: پول هنوز در بانک نیست؛ مطالبات از درگاه (۱۰۵۰) است و فاکتور تسویه‌شده حساب می‌شود.
        const pid = this.run(`INSERT INTO payments(document_id,party_type,party_id,method,amount_rials,bank_account_id,date_iso,note,created_by,created_at)
          VALUES (?,NULL,NULL,'card_to_card',?,NULL,?,?,?,?)`,
          docId, gatewayPaid, date, `پرداخت آنلاین سایت ${internal.siteOrderId ?? ''}`.trim(), this.actor(), new Date().toISOString());
        this.run('INSERT OR IGNORE INTO payment_allocations(payment_id,document_id,amount_rials) VALUES (?,?,?)', pid, docId, gatewayPaid);
      }
      const jl: JLine[] = payments.map(p => p.method === 'offset' ? { account: '4020', debit: p.amountRials } : { ...this.paymentAccount(p), debit: p.amountRials });
      if (gatewayPaid > 0) jl.push({ account: '1050', debit: gatewayPaid });
      if (credit > 0) jl.push({ account: '1030', tafziliType: 'customer', tafziliId: input.customerId, debit: credit });
      if (discount > 0) jl.push({ account: '4020', debit: discount });
      jl.push({ account: '4010', credit: gross });
      if (shipping > 0) jl.push({ account: '4030', credit: shipping });
      jl.push({ account: '5010', debit: cogs }, { account: '1040', credit: cogs });
      this.journal(docId, date, internal.siteOrderId ? 'فروش سایت' : 'فروش', jl);
      this.queueStockSync(prepared.map(x => x.p.id), docId);
      return docId;
  }

  // ---------- purchase ----------
  /** هشدار افزایش قیمت خرید و حاشیه سود جدید؛ قیمت فروش هرگز خودکار عوض نمی‌شود. */
  checkPurchasePrices(lines: DocLineInput[]) {
    this.requireSensitive('view_purchase_price');
    return lines.map(l => {
      const p = this.getProductRaw(l.productId);
      const prev = p.purchasePriceRials;
      const price = l.unitPriceRials ?? 0;
      const thresholdBp = p.priceAlertThresholdBp ?? Number(this.getSetting('price_alert_threshold_bp', '500'));
      const riseBp = prev > 0 ? Math.round(((price - prev) * 10000) / prev) : 0;
      const margin = (sale: number) => price > 0 ? Math.round(((sale - price) * 10000) / sale) : 0;
      return { productId: p.id, name: p.name, previousPriceRials: prev, newPriceRials: price, riseBp,
        thresholdBp, warn: prev > 0 && riseBp > thresholdBp,
        storeMarginBp: margin(p.storePriceRials), siteMarginBp: margin(p.sitePriceRials),
        storePriceRials: p.storePriceRials, sitePriceRials: p.sitePriceRials };
    });
  }
  postPurchase(input: PurchaseInput): number {
    this.requirePerm('purchases', 'finalize');
    return this.tx(() => {
      const date = input.dateIso ?? today();
      if (!input.lines.length) throw new Error('purchase needs at least one line');
      const supplier = this.one('SELECT * FROM suppliers WHERE id=?', input.supplierId);
      if (!supplier) throw new Error('تأمین‌کننده وجود ندارد');
      if (input.supplierInvoiceNo) {
        const dup = this.one(`SELECT id, doc_number FROM documents WHERE doc_type='purchase' AND party_id=? AND supplier_invoice_no=? AND status<>'void'`,
          input.supplierId, input.supplierInvoiceNo);
        if (dup) throw new Error(`شماره فاکتور تأمین‌کننده تکراری است؛ قبلاً در سند خرید شماره ${dup.doc_number} ثبت شده`);
      }
      const warnings = this.checkPurchasePrices(input.lines);
      const prepared = input.lines.map(l => {
        const p = this.getProduct(l.productId);
        if (l.unitPriceRials === undefined) throw new Error('purchase line needs unit price');
        const { qtyBase: invoicedQty, gross: invoicedGross } = this.lineQtyAmount(l, p, l.unitPriceRials);
        const receivedQty = l.receivedQty ?? invoicedQty;
        assertInt(receivedQty, 'receivedQty');
        if (receivedQty < 0) throw new Error('مقدار دریافتی نمی‌تواند منفی باشد');
        // مبلغ قابل پرداخت و موجودی بر اساس مقدار دریافتی واقعی است؛ مغایرت جدا ثبت می‌شود.
        const gross = invoicedQty > 0 ? Math.round((invoicedGross * receivedQty) / invoicedQty) : 0;
        const lineDiscount = l.discountRials ?? 0; assertInt(lineDiscount, 'discountRials');
        const vatRateBp = l.vatRateBp ?? p.vatRateBp ?? 0;
        const vat = Math.round(((gross - lineDiscount) * vatRateBp) / 10000);
        return { p, qty: receivedQty, invoicedQty, unitId: l.unitId ?? null, price: l.unitPriceRials,
          gross, lineDiscount, vatRateBp, vat, supplierCode: l.supplierCode };
      });
      const gross = prepared.reduce((s, x) => s + x.gross, 0);
      const lineDiscounts = prepared.reduce((s, x) => s + x.lineDiscount, 0);
      const overallDiscount = input.discountAmountRials ?? 0; assertInt(overallDiscount, 'discountAmountRials');
      const discountAlloc = AccountingService.allocate(overallDiscount, prepared.map(x => Math.max(0, x.gross - x.lineDiscount)));
      const freight = input.freightRials ?? 0; assertInt(freight, 'freightRials');
      const freightAlloc = AccountingService.allocate(freight, prepared.map(x => Math.max(0, x.gross - x.lineDiscount)));
      const vatTotal = prepared.reduce((s, x) => s + x.vat, 0);
      const inventoryTotal = gross - lineDiscounts - overallDiscount + freight;
      const total = inventoryTotal + vatTotal;
      if (total < 0) throw new Error('purchase total cannot be negative');
      const payments = input.payments ?? [];
      const paid = payments.reduce((s, p) => s + p.amountRials, 0);
      // پرداخت چندبخشی: چک تکی قدیمی (سازگاری) + فهرست چک‌های تازه؛ همه به همین فاکتور وصل‌اند.
      const cheques = [...(input.cheque ? [input.cheque] : []), ...(input.cheques ?? [])];
      for (const c of cheques) {
        assertInt(c.amountRials, 'cheque amount');
        if (c.amountRials <= 0) throw new Error('مبلغ چک باید مثبت باشد');
        if (!c.dueDateIso) throw new Error('تاریخ سررسید چک را وارد کنید');
      }
      const chequeAmount = cheques.reduce((s, c) => s + c.amountRials, 0);
      const credit = total - paid - chequeAmount;
      if (credit < 0) throw new Error('پرداخت‌ها و چک‌ها از مبلغ خرید بیشتر است');
      this.checkDocDate(date);
      if (input.invoiceDateIso && input.invoiceDateIso !== today()) this.requireSensitive('change_doc_date');
      this.checkInvoiceCap(total);
      for (const pay of payments) this.checkPaymentCap(pay.amountRials);
      for (const c of cheques) this.checkPaymentCap(c.amountRials);
      const terms = input.paymentTerms ?? supplier.payment_terms ?? 'cash';
      const dueDate = input.dueDateIso ?? (terms === 'cash' ? date
        : new Date(new Date(date + 'T12:00:00').getTime() + (supplier.payment_term_days ?? 0) * 86400000).toISOString().slice(0, 10));
      const docId = this.insertDocument('purchase', date, 'supplier', input.supplierId,
        { gross, discountAmount: lineDiscounts + overallDiscount, freight, total }, null, input.note, {
          supplierInvoiceNo: input.supplierInvoiceNo ?? null, invoiceDateIso: input.invoiceDateIso ?? date,
          receivedDateIso: input.receivedDateIso ?? date, dueDateIso: dueDate, paymentTerms: terms,
          vatRials: vatTotal,
          attachmentPath: input.attachmentPath ?? (input.attachmentPaths?.length ? input.attachmentPaths.join('\n') : null),
        });
      prepared.forEach((x, i) => {
        const amount = x.gross - x.lineDiscount - discountAlloc[i] + freightAlloc[i]; // بهای تمام‌شده واقعی، بدون مالیات
        const unitCostScaled = x.qty > 0 ? Math.round((amount * COST_SCALE) / x.qty) : scaledCostPerQty(x.price, x.p.unit);
        const lineId = this.run(`INSERT INTO document_lines(document_id,product_id,qty,unit_price_rials,gross_rials,discount_rials,net_rials,cost_rials,freight_rials,unit_id,qty_base,invoiced_qty,received_qty,vat_rate_bp,vat_rials)
          VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
          docId, x.p.id, x.qty, x.price, x.gross, x.lineDiscount + discountAlloc[i], amount, amount, freightAlloc[i],
          x.unitId, x.qty, x.invoicedQty, x.qty, x.vatRateBp, x.vat);
        if (x.qty > 0) this.run('INSERT INTO stock_movements(product_id,document_id,document_line_id,qty,unit_cost_scaled,amount_rials,movement_type) VALUES (?,?,?,?,?,?,?)',
          x.p.id, docId, lineId, x.qty, unitCostScaled, amount, 'purchase');
        this.db.prepare('UPDATE products SET purchase_price_rials=? WHERE id=?').run(x.price, x.p.id);
        this.db.prepare(`INSERT INTO supplier_products(supplier_id,product_id,supplier_code,last_price_rials,last_purchase_date_iso) VALUES (?,?,?,?,?)
          ON CONFLICT(supplier_id,product_id) DO UPDATE SET supplier_code=COALESCE(excluded.supplier_code,supplier_products.supplier_code),
          last_price_rials=excluded.last_price_rials, last_purchase_date_iso=excluded.last_purchase_date_iso`)
          .run(input.supplierId, x.p.id, x.supplierCode ?? null, x.price, date);
      });
      // هر ردیف پرداخت به همین فاکتور تخصیص می‌یابد (payment_allocations) و هر چک به سند وصل است.
      this.recordPayments(docId, 'supplier', input.supplierId, date, payments);
      for (const c of cheques) this.insertChequeFull(c, 'supplier', input.supplierId, docId, date);
      const jl: JLine[] = [{ account: '1040', debit: inventoryTotal }];
      if (vatTotal > 0) jl.push({ account: '2040', debit: vatTotal });
      for (const p of payments) jl.push({ ...this.paymentAccount(p), credit: p.amountRials });
      for (const c of cheques) jl.push({ account: '2020', tafziliType: 'supplier', tafziliId: input.supplierId, credit: c.amountRials });
      if (credit > 0) jl.push({ account: '2010', tafziliType: 'supplier', tafziliId: input.supplierId, credit: credit });
      this.journal(docId, date, 'خرید', jl);
      // پیشنهاد قیمت فروش برای افزایش قیمت بیش از آستانه؛ فقط با تأیید کاربر اعمال می‌شود.
      for (const w of warnings) if (w.warn && w.previousPriceRials > 0) {
        const ratio = w.newPriceRials / w.previousPriceRials;
        this.run(`INSERT INTO price_suggestions(product_id,document_id,old_store_price_rials,new_store_price_rials,old_site_price_rials,new_site_price_rials,reason)
          VALUES (?,?,?,?,?,?,?)`, w.productId, docId, w.storePriceRials, Math.round(w.storePriceRials * ratio),
          w.sitePriceRials, Math.round(w.sitePriceRials * ratio),
          `افزایش قیمت خرید ${(w.riseBp / 100).toFixed(1)}٪؛ حفظ حاشیه سود قبلی`);
      }
      this.queueStockSync(prepared.map(x => x.p.id), docId);
      return docId;
    });
  }
  listPriceSuggestions(status = 'pending') {
    return this.all(`SELECT ps.*, p.name product_name FROM price_suggestions ps JOIN products p ON p.id=ps.product_id
      WHERE ps.status=? ORDER BY ps.id DESC`, status);
  }
  decidePriceSuggestion(id: number, approve: boolean, userId?: number): void {
    this.requireManager('decide_price');
    if (approve) this.requireSensitive('change_sale_price');
    userId = userId ?? this.actor();
    this.tx(() => {
      const s = this.one('SELECT * FROM price_suggestions WHERE id=?', id);
      if (!s || s.status !== 'pending') throw new Error('پیشنهاد قیمت در انتظار تصمیم نیست');
      if (approve) {
        this.db.prepare('UPDATE products SET store_price_rials=?, site_price_rials=? WHERE id=?')
          .run(s.new_store_price_rials, s.new_site_price_rials, s.product_id);
        this.audit(userId, 'update', 'product', s.product_id, 'store_price_rials', s.old_store_price_rials, s.new_store_price_rials);
        this.audit(userId, 'update', 'product', s.product_id, 'site_price_rials', s.old_site_price_rials, s.new_site_price_rials);
        const prod = this.getProduct(s.product_id);
        this.queueSyncEvent('price_changed', 'product', s.product_id, { productId: s.product_id, siteProductId: prod.siteProductId ?? null, barcode: prod.barcode, unit: prod.unit, sitePriceRials: s.new_site_price_rials, previousSitePriceRials: s.old_site_price_rials, approved: true });
      }
      this.db.prepare('UPDATE price_suggestions SET status=?, decided_by=?, decided_at=? WHERE id=?')
        .run(approve ? 'approved' : 'rejected', userId, new Date().toISOString(), id);
    });
  }

  // ---------- returns ----------
  postSalesReturn(input: ReturnInput): number { this.requirePerm('sales', 'reverse'); return this.postReturn(input, 'sales_return'); }
  postPurchaseReturn(input: ReturnInput): number { this.requirePerm('purchases', 'reverse'); return this.postReturn(input, 'purchase_return'); }
  private postReturn(input: ReturnInput, kind: 'sales_return' | 'purchase_return'): number {
    return this.tx(() => {
      const date = input.dateIso ?? today();
      const orig = this.one('SELECT * FROM documents WHERE id=?', input.originalDocumentId);
      if (!orig) throw new Error('original document not found');
      const expected = kind === 'sales_return' ? 'sale' : 'purchase';
      if (orig.doc_type !== expected) throw new Error(`return must reference a ${expected} document`);
      if (!input.lines.length) throw new Error('return needs at least one line');
      let total = 0; let costTotal = 0; let defectiveCost = 0;
      const rows = input.lines.map(l => {
        if (!(l.qty > 0)) throw new Error('return qty must be positive');
        const ol = this.one('SELECT * FROM document_lines WHERE document_id=? AND product_id=?', orig.id, l.productId);
        if (!ol) throw new Error('product not on original document');
        const already = Number(this.one(`SELECT COALESCE(SUM(dl.qty),0) q FROM document_lines dl JOIN documents d ON d.id=dl.document_id
          WHERE d.doc_type=? AND d.reversal_of=? AND dl.product_id=?`, kind, orig.id, l.productId).q);
        if (already + l.qty > ol.qty) throw new Error('return qty exceeds original qty');
        const p = this.getProduct(l.productId);
        // Sales return re-enters at original sale cost; purchase return leaves at its purchase cost.
        const amount = Math.round((ol.net_rials * l.qty) / ol.qty);
        const cost = Math.round((ol.cost_rials * l.qty) / ol.qty);
        total += amount; costTotal += cost;
        // کالای معیوب برگشتی از فروش به موجودی قابل فروش برنمی‌گردد.
        const defective = kind === 'sales_return' && l.condition === 'defective';
        if (defective) defectiveCost += cost;
        return { p, qty: l.qty, price: ol.unit_price_rials, amount, cost, defective };
      });
      const payments = input.payments ?? [];
      const paid = payments.reduce((s, p) => s + p.amountRials, 0);
      const remainder = total - paid;
      if (remainder < 0) throw new Error('refund exceeds return total');
      const docId = this.insertDocument(kind, date, orig.party_type, orig.party_id, { gross: total, total }, orig.id, input.note);
      for (const r of rows) {
        const lineId = this.run('INSERT INTO document_lines(document_id,product_id,qty,unit_price_rials,gross_rials,discount_rials,net_rials,cost_rials) VALUES (?,?,?,?,?,0,?,?)',
          docId, r.p.id, r.qty, r.price, r.amount, r.amount, r.cost);
        if (!r.defective) {
          const sign = kind === 'sales_return' ? 1 : -1;
          const moveAmount = kind === 'sales_return' ? r.cost : -r.cost;
          this.run('INSERT INTO stock_movements(product_id,document_id,document_line_id,qty,unit_cost_scaled,amount_rials,movement_type) VALUES (?,?,?,?,?,?,?)',
            r.p.id, docId, lineId, sign * r.qty, r.qty ? Math.round((r.cost * COST_SCALE) / r.qty) : 0, moveAmount, kind);
        }
      }
      this.recordPayments(docId, orig.party_type, orig.party_id, date, payments);
      const jl: JLine[] = [];
      if (kind === 'sales_return') {
        jl.push({ account: '4020', debit: total });
        for (const p of payments) jl.push({ ...this.paymentAccount(p), credit: p.amountRials });
        if (remainder > 0) {
          if (!orig.party_id) throw new Error('unpaid sales return needs original customer');
          jl.push({ account: '1030', tafziliType: 'customer', tafziliId: orig.party_id, credit: remainder });
        }
        // بخش سالم به انبار برمی‌گردد؛ بهای بخش معیوب ضایعات می‌شود، نه موجودی.
        if (costTotal - defectiveCost > 0) jl.push({ account: '1040', debit: costTotal - defectiveCost });
        if (defectiveCost > 0) jl.push({ account: '6030', debit: defectiveCost });
        jl.push({ account: '5010', credit: costTotal });
      } else {
        for (const p of payments) jl.push({ ...this.paymentAccount(p), debit: p.amountRials });
        if (remainder > 0) jl.push({ account: '2010', tafziliType: 'supplier', tafziliId: orig.party_id, debit: remainder });
        jl.push({ account: '1040', credit: costTotal });
        if (total !== costTotal) jl.push(total > costTotal ? { account: '7010', credit: total - costTotal } : { account: '6030', debit: costTotal - total });
      }
      this.journal(docId, date, kind === 'sales_return' ? 'برگشت از فروش' : 'برگشت خرید', jl);
      this.queueStockSync(rows.map(r => r.p.id), docId);
      return docId;
    });
  }

  // ---------- reversal (only correction path; posted docs are immutable) ----------
  reverseDocument(documentId: number, reason?: string, dateIso?: string): number {
    const origDoc = this.one('SELECT doc_type FROM documents WHERE id=?', documentId);
    if (origDoc) this.requirePerm(this.docModule(origDoc.doc_type), 'reverse');
    this.requirePerm('journal_docs', 'reverse');
    return this.tx(() => {
      const date = dateIso ?? today();
      const orig = this.one('SELECT * FROM documents WHERE id=?', documentId);
      if (!orig) throw new Error('document not found');
      if (orig.status === 'reversed') throw new Error('document already reversed');
      if (orig.status === 'draft' || orig.status === 'void') throw new Error('پیش‌نویس یا سند باطل برگشت نمی‌خورد');
      if (String(orig.doc_type).endsWith('_reversal')) throw new Error('a reversal cannot be reversed');
      const docId = this.insertDocument(orig.doc_type + '_reversal', date, orig.party_type, orig.party_id,
        { gross: orig.gross_rials, discountAmount: orig.discount_amount_rials, shipping: orig.shipping_rials, freight: orig.freight_rials, total: orig.total_rials }, orig.id, reason?.trim() ? 'ابطال سند: ' + reason.trim() : 'سند برگشتی');
      for (const ol of this.all('SELECT * FROM document_lines WHERE document_id=?', orig.id)) {
        const lineId = this.run('INSERT INTO document_lines(document_id,product_id,qty,unit_price_rials,gross_rials,discount_rials,net_rials,cost_rials,freight_rials) VALUES (?,?,?,?,?,?,?,?,?)',
          docId, ol.product_id, ol.qty, ol.unit_price_rials, ol.gross_rials, ol.discount_rials, ol.net_rials, ol.cost_rials, ol.freight_rials);
        const mv = this.one('SELECT * FROM stock_movements WHERE document_id=? AND document_line_id=?', orig.id, ol.id);
        if (mv) this.run('INSERT INTO stock_movements(product_id,document_id,document_line_id,qty,unit_cost_scaled,amount_rials,movement_type) VALUES (?,?,?,?,?,?,?)',
          ol.product_id, docId, lineId, -mv.qty, mv.unit_cost_scaled, -mv.amount_rials, 'reversal');
      }
      for (const e of this.all('SELECT * FROM journal_entries WHERE document_id=?', orig.id)) {
        const lines = this.all('SELECT * FROM journal_lines WHERE entry_id=?', e.id)
          .map(l => ({ account: l.account_code, tafziliType: l.tafzili_type, tafziliId: l.tafzili_id, debit: l.credit_rials, credit: l.debit_rials }));
        this.journal(docId, date, 'برگشت: ' + e.description, lines);
      }
      this.db.prepare("UPDATE documents SET status='reversed', reversed_by=?, void_reason=?, voided_at=datetime('now'), voided_by=? WHERE id=?")
        .run(docId, reason?.trim() || null, this.actor(), orig.id);
      this.audit(this.actor(), 'reverse', 'document', orig.id, 'status', 'posted', 'reversed');
      if (reason?.trim()) this.audit(this.actor(), 'void', 'document', orig.id, 'void_reason', null, reason.trim());
      this.queueSyncEvent('document_reversed', 'document', orig.id, { documentId: orig.id, reversalId: docId });
      this.queueStockSync(this.all('SELECT DISTINCT product_id FROM document_lines WHERE document_id=?', orig.id).map((r: any) => r.product_id), docId);
      return docId;
    });
  }


  // ---------- پیش‌نویس و ابطال (ابطال سند نهایی فقط با سند برگشتی) ----------
  createDraft(docType: 'purchase' | 'sale', payload: PurchaseInput | SaleInput, dateIso?: string): number {
    this.requirePerm(this.docModule(docType), 'create');
    return this.tx(() => {
      const date = dateIso ?? (payload as any).dateIso ?? today();
      const partyType = docType === 'purchase' ? 'supplier' : ((payload as SaleInput).customerId ? 'customer' : null);
      const partyId = docType === 'purchase' ? (payload as PurchaseInput).supplierId : ((payload as SaleInput).customerId ?? null);
      const id = this.run(`INSERT INTO documents(doc_type,doc_number,date_iso,party_type,party_id,status,payload_json,note)
        VALUES (?,?,?,?,?,'draft',?,?)`, docType, this.nextNumber(docType), date, partyType, partyId,
        JSON.stringify(payload), (payload as any).note ?? null);
      for (const l of payload.lines ?? []) {
        const p = this.getProduct(l.productId);
        const price = l.unitPriceRials ?? p.storePriceRials;
        const { qtyBase, gross } = this.lineQtyAmount(l, p, price);
        this.run(`INSERT INTO document_lines(document_id,product_id,qty,unit_price_rials,gross_rials,discount_rials,net_rials,cost_rials,unit_id,qty_base,invoiced_qty,received_qty)
          VALUES (?,?,?,?,?,0,?,0,?,?,?,?)`, id, p.id, qtyBase, price, gross, gross, l.unitId ?? null, qtyBase,
          l.invoicedQty ?? qtyBase, l.receivedQty ?? qtyBase);
      }
      this.audit(this.actor(), 'create', 'document', id, 'status', null, 'draft');
      return id;
    });
  }
  updateDraft(id: number, payload: PurchaseInput | SaleInput): number {
    const doc = this.one('SELECT * FROM documents WHERE id=?', id);
    if (doc) this.requirePerm(this.docModule(doc.doc_type), 'edit');
    if (!doc || doc.status !== 'draft') throw new Error('فقط پیش‌نویس قابل ویرایش است');
    return this.tx(() => {
      this.db.prepare('DELETE FROM document_lines WHERE document_id=?').run(id);
      this.db.prepare('UPDATE documents SET payload_json=?, party_id=? WHERE id=?').run(JSON.stringify(payload),
        doc.doc_type === 'purchase' ? (payload as PurchaseInput).supplierId : ((payload as SaleInput).customerId ?? null), id);
      for (const l of payload.lines ?? []) {
        const p = this.getProduct(l.productId);
        const price = l.unitPriceRials ?? p.storePriceRials;
        const { qtyBase, gross } = this.lineQtyAmount(l, p, price);
        this.run(`INSERT INTO document_lines(document_id,product_id,qty,unit_price_rials,gross_rials,discount_rials,net_rials,cost_rials,unit_id,qty_base,invoiced_qty,received_qty)
          VALUES (?,?,?,?,?,0,?,0,?,?,?,?)`, id, p.id, qtyBase, price, gross, gross, l.unitId ?? null, qtyBase,
          l.invoicedQty ?? qtyBase, l.receivedQty ?? qtyBase);
      }
      this.audit(this.actor(), 'update', 'document', id, 'payload_json', doc.payload_json, JSON.stringify(payload));
      return id;
    });
  }
  deleteDraft(id: number): void {
    const doc = this.one('SELECT * FROM documents WHERE id=?', id);
    if (doc) this.requirePerm(this.docModule(doc.doc_type), 'delete_draft');
    if (!doc || doc.status !== 'draft') throw new Error('فقط پیش‌نویس قابل حذف است');
    this.tx(() => {
      this.db.prepare('DELETE FROM document_lines WHERE document_id=?').run(id);
      this.db.prepare('DELETE FROM documents WHERE id=?').run(id);
      this.audit(this.actor(), 'delete', 'document', id, 'status', 'draft', null);
    });
  }
  /** نهایی کردن پیش‌نویس: اثر موجودی و حساب دقیقاً یک بار، در همان مسیر ثبت نهایی. */
  finalizeDraft(id: number): number {
    const doc = this.one('SELECT * FROM documents WHERE id=?', id);
    if (!doc) throw new Error('document not found');
    if (doc.status !== 'draft') throw new Error('سند پیش‌نویس نیست؛ نهایی‌سازی دوباره ممکن نیست');
    this.requirePerm(this.docModule(doc.doc_type), 'finalize');
    const payload = JSON.parse(doc.payload_json ?? '{}');
    this.withBypass(() => this.deleteDraft(id));
    const finalId = doc.doc_type === 'purchase' ? this.postPurchase(payload) : this.postSale(payload);
    this.audit(this.actor(), 'finalize', 'document', finalId, 'status', 'draft', 'posted');
    return finalId;
  }
  voidDocument(id: number, reason?: string): void {
    const doc = this.one('SELECT * FROM documents WHERE id=?', id);
    if (doc) this.requirePerm(this.docModule(doc.doc_type), 'void');
    this.requirePerm('journal_docs', 'void');
    if (!doc) throw new Error('document not found');
    if (doc.status === 'posted') throw new Error('سند نهایی مستقیم باطل نمی‌شود؛ اول سند برگشتی ثبت کنید');
    if (doc.status === 'void') throw new Error('سند قبلاً باطل شده است');
    this.tx(() => {
      this.db.prepare("UPDATE documents SET status='void', void_reason=?, voided_at=datetime('now'), voided_by=? WHERE id=?")
        .run(reason?.trim() || doc.void_reason || null, this.actor(), id);
      this.audit(this.actor(), 'void', 'document', id, 'status', doc.status, 'void');
      if (reason?.trim()) this.audit(this.actor(), 'void', 'document', id, 'void_reason', doc.void_reason ?? null, reason.trim());
    });
  }
  listDrafts() { return this.all("SELECT * FROM documents WHERE status='draft' ORDER BY id DESC"); }

  // ---------- treasury ----------
  // ---------- چک: بانک، حساب، دسته‌چک، چرخه عمر ----------
  listBanks(includeInactive = false) {
    return this.all(`SELECT b.*, m.name merged_into_name FROM banks b LEFT JOIN banks m ON m.id=b.merged_into_id
      ${includeInactive ? '' : 'WHERE b.active=1'} ORDER BY b.sort_order, b.name`);
  }
  createBank(input: { name: string; kind?: string }): number {
    this.requirePerm('bank', 'create');
    const id = this.run('INSERT INTO banks(name,kind,active,sort_order) VALUES (?,?,1,(SELECT COALESCE(MAX(sort_order),0)+1 FROM banks))',
      input.name.trim(), input.kind ?? 'private');
    this.audit(this.actor(), 'create', 'bank', id, 'name', null, input.name);
    return id;
  }
  setBankActive(id: number, active: boolean): void {
    this.requirePerm('bank', 'edit');
    const before = this.one('SELECT * FROM banks WHERE id=?', id);
    if (!before) throw new Error('بانک وجود ندارد');
    this.db.prepare('UPDATE banks SET active=? WHERE id=?').run(active ? 1 : 0, id);
    this.auditDiff('bank', id, before, { ...before, active: active ? 1 : 0 }, ['active']);
  }
  /** ویرایش بانک مرجع: نام، نوع و فعال/غیرفعال. */
  updateBank(id: number, input: { name: string; kind?: string; active?: boolean }): number {
    this.requirePerm('bank', 'edit');
    const before = this.one('SELECT * FROM banks WHERE id=?', id);
    if (!before) throw new Error('بانک وجود ندارد');
    const name = (input.name ?? '').trim();
    if (!name) throw new Error('نام بانک الزامی است');
    const kind = ['state', 'private', 'qard', 'credit', 'central'].includes(input.kind ?? '') ? input.kind! : before.kind;
    const active = input.active === undefined ? before.active : input.active ? 1 : 0;
    const dup = this.one('SELECT id FROM banks WHERE name=? AND id<>?', name, id);
    if (dup) throw new Error('بانکی با این نام هست');
    this.tx(() => {
      this.db.prepare('UPDATE banks SET name=?, kind=?, active=? WHERE id=?').run(name, kind, active, id);
      this.auditDiff('bank', id, before, { name, kind, active }, ['name', 'kind', 'active']);
    });
    return id;
  }
  createBankAccount(input: { name: string; kind?: 'bank' | 'cash'; bankId?: number; branchName?: string; branchCode?: string;
    accountNumber?: string; iban?: string; accountHolder?: string }): number {
    this.requirePerm('bank', 'create');
    const id = this.run(`INSERT INTO bank_accounts(name,kind,bank_id,branch_name,branch_code,account_number,iban,account_holder)
      VALUES (?,?,?,?,?,?,?,?)`, input.name, input.kind ?? 'bank', input.bankId ?? null, input.branchName ?? null,
      input.branchCode ?? null, input.accountNumber ?? null, input.iban ?? null, input.accountHolder ?? null);
    this.audit(this.actor(), 'create', 'bank_account', id, 'name', null, input.name);
    return id;
  }
  updateBankAccount(id: number, input: { name: string; bankId?: number; branchName?: string; branchCode?: string;
    accountNumber?: string; iban?: string; accountHolder?: string; active?: boolean }): number {
    this.requirePerm('bank', 'edit');
    const before = this.one('SELECT * FROM bank_accounts WHERE id=?', id);
    if (!before) throw new Error('حساب بانکی وجود ندارد');
    const after = { name: input.name, bank_id: input.bankId ?? null, branch_name: input.branchName ?? null,
      branch_code: input.branchCode ?? null, account_number: input.accountNumber ?? null,
      iban: input.iban ?? null, account_holder: input.accountHolder ?? null,
      active: input.active === undefined ? before.active : input.active ? 1 : 0 };
    this.tx(() => {
      this.db.prepare(`UPDATE bank_accounts SET name=?,bank_id=?,branch_name=?,branch_code=?,account_number=?,iban=?,account_holder=?,active=? WHERE id=?`)
        .run(after.name, after.bank_id, after.branch_name, after.branch_code, after.account_number, after.iban, after.account_holder, after.active, id);
      this.auditDiff('bank_account', id, before, after, Object.keys(after));
    });
    return id;
  }
  createChequeBook(input: { bankAccountId: number; series?: string; firstNumber: string; lastNumber: string; receivedDateIso?: string }): number {
    this.requirePerm('cheques', 'create');
    const first = Number(String(input.firstNumber).replace(/\D/g, ''));
    const last = Number(String(input.lastNumber).replace(/\D/g, ''));
    if (!first || !last || last < first) throw new Error('شماره شروع و پایان دسته‌چک معتبر نیست');
    const count = last - first + 1;
    if (count > 200) throw new Error('تعداد برگ دسته‌چک بیش از حد مجاز است');
    return this.tx(() => {
      const bookId = this.run(`INSERT INTO cheque_books(bank_account_id,series,first_number,last_number,leaf_count,received_date_iso)
        VALUES (?,?,?,?,?,?)`, input.bankAccountId, input.series ?? null, input.firstNumber, input.lastNumber, count, input.receivedDateIso ?? today());
      const width = Math.max(input.firstNumber.length, input.lastNumber.length);
      for (let n = first; n <= last; n++)
        this.run('INSERT INTO cheque_leaves(book_id,cheque_number) VALUES (?,?)', bookId, String(n).padStart(width, '0'));
      this.audit(this.actor(), 'create', 'cheque_book', bookId, 'leaf_count', null, count);
      return bookId;
    });
  }
  listChequeBooks() {
    return this.all(`SELECT cb.*, ba.name bank_account_name,
      (SELECT COUNT(*) FROM cheque_leaves l WHERE l.book_id=cb.id AND l.status='blank') blank_count
      FROM cheque_books cb JOIN bank_accounts ba ON ba.id=cb.bank_account_id ORDER BY cb.id DESC`);
  }
  listChequeLeaves(bookId?: number) {
    return bookId ? this.all('SELECT * FROM cheque_leaves WHERE book_id=? ORDER BY cheque_number', bookId)
      : this.all(`SELECT l.*, cb.bank_account_id, cb.series FROM cheque_leaves l JOIN cheque_books cb ON cb.id=l.book_id
        WHERE l.status='blank' ORDER BY l.book_id, l.cheque_number`);
  }
  setLeafStatus(leafId: number, status: 'cancelled' | 'lost'): void {
    this.requirePerm('cheques', 'edit');
    const leaf = this.one('SELECT * FROM cheque_leaves WHERE id=?', leafId);
    if (!leaf || leaf.status !== 'blank') throw new Error('فقط برگ سفید قابل باطل یا مفقود شدن است');
    this.db.prepare('UPDATE cheque_leaves SET status=? WHERE id=?').run(status, leafId);
    this.audit(this.actor(), 'update', 'cheque_leaf', leafId, 'status', 'blank', status);
  }
  private chequeEvent(chequeId: number, eventType: string, from: string | null, to: string | null, dateIso: string,
    opts: { reason?: string; documentId?: number; partyType?: string; partyId?: number; note?: string } = {}): void {
    this.run(`INSERT INTO cheque_events(cheque_id,event_type,from_status,to_status,date_iso,user_id,reason,document_id,party_type,party_id,note)
      VALUES (?,?,?,?,?,?,?,?,?,?,?)`, chequeId, eventType, from, to, dateIso, this.actor(), opts.reason ?? null,
      opts.documentId ?? null, opts.partyType ?? null, opts.partyId ?? null, opts.note ?? null);
    this.audit(this.actor(), eventType, 'cheque', chequeId, 'status', from, to);
  }
  private validateSayad(sayadId?: string): string | null {
    if (!sayadId) return null;
    const digits = String(sayadId).replace(/[۰-۹]/g, d => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(d))).replace(/\D/g, '');
    if (!/^\d{16}$/.test(digits)) throw new Error('شناسه صیادی باید ۱۶ رقم باشد');
    const dup = this.one('SELECT id FROM cheques WHERE sayad_id=?', digits);
    if (dup) throw new Error('شناسه صیادی تکراری است');
    return digits;
  }
  private insertChequeFull(input: ChequeInput, payeeType: string | null, payeeId: number | null, documentId: number | null, dateIso: string): number {
    const sayad = this.validateSayad(input.sayadId);
    let leaf: any = null;
    if (input.leafId) {
      leaf = this.one(`SELECT l.*, cb.bank_account_id book_account_id, cb.series book_series FROM cheque_leaves l
        JOIN cheque_books cb ON cb.id=l.book_id WHERE l.id=?`, input.leafId);
      if (!leaf) throw new Error('برگ چک وجود ندارد');
      if (leaf.status !== 'blank') throw new Error('این برگ چک سفید نیست و قابل صدور نیست');
      if (leaf.book_account_id !== input.bankAccountId) throw new Error('برگ چک متعلق به حساب بانکی دیگری است');
    }
    const number = leaf ? leaf.cheque_number : input.chequeNumber;
    const dup = this.one('SELECT id FROM cheques WHERE bank_account_id=? AND cheque_number=? AND direction=\'payable\'', input.bankAccountId, number);
    if (dup) throw new Error('شماره چک در این حساب تکراری است');
    const beneficiary = input.beneficiaryName ?? (payeeType === 'supplier' && payeeId
      ? this.one('SELECT name FROM suppliers WHERE id=?', payeeId)?.name : null);
    const id = this.run(`INSERT INTO cheques(bank_account_id,cheque_number,amount_rials,due_date_iso,payee_type,payee_id,document_id,
      direction,leaf_id,series,sayad_id,issue_date_iso,beneficiary_name,purpose,attachment_path)
      VALUES (?,?,?,?,?,?,?,'payable',?,?,?,?,?,?,?)`,
      input.bankAccountId, number, input.amountRials, input.dueDateIso, payeeType, payeeId, documentId,
      input.leafId ?? null, input.series ?? leaf?.book_series ?? null, sayad, input.issueDateIso ?? dateIso,
      beneficiary ?? null, input.purpose ?? null, input.attachmentPath ?? null);
    if (leaf) this.db.prepare("UPDATE cheque_leaves SET status='issued', cheque_id=? WHERE id=?").run(id, leaf.id);
    this.chequeEvent(id, 'issued', null, 'issued', dateIso, { documentId: documentId ?? undefined, partyType: payeeType ?? undefined, partyId: payeeId ?? undefined });
    return id;
  }
  issueCheque(input: ChequeInput & { supplierId: number; dateIso?: string }): number {
    this.requirePerm('cheques', 'create');
    return this.tx(() => {
      const date = input.dateIso ?? today();
      assertInt(input.amountRials, 'amountRials');
      if (input.amountRials <= 0) throw new Error('مبلغ چک باید مثبت باشد');
      const docId = this.insertDocument('cheque_issue', date, 'supplier', input.supplierId, { total: input.amountRials }, null);
      const id = this.insertChequeFull(input, 'supplier', input.supplierId, docId, date);
      this.journal(docId, date, 'صدور چک', [
        { account: '2010', tafziliType: 'supplier', tafziliId: input.supplierId, debit: input.amountRials },
        { account: '2020', tafziliType: 'supplier', tafziliId: input.supplierId, credit: input.amountRials }]);
      return id;
    });
  }
  /** چک دریافتی از مشتری؛ ساختار و چرخه کامل از ابتدا پشتیبانی می‌شود. */
  receiveCheque(input: { customerId: number; bankId?: number; branchName?: string; accountNumber?: string;
    accountHolder?: string; chequeNumber: string; series?: string; sayadId?: string; amountRials: number;
    issueDateIso?: string; dueDateIso: string; purpose?: string; attachmentPath?: string; dateIso?: string }): number {
    this.requirePerm('cheques', 'create');
    return this.tx(() => {
      const date = input.dateIso ?? today();
      assertInt(input.amountRials, 'amountRials');
      if (input.amountRials <= 0) throw new Error('مبلغ چک باید مثبت باشد');
      const sayad = this.validateSayad(input.sayadId);
      const docId = this.insertDocument('cheque_receive', date, 'customer', input.customerId, { total: input.amountRials }, null);
      const customer = this.one('SELECT name FROM customers WHERE id=?', input.customerId);
      const id = this.run(`INSERT INTO cheques(bank_account_id,cheque_number,amount_rials,due_date_iso,payee_type,payee_id,document_id,
        direction,bank_id,branch_name,account_number,account_holder,series,sayad_id,issue_date_iso,beneficiary_name,purpose,attachment_path,status)
        VALUES (3,?,?,?,?,?,?,'receivable',?,?,?,?,?,?,?,?,?,?,'received')`,
        input.chequeNumber, input.amountRials, input.dueDateIso, 'customer', input.customerId, docId,
        input.bankId ?? null, input.branchName ?? null, input.accountNumber ?? null, input.accountHolder ?? customer?.name ?? null,
        input.series ?? null, sayad, input.issueDateIso ?? date, 'پازل سلامتی', input.purpose ?? null, input.attachmentPath ?? null);
      this.journal(docId, date, 'دریافت چک از مشتری', [
        { account: '1060', tafziliType: 'customer', tafziliId: input.customerId, debit: input.amountRials },
        { account: '1030', tafziliType: 'customer', tafziliId: input.customerId, credit: input.amountRials }]);
      this.chequeEvent(id, 'received', null, 'received', date, { documentId: docId, partyType: 'customer', partyId: input.customerId });
      return id;
    });
  }
  private transitionCheque(chequeId: number, allowed: string[], to: string, dateIso: string | undefined,
    build: (ch: any, date: string) => { docType: string; description: string; lines: JLine[]; partyType?: string; partyId?: number },
    opts: { reason?: string; note?: string } = {}): number {
    return this.tx(() => {
      const date = dateIso ?? today();
      const ch = this.one('SELECT * FROM cheques WHERE id=?', chequeId);
      if (!ch) throw new Error('چک وجود ندارد');
      if (!allowed.includes(ch.status)) throw new Error(`چک در وضعیت «${ch.status}» قابل این عملیات نیست`);
      const b = build(ch, date);
      const docId = this.insertDocument(b.docType, date, b.partyType ?? ch.payee_type, b.partyId ?? ch.payee_id, { total: ch.amount_rials }, null);
      if (b.lines.length) this.journal(docId, date, b.description, b.lines);
      this.db.prepare('UPDATE cheques SET status=?, bounce_reason=COALESCE(?,bounce_reason) WHERE id=?')
        .run(to, opts.reason ?? null, chequeId);
      this.chequeEvent(chequeId, to, ch.status, to, date, { reason: opts.reason, documentId: docId, note: opts.note,
        partyType: b.partyType, partyId: b.partyId });
      return docId;
    });
  }
  payCheque(chequeId: number, dateIso?: string): void {
    this.requirePerm('cheques', 'edit');
    this.transitionCheque(chequeId, ['issued'], 'paid', dateIso, ch => ({
      docType: 'cheque_payment', description: 'پرداخت چک',
      lines: [{ account: '2020', tafziliType: 'supplier', tafziliId: ch.payee_id, debit: ch.amount_rials },
        { account: '1020', tafziliType: 'bank', tafziliId: ch.bank_account_id, credit: ch.amount_rials }],
    }));
  }
  bounceCheque(chequeId: number, dateIso?: string, reason?: string, replacement?: PaymentInput): void {
    this.requirePerm('cheques', 'reverse');
    const ch = this.one('SELECT * FROM cheques WHERE id=?', chequeId);
    if (!ch) throw new Error('چک وجود ندارد');
    if (ch.direction === 'receivable') {
      this.transitionCheque(chequeId, ['received', 'deposited'], 'bounced', dateIso, c => ({
        docType: 'cheque_bounce', description: 'برگشت چک دریافتی',
        lines: [{ account: '1030', tafziliType: 'customer', tafziliId: c.payee_id, debit: c.amount_rials },
          { account: '1060', tafziliType: 'customer', tafziliId: c.payee_id, credit: c.amount_rials }],
      }), { reason });
      return;
    }
    const docId = this.transitionCheque(chequeId, ['issued'], 'bounced', dateIso, c => ({
      docType: 'cheque_bounce', description: 'برگشت چک',
      lines: [{ account: '2020', tafziliType: 'supplier', tafziliId: c.payee_id, debit: c.amount_rials },
        { account: '2010', tafziliType: 'supplier', tafziliId: c.payee_id, credit: c.amount_rials }],
    }), { reason });
    if (replacement) this.withBypass(() => this.recordPartyPayment({ partyType: 'supplier', partyId: ch.payee_id, payment: replacement, dateIso }));
    void docId;
  }
  cancelCheque(chequeId: number, dateIso?: string, reason?: string): void {
    this.requirePerm('cheques', 'void');
    const ch = this.one('SELECT * FROM cheques WHERE id=?', chequeId);
    if (!ch) throw new Error('چک وجود ندارد');
    if (ch.direction === 'receivable') {
      this.transitionCheque(chequeId, ['received'], 'cancelled', dateIso, c => ({
        docType: 'cheque_cancel', description: 'ابطال چک دریافتی',
        lines: [{ account: '1030', tafziliType: 'customer', tafziliId: c.payee_id, debit: c.amount_rials },
          { account: '1060', tafziliType: 'customer', tafziliId: c.payee_id, credit: c.amount_rials }],
      }), { reason });
    } else {
      this.transitionCheque(chequeId, ['issued'], 'cancelled', dateIso, c => ({
        docType: 'cheque_cancel', description: 'ابطال چک پرداختی',
        lines: [{ account: '2020', tafziliType: 'supplier', tafziliId: c.payee_id, debit: c.amount_rials },
          { account: '2010', tafziliType: 'supplier', tafziliId: c.payee_id, credit: c.amount_rials }],
      }), { reason });
      if (ch.leaf_id) this.db.prepare("UPDATE cheque_leaves SET status='cancelled' WHERE id=?").run(ch.leaf_id);
    }
  }
  markChequeLost(chequeId: number, dateIso?: string, reason?: string): void {
    this.requirePerm('cheques', 'edit');
    const ch = this.one('SELECT * FROM cheques WHERE id=?', chequeId);
    if (!ch || ch.direction !== 'payable') throw new Error('مفقودی فقط برای چک پرداختی ثبت می‌شود');
    this.transitionCheque(chequeId, ['issued'], 'lost', dateIso, c => ({
      docType: 'cheque_lost', description: 'مفقودی چک پرداختی',
      lines: [{ account: '2020', tafziliType: 'supplier', tafziliId: c.payee_id, debit: c.amount_rials },
        { account: '2010', tafziliType: 'supplier', tafziliId: c.payee_id, credit: c.amount_rials }],
    }), { reason });
    if (ch.leaf_id) this.db.prepare("UPDATE cheque_leaves SET status='lost' WHERE id=?").run(ch.leaf_id);
  }
  depositCheque(chequeId: number, bankAccountId: number, dateIso?: string): void {
    this.requirePerm('cheques', 'edit');
    this.transitionCheque(chequeId, ['received'], 'deposited', dateIso, () => ({
      docType: 'cheque_deposit', description: 'خواباندن چک دریافتی به بانک', lines: [],
    }), { note: `حساب مقصد: ${bankAccountId}` });
    this.db.prepare('UPDATE cheques SET bank_account_id=? WHERE id=?').run(bankAccountId, chequeId);
  }
  collectCheque(chequeId: number, dateIso?: string): void {
    this.requirePerm('cheques', 'edit');
    this.transitionCheque(chequeId, ['received', 'deposited'], 'collected', dateIso, c => ({
      docType: 'cheque_collect', description: 'وصول چک دریافتی',
      lines: [{ account: '1020', tafziliType: 'bank', tafziliId: c.bank_account_id === 3 ? 1 : c.bank_account_id, debit: c.amount_rials },
        { account: '1060', tafziliType: 'customer', tafziliId: c.payee_id, credit: c.amount_rials }],
    }));
  }
  /** خرج کردن چک دریافتی به تأمین‌کننده با ثبت گردش. */
  endorseCheque(chequeId: number, supplierId: number, dateIso?: string): void {
    this.requirePerm('cheques', 'edit');
    this.transitionCheque(chequeId, ['received'], 'endorsed', dateIso, c => ({
      docType: 'cheque_endorse', description: 'خرج کردن چک دریافتی به تأمین‌کننده',
      partyType: 'supplier', partyId: supplierId,
      lines: [{ account: '2010', tafziliType: 'supplier', tafziliId: supplierId, debit: c.amount_rials },
        { account: '1060', tafziliType: 'customer', tafziliId: c.payee_id, credit: c.amount_rials }],
    }));
  }
  listCheques(filter: { direction?: string; status?: string; bankId?: number; bankAccountId?: number;
    partyId?: number; partyType?: string; fromIso?: string; toIso?: string; minAmount?: number; maxAmount?: number; q?: string } = {}) {
    const where: string[] = []; const args: any[] = [];
    if (filter.direction) { where.push('c.direction=?'); args.push(filter.direction); }
    if (filter.status) { where.push('c.status=?'); args.push(filter.status); }
    if (filter.bankId) { where.push('c.bank_id=?'); args.push(filter.bankId); }
    if (filter.bankAccountId) { where.push('c.bank_account_id=?'); args.push(filter.bankAccountId); }
    if (filter.partyId) { where.push('c.payee_id=?'); args.push(filter.partyId); }
    if (filter.partyType) { where.push('c.payee_type=?'); args.push(filter.partyType); }
    if (filter.fromIso) { where.push('c.due_date_iso>=?'); args.push(filter.fromIso); }
    if (filter.toIso) { where.push('c.due_date_iso<=?'); args.push(filter.toIso); }
    if (filter.minAmount) { where.push('c.amount_rials>=?'); args.push(filter.minAmount); }
    if (filter.maxAmount) { where.push('c.amount_rials<=?'); args.push(filter.maxAmount); }
    if (filter.q) { where.push('(c.cheque_number LIKE ? OR c.sayad_id LIKE ? OR c.beneficiary_name LIKE ?)'); args.push(`%${filter.q}%`, `%${filter.q}%`, `%${filter.q}%`); }
    return this.all(`SELECT c.*, ba.name bank_account_name, b.name bank_name FROM cheques c
      LEFT JOIN bank_accounts ba ON ba.id=c.bank_account_id LEFT JOIN banks b ON b.id=c.bank_id
      ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY c.due_date_iso, c.id`, ...args);
  }
  /** ویرایش مشخصات چک (سررسید/بابت/ذی‌نفع/صیادی) با لاگ قبلی←بعدی؛ مبلغ و طرف عوض نمی‌شود. */
  updateChequeFields(id: number, input: { dueDateIso?: string; purpose?: string; beneficiaryName?: string; sayadId?: string; series?: string }): number {
    this.requirePerm('cheques', 'edit');
    const before = this.one('SELECT * FROM cheques WHERE id=?', id);
    if (!before) throw new Error('چک وجود ندارد');
    if (['paid', 'collected', 'cancelled'].includes(before.status)) throw new Error('چک تسویه یا باطل‌شده ویرایش نمی‌شود');
    const sayad = input.sayadId === undefined ? before.sayad_id
      : input.sayadId ? this.validateSayad(input.sayadId) : null;
    if (sayad && before.sayad_id && sayad !== before.sayad_id) {
      const dup = this.one('SELECT id FROM cheques WHERE sayad_id=? AND id<>?', sayad, id);
      if (dup) throw new Error('شناسه صیادی تکراری است');
    }
    const after = { due_date_iso: input.dueDateIso ?? before.due_date_iso,
      purpose: input.purpose === undefined ? before.purpose : input.purpose || null,
      beneficiary_name: input.beneficiaryName === undefined ? before.beneficiary_name : input.beneficiaryName || null,
      sayad_id: sayad, series: input.series === undefined ? before.series : input.series || null };
    this.tx(() => {
      this.db.prepare('UPDATE cheques SET due_date_iso=?,purpose=?,beneficiary_name=?,sayad_id=?,series=? WHERE id=?')
        .run(after.due_date_iso, after.purpose, after.beneficiary_name, after.sayad_id, after.series, id);
      this.auditDiff('cheque', id, before, after, Object.keys(after));
    });
    return id;
  }
  chequeEvents(chequeId: number) { return this.all('SELECT * FROM cheque_events WHERE cheque_id=? ORDER BY id', chequeId); }
  chequeAlerts(withinDays = 7, fromIso = today()) {
    const until = new Date(new Date(fromIso).getTime() + withinDays * 86400000).toISOString().slice(0, 10);
    return this.all(`SELECT * FROM cheques WHERE status IN ('issued','received','deposited') AND due_date_iso<=? ORDER BY due_date_iso`, until);
  }
  chequeDashboard(fromIso = today()) {
    const plus = (d: number) => new Date(new Date(fromIso + 'T12:00:00').getTime() + d * 86400000).toISOString().slice(0, 10);
    const bucket = (cond: string, ...args: any[]) => {
      const r = this.one(`SELECT COUNT(*) n, COALESCE(SUM(amount_rials),0) total FROM cheques
        WHERE status IN ('issued','received','deposited') AND ${cond}`, ...args);
      return { count: Number(r.n), totalRials: Number(r.total) };
    };
    return {
      today: bucket('due_date_iso=?', fromIso),
      next7: bucket('due_date_iso>? AND due_date_iso<=?', fromIso, plus(7)),
      next30: bucket('due_date_iso>? AND due_date_iso<=?', fromIso, plus(30)),
      overdue: bucket('due_date_iso<?', fromIso),
      payableOpen: bucket("direction='payable'"),
      receivableOpen: bucket("direction='receivable'"),
    };
  }
  chequeMonthlyCommitments() {
    return this.all(`SELECT substr(due_date_iso,1,7) month, direction, COUNT(*) n, SUM(amount_rials) total
      FROM cheques WHERE status IN ('issued','received','deposited')
      GROUP BY month, direction ORDER BY month`)
      .map(r => ({ month: r.month, direction: r.direction, count: Number(r.n), totalRials: Number(r.total) }));
  }
  recordExpense(input: { category: string; amountRials: number; payment: PaymentInput; dateIso?: string; note?: string }): number {
    this.requirePerm('payments', 'create');
    this.checkPaymentCap(input.amountRials);
    return this.tx(() => {
      const date = input.dateIso ?? today();
      if (input.payment.amountRials !== input.amountRials) throw new Error('expense payment must equal amount');
      const docId = this.insertDocument('expense', date, null, null, { total: input.amountRials }, null, input.note);
      this.run('INSERT INTO expenses(document_id,category,amount_rials,date_iso,note) VALUES (?,?,?,?,?)', docId, input.category, input.amountRials, date, input.note ?? null);
      this.recordPayments(docId, null, null, date, [input.payment]);
      this.journal(docId, date, 'هزینه: ' + input.category, [
        { account: '6010', debit: input.amountRials }, { ...this.paymentAccount(input.payment), credit: input.amountRials }]);
      return docId;
    });
  }
  recordPartyPayment(input: { partyType: 'customer' | 'supplier'; partyId: number; payment: PaymentInput; dateIso?: string;
    allocations?: { documentId: number; amountRials: number }[] }): number {
    this.requirePerm('payments', 'create');
    this.checkPaymentCap(input.payment.amountRials);
    return this.tx(() => {
      const date = input.dateIso ?? today();
      const allocTotal = (input.allocations ?? []).reduce((s, a) => s + a.amountRials, 0);
      if (allocTotal > input.payment.amountRials) throw new Error('جمع تخصیص از مبلغ پرداخت بیشتر است');
      const docId = this.insertDocument(input.partyType === 'customer' ? 'customer_receipt' : 'supplier_payment', date, input.partyType, input.partyId, { total: input.payment.amountRials }, null);
      this.recordPayments(docId, input.partyType, input.partyId, date, [input.payment]);
      const payment = this.one('SELECT id FROM payments WHERE document_id=? ORDER BY id DESC', docId);
      for (const a of input.allocations ?? []) this.allocatePaymentInternal(payment.id, a.documentId, a.amountRials);
      if (input.partyType === 'customer') this.journal(docId, date, 'دریافت از مشتری', [
        input.payment.method === 'offset' ? { account: '4020', debit: input.payment.amountRials }
          : { ...this.paymentAccount(input.payment), debit: input.payment.amountRials },
        { account: '1030', tafziliType: 'customer', tafziliId: input.partyId, credit: input.payment.amountRials }]);
      else this.journal(docId, date, 'پرداخت به تأمین‌کننده', [
        { account: '2010', tafziliType: 'supplier', tafziliId: input.partyId, debit: input.payment.amountRials },
        { ...this.paymentAccount(input.payment), credit: input.payment.amountRials }]);
      return docId;
    });
  }
  private allocatePaymentInternal(paymentId: number, documentId: number, amountRials: number): void {
    assertInt(amountRials, 'amountRials');
    if (amountRials <= 0) throw new Error('مبلغ تخصیص باید مثبت باشد');
    const payment = this.one('SELECT * FROM payments WHERE id=?', paymentId);
    if (!payment) throw new Error('پرداخت وجود ندارد');
    const allocated = Number(this.one('SELECT COALESCE(SUM(amount_rials),0) v FROM payment_allocations WHERE payment_id=?', paymentId).v);
    if (allocated + amountRials > payment.amount_rials) throw new Error('تخصیص از مانده علی‌الحساب پرداخت بیشتر است');
    const bal = this.invoiceBalance(documentId);
    if (amountRials > bal.balanceRials) throw new Error('تخصیص از مانده فاکتور بیشتر است');
    this.db.prepare(`INSERT INTO payment_allocations(payment_id,document_id,amount_rials) VALUES (?,?,?)
      ON CONFLICT(payment_id,document_id) DO UPDATE SET amount_rials=amount_rials+excluded.amount_rials`)
      .run(paymentId, documentId, amountRials);
    this.audit(this.actor(), 'allocate', 'payment', paymentId, 'document_id', null, documentId);
  }
  /** تخصیص بعدی پرداخت علی‌الحساب به یک یا چند فاکتور. */
  allocatePayment(paymentId: number, allocations: { documentId: number; amountRials: number }[]): void {
    this.requirePerm('payments', 'edit');
    this.tx(() => { for (const a of allocations) this.allocatePaymentInternal(paymentId, a.documentId, a.amountRials); });
  }
  unallocatedPayments(partyType?: string, partyId?: number) {
    return this.all(`SELECT p.*, p.amount_rials - COALESCE((SELECT SUM(amount_rials) FROM payment_allocations WHERE payment_id=p.id),0) unallocated_rials
      FROM payments p WHERE p.amount_rials > COALESCE((SELECT SUM(amount_rials) FROM payment_allocations WHERE payment_id=p.id),0)
      ${partyType ? 'AND p.party_type=?' : ''} ${partyId ? 'AND p.party_id=?' : ''} ORDER BY p.date_iso DESC`,
      ...[partyType, partyId].filter(x => x !== undefined));
  }
  invoiceBalance(documentId: number) {
    const doc = this.one('SELECT * FROM documents WHERE id=?', documentId);
    if (!doc) throw new Error('document not found');
    const allocated = Number(this.one('SELECT COALESCE(SUM(amount_rials),0) v FROM payment_allocations WHERE document_id=?', documentId).v);
    const chequeAllocated = Number(this.one(`SELECT COALESCE(SUM(amount_rials),0) v FROM cheques
      WHERE document_id=? AND status IN ('issued','paid')`, documentId).v);
    const returnType = doc.doc_type === 'purchase' ? 'purchase_return' : doc.doc_type === 'sale' ? 'sales_return' : null;
    const returned = returnType ? Number(this.one(`SELECT COALESCE(SUM(total_rials),0) v FROM documents
      WHERE doc_type=? AND reversal_of=? AND status='posted'`, returnType, documentId).v) : 0;
    const settled = allocated + chequeAllocated + returned;
    const balance = doc.total_rials - settled;
    return { documentId, totalRials: doc.total_rials, allocatedRials: allocated, chequeRials: chequeAllocated,
      returnedRials: returned, balanceRials: balance,
      status: balance <= 0 ? 'settled' : settled > 0 ? 'partial' : 'unsettled' };
  }
  unsettledInvoices(partyType: 'supplier' | 'customer' = 'supplier', asOfIso = today()) {
    this.requirePerm('reports', 'view');
    const docType = partyType === 'supplier' ? 'purchase' : 'sale';
    return this.all(`SELECT d.*, s.name party_name FROM documents d
      LEFT JOIN ${partyType === 'supplier' ? 'suppliers' : 'customers'} s ON s.id=d.party_id
      WHERE d.doc_type=? AND d.status='posted' ORDER BY COALESCE(d.due_date_iso,d.date_iso)`, docType)
      .map(d => ({ ...d, ...this.invoiceBalance(d.id),
        overdue: (d.due_date_iso ?? d.date_iso) < asOfIso }))
      .filter(d => d.balanceRials > 0);
  }
  agingReport(partyType: 'supplier' | 'customer' = 'supplier', asOfIso = today()) {
    this.requirePerm('reports', 'view');
    const buckets = { current: 0, d1_30: 0, d31_60: 0, d61_90: 0, over90: 0 };
    for (const inv of this.unsettledInvoices(partyType, asOfIso)) {
      const due = inv.due_date_iso ?? inv.date_iso;
      const days = Math.floor((new Date(asOfIso).getTime() - new Date(due).getTime()) / 86400000);
      if (days <= 0) buckets.current += inv.balanceRials;
      else if (days <= 30) buckets.d1_30 += inv.balanceRials;
      else if (days <= 60) buckets.d31_60 += inv.balanceRials;
      else if (days <= 90) buckets.d61_90 += inv.balanceRials;
      else buckets.over90 += inv.balanceRials;
    }
    return buckets;
  }
  /** یادآوری هنگام باز شدن برنامه: سررسید فاکتور و چک و معوق‌ها. */
  startupReminders(asOfIso = today()) {
    const days = Number(this.getSetting('cheque_reminder_days', '3'));
    const until = new Date(new Date(asOfIso + 'T12:00:00').getTime() + days * 86400000).toISOString().slice(0, 10);
    const invoices = this.unsettledInvoices('supplier', asOfIso)
      .filter(i => (i.due_date_iso ?? i.date_iso) <= until);
    const cheques = this.chequeAlerts(days, asOfIso);
    const suggestions = this.listPriceSuggestions('pending');
    const siteOrders = this.listSiteOrders().filter((o: any) => ['pending', 'needs_decision'].includes(o.effectiveStatus));
    return { reminderDays: days, invoices, cheques, priceSuggestions: suggestions, siteOrders,
      overdueInvoices: invoices.filter(i => i.overdue), overdueCheques: cheques.filter((c: any) => c.due_date_iso < asOfIso) };
  }

  // ---------- reports ----------
  trialBalance() {
    this.requirePerm('accounting', 'view');
    return this.all(`SELECT a.code, a.name, COALESCE(SUM(jl.debit_rials),0) debit, COALESCE(SUM(jl.credit_rials),0) credit
      FROM accounts a LEFT JOIN journal_lines jl ON jl.account_code=a.code GROUP BY a.code ORDER BY a.code`)
      .map(r => ({ code: r.code, name: r.name, debit: Number(r.debit), credit: Number(r.credit), balance: Number(r.debit) - Number(r.credit) }));
  }
  journalTotals(): { debit: number; credit: number } {
    const r = this.one('SELECT COALESCE(SUM(debit_rials),0) d, COALESCE(SUM(credit_rials),0) c FROM journal_lines');
    return { debit: Number(r.d), credit: Number(r.c) };
  }
  private partyBalanceRaw(partyType: 'customer' | 'supplier', partyId: number): number {
    const account = partyType === 'customer' ? '1030' : '2010';
    const r = this.one('SELECT COALESCE(SUM(debit_rials-credit_rials),0) b FROM journal_lines WHERE account_code=? AND tafzili_type=? AND tafzili_id=?', account, partyType, partyId);
    const v = partyType === 'customer' ? Number(r.b) : -Number(r.b); return v === 0 ? 0 : v; // positive = they owe us / we owe them
  }
  partyBalance(partyType: 'customer' | 'supplier', partyId: number): number {
    this.requireSensitive('view_party_balances');
    return this.partyBalanceRaw(partyType, partyId);
  }
  salesReport(fromIso = '0000-01-01', toIso = '9999-12-31') {
    this.requirePerm('reports', 'view');
    const r = this.one(`SELECT COUNT(*) n, COALESCE(SUM(total_rials),0) total, COALESCE(SUM(gross_rials),0) gross FROM documents
      WHERE doc_type='sale' AND status='posted' AND date_iso BETWEEN ? AND ?`, fromIso, toIso);
    const cogs = this.one(`SELECT COALESCE(SUM(dl.cost_rials),0) c FROM document_lines dl JOIN documents d ON d.id=dl.document_id
      WHERE d.doc_type='sale' AND d.status='posted' AND d.date_iso BETWEEN ? AND ?`, fromIso, toIso);
    return { count: Number(r.n), totalRials: Number(r.total), grossRials: Number(r.gross), cogsRials: this.hasSensitive('view_product_profit') ? Number(cogs.c) : 0 };
  }
  getDocument(id: number) {
    const doc = this.one('SELECT * FROM documents WHERE id=?', id);
    if (!doc) throw new Error('document not found');
    return { ...doc, lines: this.all(`SELECT dl.*, p.name product_name, p.unit FROM document_lines dl JOIN products p ON p.id=dl.product_id WHERE dl.document_id=?`, id) };
  }
  listDocuments(limit = 100) { return this.all('SELECT * FROM documents ORDER BY id DESC LIMIT ?', limit); }

  // ---------- read APIs for dashboard / reports / statements (no logic change) ----------
  updateProduct(id: number, input: ProductInput): Product {
    this.requirePerm('products', 'edit');
    assertInt(input.storePriceRials, 'storePriceRials'); assertInt(input.sitePriceRials, 'sitePriceRials');
    const before = this.getProductRaw(id);
    const cat = (input.categoryId || input.category) ? this.resolveCategory(input)
      : before.categoryId ? { id: before.categoryId, name: before.category ?? '' } : this.resolveCategory(input);
    if (before.storePriceRials !== input.storePriceRials || before.sitePriceRials !== input.sitePriceRials)
      this.requireSensitive('change_sale_price');
    this.tx(() => {
      this.db.prepare('UPDATE products SET name=?,barcode=?,unit=?,store_price_rials=?,site_price_rials=?,min_stock=?,tax_id=?,vat_rate_bp=?,category=?,category_id=?,purchase_price_rials=?,preferred_supplier_id=?,safety_stock=?,price_alert_threshold_bp=? WHERE id=?')
        .run(input.name, input.barcode ?? null, input.unit, input.storePriceRials, input.sitePriceRials, input.minStock ?? 2, input.taxId ?? null, input.vatRateBp ?? 0, cat.name, cat.id, input.purchasePriceRials ?? 0,
          input.preferredSupplierId ?? null, input.safetyStock ?? 0, input.priceAlertThresholdBp ?? null, id);
      if (input.barcodes) {
        this.db.prepare('DELETE FROM product_barcodes WHERE product_id=?').run(id);
        for (const c of [...new Set([input.barcode, ...input.barcodes].filter(Boolean) as string[])])
          this.run('INSERT INTO product_barcodes(product_id,barcode) VALUES (?,?)', id, c);
      } else if (input.barcode) {
        this.db.prepare('INSERT OR IGNORE INTO product_barcodes(product_id,barcode) VALUES (?,?)').run(id, input.barcode);
      }
      this.auditDiff('product', id,
        { name: before.name, barcode: before.barcode, unit: before.unit, store_price_rials: before.storePriceRials,
          site_price_rials: before.sitePriceRials, min_stock: before.minStock, tax_id: before.taxId,
          vat_rate_bp: before.vatRateBp, category: before.category, purchase_price_rials: before.purchasePriceRials,
          preferred_supplier_id: before.preferredSupplierId, safety_stock: before.safetyStock,
          price_alert_threshold_bp: before.priceAlertThresholdBp },
        { name: input.name, barcode: input.barcode ?? null, unit: input.unit, store_price_rials: input.storePriceRials,
          site_price_rials: input.sitePriceRials, min_stock: input.minStock ?? 2, tax_id: input.taxId ?? null,
          vat_rate_bp: input.vatRateBp ?? 0, category: cat.name,
          purchase_price_rials: input.purchasePriceRials ?? 0, preferred_supplier_id: input.preferredSupplierId ?? null,
          safety_stock: input.safetyStock ?? 0, price_alert_threshold_bp: input.priceAlertThresholdBp ?? null },
        ['name', 'barcode', 'unit', 'store_price_rials', 'site_price_rials', 'min_stock', 'tax_id', 'vat_rate_bp',
          'category', 'purchase_price_rials', 'preferred_supplier_id', 'safety_stock', 'price_alert_threshold_bp']);
      // تغییر دستی قیمت سایت توسط مدیر = تغییر تأییدشده؛ فقط همین رویداد قیمت به سایت می‌فرستد.
      if (before.sitePriceRials !== input.sitePriceRials)
        this.queueSyncEvent('price_changed', 'product', id, { productId: id, siteProductId: before.siteProductId ?? null, barcode: input.barcode ?? before.barcode,
          unit: input.unit, sitePriceRials: input.sitePriceRials, previousSitePriceRials: before.sitePriceRials, approved: true });
      if ((before.safetyStock ?? 0) !== (input.safetyStock ?? 0)) this.queueStockSync([id], null);
    });
    if (input.imageDataUrl) this.saveProductPhoto(id, input.imageDataUrl);
    return this.getProduct(id);
  }
  private userRow(u: any) {
    const role = u.role_id ? this.one('SELECT * FROM roles WHERE id=?', u.role_id) : null;
    return { id: u.id, name: u.name, display_name: u.name, username: u.username ?? ('user' + u.id),
      role: role?.key ?? legacyRoleKey(u.role), role_id: role?.id ?? null, role_name: role?.name ?? null,
      active: u.active, last_login_at: u.last_login_at, last_activity_at: u.last_activity_at ?? null,
      max_discount_bp: Number(u.max_discount_bp ?? 0), max_payment_rials: Number(u.max_payment_rials ?? 0),
      max_invoice_rials: Number(u.max_invoice_rials ?? 0),
      has_password: !!u.password_hash };
  }
  private listUsersRaw() {
    return this.all('SELECT * FROM users ORDER BY id').map((u: any) => this.userRow(u));
  }
  listUsers() {
    this.requirePerm('users_roles', 'view');
    return this.listUsersRaw();
  }
  private roleRow(r: any) {
    const permissions = this.all('SELECT module, action FROM role_permissions WHERE role_id=? ORDER BY module, action', r.id)
      .map((x: any) => permKey(x.module, x.action));
    const userCount = Number(this.one('SELECT COUNT(*) c FROM users WHERE role_id=?', r.id).c);
    return { id: r.id, key: r.key, name: r.name, description: r.description, is_system: !!r.is_system,
      active: r.active, permissions, user_count: userCount };
  }
  listRoles() {
    this.requirePerm('users_roles', 'view');
    return this.all('SELECT * FROM roles ORDER BY is_system DESC, id').map((r: any) => this.roleRow(r));
  }
  private validatePermissions(perms: string[]): [string, string][] {
    const mods = new Set(PERMISSION_MODULES.map(([m]) => m as string));
    const acts = new Set(PERMISSION_ACTIONS.map(([a]) => a as string));
    const sensitive = new Set(SENSITIVE_PERMISSIONS.map(([k]) => k as string));
    const out: [string, string][] = [];
    for (const k of [...new Set(perms ?? [])]) {
      const [m, a] = String(k).split('.');
      const ok = m === 'sensitive' ? sensitive.has(a) : mods.has(m) && acts.has(a);
      if (!ok) throw new Error('مجوز نامعتبر: ' + k);
      out.push([m, a]);
    }
    return out;
  }
  private writeRolePermissions(roleId: number, perms: string[]): void {
    const pairs = this.validatePermissions(perms);
    this.db.prepare('DELETE FROM role_permissions WHERE role_id=?').run(roleId);
    const ins = this.db.prepare('INSERT INTO role_permissions(role_id,module,action) VALUES (?,?,?)');
    for (const [m, a] of pairs) ins.run(roleId, m, a);
  }
  private activeSystemAdmins(exceptUserId?: number): number {
    return Number(this.one(`SELECT COUNT(*) c FROM users u JOIN roles r ON r.id=u.role_id
      WHERE u.active=1 AND r.key='system_admin' AND u.id<>?`, exceptUserId ?? -1).c);
  }
  createRole(input: { name: string; description?: string; permissions?: string[] }): number {
    this.requirePerm('users_roles', 'create');
    const name = (input.name ?? '').trim();
    if (!name) throw new Error('نام نقش الزامی است');
    if (this.one('SELECT id FROM roles WHERE name=?', name)) throw new Error('نقشی با این نام هست');
    const key = 'custom_' + Date.now().toString(36);
    const id = this.tx(() => {
      const rid = this.run('INSERT INTO roles(key,name,description,is_system) VALUES (?,?,?,0)', key, name, input.description?.trim() || null);
      this.writeRolePermissions(rid, input.permissions ?? []);
      this.audit(this.actor(), 'create', 'role', rid, 'name', null, name);
      return rid;
    });
    return id;
  }
  copyRole(id: number, name?: string): number {
    this.requirePerm('users_roles', 'create');
    const src = this.one('SELECT * FROM roles WHERE id=?', id);
    if (!src) throw new Error('نقش وجود ندارد');
    const newName = (name ?? '').trim() || (src.name + ' (کپی)');
    return this.createRole({ name: newName, description: src.description ?? undefined,
      permissions: this.roleRow(src).permissions });
  }
  updateRole(id: number, input: { name?: string; description?: string; permissions?: string[]; active?: boolean }): number {
    this.requirePerm('users_roles', 'edit');
    const before = this.one('SELECT * FROM roles WHERE id=?', id);
    if (!before) throw new Error('نقش وجود ندارد');
    const isAdminRole = before.key === 'system_admin';
    if (isAdminRole && input.active === false) throw new Error('نقش مدیر سیستم را نمی‌شود غیرفعال کرد');
    if (isAdminRole && input.permissions) {
      const pairs = this.validatePermissions(input.permissions);
      const must = ['users_roles.edit', 'users_roles.create', 'settings.edit', 'sensitive.change_security_settings'];
      for (const k of must) if (!pairs.some(([m, a]) => permKey(m, a) === k))
        throw new Error('مدیر سیستم باید دسترسی مدیریت کاربران و تنظیمات را نگه دارد');
    }
    const name = (input.name ?? before.name).trim() || before.name;
    const dup = this.one('SELECT id FROM roles WHERE name=? AND id<>?', name, id);
    if (dup) throw new Error('نقشی با این نام هست');
    const oldPerms = this.roleRow(before).permissions.join(',');
    this.tx(() => {
      this.db.prepare('UPDATE roles SET name=?, description=?, active=? WHERE id=?')
        .run(name, input.description === undefined ? before.description : (input.description?.trim() || null),
          input.active === undefined ? before.active : input.active ? 1 : 0, id);
      if (input.permissions) this.writeRolePermissions(id, input.permissions);
      this.auditDiff('role', id, before, { ...before, name }, ['name', 'description', 'active']);
      if (input.permissions) {
        const newPerms = this.roleRow(this.one('SELECT * FROM roles WHERE id=?', id)).permissions.join(',');
        if (oldPerms !== newPerms) this.audit(this.actor(), 'update', 'role', id, 'permissions', oldPerms, newPerms);
      }
    });
    return id;
  }
  deleteRole(id: number): void {
    this.requirePerm('users_roles', 'delete_draft');
    const role = this.one('SELECT * FROM roles WHERE id=?', id);
    if (!role) throw new Error('نقش وجود ندارد');
    if (role.is_system) throw new Error('نقش‌های پیش‌فرض حذف نمی‌شوند؛ می‌توانید ویرایششان کنید');
    if (Number(this.one('SELECT COUNT(*) c FROM users WHERE role_id=? AND active=1', id).c) > 0)
      throw new Error('این نقش به کاربر وصل است؛ اول نقش کاربران را عوض کنید');
    this.tx(() => {
      this.db.prepare('DELETE FROM role_permissions WHERE role_id=?').run(id);
      this.db.prepare('DELETE FROM roles WHERE id=?').run(id);
      this.audit(this.actor(), 'delete', 'role', id, 'name', role.name, null);
    });
  }
  private resolveRoleId(input: { roleId?: number; role?: string }): number {
    if (input.roleId) {
      const r = this.one('SELECT id FROM roles WHERE id=? AND active=1', input.roleId);
      if (!r) throw new Error('نقش انتخاب‌شده وجود ندارد یا غیرفعال است');
      return r.id;
    }
    const key = legacyRoleKey(input.role);
    return Number(this.one('SELECT id FROM roles WHERE key=?', key).id);
  }
  createUser(input: { username: string; name: string; roleId?: number; role?: string; password?: string; active?: boolean; maxDiscountBp?: number; maxPaymentRials?: number; maxInvoiceRials?: number }): number {
    this.requirePerm('users_roles', 'create');
    const username = (input.username ?? '').trim().toLowerCase();
    const name = (input.name ?? '').trim();
    if (!/^[a-z0-9_.-]{3,32}$/.test(username)) throw new Error('نام کاربری: ۳ تا ۳۲ نویسهٔ انگلیسی، عدد، نقطه، خط تیره یا زیرخط');
    if (!name) throw new Error('نام نمایشی الزامی است');
    if (this.one('SELECT id FROM users WHERE username=?', username)) throw new Error('این نام کاربری قبلاً گرفته شده است');
    if (input.password && input.password.length < 4) throw new Error('رمز یا پین دست‌کم ۴ نویسه باشد');
    const roleId = this.resolveRoleId(input);
    const role = this.one('SELECT * FROM roles WHERE id=?', roleId);
    const id = this.tx(() => {
      const uid = this.run('INSERT INTO users(name,username,role,role_id,active,password_hash,max_discount_bp,max_payment_rials,max_invoice_rials) VALUES (?,?,?,?,?,?,?,?,?)',
        name, username, role.key, roleId, input.active === false ? 0 : 1,
        input.password ? hashPassword(input.password) : null,
        Math.max(0, Math.round(input.maxDiscountBp ?? 0)), Math.max(0, Math.round(input.maxPaymentRials ?? 0)),
        Math.max(0, Math.round(input.maxInvoiceRials ?? 0)));
      this.audit(this.actor(), 'create', 'user', uid, 'username', null, username);
      this.audit(this.actor(), 'create', 'user', uid, 'role', null, role.key);
      return uid;
    });
    return id;
  }
  deleteUser(id: number): void {
    this.requirePerm('users_roles', 'delete_draft');
    const u = this.one('SELECT u.*, r.key role_key FROM users u LEFT JOIN roles r ON r.id=u.role_id WHERE u.id=?', id);
    if (!u) throw new Error('کاربر وجود ندارد');
    if (id === this.currentUserId) throw new Error('کاربر جاری را نمی‌شود حذف کرد؛ اول کاربر را عوض کنید');
    if (u.role_key === 'system_admin' && u.active && this.activeSystemAdmins(id) < 1)
      throw new Error('آخرین مدیر سیستم فعال حذف نمی‌شود');
    const history = Number(this.one(`SELECT
      (SELECT COUNT(*) FROM documents WHERE created_by=? OR finalized_by=? OR voided_by=?)
      + (SELECT COUNT(*) FROM payments WHERE created_by=?)
      + (SELECT COUNT(*) FROM cheque_events WHERE user_id=?)
      + (SELECT COUNT(*) FROM audit_log WHERE user_id=? AND action NOT IN ('login','logout','select_user')) AS c`,
      id, id, id, id, id, id).c);
    if (history > 0) throw new Error('این کاربر سابقهٔ مالی یا عملیاتی دارد؛ حذف نمی‌شود، فقط غیرفعالش کنید');
    this.tx(() => {
      this.audit(this.actor(), 'delete', 'user', id, 'username', u.username, null);
      this.db.prepare('DELETE FROM users WHERE id=?').run(id);
    });
  }
  // ---------- ورود و کاربران ----------
  authStatus() {
    const users = this.listUsersRaw();
    const current = this.currentUserId ? users.find(u => u.id === this.currentUserId) ?? null : null;
    const loginRequired = this.loginRequired();
    return {
      setupRequired: false,
      authEnabled: this.authEnabled(),
      loginRequired,
      loginRequiredSetting: this.rawSetting('login_required', '0') === '1',
      defaultsNotice: this.rawSetting('default_users_notice_seen', '0') !== '1' && !this.authEnabled(),
      autoLockMinutes: Number(this.rawSetting('auto_lock_minutes', '0')) || 0,
      users, currentUser: current,
      permissions: current ? this.currentPermissions() : [],
    };
  }
  /** انتخاب کاربر جاری بدون رمز؛ کاربر رمزدار فقط با ورود (login) انتخاب می‌شود. */
  selectUser(userId: number): any {
    if (this.loginRequired()) throw new Error('ورود با رمز فعال است؛ برای تعویض کاربر اول خارج شوید');
    const u = this.one('SELECT * FROM users WHERE id=? AND active=1', userId);
    if (!u) throw new Error('کاربر فعال نیست');
    if (u.password_hash) throw new Error('این کاربر رمز دارد؛ با نام کاربری و رمز وارد شوید');
    this.currentUserId = u.id;
    this.db.prepare("UPDATE users SET last_login_at=datetime('now'), last_activity_at=datetime('now') WHERE id=?").run(u.id);
    this.audit(u.id, 'select_user', 'user', u.id, 'name', null, u.name);
    return this.authStatus();
  }
  setLoginRequired(enabled: boolean): any {
    this.requirePerm('users_roles', 'edit');
    this.requireSensitive('change_security_settings');
    if (enabled && !this.authEnabled())
      throw new Error('اول در تنظیمات برای دست‌کم یک کاربر رمز بگذارید، بعد الزام ورود را روشن کنید');
    const old = this.rawSetting('login_required', '0');
    this.writeSetting('login_required', enabled ? '1' : '0');
    this.audit(this.actor(), 'update', 'settings', null, 'login_required', old, enabled ? '1' : '0');
    if (!enabled && !this.currentUserId) this.currentUserId = 1;
    return this.authStatus();
  }
  setAutoLock(minutes: number): any {
    this.requirePerm('users_roles', 'edit');
    this.requireSensitive('change_security_settings');
    if (![0, 5, 15, 30, 60].includes(minutes)) throw new Error('زمان قفل خودکار معتبر نیست');
    const old = this.rawSetting('auto_lock_minutes', '0');
    this.writeSetting('auto_lock_minutes', String(minutes));
    this.audit(this.actor(), 'update', 'settings', null, 'auto_lock_minutes', old, String(minutes));
    return this.authStatus();
  }
  dismissDefaultUsersNotice(): any {
    this.writeSetting('default_users_notice_seen', '1');
    return this.authStatus();
  }
  removePassword(userId: number, currentPassword = ''): any {
    const u = this.one('SELECT * FROM users WHERE id=?', userId);
    if (!u) throw new Error('کاربر وجود ندارد');
    const isSelf = this.actor() === userId;
    if (!isSelf) this.requirePerm('users_roles', 'edit');
    else if (u.password_hash && this.loginRequired() && !verifyPassword(String(currentPassword ?? ''), u.password_hash))
      throw new Error('رمز فعلی اشتباه است');
    if (!this.authEnabled()) return this.authStatus();
    const others = this.one("SELECT id FROM users WHERE id<>? AND password_hash IS NOT NULL AND password_hash<>'' LIMIT 1", userId);
    if (!others && this.rawSetting('login_required', '0') === '1')
      throw new Error('الزام ورود روشن است؛ اول آن را در تنظیمات خاموش کنید یا برای کاربر دیگر رمز بگذارید');
    this.db.prepare('UPDATE users SET password_hash=NULL WHERE id=?').run(userId);
    this.audit(this.actor(), 'remove_password', 'user', userId, 'password', '***', null);
    return this.authStatus();
  }
  /** راه‌اندازی اول (سازگاری قدیمی): رمز کاربران موجود. */
  setupUsers(input: { id: number; name: string; password: string; role?: Role }[]): any {
    if (this.authEnabled()) throw new Error('رمزها قبلاً تنظیم شده‌اند؛ از تنظیمات تغییر دهید');
    if (!Array.isArray(input) || input.length < 1) throw new Error('دست‌کم یک کاربر لازم است');
    this.tx(() => {
      for (const u of input) {
        if (!u.password || u.password.length < 4) throw new Error('رمز یا پین هر کاربر دست‌کم ۴ نویسه باشد');
        const before = this.one('SELECT * FROM users WHERE id=?', u.id);
        if (!before) throw new Error('کاربر وجود ندارد');
        const name = (u.name ?? '').trim() || before.name;
        const roleId = this.resolveRoleId({ role: u.role ?? before.role });
        const role = this.one('SELECT * FROM roles WHERE id=?', roleId);
        this.db.prepare('UPDATE users SET name=?, role=?, role_id=?, password_hash=?, active=1 WHERE id=?')
          .run(name, role.key, roleId, hashPassword(u.password), u.id);
        this.audit(u.id, 'setup_password', 'user', u.id, 'role', legacyRoleKey(before.role), role.key);
        if (name !== before.name) this.audit(u.id, 'update', 'user', u.id, 'name', before.name, name);
      }
    });
    return this.login(input[0].id, input[0].password);
  }
  /** ورود با شناسهٔ عددی یا نام کاربری. */
  login(identifier: number | string, password: string): any {
    const u = typeof identifier === 'number'
      ? this.one('SELECT * FROM users WHERE id=? AND active=1', identifier)
      : this.one('SELECT * FROM users WHERE username=? AND active=1', String(identifier).trim().toLowerCase());
    if (!u) throw new Error('کاربر فعال نیست');
    if (!u.password_hash) throw new Error('برای این کاربر هنوز رمزی تنظیم نشده است');
    if (!verifyPassword(String(password ?? ''), u.password_hash)) throw new Error('رمز اشتباه است');
    this.currentUserId = u.id;
    this.db.prepare("UPDATE users SET last_login_at=datetime('now'), last_activity_at=datetime('now') WHERE id=?").run(u.id);
    this.audit(u.id, 'login', 'user', u.id, 'name', null, u.name);
    return this.authStatus();
  }
  logout(): any {
    if (this.currentUserId) this.audit(this.currentUserId, 'logout', 'user', this.currentUserId);
    this.currentUserId = this.loginRequired() ? null : 1;
    return this.authStatus();
  }
  changePassword(userId: number, currentPassword: string, newPassword: string): void {
    if (!newPassword || newPassword.length < 4) throw new Error('رمز تازه دست‌کم ۴ نویسه باشد');
    const u = this.one('SELECT * FROM users WHERE id=?', userId);
    if (!u) throw new Error('کاربر وجود ندارد');
    const isSelf = this.actor() === userId;
    if (!isSelf) this.requirePerm('users_roles', 'edit');
    if (u.password_hash && isSelf && this.loginRequired() && !verifyPassword(String(currentPassword ?? ''), u.password_hash))
      throw new Error('رمز فعلی اشتباه است');
    this.db.prepare('UPDATE users SET password_hash=? WHERE id=?').run(hashPassword(newPassword), userId);
    this.audit(this.actor(), 'change_password', 'user', userId, 'password', '***', '***');
  }
  updateUser(id: number, input: { name?: string; username?: string; role?: Role | string; roleId?: number; active?: boolean; maxDiscountBp?: number; maxPaymentRials?: number; maxInvoiceRials?: number }): number {
    this.requirePerm('users_roles', 'edit');
    const before = this.one('SELECT u.*, r.key role_key FROM users u LEFT JOIN roles r ON r.id=u.role_id WHERE u.id=?', id);
    if (!before) throw new Error('کاربر وجود ندارد');
    const roleId = input.roleId !== undefined || input.role !== undefined
      ? this.resolveRoleId({ roleId: input.roleId, role: input.role }) : before.role_id;
    const role = this.one('SELECT * FROM roles WHERE id=?', roleId);
    const username = (input.username ?? before.username ?? ('user' + id)).trim().toLowerCase();
    if (!/^[a-z0-9_.-]{3,32}$/.test(username)) throw new Error('نام کاربری: ۳ تا ۳۲ نویسهٔ انگلیسی، عدد، نقطه، خط تیره یا زیرخط');
    if (this.one('SELECT id FROM users WHERE username=? AND id<>?', username, id))
      throw new Error('این نام کاربری قبلاً گرفته شده است');
    const after = { name: (input.name ?? before.name).trim() || before.name, username,
      role: role.key, role_id: roleId,
      active: input.active === undefined ? before.active : input.active ? 1 : 0,
      max_discount_bp: Math.max(0, Math.round(input.maxDiscountBp ?? before.max_discount_bp ?? 0)),
      max_payment_rials: Math.max(0, Math.round(input.maxPaymentRials ?? before.max_payment_rials ?? 0)),
      max_invoice_rials: Math.max(0, Math.round(input.maxInvoiceRials ?? before.max_invoice_rials ?? 0)) };
    if (id === this.currentUserId && !after.active) throw new Error('کاربر جاری را نمی‌شود غیرفعال کرد');
    if (before.role_key === 'system_admin' && before.active && this.activeSystemAdmins(id) < 1
      && (after.role !== 'system_admin' || !after.active))
      throw new Error('دست‌کم یک مدیر سیستم فعال لازم است');
    this.tx(() => {
      this.db.prepare('UPDATE users SET name=?, username=?, role=?, role_id=?, active=?, max_discount_bp=?, max_payment_rials=?, max_invoice_rials=? WHERE id=?')
        .run(after.name, after.username, after.role, after.role_id, after.active,
          after.max_discount_bp, after.max_payment_rials, after.max_invoice_rials, id);
      this.auditDiff('user', id, { ...before, role: before.role_key ?? legacyRoleKey(before.role) }, after,
        ['name', 'username', 'role', 'active', 'max_discount_bp', 'max_payment_rials', 'max_invoice_rials']);
    });
    return id;
  }
  // ---------- پشتیبان رمزشده ----------
  /** بکاپ روزانهٔ خودکار (شروع برنامه و هر ۶ ساعت صدا زده می‌شود؛ روزی یک فایل). */
  autoBackup(): void { if (this.dbPath) ensureDailyBackup(this.db, this.dbPath); }
  backupStatus() {
    this.requirePerm('backup', 'view');
    return this.dbPath ? backupInfo(this.dbPath) : { dir: '', count: 0, lastAt: null, lastName: null };
  }
  exportEncryptedBackup(password: string): { data: string; createdAt: string } {
    this.requirePerm('backup', 'export');
    const plain = Buffer.from((this.db as any).serialize());
    const data = encryptBackup(plain, password);
    this.audit(this.actor(), 'backup_export', 'settings', null, 'backup', null, new Date().toISOString());
    return { data, createdAt: new Date().toISOString() };
  }
  verifyEncryptedBackup(data: string, password: string): { createdAt: string; sizeBytes: number } {
    this.requirePerm('backup', 'view');
    const { plain, createdAt } = decryptBackup(data, password);
    if (plain.subarray(0, 15).toString('utf8') !== 'SQLite format 3') throw new Error('محتوای پشتیبان دیتابیس معتبر نیست');
    return { createdAt, sizeBytes: plain.length };
  }
  /** بازیابی امن: فایل کنار دیتابیس گذاشته می‌شود و در شروع بعدی، با نگه‌داشتن نسخهٔ فعلی، جایگزین می‌شود. */
  restoreEncryptedBackup(data: string, password: string): { staged: true; createdAt: string } {
    this.requireManager('restore_backup');
    const { plain, createdAt } = decryptBackup(data, password);
    if (plain.subarray(0, 15).toString('utf8') !== 'SQLite format 3') throw new Error('محتوای پشتیبان دیتابیس معتبر نیست');
    if (!this.dbPath || this.dbPath === ':memory:') throw new Error('مسیر دیتابیس برای بازیابی مشخص نیست');
    fs.writeFileSync(this.dbPath + '.restore-pending', plain);
    this.audit(this.actor(), 'backup_restore_staged', 'settings', null, 'backup', null, createdAt);
    return { staged: true, createdAt };
  }
  dashboardStats(dateIso = today()) {
    this.requirePerm('dashboard', 'view');
    const sum = (sql: string, ...p: any[]) => Number(this.one(sql, ...p).v ?? 0);
    const day = (type: string) => sum("SELECT COALESCE(SUM(total_rials),0) v FROM documents WHERE doc_type=? AND status='posted' AND date_iso=?", type, dateIso);
    const products = this.listProducts();
    return {
      dateIso,
      salesToday: day('sale'), salesCountToday: sum("SELECT COUNT(*) v FROM documents WHERE doc_type='sale' AND status='posted' AND date_iso=?", dateIso),
      purchasesToday: day('purchase'),
      receiptsToday: sum("SELECT COALESCE(SUM(amount_rials),0) v FROM payments WHERE date_iso=? AND party_type='customer'", dateIso),
      productCount: products.length,
      stockValueRials: products.reduce((s, p) => s + p.stockValueRials, 0),
      lowStockCount: this.lowStock().length,
      chequeAlerts: this.chequeAlerts(7, dateIso).length,
      trial: this.trialBalance(),
    };
  }
  /** Daily sales totals + cogs for the last N days ending at toIso (real documents only). */
  salesSeries(days = 30, toIso = today()) {
    this.requirePerm('dashboard', 'view');
    const rows = this.all(`SELECT d.date_iso, COALESCE(SUM(d.total_rials),0) total, COUNT(*) n,
      COALESCE((SELECT SUM(dl.cost_rials) FROM document_lines dl JOIN documents d2 ON d2.id=dl.document_id
        WHERE d2.doc_type='sale' AND d2.status='posted' AND d2.date_iso=d.date_iso),0) cogs
      FROM documents d WHERE d.doc_type='sale' AND d.status='posted' AND d.date_iso<=? AND d.date_iso>date(?,?)
      GROUP BY d.date_iso ORDER BY d.date_iso`, toIso, toIso, `-${days} days`);
    const byDate = new Map(rows.map(r => [r.date_iso, r]));
    const out: { dateIso: string; totalRials: number; cogsRials: number; count: number }[] = [];
    for (let i = days - 1; i >= 0; i--) {
      const d = new Date(new Date(toIso + 'T12:00:00').getTime() - i * 86400000).toISOString().slice(0, 10);
      const r = byDate.get(d);
      out.push({ dateIso: d, totalRials: Number(r?.total ?? 0), cogsRials: Number(r?.cogs ?? 0), count: Number(r?.n ?? 0) });
    }
    return out;
  }
  bestSellers(fromIso = '0000-01-01', toIso = '9999-12-31', limit = 10) {
    this.requirePerm('reports', 'view');
    return this.all(`SELECT p.id, p.name, p.unit, SUM(dl.qty) qty, SUM(dl.net_rials) net, SUM(dl.cost_rials) cost
      FROM document_lines dl JOIN documents d ON d.id=dl.document_id JOIN products p ON p.id=dl.product_id
      WHERE d.doc_type='sale' AND d.status='posted' AND d.date_iso BETWEEN ? AND ?
      GROUP BY p.id ORDER BY net DESC LIMIT ?`, fromIso, toIso, limit)
      .map(r => ({ id: r.id, name: r.name, unit: r.unit, qty: Number(r.qty), netRials: Number(r.net), costRials: Number(r.cost) }));
  }
  journalList(limit = 500) {
    this.requirePerm('accounting', 'view');
    return this.all(`SELECT je.id entry_id, je.document_id, je.date_iso, je.description, d.doc_type, d.doc_number,
      jl.account_code, a.name account_name, jl.tafzili_type, jl.tafzili_id, jl.debit_rials, jl.credit_rials
      FROM journal_entries je JOIN journal_lines jl ON jl.entry_id=je.id
      JOIN accounts a ON a.code=jl.account_code LEFT JOIN documents d ON d.id=je.document_id
      ORDER BY je.date_iso DESC, je.id DESC, jl.id LIMIT ?`, limit);
  }
  partyStatement(partyType: 'customer' | 'supplier', partyId: number) {
    const account = partyType === 'customer' ? '1030' : '2010';
    const rows = this.all(`SELECT je.date_iso, je.description, je.document_id, d.doc_type, d.doc_number, jl.debit_rials, jl.credit_rials
      FROM journal_lines jl JOIN journal_entries je ON je.id=jl.entry_id LEFT JOIN documents d ON d.id=je.document_id
      WHERE jl.account_code=? AND jl.tafzili_type=? AND jl.tafzili_id=? ORDER BY je.date_iso, je.id, jl.id`, account, partyType, partyId);
    let bal = 0;
    return rows.map(r => { bal += Number(r.debit_rials) - Number(r.credit_rials); return { ...r, balance: partyType === 'customer' ? bal : -bal }; });
  }
  listPayments(limit = 300) {
    return this.all(`SELECT p.*, b.name bank_name, d.doc_type, d.doc_number FROM payments p
      LEFT JOIN bank_accounts b ON b.id=p.bank_account_id LEFT JOIN documents d ON d.id=p.document_id
      ORDER BY p.date_iso DESC, p.id DESC LIMIT ?`, limit);
  }
  // ---------- کالا و تأمین‌کننده: بارکد، کد تأمین‌کننده، واحد، تاریخچه ----------
  addProductBarcode(productId: number, barcode: string, note?: string): number {
    this.requirePerm('products', 'edit');
    const id = this.run('INSERT INTO product_barcodes(product_id,barcode,note) VALUES (?,?,?)', productId, barcode.trim(), note ?? null);
    this.audit(this.actor(), 'create', 'product_barcode', id, 'barcode', null, barcode);
    return id;
  }
  removeProductBarcode(id: number): void {
    this.requirePerm('products', 'edit');
    this.db.prepare('DELETE FROM product_barcodes WHERE id=?').run(id);
    this.audit(this.actor(), 'delete', 'product_barcode', id);
  }
  listProductBarcodes(productId: number) { return this.all('SELECT * FROM product_barcodes WHERE product_id=? ORDER BY id', productId); }
  setSupplierProduct(supplierId: number, productId: number, supplierCode?: string): void {
    this.requirePerm('purchases', 'edit');
    this.db.prepare(`INSERT INTO supplier_products(supplier_id,product_id,supplier_code) VALUES (?,?,?)
      ON CONFLICT(supplier_id,product_id) DO UPDATE SET supplier_code=excluded.supplier_code`)
      .run(supplierId, productId, supplierCode ?? null);
    this.audit(this.actor(), 'update', 'supplier_product', productId, 'supplier_code', null, supplierCode);
  }
  listSupplierProducts(supplierId?: number) {
    return this.all(`SELECT sp.*, p.name product_name, s.name supplier_name FROM supplier_products sp
      JOIN products p ON p.id=sp.product_id JOIN suppliers s ON s.id=sp.supplier_id
      ${supplierId ? 'WHERE sp.supplier_id=?' : ''} ORDER BY s.name, p.name`, ...(supplierId ? [supplierId] : []));
  }
  /** جستجوی کالا با نام، هر بارکد، یا کد کالای تأمین‌کننده. */
  findProducts(query: string, supplierId?: number) {
    const q = `%${query.trim()}%`;
    return this.all(`SELECT DISTINCT p.id FROM products p
      LEFT JOIN product_barcodes pb ON pb.product_id=p.id
      LEFT JOIN supplier_products sp ON sp.product_id=p.id ${supplierId ? 'AND sp.supplier_id=' + Number(supplierId) : ''}
      WHERE p.active=1 AND (p.name LIKE ? OR p.barcode LIKE ? OR pb.barcode LIKE ? OR sp.supplier_code LIKE ?)
      ORDER BY p.name LIMIT 50`, q, q, q, q).map(r => this.getProduct(r.id));
  }
  listUnits() { return this.all('SELECT * FROM units WHERE active=1 ORDER BY kind, base_factor, name'); }
  createUnit(input: { name: string; kind: 'count' | 'weight' | 'pack'; baseFactor: number }): number {
    this.requirePerm('products', 'create');
    assertInt(input.baseFactor, 'baseFactor');
    if (input.baseFactor <= 0) throw new Error('ضریب تبدیل باید مثبت باشد');
    const id = this.run('INSERT INTO units(name,kind,base_factor) VALUES (?,?,?)', input.name.trim(), input.kind, input.baseFactor);
    this.audit(this.actor(), 'create', 'unit', id, 'name', null, input.name);
    return id;
  }
  setProductUnits(productId: number, units: { unitId: number; purchaseDefault?: boolean; saleDefault?: boolean }[]): void {
    this.requirePerm('products', 'edit');
    this.tx(() => {
      this.db.prepare('DELETE FROM product_units WHERE product_id=?').run(productId);
      for (const u of units) this.run('INSERT INTO product_units(product_id,unit_id,is_purchase_default,is_sale_default) VALUES (?,?,?,?)',
        productId, u.unitId, u.purchaseDefault ? 1 : 0, u.saleDefault ? 1 : 0);
    });
  }
  listProductUnits(productId: number) {
    return this.all(`SELECT pu.*, u.name, u.kind, u.base_factor FROM product_units pu JOIN units u ON u.id=pu.unit_id
      WHERE pu.product_id=? ORDER BY u.base_factor`, productId);
  }
  supplierHistory(supplierId: number) {
    return {
      supplier: this.one('SELECT * FROM suppliers WHERE id=?', supplierId),
      balanceRials: this.hasSensitive('view_party_balances') ? this.partyBalanceRaw('supplier', supplierId) : 0,
      statement: this.partyStatement('supplier', supplierId),
      purchases: this.all(`SELECT * FROM documents WHERE doc_type='purchase' AND party_type='supplier' AND party_id=? ORDER BY date_iso DESC, id DESC`, supplierId)
        .map(d => ({ ...d, balance: this.invoiceBalance(d.id) })),
      payments: this.all(`SELECT * FROM payments WHERE party_type='supplier' AND party_id=? ORDER BY date_iso DESC, id DESC`, supplierId),
      cheques: this.listCheques({ partyId: supplierId }),
    };
  }
  customerHistory(customerId: number) {
    return {
      customer: this.one('SELECT * FROM customers WHERE id=?', customerId),
      balanceRials: this.hasSensitive('view_party_balances') ? this.partyBalanceRaw('customer', customerId) : 0,
      statement: this.partyStatement('customer', customerId),
      sales: this.all(`SELECT * FROM documents WHERE doc_type='sale' AND party_type='customer' AND party_id=? ORDER BY date_iso DESC, id DESC`, customerId),
      payments: this.all(`SELECT * FROM payments WHERE party_type='customer' AND party_id=? ORDER BY date_iso DESC, id DESC`, customerId),
      cheques: this.listCheques({ partyId: customerId }),
    };
  }

  // ---------- گزارش‌های خرید و چک ----------
  purchaseReport(fromIso = '0000-01-01', toIso = '9999-12-31', groupBy: 'supplier' | 'product' | 'period' = 'supplier') {
    this.requirePerm('reports', 'view');
    if (groupBy === 'product') return this.all(`SELECT p.id, p.name, SUM(dl.qty) qty, SUM(dl.gross_rials) gross,
      SUM(dl.discount_rials) discount, SUM(dl.freight_rials) freight, SUM(dl.vat_rials) vat, SUM(dl.net_rials) net, COUNT(DISTINCT d.id) docs
      FROM document_lines dl JOIN documents d ON d.id=dl.document_id JOIN products p ON p.id=dl.product_id
      WHERE d.doc_type='purchase' AND d.status='posted' AND d.date_iso BETWEEN ? AND ? GROUP BY p.id ORDER BY net DESC`, fromIso, toIso);
    if (groupBy === 'period') return this.all(`SELECT substr(date_iso,1,7) period, COUNT(*) docs, SUM(gross_rials) gross,
      SUM(discount_amount_rials) discount, SUM(freight_rials) freight, SUM(vat_rials) vat, SUM(total_rials) total
      FROM documents WHERE doc_type='purchase' AND status='posted' AND date_iso BETWEEN ? AND ?
      GROUP BY period ORDER BY period`, fromIso, toIso);
    return this.all(`SELECT s.id, s.name, COUNT(*) docs, SUM(d.gross_rials) gross, SUM(d.discount_amount_rials) discount,
      SUM(d.freight_rials) freight, SUM(d.vat_rials) vat, SUM(d.total_rials) total
      FROM documents d JOIN suppliers s ON s.id=d.party_id
      WHERE d.doc_type='purchase' AND d.status='posted' AND d.date_iso BETWEEN ? AND ?
      GROUP BY s.id ORDER BY total DESC`, fromIso, toIso);
  }
  priceHistory(productId?: number) {
    this.requirePerm('reports', 'view');
    this.requireSensitive('view_purchase_price');
    return this.all(`SELECT dl.product_id, p.name product_name, d.party_id supplier_id, s.name supplier_name,
      d.date_iso, d.doc_number, dl.unit_price_rials, dl.qty, dl.net_rials
      FROM document_lines dl JOIN documents d ON d.id=dl.document_id JOIN products p ON p.id=dl.product_id
      LEFT JOIN suppliers s ON s.id=d.party_id
      WHERE d.doc_type='purchase' AND d.status='posted' ${productId ? 'AND dl.product_id=?' : ''}
      ORDER BY dl.product_id, d.date_iso, d.id`, ...(productId ? [productId] : []));
  }
  inventoryValueReport() {
    this.requirePerm('reports', 'view');
    const products = this.listProducts();
    return { totalRials: products.reduce((s, p) => s + p.stockValueRials, 0),
      rows: products.map(p => ({ id: p.id, name: p.name, unit: p.unit, stockQty: p.stockQty,
        avgCostScaled: p.avgCostScaled, valueRials: p.stockValueRials, minStock: p.minStock })) };
  }
  reorderSuggestions() {
    this.requirePerm('reports', 'view');
    return this.lowStock().map(p => {
      const minBase = p.unit === 'weight' ? p.minStock * 1000 : p.minStock;
      const preferred = p.preferredSupplierId
        ? this.one('SELECT name FROM suppliers WHERE id=?', p.preferredSupplierId)?.name : null;
      return { productId: p.id, name: p.name, unit: p.unit, stockQty: p.stockQty, minStockBase: minBase,
        suggestedQty: Math.max(minBase * 2 - p.stockQty, minBase), preferredSupplierId: p.preferredSupplierId,
        preferredSupplierName: preferred, lastPurchasePriceRials: p.purchasePriceRials };
    });
  }
  /**
   * دادهٔ تجربهٔ ثبت سریع خرید برای یک تأمین‌کننده:
   * آخرین قیمت/واحد خرید هر کالا از همان تأمین‌کننده، کد کالای تأمین‌کننده،
   * و آخرین فاکتور خرید او برای «کپی از آخرین فاکتور».
   */
  purchaseUxData(supplierId: number) {
    const codes = supplierId
      ? this.all(`SELECT product_id, supplier_code, last_price_rials, last_purchase_date_iso
          FROM supplier_products WHERE supplier_id=?`, supplierId)
      : [];
    const defaults: Record<number, { unitPriceRials: number; unitId: number | null; dateIso: string; docNumber: number }> = {};
    if (supplierId) {
      const rows = this.all(`SELECT dl.product_id, dl.unit_price_rials, dl.unit_id, d.date_iso, d.doc_number
        FROM document_lines dl JOIN documents d ON d.id=dl.document_id
        WHERE d.doc_type='purchase' AND d.status='posted' AND d.party_type='supplier' AND d.party_id=?
        ORDER BY d.date_iso DESC, d.id DESC, dl.id DESC`, supplierId);
      for (const r of rows) if (!defaults[r.product_id])
        defaults[r.product_id] = { unitPriceRials: r.unit_price_rials, unitId: r.unit_id ?? null, dateIso: r.date_iso, docNumber: r.doc_number };
    }
    let lastInvoice: any = null;
    if (supplierId) {
      const doc = this.one(`SELECT * FROM documents WHERE doc_type='purchase' AND status='posted'
        AND party_type='supplier' AND party_id=? ORDER BY date_iso DESC, id DESC LIMIT 1`, supplierId);
      if (doc) lastInvoice = { ...doc, lines: this.all(`SELECT dl.*, p.name product_name, p.unit
        FROM document_lines dl JOIN products p ON p.id=dl.product_id WHERE dl.document_id=? ORDER BY dl.id`, doc.id) };
    }
    if (!this.hasSensitive('view_purchase_price')) {
      for (const c of codes) c.last_price_rials = null;
      for (const d of Object.values(defaults)) d.unitPriceRials = 0;
      if (lastInvoice) for (const l of lastInvoice.lines) l.unit_price_rials = 0;
    }
    return { codes, defaults, lastInvoice };
  }
  discrepancyReport() {
    this.requirePerm('reports', 'view');
    return this.all(`SELECT d.id document_id, d.doc_number, d.date_iso, s.name supplier_name, p.name product_name,
      dl.invoiced_qty, dl.received_qty, dl.received_qty - dl.invoiced_qty diff_qty, dl.unit_price_rials
      FROM document_lines dl JOIN documents d ON d.id=dl.document_id JOIN products p ON p.id=dl.product_id
      LEFT JOIN suppliers s ON s.id=d.party_id
      WHERE d.doc_type='purchase' AND d.status='posted' AND dl.invoiced_qty IS NOT NULL AND dl.received_qty <> dl.invoiced_qty
      ORDER BY d.date_iso DESC`);
  }
  returnsWasteReport(fromIso = '0000-01-01', toIso = '9999-12-31') {
    this.requirePerm('reports', 'view');
    const returns = this.all(`SELECT doc_type, COUNT(*) docs, COALESCE(SUM(total_rials),0) total FROM documents
      WHERE doc_type IN ('sales_return','purchase_return') AND status='posted' AND date_iso BETWEEN ? AND ?
      GROUP BY doc_type`, fromIso, toIso);
    const waste = this.one(`SELECT COALESCE(SUM(debit_rials-credit_rials),0) v FROM journal_lines WHERE account_code='6030'`);
    const movements = this.all(`SELECT movement_type, COUNT(*) n, COALESCE(SUM(qty),0) qty, COALESCE(SUM(amount_rials),0) amount
      FROM stock_movements GROUP BY movement_type ORDER BY movement_type`);
    return { returns, wasteRials: Number(waste.v), movements };
  }
  chequeReport() {
    this.requirePerm('reports', 'view');
    return {
      dashboard: this.chequeDashboard(),
      monthlyCommitments: this.chequeMonthlyCommitments(),
      bounced: this.listCheques({ status: 'bounced' }),
      byStatus: this.all(`SELECT direction, status, COUNT(*) n, SUM(amount_rials) total FROM cheques GROUP BY direction, status ORDER BY direction, status`),
    };
  }
  /** تعدیل انبارگردانی و ضایعات به‌صورت حرکت انبار با سند حسابداری. */
  postStockAdjustment(input: { productId: number; qtyDelta: number; reason: string; kind?: 'adjustment' | 'waste'; dateIso?: string }): number {
    this.requirePerm('warehouse', 'create');
    return this.tx(() => {
      const date = input.dateIso ?? today();
      assertInt(input.qtyDelta, 'qtyDelta');
      if (!input.qtyDelta) throw new Error('مقدار تعدیل صفر است');
      if (!input.reason?.trim()) throw new Error('علت تعدیل/ضایعات الزامی است');
      const p = this.getProduct(input.productId);
      const stock = this.stockOf(p.id);
      const amount = Math.round((Math.abs(input.qtyDelta) * stock.avgCostScaled) / COST_SCALE);
      const docId = this.insertDocument(input.kind === 'waste' ? 'stock_waste' : 'stock_adjustment', date, null, null, { total: amount }, null, input.reason);
      const lineId = this.run(`INSERT INTO document_lines(document_id,product_id,qty,unit_price_rials,gross_rials,discount_rials,net_rials,cost_rials,qty_base)
        VALUES (?,?,?,?,?,0,?,?,?)`, docId, p.id, Math.abs(input.qtyDelta), 0, amount, amount, amount, Math.abs(input.qtyDelta));
      this.run('INSERT INTO stock_movements(product_id,document_id,document_line_id,qty,unit_cost_scaled,amount_rials,movement_type) VALUES (?,?,?,?,?,?,?)',
        p.id, docId, lineId, input.qtyDelta, stock.avgCostScaled, input.qtyDelta > 0 ? amount : -amount,
        input.kind === 'waste' ? 'waste' : 'stock_adjustment');
      if (input.qtyDelta > 0) this.journal(docId, date, 'اصلاح موجودی: ' + input.reason, [
        { account: '1040', debit: amount }, { account: '7010', credit: amount }]);
      else this.journal(docId, date, (input.kind === 'waste' ? 'ضایعات: ' : 'کسری انبار: ') + input.reason, [
        { account: '6030', debit: amount }, { account: '1040', credit: amount }]);
      this.audit(this.actor(), 'create', 'document', docId, 'qty_delta', null, input.qtyDelta);
      this.queueStockSync([p.id], docId);
      return docId;
    });
  }


  // ---------- گزارشات و ناوبری: لیست اسناد، جستجوی سراسری، گزارش‌های گروه‌بندی‌شده ----------
  private voidedByName(doc: any): string | null {
    if (!doc.voided_by) return null;
    return this.one('SELECT name FROM users WHERE id=?', doc.voided_by)?.name ?? null;
  }
  private partyNameOf(doc: any): string | null {
    if (!doc.party_type || !doc.party_id) return null;
    const table = doc.party_type === 'supplier' ? 'suppliers' : 'customers';
    return this.one(`SELECT name FROM ${table} WHERE id=?`, doc.party_id)?.name ?? null;
  }
  /** سند با طرف حساب، ردیف‌ها، پرداخت‌ها، چک‌های مرتبط و وضعیت تسویه — برای کارت تأیید و مشاهده سند. */
  documentDetail(id: number) {
    const doc = this.getDocument(id);
    const balance = ['purchase', 'sale'].includes(doc.doc_type) ? this.invoiceBalance(id) : null;
    return {
      ...doc, party_name: this.partyNameOf(doc), voided_by_name: this.voidedByName(doc),
      payments: this.all(`SELECT p.*, b.name bank_name FROM payments p
        LEFT JOIN bank_accounts b ON b.id=p.bank_account_id WHERE p.document_id=? ORDER BY p.id`, id),
      allocations: this.all(`SELECT pa.*, p.method, p.date_iso FROM payment_allocations pa
        JOIN payments p ON p.id=pa.payment_id WHERE pa.document_id=? ORDER BY pa.id`, id),
      cheques: this.listCheques({}).filter((c: any) => c.document_id === id),
      balance,
      paidRials: balance ? balance.allocatedRials + balance.chequeRials : doc.total_rials,
      balanceRials: balance ? balance.balanceRials : 0,
      paymentStatus: balance ? balance.status : 'settled',
    };
  }
  /** لیست اسناد با مانده و وضعیت تسویه؛ مبنای لیست فاکتورهای خرید و گزارش‌های سندمحور. */
  documentsList(opts: { docType?: string; fromIso?: string; toIso?: string; partyId?: number;
    status?: string; paymentStatus?: string; query?: string; limit?: number } = {}) {
    const where: string[] = []; const args: any[] = [];
    if (opts.docType) { where.push('d.doc_type=?'); args.push(opts.docType); }
    if (opts.fromIso) { where.push('d.date_iso>=?'); args.push(opts.fromIso); }
    if (opts.toIso) { where.push('d.date_iso<=?'); args.push(opts.toIso); }
    if (opts.partyId) { where.push('d.party_id=?'); args.push(opts.partyId); }
    if (opts.status && opts.status !== 'all') { where.push('d.status=?'); args.push(opts.status); }
    if (opts.query?.trim()) {
      const q = `%${opts.query.trim()}%`;
      where.push(`(CAST(d.doc_number AS TEXT) LIKE ? OR d.supplier_invoice_no LIKE ?
        OR EXISTS (SELECT 1 FROM suppliers s WHERE d.party_type='supplier' AND s.id=d.party_id AND s.name LIKE ?)
        OR EXISTS (SELECT 1 FROM customers c WHERE d.party_type='customer' AND c.id=d.party_id AND c.name LIKE ?)
        OR EXISTS (SELECT 1 FROM document_lines dl JOIN products p ON p.id=dl.product_id
          WHERE dl.document_id=d.id AND p.name LIKE ?))`);
      args.push(q, q, q, q, q);
    }
    const rows = this.all(`SELECT d.* FROM documents d ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
      ORDER BY d.date_iso DESC, d.id DESC LIMIT ?`, ...args, opts.limit ?? 1000);
    const todayIso = today();
    return rows.map(d => {
      const bal = ['purchase', 'sale'].includes(d.doc_type) && d.status === 'posted' ? this.invoiceBalance(d.id) : null;
      return { ...d, party_name: this.partyNameOf(d), voided_by_name: this.voidedByName(d),
        paidRials: bal ? bal.allocatedRials + bal.chequeRials + bal.returnedRials : 0,
        balanceRials: bal ? bal.balanceRials : 0,
        paymentStatus: bal ? bal.status : null,
        overdue: !!(bal && bal.balanceRials > 0 && (d.due_date_iso ?? d.date_iso) < todayIso) };
    }).filter(d => !opts.paymentStatus || opts.paymentStatus === 'all' || d.paymentStatus === opts.paymentStatus
      || (opts.paymentStatus === 'overdue' && d.overdue));
  }
  /** جستجوی سراسری: سند با شماره/شماره فاکتور تأمین‌کننده/نام طرف/نام کالا، کالا، طرف حساب و چک. */
  globalSearch(query: string) {
    const q = query.trim();
    if (!q) return { documents: [], products: [], parties: [], cheques: [] };
    const like = `%${q}%`;
    const documents = this.documentsList({ query: q, limit: 30 });
    const products = this.findProducts(q).slice(0, 10);
    const parties = [
      ...this.all('SELECT id, name FROM suppliers WHERE name LIKE ? ORDER BY name LIMIT 10', like)
        .map(r => ({ ...r, partyType: 'supplier' })),
      ...this.all('SELECT id, name FROM customers WHERE name LIKE ? ORDER BY name LIMIT 10', like)
        .map(r => ({ ...r, partyType: 'customer' })),
    ];
    const cheques = this.listCheques({ q }).slice(0, 10).map((c: any) => ({
      ...c, party_name: c.payee_type && c.payee_id
        ? this.one(`SELECT name FROM ${c.payee_type === 'supplier' ? 'suppliers' : 'customers'} WHERE id=?`, c.payee_id)?.name : null,
    }));
    return { documents, products, parties, cheques };
  }
  /** مانده حساب همه تأمین‌کنندگان با فاکتورهای تسویه‌نشده و معوق. */
  supplierBalances() {
    this.requirePerm('reports', 'view');
    const unsettled = this.unsettledInvoices('supplier');
    return this.listSuppliers().map((s: any) => {
      const mine = unsettled.filter(u => u.party_id === s.id);
      return { id: s.id, name: s.name, active: s.active,
        balanceRials: this.hasSensitive('view_party_balances') ? this.partyBalanceRaw('supplier', s.id) : 0,
        unsettledCount: mine.length,
        unsettledRials: mine.reduce((a, u) => a + u.balanceRials, 0),
        overdueCount: mine.filter(u => u.overdue).length,
        overdueRials: mine.filter(u => u.overdue).reduce((a, u) => a + u.balanceRials, 0) };
    }).sort((a, b) => b.balanceRials - a.balanceRials);
  }
  /** گزارش پرداخت‌ها و دریافت‌ها در بازه. */
  paymentsReport(fromIso = '0000-01-01', toIso = '9999-12-31', partyType?: string) {
    this.requirePerm('reports', 'view');
    const rows = this.all(`SELECT p.*, b.name bank_name, d.doc_type, d.doc_number FROM payments p
      LEFT JOIN bank_accounts b ON b.id=p.bank_account_id LEFT JOIN documents d ON d.id=p.document_id
      WHERE p.date_iso BETWEEN ? AND ? ${partyType ? 'AND p.party_type=?' : ''}
      ORDER BY p.date_iso DESC, p.id DESC`, fromIso, toIso, ...(partyType ? [partyType] : []))
      .map(p => ({ ...p, party_name: p.party_type && p.party_id
        ? this.one(`SELECT name FROM ${p.party_type === 'supplier' ? 'suppliers' : 'customers'} WHERE id=?`, p.party_id)?.name : null }));
    return { rows,
      totalInRials: rows.filter(p => p.party_type === 'customer').reduce((a, p) => a + p.amount_rials, 0),
      totalOutRials: rows.filter(p => p.party_type === 'supplier').reduce((a, p) => a + p.amount_rials, 0) };
  }
  /** کارتکس کالا: همه حرکت‌های انبار یک کالا با موجودی لحظه‌ای. */
  productKardex(productId: number, fromIso = '0000-01-01', toIso = '9999-12-31') {
    this.requirePerm('reports', 'view');
    const product = this.getProduct(productId);
    const all = this.all(`SELECT m.*, d.doc_type, d.doc_number, d.date_iso, d.party_type, d.party_id
      FROM stock_movements m JOIN documents d ON d.id=m.document_id
      WHERE m.product_id=? ORDER BY d.date_iso, m.id`, productId);
    let running = 0;
    const rows = all.map(m => { running += m.qty; return { ...m, runningQty: running,
      party_name: this.partyNameOf(m) }; })
      .filter(m => m.date_iso >= fromIso && m.date_iso <= toIso);
    return { product, rows, closingQty: product.stockQty, valueRials: product.stockValueRials };
  }
  /** کالاهای راکد: بدون فروش در N روز گذشته. */
  staleProducts(days = 60, asOfIso = today()) {
    this.requirePerm('reports', 'view');
    const cutoff = new Date(new Date(asOfIso + 'T12:00:00').getTime() - days * 86400000).toISOString().slice(0, 10);
    return this.listProducts().map(p => {
      const last = this.one(`SELECT MAX(d.date_iso) last_sale FROM document_lines dl
        JOIN documents d ON d.id=dl.document_id
        WHERE dl.product_id=? AND d.doc_type='sale' AND d.status='posted'`, p.id);
      const lastSale = last?.last_sale ?? null;
      return { id: p.id, name: p.name, unit: p.unit, category: p.category, stockQty: p.stockQty,
        valueRials: p.stockValueRials, lastSaleIso: lastSale,
        daysSinceSale: lastSale ? Math.floor((new Date(asOfIso).getTime() - new Date(lastSale).getTime()) / 86400000) : null };
    }).filter(p => !p.lastSaleIso || p.lastSaleIso <= cutoff)
      .sort((a, b) => b.valueRials - a.valueRials);
  }
  /** فروش روزانه/ماهانه با سود؛ کانال سایت تا فعال شدن همگام‌سازی صفر و صادقانه است. */
  salesPeriodReport(fromIso = '0000-01-01', toIso = '9999-12-31', granularity: 'day' | 'month' = 'day') {
    this.requirePerm('reports', 'view');
    const key = granularity === 'month' ? 'substr(d.date_iso,1,7)' : 'd.date_iso';
    return this.all(`SELECT ${key} period, COUNT(DISTINCT d.id) docs, SUM(d.total_rials) total,
      COALESCE((SELECT SUM(dl.cost_rials) FROM document_lines dl JOIN documents d2 ON d2.id=dl.document_id
        WHERE d2.doc_type='sale' AND d2.status='posted' AND ${granularity === 'month' ? 'substr(d2.date_iso,1,7)' : 'd2.date_iso'}=${key}),0) cogs
      FROM documents d WHERE d.doc_type='sale' AND d.status='posted' AND d.date_iso BETWEEN ? AND ?
      GROUP BY period ORDER BY period`, fromIso, toIso)
      .map(r => ({ period: r.period, docs: Number(r.docs), storeRials: Number(r.total), siteRials: 0,
        totalRials: Number(r.total), cogsRials: this.hasSensitive('view_product_profit') ? Number(r.cogs) : 0, profitRials: this.hasSensitive('view_product_profit') ? Number(r.total) - Number(r.cogs) : 0 }));
  }
  /** سود ناخالص به تفکیک کالا یا دسته‌بندی در بازه. */
  profitReport(fromIso = '0000-01-01', toIso = '9999-12-31', groupBy: 'product' | 'category' = 'product') {
    this.requirePerm('reports', 'view');
    this.requireSensitive('view_profit_loss');
    const rows = groupBy === 'category'
      ? this.all(`SELECT COALESCE(c.name,p.category,'بدون دسته') name, SUM(dl.qty) qty, SUM(dl.net_rials) net, SUM(dl.cost_rials) cost
          FROM document_lines dl JOIN documents d ON d.id=dl.document_id JOIN products p ON p.id=dl.product_id
          LEFT JOIN categories c ON c.id=p.category_id
          WHERE d.doc_type='sale' AND d.status='posted' AND d.date_iso BETWEEN ? AND ?
          GROUP BY name ORDER BY (net-cost) DESC`, fromIso, toIso)
      : this.all(`SELECT p.id, p.name, p.unit, p.category, SUM(dl.qty) qty, SUM(dl.net_rials) net, SUM(dl.cost_rials) cost
          FROM document_lines dl JOIN documents d ON d.id=dl.document_id JOIN products p ON p.id=dl.product_id
          WHERE d.doc_type='sale' AND d.status='posted' AND d.date_iso BETWEEN ? AND ?
          GROUP BY p.id ORDER BY (net-cost) DESC`, fromIso, toIso);
    return rows.map(r => { const net = Number(r.net), cost = Number(r.cost);
      return { ...r, qty: Number(r.qty), netRials: net, costRials: cost, profitRials: net - cost,
        marginBp: net > 0 ? Math.round(((net - cost) * 10000) / net) : 0 }; });
  }
  /** جریان نقدی ماهانه: ورودی از مشتری و وصول چک، خروجی پرداخت تأمین‌کننده و هزینه و پاس چک. */
  cashflowMonthly(fromIso = '0000-01-01', toIso = '9999-12-31') {
    this.requirePerm('reports', 'view');
    const months = new Map<string, { month: string; inflowRials: number; outflowRials: number }>();
    const add = (month: string, field: 'inflowRials' | 'outflowRials', amount: number) => {
      const m = months.get(month) ?? { month, inflowRials: 0, outflowRials: 0 };
      m[field] += amount; months.set(month, m);
    };
    for (const p of this.all(`SELECT substr(date_iso,1,7) month, party_type, SUM(amount_rials) total FROM payments
      WHERE date_iso BETWEEN ? AND ? GROUP BY month, party_type`, fromIso, toIso)) {
      if (p.party_type === 'customer') add(p.month, 'inflowRials', Number(p.total));
      else add(p.month, 'outflowRials', Number(p.total)); // تأمین‌کننده و هزینه
    }
    for (const d of this.all(`SELECT substr(date_iso,1,7) month, doc_type, SUM(total_rials) total FROM documents
      WHERE doc_type IN ('cheque_payment','cheque_collect') AND status='posted' AND date_iso BETWEEN ? AND ?
      GROUP BY month, doc_type`, fromIso, toIso)) {
      if (d.doc_type === 'cheque_collect') add(d.month, 'inflowRials', Number(d.total));
      else add(d.month, 'outflowRials', Number(d.total));
    }
    return [...months.values()].sort((a, b) => a.month.localeCompare(b.month))
      .map(m => ({ ...m, netRials: m.inflowRials - m.outflowRials }));
  }
  /** مالیات بر ارزش افزوده خرید و فروش در بازه. */
  vatReport(fromIso = '0000-01-01', toIso = '9999-12-31') {
    this.requirePerm('reports', 'view');
    const purchase = this.one(`SELECT COUNT(*) docs, COALESCE(SUM(vat_rials),0) vat FROM documents
      WHERE doc_type='purchase' AND status='posted' AND date_iso BETWEEN ? AND ?`, fromIso, toIso);
    const sale = this.one(`SELECT COUNT(DISTINCT d.id) docs, COALESCE(SUM(dl.vat_rials),0) vat
      FROM document_lines dl JOIN documents d ON d.id=dl.document_id
      WHERE d.doc_type='sale' AND d.status='posted' AND d.date_iso BETWEEN ? AND ?`, fromIso, toIso);
    return { purchaseDocs: Number(purchase.docs), purchaseVatRials: Number(purchase.vat),
      saleDocs: Number(sale.docs), saleVatRials: Number(sale.vat),
      netVatRials: Number(sale.vat) - Number(purchase.vat) };
  }
  /** اسناد ابطال‌شده و برگشت‌خورده. */
  voidedDocuments() {
    this.requirePerm('reports', 'view');
    return this.all(`SELECT * FROM documents WHERE status IN ('void','reversed') ORDER BY id DESC`)
      .map(d => ({ ...d, party_name: this.partyNameOf(d), voided_by_name: this.voidedByName(d) }));
  }
  /** کارت‌های داشبورد: چک نزدیک، بدهی تأمین‌کنندگان، کمبود، آخرین اسناد. */
  dashboardCards() {
    this.requirePerm('dashboard', 'view');
    const balances = this.supplierBalances();
    return {
      nearCheques: this.chequeAlerts(30),
      chequeDashboard: this.chequeDashboard(),
      supplierDebtRials: balances.reduce((a, b) => a + Math.max(0, b.balanceRials), 0),
      supplierDebtors: balances.filter(b => b.balanceRials > 0).slice(0, 5),
      lowStock: this.lowStock(),
      siteOrders: this.listSiteOrders().filter((o: any) => ['pending', 'needs_decision'].includes(o.effectiveStatus)).slice(0, 10),
      sync: this.getSyncSettings(),
      lastDocuments: this.documentsList({ limit: 10 }),
    };
  }

  seedDemo(): void {
    if (this.one('SELECT COUNT(*) n FROM products').n > 0) return;
    const honey = this.createProduct({ name: 'عسل طبیعی (نمونه)', barcode: '1001', unit: 'count', storePriceRials: 4500000, sitePriceRials: 4800000 });
    const butter = this.createProduct({ name: 'کره بادام زمینی ساده (نمونه)', barcode: '1002', unit: 'weight', storePriceRials: 9900000, sitePriceRials: 10500000 });
    const supplier = this.createSupplier({ name: 'تأمین‌کننده نمونه' });
    const customer = this.createCustomer({ name: 'مشتری نمونه' });
    this.postPurchase({ supplierId: supplier, lines: [{ productId: honey.id, qty: 20, unitPriceRials: 3000000 }, { productId: butter.id, qty: 10000, unitPriceRials: 6000000 }] });
    this.postSale({ customerId: customer, lines: [{ productId: butter.id, qty: 450 }], payments: [{ method: 'card_reader', amountRials: 4455000, bankAccountId: 1 }] });
  }
}
