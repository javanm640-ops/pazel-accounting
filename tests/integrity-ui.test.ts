import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseRestoreSummary, sampleText } from '../src/renderer/pages/Integrity';

const read = (p: string) => readFileSync(join(process.cwd(), p), 'utf8');
const page = read('src/renderer/pages/Integrity.tsx');
const ledger = read('src/renderer/pages/LedgerStandard.tsx');
const app = read('src/renderer/App.tsx');
const treasury = read('src/renderer/pages/Treasury.tsx');

describe('integrity check UI (pages for Hark integrity APIs)', () => {
  it('integrity section exists and is wired in nav', () => {
    expect(app).toContain('سلامت دفاتر');
    expect(app).toContain("intent: 'ledger:integrity'");
    expect(ledger).toContain("['integrity', 'سلامت دفاتر']");
    expect(ledger).toContain('<IntegrityPage');
  });
  it('runs the check, groups issues in Persian and exports CSV', () => {
    expect(page).toContain('api().integrityCheck()');
    expect(page).toContain('api().exportIntegrityCsv()');
    expect(page).toContain('خطاها — باید اصلاح شوند');
    expect(page).toContain('هشدارها — نگاه کنید');
    expect(page).toContain('بندهای سالم');
    expect(page).toContain('اجرای دوبارهٔ چکاپ');
    expect(page).toContain('pazel-integrity.csv');
    expect(page).toContain('هیچ داده‌ای را عوض نمی‌کند');
  });
  it('restore summary is shown in backup settings', () => {
    expect(page).toContain("api().getSetting('integrity_after_restore', '')");
    expect(page).toContain('چکاپ سلامت بعد از آخرین بازیابی پشتیبان');
    expect(treasury).toContain('<RestoreIntegritySummary');
  });
  it('samples are readable: rials become toman, dates become Shamsi', () => {
    const text = sampleText({ problem: 'اختلاف', differenceRials: 150000, dateIso: '2026-12-19', party: 'supplier:3' });
    expect(text).toContain('اختلاف');
    expect(text).toContain('تومان');
    expect(text).toContain('تأمین‌کننده');
    expect(text).not.toContain('differenceRials');
    expect(sampleText({ total: true, debit: 10000, credit: 0 })).toContain('کل دفتر تراز نیست');
  });
  it('restore summary parsing tolerates missing or broken settings', () => {
    expect(parseRestoreSummary('')).toBeNull();
    expect(parseRestoreSummary('خراب')).toBeNull();
    const s = parseRestoreSummary(JSON.stringify({
      ranAt: '2026-12-19T10:00:00Z', level: 'warn',
      counts: { ok: 15, warn: 2, error: 0 }, problems: ['انبار: اختلاف'],
    }));
    expect(s?.level).toBe('warn');
    expect(s?.counts).toEqual({ ok: 15, warn: 2, error: 0 });
    expect(s?.problems).toEqual(['انبار: اختلاف']);
  });
});
