import { describe, it, expect, beforeEach } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { createHash } from 'node:crypto';
import { openDb } from '../src/main/db';
import { AccountingService } from '../src/main/service';
import { fiscalYearRange } from '../src/main/fiscal';

let db: ReturnType<typeof openDb>;
let s: AccountingService;
beforeEach(() => { db = openDb(':memory:'); s = new AccountingService(db); (s as any).db.prepare("INSERT INTO bank_accounts(id,name,kind) VALUES (1,'بانک تست','bank')").run(); });

const Y1404 = fiscalYearRange(1404), Y1405 = fiscalYearRange(1405);
const yearId = (jy: number) => (db.prepare('SELECT id FROM fiscal_years WHERE jy=?').get(jy) as any)?.id;
const cash = { accountCode: '1010', tafziliType: 'bank' as const, tafziliId: 3 };
const bal = (code: string, to = '9999-12-31', from = '0000-01-01') => Number((db.prepare(`SELECT COALESCE(SUM(jl.debit_rials-jl.credit_rials),0) b
  FROM journal_lines jl JOIN journal_entries je ON je.id=jl.entry_id WHERE jl.account_code=? AND je.date_iso BETWEEN ? AND ?`).get(code, from, to) as any).b);

function activity1404() {
  const supplier = s.createSupplier({ name: 'تأمین‌کننده' });
  const customer = s.createCustomer({ name: 'مشتری' });
  const p = s.createProduct({ category: 'عمومی', name: 'عسل', barcode: '1', unit: 'count', storePriceRials: 2000, sitePriceRials: 2200 });
  s.postPurchase({ supplierId: supplier, dateIso: '2025-04-01', lines: [{ productId: p.id, qty: 50, unitPriceRials: 1000 }] });
  s.postSale({ customerId: customer, dateIso: '2025-05-10', lines: [{ productId: p.id, qty: 10 }], payments: [{ method: 'cash', amountRials: 8000 }] });
  s.recordExpense({ category: 'اجاره', dateIso: '2025-06-01', amountRials: 3000, payment: { method: 'cash', amountRials: 3000 } });
  s.postVoucherDirect({ dateIso: '2025-07-01', description: 'سود بانکی', lines: [{ accountCode: '1020', tafziliType: 'bank', tafziliId: 1, debitRials: 500 }, { accountCode: '4110', creditRials: 500 }] });
  return { supplier, customer, p };
}
const lockAll = (jy: number) => { for (let m = 1; m <= 12; m++) s.lockPeriod(yearId(jy), m); };

describe('سال مالی', () => {
  it('سال جاری با ۱۲ ماه ساخته می‌شود؛ مرزها درست (۱ فروردین ۱۴۰۵ = 2026-03-21)', () => {
    expect(Y1405.start).toBe('2026-03-21');
    expect(Y1405.end).toBe('2027-03-20');
    expect(Y1404).toEqual({ start: '2025-03-21', end: '2026-03-20' });
    const years = s.listFiscalYears();
    expect(years.length).toBeGreaterThanOrEqual(1);
    for (const y of years) expect(y.periods.length).toBe(12);
  });
  it('سال لازم با اولین سند خودکار ساخته می‌شود و شمارهٔ سند حسابداری هر سال از ۱ شروع می‌شود', () => {
    activity1404();
    s.postVoucherDirect({ dateIso: '2026-04-01', description: 'اجاره ۱۴۰۵', lines: [{ accountCode: '6040', debitRials: 100 }, { ...cash, creditRials: 100 }] });
    const nums = (jy: number) => (db.prepare('SELECT number FROM entry_numbers WHERE fiscal_year_id=? ORDER BY number').all(yearId(jy)) as any[]).map(r => r.number);
    const a = nums(1404), b = nums(1405);
    expect(a[0]).toBe(1); expect(a).toEqual(a.map((_, i) => i + 1));
    expect(b[0]).toBe(1);
    expect(Number((db.prepare('SELECT COUNT(*) n FROM entry_numbers').get() as any).n))
      .toBe(Number((db.prepare('SELECT COUNT(*) n FROM journal_entries').get() as any).n));
  });
});

