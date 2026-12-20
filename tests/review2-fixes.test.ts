import { describe, it, expect, beforeEach } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { openDb } from '../src/main/db';
import { AccountingService } from '../src/main/service';

// بررسی دوم هارک (۲۹ آذر ۱۴۰۵): هر بند یک خطای واقعی بود که با آزمایش ثابت شد.
let s: any; let bank: number; let sup: number; let cus: number; let cus2: number; let pid: number;
const bal = (role: string, tt?: string, ti?: number) => Number(s.one(`SELECT COALESCE(SUM(debit_rials-credit_rials),0) b FROM journal_lines
  WHERE account_code=? ${tt ? 'AND tafzili_type=? AND tafzili_id=?' : ''}`, s.acc(role), ...(tt ? [tt, ti] : [])).b);
beforeEach(() => {
  s = new AccountingService(openDb(':memory:'));
  bank = s.createBankAccount({ name: 'ملت', kind: 'bank' });
  sup = s.createSupplier({ name: 'تأمین‌کننده' }); cus = s.createCustomer({ name: 'مشتری' }); cus2 = s.createCustomer({ name: 'مشتری ۲' });
  pid = s.createProduct({ category: 'عمومی', name: 'عسل', barcode: '901', unit: 'count', storePriceRials: 2000, sitePriceRials: 2000 }).id;
});

describe('۱. برگشت سندی که چک دارد', () => {
  it('reversing a purchase paid by an untouched cheque cancels the cheque; it can no longer be paid', () => {
    const pur = s.postPurchase({ supplierId: sup, lines: [{ productId: pid, qty: 10, unitPriceRials: 1000 }],
      cheques: [{ bankAccountId: bank, chequeNumber: '111', dueDateIso: '2027-01-30', amountRials: 10000 }] });
    s.reverseDocument(pur, 'اشتباه');
    const ch = s.one('SELECT * FROM cheques');
    expect(ch.status).toBe('cancelled');
    expect(() => s.payCheque(ch.id)).toThrow();
    expect(bal('cheques_payable')).toBe(0);
    expect(bal('bank')).toBe(0);
    expect(s.all('SELECT * FROM cheque_events WHERE cheque_id=? AND to_status=?', ch.id, 'cancelled')).toHaveLength(1);
  });
  it('a purchase whose cheque was already paid cannot be reversed until the cheque is settled', () => {
    const pur = s.postPurchase({ supplierId: sup, lines: [{ productId: pid, qty: 10, unitPriceRials: 1000 }],
      cheques: [{ bankAccountId: bank, chequeNumber: '112', dueDateIso: '2027-01-30', amountRials: 10000 }] });
    s.payCheque(s.one('SELECT id FROM cheques').id);
    expect(() => s.reverseDocument(pur, 'اشتباه')).toThrow(/تکلیف چک/);
    expect(s.documentDetail(pur).status).toBe('posted');
  });
  it('a cheque operation document is not reversed directly', () => {
    s.postPurchase({ supplierId: sup, lines: [{ productId: pid, qty: 10, unitPriceRials: 1000 }],
      cheques: [{ bankAccountId: bank, chequeNumber: '113', dueDateIso: '2027-01-30', amountRials: 10000 }] });
    const chId = s.one('SELECT id FROM cheques').id; s.payCheque(chId);
    const payDoc = s.one("SELECT id FROM documents WHERE doc_type='cheque_payment'").id;
    expect(() => s.reverseDocument(payDoc, 'x')).toThrow(/صفحهٔ چک‌ها/);
    expect(s.one('SELECT status FROM cheques WHERE id=?', chId).status).toBe('paid');
  });
});

