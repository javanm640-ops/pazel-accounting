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
      'site_image_url', 'site_unit_label', 'site_compare_at_price_rials', 'site_synced_at', 'local_image_path', 'image_source_url'])
      expect(cols).toContain(c);
    expect(s.getProduct(p.id)).toMatchObject({ name: 'عسل طبيعي 500 گرمي', stockQty: 10, siteProductId: null });
  });
});

describe('importCatalogFromSite', () => {
  it('imports categories/products, links by normalized name, preserves local prices/unit and sets stock from site', async () => {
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
    expect(count('SELECT COUNT(*) n FROM categories')).toBe(3); // ۲ دستهٔ سایت + دستهٔ محلی قبلی کالا («قدیمی») که حالا دستهٔ واقعی است
    expect(count('SELECT COUNT(*) n FROM products')).toBe(3);
    // موجودی سایت کامل وارد شد: عسل ۱۰←۷ و روغن ۰←۳ در یک سند تعدیل؛ ارده ۰ ماند.
    expect(count('SELECT COUNT(*) n FROM stock_movements')).toBe(movementsBefore + 2);
    expect(r.stockUpdated).toBe(2);
    expect(r.stockAdjustmentDocId).toBeTruthy();
    const adjDoc = db().prepare('SELECT * FROM documents WHERE id=?').get(r.stockAdjustmentDocId);
    expect(adjDoc).toMatchObject({ doc_type: 'stock_adjustment', note: 'همگام‌سازی موجودی سایت' });
    expect(r.imagesFailed).toBe(1); // عکس عسل در تست قابل دانلود نیست و بقیه متوقف نشدند

    const linked = s.getProduct(existing.id);
    expect(linked).toMatchObject({
      name: 'عسل طبیعی ۵۰۰ گرمی', category: 'عسل', unit: 'count', // واحد برنامه خودکار عوض نشد
      storePriceRials: 1110000, purchasePriceRials: 3330000, // قیمت فروشگاه/خرید حفظ شد
      sitePriceRials: 4800000, siteCompareAtPriceRials: 5500000, // تومان ×۱۰ = ریال
      minStock: 5, safetyStock: 4, stockQty: 7, // موجودی برنامه به موجودی سایت رسید
      siteProductId: '101', siteCategoryId: '10', siteSlug: 'honey-500',
      siteStockQty: 7, siteUnitLabel: 'کیلوگرم', barcode: '6260001', active: 1,
    });
    expect(r.warnings.some(w => w.includes('واحد'))).toBe(true);
    expect(r.stockDiffCount).toBe(2); // عسل ۷≠۱۰ و روغن ۳≠۰؛ ارده ۰=۰
    expect(r.stockDiffExamples).toContainEqual({ name: 'عسل طبیعی ۵۰۰ گرمی', siteStock: 7, localStock: 10 });

    const created = s.listProducts().find(p => p.siteProductId === '102')!;
    expect(created).toMatchObject({
      name: 'روغن کنجد', unit: 'count', category: 'روغن',
      storePriceRials: 3200000, sitePriceRials: 3200000, purchasePriceRials: 0, stockQty: 3,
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
      stockUpdated: 0, stockAdjustmentDocId: null, // موجودی از قبل با سایت یکی است؛ سند تازه ساخته نمی‌شود
    });
    expect(count('SELECT COUNT(*) n FROM products')).toBe(3);
    expect(count('SELECT COUNT(*) n FROM categories')).toBe(3); // ۲ دستهٔ سایت + دستهٔ محلی قبلی کالا («قدیمی») که حالا دستهٔ واقعی است
  });

  it('later site change updates site fields and stock, still preserving store/purchase price', async () => {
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
    expect(r.stockUpdated).toBe(1); // عسل از ۷ به موجودی تازهٔ سایت (۱۰) رسید
    expect(r.stockDiffExamples).toContainEqual({ name: 'عسل طبیعی ۵۰۰ گرمی', siteStock: 10, localStock: 7 });
  });

  it('ambiguous same-name unlinked products are not linked; a new product is created with warning', async () => {
    s.createProduct({ category: 'عمومی', name: 'روغن کنجد', unit: 'count', storePriceRials: 1, sitePriceRials: 1 });
    s.createProduct({ category: 'عمومی', name: 'روغن كنجد', unit: 'count', storePriceRials: 2, sitePriceRials: 2 });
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

describe('site stock + images full import', () => {
  const imgFetch = (failUrls: string[] = []) => async (url: string) => {
    if (failUrls.some(f => url.includes(f)))
      return { ok: false, status: 404, json: async () => ({}), text: async () => 'nf' };
    const bytes = new TextEncoder().encode('fake-jpeg-' + url);
    return { ok: true, status: 200, json: async () => ({}), text: async () => '',
      headers: { get: (n: string) => n.toLowerCase() === 'content-type' ? 'image/jpeg' : null },
      arrayBuffer: async () => bytes.buffer };
  };
  it('weight stock kg->grams, negative clamped to zero, journal balanced', async () => {
    saveKey();
    const cat = catalog();
    cat.products[2] = { ...cat.products[2], isActive: true, stockQuantity: 5 }; // ارده وزنی: ۵ کیلو
    cat.products[1] = { ...cat.products[1], stockQuantity: -4 }; // منفی سایت هرگز وارد نمی‌شود
    const r = await s.importCatalogFromSite({}, { fetchFn: fetchOk(cat) as any, imageFetchFn: imgFetch() as any });
    const ardeh = s.listProducts().find(p => p.siteProductId === '103')!;
    expect(ardeh.stockQty).toBe(5000); // ۵ کیلوگرم = ۵۰۰۰ گرم
    const oil = s.listProducts().find(p => p.siteProductId === '102')!;
    expect(oil.stockQty).toBe(0);
    const tb = s.trialBalance() as any[];
    const d = tb.reduce((a, x) => a + (x.debit ?? x.debit_rials ?? 0), 0);
    const c = tb.reduce((a, x) => a + (x.credit ?? x.credit_rials ?? 0), 0);
    expect(d).toBe(c);
    expect(r.stockUpdated).toBeGreaterThan(0);
  });
  it('downloads images locally, skips same url on re-import, per-item failure counted', async () => {
    const { mkdtempSync, existsSync, readFileSync } = await import('node:fs');
    const { tmpdir } = await import('node:os');
    const { join: pjoin } = await import('node:path');
    const dir = mkdtempSync(pjoin(tmpdir(), 'pazel-img-'));
    saveKey();
    const cat = catalog();
    cat.products[1] = { ...cat.products[1], imageUrl: 'https://x/oil.jpg' };
    cat.products[2] = { ...cat.products[2], imageUrl: 'https://x/broken.jpg' };
    const r = await s.importCatalogFromSite({}, {
      fetchFn: fetchOk(cat) as any, imageDir: dir,
      imageFetchFn: imgFetch(['broken']) as any });
    expect(r.imagesDownloaded).toBe(2);
    expect(r.imagesFailed).toBe(1);
    expect(r.imageFailExamples).toContain('ارده فله');
    const honey = s.listProducts().find(p => p.siteProductId === '101')!;
    expect(honey.localImagePath).toBeTruthy();
    expect(existsSync(honey.localImagePath!)).toBe(true);
    expect(readFileSync(honey.localImagePath!, 'utf8')).toContain('fake-jpeg');
    // دریافت دوم: عکس سالم دوباره دانلود نمی‌شود، خراب دوباره تلاش می‌شود
    const r2 = await s.importCatalogFromSite({}, {
      fetchFn: fetchOk(cat) as any, imageDir: dir,
      imageFetchFn: imgFetch(['broken']) as any });
    expect(r2.imagesDownloaded).toBe(0);
    expect(r2.imagesSkipped).toBe(2);
    expect(r2.imagesFailed).toBe(1);
    expect(r2.stockUpdated).toBe(0);
  });
  it('re-import after local sale resets stock to site value with adjustment reason', async () => {
    saveKey();
    await s.importCatalogFromSite({}, { fetchFn: fetchOk(catalog()) as any, imageFetchFn: imgFetch() as any });
    const oil = s.listProducts().find(p => p.siteProductId === '102')!;
    expect(oil.stockQty).toBe(3);
    s.postSale({ lines: [{ productId: oil.id, qty: 2 }], payments: [{ method: 'cash', amountRials: oil.storePriceRials * 2 }] });
    expect(s.getProduct(oil.id).stockQty).toBe(1);
    const r = await s.importCatalogFromSite({}, { fetchFn: fetchOk(catalog()) as any, imageFetchFn: imgFetch() as any });
    expect(s.getProduct(oil.id).stockQty).toBe(3); // برگشت به عدد سایت
    expect(r.stockUpdated).toBe(1);
    const doc = db().prepare('SELECT note FROM documents WHERE id=?').get(r.stockAdjustmentDocId);
    expect(doc.note).toBe('همگام‌سازی موجودی سایت');
  });
});

describe('catalog UI + wiring guards', () => {
  const read = (f: string) => readFileSync(join(process.cwd(), f), 'utf8');
  it('prominent one-click button, busy text, stock note, default url; no stale note', () => {
    const page = read('src/renderer/pages/SiteSync.tsx');
    for (const t of ['دریافت محصولات از سایت', 'در حال دریافت…', 'importCatalogFromSite',
      'همگام‌سازی موجودی سایت', 'عکس دسته‌بندی دانلودشده', 'DEFAULT_SYNC_BASE_URL'])
      expect(page).toContain(t);
    expect(page).not.toContain('تا وقتی سمت سایت آماده نشده');
    expect(read('src/shared/siteSync.ts')).toContain("DEFAULT_SYNC_BASE_URL = 'https://pazelsalamati.ir'");
    expect(read('src/main/main.ts')).toContain("'importCatalogFromSite'");
    expect(read('src/main/preload.ts')).toContain("'importCatalogFromSite'");
    for (const f of ['src/renderer/pages/Products.tsx', 'src/renderer/pages/Sale.tsx', 'src/renderer/pages/Purchase.tsx'])
      expect(read(f)).toContain('ProductThumb');
  });
  it('contract doc documents the catalog endpoint and preservation rules', () => {
    const doc = read('docs/site-sync-contract.md');
    for (const t of ['/api/accounting-sync/catalog', 'sitePriceToman', 'compareAtPriceToman',
      'stockQuantity', 'دریافت محصولات از سایت'])
      expect(doc).toContain(t);
  });
});
