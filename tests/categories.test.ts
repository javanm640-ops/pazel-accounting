import { describe, it, expect, beforeEach } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDb } from '../src/main/db';
import { AccountingService } from '../src/main/service';

let s: AccountingService;
const db = () => (s as any).db;
beforeEach(() => { s = new AccountingService(openDb(':memory:')); });

describe('categories are core', () => {
  it('new product requires a category; quick-create and bulk assign work', () => {
    expect(() => s.createProduct({ name: 'بی‌دسته', unit: 'count', storePriceRials: 100, sitePriceRials: 100 }))
      .toThrow('دسته‌بندی کالا را مشخص کنید');
    const cat = s.createCategory('عسل');
    expect(s.createCategory('عسل').id).toBe(cat.id); // تکراری ساخته نمی‌شود
    const p = s.createProduct({ name: 'عسل آویشن', unit: 'count', categoryId: cat.id, storePriceRials: 100, sitePriceRials: 100 });
    expect(p.categoryId).toBe(cat.id);
    expect(p.category).toBe('عسل');
    const cat2 = s.createCategory('روغن');
    s.assignProductsCategory([p.id], cat2.id);
    const moved = s.listProducts().find(x => x.id === p.id)!;
    expect(moved.category).toBe('روغن');
    expect(s.listCategories().find((c: any) => c.id === cat2.id).productCount).toBe(1);
    expect(s.categoryReport().find((c: any) => c.id === cat2.id).productCount).toBe(1);
  });

  it('site import links every product to its site category (14 categories, 322 products, no orphan)', async () => {
    s.saveSyncSettings({ enabled: false, baseUrl: 'https://pazelsalamati.ir', apiKey: 'k' });
    const categories = Array.from({ length: 14 }, (_, i) => ({
      siteCategoryId: 100 + i, name: 'دسته ' + (i + 1), slug: 'c' + i, sortOrder: i, isActive: true, imageUrl: null,
    }));
    const products = Array.from({ length: 322 }, (_, i) => ({
      siteProductId: 1000 + i, name: 'کالا ' + (i + 1), slug: 'p' + i, sitePriceToman: 10000,
      compareAtPriceToman: null, stockQuantity: 1, unit: 'عدد', weightGrams: 100,
      siteCategoryId: 100 + (i % 14), categoryName: 'دسته ' + ((i % 14) + 1),
      barcode: null, imageUrl: null, isActive: true, isPuzzleTime: false, updatedAt: null,
    }));
    const fetchOk = async () => ({ ok: true, status: 200, json: async () => ({ ok: true, categories, products }), text: async () => '' });
    await s.importCatalogFromSite({}, { fetchFn: fetchOk as any });
    const cats = s.listCategories();
    expect(cats).toHaveLength(14);
    expect(cats.reduce((a: number, c: any) => a + c.productCount, 0)).toBe(322);
    const orphan = db().prepare('SELECT COUNT(*) n FROM products WHERE category_id IS NULL').get().n;
    expect(Number(orphan)).toBe(0);
    // هر کالا دقیقاً در دستهٔ سایت خودش است
    const wrong = db().prepare(`SELECT COUNT(*) n FROM products p JOIN categories c ON c.id=p.category_id
      WHERE c.site_category_id <> p.site_category_id`).get().n;
    expect(Number(wrong)).toBe(0);
  });

  it('migration backfills category_id for existing products from site id and name', () => {
    const dir = mkdtempSync(join(tmpdir(), 'pazel-cat-'));
    const file = join(dir, 'db.sqlite');
    try {
      let d = openDb(file);
      d.prepare("INSERT INTO categories(site_category_id,name) VALUES ('10','عسل')").run();
      d.prepare(`INSERT INTO products(name,unit,store_price_rials,site_price_rials,category,site_category_id)
        VALUES ('الف','count',1,1,'نام قدیمی','10')`).run();
      d.prepare(`INSERT INTO products(name,unit,store_price_rials,site_price_rials,category)
        VALUES ('ب','count',1,1,'روغن')`).run();
      d.prepare('UPDATE products SET category_id=NULL').run();
      d.close();
      d = openDb(file); // مهاجرت هنگام باز شدن
      const rows = d.prepare('SELECT name, category, category_id FROM products ORDER BY name').all() as any[];
      expect(rows[0].category).toBe('عسل');
      expect(rows[0].category_id).toBeTruthy();
      expect(rows[1].category).toBe('روغن');
      expect(rows[1].category_id).toBeTruthy();
      d.close();
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});