describe('۲. پس دادن پول در مرجوعی', () => {
  it('unpaid credit sale: no cash refund, the return only reduces what the customer owes', () => {
    s.postPurchase({ supplierId: sup, lines: [{ productId: pid, qty: 10, unitPriceRials: 1000 }] });
    const sale = s.postSale({ customerId: cus, lines: [{ productId: pid, qty: 5 }] });
    const cash0 = bal('cash');
    expect(() => s.postSalesReturn({ originalDocumentId: sale, lines: [{ productId: pid, qty: 5 }], payments: [{ method: 'cash', amountRials: 10000 }] })).toThrow(/پولی پرداخت نشده/);
    expect(bal('cash')).toBe(cash0);
    s.postSalesReturn({ originalDocumentId: sale, lines: [{ productId: pid, qty: 5 }] });
    expect(bal('receivable', 'customer', cus)).toBe(0);
  });
  it('partly paid sale: refund is capped at what was paid beyond what is still owed', () => {
    s.postPurchase({ supplierId: sup, lines: [{ productId: pid, qty: 10, unitPriceRials: 1000 }] });
    const sale = s.postSale({ customerId: cus, lines: [{ productId: pid, qty: 5 }], payments: [{ method: 'cash', amountRials: 6000 }] });
    // ۲ تا برمی‌گردد (۴۰۰۰): بعدش ۶۰۰۰ بدهی دارد و ۶۰۰۰ داده؛ پس پولی پس داده نمی‌شود.
    expect(() => s.postSalesReturn({ originalDocumentId: sale, lines: [{ productId: pid, qty: 2 }], payments: [{ method: 'cash', amountRials: 1 }] })).toThrow();
    // همهٔ ۵ تا برمی‌گردد: ۶۰۰۰ پرداخت کرده و بدهی صفر می‌شود؛ حداکثر ۶۰۰۰ پس داده می‌شود.
    expect(() => s.postSalesReturn({ originalDocumentId: sale, lines: [{ productId: pid, qty: 5 }], payments: [{ method: 'cash', amountRials: 6001 }] })).toThrow(/6000/);
    s.postSalesReturn({ originalDocumentId: sale, lines: [{ productId: pid, qty: 5 }], payments: [{ method: 'cash', amountRials: 6000 }] });
    expect(bal('receivable', 'customer', cus)).toBe(0);
  });
  it('fully paid walk-in sale still refunds normally, and a second return cannot refund twice', () => {
    s.postPurchase({ supplierId: sup, lines: [{ productId: pid, qty: 10, unitPriceRials: 1000 }] });
    const sale = s.postSale({ lines: [{ productId: pid, qty: 5 }], payments: [{ method: 'cash', amountRials: 10000 }] });
    s.postSalesReturn({ originalDocumentId: sale, lines: [{ productId: pid, qty: 2 }], payments: [{ method: 'cash', amountRials: 4000 }] });
    s.postSalesReturn({ originalDocumentId: sale, lines: [{ productId: pid, qty: 3 }], payments: [{ method: 'cash', amountRials: 6000 }] });
    expect(bal('cash')).toBe(0);
  });
  it('purchase return: supplier cash refund capped by what we paid', () => {
    const pur = s.postPurchase({ supplierId: sup, lines: [{ productId: pid, qty: 10, unitPriceRials: 1000 }] });
    expect(() => s.postPurchaseReturn({ originalDocumentId: pur, lines: [{ productId: pid, qty: 2 }], payments: [{ method: 'cash', amountRials: 2000 }] })).toThrow(/پولی پرداخت نشده/);
    s.postPurchaseReturn({ originalDocumentId: pur, lines: [{ productId: pid, qty: 2 }] });
    expect(bal('payable', 'supplier', sup)).toBe(-8000);
  });
});

describe('۳. بهای فروش بیش از موجودی', () => {
  it('shortfall units are costed at the last known cost; the next purchase settles value exactly', () => {
    s.postPurchase({ supplierId: sup, lines: [{ productId: pid, qty: 2, unitPriceRials: 1000 }] });
    const sale = s.postSale({ lines: [{ productId: pid, qty: 5 }], payments: [{ method: 'cash', amountRials: 10000 }] });
    expect(Number(s.one('SELECT SUM(cost_rials) c FROM document_lines WHERE document_id=?', sale).c)).toBe(5000);
    expect(s.stockOf(pid)).toMatchObject({ qty: -3, valueRials: -3000 });
    s.postPurchase({ supplierId: sup, lines: [{ productId: pid, qty: 10, unitPriceRials: 1000 }] });
    expect(s.stockOf(pid)).toMatchObject({ qty: 7, valueRials: 7000 });
    expect(bal('inventory')).toBe(7000);
    expect(bal('cogs')).toBe(5000);
  });
  it('selling with no history uses the product purchase price', () => {
    const p2 = s.createProduct({ category: 'عمومی', name: 'روغن', barcode: '902', unit: 'count', storePriceRials: 3000, sitePriceRials: 3000, purchasePriceRials: 1500 });
    const sale = s.postSale({ lines: [{ productId: p2.id, qty: 2 }], payments: [{ method: 'cash', amountRials: 6000 }] });
    expect(Number(s.one('SELECT SUM(cost_rials) c FROM document_lines WHERE document_id=?', sale).c)).toBe(3000);
  });
});

