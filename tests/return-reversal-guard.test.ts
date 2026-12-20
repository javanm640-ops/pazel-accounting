import { describe, it, expect, beforeEach } from 'vitest';
import { openDb } from '../src/main/db';
import { AccountingService } from '../src/main/service';

// مشکل ۱ (۲۹ آذر ۱۴۰۵): برگشت کامل فاکتوری که مرجوعی دارد، کالا و پول مرجوعی را دو بار برمی‌گرداند.
let s: AccountingService;
let sup: number; let pid: number;
const cash = () => Number(s.one(`SELECT COALESCE(SUM(jl.debit_rials-jl.credit_rials),0) b FROM journal_lines jl WHERE jl.account_code=?`, s.acc('cash')).b);
beforeEach(() => {
  s = new AccountingService(openDb(':memory:'));
  sup = s.createSupplier({ name: 'تأمین‌کننده' });
  pid = s.createProduct({ category: 'عمومی', name: 'عسل', barcode: '901', unit: 'count', storePriceRials: 2000, sitePriceRials: 2000 }).id;
});

describe('برگشت فاکتور و مرجوعی: هیچ کالا یا پولی دو بار برنمی‌گردد', () => {
  it('sale with an active sales return cannot be fully reversed; stock and cash stay correct', () => {
    s.postPurchase({ supplierId: sup, lines: [{ productId: pid, qty: 10, unitPriceRials: 1000 }] } as any);
    const sale = s.postSale({ lines: [{ productId: pid, qty: 5 }], payments: [{ method: 'cash', amountRials: 10000 }] } as any);
    s.postSalesReturn({ originalDocumentId: sale, lines: [{ productId: pid, qty: 2 }], payments: [{ method: 'cash', amountRials: 4000 }] } as any);
    const stockBefore = s.stockOf(pid).qty; const cashBefore = cash();
    expect(stockBefore).toBe(7);
    expect(() => s.reverseDocument(sale, 'آزمایش')).toThrow(/مرجوعی/);
    expect(s.stockOf(pid).qty).toBe(stockBefore);
    expect(cash()).toBe(cashBefore);
    expect(s.documentDetail(sale).status).toBe('posted');
  });

  it('after the return itself is reversed, the sale can be reversed and everything nets to zero', () => {
    s.postPurchase({ supplierId: sup, lines: [{ productId: pid, qty: 10, unitPriceRials: 1000 }] } as any);
    const cash0 = cash();
    const sale = s.postSale({ lines: [{ productId: pid, qty: 5 }], payments: [{ method: 'cash', amountRials: 10000 }] } as any);
    const ret = s.postSalesReturn({ originalDocumentId: sale, lines: [{ productId: pid, qty: 2 }], payments: [{ method: 'cash', amountRials: 4000 }] } as any);
    s.reverseDocument(ret, 'برگشت مرجوعی');
    s.reverseDocument(sale, 'برگشت فاکتور');
    expect(s.stockOf(pid).qty).toBe(10);
    expect(cash()).toBe(cash0);
  });

  it('purchase with an active purchase return cannot be fully reversed', () => {
    const pur = s.postPurchase({ supplierId: sup, lines: [{ productId: pid, qty: 10, unitPriceRials: 1000 }] } as any);
    s.postPurchaseReturn({ originalDocumentId: pur, lines: [{ productId: pid, qty: 3 }] } as any);
    expect(s.stockOf(pid).qty).toBe(7);
    expect(() => s.reverseDocument(pur, 'آزمایش')).toThrow(/مرجوعی/);
    expect(s.stockOf(pid).qty).toBe(7);
  });

  it('no return can be posted on a reversed sale or purchase', () => {
    const pur = s.postPurchase({ supplierId: sup, lines: [{ productId: pid, qty: 10, unitPriceRials: 1000 }] } as any);
    const sale = s.postSale({ lines: [{ productId: pid, qty: 5 }], payments: [{ method: 'cash', amountRials: 10000 }] } as any);
    s.reverseDocument(sale, 'اشتباه');
    expect(s.stockOf(pid).qty).toBe(10);
    expect(() => s.postSalesReturn({ originalDocumentId: sale, lines: [{ productId: pid, qty: 2 }] } as any)).toThrow(/برگشت‌خورده/);
    expect(s.stockOf(pid).qty).toBe(10);
    const pur2 = s.postPurchase({ supplierId: sup, lines: [{ productId: pid, qty: 4, unitPriceRials: 1000 }] } as any);
    s.reverseDocument(pur2, 'اشتباه');
    expect(() => s.postPurchaseReturn({ originalDocumentId: pur2, lines: [{ productId: pid, qty: 1 }] } as any)).toThrow(/برگشت‌خورده/);
    expect(s.stockOf(pid).qty).toBe(10);
    void pur;
  });

  it('books health check flags an old double return (made before this fix) without changing it', () => {
    s.postPurchase({ supplierId: sup, lines: [{ productId: pid, qty: 10, unitPriceRials: 1000 }] } as any);
    const sale = s.postSale({ lines: [{ productId: pid, qty: 5 }], payments: [{ method: 'cash', amountRials: 10000 }] } as any);
    s.postSalesReturn({ originalDocumentId: sale, lines: [{ productId: pid, qty: 2 }], payments: [{ method: 'cash', amountRials: 4000 }] } as any);
    // شبیه‌سازی دادهٔ نسخهٔ قبل: برگشت کامل از مسیر داخلی بدون این کنترل.
    s.tx(() => {
      const orig = s.one('SELECT * FROM documents WHERE id=?', sale);
      const rid = s.createReversalDocument(orig, orig.date_iso, 'قدیمی');
      s.db.prepare("UPDATE documents SET status='reversed' WHERE id=?").run(sale);
      return rid;
    });
    const docsBefore = s.one('SELECT COUNT(*) c FROM documents').c;
    const r = s.integrityCheck();
    const c = r.checks.find((x: any) => x.key === 'documents');
    expect(c.level).toBe('error');
    const smp = c.samples.find((x: any) => x.documentId === sale && x.returnDocumentId);
    expect(smp).toBeTruthy();
    expect(smp.link).toEqual({ kind: 'document', documentId: sale });
    expect(s.one('SELECT COUNT(*) c FROM documents').c).toBe(docsBefore); // چکاپ فقط می‌خواند
  });
});
