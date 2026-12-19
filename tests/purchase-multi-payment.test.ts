import { describe, it, expect, beforeEach } from 'vitest';
import { openDb } from '../src/main/db';
import { AccountingService } from '../src/main/service';
import {
  derivedTerms, effectiveAmounts, initialPayRows, newPayRow, paymentsSummary, supplierBalanceAfter,
} from '../src/shared/purchasePayments';

let s: AccountingService;
beforeEach(() => { s = new AccountingService(openDb(':memory:')); (s as any).db.prepare("INSERT INTO bank_accounts(id,name,kind) VALUES (1,'بانک تست','bank')").run(); });
function setup() {
  const supplier = s.createSupplier({ name: 'تأمین‌کننده', paymentTerms: 'credit', paymentTermDays: 30 });
  const product = s.createProduct({ category: 'عمومی', name: 'عسل', barcode: '1', unit: 'count', storePriceRials: 20000, sitePriceRials: 22000, purchasePriceRials: 10000 });
  const banks = s.listBankAccounts() as any[];
  return { supplier, product, cashBox: banks.find(b => b.kind === 'cash'), bank: banks.find(b => b.kind === 'bank') };
}

describe('multi-part payment pure logic', () => {
  it('credit is never preselected; cash/cheque terms preselect one auto row', () => {
    expect(initialPayRows('credit')).toEqual([]);
    expect(initialPayRows(null)).toEqual([]);
    expect(initialPayRows(undefined)).toEqual([]);
    const cash = initialPayRows('cash', { cashBoxId: 3, todayIso: '2026-12-18' });
    expect(cash).toHaveLength(1);
    expect(cash[0]).toMatchObject({ method: 'cash', autoAmount: true, bankAccountId: 3, dateIso: '2026-12-18' });
    expect(initialPayRows('cheque', { bankAccountId: 1 })[0].method).toBe('cheque');
  });
  it('new row defaults to remaining; auto rows track total until edited', () => {
    const rows = [
      { ...newPayRow('cash'), amountRials: 400, autoAmount: false },
      newPayRow('credit'),
    ];
    expect(effectiveAmounts(rows, 1000)).toEqual([400, 600]);
    expect(effectiveAmounts(rows, 1200)).toEqual([400, 800]); // جمع عوض شد، مانده خودکار آمد
    const sum = paymentsSummary(rows, 1000);
    expect(sum).toMatchObject({ paidNowRials: 400, creditRials: 600, allocatedRials: 1000, remainingRials: 0, overpay: false });
    expect(supplierBalanceAfter(5000, sum)).toBe(5600); // فقط نسیه به مانده اضافه می‌شود
  });
  it('overpay and unallocated remainder are visible', () => {
    const over = paymentsSummary([{ ...newPayRow('cash'), amountRials: 1500, autoAmount: false }], 1000);
    expect(over.overpay).toBe(true);
    expect(over.remainingRials).toBe(-500);
    const rest = paymentsSummary([{ ...newPayRow('cheque'), amountRials: 300, autoAmount: false }], 1000);
    expect(rest.remainingRials).toBe(700);
    expect(derivedTerms([newPayRow('cash'), newPayRow('credit')])).toBe('credit');
    expect(derivedTerms([newPayRow('cash'), newPayRow('cheque')])).toBe('cheque');
  });
});

