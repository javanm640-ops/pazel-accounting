import { describe, it, expect, beforeEach } from 'vitest';
import { openDb } from '../src/main/db';
import { AccountingService } from '../src/main/service';

let db: ReturnType<typeof openDb>;
let s: AccountingService;
beforeEach(() => { db = openDb(':memory:'); s = new AccountingService(db); (s as any).db.prepare("INSERT INTO bank_accounts(id,name,kind) VALUES (1,'بانک تست','bank')").run(); });
const bal = (code: string) => Number((db.prepare('SELECT COALESCE(SUM(debit_rials-credit_rials),0) b FROM journal_lines WHERE account_code=?').get(code) as any).b);
const yearId = (jy: number) => (db.prepare('SELECT id FROM fiscal_years WHERE jy=?').get(jy) as any)?.id;
const balanced = () => { const t = s.journalTotals(); expect(t.debit).toBe(t.credit); };
const rent = (amount: number) => [
  { accountCode: '6040', debitRials: amount }, { accountCode: '1020', tafziliType: 'bank', tafziliId: 1, creditRials: amount }];

describe('سند دوره‌ای', () => {
  it('نوبت‌های سررسیدشده دقیقاً یک بار، با تاریخ خودشان؛ ویرایش فقط آینده', () => {
    const t = s.saveRecurring({ name: 'اجاره', description: 'اجارهٔ مغازه', lines: rent(10_000_000), dayOfMonth: 5, startIso: '2026-03-21' });
    expect(s.runScheduledAccounting('2026-06-30')).toMatchObject({ posted: 4, missed: 0, failed: 0 });
    expect(s.runScheduledAccounting('2026-06-30').posted).toBe(0);
    const runs = s.recurringRuns(t);
    expect(runs.map((r: any) => r.dueIso).sort()).toEqual(['2026-03-25', '2026-04-25', '2026-05-26', '2026-06-26']);
    expect(bal('6040')).toBe(40_000_000);
    s.saveRecurring({ id: t, name: 'اجاره', description: 'اجارهٔ مغازه', lines: rent(12_000_000), dayOfMonth: 5, startIso: '2026-03-21' });
    s.runScheduledAccounting('2026-07-31');
    expect(bal('6040')).toBe(52_000_000);
    expect(s.listRecurring()[0]).toMatchObject({ nextDueIso: '2026-08-27', totalRials: 12_000_000 });
    s.setRecurringActive(t, false);
    expect(s.runScheduledAccounting('2026-12-31').posted).toBe(0);
    balanced();
  });
  it('آخر ماه، حالت یادداشت، ماه قفل → جامانده و ثبت بعدی', () => {
    const last = s.saveRecurring({ name: 'حقوق', description: 'حقوق ماه', lines: rent(5000), dayOfMonth: 0, startIso: '2027-02-01', mode: 'draft' });
    s.runScheduledAccounting('2027-03-25');
    // ۳۰ بهمن ۱۴۰۵ = ۲۰۲۷-۰۲-۱۹ و ۲۹ اسفند ۱۴۰۵ = ۲۰۲۷-۰۳-۲۰
    expect(s.recurringRuns(last).map((r: any) => [r.dueIso, r.status]).sort()).toEqual([['2027-02-19', 'drafted'], ['2027-03-20', 'drafted']]);
    expect((db.prepare("SELECT COUNT(*) n FROM documents WHERE doc_type='voucher' AND status='draft'").get() as any).n).toBe(2);
    expect(() => s.saveRecurring({ name: 'بد', description: 'x', lines: [{ accountCode: '6040', debitRials: 1 }, { accountCode: '1020', tafziliType: 'bank', tafziliId: 1, creditRials: 2 }], dayOfMonth: 1, startIso: '2026-03-21' })).toThrow(/تراز/);
    // ماه قفل
    const t = s.saveRecurring({ name: 'بیمه', description: 'بیمه', lines: rent(700), dayOfMonth: 10, startIso: '2026-03-21' });
    s.postVoucherDirect({ dateIso: '2026-03-22', description: 'آغاز', lines: [{ accountCode: '1020', tafziliType: 'bank', tafziliId: 1, debitRials: 1 }, { accountCode: '3010', creditRials: 1 }] });
    s.lockPeriod(yearId(1405), 1); // خود قفل نوبت فروردین را قبلش می‌زند
    expect(s.recurringRuns(t).find((r: any) => r.dueIso === '2026-03-30').status).toBe('posted');
    db.prepare("DELETE FROM recurring_runs").run();
    db.prepare("UPDATE recurring_templates SET active=0 WHERE id<>?").run(t);
    const before = bal('6040');
    s.runScheduledAccounting('2026-04-20');
    const runs = s.recurringRuns(t);
    expect(runs.find((r: any) => r.dueIso === '2026-03-30').status).toBe('missed');
    expect(runs.find((r: any) => r.dueIso === '2026-04-30')).toBeUndefined();
    const missed = runs.find((r: any) => r.status === 'missed');
    s.postMissedRecurring(missed.id, '2026-04-25');
    expect(s.recurringRuns(t).find((r: any) => r.id === missed.id).status).toBe('posted');
    expect(bal('6040') - before).toBe(700);
    expect(() => s.postMissedRecurring(missed.id, '2026-04-25')).toThrow();
  });
});