describe('۴ و ۵. چک دریافتی', () => {
  it('two customers can give cheques with the same number; the same cheque twice is rejected', () => {
    s.receiveCheque({ customerId: cus, chequeNumber: '500100', amountRials: 5000, dueDateIso: '2027-01-01', bankId: 1 });
    s.receiveCheque({ customerId: cus2, chequeNumber: '500100', amountRials: 7000, dueDateIso: '2027-01-01', bankId: 2 });
    expect(() => s.receiveCheque({ customerId: cus, chequeNumber: '500100', amountRials: 5000, dueDateIso: '2027-01-01', bankId: 1 })).toThrow(/قبلاً ثبت شده/);
    // یکتایی چک‌های خودمان سر جایش است
    s.postPurchase({ supplierId: sup, lines: [{ productId: pid, qty: 1, unitPriceRials: 1000 }], cheques: [{ bankAccountId: bank, chequeNumber: '700', dueDateIso: '2027-01-30', amountRials: 1000 }] });
    expect(() => s.postPurchase({ supplierId: sup, lines: [{ productId: pid, qty: 1, unitPriceRials: 1000 }], cheques: [{ bankAccountId: bank, chequeNumber: '700', dueDateIso: '2027-01-30', amountRials: 1000 }] })).toThrow(/تکراری/);
  });
  it('a deposited customer cheque does not clash with our own cheque number in that bank', () => {
    s.postPurchase({ supplierId: sup, lines: [{ productId: pid, qty: 1, unitPriceRials: 1000 }], cheques: [{ bankAccountId: bank, chequeNumber: '800', dueDateIso: '2027-01-30', amountRials: 1000 }] });
    const id = s.receiveCheque({ customerId: cus, chequeNumber: '800', amountRials: 5000, dueDateIso: '2027-01-01' });
    s.depositCheque(id, bank);
    expect(s.one('SELECT status FROM cheques WHERE id=?', id).status).toBe('deposited');
  });
  it('an endorsed cheque that bounces: customer owes us again, supplier is owed again', () => {
    const id = s.receiveCheque({ customerId: cus, chequeNumber: '1', amountRials: 5000, dueDateIso: '2027-01-01' });
    s.endorseCheque(id, sup);
    s.bounceCheque(id, undefined, 'برگشت از بانک');
    expect(s.one('SELECT status FROM cheques WHERE id=?', id).status).toBe('bounced');
    // دریافت چک مشتری را ۵۰۰۰ بستانکار و خرج چک تأمین‌کننده را ۵۰۰۰ بدهکار کرده بود؛ برگشت هر دو را به قبل برمی‌گرداند.
    expect(bal('receivable', 'customer', cus)).toBe(0);
    expect(bal('payable', 'supplier', sup)).toBe(0);
    expect(bal('cheques_receivable')).toBe(0);
  });
  it('collecting a cheque goes to a real bank account, not a fixed id', () => {
    const id = s.receiveCheque({ customerId: cus, chequeNumber: '2', amountRials: 5000, dueDateIso: '2027-01-01' });
    s.collectCheque(id);
    expect(bal('bank', 'bank', bank)).toBe(5000);
  });
  it('old databases lose the table-wide cheque number rule on upgrade, keeping every cheque', () => {
    const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'pz-')), 'db.sqlite');
    const d1 = openDb(f);
    const s1: any = new AccountingService(d1, f);
    const b1 = s1.createBankAccount({ name: 'ملت', kind: 'bank' }); const sp = s1.createSupplier({ name: 'ت' });
    const p1 = s1.createProduct({ category: 'ع', name: 'ک', barcode: '5', unit: 'count', storePriceRials: 2000, sitePriceRials: 2000 });
    s1.postPurchase({ supplierId: sp, lines: [{ productId: p1.id, qty: 1, unitPriceRials: 1000 }], cheques: [{ bankAccountId: b1, chequeNumber: '9', dueDateIso: '2027-01-30', amountRials: 1000 }] });
    // شبیه‌سازی جدول قدیمی با قید یکتای سراسری (بازسازی جدول با همان داده)
    const sql = (d1.prepare("SELECT sql FROM sqlite_master WHERE name='cheques'").get() as any).sql as string;
    const cols = (d1.prepare('PRAGMA table_info(cheques)').all() as any[]).map(r => r.name).join(',');
    for (const t of d1.prepare("SELECT name FROM sqlite_master WHERE type='trigger'").all() as any[]) d1.exec(`DROP TRIGGER IF EXISTS ${t.name}`);
    d1.exec('PRAGMA foreign_keys=OFF; DROP INDEX IF EXISTS idx_cheque_payable_number;');
    d1.exec(sql.replace(/CREATE TABLE ["]?cheques["]?/, 'CREATE TABLE cheques_old').replace(/\)\s*$/, ', UNIQUE(bank_account_id, cheque_number))'));
    d1.exec(`INSERT INTO cheques_old(${cols}) SELECT ${cols} FROM cheques; DROP TABLE cheques; ALTER TABLE cheques_old RENAME TO cheques;
      UPDATE settings SET value='old' WHERE key='schema_revision';`);
    expect(String((d1.prepare("SELECT sql FROM sqlite_master WHERE name='cheques'").get() as any).sql)).toMatch(/UNIQUE\(bank_account_id, cheque_number\)/);
    d1.close();
    const d2 = openDb(f);
    expect(String((d2.prepare("SELECT sql FROM sqlite_master WHERE name='cheques'").get() as any).sql)).not.toMatch(/UNIQUE\s*\(\s*bank_account_id/);
    expect((d2.prepare('SELECT COUNT(*) c FROM cheques').get() as any).c).toBe(1);
    expect(d2.prepare("SELECT name FROM sqlite_master WHERE name='idx_cheque_payable_number'").get()).toBeTruthy();
    d2.close();
  });
});