describe('multi-part payment domain (postPurchase)', () => {
  it('cash + card + cheque + credit in one invoice, allocated, balanced', () => {
    const { supplier, product, cashBox, bank } = setup();
    // ماندهٔ قبلی تأمین‌کننده: خرید نسیهٔ ۵۰٬۰۰۰ ریالی
    s.postPurchase({ supplierId: supplier, lines: [{ productId: product.id, qty: 5, unitPriceRials: 10000 }] });
    expect(s.partyBalance('supplier', supplier)).toBe(50000);

    const docId = s.postPurchase({
      supplierId: supplier, supplierInvoiceNo: 'INV-1', note: 'یادداشت',
      attachmentPaths: ['/data/attachments/a.jpg', '/data/attachments/b.jpg'],
      lines: [{ productId: product.id, qty: 10, unitPriceRials: 10000 }], // جمع ۱۰۰٬۰۰۰
      payments: [
        { method: 'cash', amountRials: 20000, bankAccountId: cashBox.id, dateIso: '2026-12-18' },
        { method: 'card_to_card', amountRials: 30000, bankAccountId: bank.id, dateIso: '2026-12-19' },
      ],
      cheques: [{ bankAccountId: bank.id, chequeNumber: '1001', dueDateIso: '2027-01-18', amountRials: 25000 }],
      dueDateIso: '2027-01-17', paymentTerms: 'credit',
    });
    const doc = s.getDocument(docId) as any;
    expect(doc.total_rials).toBe(100000);
    expect(doc.due_date_iso).toBe('2027-01-17');
    expect(doc.attachment_path).toContain('a.jpg');
    expect(doc.attachment_path).toContain('b.jpg');
    // فقط بخش نسیه (۲۵٬۰۰۰) به مانده اضافه شد: ۵۰٬۰۰۰ ← ۷۵٬۰۰۰
    expect(s.partyBalance('supplier', supplier)).toBe(75000);
    // هر پرداخت به فاکتور تخصیص یافته و تاریخ خودش را دارد
    const bal = s.invoiceBalance(docId);
    expect(bal.allocatedRials).toBe(50000); // نقد+کارت
    expect(bal.chequeRials).toBe(25000);
    expect(bal.balanceRials).toBe(25000); // ماندهٔ نسیهٔ همین فاکتور
    const pays = (s.listPayments(50) as any[]).filter(p => p.document_id === docId);
    expect(pays.map(p => [p.method, p.amount_rials, p.bank_account_id, p.date_iso]).sort()).toEqual([
      ['card_to_card', 30000, bank.id, '2026-12-19'],
      ['cash', 20000, cashBox.id, '2026-12-18'],
    ].sort());
    // چک به ماژول چک‌ها و همین سند وصل است
    const cheques = (s.listCheques() as any[]).filter(c => c.document_id === docId);
    expect(cheques).toHaveLength(1);
    expect(cheques[0]).toMatchObject({ cheque_number: '1001', amount_rials: 25000, due_date_iso: '2027-01-18' });
    const totals = s.journalTotals();
    expect(totals.debit).toBe(totals.credit);
  });
  it('multiple cheques and overpay blocked', () => {
    const { supplier, product, bank } = setup();
    const docId = s.postPurchase({
      supplierId: supplier,
      lines: [{ productId: product.id, qty: 10, unitPriceRials: 10000 }],
      cheques: [
        { bankAccountId: bank.id, chequeNumber: '2001', dueDateIso: '2027-01-01', amountRials: 40000 },
        { bankAccountId: bank.id, chequeNumber: '2002', dueDateIso: '2027-02-01', amountRials: 60000 },
      ],
    });
    expect((s.listCheques() as any[]).filter(c => c.document_id === docId)).toHaveLength(2);
    expect(s.partyBalance('supplier', supplier)).toBe(0); // همه چک است، بدهی نسیه نیست
    expect(() => s.postPurchase({
      supplierId: supplier,
      lines: [{ productId: product.id, qty: 1, unitPriceRials: 10000 }],
      payments: [{ method: 'cash', amountRials: 20000 }],
    })).toThrow();
    expect(() => s.postPurchase({
      supplierId: supplier,
      lines: [{ productId: product.id, qty: 1, unitPriceRials: 10000 }],
      cheques: [{ bankAccountId: bank.id, chequeNumber: '2003', dueDateIso: '', amountRials: 10000 }],
    })).toThrow();
  });
  it('backward compat: single cheque + single payment payload still works', () => {
    const { supplier, product, bank } = setup();
    const docId = s.postPurchase({
      supplierId: supplier,
      lines: [{ productId: product.id, qty: 4, unitPriceRials: 10000 }],
      payments: [{ method: 'cash', amountRials: 10000 }],
      cheque: { bankAccountId: bank.id, chequeNumber: '3001', dueDateIso: '2027-01-01', amountRials: 20000 },
    });
    expect(s.getDocument(docId).total_rials).toBe(40000);
    expect(s.partyBalance('supplier', supplier)).toBe(10000);
    expect((s.listCheques() as any[]).filter(c => c.document_id === docId)).toHaveLength(1);
  });
});
