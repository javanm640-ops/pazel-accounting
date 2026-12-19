import { describe, it, expect, beforeEach } from 'vitest';
import { openDb } from '../src/main/db';
import { AccountingService } from '../src/main/service';

let db: ReturnType<typeof openDb>;
let s: AccountingService;
beforeEach(() => { db = openDb(':memory:'); s = new AccountingService(db); (s as any).db.prepare("INSERT INTO bank_accounts(id,name,kind) VALUES (1,'بانک تست','bank')").run(); });

const D = '2026-12-22'; // ۱ دی ۱۴۰۵
const bal = (code: string) => Number((db.prepare('SELECT COALESCE(SUM(debit_rials-credit_rials),0) b FROM journal_lines WHERE account_code=?').get(code) as any).b);
const allZero = () => Number((db.prepare('SELECT COUNT(*) n FROM (SELECT account_code, tafzili_type, tafzili_id, SUM(debit_rials-credit_rials) b FROM journal_lines GROUP BY 1,2,3 HAVING b<>0)').get() as any).n);

function fill() {
  const A = s.createCustomer({ name: 'مشتری الف' }), B = s.createCustomer({ name: 'مشتری ب' });
  const S = s.createSupplier({ name: 'تأمین الف' }), S2 = s.createSupplier({ name: 'تأمین ب' });
  const P = s.createProduct({ category: 'عمومی', name: 'عسل', barcode: '1', unit: 'count', storePriceRials: 200000, sitePriceRials: 220000 });
  s.setOpeningDate(D);
  s.saveOpeningLine({ section: 'money', refId: 3, amountRials: 5_000_000 });
  s.saveOpeningLine({ section: 'money', refId: 1, amountRials: 20_000_000 });
  s.saveOpeningLine({ section: 'customer', refId: A, amountRials: 3_000_000 });
  s.saveOpeningLine({ section: 'customer', refId: B, amountRials: -500_000 });
  s.saveOpeningLine({ section: 'supplier', refId: S, amountRials: 4_000_000 });
  s.saveOpeningLine({ section: 'supplier', refId: S2, amountRials: -200_000 });
  s.saveOpeningLine({ section: 'cheque_in', refId: A, amountRials: 1_000_000, cheque: { chequeNumber: 'CH1', dueDateIso: '2027-01-10' } });
  s.saveOpeningLine({ section: 'cheque_out', refId: S, amountRials: 2_000_000, cheque: { chequeNumber: 'P1', dueDateIso: '2027-01-15', bankAccountId: 1 } });
  s.saveOpeningLine({ section: 'stock', refId: P.id, qty: 100, amountRials: 10_000_000 });
  s.saveOpeningLine({ section: 'other', accountCode: '1110', amountRials: 8_000_000, note: 'اثاثه' });
  s.saveOpeningLine({ section: 'other', accountCode: '2110', amountRials: -5_000_000, note: 'وام بلندمدت' });
  return { A, B, S, S2, P };
}

