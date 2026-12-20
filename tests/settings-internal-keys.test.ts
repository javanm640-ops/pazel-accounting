import { describe, it, expect, beforeEach } from 'vitest';
import { openDb } from '../src/main/db';
import { AccountingService } from '../src/main/service';
import { FISCAL_CLOSING_KEY } from '../src/main/fiscal';

// مشکل ۲ (۲۹ آذر ۱۴۰۵): کلید عبور موقت قفل سال مالی نباید از مسیر تنظیمات رابط نوشته شود.
let s: AccountingService;
beforeEach(() => { s = new AccountingService(openDb(':memory:')); });

describe('تنظیم‌های داخلی از رابط قابل تغییر نیستند', () => {
  it('rejects fiscal_closing_year, schema_revision and integrity_after_restore', () => {
    const schemaBefore = s.rawSetting('schema_revision');
    for (const key of [FISCAL_CLOSING_KEY, 'schema_revision', 'integrity_after_restore'])
      expect(() => s.setSetting(key, '1')).toThrow(/داخلی/);
    expect(s.rawSetting(FISCAL_CLOSING_KEY)).toBe('');
    expect(s.rawSetting('schema_revision')).toBe(schemaBefore);
  });

  it('a locked month stays locked: posting into it is still refused after the attempt', () => {
    const sup = s.createSupplier({ name: 'ت' });
    const p = s.createProduct({ category: 'ع', name: 'ک', barcode: '77', unit: 'count', storePriceRials: 2000, sitePriceRials: 2000 });
    const date = '2026-04-05'; // ۱۶ فروردین ۱۴۰۵
    s.postPurchase({ supplierId: sup, dateIso: date, lines: [{ productId: p.id, qty: 1, unitPriceRials: 1000 }] } as any);
    const year = s.one("SELECT id FROM fiscal_years WHERE ? BETWEEN start_iso AND end_iso", date);
    s.lockPeriod(year.id, 1);
    expect(() => s.setSetting(FISCAL_CLOSING_KEY, String(year.id))).toThrow();
    expect(() => s.postPurchase({ supplierId: sup, dateIso: date, lines: [{ productId: p.id, qty: 1, unitPriceRials: 1000 }] } as any)).toThrow(/قفل/);
  });

  it('audit user cannot be set from outside: the third argument is ignored', () => {
    (s as any).setSetting('cheque_reminder_days', '9', 999);
    const row = s.listAuditLog(10).find((a: any) => a.field === 'cheque_reminder_days');
    expect(row.user_id).toBe(s.actor());
    expect(s.getSetting('cheque_reminder_days')).toBe('9');
  });

  it('normal settings still work', () => {
    s.setSetting('ui_theme', 'dark');
    expect(s.getSetting('ui_theme')).toBe('dark');
  });
});
