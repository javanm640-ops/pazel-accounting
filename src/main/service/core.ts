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
import { FISCAL_CLOSING_KEY, ensureFiscalYear, jalaliYearOf } from '../fiscal';
import { isEncryptedSecret, openSecret, sealSecret, type SecretCodec } from '../secretStore';
import { normalizeSiteDiscounts, normalizeSiteReturns, normalizeSiteSettlements } from '../../shared/siteSection';
import { localIsoDate } from '../../shared/jalali';


export interface SyncFetchResponse {
  ok: boolean; status: number; json(): Promise<any>; text(): Promise<string>;
  arrayBuffer?: () => Promise<ArrayBuffer>;
  headers?: { get(name: string): string | null };
}
export type SyncFetch = (url: string, init?: any) => Promise<SyncFetchResponse>;
export interface SyncRunOptions { fetchFn?: SyncFetch; sleepFn?: (ms: number) => Promise<void>; baseDelayMs?: number; maxAttempts?: number; auto?: boolean; imageDir?: string; imageFetchFn?: SyncFetch; }

export interface JLine { account: string; tafziliType?: string | null; tafziliId?: number | null; debit?: number; credit?: number; description?: string | null; }
/** تنظیم‌هایی که فقط خود برنامه می‌نویسد: کلید عبور موقت قفل سال مالی هنگام بستن سال، نسخهٔ ساختار دیتابیس
 * و خلاصهٔ چکاپ بعد از بازیابی. نوشتن آن‌ها از رابط می‌تواند قفل سال/ماه را دور بزند. */
export const INTERNAL_SETTING_KEYS = new Set([FISCAL_CLOSING_KEY, 'schema_revision', 'integrity_after_restore', 'first_run_bootstrap']);
export const today = () => localIsoDate();

/** تخصیص متناسب با باقیماندهٔ بزرگ‌ترین؛ جمع دقیقاً total می‌شود. */
export function allocateMoney(total: number, weights: number[]): number[] {
  const sum = weights.reduce((a, b) => a + b, 0);
  if (sum === 0) return weights.map(() => 0);
  const raw = weights.map(w => (total * w) / sum);
  const base = raw.map(Math.floor);
  let rest = total - base.reduce((a, b) => a + b, 0);
  const order = raw.map((r, i) => [r - base[i], i] as const).sort((a, b) => b[0] - a[0]);
  for (const [, i] of order) { if (rest <= 0) break; base[i]++; rest--; }
  return base;
}

/**
 * هستهٔ سرویس حسابداری: اتصال دیتابیس، کاربر جاری و مجوزها، تنظیمات،
 * لاگ تغییرات و ابزارهای مشترک سند. منطق هر حوزه در فایل خودش در همین
 * پوشه است و با Mixin روی همین هسته سوار می‌شود؛ رفتار عوض نشده است.
 */
