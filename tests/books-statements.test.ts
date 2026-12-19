import { describe, it, expect, beforeEach } from 'vitest';
import { openDb } from '../src/main/db';
import { AccountingService } from '../src/main/service';
import { fiscalYearRange } from '../src/main/fiscal';

let db: ReturnType<typeof openDb>;
let s: AccountingService;
beforeEach(() => { db = openDb(':memory:'); s = new AccountingService(db); });

const Y4 = fiscalYearRange(1404), Y5 = fiscalYearRange(1405);
const cash = { accountCode: '1010', tafziliType: 'bank' as const, tafziliId: 3 };
const yearId = (jy: number) => (db.prepare('SELECT id FROM fiscal_years WHERE jy=?').get(jy) as any)?.id;
const pnlSum = (from: string, to: string) => Number((db.prepare(`SELECT COALESCE(SUM(jl.debit_rials-jl.credit_rials),0) b FROM journal_lines jl
  JOIN journal_entries je ON je.id=jl.entry_id JOIN accounts a ON a.code=jl.account_code LEFT JOIN documents d ON d.id=je.document_id
  WHERE a.statement='pnl' AND je.date_iso BETWEEN ? AND ? AND COALESCE(d.doc_type,'') NOT IN ('closing_pnl','closing_result','closing_balance')`).get(from, to) as any).b);

function rng(seed: number) {
  let x = seed >>> 0;
  return () => { x ^= x << 13; x >>>= 0; x ^= x >>> 17; x ^= x << 5; x >>>= 0; return x / 0x100000000; };
}
function randomBooks(seed: number, from: string, days: number, n = 200) {
  const r = rng(seed);
  const supplier = s.createSupplier({ name: 'تأمین‌کننده' });
  const customer = s.createCustomer({ name: 'مشتری' });
  const p = s.createProduct({ category: 'عمومی', name: 'عسل', barcode: 'b' + seed, unit: 'count', storePriceRials: 2000, sitePriceRials: 2200 });
  const day = () => new Date(Date.parse(from) + Math.floor(r() * days) * 86400000).toISOString().slice(0, 10);
  for (let i = 0; i < n; i++) {
    const op = r(), date = day();
    try {
      if (op < 0.25) s.postPurchase({ supplierId: supplier, dateIso: date, lines: [{ productId: p.id, qty: 1 + Math.floor(r() * 5), unitPriceRials: 900 + Math.floor(r() * 300) }] });
      else if (op < 0.55) { if (s.stockOf(p.id).qty > 0) s.postSale({ customerId: customer, dateIso: date, lines: [{ productId: p.id, qty: 1 }], discountAmountRials: r() < 0.2 ? 100 : 0, shippingRials: r() < 0.2 ? 300 : 0, payments: r() < 0.5 ? [] : [{ method: 'cash', amountRials: 1000 }] } as any); }
      else if (op < 0.7) s.recordExpense({ category: r() < 0.5 ? 'اجاره' : 'پیک', dateIso: date, amountRials: 1 + Math.floor(r() * 900), payment: { method: 'cash', amountRials: 0 } as any });
      else if (op < 0.85) {
        const amt = 1 + Math.floor(r() * 3000), acct = r() < 0.5 ? '6070' : '4110';
        s.postVoucherDirect({ dateIso: date, description: 'سند', lines: acct === '6070'
          ? [{ accountCode: acct, debitRials: amt }, { ...cash, creditRials: amt }] : [{ ...cash, debitRials: amt }, { accountCode: acct, creditRials: amt }] });
      } else s.receivePayment?.({ partyType: 'customer', partyId: customer, dateIso: date, method: 'cash', amountRials: 500 });
    } catch { /* ردشده */ }
  }
  return { supplier, customer, p };
}

function checkTrial(from: string, to: string) {
  const t = [1, 2, 3, 4].map(level => s.trialBalance6({ level, fromIso: from, toIso: to } as any));
  for (const x of t) {
    expect(x.totals.balanced).toBe(true);
    for (const row of x.rows) expect(row.closingDebit - row.closingCredit).toBe(row.openingDebit - row.openingCredit + row.turnoverDebit - row.turnoverCredit);
    expect(x.totals.turnoverDebit).toBe(t[2].totals.turnoverDebit);
  }
  return t;
}

