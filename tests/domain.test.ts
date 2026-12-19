import { describe, it, expect, beforeEach } from 'vitest';
import { openDb } from '../src/main/db';
import { AccountingService } from '../src/main/service';

let s: AccountingService;
beforeEach(() => { s = new AccountingService(openDb(':memory:')); (s as any).db.prepare("INSERT INTO bank_accounts(id,name,kind) VALUES (1,'بانک تست','bank')").run(); });

function setup() {
  const supplier = s.createSupplier({ name: 'تأمین‌کننده' });
  const customer = s.createCustomer({ name: 'مشتری' });
  const count = s.createProduct({ category: 'عمومی', name: 'عسل', barcode: '1', unit: 'count', storePriceRials: 200, sitePriceRials: 220 });
  const weight = s.createProduct({ category: 'عمومی', name: 'کره', barcode: '2', unit: 'weight', storePriceRials: 9900000, sitePriceRials: 10500000 });
  return { supplier, customer, count, weight };
}

describe('stock + weighted average', () => {
  it('purchase updates average, sale exits at average, stock from movements', () => {
    const { supplier, count } = setup();
    s.postPurchase({ supplierId: supplier, lines: [{ productId: count.id, qty: 10, unitPriceRials: 100 }] });
    s.postPurchase({ supplierId: supplier, lines: [{ productId: count.id, qty: 10, unitPriceRials: 120 }] });
    expect(s.stockOf(count.id)).toEqual({ qty: 20, valueRials: 2200, avgCostScaled: 110 * 10000 });
    const sale = s.postSale({ lines: [{ productId: count.id, qty: 5 }], payments: [{ method: 'cash', amountRials: 1000 }] });
    expect(s.getDocument(sale).lines[0].cost_rials).toBe(550);
    expect(s.stockOf(count.id).qty).toBe(15);
    expect(s.stockOf(count.id).valueRials).toBe(1650);
  });
  it('freight allocated by line value exactly', () => {
    const { supplier } = setup();
    const a = s.createProduct({ category: 'عمومی', name: 'الف', unit: 'count', storePriceRials: 1000, sitePriceRials: 1000 });
    const b = s.createProduct({ category: 'عمومی', name: 'ب', unit: 'count', storePriceRials: 1000, sitePriceRials: 1000 });
    const doc = s.postPurchase({ supplierId: supplier, freightRials: 40, lines: [
      { productId: a.id, qty: 3, unitPriceRials: 100 }, { productId: b.id, qty: 1, unitPriceRials: 100 }] });
    const lines = s.getDocument(doc).lines;
    expect(lines.map((l: any) => l.freight_rials)).toEqual([30, 10]);
    expect(s.stockOf(a.id).valueRials).toBe(330);
  });
  it('sales return re-enters at original cost; purchase return leaves at purchase cost', () => {
    const { supplier, customer, count } = setup();
    const buy = s.postPurchase({ supplierId: supplier, lines: [{ productId: count.id, qty: 10, unitPriceRials: 100 }] });
    const sale = s.postSale({ customerId: customer, lines: [{ productId: count.id, qty: 4 }], payments: [{ method: 'cash', amountRials: 800 }] });
    s.postPurchase({ supplierId: supplier, lines: [{ productId: count.id, qty: 10, unitPriceRials: 200 }] }); // avg rises
    s.postSalesReturn({ originalDocumentId: sale, lines: [{ productId: count.id, qty: 2 }], payments: [{ method: 'cash', amountRials: 400 }] });
    // stock value: 600 (6 left) + 2000 - 0 + 200 return at original 100 = 2800, qty 18
    expect(s.stockOf(count.id)).toEqual(expect.objectContaining({ qty: 18, valueRials: 2800 }));
    s.postPurchaseReturn({ originalDocumentId: buy, lines: [{ productId: count.id, qty: 3 }] });
    expect(s.stockOf(count.id).qty).toBe(15);
    expect(s.stockOf(count.id).valueRials).toBe(2500); // left at purchase cost 100, not average
  });
  it('defective sales return does not re-enter sellable stock', () => {
    const { supplier, customer, count } = setup();
    s.postPurchase({ supplierId: supplier, lines: [{ productId: count.id, qty: 10, unitPriceRials: 100 }] });
    const sale = s.postSale({ customerId: customer, lines: [{ productId: count.id, qty: 4 }], payments: [{ method: 'cash', amountRials: 800 }] });
    s.postSalesReturn({ originalDocumentId: sale, lines: [{ productId: count.id, qty: 1, condition: 'defective' }], payments: [{ method: 'cash', amountRials: 200 }] });
    expect(s.stockOf(count.id)).toEqual(expect.objectContaining({ qty: 6, valueRials: 600 })); // no restock
    s.postSalesReturn({ originalDocumentId: sale, lines: [{ productId: count.id, qty: 1, condition: 'sellable' }], payments: [{ method: 'cash', amountRials: 200 }] });
    expect(s.stockOf(count.id)).toEqual(expect.objectContaining({ qty: 7, valueRials: 700 })); // healthy restocks at original cost
  });
  it('low stock threshold 2', () => {
    const { supplier, count } = setup();
    s.postPurchase({ supplierId: supplier, lines: [{ productId: count.id, qty: 3, unitPriceRials: 100 }] });
    s.postSale({ lines: [{ productId: count.id, qty: 1 }], payments: [{ method: 'cash', amountRials: 200 }] });
    expect(s.lowStock().map(p => p.id)).toContain(count.id);
  });
});