describe('ماندهٔ افتتاحیه', () => {
  it('پیش‌نمایش، ثبت، و اعداد درست در همهٔ بخش‌ها', () => {
    const { A, B, S, P } = fill();
    const pv = s.previewOpening();
    expect(pv.ok).toBe(true);
    expect(pv.capital).toBe(47_200_000 - 11_500_000);
    expect(pv.totalAssets - pv.totalLiabilities).toBe(pv.capital);
    const r = s.postOpening();
    expect(r.chequeIds.length).toBe(2);
    const t = s.journalTotals(); expect(t.debit).toBe(t.credit);
    expect(-bal('3010')).toBe(35_700_000);
    expect(bal('1040')).toBe(10_000_000);
    expect(s.stockOf(P.id)).toMatchObject({ qty: 100, valueRials: 10_000_000 });
    expect(bal('1060')).toBe(1_000_000);
    expect(-bal('2020')).toBe(2_000_000);
    expect(s.tafziliLedger({ tafziliType: 'customer', tafziliId: A }).closing).toBe(4_000_000);
    expect(s.tafziliLedger({ tafziliType: 'customer', tafziliId: B }).closing).toBe(-500_000);
    expect(s.tafziliLedger({ tafziliType: 'supplier', tafziliId: S }).closing).toBe(-6_000_000);
    const bs = s.balanceSheet({ asOfIso: D });
    expect(bs.balanced).toBe(true);
    expect(bs.totalAssets).toBe(pv.totalAssets);
    expect((db.prepare("SELECT COUNT(*) n FROM cheques WHERE status IN ('received','issued')").get() as any).n).toBe(2);
    // ثبت دوم و ویرایش بعد از ثبت رد می‌شود
    expect(() => s.postOpening()).toThrow(/قبلاً/);
    expect(() => s.saveOpeningLine({ section: 'money', refId: 3, amountRials: 1 })).toThrow(/برگشت/);
    expect(s.getOpeningDraft().posted.documentId).toBe(r.documentId);
  });
  it('برگشت کامل، اصلاح پیش‌نویس و ثبت دوباره با همان شمارهٔ چک', () => {
    const { P } = fill();
    s.postOpening();
    expect(() => s.reverseOpening('')).toThrow(/دلیل/);
    s.reverseOpening('عدد صندوق اشتباه بود');
    expect(allZero()).toBe(0);
    expect(s.stockOf(P.id).qty).toBe(0);
    expect((db.prepare("SELECT COUNT(*) n FROM cheques WHERE status='cancelled'").get() as any).n).toBe(2);
    const cash = s.getOpeningDraft().lines.find((l: any) => l.section === 'money' && l.refId === 3);
    s.saveOpeningLine({ id: cash.id, section: 'money', refId: 3, amountRials: 6_000_000 });
    s.postOpening();
    expect(-bal('3010')).toBe(36_700_000);
    const t = s.journalTotals(); expect(t.debit).toBe(t.credit);
  });
  it('چک عملیات‌خورده مانع برگشت است؛ ماه قفل و کالای با حرکت قبلی مانع ثبت', () => {
    const { P } = fill();
    // کالای دیگری که قبل از تاریخ شروع حرکت دارد
    const Q = s.createProduct({ category: 'عمومی', name: 'روغن', barcode: '2', unit: 'count', storePriceRials: 1000, sitePriceRials: 1000 });
    const sup = s.createSupplier({ name: 'ت' });
    s.postPurchase({ supplierId: sup, dateIso: '2026-12-01', lines: [{ productId: Q.id, qty: 1, unitPriceRials: 500 }] });
    const q = s.saveOpeningLine({ section: 'stock', refId: Q.id, qty: 5, amountRials: 2500 });
    expect(s.previewOpening().errors.join()).toMatch(/حرکت انبار/);
    expect(() => s.postOpening()).toThrow(/حرکت انبار/);
    s.removeOpeningLine(q);
    expect(s.previewOpening().warnings.join()).toMatch(/قبل از تاریخ شروع/);
    const r = s.postOpening();
    const chIn = db.prepare("SELECT id FROM cheques WHERE status='received'").get() as any;
    s.depositCheque(chIn.id, 1, '2026-12-23');
    expect((db.prepare('SELECT status FROM cheques WHERE id=?').get(chIn.id) as any).status).toBe('deposited');
    expect(() => s.reverseOpening('x')).toThrow(/عملیات/);
    expect(r.documentId).toBeTruthy();
    expect(s.stockOf(P.id).qty).toBe(100);
  });
  it('اعتبارسنجی ردیف‌ها', () => {
    s.setOpeningDate(D);
    expect(() => s.saveOpeningLine({ section: 'other', accountCode: '1010', amountRials: 1 })).toThrow(/بخش خودش/);
    expect(() => s.saveOpeningLine({ section: 'other', accountCode: '6040', amountRials: 1 })).toThrow(/ترازنامه‌ای/);
    expect(() => s.saveOpeningLine({ section: 'stock', refId: 999, qty: 1, amountRials: 1 })).toThrow(/پیدا نشد/);
    expect(() => s.saveOpeningLine({ section: 'money', refId: 3, amountRials: 1.5 })).toThrow(/صحیح/);
    expect(() => s.saveOpeningLine({ section: 'cheque_out', refId: s.createSupplier({ name: 'x' }), amountRials: 10, cheque: { chequeNumber: '1', dueDateIso: '2027-01-01', bankAccountId: 3 } })).toThrow(/بانکی/);
    expect(s.previewOpening().errors.join()).toMatch(/خالی/);
  });
  it('خطای وسط ثبت (چک تکراری) همه‌چیز را برمی‌گرداند — همه یا هیچ', () => {
    const { S } = fill();
    s.saveOpeningLine({ section: 'cheque_out', refId: S, amountRials: 10, cheque: { chequeNumber: 'P1', dueDateIso: '2027-02-01', bankAccountId: 1 } });
    expect(() => s.postOpening()).toThrow();
    expect((db.prepare("SELECT COUNT(*) n FROM documents WHERE doc_type IN ('opening_balance','cheque_issue','cheque_receive')").get() as any).n).toBe(0);
    expect((db.prepare('SELECT COUNT(*) n FROM journal_lines').get() as any).n).toBe(0);
    expect((db.prepare('SELECT COUNT(*) n FROM cheques').get() as any).n).toBe(0);
    expect(s.getOpeningDraft().posted).toBe(null);
  });
});
