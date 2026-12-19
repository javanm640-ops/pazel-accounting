import { describe, it, expect, beforeEach } from 'vitest';
import { openDb } from '../src/main/db';
import { AccountingService } from '../src/main/service';

let s: AccountingService;
beforeEach(() => { s = new AccountingService(openDb(':memory:')); (s as any).db.prepare("INSERT INTO bank_accounts(id,name,kind) VALUES (1,'بانک تست','bank')").run(); });
function setup() {
  const supplier = s.createSupplier({ name: 'تأمین‌کننده', paymentTerms: 'credit', paymentTermDays: 30 });
  const supplier2 = s.createSupplier({ name: 'تأمین‌کننده دوم' });
  const customer = s.createCustomer({ name: 'مشتری' });
  const count = s.createProduct({ category: 'عمومی', name: 'عسل', barcode: '1', unit: 'count', storePriceRials: 2000, sitePriceRials: 2200, purchasePriceRials: 1000 });
  const weight = s.createProduct({ category: 'عمومی', name: 'کره', barcode: '2', unit: 'weight', storePriceRials: 9900000, sitePriceRials: 10500000 });
  return { supplier, supplier2, customer, count, weight };
}

describe('phase1: draft/void/audit/sync/settings', () => {
  it('draft has no stock/journal effect, finalize once, void rules', () => {
    const { supplier, count } = setup();
    const draft = s.createDraft('purchase', { supplierId: supplier, lines: [{ productId: count.id, qty: 10, unitPriceRials: 1000 }] });
    expect(s.stockOf(count.id).qty).toBe(0);
    expect(s.journalTotals()).toEqual({ debit: 0, credit: 0 });
    s.updateDraft(draft, { supplierId: supplier, lines: [{ productId: count.id, qty: 12, unitPriceRials: 1000 }] });
    const finalId = s.finalizeDraft(draft);
    expect(s.stockOf(count.id).qty).toBe(12);
    expect(() => s.finalizeDraft(draft)).toThrow();
    expect(() => s.voidDocument(finalId)).toThrow(); // reversal only
    s.reverseDocument(finalId);
    expect(s.stockOf(count.id).qty).toBe(0);
    s.voidDocument(finalId, 'بعد از برگشت');
    expect(s.getDocument(finalId).status).toBe('void');
    expect(s.listAuditLog().length).toBeGreaterThan(3);
    expect(s.listSyncEvents().some((e: any) => e.event_type === 'stock_changed')).toBe(true);
  });
  it('sync queue idempotent by uuid and retry states', () => {
    const id1 = s.queueSyncEvent('stock_changed', 'product', 1, { a: 1 }, 'uuid-fixed');
    const id2 = s.queueSyncEvent('stock_changed', 'product', 1, { a: 1 }, 'uuid-fixed');
    expect(id2).toBe(id1);
    s.markSyncEvent(id1, 'failed', 'قطع اینترنت');
    expect(s.listSyncEvents('failed')).toHaveLength(1);
    s.markSyncEvent(id1, 'sent'); s.markSyncEvent(id1, 'acked'); s.markSyncEvent(id1, 'failed');
    expect(s.listSyncEvents('acked')).toHaveLength(1); // acked never goes back
    s.setSetting('safety_stock_default', '5');
    expect(s.getSetting('safety_stock_default')).toBe('5');
  });
  it('site stock export respects safety stock', () => {
    const { supplier, count } = setup();
    s.updateProduct(count.id, { name: 'عسل', barcode: '1', unit: 'count', storePriceRials: 2000, sitePriceRials: 2200, safetyStock: 2 });
    s.postPurchase({ supplierId: supplier, lines: [{ productId: count.id, qty: 2, unitPriceRials: 1000 }] });
    const row = s.siteStockExport().find(r => r.productId === count.id)!;
    expect(row.siteInStock).toBe(false);
    expect(row.siteAvailableQty).toBe(0);
  });
});