describe('sale totals, discount, rounding', () => {
  it('fractional weight sale matches sample: 450g at 9,900,000/kg = 4,455,000', () => {
    const { supplier, weight } = setup();
    s.postPurchase({ supplierId: supplier, lines: [{ productId: weight.id, qty: 10000, unitPriceRials: 6000000 }] });
    const sale = s.postSale({ lines: [{ productId: weight.id, qty: 450 }], payments: [{ method: 'card_reader', amountRials: 4455000 }] });
    const doc = s.getDocument(sale);
    expect(doc.total_rials).toBe(4455000);
    expect(doc.lines[0].gross_rials).toBe(4455000);
  });
  it('percent + amount discount + shipping: lines sum exactly to total', () => {
    const { supplier, customer, count, weight } = setup();
    s.postPurchase({ supplierId: supplier, lines: [{ productId: count.id, qty: 10, unitPriceRials: 100 }, { productId: weight.id, qty: 5000, unitPriceRials: 6000000 }] });
    const sale = s.postSale({ customerId: customer, discountPercentBp: 1000, discountAmountRials: 12345, shippingRials: 99000,
      lines: [{ productId: count.id, qty: 3 }, { productId: weight.id, qty: 333 }],
      payments: [{ method: 'cash', amountRials: 100000 }] });
    const doc = s.getDocument(sale);
    const netSum = doc.lines.reduce((sum: number, l: any) => sum + l.net_rials, 0);
    expect(netSum + doc.shipping_rials).toBe(doc.total_rials);
    expect(s.partyBalance('customer', customer)).toBe(doc.total_rials - 100000); // credit remainder
  });
  it('allocate() is exact', () => {
    expect(AccountingService.allocate(100, [1, 1, 1]).reduce((a, b) => a + b, 0)).toBe(100);
    expect(AccountingService.allocate(40, [300, 100])).toEqual([30, 10]);
  });
});

describe('journal + reversal + treasury', () => {
  it('journal always balanced across sale/purchase/expense/cheque', () => {
    const { supplier, customer, count } = setup();
    s.postPurchase({ supplierId: supplier, lines: [{ productId: count.id, qty: 10, unitPriceRials: 100 }],
      payments: [{ method: 'card_to_card', amountRials: 400 }], cheque: { bankAccountId: 1, chequeNumber: '55', dueDateIso: '2026-12-25', amountRials: 300 } });
    s.postSale({ customerId: customer, lines: [{ productId: count.id, qty: 2 }], payments: [{ method: 'cash', amountRials: 400 }] });
    s.recordExpense({ category: 'اجاره مغازه', amountRials: 500000, payment: { method: 'card_to_card', amountRials: 500000 } });
    const t = s.journalTotals();
    expect(t.debit).toBe(t.credit);
    expect(s.partyBalance('supplier', supplier)).toBe(300); // 1000 - 400 paid - 300 cheque
    expect(s.chequeAlerts(30, '2026-12-18')).toHaveLength(1);
    const ch = s.listCheques()[0];
    s.payCheque(ch.id);
    expect(s.journalTotals().debit).toBe(s.journalTotals().credit);
  });
  it('reversal restores stock and balances; double reversal rejected; posted doc immutable via API surface', () => {
    const { supplier, count } = setup();
    s.postPurchase({ supplierId: supplier, lines: [{ productId: count.id, qty: 10, unitPriceRials: 100 }] });
    const sale = s.postSale({ lines: [{ productId: count.id, qty: 4 }], payments: [{ method: 'cash', amountRials: 800 }] });
    expect(s.stockOf(count.id).qty).toBe(6);
    s.reverseDocument(sale);
    expect(s.stockOf(count.id)).toEqual(expect.objectContaining({ qty: 10, valueRials: 1000 }));
    expect(s.journalTotals().debit).toBe(s.journalTotals().credit);
    expect(() => s.reverseDocument(sale)).toThrow();
    expect((s as any).updateDocument).toBeUndefined();
    expect((s as any).deleteDocument).toBeUndefined();
  });
  it('duplicate barcode rejected', () => {
    setup();
    expect(() => s.createProduct({ category: 'عمومی', name: 'تکراری', barcode: '1', unit: 'count', storePriceRials: 1, sitePriceRials: 1 })).toThrow();
  });
});

