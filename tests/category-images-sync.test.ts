import { describe, it, expect, beforeEach } from 'vitest';
import { mkdtempSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDb } from '../src/main/db';
import { AccountingService } from '../src/main/service';

let s: AccountingService;
beforeEach(() => { s = new AccountingService(openDb(':memory:')); });

const catalog = {
  ok: true, serverTime: '2026-12-19T11:00:00.000Z', version: '1',
  categories: [
    { siteCategoryId: 'c1', name: 'عسل', slug: 'honey', sortOrder: 1, isActive: true, imageUrl: 'https://pazelsalamati.ir/uploads/categories/honey.webp' },
    { siteCategoryId: 'c2', name: 'روغن', slug: 'oil', sortOrder: 2, isActive: true, imageUrl: 'https://pazelsalamati.ir/uploads/categories/oil.webp' },
  ],
  products: [],
};
const fetchFn = async (url: string) => url.includes('/catalog')
  ? { ok: true, status: 200, json: async () => catalog, text: async () => '' }
  : { ok: true, status: 200, headers: { get: () => 'image/webp' },
      arrayBuffer: async () => new Uint8Array([82, 73, 70, 70]).buffer,
      json: async () => ({}), text: async () => '' };

describe('category images', () => {
  it('downloads category images locally and lists categories with them', async () => {
    s.saveSyncSettings({ enabled: false, baseUrl: 'https://pazelsalamati.ir', apiKey: 'k'.repeat(32) });
    const dir = mkdtempSync(join(tmpdir(), 'pazel-cat-img-'));
    const r: any = await s.importCatalogFromSite({}, { fetchFn: fetchFn as any, imageDir: join(dir, 'product-images') });
    expect(r.categoryImagesDownloaded).toBe(2);
    expect(r.categoryImagesFailed).toBe(0);
    const cats = s.listCategories();
    expect(cats).toHaveLength(2);
    for (const c of cats) {
      expect(c.localImagePath).toBeTruthy();
      expect(existsSync(c.localImagePath)).toBe(true);
      expect(c.localImagePath).toContain('category-images');
    }
    // دریافت دوم: عکس موجود دوباره دانلود نمی‌شود
    const r2: any = await s.importCatalogFromSite({}, { fetchFn: fetchFn as any, imageDir: join(dir, 'product-images') });
    expect(r2.categoryImagesDownloaded).toBe(0);
    expect(r2.categoryImagesSkipped).toBe(2);
  });
});
