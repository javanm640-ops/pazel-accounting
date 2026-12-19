import { describe, it, expect, beforeEach } from 'vitest';
import { openDb } from '../src/main/db';
import { AccountingService } from '../src/main/service';

let s: AccountingService;
beforeEach(() => { s = new AccountingService(openDb(':memory:')); });

describe('حذف پیش‌نویس و ابطال سند نهایی', () => {
  it('draft hard-deletes; posted cannot be deleted or voided directly; void via reversal keeps reason/date/user + audit', () => {
    const supplier = s.createSupplier({ name: 'تأمین‌کننده' });
    const customer = s.createCustomer({ name: 'مشتری' });
    const p = s.createProduct({ category: 'عمومی', name: 'عسل', barcode: '1', unit: 'count', storePriceRials: 2000, sitePriceRials: 2200 });

    const draft = s.createDraft('sale', { customerId: customer, lines: [{ productId: p.id, qty: 1 }] });
    s.deleteDraft(draft);
    expect(s.documentsList({ docType: 'sale' })).toHaveLength(0);
    expect(s.listAuditLog().some((a: any) => a.action === 'delete' && a.entity_id === draft)).toBe(true);

    const purchase = s.postPurchase({ supplierId: supplier, lines: [{ productId: p.id, qty: 5, unitPriceRials: 1000 }] });
    expect(s.stockOf(p.id).qty).toBe(5);
    expect(() => s.deleteDraft(purchase)).toThrow(); // سند نهایی حذف نمی‌شود
    expect(() => s.voidDocument(purchase, 'مستقیم')).toThrow(); // ابطال مستقیم ممنوع

    s.reverseDocument(purchase, 'اشتباه در مقدار');
    expect(s.stockOf(p.id).qty).toBe(0); // اثر موجودی برعکس شد
    const doc = s.documentDetail(purchase);
    expect(doc.status).toBe('reversed');
    expect(doc.void_reason).toBe('اشتباه در مقدار');
    expect(doc.voided_at).toBeTruthy();
    expect(doc.voided_by_name).toBeTruthy();
    const row = s.documentsList({ docType: 'purchase' }).find((d: any) => d.id === purchase);
    expect(row.void_reason).toBe('اشتباه در مقدار');
    expect(s.voidedDocuments().some((d: any) => d.id === purchase && d.void_reason === 'اشتباه در مقدار')).toBe(true);
    expect(s.listAuditLog().some((a: any) => a.action === 'void' && a.field === 'void_reason' && a.new_value === 'اشتباه در مقدار')).toBe(true);
    expect(() => s.reverseDocument(purchase, 'دوباره')).toThrow(); // ابطال دوباره ممنوع
  });
});