describe('قفل ماه', () => {
  it('به ترتیب، با دائم شدن سندهای موقت، و ثبت در ماه قفل از همه مسیرها رد می‌شود', () => {
    activity1404();
    const y = yearId(1404);
    expect(() => s.lockPeriod(y, 2)).toThrow(/ترتیب/);
    const v = s.postVoucherDirect({ dateIso: '2025-03-25', description: 'اجاره', lines: [{ accountCode: '6040', debitRials: 10 }, { ...cash, creditRials: 10 }] });
    const r = s.lockPeriod(y, 1);
    expect(r.vouchersMadePermanent).toBe(1);
    expect(s.getVoucher(v).status).toBe('permanent');
    expect(() => s.postVoucherDirect({ dateIso: '2025-04-05', description: 'x', lines: [{ accountCode: '6040', debitRials: 1 }, { ...cash, creditRials: 1 }] })).toThrow(/قفل/);
    expect(() => db.prepare("INSERT INTO journal_entries(date_iso,description) VALUES ('2025-04-05','x')").run()).toThrow(/قفل/);
    expect(() => s.recordExpense({ category: 'اجاره', dateIso: '2025-04-15', amountRials: 1, payment: { method: 'cash', amountRials: 1 } })).toThrow(/قفل/);
    // پیش‌نویس در ماه بعد مانع قفل است
    const d = s.createVoucherDraft({ dateIso: '2025-05-02', description: 'باز', lines: [] });
    expect(() => s.lockPeriod(y, 2)).toThrow(/پیش‌نویس/);
    s.deleteVoucherDraft(d);
    s.lockPeriod(y, 2);
    expect(() => s.unlockPeriod(y, 1, 'اشتباه')).toThrow(/آخرین/);
    expect(() => s.unlockPeriod(y, 2, '')).toThrow(/دلیل/);
    s.unlockPeriod(y, 2, 'سند جاافتاده');
    s.postVoucherDirect({ dateIso: '2025-05-03', description: 'جاافتاده', lines: [{ accountCode: '6040', debitRials: 1 }, { ...cash, creditRials: 1 }] });
    expect(s.journalTotals().debit).toBe(s.journalTotals().credit);
  });
});