describe('دفاتر', () => {
  it('روزنامهٔ سندبه‌سند و قانونی هم‌جمع و تراز؛ شماره‌ها مرتب', () => {
    randomBooks(5, Y5.start, 200);
    const j = s.journalBook({ fromIso: Y5.start, toIso: Y5.end });
    expect(j.totalDebit).toBe(j.totalCredit);
    for (const e of j.entries) expect(e.lines.reduce((a: number, l: any) => a + l.debit - l.credit, 0)).toBe(0);
    // شماره به ترتیب ثبت داده می‌شود (سند عقب‌تاریخ شمارهٔ بعدی را می‌گیرد)؛ یکتا و بی‌فاصله در سال.
    const nums = j.entries.map((e: any) => e.number);
    expect([...nums].sort((a, b) => a - b)).toEqual(nums.map((_: any, i: number) => i + 1));
    const dates = j.entries.map((e: any) => e.dateIso);
    expect(dates).toEqual([...dates].sort());
    const lj = s.legalJournal({ fromIso: Y5.start, toIso: Y5.end });
    for (const d of lj.days) expect(d.totalDebit).toBe(d.totalCredit);
    expect(lj.totalDebit).toBe(j.totalDebit);
    expect(j.entries[0].lines[0].accountName).toBeTruthy();
  });
  it('تراز شش‌ستونی در چهار سطح؛ اول دوره + گردش = پایان؛ مانده پایان دفتر = تراز', () => {
    randomBooks(9, Y5.start, 200);
    const mid = '2026-07-01';
    const t = checkTrial(mid, Y5.end);
    const full = s.trialBalance6({ level: 3, fromIso: Y5.start, toIso: Y5.end });
    expect(t[2].totals.closingDebit).toBe(full.totals.closingDebit);
    // دفتر معین، کل و گروه
    for (const [code, level] of [['1010', 3], ['10', 2], ['1', 1]] as const) {
      const l = s.accountLedger({ code, fromIso: mid, toIso: Y5.end });
      const row = t[level - 1].rows.find((x: any) => x.code === code);
      expect(l.opening).toBe(row.openingDebit - row.openingCredit);
      expect(l.closing).toBe(row.closingDebit - row.closingCredit);
      expect(l.rows.length ? l.rows[l.rows.length - 1].balance : l.opening).toBe(l.closing);
    }
    // دفتر تفصیلی = جمع ردیف‌های همان تفصیلی در تراز سطح تفصیلی
    const customer = (db.prepare('SELECT id FROM customers LIMIT 1').get() as any).id;
    const tl = s.tafziliLedger({ tafziliType: 'customer', tafziliId: customer, fromIso: mid, toIso: Y5.end });
    const sum = t[3].rows.filter((x: any) => x.tafziliType === 'customer' && x.tafziliId === customer)
      .reduce((a: number, x: any) => a + x.closingDebit - x.closingCredit, 0);
    expect(tl.closing).toBe(sum);
    expect(tl.tafziliName).toBe('مشتری');
  });
});

