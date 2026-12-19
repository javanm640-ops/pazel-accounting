import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const read = (p: string) => readFileSync(join(process.cwd(), p), 'utf8');
const page = read('src/renderer/pages/Opening.tsx');
const ledger = read('src/renderer/pages/LedgerStandard.tsx');
const app = read('src/renderer/App.tsx');

describe('opening balance UI (pages for Hark opening APIs)', () => {
  it('opening section exists and is wired in nav', () => {
    expect(app).toContain('ماندهٔ افتتاحیه');
    expect(app).toContain("intent: 'ledger:opening'");
    expect(ledger).toContain("['opening', 'ماندهٔ افتتاحیه']");
    expect(ledger).toContain('<OpeningPage');
  });
  it('uses every Hark opening API', () => {
    for (const fn of ['getOpeningDraft', 'setOpeningDate', 'saveOpeningLine',
      'removeOpeningLine', 'previewOpening', 'postOpening', 'reverseOpening'])
      expect(page, fn).toContain(`api().${fn}`);
  });
  it('all seven draft sections are present', () => {
    for (const label of ['صندوق و بانک', 'مشتریان', 'تأمین‌کنندگان', 'چک‌های دریافتی',
      'چک‌های پرداختی', 'موجودی کالا', 'سایر حساب‌ها'])
      expect(page).toContain(label);
  });
  it('preview shows balance check, errors and warnings', () => {
    expect(page).toContain('سند تراز است');
    expect(page).toContain('سرمایهٔ اول دوره');
    expect(page).toContain('preview.errors');
    expect(page).toContain('preview.warnings');
  });
  it('posting and reversal warn strongly and reversal needs a reason', () => {
    expect(page).toContain('با اطمینان ثبت می‌کنم');
    expect(page).toContain('برگشت کامل');
    expect(page).toContain('دلیل برگشت (اجباری)');
    expect(page).toContain('قبل از ثبت بکاپ گرفته می‌شود');
  });
});