describe('بستن سال', () => {
  it('شرط‌ها چک می‌شوند و بستن سال درست انجام می‌شود', () => {
    const { supplier, customer, p } = activity1404();
    s.postSale({ customerId: customer, dateIso: '2026-04-02', lines: [{ productId: p.id, qty: 1 }], payments: [] } as any);
    const y = yearId(1404);
    expect(s.fiscalCloseCheck(y).ok).toBe(false);
    expect(() => s.closeFiscalYear(y)).toThrow(/ماه‌های باز/);
    const before = {
      cust: s.partyBalanceRaw('customer', customer), supp: s.partyBalanceRaw('supplier', supplier),
      inv: bal('1040'), cash: bal('1010'), tb: s.trialBalanceForYear(y, 3).totals, invEnd: bal('1040', Y1404.end),
    };
    const profit1404 = -['4010', '4020', '4030', '4110', '5010', '6040', '6020', '6030'].reduce((t, c) => t + bal(c, Y1404.end, Y1404.start), 0);
    lockAll(1404);
    const res = s.closeFiscalYear(y);
    expect(res.netResultRials).toBe(profit1404);
    // حساب‌های سود و زیانی سال ۱۴۰۴ صفر، سود به سود انباشته
    for (const c of ['4010', '4110', '5010', '6040']) expect(bal(c, Y1404.end, Y1404.start)).toBe(0);
    expect(bal('3040')).toBe(0);
    expect(-bal('3030')).toBe(profit1404);
    // مانده‌های واقعی (کل دوره) دست نخورده؛ اختتامیه و افتتاحیه هم را خنثی می‌کنند
    expect(s.partyBalanceRaw('customer', customer)).toBe(before.cust);
    expect(s.partyBalanceRaw('supplier', supplier)).toBe(before.supp);
    expect(bal('1040')).toBe(before.inv);
    expect(bal('1040')).toBe(s.stockOf(p.id).valueRials);
    expect(bal('1010')).toBe(before.cash);
    // افتتاحیهٔ ۱۴۰۵ = ماندهٔ پایان ۱۴۰۴
    const opening = db.prepare('SELECT jl.account_code c, SUM(jl.debit_rials-jl.credit_rials) b FROM journal_lines jl JOIN journal_entries je ON je.id=jl.entry_id WHERE je.document_id=? GROUP BY c').all(res.openingDocId) as any[];
    expect(opening.find(o => o.c === '1040').b).toBe(before.invEnd);
    expect(bal('1040', Y1404.end)).toBe(0); // بعد از اختتامیه
    expect(-opening.find(o => o.c === '3030').b).toBe(profit1404);
    // تراز سال بدون سندهای بستن همان قبلی است
    expect(s.trialBalanceForYear(y, 3).totals.debit).toBe(before.tb.debit);
    expect(s.journalTotals().debit).toBe(s.journalTotals().credit);
    // سال بسته: هیچ ثبت، باز کردن ماه، یا برگشت سند بستن
    expect(() => s.postVoucherDirect({ dateIso: '2025-08-01', description: 'x', lines: [{ accountCode: '6040', debitRials: 1 }, { ...cash, creditRials: 1 }] })).toThrow(/بسته/);
    expect(() => s.unlockPeriod(y, 12, 'x')).toThrow(/بسته/);
    expect(() => db.prepare("UPDATE fiscal_years SET status='open' WHERE id=?").run(y)).toThrow(/قفل دفتر/);
    expect(() => db.prepare("UPDATE fiscal_periods SET status='open' WHERE year_id=?").run(y)).toThrow(/قفل دفتر/);
    expect(() => s.reverseDocument(res.closingPnlDocId)).toThrow(/دائم/);
    expect(() => s.closeFiscalYear(y)).toThrow();
    // خطای سال قبل با تعدیلات سنواتی در سال باز
    s.postVoucherDirect({ dateIso: '2026-04-10', description: 'تعدیل سنواتی', lines: [{ accountCode: '3050', debitRials: 50 }, { ...cash, creditRials: 50 }] });
    expect(s.journalTotals().debit).toBe(s.journalTotals().credit);
  });
});

