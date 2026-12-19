import { describe, it, expect, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { openDb } from '../src/main/db';
import { AccountingService } from '../src/main/service';
import { catalogUnitKind, normalizeCatalogName, tomanToRials } from '../src/shared/siteSync';

const KEY = 'catalog-secret-key-9876';
let s: AccountingService;
const db = () => (s as any).db;
const count = (sql: string) => Number(db().prepare(sql).get().n);

const catalog = (over: any = {}) => ({
  ok: true, serverTime: '2026-12-19T10:00:00.000Z', version: '1',
  categories: [
    { siteCategoryId: 10, name: 'عسل', slug: 'honey', sortOrder: 1, isActive: true, imageUrl: 'https://x/h.png' },
    { siteCategoryId: 20, name: 'روغن', slug: 'oil', sortOrder: 2, isActive: true, imageUrl: null },
  ],
  products: [
    // کالای موجود برنامه با نام عربی/ارقام فارسی وصل می‌شود؛ واحد سایت کیلوگرم است ولی واحد برنامه عددی می‌ماند.
    { siteProductId: 101, name: 'عسل طبیعی ۵۰۰ گرمی', slug: 'honey-500', sitePriceToman: 480000,
      compareAtPriceToman: 550000, stockQuantity: 7, unit: 'کیلوگرم', weightGrams: 500,
      siteCategoryId: 10, categoryName: 'عسل', barcode: '6260001', imageUrl: 'https://x/p1.png',
      isActive: true, isPuzzleTime: true, updatedAt: '2026-12-19T09:00:00.000Z' },
    { siteProductId: 102, name: 'روغن کنجد', slug: 'sesame-oil', sitePriceToman: 320000,
      compareAtPriceToman: null, stockQuantity: 3, unit: 'عدد', weightGrams: 900,
      siteCategoryId: 20, categoryName: 'روغن', barcode: '6260002', imageUrl: null,
      isActive: true, isPuzzleTime: false, updatedAt: null },
    { siteProductId: 103, name: 'ارده فله', slug: 'ardeh-bulk', sitePriceToman: 210000,
      compareAtPriceToman: 240000, stockQuantity: 0, unit: 'کیلوگرم', weightGrams: 1000,
      siteCategoryId: 20, categoryName: 'روغن', barcode: null, imageUrl: null,
      isActive: false, isPuzzleTime: false, updatedAt: null },
  ],
  ...over,
});
const fetchOk = (body: any, seen?: any[]) => async (url: string, init: any) => {
  seen?.push({ url, init });
  return { ok: true, status: 200, json: async () => body, text: async () => JSON.stringify(body) };
};
const saveKey = () => s.saveSyncSettings({ enabled: false, baseUrl: 'https://pazelsalamati.ir', apiKey: KEY });

/** کالای موجود: نام با ي/ك عربی و رقم لاتین، قیمت‌ها و موجودی محلی مشخص. */
function seedExisting() {
  const p = s.createProduct({
    name: 'عسل طبيعي 500 گرمي', barcode: null, unit: 'count',
    storePriceRials: 1110000, sitePriceRials: 2220000, category: 'قدیمی',
    purchasePriceRials: 3330000, minStock: 5, safetyStock: 4,
  });
  const sup = s.createSupplier({ name: 'تأمین‌کننده' });
  s.postPurchase({ supplierId: sup, lines: [{ productId: p.id, qty: 10, unitPriceRials: 3330000 }] });
  return p;
}

beforeEach(() => { s = new AccountingService(openDb(':memory:')); });

describe('catalog helpers + migration', () => {
  it('normalizes ی/ک and digits, maps unit, converts toman to rials', () => {
    expect(normalizeCatalogName('عسل طبيعي ۵۰۰  گرمي')).toBe(normalizeCatalogName('عسل طبیعی 500 گرمی'));
    expect(normalizeCatalogName('روغن‌كنجد')).toBe(normalizeCatalogName('روغن کنجد'));
    expect(catalogUnitKind('کیلوگرم')).toBe('weight');
    expect(catalogUnitKind('عدد')).toBe('count');
    expect(catalogUnitKind('بسته')).toBe('count');
    expect(tomanToRials(480000)).toBe(4800000);
    expect(tomanToRials(null)).toBeNull();
    expect(tomanToRials(-5)).toBeNull();
  });
  it('migration adds categories table and site columns, existing data preserved', () => {
    const p = seedExisting();
    const tables = db().prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='categories'").all();
    expect(tables).toHaveLength(1);
    const cols = db().prepare('PRAGMA table_info(products)').all().map((r: any) => r.name);
    for (const c of ['site_product_id', 'site_category_id', 'site_slug', 'site_stock_qty',
      'site_image_url', 'site_unit_label', 'site_compare_at_price_rials', 'site_synced_at'])
      expect(cols).toContain(c);
    expect(s.getProduct(p.id)).toMatchObject({ name: 'عسل طبيعي 500 گرمي', stockQty: 10, siteProductId: null });
  });
});

describe('importCatalogFromSite', () => {
  it('imports categories/products, links by normalized name, preserves local price/stock/unit', async () => {
    const existing = seedExisting();
    const movementsBefore = count('SELECT COUNT(*) n FROM stock_movements');
    saveKey();
    const seen: any[] = [];
    const r = await s.importCatalogFromSite({}, { fetchFn: fetchOk(catalog(), seen) as any });

    expect(seen[0].url).toBe('https://pazelsalamati.ir/api/accounting-sync/catalog');
    expect(seen[0].init.headers['X-Api-Key']).toBe(KEY);
    expect(seen[0].init.headers.Authorization).toBe(`Bearer ${KEY}`);
    expect(r).toMatchObject({
      ok: true, categoriesCreated: 2, categoriesUpdated: 0,
      productsCreated: 2, productsUpdated: 0, productsLinked: 1, linked: 1, inactive: 1,
    });
    expect(count('SELECT COUNT(*) n FROM categories')).toBe(2);
    expect(count('SELECT COUNT(*) n FROM products')).toBe(3);
    expect(count('SELECT COUNT(*) n FROM stock_movements')).toBe(movementsBefore); // حرکت انبار ساخته نشد

    const linked = s.getProduct(existing.id);
    expect(linked).toMatchObject({
      name: 'عسل طبیعی ۵۰۰ گرمی', category: 'عسل', unit: 'count', // واحد برنامه خودکار عوض نشد
      storePriceRials: 1110000, purchasePriceRials: 3330000, // قیمت فروشگاه/خرید حفظ شد
      sitePriceRials: 4800000, siteCompareAtPriceRials: 5500000, // تومان ×۱۰ = ریال
      minStock: 5, safetyStock: 4, stockQty: 10, // موجودی برنامه دست نخورد
      siteProductId: '101', siteCategoryId: '10', siteSlug: 'honey-500',
      siteStockQty: 7, siteUnitLabel: 'کیلوگرم', barcode: '6260001', active: 1,
    });
    expect(r.warnings.some(w => w.includes('واحد'))).toBe(true);
    expect(r.stockDiffCount).toBe(2); // عسل ۷≠۱۰ و روغن ۳≠۰؛ ارده ۰=۰
    expect(r.stockDiffExamples).toContainEqual({ name: 'عسل طبیعی ۵۰۰ گرمی', siteStock: 7, localStock: 10 });

    const created = s.listProducts().find(p => p.siteProductId === '102')!;
    expect(created).toMatchObject({
      name: 'روغن کنجد', unit: 'count', category: 'روغن',
      storePriceRials: 3200000, sitePriceRials: 3200000, purchasePriceRials: 0, stockQty: 0,
    });
    const weight = db().prepare("SELECT * FROM products WHERE site_product_id='103'").get();
    expect(weight).toMatchObject({ unit: 'weight', active: 0, site_stock_qty: 0 }); // کیلوگرم ← وزنی، غیرفعال سایت
    expect(s.listProducts().some(p => p.siteProductId === '103')).toBe(false);

    const st = s.getSyncSettings();
    expect(st.lastCatalogSyncAt).toBeTruthy();
    expect(st.lastCatalogSyncResult).toMatchObject({ productsCreated: 2, productsLinked: 1 });
    expect(JSON.stringify(s.listAuditLog(50))).not.toContain(KEY);
    expect(s.listAuditLog(50).some((a: any) => a.action === 'catalog_import')).toBe(true);
  });

  it('second import is idempotent: no duplicates, nothing created/updated/linked', async () => {
    seedExisting(); saveKey();
    await s.importCatalogFromSite({}, { fetchFn: fetchOk(catalog()) as any });
    const r2 = await s.importCatalogFromSite({}, { fetchFn: fetchOk(catalog()) as any });
    expect(r2).toMatchObject({
      categoriesCreated: 0, categoriesUpdated: 0,
      productsCreated: 0, productsUpdated: 0, productsLinked: 0, productsUnchanged: 3,
    });
    expect(count('SELECT COUNT(*) n FROM products')).toBe(3);
    expect(count('SELECT COUNT(*) n FROM categories')).toBe(2);
  });

  it('later site change updates site fields only, still preserving store/purchase price and local stock', async () => {
    const existing = seedExisting(); saveKey();
    await s.importCatalogFromSite({}, { fetchFn: fetchOk(catalog()) as any });
    const changed = catalog();
    changed.categories[0] = { ...changed.categories[0], name: 'عسل طبیعی' };
    changed.products[0] = { ...changed.products[0], sitePriceToman: 500000, stockQuantity: 10, categoryName: 'عسل طبیعی' };
    const r = await s.importCatalogFromSite({}, { fetchFn: fetchOk(changed) as any });
    expect(r).toMatchObject({ categoriesUpdated: 1, productsUpdated: 1, productsCreated: 0 });
    expect(s.getProduct(existing.id)).toMatchObject({
      category: 'عسل طبیعی', sitePriceRials: 5000000,
      storePriceRials: 1110000, purchasePriceRials: 3330000, stockQty: 10,
    });
    expect(r.stockDiffExamples.some(x => x.name.includes('عسل'))).toBe(false); // موجودی سایت با برنامه یکی شد
  });

  it('ambiguous same-name unlinked products are not linked; a new product is created with warning', async () => {
    s.createProduct({ name: 'روغن کنجد', unit: 'count', storePriceRials: 1, sitePriceRials: 1 });
    s.createProduct({ name: 'روغن كنجد', unit: 'count', storePriceRials: 2, sitePriceRials: 2 });
    saveKey();
    const r = await s.importCatalogFromSite({}, { fetchFn: fetchOk(catalog()) as any });
    expect(r.productsLinked).toBe(0);
    expect(r.warnings.some(w => w.includes('هم‌نام'))).toBe(true);
    expect(count("SELECT COUNT(*) n FROM products WHERE site_product_id='102'")).toBe(1);
  });

  it('401 gives a Persian error without leaking the key and imports nothing', async () => {
    saveKey();
    const fetch401 = async () => ({
      ok: false, status: 401,
      json: async () => ({ message: `invalid key ${KEY}` }), text: async () => 'unauthorized',
    });
    await expect(s.importCatalogFromSite({}, { fetchFn: fetch401 as any }))
      .rejects.toThrow('کلید API سایت اشتباه یا باطل است');
    await expect(s.importCatalogFromSite({}, { fetchFn: fetch401 as any }))
      .rejects.not.toThrow(KEY);
    expect(count('SELECT COUNT(*) n FROM products')).toBe(0);
  });

  it('missing key/url and network failure give Persian errors', async () => {
    await expect(s.importCatalogFromSite({}, { fetchFn: fetchOk(catalog()) as any }))
      .rejects.toThrow('نشانی API سایت تنظیم نشده است');
    s.saveSyncSettings({ enabled: false, baseUrl: 'https://pazelsalamati.ir' });
    await expect(s.importCatalogFromSite({}, { fetchFn: fetchOk(catalog()) as any }))
      .rejects.toThrow('کلید API سایت تنظیم نشده است');
    saveKey();
    const fetchDown = async () => { throw new Error('ECONNREFUSED'); };
    await expect(s.importCatalogFromSite({}, { fetchFn: fetchDown as any }))
      .rejects.toThrow('اتصال به سایت برقرار نشد');
  });

  it('entered (unsaved) url/key also work, like test connection', async () => {
    const r = await s.importCatalogFromSite(
      { baseUrl: 'https://pazelsalamati.ir/', apiKey: KEY },
      { fetchFn: fetchOk(catalog()) as any });
    expect(r.productsCreated).toBe(3);
  });
});

describe('catalog UI + wiring guards', () => {
  const read = (f: string) => readFileSync(join(process.cwd(), f), 'utf8');
  it('prominent one-click button, busy text, stock note, default url; no stale note', () => {
    const page = read('src/renderer/pages/SiteSync.tsx');
    for (const t of ['دریافت محصولات از سایت', 'در حال دریافت…', 'importCatalogFromSite',
      'موجودی سایت فقط اطلاع‌رسانی است و موجودی برنامه تغییر نکرد', 'DEFAULT_SYNC_BASE_URL'])
      expect(page).toContain(t);
    expect(page).not.toContain('تا وقتی سمت سایت آماده نشده');
    expect(read('src/shared/siteSync.ts')).toContain("DEFAULT_SYNC_BASE_URL = 'https://pazelsalamati.ir'");
    expect(read('src/main/main.ts')).toContain("'importCatalogFromSite'");
    expect(read('src/main/preload.ts')).toContain("'importCatalogFromSite'");
  });
  it('contract doc documents the catalog endpoint and preservation rules', () => {
    const doc = read('docs/site-sync-contract.md');
    for (const t of ['/api/accounting-sync/catalog', 'sitePriceToman', 'compareAtPriceToman',
      'stockQuantity', 'دریافت محصولات از سایت'])
      expect(doc).toContain(t);
  });
});
