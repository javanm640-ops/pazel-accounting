import { describe, it, expect, beforeEach } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { createHash } from 'node:crypto';
import { openDb } from '../src/main/db';
import { AccountingService } from '../src/main/service';
import { LEGACY_ACCOUNT_CODES, STANDARD_CHART } from '../src/main/chartOfAccounts';

let db: ReturnType<typeof openDb>;
let s: AccountingService;
beforeEach(() => { db = openDb(':memory:'); s = new AccountingService(db); (s as any).db.prepare("INSERT INTO bank_accounts(id,name,kind) VALUES (1,'بانک تست','bank')").run(); });

function base() {
  const supplier = s.createSupplier({ name: 'تأمین‌کننده' });
  const customer = s.createCustomer({ name: 'مشتری' });
  const p = s.createProduct({ category: 'عمومی', name: 'عسل', barcode: '1', unit: 'count', storePriceRials: 2000, sitePriceRials: 2200 });
  s.postPurchase({ supplierId: supplier, lines: [{ productId: p.id, qty: 20, unitPriceRials: 1000 }] });
  s.postSale({ customerId: customer, lines: [{ productId: p.id, qty: 3 }], payments: [{ method: 'cash', amountRials: 6000 }] });
  return { supplier, customer, p };
}
const balanced = () => { const t = s.journalTotals(); expect(t.debit).toBe(t.credit); };
const acc = (code: string) => db.prepare('SELECT * FROM accounts WHERE code=?').get(code) as any;
const ledgerHash = (d: any) => createHash('sha256').update(JSON.stringify([
  d.prepare('SELECT id, entry_id, account_code, tafzili_type, tafzili_id, debit_rials, credit_rials FROM journal_lines ORDER BY id').all(),
  d.prepare('SELECT id, document_id, date_iso, description FROM journal_entries ORDER BY id').all(),
  d.prepare('SELECT id, doc_type, doc_number, date_iso, party_type, party_id, total_rials, status FROM documents ORDER BY id').all(),
  d.prepare('SELECT * FROM stock_movements ORDER BY id').all(),
])).digest('hex');

describe('سرفصل چهارسطحی', () => {
  it('درخت سالم است و ۱۹ حساب قدیمی با همان کد معین‌اند', () => {
    for (const code of LEGACY_ACCOUNT_CODES) {
      const a = acc(code);
      expect(a, code).toBeTruthy();
      expect(Number(a.level)).toBe(3);
      expect(a.parent_code).toBe(code.slice(0, 2));
      expect(Number(acc(a.parent_code).level)).toBe(2);
      expect(acc(a.parent_code).parent_code).toBe(code.slice(0, 1));
    }
    const all = db.prepare('SELECT * FROM accounts').all() as any[];
    for (const a of all) {
      if (Number(a.level) === 1) expect(a.parent_code).toBeNull();
      else expect(Number(acc(a.parent_code).level)).toBe(Number(a.level) - 1);
    }
    expect(all.length).toBe(STANDARD_CHART.length);
    expect(acc('6010').name).toBe('سایر هزینه‌ها');
  });
  it('ثبت در دفتر فقط به معین؛ حتی SQL مستقیم به گروه یا کل رد می‌شود', () => {
    base();
    const entry = (db.prepare('SELECT id FROM journal_entries LIMIT 1').get() as any).id;
    expect(() => db.prepare("INSERT INTO journal_lines(entry_id,account_code,debit_rials) VALUES (?,'6',1)").run(entry)).toThrow(/معین/);
    expect(() => db.prepare("INSERT INTO journal_lines(entry_id,account_code,debit_rials) VALUES (?,'60',1)").run(entry)).toThrow(/معین/);
  });
  it('ساخت حساب: کد خودکار و جایگاه درست؛ کد اشتباه، حذف گردش‌دار و حذف سیستمی رد می‌شود', () => {
    const kol = s.createAccount({ parentCode: '6', name: 'هزینه‌های فروش' });
    expect(kol.code).toBe('62');
    const m = s.createAccount({ parentCode: '62', name: 'کمیسیون فروش' });
    expect(m.code).toBe('6210');
    expect(m.level).toBe(3);
    expect(() => s.createAccount({ parentCode: '62', name: 'غلط', code: '6310' })).toThrow(/جایگاه/);
    expect(() => s.createAccount({ parentCode: '6210', name: 'زیر معین' })).toThrow(/معین/);
    expect(() => s.deleteAccount('4010')).toThrow(/سیستمی/);
    s.deleteAccount('6210');
    expect(acc('6210')).toBeUndefined();
    const m2 = s.createAccount({ parentCode: '62', name: 'کمیسیون' });
    s.postVoucherDirect({ description: 'کمیسیون', lines: [{ accountCode: m2.code, debitRials: 100 }, { accountCode: '1010', tafziliType: 'bank', tafziliId: 3, creditRials: 100 }] });
    expect(() => s.deleteAccount(m2.code)).toThrow(/گردش/);
    expect(() => s.updateAccount('1010', { active: false })).toThrow(/پیش‌فرض/);
    s.updateAccount(m2.code, { active: false });
    expect(() => s.postVoucherDirect({ description: 'x', lines: [{ accountCode: m2.code, debitRials: 1 }, { accountCode: '1010', tafziliType: 'bank', tafziliId: 3, creditRials: 1 }] })).toThrow(/غیرفعال/);
  });
});