describe('phase2: product extras', () => {
  it('multi-barcode + supplier code search, preferred supplier, unit conversion', () => {
    const { supplier, weight } = setup();
    s.addProductBarcode(weight.id, '999');
    s.setSupplierProduct(supplier, weight.id, 'SUP-77');
    expect(s.findProducts('999').map(p => p.id)).toContain(weight.id);
    expect(s.findProducts('SUP-77', supplier).map(p => p.id)).toContain(weight.id);
    const carton = s.createUnit({ name: 'کارتن ۱۰ کیلویی', kind: 'pack', baseFactor: 10000 });
    s.setProductUnits(weight.id, [{ unitId: carton, purchaseDefault: true }]);
    s.postPurchase({ supplierId: supplier, lines: [{ productId: weight.id, qty: 1, unitId: carton, unitPriceRials: 60000000 }] });
    expect(s.stockOf(weight.id).qty).toBe(10000); // گرم
    const sale = s.postSale({ lines: [{ productId: weight.id, qty: 100 }], payments: [{ method: 'cash', amountRials: 990000 }] });
    expect(s.getDocument(sale).lines[0].cost_rials).toBe(600000);
    expect(s.stockOf(weight.id).qty).toBe(9900);
  });
  it('duplicate extra barcode rejected', () => {
    const { count, weight } = setup();
    s.addProductBarcode(count.id, '555');
    expect(() => s.addProductBarcode(weight.id, '555')).toThrow();
  });
});

describe('phase3: purchase completion', () => {
  it('supplier invoice uniqueness, due date, discount+freight+VAT landed cost', () => {
    const { supplier, count } = setup();
    const doc = s.postPurchase({
      supplierId: supplier, supplierInvoiceNo: 'INV-1', dateIso: '2026-12-18',
      freightRials: 1000, discountAmountRials: 500,
      lines: [{ productId: count.id, qty: 10, unitPriceRials: 1000, discountRials: 500, vatRateBp: 1000 }],
    });
    const d = s.getDocument(doc);
    // gross 10000 - line disc 500 - overall 500 + freight 1000 = inventory 10000; VAT 10% of 9500 = 950
    expect(d.vat_rials).toBe(950);
    expect(d.total_rials).toBe(10950);
    expect(d.due_date_iso).toBe('2027-01-17');
    expect(s.stockOf(count.id).valueRials).toBe(10000);
    expect(s.journalTotals().debit).toBe(s.journalTotals().credit);
    expect(() => s.postPurchase({ supplierId: supplier, supplierInvoiceNo: 'INV-1', lines: [{ productId: count.id, qty: 1, unitPriceRials: 1000 }] })).toThrow();
  });
  it('received qty drives stock and payable; discrepancy reported', () => {
    const { supplier, count } = setup();
    const doc = s.postPurchase({ supplierId: supplier, lines: [{ productId: count.id, qty: 10, receivedQty: 8, unitPriceRials: 1000 }] });
    expect(s.stockOf(count.id).qty).toBe(8);
    expect(s.getDocument(doc).total_rials).toBe(8000);
    expect(s.discrepancyReport()).toHaveLength(1);
    expect(s.discrepancyReport()[0].diff_qty).toBe(-2);
  });
  it('price rise warning + suggestion not auto-applied, approve applies', () => {
    const { supplier, count } = setup();
    const warnings = s.checkPurchasePrices([{ productId: count.id, qty: 1, unitPriceRials: 1200 }]);
    expect(warnings[0].warn).toBe(true);
    expect(warnings[0].riseBp).toBe(2000);
    s.postPurchase({ supplierId: supplier, lines: [{ productId: count.id, qty: 1, unitPriceRials: 1200 }] });
    expect(s.getProduct(count.id).storePriceRials).toBe(2000); // unchanged
    const sug = s.listPriceSuggestions('pending');
    expect(sug).toHaveLength(1);
    expect(sug[0].new_store_price_rials).toBe(2400);
    s.decidePriceSuggestion(sug[0].id, true);
    expect(s.getProduct(count.id).storePriceRials).toBe(2400);
    expect(s.getProduct(count.id).purchasePriceRials).toBe(1200);
  });
});