describe('۶. تخفیف و کرایه', () => {
  beforeEach(() => s.postPurchase({ supplierId: sup, lines: [{ productId: pid, qty: 10, unitPriceRials: 1000 }] }));
  it('rejects percent discount over 100, amount discount over the invoice, negative shipping, with Persian messages', () => {
    expect(() => s.postSale({ customerId: cus, lines: [{ productId: pid, qty: 1 }], discountPercentBp: 15000, shippingRials: 5000 })).toThrow(/درصد تخفیف/);
    expect(() => s.postSale({ customerId: cus, lines: [{ productId: pid, qty: 1 }], discountAmountRials: 3000, shippingRials: 5000 })).toThrow(/مبلغ تخفیف/);
    expect(() => s.postSale({ customerId: cus, lines: [{ productId: pid, qty: 1 }], shippingRials: -500 })).toThrow(/کرایه/);
    expect(() => s.postPurchase({ supplierId: sup, lines: [{ productId: pid, qty: 1, unitPriceRials: 1000, discountRials: 2000 }] })).toThrow(/تخفیف ردیف/);
    expect(() => s.postPurchase({ supplierId: sup, lines: [{ productId: pid, qty: 1, unitPriceRials: 1000 }], discountAmountRials: 1500 })).toThrow(/تخفیف کل/);
    expect(() => s.postPurchase({ supplierId: sup, lines: [{ productId: pid, qty: 1, unitPriceRials: 1000 }], freightRials: -1 })).toThrow(/کرایهٔ خرید/);
  });
  it('a full 100% discount still works', () => {
    const d = s.postSale({ customerId: cus, lines: [{ productId: pid, qty: 1 }], discountPercentBp: 10000 });
    expect(s.one('SELECT total_rials FROM documents WHERE id=?', d).total_rials).toBe(0);
  });
});