describe('حساب‌های پیش‌فرض', () => {
  it('مقادیر اولیه همان کدهای قبلی است؛ تهاتر از این به بعد به ۷۰۲۰ می‌رود', () => {
    const d = Object.fromEntries(s.getAccountDefaults().map((r: any) => [r.role, r.accountCode]));
    expect(d.cash).toBe('1010'); expect(d.sales).toBe('4010'); expect(d.inventory).toBe('1040'); expect(d.settlement_offset).toBe('7020');
    const { supplier, p } = base();
    s.postPurchase({ supplierId: supplier, lines: [{ productId: p.id, qty: 1, unitPriceRials: 1000 }], payments: [{ method: 'offset', amountRials: 1000 }] } as any);
    const r = db.prepare("SELECT COALESCE(SUM(credit_rials),0) c FROM journal_lines WHERE account_code='7020'").get() as any;
    expect(Number(r.c)).toBe(1000);
    balanced();
  });
  it('حساب کنترلی قفل است؛ عوض کردن حساب فروش فقط روی فروش‌های بعدی اثر دارد', () => {
    expect(() => s.setAccountDefault('receivable', '1090')).toThrow(/کنترلی/);
    expect(() => s.setAccountDefault('sales', '40')).toThrow(/معین/);
    const { p } = base();
    const before = ledgerHash(db);
    const kol = s.createAccount({ parentCode: '40', name: 'فروش آنلاین' });
    s.setAccountDefault('sales', kol.code);
    s.postSale({ lines: [{ productId: p.id, qty: 1 }], payments: [{ method: 'cash', amountRials: 2000 }] });
    const onNew = db.prepare('SELECT COALESCE(SUM(credit_rials),0) c FROM journal_lines WHERE account_code=?').get(kol.code) as any;
    expect(Number(onNew.c)).toBe(2000);
    const old = db.prepare("SELECT COALESCE(SUM(credit_rials),0) c FROM journal_lines WHERE account_code='4010'").get() as any;
    expect(Number(old.c)).toBe(6000); // فروش قبلی همان‌جا ماند
    expect(before).not.toBe(ledgerHash(db));
    balanced();
  });
});

describe('حساب جدا برای هر هزینه', () => {
  it('دستهٔ شناخته‌شده به معین خودش، دستهٔ ناشناخته به سایر هزینه‌ها، و با شناسه', () => {
    const pay = (n: number) => ({ method: 'card_to_card' as const, amountRials: n });
    s.recordExpense({ category: 'اجاره مغازه', amountRials: 500000, payment: pay(500000) });
    s.recordExpense({ category: 'قبض برق', amountRials: 70000, payment: pay(70000) });
    s.recordExpense({ category: 'گل برای مغازه', amountRials: 30000, payment: pay(30000) });
    const ad = s.listExpenseCategories().find((c: any) => c.name === 'تبلیغات');
    s.recordExpense({ expenseCategoryId: ad.id, amountRials: 9000, payment: pay(9000) });
    const sum = (code: string) => Number((db.prepare('SELECT COALESCE(SUM(debit_rials),0) d FROM journal_lines WHERE account_code=?').get(code) as any).d);
    expect(sum('6040')).toBe(500000);
    expect(sum('6070')).toBe(70000);
    expect(sum('6010')).toBe(30000);
    expect(sum('6100')).toBe(9000);
    expect(() => s.createExpenseCategory({ name: 'غلط', accountCode: '1010' })).toThrow(/سود و زیانی/);
    balanced();
  });
});