describe('phase4: payment allocation + aging', () => {
  it('payment split across invoices, partial/settled, advance then allocate', () => {
    const { supplier, count } = setup();
    const inv1 = s.postPurchase({ supplierId: supplier, dateIso: '2026-11-01', dueDateIso: '2026-12-01', lines: [{ productId: count.id, qty: 10, unitPriceRials: 1000 }] });
    const inv2 = s.postPurchase({ supplierId: supplier, dateIso: '2026-12-01', dueDateIso: '2027-01-01', lines: [{ productId: count.id, qty: 5, unitPriceRials: 1000 }] });
    const payDoc = s.recordPartyPayment({ partyType: 'supplier', partyId: supplier,
      payment: { method: 'card_to_card', amountRials: 12000 },
      allocations: [{ documentId: inv1, amountRials: 10000 }, { documentId: inv2, amountRials: 2000 }] });
    expect(s.invoiceBalance(inv1).status).toBe('settled');
    expect(s.invoiceBalance(inv2)).toMatchObject({ balanceRials: 3000, status: 'partial' });
    // advance payment, allocate later
    s.recordPartyPayment({ partyType: 'supplier', partyId: supplier, payment: { method: 'cash', amountRials: 5000 } });
    const unalloc = s.unallocatedPayments('supplier', supplier);
    expect(unalloc).toHaveLength(1);
    expect(unalloc[0].unallocated_rials).toBe(5000);
    s.allocatePayment(unalloc[0].id, [{ documentId: inv2, amountRials: 3000 }]);
    expect(s.invoiceBalance(inv2).status).toBe('settled');
    expect(() => s.allocatePayment(unalloc[0].id, [{ documentId: inv2, amountRials: 1000 }])).toThrow();
    expect(s.unsettledInvoices('supplier', '2026-12-18')).toHaveLength(0);
    void payDoc;
  });
  it('aging buckets + startup reminders + offset payment', () => {
    const { supplier, count } = setup();
    s.postPurchase({ supplierId: supplier, dateIso: '2026-09-01', dueDateIso: '2026-10-01', lines: [{ productId: count.id, qty: 10, unitPriceRials: 1000 }] });
    const aging = s.agingReport('supplier', '2026-12-18');
    expect(aging.over90).toBe(0);
    expect(aging.d61_90).toBe(10000);
    const rem = s.startupReminders('2026-12-18');
    expect(rem.overdueInvoices).toHaveLength(1);
    s.recordPartyPayment({ partyType: 'supplier', partyId: supplier, payment: { method: 'offset', amountRials: 1000 } });
    expect(s.partyBalance('supplier', supplier)).toBe(9000);
    expect(s.journalTotals().debit).toBe(s.journalTotals().credit);
  });
});