describe('دارایی ثابت', () => {
  it('خط مستقیم: جمع دقیق، برنامه، تطبیق با دفتر', () => {
    const a = s.registerAsset({ name: 'یخچال', accountCode: '1110', acquiredIso: '2026-04-01', costRials: 1_000_001, lifeMonths: 7, payment: { kind: 'bank', bankAccountId: 1 } });
    expect(bal('1110')).toBe(1_000_001);
    s.runScheduledAccounting('2027-06-30');
    expect(-bal('1190')).toBe(1_000_001);
    expect(bal('6130')).toBe(1_000_001);
    const sch = s.depreciationSchedule(a);
    expect(sch.length).toBe(7);
    expect(sch[0]).toMatchObject({ jy: 1405, jm: 1 }); // ۱۲ فروردین ≤ ۱۵ → از همان ماه
    expect(sch[6].bookValueRials).toBe(0);
    const reg = s.assetRegister('2027-06-30');
    expect(reg).toMatchObject({ totalCost: 1_000_001, totalAccumulated: 1_000_001, costDifference: 0, accumulatedDifference: 0 });
    expect(s.runScheduledAccounting('2027-12-30').depreciationDocs).toBe(0);
    balanced();
  });
  it('نزولی هیچ‌وقت از ارزش اسقاط پایین‌تر نمی‌رود؛ خرید نیمهٔ دوم ماه از ماه بعد', () => {
    const sup = s.createSupplier({ name: 'فروشندهٔ خودرو' });
    const a = s.registerAsset({ name: 'وانت', accountCode: '1120', acquiredIso: '2026-04-10', costRials: 10_000_000, salvageRials: 1_000_000, method: 'declining', rateBp: 2500, payment: { kind: 'supplier', supplierId: sup } });
    expect(-bal('2010')).toBe(10_000_000);
    s.runScheduledAccounting('2040-03-01');
    const sch = s.depreciationSchedule(a);
    expect(sch[0]).toMatchObject({ jy: 1405, jm: 2 }); // ۲۱ فروردین > ۱۵
    expect(-bal('1190')).toBeLessThanOrEqual(9_000_000);
    expect(sch.every((r: any) => r.bookValueRials >= 1_000_000)).toBe(true);
  });
  it('فروش: استهلاک تا ماه قبل، سود فروش، حساب‌ها صفر', () => {
    const a = s.registerAsset({ name: 'لپ‌تاپ', accountCode: '1110', acquiredIso: '2026-04-01', costRials: 1_200_000, lifeMonths: 12, payment: { kind: 'bank', bankAccountId: 1 } });
    const r = s.disposeAsset(a, { dateIso: '2026-07-10', saleRials: 1_000_000, bankAccountId: 1 });
    expect(r).toMatchObject({ accumulated: 300_000, bookValue: 900_000, result: 100_000 });
    expect(bal('1110')).toBe(0);
    expect(bal('1190')).toBe(0);
    expect(-bal('4120')).toBe(100_000);
    expect(() => s.disposeAsset(a, { dateIso: '2026-07-11' })).toThrow(/قبلاً/);
    expect(s.runScheduledAccounting('2027-01-01').depreciationDocs).toBe(0);
    balanced();
    // کنارگذاشتن بدون فروش = زیان به اندازهٔ ارزش دفتری
    const b = s.registerAsset({ name: 'قفسه', accountCode: '1110', acquiredIso: '2026-04-01', costRials: 600_000, lifeMonths: 6, payment: { kind: 'bank', bankAccountId: 1 } });
    expect(s.disposeAsset(b, { dateIso: '2026-05-01' }).result).toBe(-500_000);
    balanced();
  });
  it('قفل ماه اول استهلاک همان ماه را می‌زند؛ دارایی افتتاحیه با افتتاحیه هم‌خوان', () => {
    s.setOpeningDate('2026-03-21');
    s.saveOpeningLine({ section: 'other', accountCode: '1110', amountRials: 1_200_000, note: 'میز' });
    s.saveOpeningLine({ section: 'other', accountCode: '1190', amountRials: -300_000, note: 'استهلاک قبلی میز' });
    s.postOpening();
    const a = s.registerAsset({ name: 'میز', accountCode: '1110', acquiredIso: '2024-03-20', costRials: 1_200_000, lifeMonths: 9,
      payment: { kind: 'opening', openingAccumRials: 300_000 } });
    s.lockPeriod(yearId(1405), 1);
    expect(s.depreciationSchedule(a)[0]).toMatchObject({ posted: true, amountRials: 100_000 });
    s.runScheduledAccounting('2026-12-31');
    const reg = s.assetRegister('2026-12-31');
    expect(reg.rows[0].bookValueRials).toBe(0);
    expect(reg.costDifference).toBe(0);
    expect(reg.accumulatedDifference).toBe(0);
    expect(() => s.registerAsset({ name: 'x', accountCode: '1190', acquiredIso: '2026-04-01', costRials: 1, lifeMonths: 1, payment: { kind: 'bank', bankAccountId: 1 } })).toThrow(/ثابت/);
    expect(() => s.registerAsset({ name: 'x', accountCode: '1110', acquiredIso: '2026-04-01', costRials: 10, payment: { kind: 'bank', bankAccountId: 1 } })).toThrow(/عمر/);
  });
});
