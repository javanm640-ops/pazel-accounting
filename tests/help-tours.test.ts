import { describe, it, expect } from 'vitest';
import * as fs from 'node:fs';
import { TOURS, tourByArticle, tourForPage } from '../src/shared/help';

const read = (f: string) => fs.readFileSync(f, 'utf8');

describe('تور آموزشی روی صفحه', () => {
  it('فقط سه تور فروش، خرید و ثبت چک، هر کدام حداکثر ۶ قدم', () => {
    expect(TOURS.map(t => t.id)).toEqual(['sale', 'purchase', 'cheque']);
    for (const t of TOURS) {
      expect(t.steps.length).toBeGreaterThan(0);
      expect(t.steps.length).toBeLessThanOrEqual(6);
      for (const s of t.steps) expect(s.text.split(/\s+/).length).toBeLessThan(15);
    }
  });
  it('هر قدم روی عنصر واقعی صفحه نشانه دارد', () => {
    const pages = read('src/renderer/pages/Sale.tsx') + read('src/renderer/pages/Purchase.tsx')
      + read('src/renderer/pages/Modules.tsx');
    for (const t of TOURS) for (const s of t.steps)
      expect(pages, s.target).toContain(`"${s.target}"`);
  });
  it('ورودی تور در پنل راهنما و صفحهٔ آموزش است', () => {
    expect(tourForPage('sale')?.id).toBe('sale');
    expect(tourForPage('purchase')?.id).toBe('purchase');
    expect(tourForPage('cheques')?.id).toBe('cheque');
    expect(tourForPage('products')).toBeNull();
    expect(tourByArticle('sell')?.id).toBe('sale');
    expect(tourByArticle('buy')?.id).toBe('purchase');
    expect(tourByArticle('cheque-give')?.id).toBe('cheque');
    const help = read('src/renderer/Help.tsx');
    expect(help).toContain('tourForPage(page)');
    expect(help).toContain('tourByArticle(article.id)');
    expect(help).toContain('TOUR_BUTTON');
  });
  it('تور چیزی ثبت نمی‌کند و از اینترنت چیزی نمی‌گیرد', () => {
    const tour = read('src/renderer/Tour.tsx');
    expect(tour).toContain("from 'driver.js'");
    expect(tour).toContain('disableActiveInteraction: true');
    expect(tour).not.toMatch(/https?:\/\//);
    expect(tour).not.toContain('api()');
    const pkg = JSON.parse(read('package.json'));
    expect(pkg.dependencies['driver.js']).toBeTruthy();
  });
});