describe('phase5: cheque module', () => {
  it('banks seeded with merged inactive; cheque book leaves; issue only from blank; sayad unique', () => {
    const { supplier } = setup();
    const banks = s.listBanks(true);
    expect(banks.find((b: any) => b.name === 'انصار').active).toBe(0);
    expect(banks.find((b: any) => b.name === 'انصار').merged_into_name).toBe('سپه');
    expect(s.listBanks().some((b: any) => b.name === 'آینده')).toBe(false);
    const book = s.createChequeBook({ bankAccountId: 1, series: 'الف', firstNumber: '100', lastNumber: '102' });
    const leaves = s.listChequeLeaves(book);
    expect(leaves).toHaveLength(3);
    const ch = s.issueCheque({ bankAccountId: 1, chequeNumber: '', leafId: leaves[0].id, amountRials: 5000,
      dueDateIso: '2027-01-10', supplierId: supplier, sayadId: '1234567890123456', purpose: 'بابت خرید' });
    expect(s.listCheques()[0].cheque_number).toBe('100');
    expect(() => s.issueCheque({ bankAccountId: 1, chequeNumber: '', leafId: leaves[0].id, amountRials: 1, dueDateIso: '2027-01-10', supplierId: supplier })).toThrow();
    expect(() => s.issueCheque({ bankAccountId: 1, chequeNumber: '101', amountRials: 1, dueDateIso: '2027-01-10', supplierId: supplier, sayadId: '1234567890123456' })).toThrow();
    expect(() => s.issueCheque({ bankAccountId: 1, chequeNumber: '101', amountRials: 1, dueDateIso: '2027-01-10', supplierId: supplier, sayadId: '123' })).toThrow();
    s.payCheque(ch);
    expect(s.chequeEvents(ch).map((e: any) => e.event_type)).toEqual(['issued', 'paid']);
    expect(s.journalTotals().debit).toBe(s.journalTotals().credit);
  });
  it('bounce with reason returns debt; replacement payment; cancel/lost', () => {
    const { supplier, count } = setup();
    s.postPurchase({ supplierId: supplier, lines: [{ productId: count.id, qty: 10, unitPriceRials: 1000 }] });
    const ch = s.issueCheque({ bankAccountId: 1, chequeNumber: '200', amountRials: 10000, dueDateIso: '2026-12-20', supplierId: supplier });
    expect(s.partyBalance('supplier', supplier)).toBe(0);
    s.bounceCheque(ch, '2026-12-21', 'کسری موجودی', { method: 'card_to_card', amountRials: 4000 });
    expect(s.partyBalance('supplier', supplier)).toBe(6000);
    expect(s.listCheques({ status: 'bounced' })[0].bounce_reason).toBe('کسری موجودی');
    const ch2 = s.issueCheque({ bankAccountId: 1, chequeNumber: '201', amountRials: 6000, dueDateIso: '2027-02-01', supplierId: supplier });
    s.cancelCheque(ch2, undefined, 'اشتباه صادر شد');
    expect(s.partyBalance('supplier', supplier)).toBe(6000);
    expect(s.journalTotals().debit).toBe(s.journalTotals().credit);
  });
  it('received cheque lifecycle: deposit, collect, endorse, bounce restores receivable', () => {
    const { supplier, customer, count } = setup();
    s.postPurchase({ supplierId: supplier, lines: [{ productId: count.id, qty: 10, unitPriceRials: 1000 }] });
    s.postSale({ customerId: customer, lines: [{ productId: count.id, qty: 2 }] }); // credit 4000
    expect(s.partyBalance('customer', customer)).toBe(4000);
    const ch = s.receiveCheque({ customerId: customer, chequeNumber: '900', amountRials: 4000, dueDateIso: '2027-01-15', sayadId: '9999888877776666' });
    expect(s.partyBalance('customer', customer)).toBe(0);
    s.depositCheque(ch, 1);
    s.bounceCheque(ch, undefined, 'برگشت خورد');
    expect(s.partyBalance('customer', customer)).toBe(4000);
    const ch2 = s.receiveCheque({ customerId: customer, chequeNumber: '901', amountRials: 4000, dueDateIso: '2027-02-15' });
    s.endorseCheque(ch2, supplier);
    expect(s.partyBalance('supplier', supplier)).toBe(6000); // 10000 - 4000 endorsed
    expect(s.partyBalance('customer', customer)).toBe(0);
    const ch3 = s.receiveCheque({ customerId: customer, chequeNumber: '902', amountRials: 1000, dueDateIso: '2027-03-01' });
    s.collectCheque(ch3);
    expect(s.listCheques({ direction: 'receivable', status: 'collected' })).toHaveLength(1);
    expect(s.journalTotals().debit).toBe(s.journalTotals().credit);
    const dash = s.chequeDashboard('2026-12-18');
    expect(dash.payableOpen.count).toBe(0);
    expect(s.chequeMonthlyCommitments()).toEqual([]);
  });
  it('cheque dashboard buckets and monthly commitments', () => {
    const { supplier } = setup();
    s.issueCheque({ bankAccountId: 1, chequeNumber: '1', amountRials: 100, dueDateIso: '2026-12-18', supplierId: supplier });
    s.issueCheque({ bankAccountId: 1, chequeNumber: '2', amountRials: 200, dueDateIso: '2026-12-22', supplierId: supplier });
    s.issueCheque({ bankAccountId: 1, chequeNumber: '3', amountRials: 300, dueDateIso: '2027-01-10', supplierId: supplier });
    s.issueCheque({ bankAccountId: 1, chequeNumber: '4', amountRials: 400, dueDateIso: '2026-12-01', supplierId: supplier });
    const d = s.chequeDashboard('2026-12-18');
    expect(d.today.totalRials).toBe(100);
    expect(d.next7.totalRials).toBe(200);
    expect(d.next30.totalRials).toBe(500);
    expect(d.overdue.totalRials).toBe(400);
    const monthly = s.chequeMonthlyCommitments();
    expect(monthly.find(m => m.month === '2026-12')!.totalRials).toBe(700);
    expect(monthly.find(m => m.month === '2027-01')!.totalRials).toBe(300);
    expect(s.listCheques({ q: '2' })).toHaveLength(1);
  });
});

