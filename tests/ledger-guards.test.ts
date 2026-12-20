import { describe, it, expect, beforeEach } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { openDb } from '../src/main/db';
import { AccountingService } from '../src/main/service';

let db: ReturnType<typeof openDb>;
let s: AccountingService;
beforeEach(() => { db = openDb(':memory:'); s = new AccountingService(db); });

function setup() {
  const supplier = s.createSupplier({ name: 'تأمین‌کننده' });
  const customer = s.createCustomer({ name: 'مشتری' });
  const p = s.createProduct({ category: 'عمومی', name: 'عسل', barcode: '1', unit: 'count', storePriceRials: 200, sitePriceRials: 220 });
  const buy = s.postPurchase({ supplierId: supplier, lines: [{ productId: p.id, qty: 10, unitPriceRials: 100 }] });
  const sale = s.postSale({ customerId: customer, lines: [{ productId: p.id, qty: 3 }], payments: [{ method: 'cash', amountRials: 600 }] });
  return { supplier, customer, p, buy, sale };
}
const LOCK = /قفل دفتر/;
const exec = (sql: string, ...args: any[]) => db.prepare(sql).run(...args);

describe('قفل دفتر در سطح دیتابیس', () => {
  it('سند نهایی: مبلغ، تاریخ، طرف حساب و شماره با SQL مستقیم هم عوض نمی‌شود و حذف نمی‌شود', () => {
    const { sale } = setup();
    expect(() => exec('UPDATE documents SET total_rials=1 WHERE id=?', sale)).toThrow(LOCK);
    expect(() => exec("UPDATE documents SET date_iso='2000-01-01' WHERE id=?", sale)).toThrow(LOCK);
    expect(() => exec('UPDATE documents SET party_id=NULL WHERE id=?', sale)).toThrow(LOCK);
    expect(() => exec('UPDATE documents SET doc_number=999 WHERE id=?', sale)).toThrow(LOCK);
    expect(() => exec('DELETE FROM documents WHERE id=?', sale)).toThrow(LOCK);
    expect(s.getDocument(sale).total_rials).toBe(600);
  });
  it('وضعیت فقط posted→reversed→void جلو می‌رود؛ برگشت به پیش‌نویس ممنوع', () => {
    const { sale } = setup();
    expect(() => exec("UPDATE documents SET status='draft' WHERE id=?", sale)).toThrow(LOCK);
    expect(() => exec("UPDATE documents SET status='void' WHERE id=?", sale)).toThrow(LOCK);
    const rev = s.reverseDocument(sale, 'اشتباه ثبت');
    expect(s.getDocument(sale).status).toBe('reversed');
    expect(() => exec('UPDATE documents SET reversed_by=? WHERE id=?', rev + 100, sale)).toThrow(LOCK);
    expect(() => exec("UPDATE documents SET status='posted' WHERE id=?", sale)).toThrow(LOCK);
    s.voidDocument(sale, 'ابطال نهایی');
    expect(s.getDocument(sale).status).toBe('void');
    expect(() => exec("UPDATE documents SET status='reversed' WHERE id=?", sale)).toThrow(LOCK);
  });
  it('ردیف سند نهایی، ردیف‌های دفتر، حرکت انبار و پرداخت فقط‌افزودنی‌اند', () => {
    const { sale } = setup();
    expect(() => exec('UPDATE document_lines SET qty=1 WHERE document_id=?', sale)).toThrow(LOCK);
    expect(() => exec('DELETE FROM document_lines WHERE document_id=?', sale)).toThrow(LOCK);
    expect(() => exec('UPDATE journal_lines SET debit_rials=debit_rials+1 WHERE debit_rials>0')).toThrow(LOCK);
    expect(() => exec('DELETE FROM journal_lines')).toThrow(LOCK);
    expect(() => exec('DELETE FROM journal_entries')).toThrow(LOCK);
    expect(() => exec('UPDATE stock_movements SET qty=0')).toThrow(LOCK);
    expect(() => exec('DELETE FROM stock_movements')).toThrow(LOCK);
    expect(() => exec('UPDATE payments SET amount_rials=1')).toThrow(LOCK);
    expect(() => exec('DELETE FROM payments')).toThrow(LOCK);
    const t = s.journalTotals();
    expect(t.debit).toBe(t.credit);
  });
  it('پیش‌نویس آزاد می‌ماند: ویرایش، حذف و نهایی‌سازی کار می‌کند', () => {
    const { supplier, p } = setup();
    const d = s.createDraft('purchase', { supplierId: supplier, lines: [{ productId: p.id, qty: 2, unitPriceRials: 100 }] } as any);
    s.updateDraft(d, { supplierId: supplier, lines: [{ productId: p.id, qty: 5, unitPriceRials: 100 }] } as any);
    const d2 = s.createDraft('purchase', { supplierId: supplier, lines: [{ productId: p.id, qty: 1, unitPriceRials: 100 }] } as any);
    s.deleteDraft(d2);
    const before = s.stockOf(p.id).qty;
    const fin = s.finalizeDraft(d);
    expect(s.getDocument(fin).status).toBe('posted');
    expect(s.stockOf(p.id).qty).toBe(before + 5);
  });
  it('پرکردن یک‌بارهٔ qty_base خالی (مهاجرت قدیمی) مجاز است ولی مقدار دیگر نه', () => {
    // شبیه‌سازی دیتابیس قدیمی با ردیف بدون qty_base (فقط با برداشتن موقت تریگر ممکن است)
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pazel-guard-'));
    const file = path.join(dir, 'a.sqlite');
    const db2 = openDb(file);
    const s2 = new AccountingService(db2);
    const sup = s2.createSupplier({ name: 'ت' });
    const pr = s2.createProduct({ category: 'عمومی', name: 'ک', unit: 'count', storePriceRials: 10, sitePriceRials: 10 });
    const doc = s2.postPurchase({ supplierId: sup, lines: [{ productId: pr.id, qty: 4, unitPriceRials: 5 }] });
    const lid = (db2.prepare('SELECT id FROM document_lines WHERE document_id=?').get(doc) as any).id;
    db2.exec('DROP TRIGGER trg_guard_document_lines_update');
    db2.prepare('UPDATE document_lines SET qty_base=NULL WHERE id=?').run(lid);
    db2.close();
    const db3 = openDb(file); // مهاجرت qty_base=qty اجرا می‌شود و تریگر دوباره ساخته می‌شود
    expect((db3.prepare('SELECT qty_base FROM document_lines WHERE id=?').get(lid) as any).qty_base).toBe(4);
    expect(() => db3.prepare('UPDATE document_lines SET qty_base=7 WHERE id=?').run(lid)).toThrow(LOCK);
    db3.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  it('ستون تازه‌ای که بعداً به سند اضافه شود خودبه‌خود قفل است', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pazel-guard-'));
    const file = path.join(dir, 'b.sqlite');
    const db1 = openDb(file);
    const s1 = new AccountingService(db1);
    const sup = s1.createSupplier({ name: 'ت' });
    const pr = s1.createProduct({ category: 'عمومی', name: 'ک', unit: 'count', storePriceRials: 10, sitePriceRials: 10 });
    const doc = s1.postPurchase({ supplierId: sup, lines: [{ productId: pr.id, qty: 1, unitPriceRials: 5 }] });
    db1.exec('ALTER TABLE documents ADD COLUMN future_field TEXT');
    db1.close();
    const db2 = openDb(file);
    expect(() => db2.prepare("UPDATE documents SET future_field='x' WHERE id=?").run(doc)).toThrow(LOCK);
    db2.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
});

/** مولد شبه‌تصادفی با بذر ثابت تا اگر تست شکست، دقیقاً قابل تکرار باشد. */
function rng(seed: number) {
  let x = seed >>> 0;
  return () => { x ^= x << 13; x >>>= 0; x ^= x >>> 17; x ^= x << 5; x >>>= 0; return x / 0x100000000; };
}

describe('تراز و موجودی زیر ۱۲۰۰ عملیات تصادفی (۳ بذر × ۴۰۰)', () => {
  for (const seed of [1, 7, 2026]) {
    it(`بذر ${seed}: دفتر همیشه تراز، موجودی = جمع حرکت‌ها، حساب موجودی کالا = ارزش انبار`, () => {
      const r = rng(seed);
      const pick = <T>(a: T[]) => a[Math.floor(r() * a.length)];
      const sup = [s.createSupplier({ name: 'ت۱' }), s.createSupplier({ name: 'ت۲' })];
      const cus = [s.createCustomer({ name: 'م۱' }), s.createCustomer({ name: 'م۲' })];
      const prods = [
        s.createProduct({ category: 'عمومی', name: 'الف', unit: 'count', storePriceRials: 25000, sitePriceRials: 26000 }),
        s.createProduct({ category: 'عمومی', name: 'ب', unit: 'count', storePriceRials: 137000, sitePriceRials: 140000 }),
        s.createProduct({ category: 'عمومی', name: 'ج', unit: 'weight', storePriceRials: 9900000, sitePriceRials: 10500000 }),
      ];
      const sales: number[] = [], buys: number[] = [];
      let failures = 0; let expectedRejects = 0;
      const check = () => {
        const t = s.journalTotals();
        expect(t.debit).toBe(t.credit);
        let stockValue = 0;
        for (const p of prods) {
          const st = s.stockOf(p.id);
          const mv = db.prepare('SELECT COALESCE(SUM(qty),0) q, COALESCE(SUM(amount_rials),0) v FROM stock_movements WHERE product_id=?').get(p.id) as any;
          expect(st.qty).toBe(Number(mv.q));
          expect(st.valueRials).toBe(Number(mv.v));
          expect(st.qty).toBeGreaterThanOrEqual(0);
          expect(st.valueRials).toBeGreaterThanOrEqual(0);
          stockValue += st.valueRials;
        }
        const inv = db.prepare("SELECT COALESCE(SUM(debit_rials)-SUM(credit_rials),0) b FROM journal_lines WHERE account_code='1040'").get() as any;
        expect(Number(inv.b)).toBe(stockValue);
      };
      for (let i = 0; i < 400; i++) {
        const op = r();
        try {
          if (op < 0.3) {
            const p = pick(prods);
            const qty = p.unit === 'weight' ? 500 + Math.floor(r() * 5000) : 1 + Math.floor(r() * 20);
            const price = p.unit === 'weight' ? 5000000 + Math.floor(r() * 3000000) : 10000 + Math.floor(r() * 120000);
            buys.push(s.postPurchase({ supplierId: pick(sup), freightRials: r() < 0.3 ? Math.floor(r() * 50000) : 0,
              lines: [{ productId: p.id, qty, unitPriceRials: price }] }));
          } else if (op < 0.65) {
            const p = pick(prods);
            const have = s.stockOf(p.id).qty;
            if (have <= 0) continue;
            const qty = 1 + Math.floor(r() * Math.min(have, p.unit === 'weight' ? 3000 : 8));
            const cust = pick(cus); // فروش نسیه/نیمه‌نقد به مشتری مشخص
            sales.push(s.postSale({ customerId: cust, discountPercentBp: r() < 0.3 ? Math.floor(r() * 1500) : 0,
              lines: [{ productId: p.id, qty }], payments: r() < 0.5 ? [{ method: pick(['cash', 'card_reader', 'card_to_card']), amountRials: 1 + Math.floor(r() * 10000) }] : [] } as any));
          } else if (op < 0.8 && sales.length) {
            const sid = pick(sales);
            const line = s.getDocument(sid).lines[0];
            s.postSalesReturn({ originalDocumentId: sid, lines: [{ productId: line.product_id, qty: 1, condition: r() < 0.2 ? 'defective' : 'sellable' }] } as any);
          } else if (op < 0.9 && buys.length) {
            const bid = pick(buys);
            const line = s.getDocument(bid).lines[0];
            s.postPurchaseReturn({ originalDocumentId: bid, lines: [{ productId: line.product_id, qty: 1 }] } as any);
          } else {
            const pool = r() < 0.5 ? sales : buys;
            if (!pool.length) continue;
            const rid = pick(pool);
            s.reverseDocument(rid, 'آزمون');
            // فاکتور برگشت‌خورده دیگر مرجوعی/برگشت نمی‌پذیرد (۲۹ آذر ۱۴۰۵)؛ از استخر کنار می‌رود.
            pool.splice(pool.indexOf(rid), 1);
          }
        } catch (e) {
          // ردِ درستِ برگشت کامل فاکتوری که مرجوعی فعال دارد (۲۹ آذر ۱۴۰۵) شکست تست نیست؛ اثر نداشتنش را check() می‌سنجد.
          if (/مرجوعی ثبت‌شده دارد/.test(String((e as Error).message))) expectedRejects++;
          else {
            if (process.env.GUARD_DEBUG) console.log('reject', String((e as Error).message).slice(0, 80));
            failures++;
          } // عملیات ردشده (مثلاً برگشت بیش از مقدار یا کسری موجودی) نباید هیچ اثر نیمه‌کاره بگذارد
        }
        if (i % 25 === 0) check();
      }
      check();
      if (process.env.GUARD_DEBUG) console.log({ seed, sales: sales.length, buys: buys.length, failures, expectedRejects });
      expect(failures).toBeLessThan(60); // بیشتر عملیات باید واقعاً ثبت شوند تا تست معنی داشته باشد
    });
  }
});
