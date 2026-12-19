import { describe, it, expect, beforeEach } from 'vitest';
import { openDb } from '../src/main/db';
import { AccountingService } from '../src/main/service';
import { fiscalYearRange } from '../src/main/fiscal';
import { parseAmount, parseCsv } from '../src/main/treasuryDb';
import { parseStatementDate } from '../src/main/service/treasury';

let db: ReturnType<typeof openDb>;
let s: AccountingService;
beforeEach(() => { db = openDb(':memory:'); s = new AccountingService(db); (s as any).db.prepare("INSERT INTO bank_accounts(id,name,kind) VALUES (1,'بانک تست','bank')").run(); });

const Y4 = fiscalYearRange(1404), Y5 = fiscalYearRange(1405);
const bal = (code: string, tf?: number) => Number((db.prepare(`SELECT COALESCE(SUM(debit_rials-credit_rials),0) b FROM journal_lines
  WHERE account_code=? ${tf ? 'AND tafzili_type=\'bank\' AND tafzili_id=' + tf : ''}`).get(code) as any).b);
const yearId = (jy: number) => (db.prepare('SELECT id FROM fiscal_years WHERE jy=?').get(jy) as any)?.id;
const balanced = () => { const t = s.journalTotals(); expect(t.debit).toBe(t.credit); };
function base() {
  const supplier = s.createSupplier({ name: 'تأمین‌کننده' });
  const customer = s.createCustomer({ name: 'مشتری' });
  const p = s.createProduct({ category: 'عمومی', name: 'عسل', barcode: '1', unit: 'count', storePriceRials: 20000, sitePriceRials: 22000 });
  return { supplier, customer, p };
}

describe('ابزار ورود صورت‌حساب', () => {
  it('CSV، مبلغ و تاریخ بانکی', () => {
    expect(parseCsv('\uFEFFتاریخ,شرح,مبلغ\r\n"1405/09/01","واریز, کارت",1000\n')).toEqual([['تاریخ', 'شرح', 'مبلغ'], ['1405/09/01', 'واریز, کارت', '1000']]);
    expect(parseCsv('a;b;c\n1;2;3')).toEqual([['a', 'b', 'c'], ['1', '2', '3']]);
    expect(parseAmount('۱٬۲۳۴٬۵۰۰')).toBe(1234500);
    expect(parseAmount('(5,000)')).toBe(-5000);
    expect(parseAmount('5000-')).toBe(-5000);
    expect(parseAmount('12.5')).toBe(null);
    expect(parseStatementDate('۱۴۰۵/۰۹/۲۸ 10:22')).toBe('2026-12-19');
    expect(parseStatementDate('2026-12-19')).toBe('2026-12-19');
    expect(parseStatementDate('1405/12/30')).toBe(null); // ۱۴۰۵ کبیسه نیست
  });
});

describe('انتقال وجه', () => {
  it('صندوق به بانک با کارمزد؛ تراز', () => {
    s.postVoucherDirect({ description: 'آورده', lines: [{ accountCode: '1010', tafziliType: 'bank', tafziliId: 3, debitRials: 100000 }, { accountCode: '3010', creditRials: 100000 }] });
    s.transferFunds({ fromBankAccountId: 3, toBankAccountId: 1, amountRials: 50000, feeRials: 100 });
    expect(bal('1010', 3)).toBe(100000 - 50100);
    expect(bal('1020', 1)).toBe(50000);
    expect(bal('6140')).toBe(100);
    balanced();
    expect(() => s.transferFunds({ fromBankAccountId: 1, toBankAccountId: 1, amountRials: 1 })).toThrow(/یکی/);
    expect(() => s.transferFunds({ fromBankAccountId: 3, toBankAccountId: 1, amountRials: 0 })).toThrow(/مثبت/);
    // انتقال در جریان وجوه نقد اثری ندارد، فقط کارمزد
    const cf = s.cashFlowStatement({});
    expect(cf.balanced).toBe(true);
    expect(cf.operating.rows.find((r: any) => r.key === 'interest').amount).toBe(-100);
    expect(cf.financing.total).toBe(100000);
  });
});

