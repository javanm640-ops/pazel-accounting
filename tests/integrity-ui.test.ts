import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { linkTarget, parseRestoreSummary, sampleText } from '../src/renderer/pages/Integrity';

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

describe('integrity clickable issues', () => {
  it('maps every link kind to its page', () => {
    expect(linkTarget({ kind: 'document', documentId: 7 })).toEqual({ documentId: 7 });
    expect(linkTarget({ kind: 'account', code: '1010', tafziliType: 'bank', tafziliId: 2 }))
      .toEqual({ page: 'ledger-std', intent: 'ledger:books:ledger:1010:bank:2' });
    expect(linkTarget({ kind: 'product', productId: 5 })).toEqual({ page: 'reports', intent: 'report:kardex:5' });
    expect(linkTarget({ kind: 'cheque', chequeId: 9 })).toEqual({ page: 'reports', intent: 'report:cheque-history:9' });
    expect(linkTarget({ kind: 'party', partyType: 'supplier', partyId: 3 }))
      .toEqual({ page: 'reports', intent: 'report:supplier-statement:3' });
    expect(linkTarget({ kind: 'asset', assetId: 1 })).toEqual({ page: 'ledger-std', intent: 'ledger:schedule:assets' });
    expect(linkTarget({ kind: 'recurring', runId: 4 })).toEqual({ page: 'ledger-std', intent: 'ledger:schedule:recurring' });
    expect(linkTarget({ kind: 'opening' })).toEqual({ page: 'ledger-std', intent: 'ledger:opening' });
    expect(linkTarget({ kind: 'bankRecon', bankAccountId: 2 })).toEqual({ page: 'ledger-std', intent: 'ledger:treasury:recon:2' });
    expect(linkTarget({ kind: 'vat', jy: 1405, quarter: 2 })).toEqual({ page: 'ledger-std', intent: 'ledger:treasury:vat:1405' });
    expect(linkTarget({ kind: 'fiscal', jy: 1405 })).toEqual({ page: 'ledger-std', intent: 'ledger:fiscal:1405' });
    expect(linkTarget({ kind: 'sync' })).toEqual({ page: 'settings', intent: 'site-sync' });
    expect(linkTarget({ kind: 'backup' })).toEqual({ page: 'settings', intent: 'backup' });
    expect(linkTarget(null)).toBeNull();
  });
  it('shows fix, culprit, linkLabel, secondary links and autoFix then rechecks', () => {
    expect(page).toContain('راه اصلاح:');
    expect(page).toContain('مشکل از این سند شروع شد');
    expect(page).toContain('sample.linkLabel');
    expect(page).toContain('secondaryLink');
    expect(page).toContain('tertiaryLink');
    expect(page).toContain('sample.autoFix.label');
    expect(page).toContain('api()[af.method]');
    // اصلاح برگشت‌ناپذیر (برگشت سند شروع مشکل) قبل از اجرا تأیید می‌خواهد
    expect(page).toContain('af.confirm');
    expect(page).toContain('window.confirm(af.confirm)');
    expect(page).toContain("window.addEventListener('focus', onFocus)");
    // link fields must not leak into the readable sample text
    expect(sampleText({ problem: 'کسری', link: { kind: 'document', documentId: 1 }, culprit: { documentId: 1 } }))
      .not.toContain('document');
  });
});
