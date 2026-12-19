import { describe, it, expect, beforeEach } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { openDb } from '../src/main/db';
import { AccountingService } from '../src/main/service';

// PNG یک‌پیکسلی معتبر
const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8Xw8AAwMCAO+ip1sAAAAASUVORK5CYII=';
let s: AccountingService;
beforeEach(() => { s = new AccountingService(openDb(':memory:')); });

describe('product photo + publish to site', () => {
  it('stores photo locally on create and rejects bad format', () => {
    const cat = s.createCategory('دستهٔ تست');
    const p = s.createProduct({ name: 'کالای عکس‌دار', unit: 'count', categoryId: cat.id,
      storePriceRials: 100000, sitePriceRials: 110000, imageDataUrl: PNG });
    expect(p.localImagePath).toBeTruthy();
    expect(existsSync(p.localImagePath!)).toBe(true);
    expect(() => s.createProduct({ name: 'بد', unit: 'count', categoryId: cat.id,
      storePriceRials: 1, sitePriceRials: 1, imageDataUrl: 'data:text/plain;base64,aGk=' }))
      .toThrow(/عکس کالا معتبر نیست/);
  });

  it('publishes product with photo to site endpoint and links site id', async () => {
    const cat = s.createCategory('عسل');
    const p = s.createProduct({ name: 'عسل تست', unit: 'count', categoryId: cat.id,
      storePriceRials: 4500000, sitePriceRials: 4800000, imageDataUrl: PNG });
    s.saveSyncSettings({ enabled: false, baseUrl: 'https://pazelsalamati.ir', apiKey: 'test-key' });
    const seen: any[] = [];
    const fetchFn = async (url: string, init: any) => {
      seen.push({ url, init });
      return { ok: true, status: 200,
        json: async () => ({ ok: true, created: true, siteProductId: 'site-123', slug: 'asal-test', imageUrl: 'https://pazelsalamati.ir/uploads/products/x.png' }),
        text: async () => '{}' };
    };
    const r = await s.publishProductToSite(p.id, { fetchFn: fetchFn as any });
    expect(r.ok).toBe(true); expect(r.created).toBe(true);
    expect(seen[0].url).toBe('https://pazelsalamati.ir/api/accounting-sync/products');
    const body = JSON.parse(seen[0].init.body);
    expect(body.name).toBe('عسل تست');
    expect(body.sitePriceToman).toBe(480000);
    expect(body.categoryName).toBe('عسل');
    expect(body.image.mimeType).toBe('image/png');
    expect(body.image.dataBase64.length).toBeGreaterThan(10);
    const after = s.listProducts().find(x => x.id === p.id)!;
    expect(after.siteProductId).toBe('site-123');
    expect(after.siteImageUrl).toContain('/uploads/products/');
  });

  it('persian error when site unreachable, product stays local', async () => {
    const cat = s.createCategory('دسته');
    const p = s.createProduct({ name: 'کالا', unit: 'count', categoryId: cat.id, storePriceRials: 1, sitePriceRials: 1 });
    s.saveSyncSettings({ enabled: false, baseUrl: 'https://pazelsalamati.ir', apiKey: 'k' });
    await expect(s.publishProductToSite(p.id, { fetchFn: (async () => { throw new Error('down'); }) as any }))
      .rejects.toThrow(/منتشر نشد/);
    expect(s.listProducts().some(x => x.id === p.id)).toBe(true);
  });

  it('category lists show name only; user switcher hidden when unusable', () => {
    const ui = readFileSync(join(__dirname, '..', 'src/renderer/ui.tsx'), 'utf8');
    const select = ui.slice(ui.indexOf('export function CategorySelect'));
    expect(select).not.toContain('ProductThumb');
    const products = readFileSync(join(__dirname, '..', 'src/renderer/pages/Products.tsx'), 'utf8');
    expect(products).toContain('انتشار در سایت');
    expect(products).toContain('onDrop');
    expect(products).not.toContain('ProductThumb product={c} size={26}');
    const app = readFileSync(join(__dirname, '..', 'src/renderer/App.tsx'), 'utf8');
    expect(app).toContain('switchable.length < 2');
  });
});
