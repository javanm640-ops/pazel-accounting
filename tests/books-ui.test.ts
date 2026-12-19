import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const read = (p: string) => readFileSync(join(process.cwd(), p), 'utf8');
const books = read('src/renderer/pages/Books.tsx');
const page = read('src/renderer/pages/LedgerStandard.tsx');
const app = read('src/renderer/App.tsx');

describe('books & statements UI (phase 3 pages for Hark APIs)', () => {
  it('books section exists and is wired in nav', () => {
    expect(app).toContain('دفاتر و صورت‌های مالی');
    expect(app).toContain("intent: 'ledger:books'");
    expect(page).toContain("['books', 'دفاتر و صورت‌های مالی']");
    expect(page).toContain('<BooksPage');
  });
  it('uses every Hark books API', () => {
    for (const fn of ['journalBook', 'legalJournal', 'accountLedger', 'tafziliLedger', 'trialBalance6',
      'incomeStatement', 'balanceSheet', 'profitReconciliation', 'vatReconciliation', 'exportBookCsv'])
      expect(books, fn).toContain(`api().${fn}`);
  });
  it('explains entry number is registration order while books sort by date', () => {
    expect(books).toContain('شمارهٔ سند حسابداری به ترتیب ثبت');
    expect(books).toContain('دفاتر به ترتیب تاریخ مرتب‌اند');
  });
  it('csv, print and pdf actions on every book', () => {
    expect(books).toContain('window.print()');
    expect(books).toContain('exportPdf');
    for (const kind of ['journal', 'legalJournal', 'trial', 'income', 'balance'])
      expect(books, kind).toContain(`kind="${kind}"`);
  });
  it('statementLine shown in chart and editable in account edit', () => {
    expect(page).toContain('خط صورت:');
    expect(page).toContain('خط صورت مالی');
    expect(page).toContain('statementLine');
  });
});
