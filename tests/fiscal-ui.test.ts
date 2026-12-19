import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const read = (p: string) => readFileSync(join(process.cwd(), p), 'utf8');
const page = read('src/renderer/pages/LedgerStandard.tsx');
const app = read('src/renderer/App.tsx');

describe('fiscal year UI (phase 2 pages for Hark APIs)', () => {
  it('fiscal section exists and is wired in nav', () => {
    expect(app).toContain('سال مالی');
    expect(app).toContain("intent: 'ledger:fiscal'");
    expect(page).toContain("['fiscal', 'سال مالی']");
  });
  it('uses every Hark fiscal API', () => {
    for (const fn of ['listFiscalYears', 'lockPeriod', 'unlockPeriod', 'fiscalCloseCheck',
      'closeFiscalYear', 'openNextFiscalYear', 'trialBalanceForYear'])
      expect(page, fn).toContain(`api().${fn}`);
  });
  it('sensitive permissions gate lock and close actions', () => {
    expect(page).toContain("can('sensitive', 'lock_period')");
    expect(page).toContain("can('sensitive', 'close_fiscal_year')");
  });
  it('close year needs typed confirmation and warns it is irreversible', () => {
    expect(page).toContain('برگشت ندارد');
    expect(page).toContain('تعدیلات سنواتی');
    expect(page).toContain('faDigits(closeTyped) !== String(year.jy)');
    expect(page).toContain('دلیل باز کردن');
  });
  it('journal entry number shown in voucher list and detail', () => {
    expect(page).toContain('شماره سند حسابداری');
    expect(page).toContain('v.entryNumber');
    expect(page).toContain('detail.entryNumber');
  });
});
