import { describe, it, expect, beforeEach } from 'vitest';
import { openDb } from '../src/main/db';
import { AccountingService } from '../src/main/service';
import {
  computeLineAmount, computePurchaseTotals, exactBarcodeMatch, marginPct, normalizeFa, parseFaNumber, parsePasteRows, parseQtyPriceShorthand,
  priceChange, quickCreatePrefill, reconcilePaperTotal, resolveSearchEnter, searchProducts,
} from '../src/shared/purchaseUx';

const products = [
  { id: 1, name: 'عسل طبیعی ۵۰۰ گرمی', barcode: '6261001', barcodes: ['6261001', '999'], supplierCodes: ['SUP-77'] },
  { id: 2, name: 'کره پسته', barcode: '6261002', barcodes: [], supplierCodes: [] },
  { id: 3, name: 'روغن کنجد', barcode: '6261003', barcodes: [], supplierCodes: ['K-12'] },
];

describe('purchase UX pure logic', () => {
  it('normalizes Persian/Arabic letters and digits', () => {
    expect(normalizeFa('كره‌ي پسته ۱۲۳')).toBe('کرهی پسته 123');
    expect(normalizeFa('عسل ٤٥٦')).toBe('عسل 456');
    expect(normalizeFa('روغن‌كنجد')).toBe('روغنکنجد');
  });
  it('searches by name substring, barcode and supplier code with normalization', () => {
    expect(searchProducts(products, 'كره').map(p => p.id)).toEqual([2]); // ك عربی
    expect(searchProducts(products, 'پسته').map(p => p.id)).toEqual([2]); // وسط کلمه
    expect(searchProducts(products, '۹۹۹').map(p => p.id)).toEqual([1]); // بارکد دوم با رقم فارسی
    expect(searchProducts(products, 'SUP-77').map(p => p.id)).toEqual([1]); // کد تأمین‌کننده
    expect(searchProducts(products, '626100').map(p => p.id).sort()).toEqual([1, 2, 3]); // شروع بارکد
    expect(exactBarcodeMatch(products, '۶۲۶۱۰۰۲')?.id).toBe(2);
    expect(exactBarcodeMatch(products, 'K-12')?.id).toBe(3);
    expect(searchProducts(products, 'ناموجود')).toEqual([]);
  });
  it('Enter on a brand-new product opens quick-create prefilled, never a dead end', () => {
    // ردیف سوم فاکتور، کالای تازه: هیچ هم‌خوانی نیست ← ساخت سریع با همان نام
    expect(resolveSearchEnter(products, 'ارده کنجد ممتاز')).toEqual({
      action: 'create', prefill: { name: 'ارده کنجد ممتاز', barcode: '' },
    });
    // بارکد اسکن‌شدهٔ ناشناخته با رقم فارسی ← بارکد انگلیسی، نام خالی
    expect(resolveSearchEnter(products, '۶۲۶۱۹۹۹۹')).toEqual({
      action: 'create', prefill: { name: '', barcode: '62619999' },
    });
    // نام دارای عدد بارکد حساب نمی‌شود
    expect(quickCreatePrefill('عسل ۵۰۰ گرمی')).toEqual({ name: 'عسل ۵۰۰ گرمی', barcode: '' });
    expect(quickCreatePrefill(' 6261-9999 ')).toEqual({ name: '', barcode: '62619999' });
  });
  it('Enter picks highlighted match; create item and Shift+Enter force quick-create', () => {
    const matches = searchProducts(products, 'کره');
    expect(resolveSearchEnter(products, 'کره', 0)).toEqual({ action: 'pick', product: matches[0] });
    // گزینهٔ آخر فهرست = ساخت کالای جدید
    expect(resolveSearchEnter(products, 'کره', matches.length).action).toBe('create');
    // Shift+Enter حتی با وجود هم‌خوان، کالای جدید می‌سازد
    expect(resolveSearchEnter(products, 'کره پسته', 0, true)).toEqual({
      action: 'create', prefill: { name: 'کره پسته', barcode: '' },
    });
    // بارکد دقیق همیشه همان کالا را انتخاب می‌کند
    expect(resolveSearchEnter(products, '6261002', 99)).toMatchObject({ action: 'pick', product: { id: 2 } });
    expect(resolveSearchEnter(products, '   ')).toEqual({ action: 'none' });
  });
  it('parses qty*price shorthand in toman to integer rials', () => {
    expect(parseQtyPriceShorthand('۱۰*۲۵۰۰۰۰')).toEqual({ qty: 10, priceToman: 250000, priceRials: 2500000 });
    expect(parseQtyPriceShorthand('2.5×180,000')?.priceRials).toBe(1800000);
    expect(parseQtyPriceShorthand('3 * 99,500')?.qty).toBe(3);
    expect(parseQtyPriceShorthand('250000')).toBeNull();
    expect(parseQtyPriceShorthand('0*100')).toBeNull();
  });
  it('parses pasted Excel rows (tab/newline, header, shorthand)', () => {
    const rows = parsePasteRows('نام\tمقدار\tقیمت\nعسل طبیعی\t۱۰\t۲۵۰۰۰۰\n6261002\t2.5\t180,000\nروغن کنجد\t۴*۹۹۵۰۰');
    expect(rows).toEqual([
      { key: 'عسل طبیعی', qty: 10, priceRials: 2500000 },
      { key: '6261002', qty: 2.5, priceRials: 1800000 },
      { key: 'روغن کنجد', qty: 4, priceRials: 995000 },
    ]);
    expect(parsePasteRows('کره پسته\t۳')).toEqual([{ key: 'کره پسته', qty: 3, priceRials: 0 }]);
    expect(parsePasteRows('')).toEqual([]);
  });
  it('reconciles paper invoice total with live diff', () => {
    expect(reconcilePaperTotal(2500000, '۲۵۰۰۰۰')).toMatchObject({ entered: true, matched: true, diffRials: 0 });
    expect(reconcilePaperTotal(2600000, '250000')).toMatchObject({ matched: false, diffRials: 100000 });
    expect(reconcilePaperTotal(2400000, '250,000')).toMatchObject({ matched: false, diffRials: -100000 });
    expect(reconcilePaperTotal(2500000, '')).toMatchObject({ entered: false, matched: false });
  });
  it('live row amount: qty 1 x price 10,000 toman = 10,000 toman (100,000 rials)', () => {
    expect(computeLineAmount({ qtyText: '۱', priceText: '۱۰٬۰۰۰' }).amountRials).toBe(100000);
    expect(computeLineAmount({ qtyText: '1', priceText: '10,000' }).amountRials).toBe(100000);
    expect(computeLineAmount({ qtyText: '١', priceText: '١٠،٠٠٠' }).amountRials).toBe(100000); // عربی + ویرگول فارسی
  });
  it('live row amount with discount and VAT, decimal qty, empty/invalid row', () => {
    // 1.5 × 200,000 تومان = 300,000؛ تخفیف 30,000؛ مالیات 10٪ از 270,000 = 27,000؛ جمع 297,000 تومان
    const r = computeLineAmount({ qtyText: '۱٫۵', priceText: '۲۰۰٬۰۰۰', discountRials: 300000, vatRateBp: 1000 });
    expect(r).toMatchObject({ grossRials: 3000000, vatRials: 270000, amountRials: 2970000 });
    expect(computeLineAmount({ qtyText: '', priceText: '' }).amountRials).toBe(0);
    expect(computeLineAmount({ qtyText: 'abc', priceText: 'نامعتبر' }).amountRials).toBe(0);
    expect(parseFaNumber('۱،۲۵۰٫۵')).toBe(1250.5);
  });
  it('qty*price shorthand calculates immediately from raw text', () => {
    expect(computeLineAmount({ qtyText: '۱۰*۲۵۰۰۰۰', priceText: '' }).amountRials).toBe(25000000);
    expect(computeLineAmount({ qtyText: '۱', priceText: '4*99,500' }).amountRials).toBe(3980000);
  });
  it('sum of rows equals invoice total', () => {
    const lines = [
      { qtyText: '۲', priceText: '۱۰٬۰۰۰' },
      { qtyText: '۱٫۵', priceText: '۲۰۰٬۰۰۰', discountRials: 300000, vatRateBp: 1000 },
      { qtyText: '', priceText: '' },
    ];
    const t = computePurchaseTotals(lines, 100000, 50000);
    expect(t.rowsTotalRials).toBe(200000 + 2970000);
    expect(t.totalRials).toBe(t.rowsTotalRials - 100000 + 50000);
    expect(t.vatTotalRials).toBe(270000);
  });
  it('price change direction and margin', () => {
    expect(priceChange(1000, 1100)).toEqual({ pct: 10, direction: 'up' });
    expect(priceChange(1000, 900).direction).toBe('down');
    expect(priceChange(1000, 1000).direction).toBe('same');
    expect(priceChange(0, 1000).direction).toBe('none');
    expect(marginPct(2000, 1500)).toBe(25);
  });
});