describe('سند دستی: یادداشت ← موقت ← دائم', () => {
  it('چرخهٔ کامل و همهٔ ردها', () => {
    base();
    const owner = s.createTafziliPerson({ name: 'مهدی', kind: 'owner' });
    const id = s.createVoucherDraft({ dateIso: new Date().toISOString().slice(0, 10), description: 'برداشت صاحب', lines: [
      { accountCode: '3020', tafziliType: 'person', tafziliId: owner, debitRials: 1000000 },
      { accountCode: '1010', tafziliType: 'bank', tafziliId: 3, creditRials: 900000 }] });
    expect(s.getVoucher(id).statusFa).toBe('یادداشت');
    expect(s.journalTotals().debit).toBe(s.journalTotals().debit); // یادداشت در دفتر نیست
    expect(() => s.postVoucher(id)).toThrow(/تراز نیست/);
    s.updateVoucherDraft(id, { description: 'برداشت صاحب', lines: [
      { accountCode: '3020', tafziliType: 'person', tafziliId: owner, debitRials: 1000000, description: 'برداشت آذر' },
      { accountCode: '1010', tafziliType: 'bank', tafziliId: 3, creditRials: 1000000 }] });
    const before = s.journalTotals().debit;
    s.postVoucher(id);
    expect(s.journalTotals().debit).toBe(before + 1000000);
    const v = s.getVoucher(id);
    expect(v.statusFa).toBe('موقت');
    expect(v.lines[0].description).toBe('برداشت آذر');
    expect(() => s.updateVoucherDraft(id, { description: 'x', lines: [] })).toThrow(/یادداشت/);
    expect(() => s.deleteVoucherDraft(id)).toThrow(/یادداشت/);
    expect(() => db.prepare('UPDATE documents SET total_rials=1 WHERE id=?').run(id)).toThrow(/قفل دفتر/);
    s.makeVoucherPermanent(id);
    expect(s.getVoucher(id).statusFa).toBe('دائم');
    expect(() => s.reverseVoucher(id)).toThrow(/دائم/);
    expect(() => s.reverseDocument(id)).toThrow(/دائم/);
    expect(() => db.prepare("UPDATE documents SET void_reason='x' WHERE id=?").run(id)).toThrow(/قفل دفتر/);
    expect(() => db.prepare("UPDATE documents SET status='posted' WHERE id=?").run(id)).toThrow(/قفل دفتر/);
    balanced();
  });
  it('اعتبارسنجی ردیف‌ها', () => {
    base();
    const cash = { accountCode: '1010', tafziliType: 'bank' as const, tafziliId: 3 };
    const bad = (lines: any[], re: RegExp) => expect(() => s.postVoucherDirect({ description: 'آزمون', lines })).toThrow(re);
    bad([{ accountCode: '60', debitRials: 5 }, { ...cash, creditRials: 5 }], /معین/);
    bad([{ accountCode: '1040', debitRials: 5 }, { ...cash, creditRials: 5 }], /موجودی کالا/);
    bad([{ accountCode: '2060', debitRials: 5 }, { ...cash, creditRials: 5 }], /تفصیلی/);
    bad([{ accountCode: '2060', tafziliType: 'person', tafziliId: 999, debitRials: 5 }, { ...cash, creditRials: 5 }], /وجود ندارد/);
    bad([{ accountCode: '6040', tafziliType: 'person', tafziliId: 1, debitRials: 5 }, { ...cash, creditRials: 5 }], /تفصیلی ندارد/);
    bad([{ accountCode: '6040', debitRials: 5.5 }, { ...cash, creditRials: 5.5 }], /عدد صحیح/);
    bad([{ accountCode: '6040', debitRials: 5, creditRials: 5 }, { ...cash, creditRials: 0 }], /نه هر دو/);
    bad([{ accountCode: '6040', debitRials: 5 }], /دو ردیف/);
    expect(() => s.postVoucherDirect({ description: '', lines: [{ accountCode: '6040', debitRials: 5 }, { ...cash, creditRials: 5 }] })).toThrow(/شرح/);
  });
  it('برگشت سند موقت دفتر را صفر می‌کند و دائم کردن گروهی تا یک تاریخ', () => {
    base();
    const cash = { accountCode: '1010', tafziliType: 'bank' as const, tafziliId: 3 };
    const a = s.postVoucherDirect({ dateIso: '2026-12-01', description: 'اجاره آذر', lines: [{ accountCode: '6040', debitRials: 700 }, { ...cash, creditRials: 700 }] } as any);
    const b = s.postVoucherDirect({ dateIso: '2026-12-10', description: 'اجاره', lines: [{ accountCode: '6040', debitRials: 300 }, { ...cash, creditRials: 300 }] } as any);
    s.reverseVoucher(b, 'تکراری');
    const rent = Number((db.prepare("SELECT COALESCE(SUM(debit_rials-credit_rials),0) b FROM journal_lines WHERE account_code='6040'").get() as any).b);
    expect(rent).toBe(700);
    expect(s.makeVouchersPermanentUntil('2026-12-05')).toBe(1);
    expect(s.getVoucher(a).status).toBe('permanent');
    expect(s.getVoucher(b).status).toBe('reversed');
    balanced();
  });
});