describe('۷. قانون اجازه یکسان', () => {
  it('backdating expenses, returns, cheques, receipts and stock adjustments needs the change-date permission; negative adjustment needs negative-stock permission', () => {
    const uid = s.createUser({ name: 'صندوقدار', username: 'cashier1', roleId: s.one("SELECT id FROM roles WHERE key='cashier'").id });
    s.withBypass(() => s.postPurchase({ supplierId: sup, lines: [{ productId: pid, qty: 3, unitPriceRials: 1000 }] }));
    s.currentUserId = uid;
    const past = '2026-05-01';
    const tryIt = (fn: () => any) => { try { fn(); return 'ok'; } catch (e: any) { return e.message; } };
    for (const r of [
      tryIt(() => s.recordExpense({ category: 'اجاره', amountRials: 1000, dateIso: past, payment: { method: 'cash', amountRials: 1000 } })),
      tryIt(() => s.recordPartyPayment({ partyType: 'customer', partyId: cus, dateIso: past, payment: { method: 'cash', amountRials: 1000 } })),
      tryIt(() => s.receiveCheque({ customerId: cus, chequeNumber: '9', amountRials: 1000, dueDateIso: '2027-01-01', dateIso: past })),
      tryIt(() => s.postStockAdjustment({ productId: pid, qtyDelta: 1, reason: 'شمارش', dateIso: past })),
    ]) expect(r).toMatch(/تاریخ سند|انبار/);
    s.currentUserId = 1;
    const wk = s.createUser({ name: 'انباردار', username: 'wk1', roleId: s.one("SELECT id FROM roles WHERE key='warehouse_keeper'").id });
    s.currentUserId = wk;
    expect(() => s.postStockAdjustment({ productId: pid, qtyDelta: 1, reason: 'شمارش', dateIso: past })).toThrow(/تاریخ سند/);
    expect(() => s.postStockAdjustment({ productId: pid, qtyDelta: -10, reason: 'شمارش' })).toThrow(/منفی|موجودی/);
    s.postStockAdjustment({ productId: pid, qtyDelta: -1, reason: 'شمارش' });
    expect(s.stockOf(pid).qty).toBe(2);
    s.currentUserId = 1;
  });
});

describe('۸. پرداخت فاکتور برگشت‌خورده', () => {
  it('after reversing a paid credit sale, the customer payment shows as free credit again and cannot be allocated to the reversed invoice', () => {
    s.postPurchase({ supplierId: sup, lines: [{ productId: pid, qty: 10, unitPriceRials: 1000 }] });
    const sale = s.postSale({ customerId: cus, lines: [{ productId: pid, qty: 5 }] });
    const rec = s.recordPartyPayment({ partyType: 'customer', partyId: cus, payment: { method: 'cash', amountRials: 10000 }, allocations: [{ documentId: sale, amountRials: 10000 }] });
    expect(s.unallocatedPayments('customer', cus)).toHaveLength(0);
    s.reverseDocument(sale, 'اشتباه');
    const free = s.unallocatedPayments('customer', cus);
    expect(free).toHaveLength(1);
    expect(free[0].unallocated_rials).toBe(10000);
    const payId = s.one('SELECT id FROM payments WHERE document_id=?', rec).id;
    expect(() => s.allocatePayment(payId, [{ documentId: sale, amountRials: 1000 }])).toThrow(/برگشت‌خورده/);
    const sale2 = s.postSale({ customerId: cus, lines: [{ productId: pid, qty: 2 }] });
    s.allocatePayment(payId, [{ documentId: sale2, amountRials: 4000 }]);
    expect(s.invoiceBalance(sale2).balanceRials).toBe(0);
  });
  it('payments of a reversed sale itself are not shown as customer credit', () => {
    s.postPurchase({ supplierId: sup, lines: [{ productId: pid, qty: 10, unitPriceRials: 1000 }] });
    const sale = s.postSale({ customerId: cus, lines: [{ productId: pid, qty: 5 }], payments: [{ method: 'cash', amountRials: 10000 }] });
    s.reverseDocument(sale, 'اشتباه');
    expect(s.unallocatedPayments('customer', cus)).toHaveLength(0);
  });
});
