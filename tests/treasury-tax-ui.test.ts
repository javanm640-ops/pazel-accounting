import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const read = (p: string) => readFileSync(join(process.cwd(), p), 'utf8');
const page = read('src/renderer/pages/TreasuryTax.tsx');
const ledger = read('src/renderer/pages/LedgerStandard.tsx');
const app = read('src/renderer/App.tsx');

describe('treasury & tax UI (phase 4 pages for Hark APIs)', () => {
  it('treasury section exists and is wired in nav', () => {
    expect(app).toContain('خزانه و مالیات');
    expect(app).toContain("intent: 'ledger:treasury'");
    expect(ledger).toContain("['treasury', 'خزانه و مالیات']");
    expect(ledger).toContain('<TreasuryTaxPage');
  });
  it('uses every Hark treasury API', () => {
    for (const fn of ['vatQuarters', 'settleVatQuarter', 'payVat', 'transferFunds',
      'setBankStatementOpening', 'importBankStatement', 'autoMatchBank', 'matchBankLine',
      'unmatchBankLine', 'matchedBankLines', 'recordFromStatement', 'bankReconciliation', 'cashFlowStatement'])
      expect(page, fn).toContain(`api().${fn}`);
  });
  it('four tabs: vat, transfer, bank reconciliation, cash flow', () => {
    for (const label of ['مالیات بر ارزش افزوده', 'انتقال وجه', 'مغایرت‌گیری بانکی', 'صورت جریان وجوه نقد'])
      expect(page).toContain(label);
  });
  it('irreversible actions warn before posting', () => {
    expect(page).toContain('برگشتش فقط با سند برگشتی');
    expect(page).toContain('تسویه می‌کنم');
    expect(page).toContain('پرداخت می‌کنم');
  });
  it('csv import has column mapping and preview', () => {
    expect(page).toContain('ستون تاریخ');
    expect(page).toContain('دو ستون واریز و برداشت');
    expect(page).toContain('پیش‌نمایش');
  });
});
