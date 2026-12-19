import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const read = (p: string) => readFileSync(join(process.cwd(), p), 'utf8');
const page = read('src/renderer/pages/Schedule.tsx');
const ledger = read('src/renderer/pages/LedgerStandard.tsx');
const app = read('src/renderer/App.tsx');

describe('recurring vouchers + fixed assets UI (pages for Hark schedule APIs)', () => {
  it('schedule section exists and is wired in nav', () => {
    expect(app).toContain('سند دوره‌ای و دارایی ثابت');
    expect(app).toContain("intent: 'ledger:schedule'");
    expect(ledger).toContain("['schedule', 'سند دوره‌ای و دارایی ثابت']");
    expect(ledger).toContain('<SchedulePage');
  });
  it('uses every Hark schedule API', () => {
    for (const fn of ['saveRecurring', 'setRecurringActive', 'listRecurring', 'recurringRuns',
      'postMissedRecurring', 'runScheduledAccounting', 'registerAsset', 'disposeAsset',
      'assetRegister', 'depreciationSchedule'])
      expect(page, fn).toContain(`api().${fn}`);
  });
  it('recurring form covers Shamsi day, last-day, mode and balanced lines', () => {
    expect(page).toContain('آخر ماه');
    expect(page).toContain('ثبت مستقیم در دفتر (موقت)');
    expect(page).toContain('یادداشت، منتظر تأیید من');
    expect(page).toContain('تراز است ✓');
  });
  it('missed/failed runs are visible and postable in an open period', () => {
    expect(page).toContain('تاریخچهٔ نوبت‌ها');
    expect(page).toContain('ثبت در دورهٔ باز');
    expect(page).toContain('نوبت جامانده ثبت شد');
  });
  it('asset register shows ledger reconciliation and disposal warns it is final', () => {
    expect(page).toContain('با دفتر کل می‌خواند ✓');
    expect(page).toContain('اختلاف با دفتر کل');
    expect(page).toContain('جدول استهلاک');
    expect(page).toContain('این کار برگشت ندارد');
    expect(page).toContain('دارایی افتتاحیه (از قبل بوده)');
  });
  it('scheduled run status is shown after a manual run', () => {
    expect(page).toContain('اجرای الان سندهای خودکار');
    expect(page).toContain('سند استهلاک');
    expect(page).toContain('استهلاک جامانده در ماه قفل');
  });
});