describe('صورت‌های مالی', () => {
  it('سود و زیان = جمع حساب‌های سود و زیانی؛ ترازنامه تراز و سود سال جاری = سود و زیان', () => {
    randomBooks(13, Y5.start, 250);
    const asOf = '2026-11-30';
    const inc = s.incomeStatement({ fromIso: Y5.start, toIso: asOf, compareFromIso: Y5.start, compareToIso: '2026-06-30' });
    expect(inc.netProfit).toBe(-pnlSum(Y5.start, asOf));
    expect(inc.netRevenue).toBe(inc.sales - inc.salesReturns + inc.serviceRevenue);
    expect(inc.compare.netProfit).toBe(-pnlSum(Y5.start, '2026-06-30'));
    expect(inc.unmapped).toEqual([]);
    const bs = s.balanceSheet({ asOfIso: asOf });
    expect(bs.balanced).toBe(true);
    expect(bs.currentYearProfit).toBe(inc.netProfit);
    expect(bs.unmapped).toEqual([]);
  });
  it('بعد از بستن ۱۴۰۴: ترازنامهٔ پایان سال و وسط ۱۴۰۵ تراز؛ سود انباشته = سود ۱۴۰۴؛ اول دورهٔ ۱۴۰۵ = افتتاحیه', () => {
    randomBooks(21, Y4.start, 340);
    randomBooks(22, Y5.start, 200, 100);
    const profit4 = -pnlSum(Y4.start, Y4.end);
    for (let m = 1; m <= 12; m++) s.lockPeriod(yearId(1404), m);
    const res = s.closeFiscalYear(yearId(1404));
    expect(res.netResultRials).toBe(profit4);
    const end4 = s.balanceSheet({ asOfIso: Y4.end });
    expect(end4.balanced).toBe(true);
    expect(end4.currentYearProfit).toBe(profit4);
    const mid5 = s.balanceSheet({ asOfIso: '2026-09-01' });
    expect(mid5.balanced).toBe(true);
    expect(mid5.equity.rows.find((r: any) => r.code === '3030').amount).toBe(profit4);
    expect(mid5.currentYearProfit).toBe(-pnlSum(Y5.start, '2026-09-01'));
    // صورت سود و زیان ۱۴۰۴ بعد از بستن همان قبلی است
    expect(s.incomeStatement({ fromIso: Y4.start, toIso: Y4.end }).netProfit).toBe(profit4);
    // تراز ۱۴۰۵ از اول سال: ستون اول دوره = افتتاحیه، تراز
    const t5 = checkTrial(Y5.start, Y5.end);
    const open = db.prepare('SELECT COALESCE(SUM(jl.debit_rials),0) d FROM journal_lines jl JOIN journal_entries je ON je.id=jl.entry_id WHERE je.document_id=?').get(res.openingDocId) as any;
    expect(t5[3].totals.openingDebit).toBe(Number(open.d));
    // تراز ۱۴۰۴ بدون سندهای بستن: پایان = ماندهٔ قبل از بستن، تراز
    checkTrial(Y4.start, Y4.end);
  });
  it('سال قبل بسته‌نشده: سودش جدا در ترازنامه و در اول دورهٔ سود انباشته', () => {
    randomBooks(31, Y4.start, 340, 150);
    randomBooks(32, Y5.start, 100, 80);
    const profit4 = -pnlSum(Y4.start, Y4.end);
    const bs = s.balanceSheet({ asOfIso: '2026-06-01' });
    expect(bs.balanced).toBe(true);
    expect(bs.equity.rows.find((r: any) => r.name.includes('بسته‌نشده'))?.amount ?? 0).toBe(profit4);
    const t = checkTrial(Y5.start, Y5.end);
    if (profit4) expect(t[2].rows.find((x: any) => x.code === '3030').openingCredit - t[2].rows.find((x: any) => x.code === '3030').openingDebit).toBe(profit4);
  });
});

describe('تطبیق و خروجی و خط صورت مالی', () => {
  it('فروش ساده: سود دفتر = گزارش فاکتوری', () => {
    const supplier = s.createSupplier({ name: 'ت' }), customer = s.createCustomer({ name: 'م' });
    const p = s.createProduct({ category: 'عمومی', name: 'عسل', barcode: 'x', unit: 'count', storePriceRials: 2000, sitePriceRials: 2200 });
    s.postPurchase({ supplierId: supplier, lines: [{ productId: p.id, qty: 10, unitPriceRials: 1000 }] });
    s.postSale({ customerId: customer, lines: [{ productId: p.id, qty: 3 }], payments: [] } as any);
    const r = s.profitReconciliation({});
    expect(r.difference).toEqual({ netSales: 0, cogs: 0, grossProfit: 0 });
    expect(r.ledger.grossProfit).toBe(3000);
    const v = s.vatReconciliation({});
    expect(v.difference).toEqual({ purchaseVat: 0, saleVat: 0 });
  });
  it('خروجی اکسل با BOM و سرستون فارسی', () => {
    randomBooks(41, Y5.start, 60, 40);
    for (const k of ['journal', 'legalJournal', 'trial', 'income', 'balance'] as const) {
      const out = s.exportBookCsv(k, {});
      expect(out.csv.startsWith('\uFEFF')).toBe(true);
      expect(out.filename.endsWith('.csv')).toBe(true);
    }
    expect(s.exportBookCsv('ledger', { code: '1010' }).csv).toContain('مانده اول دوره');
  });
  it('حساب تازه خط صورت مالی را از والد می‌گیرد؛ خط ناهم‌جنس رد می‌شود', () => {
    s.createAccount({ parentCode: '60', name: 'هزینهٔ تبلیغات' });
    const a = s.listAccounts().find((x: any) => x.name === 'هزینهٔ تبلیغات');
    expect(a.statementLine).toBe('opex');
    expect(() => s.updateAccount(a.code, { statementLine: 'current_assets' })).toThrow(/ترازنامه/);
    s.updateAccount(a.code, { statementLine: 'financial' });
    expect(s.listAccounts().find((x: any) => x.code === a.code).statementLine).toBe('financial');
  });
});