describe('مالیات بر ارزش افزوده', () => {
  it('تسویهٔ فصلی به ترتیب و فقط با ماه‌های قفل؛ پرداخت فقط وقتی بدهکاریم', () => {
    const { supplier, p } = base();
    s.postPurchase({ supplierId: supplier, dateIso: '2026-04-01', lines: [{ productId: p.id, qty: 10, unitPriceRials: 1000, vatRateBp: 1000 }] });
    const inputQ1 = bal('2040');
    expect(inputQ1).toBe(1000);
    const y = yearId(1405);
    expect(() => s.settleVatQuarter(1405, 1, '2026-06-25')).toThrow(/قفل/);
    for (let m = 1; m <= 3; m++) s.lockPeriod(y, m);
    expect(() => s.settleVatQuarter(1405, 1, '2026-06-21')).toThrow(/بعد از پایان فصل/);
    const r1 = s.settleVatQuarter(1405, 1, '2026-06-25');
    expect(r1).toMatchObject({ input: 1000, output: 0, net: -1000 });
    expect(bal('2040')).toBe(0);
    expect(bal('2045')).toBe(1000); // اعتبار قابل استرداد
    expect(() => s.payVat(1405, 1, { bankAccountId: 1 })).toThrow(/پرداختنی ندارد/);
    expect(() => s.settleVatQuarter(1405, 1, '2026-06-26')).toThrow(/قبلاً/);
    // فصل ۲: مالیات فروش (مستقیم با سند داخلی، چون فروش فعلاً مالیات نمی‌زند)
    s.postSimpleDoc('test_vat', '2026-07-10', 'آزمون', [{ account: '1010', tafziliType: 'bank', tafziliId: 3, debit: 3000 }, { account: '2050', credit: 3000 }]);
    s.postSimpleDoc('test_vat', '2026-10-10', 'آزمون فصل ۳', [{ account: '1010', tafziliType: 'bank', tafziliId: 3, debit: 500 }, { account: '2050', credit: 500 }]);
    for (let m = 4; m <= 9; m++) s.lockPeriod(y, m);
    expect(() => s.settleVatQuarter(1405, 3, '2026-12-26')).toThrow(/ترتیب/);
    const r2 = s.settleVatQuarter(1405, 2, '2026-12-25');
    expect(r2.net).toBe(3000);
    expect(bal('2045')).toBe(1000 - 3000);
    const q = s.vatQuarters(1405);
    expect(q[1]).toMatchObject({ quarter: 2, status: 'settled', netRials: 3000 });
    s.payVat(1405, 2, { bankAccountId: 1, dateIso: '2026-12-25' });
    expect(bal('2045')).toBe(1000);
    expect(s.vatQuarters(1405)[1].status).toBe('paid');
    expect(() => s.payVat(1405, 2, { bankAccountId: 1, dateIso: '2026-12-25' })).toThrow(/قبلاً/);
    balanced();
  });
});

describe('مغایرت‌گیری بانکی', () => {
  it('ورود CSV، تطبیق خودکار یکتا، دستی، ثبت کارمزد از ردیف بانک و گزارش', () => {
    const { customer, p, supplier } = base();
    s.postPurchase({ supplierId: supplier, dateIso: '2026-12-01', lines: [{ productId: p.id, qty: 10, unitPriceRials: 10000 }] });
    s.postSale({ customerId: customer, dateIso: '2026-12-10', lines: [{ productId: p.id, qty: 1 }], payments: [{ method: 'card_reader', bankAccountId: 1, amountRials: 20000 }] } as any);
    s.postSale({ customerId: customer, dateIso: '2026-12-11', lines: [{ productId: p.id, qty: 1 }], payments: [{ method: 'card_reader', bankAccountId: 1, amountRials: 20000 }] } as any);
    s.postSale({ customerId: customer, dateIso: '2026-12-12', lines: [{ productId: p.id, qty: 2 }], payments: [{ method: 'card_reader', bankAccountId: 1, amountRials: 40000 }] } as any);
    s.postVoucherDirect({ dateIso: '2026-12-13', description: 'آورده', lines: [{ accountCode: '1010', tafziliType: 'bank', tafziliId: 3, debitRials: 70000 }, { accountCode: '3010', creditRials: 70000 }] });
    s.transferFunds({ fromBankAccountId: 3, toBankAccountId: 1, amountRials: 70000, dateIso: '2026-12-13' });
    const csv = 'تاریخ,شرح,مبلغ,پیگیری\n' +
      '۱۴۰۵/۰۹/۱۹,کارتخوان,"۲۰٬۰۰۰",a1\n' +      // 2026-12-10
      '1405/09/21,کارتخوان,"40,000",a3\n' +        // 2026-12-12
      '1405/09/22,واریز,70000,a4\n' +              // 2026-12-13
      '1405/09/23,کارمزد,-1500,a5\n' +
      '1405/09/22,کارتخوان,20000,a6\n';            // هم‌مبلغ ۲۰۰۰۰ با دو روز تأخیر
    const imp = s.importBankStatement(1, csv, { date: 0, description: 1, amount: 2, ref: 3 });
    expect(imp).toMatchObject({ imported: 5, duplicates: 0 });
    expect(s.importBankStatement(1, csv, { date: 0, description: 1, amount: 2, ref: 3 }).duplicates).toBe(5);
    const m = s.autoMatchBank(1, 3);
    // ۲۰۰۰۰ دوم (۲۴ آذر) با دو ردیف دفتر (۱۰ و ۱۱ دسامبر) هم‌مبلغ است؛ اولی با تاریخ دقیق جفت شد، دومی یکتا با فاصلهٔ ۲ روز
    expect(m.matched).toBe(4);
    const fee = s.unmatchedStatementLines(1).find((x: any) => x.amountRials === -1500);
    s.recordFromStatement(fee.statementLineId);
    expect(bal('6140')).toBe(1500);
    const rec = s.bankReconciliation(1, '2026-12-31');
    expect(rec.unrecordedStatement).toEqual([]);
    expect(rec.outstandingLedger).toEqual([]);
    expect(rec.reconciled).toBe(true);
    const matchedList = s.matchedBankLines(1, '2026-12-31');
    expect(matchedList.length).toBe(5);
    expect(matchedList.every((x: any) => x.statementDateIso && x.ledgerDateIso)).toBe(true);
    expect(rec.ledgerBalance).toBe(rec.statementBalance);
    // لغو و تطبیق دستی؛ مبلغ نابرابر رد می‌شود
    const any = db.prepare('SELECT statement_line_id s, journal_line_id j FROM bank_recon_matches LIMIT 1').get() as any;
    s.unmatchBankLine(any.s);
    expect(s.bankReconciliation(1, '2026-12-31').outstandingLedger.length).toBe(1);
    const other = s.unmatchedLedgerLines(1).find((x: any) => x.journalLineId !== any.j);
    if (other) expect(() => s.matchBankLine(any.s, other.journalLineId)).toThrow();
    s.matchBankLine(any.s, any.j);
    expect(() => s.matchBankLine(any.s, any.j)).toThrow();
    // ماندهٔ اول صورت‌حساب اشتباه → اختلاف نشان داده می‌شود
    s.setBankStatementOpening(1, 500);
    expect(s.bankReconciliation(1, '2026-12-31').difference).toBe(500);
    balanced();
  });
});