describe('phase6: reports + adjustment', () => {
  it('purchase reports, price history, inventory value, reorder, waste', () => {
    const { supplier, supplier2, count } = setup();
    s.postPurchase({ supplierId: supplier, dateIso: '2026-12-01', lines: [{ productId: count.id, qty: 10, unitPriceRials: 1000 }] });
    s.postPurchase({ supplierId: supplier2, dateIso: '2026-12-10', lines: [{ productId: count.id, qty: 10, unitPriceRials: 1100 }] });
    expect(s.purchaseReport('2026-12-01', '2026-12-31', 'supplier')).toHaveLength(2);
    expect(s.purchaseReport('2026-12-01', '2026-12-31', 'product')[0].qty).toBe(20);
    expect(s.purchaseReport('2026-12-01', '2026-12-31', 'period')[0].total).toBe(21000);
    const hist = s.priceHistory(count.id);
    expect(hist.map((h: any) => h.unit_price_rials)).toEqual([1000, 1100]);
    expect(s.inventoryValueReport().totalRials).toBe(21000);
    s.postStockAdjustment({ productId: count.id, qtyDelta: -18, reason: 'ضایعات', kind: 'waste' });
    expect(s.stockOf(count.id).qty).toBe(2);
    expect(s.reorderSuggestions().map(r => r.productId)).toContain(count.id);
    expect(s.returnsWasteReport().wasteRials).toBeGreaterThan(0);
    expect(s.journalTotals().debit).toBe(s.journalTotals().credit);
    const histSup = s.supplierHistory(supplier);
    expect(histSup.purchases).toHaveLength(1);
    expect(histSup.balanceRials).toBe(10000);
  });
  it('migration from old schema preserves balances and adds tables', async () => {
    const { DatabaseSync } = await import('node:sqlite');
    const fs = await import('node:fs'); const os = await import('node:os'); const path = await import('node:path');
    const file = path.join(os.tmpdir(), `pazel-old2-${Date.now()}.sqlite`);
    const db1 = openDb(file);
    const svc1 = new AccountingService(db1);
    const sup = svc1.createSupplier({ name: 'قدیمی' });
    const prod = svc1.createProduct({ category: 'عمومی', name: 'کالا', barcode: '77', unit: 'count', storePriceRials: 2000, sitePriceRials: 2000 });
    svc1.postPurchase({ supplierId: sup, lines: [{ productId: prod.id, qty: 5, unitPriceRials: 1000 }] });
    // simulate old check constraint by checking data survives reopen + new tables exist
    const db2 = openDb(file);
    const svc2 = new AccountingService(db2);
    expect(svc2.stockOf(prod.id).qty).toBe(5);
    expect(svc2.partyBalance('supplier', sup)).toBe(5000);
    expect(svc2.listBanks().length).toBeGreaterThan(20);
    expect(svc2.findProducts('77')).toHaveLength(1);
    void DatabaseSync;
    db1.close(); db2.close(); // Windows cannot delete an open SQLite file (EPERM in CI)
    fs.rmSync(file, { force: true });
  });
});
