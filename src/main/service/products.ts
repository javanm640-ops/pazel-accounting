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
import { normalizeIranMobile } from '../../shared/posUx';

import { allocateMoney, today, ServiceCore, type JLine, type SyncFetch, type SyncFetchResponse, type SyncRunOptions } from './core';
import { PARTY_COLS } from './partyCols';

/** کالا، دسته‌بندی، مشتری و تأمین‌کننده، موجودی. */
export function ProductsMixin(Base: typeof ServiceCore): any {
  return class extends Base {
    // روش‌های حوزه‌های دیگر روی همین نمونه‌اند؛ تایپ دقیق در هسته است.
    [key: string]: any;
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
  saveProductPhoto(productId: number, imageDataUrl?: string | null): string | null {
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
  getProductRaw(id: number): Product {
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
  partyValues(i: PartyInput): any[] {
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
  createCustomer(i: PartyInput): number {
    this.requirePerm('parties', 'create');
    const id = this.run(`INSERT INTO customers(${PARTY_COLS}) VALUES (${'?,'.repeat(18)}?)`, ...this.partyValues(i));
    this.audit(this.actor(), 'create', 'customer', id, 'name', null, i.name.trim());
    return id;
  }
  createSupplier(i: PartyInput): number {
    this.requirePerm('parties', 'create');
    const id = this.run(`INSERT INTO suppliers(${PARTY_COLS}) VALUES (${'?,'.repeat(18)}?)`, ...this.partyValues(i));
    this.audit(this.actor(), 'create', 'supplier', id, 'name', null, i.name.trim());
    return id;
  }
  updateParty(table: 'customers' | 'suppliers', entity: string, id: number, i: PartyInput): number {
    const before = this.one(`SELECT * FROM ${table} WHERE id=?`, id);
    if (!before) throw new Error(entity === 'supplier' ? 'تأمین‌کننده وجود ندارد' : 'مشتری وجود ندارد');
    const cols = PARTY_COLS.split(',');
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
  /**
   * باشگاه مشتریان از صندوق: با شماره موبایل مشتری را پیدا می‌کند یا می‌سازد.
   * شماره تکراری مشتری تازه نمی‌سازد. فقط رکورد مشتری است؛ امتیاز و قانون تازه‌ای ساخته نمی‌شود.
   */
  /** ساخت مشتری باشگاه بدون بررسی اجازه (فقط از داخل ثبت فروش صدا زده می‌شود). */
  createCustomerRaw(input: { name: string; mobile: string; notes: string }): number {
    const cid = this.run(`INSERT INTO customers(${PARTY_COLS}) VALUES (${'?,'.repeat(18)}?)`, ...this.partyValues(input));
    this.audit(this.actor(), 'create', 'customer', cid, 'name', null, input.name);
    return cid;
  }
  /** فقط می‌گوید این شماره عضو باشگاه هست یا نه؛ اسم کسی را به صندوقدار نشان نمی‌دهد. چیزی هم نمی‌سازد. */
  clubLookup(mobileRaw: string): { mobile: string; member: boolean } {
    this.requirePerm('sales', 'finalize');
    const mobile = normalizeIranMobile(String(mobileRaw ?? ''));
    if (!mobile) throw new Error('شماره موبایل درست نیست؛ باید ۱۱ رقم و با ۰۹ شروع شود');
    return { mobile, member: !!this.one('SELECT id FROM customers WHERE mobile=? OR phone=? LIMIT 1', mobile, mobile) };
  }
  /** سازگاری با نسخه‌های قبل؛ صندوق دیگر از این استفاده نمی‌کند (مشتری همراه فاکتور ساخته می‌شود). */
  findOrCreateClubCustomer(mobileRaw: string): { id: number; name: string; mobile: string; created: boolean } {
    this.requirePerm('sales', 'finalize');
    const mobile = normalizeIranMobile(String(mobileRaw ?? ''));
    if (!mobile) throw new Error('شماره موبایل درست نیست؛ باید ۱۱ رقم و با ۰۹ شروع شود');
    const existing = this.one('SELECT * FROM customers WHERE mobile=? OR phone=? ORDER BY id LIMIT 1', mobile, mobile);
    if (existing) return { id: existing.id, name: existing.name, mobile, created: false };
    const id = this.tx(() => this.createCustomerRaw({ name: `باشگاه ${mobile}`, mobile, notes: 'باشگاه مشتریان — ثبت از صندوق فروش' }));
    return { id, name: `باشگاه ${mobile}`, mobile, created: true };
  }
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
  };
}
