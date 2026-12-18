import { describe, it, expect, beforeEach } from 'vitest';
import { openDb } from '../src/main/db';
import { AccountingService } from '../src/main/service';
import { jalaliToIso, jalaliParts, parseShamsi, rangeOf } from '../src/shared/jalali';

let s: AccountingService;
beforeEach(() => { s = new AccountingService(openDb(':memory:')); });

function setup() {
  const supplier = s.createSupplier({ name: 'تأمین‌کننده الف', paymentTerms: 'credit', paymentTermDays: 30 });
  const customer = s.createCustomer({ name: 'مشتری ب' });
  const honey = s.createProduct({ name: 'عسل', barcode: '1', unit: 'count', storePriceRials: 20000, sitePriceRials: 22000, category: 'عسل' });
  const stale = s.createProduct({ name: 'کالای راکد', barcode: '9', unit: 'count', storePriceRials: 5000, sitePriceRials: 5000 });
  const purchaseId = s.postPurchase({
    supplierId: supplier, dateIso: '2026-12-01', supplierInvoiceNo: 'INV-77',
    lines: [
      { productId: honey.id, qty: 10, unitPriceRials: 10000, vatRateBp: 1000 },
      { productId: stale.id, qty: 4, unitPriceRials: 2000 },
    ],
    payments: [{ method: 'card_to_card', amountRials: 50000 }],
  });
  const saleId = s.postSale({
    customerId: customer, dateIso: '2026-12-05',
    lines: [{ productId: honey.id, qty: 3 }],
    payments: [{ method: 'cash', amountRials: 60000 }],
  });
  return { supplier, customer, honey, stale, purchaseId, saleId };
}

describe('jalali conversion', () => {
  it('known dates round-trip', () => {
    expect(jalaliToIso(1403, 1, 1)).toBe('2024-03-20');
    expect(jalaliToIso(1404, 1, 1)).toBe('2025-03-21'); // 1403 leap
    expect(jalaliToIso(1405, 1, 1)).toBe('2026-03-21');
    expect(jalaliParts('2026-12-18')).toEqual({ jy: 1405, jm: 9, jd: 27 });
    expect(jalaliToIso(1405, 9, 27)).toBe('2026-12-18');
    expect(parseShamsi('۱۴۰۵/۰۹/۲۷')).toBe('2026-12-18');
    expect(parseShamsi('bad')).toBeNull();
  });
  it('range shortcuts', () => {
    expect(rangeOf('month', '2026-12-18')).toEqual({ from: '2026-11-22', to: '2026-12-18' });
    expect(rangeOf('fiscal', '2026-12-18').from).toBe('2026-03-21');
    expect(rangeOf('lastMonth', '2026-12-18')).toEqual({ from: '2026-10-23', to: '2026-11-21' });
  });
});

describe('reports/navigation backend', () => {
  it('purchase invoices list with paid/balance/status and filters', () => {
    const { supplier, purchaseId } = setup();
    const rows = s.documentsList({ docType: 'purchase' });
    expect(rows).toHaveLength(1);
    expect(rows[0].id).toBe(purchaseId);
    expect(rows[0].supplier_invoice_no).toBe('INV-77');
    expect(rows[0].paidRials).toBe(50000);
    expect(rows[0].balanceRials).toBe(rows[0].total_rials - 50000);
    expect(rows[0].paymentStatus).toBe('partial');
    expect(s.documentsList({ docType: 'purchase', query: 'INV-77' })).toHaveLength(1);
    expect(s.documentsList({ docType: 'purchase', query: 'عسل' })).toHaveLength(1);
    expect(s.documentsList({ docType: 'purchase', partyId: supplier, paymentStatus: 'settled' })).toHaveLength(0);
  });
  it('document detail for confirmation card', () => {
    const { purchaseId } = setup();
    const d = s.documentDetail(purchaseId);
    expect(d.party_name).toBe('تأمین‌کننده الف');
    expect(d.paymentStatus).toBe('partial');
    expect(d.lines).toHaveLength(2);
    expect(d.payments).toHaveLength(1);
  });
  it('global search finds document, product, party', () => {
    setup();
    const byNo = s.globalSearch('INV-77');
    expect(byNo.documents).toHaveLength(1);
    const byProduct = s.globalSearch('عسل');
    expect(byProduct.products.length).toBeGreaterThan(0);
    expect(byProduct.documents.length).toBeGreaterThan(0);
    expect(s.globalSearch('تأمین‌کننده الف').parties[0].partyType).toBe('supplier');
  });
  it('supplier balances, kardex, stale, profit, cashflow, vat, dashboard cards', () => {
    const { supplier, honey, stale } = setup();
    const balances = s.supplierBalances();
    expect(balances[0].id).toBe(supplier);
    expect(balances[0].balanceRials).toBeGreaterThan(0);
    expect(balances[0].unsettledCount).toBe(1);

    const kardex = s.productKardex(honey.id);
    expect(kardex.rows.map(r => r.runningQty)).toEqual([10, 7]);
    expect(kardex.closingQty).toBe(7);

    const staleRows = s.staleProducts(30, '2026-12-18');
    expect(staleRows.map(r => r.id)).toContain(stale.id);
    expect(staleRows.map(r => r.id)).not.toContain(honey.id);

    const profit = s.profitReport('2026-12-01', '2026-12-31', 'product');
    expect(profit[0].name).toBe('عسل');
    expect(profit[0].netRials).toBe(60000);
    expect(profit[0].profitRials).toBeGreaterThan(0);

    const sales = s.salesPeriodReport('2026-12-01', '2026-12-31', 'day');
    expect(sales).toHaveLength(1);
    expect(sales[0].storeRials).toBe(60000);
    expect(sales[0].siteRials).toBe(0);

    const cash = s.cashflowMonthly('2026-12-01', '2026-12-31');
    expect(cash[0].inflowRials).toBe(60000);
    expect(cash[0].outflowRials).toBe(50000);
    expect(cash[0].netRials).toBe(10000);

    const vat = s.vatReport('2026-12-01', '2026-12-31');
    expect(vat.purchaseVatRials).toBe(10000); // 10% of 100,000
    expect(vat.netVatRials).toBe(-10000);

    const cards = s.dashboardCards();
    expect(cards.supplierDebtRials).toBe(balances[0].balanceRials);
    expect(cards.lastDocuments.length).toBeGreaterThanOrEqual(2);
  });
  it('voided documents report', () => {
    const { purchaseId } = setup();
    expect(s.voidedDocuments()).toHaveLength(0);
    s.reverseDocument(purchaseId);
    expect(s.voidedDocuments().length).toBeGreaterThan(0);
  });
});

import { chequeReportRows } from '../src/shared/reportRows';
describe('گزارش چک: دادهٔ قبلی/ناقص نباید صفحه را سفید کند', () => {
  it('شکل‌های نامتناسب داده فهرست خالی می‌دهند', () => {
    expect(chequeReportRows('cheques-all', { rows: [] })).toEqual([]);
    expect(chequeReportRows('cheque-due', [{ id: 1 }])).toEqual([]);
    expect(chequeReportRows('cheque-bounced', null)).toEqual([]);
    expect(chequeReportRows('cheque-bounced', { bounced: [{ id: 1, status: 'bounced' }], overdue: [{ id: 1, status: 'bounced' }, { id: 2, status: 'issued' }] }))
      .toEqual([{ id: 1, status: 'bounced' }, { id: 2, status: 'issued' }]);
  });
});
