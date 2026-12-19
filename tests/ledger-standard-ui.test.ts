import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const read = (p: string) => readFileSync(join(process.cwd(), p), 'utf8');
const page = read('src/renderer/pages/LedgerStandard.tsx');
const app = read('src/renderer/App.tsx');

describe('ledger standard UI (phase 1 pages for Hark APIs)', () => {
  it('all six sections exist and are wired in nav', () => {
    for (const label of ['سرفصل حساب‌ها', 'سند دستی', 'تراز سطحی', 'حساب‌های پیش‌فرض', 'دسته‌های هزینه', 'اشخاص تفصیلی'])
      expect(app).toContain(label);
    expect(app).toContain('LedgerStandardPage');
  });
  it('uses every Hark ledger API', () => {
    for (const fn of ['listAccounts', 'createAccount', 'updateAccount', 'deleteAccount', 'nextAccountCode',
      'getAccountDefaults', 'setAccountDefault', 'listExpenseCategories', 'createExpenseCategory', 'updateExpenseCategory',
      'listTafziliPersons', 'createTafziliPerson', 'updateTafziliPerson', 'createVoucherDraft', 'updateVoucherDraft',
      'deleteVoucherDraft', 'postVoucher', 'postVoucherDirect', 'makeVoucherPermanent', 'reverseVoucher',
      'listVouchers', 'getVoucher', 'trialBalanceByLevel'])
      expect(page, fn).toContain(`api().${fn}`);
  });
  it('permanent voucher has a strong warning; draft/post/reverse flows present', () => {
    expect(page).toContain('بعد از دائم شدن هیچ ویرایش و برگشتی ندارد');
    expect(page).toContain('ذخیره به‌صورت یادداشت');
    expect(page).toContain('ثبت موقت در دفتر');
    expect(page).not.toContain('type="date"');
  });
});