describe('صورت جریان وجوه نقد', () => {
  it('روی دادهٔ تصادفی تراز است و بعد از بستن سال هم', () => {
    const { supplier, customer, p } = base();
    let x = 7; const r = () => { x = (x * 1103515245 + 12345) % 2147483648; return x / 2147483648; };
    s.postVoucherDirect({ dateIso: '2025-04-01', description: 'آورده', lines: [{ accountCode: '1020', tafziliType: 'bank', tafziliId: 1, debitRials: 10_000_000 }, { accountCode: '3010', creditRials: 10_000_000 }] });
    for (let i = 0; i < 200; i++) {
      const date = new Date(Date.parse('2025-04-02') + Math.floor(r() * 340) * 86400000).toISOString().slice(0, 10);
      try {
        const op = r();
        if (op < 0.3) s.postPurchase({ supplierId: supplier, dateIso: date, lines: [{ productId: p.id, qty: 2, unitPriceRials: 9000 }], payments: [{ method: 'card_to_card', bankAccountId: 1, amountRials: 18000 }] } as any);
        else if (op < 0.6) s.postSale({ customerId: customer, dateIso: date, lines: [{ productId: p.id, qty: 1 }], payments: r() < 0.5 ? [{ method: 'cash', amountRials: 20000 }] : [] } as any);
        else if (op < 0.75) s.recordExpense({ category: 'اجاره', dateIso: date, amountRials: 3000, payment: { method: 'cash', amountRials: 3000 } });
        else if (op < 0.85) s.transferFunds({ fromBankAccountId: 3, toBankAccountId: 1, amountRials: 1000, dateIso: date });
        else s.postVoucherDirect({ dateIso: date, description: 'خرید اثاثه', lines: [{ accountCode: '1110', debitRials: 5000 }, { accountCode: '1020', tafziliType: 'bank', tafziliId: 1, creditRials: 5000 }] });
      } catch { /* ردشده */ }
    }
    const cf = s.cashFlowStatement({ fromIso: Y4.start, toIso: Y4.end });
    expect(cf.balanced).toBe(true);
    expect(cf.openingCash).toBe(0);
    expect(cf.closingCash).toBe(bal('1010') + bal('1020'));
    expect(cf.financing.total).toBe(10_000_000);
    expect(cf.investing.total).toBeLessThanOrEqual(0);
    const before = cf.closingCash;
    for (let m = 1; m <= 12; m++) s.lockPeriod(yearId(1404), m);
    s.closeFiscalYear(yearId(1404));
    const after = s.cashFlowStatement({ fromIso: Y4.start, toIso: Y4.end });
    expect(after.closingCash).toBe(before);
    expect(after.balanced).toBe(true);
    const y5 = s.cashFlowStatement({ fromIso: Y5.start, toIso: Y5.end });
    expect(y5.openingCash).toBe(before);
    expect(y5.balanced).toBe(true);
  });
});