describe('complete party profile + quick purchase master data', () => {
  it('supplier full fields persist, update, and validate', () => {
    const id = s.createSupplier({
      name: 'شرکت پخش نمونه', partyType: 'company', economicCode: '12345678901',
      nationalId: '12345678901', registrationNumber: '9876', address: 'بلوار وکیل‌آباد، پلاک ۱',
      city: 'مشهد', postalCode: '9171234567', phone: '05136000000', mobile: '09123456789',
      email: 'sales@example.ir', contactName: 'آقای نمونه', iban: 'IR' + '1'.repeat(24),
      accountNumber: '1234567890', paymentTerms: 'credit', paymentTermDays: 30,
      creditLimitRials: 500000000, notes: 'تحویل روزهای زوج', active: true,
    });
    const row = s.listSuppliers().find((x: any) => x.id === id);
    expect(row).toMatchObject({
      party_type: 'company', economic_code: '12345678901', registration_number: '9876',
      city: 'مشهد', postal_code: '9171234567', mobile: '09123456789', contact_name: 'آقای نمونه',
      payment_terms: 'credit', payment_term_days: 30, credit_limit_rials: 500000000, active: 1,
    });
    s.updateSupplier(id, { name: 'شرکت پخش نمونه', partyType: 'company', mobile: '۰۹۱۲۳۴۵۶۷۸۹', paymentTerms: 'cheque', paymentTermDays: 45, active: false });
    const updated = s.listSuppliers().find((x: any) => x.id === id);
    expect(updated.mobile).toBe('09123456789'); // Persian digits normalized
    expect(updated.payment_terms).toBe('cheque');
    expect(updated.active).toBe(0);
    expect(() => s.createSupplier({ name: 'بد', mobile: '123' })).toThrow();
    expect(() => s.createSupplier({ name: 'بد', iban: 'IR123' })).toThrow();
    expect(() => s.createCustomer({ name: '  ' })).toThrow();
  });
  it('product category and default purchase price persist', () => {
    const p = s.createProduct({ name: 'عسل طبیعی', unit: 'count', category: 'عسل', purchasePriceRials: 3000000, storePriceRials: 4500000, sitePriceRials: 4700000 });
    expect(p.category).toBe('عسل');
    expect(p.purchasePriceRials).toBe(3000000);
    const edited = s.updateProduct(p.id, { name: 'عسل طبیعی', unit: 'count', category: 'عسل و فرآورده', purchasePriceRials: 3200000, storePriceRials: 4500000, sitePriceRials: 4700000 });
    expect(edited.category).toBe('عسل و فرآورده');
    expect(edited.purchasePriceRials).toBe(3200000);
  });
  it('migration adds new columns to an old database without losing rows', async () => {
    const { DatabaseSync } = await import('node:sqlite');
    const fs = await import('node:fs'); const os = await import('node:os'); const path = await import('node:path');
    const file = path.join(os.tmpdir(), `pazel-old-${Date.now()}.sqlite`);
    const old = new DatabaseSync(file);
    old.exec(`CREATE TABLE suppliers (id INTEGER PRIMARY KEY, name TEXT NOT NULL, phone TEXT, address TEXT, national_id TEXT, economic_code TEXT, credit_limit_rials INTEGER NOT NULL DEFAULT 0);
      INSERT INTO suppliers(name,phone) VALUES ('تأمین‌کننده قدیمی','0513');`);
    old.close();
    const db = openDb(file);
    const svc = new AccountingService(db);
    const rows = svc.listSuppliers();
    expect(rows).toHaveLength(1);
    expect(rows[0].name).toBe('تأمین‌کننده قدیمی');
    expect(rows[0].party_type).toBe('individual');
    expect(rows[0].active).toBe(1);
    db.close(); // Windows cannot delete an open SQLite file (EPERM in CI)
    fs.rmSync(file, { force: true });
  }, 60000); // مهاجرت روی ویندوز CI گاهی از ۵ ثانیه بیشتر طول می‌کشد
});