export class ServiceCore {
  currentUserId: number | null = null;
  /** نشست ورود موقت راه‌اندازی اول؛ فقط اجازهٔ ساخت مدیر اصلی دارد. */
  bootstrapSession = false;
  syncing = false;
  constructor(public db: Db, public dbPath?: string) {
    // پیش‌فرض: بدون صفحهٔ راه‌اندازی و بدون رمز؛ کاربر ۱ (مدیر کامل) کاربر جاری است
    // تا وقتی خود مدیر در تنظیمات رمز بگذارد و الزام ورود را روشن کند.
    // استثنا: نصب تازه که هنوز مدیر اصلی ساخته نشده؛ آن‌جا ورود اجباری است.
    if (!this.loginRequired()) this.currentUserId = 1;
  }
  /** راه‌اندازی اول نصب تازه هنوز انجام نشده؟ (فقط دیتابیس نو این نشان را دارد) */
  bootstrapPending(): boolean {
    try {
      const r = this.one("SELECT value FROM settings WHERE key='first_run_bootstrap'");
      return r?.value === 'pending';
    } catch { return false; }
  }
  /** کاربر جاری نشست؛ لاگ و سندها با همین کاربر ثبت می‌شوند. */
  actor(): number { return this.currentUserId ?? 1; }
  /** آیا برای دست‌کم یک کاربر رمز گذاشته شده؟ */
  authEnabled(): boolean {
    return !!this.one("SELECT id FROM users WHERE password_hash IS NOT NULL AND password_hash<>'' LIMIT 1");
  }
  /** الزام ورود: راه‌اندازی اول نصب تازه، یا وقتی مدیر در تنظیمات روشن کرده و رمزی هم وجود دارد. */
  loginRequired(): boolean {
    if (this.bootstrapPending()) return true;
    try {
      const r = this.one("SELECT value FROM settings WHERE key='login_required'");
      return r?.value === '1' && this.authEnabled();
    } catch { return false; }
  }
  bypassDepth = 0;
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
  currentLimits() {
    const u = this.one('SELECT max_discount_bp, max_payment_rials, max_invoice_rials FROM users WHERE id=?', this.actor());
    return { maxDiscountBp: Number(u?.max_discount_bp ?? 0),
      maxPaymentRials: Number(u?.max_payment_rials ?? 0), maxInvoiceRials: Number(u?.max_invoice_rials ?? 0) };
  }
  checkDocDate(dateIso: string): void {
    if (dateIso !== today()) this.requireSensitive('change_doc_date');
  }
  checkInvoiceCap(totalRials: number): void {
    const cap = this.currentLimits().maxInvoiceRials;
    if (cap > 0 && totalRials > cap) throw new Error('مبلغ فاکتور از سقف مجاز شما بیشتر است');
  }
  checkPaymentCap(amountRials: number): void {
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
  withBypass<T>(fn: () => T): T {
    this.bypassDepth++;
    try { return fn(); } finally { this.bypassDepth--; }
  }
  requireManager(action: GuardedAction): void {
    const map: Record<GuardedAction, [PermissionModule, PermissionAction]> = {
      void_document: ['journal_docs', 'void'], change_settings: ['settings', 'edit'],
      manage_users: ['users_roles', 'edit'], restore_backup: ['backup', 'approve'],
      decide_price: ['purchases', 'approve'],
    };
    this.requirePerm(...map[action]);
  }
  docModule(docType: string): PermissionModule {
    return docType.startsWith('purchase') ? 'purchases' : docType.startsWith('sale') || docType.startsWith('sales') ? 'sales' : 'journal_docs';
  }

  txDepth = 0;
  /** تراکنش؛ صدا زدن تو در تو با SAVEPOINT انجام می‌شود تا عملیات مرکب (مثل افتتاحیه که چک هم ثبت می‌کند) همه یا هیچ باشد. */
  tx<T>(fn: () => T): T {
    if (this.txDepth > 0) {
      const sp = `sp_${this.txDepth}`;
      this.db.exec(`SAVEPOINT ${sp}`);
      this.txDepth++;
      try { const r = fn(); this.db.exec(`RELEASE ${sp}`); return r; }
      catch (e) { this.db.exec(`ROLLBACK TO ${sp}`); this.db.exec(`RELEASE ${sp}`); throw e; }
      finally { this.txDepth--; }
    }
    this.db.exec('BEGIN');
    this.txDepth = 1;
    try { const r = fn(); this.db.exec('COMMIT'); return r; }
    catch (e) { this.db.exec('ROLLBACK'); throw e; }
    finally { this.txDepth = 0; }
  }
  one<T = any>(sql: string, ...p: any[]): T { return this.db.prepare(sql).get(...p) as T; }
  all<T = any>(sql: string, ...p: any[]): T[] { return this.db.prepare(sql).all(...p) as T[]; }
  run(sql: string, ...p: any[]): number { return Number(this.db.prepare(sql).run(...p).lastInsertRowid); }


  // ---------- زیرساخت: تنظیمات، لاگ تغییرات، صف همگام‌سازی ----------
  /** خواندن خام تنظیم؛ فقط داخل فرایند اصلی. کلید API از مسیر عمومی برنمی‌گردد. */
  rawSetting(key: string, fallback = ''): string {
    const r = this.one('SELECT value FROM settings WHERE key=?', key);
    return r?.value ?? fallback;
  }
  writeSetting(key: string, value: string): void {
    this.db.prepare('INSERT INTO settings(key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(key, value);
  }
  // ---------- حساب‌های پیش‌فرض (جدول account_defaults؛ دیگر هیچ کد حسابی در منطق سند ثابت نیست) ----------
  acc(role: string): string {
    const r = this.one('SELECT account_code FROM account_defaults WHERE role=?', role);
    if (!r) throw new Error(`حساب پیش‌فرض «${role}» تعریف نشده است`);
    return String(r.account_code);
  }
  // ---------- سال مالی ----------
  /** سال مالیِ تاریخ سند؛ اگر نباشد ساخته می‌شود (تا فروشگاه اول فروردین نخوابد)،
   * مگر تاریخ قبل از پایان یک سال بستهٔ مالی باشد. قفل ماه و سال را خود دیتابیس هم چک می‌کند. */
  ensureFiscalYearFor(dateIso: string): number {
    const y = this.one('SELECT id, status FROM fiscal_years WHERE ? BETWEEN start_iso AND end_iso', dateIso);
    if (y) {
      if (y.status === 'closed') throw new Error('سال مالی این تاریخ بسته است؛ اصلاح فقط با سند تازه در سال باز (تعدیلات سنواتی)');
      return Number(y.id);
    }
    if (this.one("SELECT 1 FROM fiscal_years WHERE status='closed' AND end_iso >= ?", dateIso))
      throw new Error('تاریخ سند قبل از یک سال مالی بسته است');
    return ensureFiscalYear(this.db, jalaliYearOf(dateIso));
  }
  // ---------- رازها: کلید سایت رمزشده با انبار امن سیستم‌عامل ----------
  secretCodec: SecretCodec | null = null;
  /** فرایند اصلی بعد از آماده شدن الکترون صدا می‌زند؛ کلید سادهٔ قدیمی همان لحظه رمز می‌شود. */
  setSecretCodec(codec: SecretCodec | null): void {
    this.secretCodec = codec;
    const stored = this.rawSetting('sync_api_key');
    if (stored && !isEncryptedSecret(stored) && codec?.available()) {
      this.writeSetting('sync_api_key', sealSecret(stored, codec));
      this.audit(this.actor(), 'update', 'settings', null, 'sync_api_key_storage', 'plain', 'os-encrypted');
    }
  }
  /** کلید سایت به‌صورت متن ساده، فقط برای استفاده داخل فرایند اصلی. */
  syncApiKey(): string { return openSecret(this.rawSetting('sync_api_key'), this.secretCodec).value; }
  /** کلید ذخیره شده ولی روی این کامپیوتر/کاربر ویندوز باز نمی‌شود. */
  syncApiKeyUnreadable(): boolean { return !openSecret(this.rawSetting('sync_api_key'), this.secretCodec).readable; }
  storeSyncApiKey(plain: string): void { this.writeSetting('sync_api_key', sealSecret(plain, this.secretCodec)); }
  getSetting(key: string, fallback = ''): string {
    if (isSecretSetting(key)) return fallback; // کلید API هرگز به رابط داده نمی‌شود
    return this.rawSetting(key, fallback);
  }
  /** تغییر تنظیم از رابط. کاربر لاگ همیشه کاربر جاری است (از رابط قابل تعیین نیست)
   * و کلیدهای داخلی که قفل دفتر یا وضعیت سیستم را کنترل می‌کنند از این مسیر عوض نمی‌شوند. */
  setSetting(key: string, value: string): void {
    if (INTERNAL_SETTING_KEYS.has(String(key))) throw new Error('این تنظیم داخلی برنامه است و از این مسیر قابل تغییر نیست');
    if (!['ui_theme', 'purchase_sound'].includes(key)) this.requireManager('change_settings');
    const userId = this.actor();
    const old = isSecretSetting(key) ? this.syncApiKey() : this.rawSetting(key);
    if (isSecretSetting(key)) this.storeSyncApiKey(value); else this.writeSetting(key, value);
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
  auditDiff(entityType: string, entityId: number, before: Record<string, any>, after: Record<string, any>, fields: string[]): void {
    for (const f of fields) {
      const o = before?.[f] ?? null, n = after?.[f] ?? null;
      if (String(o ?? '') !== String(n ?? '')) this.audit(this.actor(), 'update', entityType, entityId, f, o, n);
    }
  }
  /** رویداد همگام‌سازی سایت؛ uuid یکتا یعنی ارسال دوباره اثر دوم ندارد. */
  unitFactor(unitId?: number): { factor: number; unit: any | null } {
    if (!unitId) return { factor: 1, unit: null };
    const u = this.one('SELECT * FROM units WHERE id=? AND active=1', unitId);
    if (!u) throw new Error('واحد انتخاب‌شده وجود ندارد');
    return { factor: Number(u.base_factor), unit: u };
  }
  /** مقدار ردیف به واحد پایه (گرم/عدد) و مبلغ ردیف. */
  lineQtyAmount(l: DocLineInput, p: Product, price: number): { qtyBase: number; gross: number } {
    const { factor } = this.unitFactor(l.unitId);
    const qtyBase = l.qtyBase ?? (l.unitId ? l.qty * factor : l.qty);
    assertInt(qtyBase, 'qty');
    if (qtyBase <= 0) throw new Error('مقدار باید مثبت باشد');
    const gross = l.unitId ? Math.round((qtyBase * price) / factor) : lineAmountRials(qtyBase, price, p.unit);
    return { qtyBase, gross };
  }

  // ---------- master data ----------
  /** دستهٔ کالا اجباری است: یا شناسهٔ دستهٔ موجود، یا نام دسته (ساخته/پیدا می‌شود). */
  resolveCategory(input: { categoryId?: number | null; category?: string | null }): { id: number; name: string } {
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
  requireLoggedIn(): void {
    if (this.loginRequired() && !this.currentUserId) throw new Error('اول وارد برنامه شوید');
  }
}