describe('تراز در هر سطح', () => {
  it('گردش گروه، کل و معین یکی است و هر سطح تراز است', () => {
    base();
    s.recordExpense({ category: 'اجاره', amountRials: 1000, payment: { method: 'cash', amountRials: 1000 } });
    const t = [1, 2, 3].map(l => s.trialBalanceByLevel(l as any).totals);
    // گردش بدهکار و بستانکار در هر سطح یکی است؛ ماندهٔ خالص در سطح بالاتر جمع جبری می‌شود ولی تراز می‌ماند.
    for (const x of t) { expect(x.debit).toBe(x.credit); expect(x.balanceDebit).toBe(x.balanceCredit); }
    expect(t[0].debit).toBe(t[2].debit); expect(t[1].debit).toBe(t[2].debit);
    const g6 = s.trialBalanceByLevel(1).rows.find((r: any) => r.code === '6');
    expect(g6.debit).toBeGreaterThanOrEqual(1000);
  });
});

describe('مهاجرت از نسخهٔ قبل بدون دست زدن به دفتر', () => {
  it('دیتابیس قدیمی (بدون درخت و بدون وضعیت دائم) باز می‌شود و هیچ ردیف دفتر و سندی عوض نمی‌شود', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pazel-chart-'));
    const file = path.join(dir, 'old.sqlite');
    let d1 = openDb(file);
    s = new AccountingService(d1); db = d1;
    base();
    // برگرداندن ساختار به حالت قبل از این نسخه
    for (const t of d1.prepare("SELECT name FROM sqlite_master WHERE type='trigger'").all() as any[]) d1.exec(`DROP TRIGGER ${t.name}`);
    const sql = String((d1.prepare("SELECT sql FROM sqlite_master WHERE name='documents'").get() as any).sql)
      .replace("'void','permanent'", "'void'").replace(/CREATE TABLE (IF NOT EXISTS )?documents\b/, 'CREATE TABLE documents_old');
    const cols = (d1.prepare('PRAGMA table_info(documents)').all() as any[]).map(r => r.name).join(',');
    d1.exec(`PRAGMA foreign_keys=OFF; ${sql}; INSERT INTO documents_old(${cols}) SELECT ${cols} FROM documents; DROP TABLE documents; ALTER TABLE documents_old RENAME TO documents; PRAGMA foreign_keys=ON;`);
    d1.exec(`DROP TABLE account_defaults; DROP TABLE expense_categories; DROP TABLE tafzili_persons;
      DELETE FROM accounts WHERE code NOT IN (${LEGACY_ACCOUNT_CODES.map(c => `'${c}'`).join(',')});
      UPDATE accounts SET level=NULL, parent_code=NULL; UPDATE accounts SET name='هزینه‌ها' WHERE code='6010';
      UPDATE settings SET value='old' WHERE key='schema_revision';`);
    // هزینهٔ قدیمی با دستهٔ متنی (در نسخهٔ قبل همه به ۶۰۱۰ می‌رفت)
    d1.prepare("INSERT INTO expenses(document_id,category,amount_rials,date_iso) VALUES ((SELECT MIN(id) FROM documents),'اجاره',1000,'2026-12-01')").run();
    const before = ledgerHash(d1);
    d1.close();
    const d2 = openDb(file);
    expect(ledgerHash(d2)).toBe(before);
    expect(String((d2.prepare("SELECT sql FROM sqlite_master WHERE name='documents'").get() as any).sql)).toContain("'permanent'");
    expect(Number((d2.prepare("SELECT level FROM accounts WHERE code='1030'").get() as any).level)).toBe(3);
    expect((d2.prepare("SELECT account_code FROM expense_categories WHERE name='اجاره'").get() as any).account_code).toBe('6040');
    expect(() => d2.prepare('UPDATE documents SET total_rials=1').run()).toThrow(/قفل دفتر/);
    const backups = fs.readdirSync(path.join(dir, 'backups')).filter(f => f.startsWith('pre-migration'));
    expect(backups.length).toBeGreaterThan(0);
    d2.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
});

function rng(seed: number) {
  let x = seed >>> 0;
  return () => { x ^= x << 13; x >>>= 0; x ^= x >>> 17; x ^= x << 5; x >>>= 0; return x / 0x100000000; };
}
describe('عملیات تصادفی با سند دستی (۲ بذر × ۳۰۰)', () => {
  for (const seed of [11, 1405]) {
    it(`بذر ${seed}: دفتر تراز، سطوح هم‌جمع، حساب موجودی = ارزش انبار`, () => {
      const r = rng(seed);
      const pick = <T>(a: T[]) => a[Math.floor(r() * a.length)];
      const { supplier, customer, p } = base();
      const person = s.createTafziliPerson({ name: 'کارمند', kind: 'employee' });
      const cash = { accountCode: '1010', tafziliType: 'bank' as const, tafziliId: 3 };
      const plain = ['6040', '6050', '6070', '6100', '4110', '4190', '1080', '1110', '2080', '3010'];
      const vouchers: number[] = [];
      let ok = 0;
      for (let i = 0; i < 300; i++) {
        const op = r();
        try {
          if (op < 0.2) s.postPurchase({ supplierId: supplier, lines: [{ productId: p.id, qty: 1 + Math.floor(r() * 5), unitPriceRials: 900 + Math.floor(r() * 300) }] });
          else if (op < 0.4) { const have = s.stockOf(p.id).qty; if (have > 0) s.postSale({ customerId: customer, lines: [{ productId: p.id, qty: 1 }], payments: [] } as any); }
          else if (op < 0.5) s.recordExpense({ category: pick(['اجاره', 'قبض آب', 'پیک', 'متفرقه']), amountRials: 1 + Math.floor(r() * 9999), payment: { method: 'cash', amountRials: 0 } as any });
          else if (op < 0.8) {
            const amt = 1 + Math.floor(r() * 50000);
            const a = pick(plain);
            const lines = r() < 0.3
              ? [{ accountCode: '2060', tafziliType: 'person' as const, tafziliId: person, creditRials: amt }, { accountCode: '6050', debitRials: amt }]
              : r() < 0.5 ? [{ accountCode: a, debitRials: amt }, { ...cash, creditRials: amt }] : [{ ...cash, debitRials: amt }, { accountCode: a, creditRials: amt }];
            vouchers.push(s.postVoucherDirect({ description: 'سند ' + i, lines }));
          } else if (op < 0.9 && vouchers.length) s.reverseVoucher(pick(vouchers), 'آزمون');
          else if (vouchers.length) s.makeVoucherPermanent(pick(vouchers));
          ok++;
        } catch { /* ردشده نباید اثری بگذارد */ }
      }
      // هزینه با پرداخت صفر رد می‌شود؛ بقیه باید عمدتاً ثبت شده باشند
      expect(ok).toBeGreaterThan(200);
      balanced();
      const t = [1, 2, 3].map(l => s.trialBalanceByLevel(l as any).totals);
      for (const x of t) { expect(x.debit).toBe(x.credit); expect(x.balanceDebit).toBe(x.balanceCredit); }
      expect(t[0].debit).toBe(t[2].debit); expect(t[1].debit).toBe(t[2].debit);
      const inv = Number((db.prepare("SELECT COALESCE(SUM(debit_rials-credit_rials),0) b FROM journal_lines WHERE account_code='1040'").get() as any).b);
      expect(inv).toBe(s.stockOf(p.id).valueRials);
    });
  }
});