describe('purchaseUxData backend', () => {
  let s: AccountingService;
  beforeEach(() => { s = new AccountingService(openDb(':memory:')); });
  it('returns last price/unit per product, supplier codes and last invoice', () => {
    const sup = s.createSupplier({ name: 'تأمین‌کننده' });
    const other = s.createSupplier({ name: 'دیگری' });
    const honey = s.createProduct({ category: 'عمومی', name: 'عسل', barcode: '1', unit: 'count', storePriceRials: 20000, sitePriceRials: 20000 });
    const butter = s.createProduct({ category: 'عمومی', name: 'کره', barcode: '2', unit: 'weight', storePriceRials: 9900000, sitePriceRials: 9900000 });
    s.setSupplierProduct(sup, honey.id, 'SUP-1');
    s.postPurchase({ supplierId: sup, lines: [{ productId: honey.id, qty: 10, unitPriceRials: 10000 }] });
    s.postPurchase({ supplierId: other, lines: [{ productId: honey.id, qty: 5, unitPriceRials: 7777 }] });
    const last = s.postPurchase({
      supplierId: sup,
      lines: [{ productId: honey.id, qty: 20, unitPriceRials: 12000 }, { productId: butter.id, qty: 5000, unitPriceRials: 6000000 }],
    });
    const ux = s.purchaseUxData(sup);
    expect(ux.defaults[honey.id].unitPriceRials).toBe(12000); // آخرین خرید از همین تأمین‌کننده، نه دیگری
    expect(ux.defaults[butter.id].unitPriceRials).toBe(6000000);
    expect(ux.codes.find((c: any) => c.product_id === honey.id).supplier_code).toBe('SUP-1');
    expect(ux.lastInvoice.id).toBe(last);
    expect(ux.lastInvoice.lines).toHaveLength(2);
    expect(s.purchaseUxData(0).lastInvoice).toBeNull();
  });
});