describe('مهاجرت', () => {
  it('دیتابیس قدیمی بدون سال مالی: شمارهٔ سند به ترتیب تاریخ داده می‌شود و دفتر دست نمی‌خورد', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pazel-fy-'));
    const file = path.join(dir, 'old.sqlite');
    const d1 = openDb(file); s = new AccountingService(d1); db = d1; d1.prepare("INSERT INTO bank_accounts(id,name,kind) VALUES (1,'بانک تست','bank')").run();
    activity1404();
    for (const t of d1.prepare("SELECT name FROM sqlite_master WHERE type='trigger'").all() as any[]) d1.exec(`DROP TRIGGER ${t.name}`);
    d1.exec("DROP TABLE entry_numbers; DROP TABLE fiscal_periods; DROP TABLE fiscal_years; UPDATE settings SET value='old' WHERE key='schema_revision';");
    const hash = (d: any) => createHash('sha256').update(JSON.stringify([
      d.prepare('SELECT * FROM journal_lines ORDER BY id').all(), d.prepare('SELECT * FROM journal_entries ORDER BY id').all(),
      d.prepare('SELECT id,doc_type,doc_number,date_iso,status,total_rials FROM documents ORDER BY id').all()])).digest('hex');
    const before = hash(d1);
    d1.close();
    const d2 = openDb(file);
    expect(hash(d2)).toBe(before);
    const rows = d2.prepare('SELECT je.date_iso, en.number FROM journal_entries je JOIN entry_numbers en ON en.entry_id=je.id ORDER BY en.number').all() as any[];
    expect(rows.length).toBe(Number((d2.prepare('SELECT COUNT(*) n FROM journal_entries').get() as any).n));
    for (let i = 1; i < rows.length; i++) expect(rows[i].date_iso >= rows[i - 1].date_iso).toBe(true);
    expect(() => d2.prepare('DELETE FROM entry_numbers').run()).toThrow(/قفل دفتر/);
    d2.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
});

function rng(seed: number) {
  let x = seed >>> 0;
  return () => { x ^= x << 13; x >>>= 0; x ^= x >>> 17; x ^= x << 5; x >>>= 0; return x / 0x100000000; };
}
describe('بستن سال روی دادهٔ تصادفی (۲ بذر × ۲۵۰)', () => {
  for (const seed of [3, 1404]) {
    it(`بذر ${seed}`, () => {
      const r = rng(seed);
      const { supplier, customer, p } = activity1404();
      const day = () => { const d = new Date(Date.parse(Y1404.start) + Math.floor(r() * 360) * 86400000); return d.toISOString().slice(0, 10); };
      const docs: number[] = [];
      for (let i = 0; i < 250; i++) {
        const op = r(), date = day();
        try {
          if (op < 0.25) docs.push(s.postPurchase({ supplierId: supplier, dateIso: date, lines: [{ productId: p.id, qty: 1 + Math.floor(r() * 4), unitPriceRials: 800 + Math.floor(r() * 400) }] }));
          else if (op < 0.55) { if (s.stockOf(p.id).qty > 0) docs.push(s.postSale({ customerId: customer, dateIso: date, lines: [{ productId: p.id, qty: 1 }], payments: r() < 0.5 ? [] : [{ method: 'cash', amountRials: 2000 }] } as any)); }
          else if (op < 0.7) s.recordExpense({ category: r() < 0.5 ? 'اجاره' : 'پیک', dateIso: date, amountRials: 1 + Math.floor(r() * 900), payment: { method: 'cash', amountRials: 0 } as any });
          else if (op < 0.9) { /* سند دستی: پایین‌تر */ }
          else if (docs.length) s.reverseDocument(docs[Math.floor(r() * docs.length)], 'آزمون', date);
        } catch { /* ردشده */ }
        if (op >= 0.7 && op < 0.9) {
          const amt = 1 + Math.floor(r() * 5000);
          const acct = r() < 0.5 ? '6070' : '4190', debitSide = r() < 0.5;
          s.postVoucherDirect({ dateIso: date, description: 'سند', lines: debitSide
            ? [{ accountCode: acct, debitRials: amt }, { ...cash, creditRials: amt }]
            : [{ ...cash, debitRials: amt }, { accountCode: acct, creditRials: amt }] });
        }
      }
      const y = yearId(1404);
      const before = { c: s.partyBalanceRaw('customer', customer), sp: s.partyBalanceRaw('supplier', supplier), inv: bal('1040') };
      lockAll(1404);
      const res = s.closeFiscalYear(y);
      const pnl = Number((db.prepare(`SELECT COALESCE(SUM(jl.debit_rials-jl.credit_rials),0) b FROM journal_lines jl JOIN journal_entries je ON je.id=jl.entry_id
        JOIN accounts a ON a.code=jl.account_code WHERE a.statement='pnl' AND je.date_iso BETWEEN ? AND ?`).get(Y1404.start, Y1404.end) as any).b);
      expect(pnl).toBe(0);
      expect(-bal('3030')).toBe(res.netResultRials);
      expect(s.partyBalanceRaw('customer', customer)).toBe(before.c);
      expect(s.partyBalanceRaw('supplier', supplier)).toBe(before.sp);
      expect(bal('1040')).toBe(before.inv);
      expect(bal('1040')).toBe(s.stockOf(p.id).valueRials);
      expect(s.journalTotals().debit).toBe(s.journalTotals().credit);
      const t = [1, 2, 3].map(l => s.trialBalanceForYear(y, l as any).totals);
      expect(t[0].debit).toBe(t[2].debit); expect(t[1].debit).toBe(t[2].debit);
    });
  }
});
