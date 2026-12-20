import type { Db } from '../db';
import { COST_SCALE, assertInt, lineAmountRials, scaledCostPerQty } from '../../shared/format';
import { normalizeIranMobile } from '../../shared/posUx';
import type { ChequeInput, DocLineInput, PartyInput, PaymentInput, Product, ProductInput, PurchaseInput, ReturnInput, SaleInput } from '../../shared/types';
import { createHash, randomUUID } from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { decryptBackup, encryptBackup, hashPassword, verifyPassword } from '../backupCrypto';
import { backupInfo, ensureDailyBackup, eventBackup } from '../dataSafety';
import { ACTION_FA, MODULE_FA, PERMISSION_ACTIONS, PERMISSION_MODULES, SENSITIVE_FA, SENSITIVE_PERMISSIONS, hasPerm, legacyRoleKey, permKey, type GuardedAction, type PermissionAction, type PermissionModule, type Role, type SensitivePermission } from '../../shared/auth';
import { dueAlarms, overdueCount, snoozeUntilMs, sortNotes } from '../../shared/reminders';
import { backoffMs, catalogUnitKind, isSecretSetting, maskApiKey, normalizeBaseUrl, normalizeCatalogName, sellableQty, siteStockToLocalQty, tomanToRials, SYNC_STATE_FA, type CatalogImportResult, type SyncState } from '../../shared/siteSync';
import { normalizeSiteDiscounts, normalizeSiteReturns, normalizeSiteSettlements } from '../../shared/siteSection';

import { allocateMoney, today, ServiceCore, type JLine, type SyncFetch, type SyncFetchResponse, type SyncRunOptions } from './core';

/** اسناد: فروش، خرید، برگشت، پیش‌نویس، ابطال و دفتر دوطرفه. */
export function DocumentsMixin(Base: typeof ServiceCore): any {
  return class extends Base {
    // روش‌های حوزه‌های دیگر روی همین نمونه‌اند؛ تایپ دقیق در هسته است.
    [key: string]: any;
  nextNumber(docType: string): number { return Number(this.one('SELECT COALESCE(MAX(doc_number),0)+1 n FROM documents WHERE doc_type=?', docType).n); }
  insertDocument(docType: string, dateIso: string, partyType: string | null, partyId: number | null, fields: Partial<Record<string, number>>, reversalOf: number | null, note?: string, extra: Record<string, unknown> = {}): number {
    this.ensureFiscalYearFor(dateIso);
    const id = this.run(`INSERT INTO documents(doc_type,doc_number,date_iso,party_type,party_id,gross_rials,discount_percent_bp,discount_amount_rials,shipping_rials,freight_rials,total_rials,reversal_of,note,
      supplier_invoice_no,invoice_date_iso,received_date_iso,due_date_iso,payment_terms,vat_rials,attachment_path,finalized_at,finalized_by)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`, docType, this.nextNumber(docType), dateIso, partyType, partyId,
      fields.gross ?? 0, fields.discountPercentBp ?? 0, fields.discountAmount ?? 0, fields.shipping ?? 0, fields.freight ?? 0, fields.total ?? 0, reversalOf, note ?? null,
      extra.supplierInvoiceNo ?? null, extra.invoiceDateIso ?? null, extra.receivedDateIso ?? null, extra.dueDateIso ?? null,
      extra.paymentTerms ?? null, extra.vatRials ?? 0, extra.attachmentPath ?? null, new Date().toISOString(), this.actor());
    this.audit(this.actor(), 'create', 'document', id, 'doc_type', null, docType);
    return id;
  }
  journal(documentId: number | null, dateIso: string, description: string, lines: JLine[]): number {
    this.ensureFiscalYearFor(dateIso);
    const clean = lines.filter(l => (l.debit ?? 0) !== 0 || (l.credit ?? 0) !== 0);
    const d = clean.reduce((s, l) => s + (l.debit ?? 0), 0), c = clean.reduce((s, l) => s + (l.credit ?? 0), 0);
    if (d !== c) throw new Error(`journal not balanced: debit ${d} != credit ${c}`);
    if (clean.length === 0) return 0;
    for (const l of clean) {
      const acc = this.one('SELECT tafzili_type FROM accounts WHERE code=?', l.account);
      if (!acc) throw new Error(`unknown account ${l.account}`);
      if (acc.tafzili_type && l.tafziliType !== acc.tafzili_type) throw new Error(`account ${l.account} requires tafzili ${acc.tafzili_type}`);
    }
    const entryId = this.run('INSERT INTO journal_entries(document_id,date_iso,description) VALUES (?,?,?)', documentId, dateIso, description);
    for (const l of clean) this.run('INSERT INTO journal_lines(entry_id,account_code,tafzili_type,tafzili_id,debit_rials,credit_rials,description) VALUES (?,?,?,?,?,?,?)', entryId, l.account, l.tafziliType ?? null, l.tafziliId ?? null, l.debit ?? 0, l.credit ?? 0, l.description ?? null);
    return entryId;
  }
  /** حساب پیش‌فرض پرداخت: اولین حساب فعال خود کاربر؛ حساب جای‌نگهدار نداریم. */
  defaultMoneyAccountId(kind: 'bank' | 'cash'): number {
    const row = this.one("SELECT id FROM bank_accounts WHERE kind=? AND active=1 ORDER BY id LIMIT 1", kind);
    if (!row) throw new Error(kind === 'bank'
      ? 'اول حساب بانکی خودتان را بسازید: چک‌ها ← بانک‌ها ← حساب بانکی ما'
      : 'اول صندوق نقدی را بسازید: چک‌ها ← بانک‌ها ← حساب بانکی ما');
    return Number(row.id);
  }
  paymentAccount(p: PaymentInput): JLine {
    if (p.method === 'offset') return { account: this.acc('settlement_offset') }; // تهاتر/تخفیف تسویه (از v0.27 حساب جدای ۷۰۲۰)
    if (p.method === 'cash') return { account: this.acc('cash'), tafziliType: 'bank', tafziliId: p.bankAccountId ?? this.defaultMoneyAccountId('cash') };
    return { account: this.acc('bank'), tafziliType: 'bank', tafziliId: p.bankAccountId ?? this.defaultMoneyAccountId('bank') };
  }
  recordPayments(documentId: number, partyType: string | null, partyId: number | null, dateIso: string, payments: PaymentInput[]): number {
    let sum = 0;
    for (const p of payments) {
      assertInt(p.amountRials, 'payment amount'); if (p.amountRials <= 0) throw new Error('payment must be positive');
      const pid = this.run('INSERT INTO payments(document_id,party_type,party_id,method,amount_rials,bank_account_id,date_iso,created_by,created_at) VALUES (?,?,?,?,?,?,?,?,?)',
        documentId, partyType, partyId, p.method, p.amountRials, p.bankAccountId ?? (p.method === 'offset' ? null : this.defaultMoneyAccountId(p.method === 'cash' ? 'cash' : 'bank')), p.dateIso ?? dateIso, this.actor(), new Date().toISOString());
      const doc = this.one('SELECT doc_type FROM documents WHERE id=?', documentId);
      if (doc && ['purchase', 'sale'].includes(doc.doc_type))
        this.run('INSERT OR IGNORE INTO payment_allocations(payment_id,document_id,amount_rials) VALUES (?,?,?)', pid, documentId, p.amountRials);
      sum += p.amountRials;
    }
    return sum;
  }
  /** Allocate an integer total across weights exactly (largest remainder). */

  // ---------- sale ----------
  postSale(input: SaleInput): number {
    this.requirePerm('sales', 'finalize');
    return this.tx(() => {
      const reqId = input.clientRequestId ? String(input.clientRequestId).trim().slice(0, 100) : '';
      if (reqId) {
        const prev = this.one('SELECT document_id FROM sale_requests WHERE request_id=?', reqId);
        if (prev) return Number(prev.document_id); // همان فاکتور قبلی؛ فاکتور دوم ساخته نمی‌شود
      }
      let customerId = input.customerId ?? null;
      if (!customerId && input.clubMobile && String(input.clubMobile).trim())
        customerId = this.clubCustomerForSale(String(input.clubMobile));
      const docId = this.postSaleInner({ ...input, customerId });
      if (reqId) this.run('INSERT INTO sale_requests(request_id,document_id) VALUES (?,?)', reqId, docId);
      return docId;
    });
  }
  /** مشتری باشگاه برای همین فاکتور: پیدا یا ساخته می‌شود؛ نام تازه «باشگاه ۰۹…» است تا از هم جدا باشند. */
  clubCustomerForSale(mobileRaw: string): number {
    const mobile = normalizeIranMobile(mobileRaw);
    if (!mobile) throw new Error('شماره موبایل درست نیست؛ باید ۱۱ رقم و با ۰۹ شروع شود');
    const existing = this.one('SELECT id FROM customers WHERE mobile=? OR phone=? ORDER BY id LIMIT 1', mobile, mobile);
    if (existing) return Number(existing.id);
    const cid = this.createCustomerRaw({ name: `باشگاه ${mobile}`, mobile, notes: 'باشگاه مشتریان — ثبت از صندوق فروش' });
    return cid;
  }
  /** ثبت فروش داخل تراکنش جاری؛ سفارش سایت با پرداخت درگاه و شناسهٔ سفارش می‌آید. */
  postSaleInner(input: SaleInput, internal: { siteOrderId?: string; gatewayPaidRials?: number } = {}): number {
      const date = input.dateIso ?? today();
      if (!input.lines.length) throw new Error('فاکتور فروش باید دست‌کم یک کالا داشته باشد');
      const pctBp = input.discountPercentBp ?? 0;
      if (!Number.isInteger(pctBp) || pctBp < 0 || pctBp > 10000) throw new Error('درصد تخفیف باید بین ۰ تا ۱۰۰ باشد');
      const prepared = input.lines.map(l => {
        const p = this.getProduct(l.productId);
        const price = l.unitPriceRials ?? p.storePriceRials;
        if (price !== undefined) assertInt(price, 'unitPriceRials');
        if (price < 0) throw new Error('قیمت فروش نمی‌تواند منفی باشد');
        const { qtyBase, gross } = this.lineQtyAmount(l, p, price);
        const pctDisc = Math.round((gross * (input.discountPercentBp ?? 0)) / 10000);
        return { p, qty: qtyBase, unitId: l.unitId ?? null, price, gross, pctDisc, afterPct: gross - pctDisc };
      });
      const amountDisc = input.discountAmountRials ?? 0; assertInt(amountDisc, 'discountAmountRials');
      if (amountDisc < 0) throw new Error('مبلغ تخفیف نمی‌تواند منفی باشد');
      if (amountDisc > prepared.reduce((s, x) => s + x.afterPct, 0)) throw new Error('مبلغ تخفیف از جمع فاکتور بیشتر است');
      const alloc = allocateMoney(amountDisc, prepared.map(x => x.afterPct));
      const gross = prepared.reduce((s, x) => s + x.gross, 0);
      const discount = prepared.reduce((s, x) => s + x.pctDisc, 0) + amountDisc;
      const shipping = input.shippingRials ?? 0; assertInt(shipping, 'shippingRials');
      if (shipping < 0) throw new Error('کرایهٔ حمل نمی‌تواند منفی باشد');
      const total = gross - discount + shipping;
      if (total < 0) throw new Error('مبلغ فاکتور فروش نمی‌تواند منفی شود');
      const payments = input.payments ?? [];
      const gatewayPaid = internal.gatewayPaidRials ?? 0;
      const paid = payments.reduce((s, p) => s + p.amountRials, 0) + gatewayPaid;
      const credit = total - paid;
      if (credit < 0) throw new Error('پول دریافتی از مبلغ فاکتور بیشتر است');
      if (credit > 0 && !input.customerId) throw new Error('بخشی از فاکتور پرداخت نشده (نسیه)؛ برای نسیه مشتری را انتخاب کنید یا شماره موبایل باشگاه را بزنید');
      if (!internal.siteOrderId) {
        this.checkDocDate(date);
        this.checkInvoiceCap(total);
        for (const pay of payments) this.checkPaymentCap(pay.amountRials);
        if (discount > 0) {
          this.requireSensitive('apply_discount');
          const capBp = this.currentLimits().maxDiscountBp;
          if (capBp > 0 && gross > 0 && Math.round((discount * 10000) / gross) > capBp)
            throw new Error('تخفیف از سقف مجاز شما بیشتر است');
        }
        if (credit > 0) this.requireSensitive('credit_sale');
        for (const x of prepared) {
          if (x.price < x.p.storePriceRials) this.requireSensitive('sell_below_price');
          if (x.qty > this.stockOf(x.p.id).qty) this.requireSensitive('sell_negative_stock');
        }
      }
      const docId = this.insertDocument('sale', date, input.customerId ? 'customer' : null, input.customerId ?? null,
        { gross, discountPercentBp: input.discountPercentBp ?? 0, discountAmount: amountDisc, shipping, total }, null, input.note);
      if (internal.siteOrderId)
        this.db.prepare('UPDATE documents SET site_order_id=? WHERE id=?').run(internal.siteOrderId, docId);
      let cogs = 0;
      prepared.forEach((x, i) => {
        const stock = this.stockOf(x.p.id);
        const cost = this.saleCost(x.p, x.qty, stock);
        cogs += cost;
        const net = x.afterPct - alloc[i];
        const lineId = this.run('INSERT INTO document_lines(document_id,product_id,qty,unit_price_rials,gross_rials,discount_rials,net_rials,cost_rials,unit_id,qty_base) VALUES (?,?,?,?,?,?,?,?,?,?)',
          docId, x.p.id, x.qty, x.price, x.gross, x.pctDisc + alloc[i], net, cost, x.unitId, x.qty);
        this.run('INSERT INTO stock_movements(product_id,document_id,document_line_id,qty,unit_cost_scaled,amount_rials,movement_type) VALUES (?,?,?,?,?,?,?)',
          x.p.id, docId, lineId, -x.qty, Math.round((cost * COST_SCALE) / x.qty), -cost, 'sale');
      });
      this.recordPayments(docId, input.customerId ? 'customer' : null, input.customerId ?? null, date, payments);
      if (gatewayPaid > 0) {
        // پرداخت آنلاین سایت: پول هنوز در بانک نیست؛ مطالبات از درگاه (۱۰۵۰) است و فاکتور تسویه‌شده حساب می‌شود.
        const pid = this.run(`INSERT INTO payments(document_id,party_type,party_id,method,amount_rials,bank_account_id,date_iso,note,created_by,created_at)
          VALUES (?,NULL,NULL,'card_to_card',?,NULL,?,?,?,?)`,
          docId, gatewayPaid, date, `پرداخت آنلاین سایت ${internal.siteOrderId ?? ''}`.trim(), this.actor(), new Date().toISOString());
        this.run('INSERT OR IGNORE INTO payment_allocations(payment_id,document_id,amount_rials) VALUES (?,?,?)', pid, docId, gatewayPaid);
      }
      const jl: JLine[] = payments.map(p => p.method === 'offset' ? { account: this.acc('sales_discounts'), debit: p.amountRials } : { ...this.paymentAccount(p), debit: p.amountRials });
      if (gatewayPaid > 0) jl.push({ account: this.acc('gateway_receivable'), debit: gatewayPaid });
      if (credit > 0) jl.push({ account: this.acc('receivable'), tafziliType: 'customer', tafziliId: input.customerId, debit: credit });
      if (discount > 0) jl.push({ account: this.acc('sales_discounts'), debit: discount });
      jl.push({ account: this.acc('sales'), credit: gross });
      if (shipping > 0) jl.push({ account: this.acc('shipping_income'), credit: shipping });
      jl.push({ account: this.acc('cogs'), debit: cogs }, { account: this.acc('inventory'), credit: cogs });
      this.journal(docId, date, internal.siteOrderId ? 'فروش سایت' : 'فروش', jl);
      this.queueStockSync(prepared.map(x => x.p.id), docId);
      return docId;
  }

  // ---------- purchase ----------
  /** هشدار افزایش قیمت خرید و حاشیه سود جدید؛ قیمت فروش هرگز خودکار عوض نمی‌شود. */
  checkPurchasePrices(lines: DocLineInput[]) {
    this.requireSensitive('view_purchase_price');
    return lines.map(l => {
      const p = this.getProductRaw(l.productId);
      const prev = p.purchasePriceRials;
      const price = l.unitPriceRials ?? 0;
      const thresholdBp = p.priceAlertThresholdBp ?? Number(this.getSetting('price_alert_threshold_bp', '500'));
      const riseBp = prev > 0 ? Math.round(((price - prev) * 10000) / prev) : 0;
      const margin = (sale: number) => price > 0 ? Math.round(((sale - price) * 10000) / sale) : 0;
      return { productId: p.id, name: p.name, previousPriceRials: prev, newPriceRials: price, riseBp,
        thresholdBp, warn: prev > 0 && riseBp > thresholdBp,
        storeMarginBp: margin(p.storePriceRials), siteMarginBp: margin(p.sitePriceRials),
        storePriceRials: p.storePriceRials, sitePriceRials: p.sitePriceRials };
    });
  }
  postPurchase(input: PurchaseInput): number {
    this.requirePerm('purchases', 'finalize');
    return this.tx(() => {
      const date = input.dateIso ?? today();
      if (!input.lines.length) throw new Error('purchase needs at least one line');
      const supplier = this.one('SELECT * FROM suppliers WHERE id=?', input.supplierId);
      if (!supplier) throw new Error('تأمین‌کننده وجود ندارد');
      if (input.supplierInvoiceNo) {
        const dup = this.one(`SELECT id, doc_number FROM documents WHERE doc_type='purchase' AND party_id=? AND supplier_invoice_no=? AND status<>'void'`,
          input.supplierId, input.supplierInvoiceNo);
        if (dup) throw new Error(`شماره فاکتور تأمین‌کننده تکراری است؛ قبلاً در سند خرید شماره ${dup.doc_number} ثبت شده`);
      }
      const warnings = this.checkPurchasePrices(input.lines);
      const prepared = input.lines.map(l => {
        const p = this.getProduct(l.productId);
        if (l.unitPriceRials === undefined) throw new Error('purchase line needs unit price');
        const { qtyBase: invoicedQty, gross: invoicedGross } = this.lineQtyAmount(l, p, l.unitPriceRials);
        const receivedQty = l.receivedQty ?? invoicedQty;
        assertInt(receivedQty, 'receivedQty');
        if (receivedQty < 0) throw new Error('مقدار دریافتی نمی‌تواند منفی باشد');
        // مبلغ قابل پرداخت و موجودی بر اساس مقدار دریافتی واقعی است؛ مغایرت جدا ثبت می‌شود.
        const gross = invoicedQty > 0 ? Math.round((invoicedGross * receivedQty) / invoicedQty) : 0;
        const lineDiscount = l.discountRials ?? 0; assertInt(lineDiscount, 'discountRials');
        if (lineDiscount < 0 || lineDiscount > gross) throw new Error('تخفیف ردیف خرید باید بین صفر و مبلغ همان ردیف باشد');
        const vatRateBp = l.vatRateBp ?? p.vatRateBp ?? 0;
        const vat = Math.round(((gross - lineDiscount) * vatRateBp) / 10000);
        return { p, qty: receivedQty, invoicedQty, unitId: l.unitId ?? null, price: l.unitPriceRials,
          gross, lineDiscount, vatRateBp, vat, supplierCode: l.supplierCode };
      });
      const gross = prepared.reduce((s, x) => s + x.gross, 0);
      const lineDiscounts = prepared.reduce((s, x) => s + x.lineDiscount, 0);
      const overallDiscount = input.discountAmountRials ?? 0; assertInt(overallDiscount, 'discountAmountRials');
      if (overallDiscount < 0 || overallDiscount > gross - lineDiscounts) throw new Error('تخفیف کل خرید باید بین صفر و جمع فاکتور باشد');
      const discountAlloc = allocateMoney(overallDiscount, prepared.map(x => Math.max(0, x.gross - x.lineDiscount)));
      const freight = input.freightRials ?? 0; assertInt(freight, 'freightRials');
      if (freight < 0) throw new Error('کرایهٔ خرید نمی‌تواند منفی باشد');
      const freightAlloc = allocateMoney(freight, prepared.map(x => Math.max(0, x.gross - x.lineDiscount)));
      const vatTotal = prepared.reduce((s, x) => s + x.vat, 0);
      const inventoryTotal = gross - lineDiscounts - overallDiscount + freight;
      const total = inventoryTotal + vatTotal;
      if (total < 0) throw new Error('purchase total cannot be negative');
      const payments = input.payments ?? [];
      const paid = payments.reduce((s, p) => s + p.amountRials, 0);
      // پرداخت چندبخشی: چک تکی قدیمی (سازگاری) + فهرست چک‌های تازه؛ همه به همین فاکتور وصل‌اند.
      const cheques = [...(input.cheque ? [input.cheque] : []), ...(input.cheques ?? [])];
      for (const c of cheques) {
        assertInt(c.amountRials, 'cheque amount');
        if (c.amountRials <= 0) throw new Error('مبلغ چک باید مثبت باشد');
        if (!c.dueDateIso) throw new Error('تاریخ سررسید چک را وارد کنید');
      }
      const chequeAmount = cheques.reduce((s, c) => s + c.amountRials, 0);
      const credit = total - paid - chequeAmount;
      if (credit < 0) throw new Error('پرداخت‌ها و چک‌ها از مبلغ خرید بیشتر است');
      this.checkDocDate(date);
      if (input.invoiceDateIso && input.invoiceDateIso !== today()) this.requireSensitive('change_doc_date');
      this.checkInvoiceCap(total);
      for (const pay of payments) this.checkPaymentCap(pay.amountRials);
      for (const c of cheques) this.checkPaymentCap(c.amountRials);
      const terms = input.paymentTerms ?? supplier.payment_terms ?? 'cash';
      const dueDate = input.dueDateIso ?? (terms === 'cash' ? date
        : new Date(new Date(date + 'T12:00:00').getTime() + (supplier.payment_term_days ?? 0) * 86400000).toISOString().slice(0, 10));
      const docId = this.insertDocument('purchase', date, 'supplier', input.supplierId,
        { gross, discountAmount: lineDiscounts + overallDiscount, freight, total }, null, input.note, {
          supplierInvoiceNo: input.supplierInvoiceNo ?? null, invoiceDateIso: input.invoiceDateIso ?? date,
          receivedDateIso: input.receivedDateIso ?? date, dueDateIso: dueDate, paymentTerms: terms,
          vatRials: vatTotal,
          attachmentPath: input.attachmentPath ?? (input.attachmentPaths?.length ? input.attachmentPaths.join('\n') : null),
        });
      prepared.forEach((x, i) => {
        const amount = x.gross - x.lineDiscount - discountAlloc[i] + freightAlloc[i]; // بهای تمام‌شده واقعی، بدون مالیات
        const unitCostScaled = x.qty > 0 ? Math.round((amount * COST_SCALE) / x.qty) : scaledCostPerQty(x.price, x.p.unit);
        const lineId = this.run(`INSERT INTO document_lines(document_id,product_id,qty,unit_price_rials,gross_rials,discount_rials,net_rials,cost_rials,freight_rials,unit_id,qty_base,invoiced_qty,received_qty,vat_rate_bp,vat_rials)
          VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
          docId, x.p.id, x.qty, x.price, x.gross, x.lineDiscount + discountAlloc[i], amount, amount, freightAlloc[i],
          x.unitId, x.qty, x.invoicedQty, x.qty, x.vatRateBp, x.vat);
        if (x.qty > 0) this.run('INSERT INTO stock_movements(product_id,document_id,document_line_id,qty,unit_cost_scaled,amount_rials,movement_type) VALUES (?,?,?,?,?,?,?)',
          x.p.id, docId, lineId, x.qty, unitCostScaled, amount, 'purchase');
        this.db.prepare('UPDATE products SET purchase_price_rials=? WHERE id=?').run(x.price, x.p.id);
        this.db.prepare(`INSERT INTO supplier_products(supplier_id,product_id,supplier_code,last_price_rials,last_purchase_date_iso) VALUES (?,?,?,?,?)
          ON CONFLICT(supplier_id,product_id) DO UPDATE SET supplier_code=COALESCE(excluded.supplier_code,supplier_products.supplier_code),
          last_price_rials=excluded.last_price_rials, last_purchase_date_iso=excluded.last_purchase_date_iso`)
          .run(input.supplierId, x.p.id, x.supplierCode ?? null, x.price, date);
      });
      // هر ردیف پرداخت به همین فاکتور تخصیص می‌یابد (payment_allocations) و هر چک به سند وصل است.
      this.recordPayments(docId, 'supplier', input.supplierId, date, payments);
      for (const c of cheques) this.insertChequeFull(c, 'supplier', input.supplierId, docId, date);
      const jl: JLine[] = [{ account: this.acc('inventory'), debit: inventoryTotal }];
      if (vatTotal > 0) jl.push({ account: this.acc('vat_input'), debit: vatTotal });
      for (const p of payments) jl.push({ ...this.paymentAccount(p), credit: p.amountRials });
      for (const c of cheques) jl.push({ account: this.acc('cheques_payable'), tafziliType: 'supplier', tafziliId: input.supplierId, credit: c.amountRials });
      if (credit > 0) jl.push({ account: this.acc('payable'), tafziliType: 'supplier', tafziliId: input.supplierId, credit: credit });
      this.journal(docId, date, 'خرید', jl);
      // پیشنهاد قیمت فروش برای افزایش قیمت بیش از آستانه؛ فقط با تأیید کاربر اعمال می‌شود.
      for (const w of warnings) if (w.warn && w.previousPriceRials > 0) {
        const ratio = w.newPriceRials / w.previousPriceRials;
        this.run(`INSERT INTO price_suggestions(product_id,document_id,old_store_price_rials,new_store_price_rials,old_site_price_rials,new_site_price_rials,reason)
          VALUES (?,?,?,?,?,?,?)`, w.productId, docId, w.storePriceRials, Math.round(w.storePriceRials * ratio),
          w.sitePriceRials, Math.round(w.sitePriceRials * ratio),
          `افزایش قیمت خرید ${(w.riseBp / 100).toFixed(1)}٪؛ حفظ حاشیه سود قبلی`);
      }
      this.queueStockSync(prepared.map(x => x.p.id), docId);
      return docId;
    });
  }
  listPriceSuggestions(status = 'pending') {
    return this.all(`SELECT ps.*, p.name product_name FROM price_suggestions ps JOIN products p ON p.id=ps.product_id
      WHERE ps.status=? ORDER BY ps.id DESC`, status);
  }
  decidePriceSuggestion(id: number, approve: boolean, userId?: number): void {
    this.requireManager('decide_price');
    if (approve) this.requireSensitive('change_sale_price');
    userId = userId ?? this.actor();
    this.tx(() => {
      const s = this.one('SELECT * FROM price_suggestions WHERE id=?', id);
      if (!s || s.status !== 'pending') throw new Error('پیشنهاد قیمت در انتظار تصمیم نیست');
      if (approve) {
        this.db.prepare('UPDATE products SET store_price_rials=?, site_price_rials=? WHERE id=?')
          .run(s.new_store_price_rials, s.new_site_price_rials, s.product_id);
        this.audit(userId, 'update', 'product', s.product_id, 'store_price_rials', s.old_store_price_rials, s.new_store_price_rials);
        this.audit(userId, 'update', 'product', s.product_id, 'site_price_rials', s.old_site_price_rials, s.new_site_price_rials);
        const prod = this.getProduct(s.product_id);
        this.queueSyncEvent('price_changed', 'product', s.product_id, { productId: s.product_id, siteProductId: prod.siteProductId ?? null, barcode: prod.barcode, unit: prod.unit, sitePriceRials: s.new_site_price_rials, previousSitePriceRials: s.old_site_price_rials, approved: true });
      }
      this.db.prepare('UPDATE price_suggestions SET status=?, decided_by=?, decided_at=? WHERE id=?')
        .run(approve ? 'approved' : 'rejected', userId, new Date().toISOString(), id);
    });
  }

  // ---------- returns ----------
  postSalesReturn(input: ReturnInput): number { this.requirePerm('sales', 'reverse'); return this.postReturn(input, 'sales_return'); }
  postPurchaseReturn(input: ReturnInput): number { this.requirePerm('purchases', 'reverse'); return this.postReturn(input, 'purchase_return'); }
  postReturn(input: ReturnInput, kind: 'sales_return' | 'purchase_return'): number {
    return this.tx(() => {
      const date = input.dateIso ?? today();
      const orig = this.one('SELECT * FROM documents WHERE id=?', input.originalDocumentId);
      if (!orig) throw new Error('original document not found');
      const expected = kind === 'sales_return' ? 'sale' : 'purchase';
      if (orig.doc_type !== expected) throw new Error(`return must reference a ${expected} document`);
      // فاکتور برگشت‌خورده یا باطل اثری ندارد؛ مرجوعی روی آن کالا و پول را دو بار برمی‌گرداند.
      if (!['posted', 'permanent'].includes(orig.status))
        throw new Error('روی فاکتور برگشت‌خورده یا باطل‌شده مرجوعی ثبت نمی‌شود');
      if (!input.lines.length) throw new Error('return needs at least one line');
      let total = 0; let costTotal = 0; let defectiveCost = 0;
      const rows = input.lines.map(l => {
        if (!(l.qty > 0)) throw new Error('return qty must be positive');
        const ol = this.one('SELECT * FROM document_lines WHERE document_id=? AND product_id=?', orig.id, l.productId);
        if (!ol) throw new Error('product not on original document');
        const already = Number(this.one(`SELECT COALESCE(SUM(dl.qty),0) q FROM document_lines dl JOIN documents d ON d.id=dl.document_id
          WHERE d.doc_type=? AND d.reversal_of=? AND dl.product_id=?`, kind, orig.id, l.productId).q);
        if (already + l.qty > ol.qty) throw new Error('return qty exceeds original qty');
        const p = this.getProduct(l.productId);
        // Sales return re-enters at original sale cost; purchase return leaves at its purchase cost.
        const amount = Math.round((ol.net_rials * l.qty) / ol.qty);
        const cost = Math.round((ol.cost_rials * l.qty) / ol.qty);
        total += amount; costTotal += cost;
        // کالای معیوب برگشتی از فروش به موجودی قابل فروش برنمی‌گردد.
        const defective = kind === 'sales_return' && l.condition === 'defective';
        if (defective) defectiveCost += cost;
        return { p, qty: l.qty, price: ol.unit_price_rials, amount, cost, defective };
      });
      const payments = input.payments ?? [];
      const paid = payments.reduce((s, p) => s + p.amountRials, 0);
      const remainder = total - paid;
      if (remainder < 0) throw new Error('refund exceeds return total');
      this.checkDocDate(date);
      // پول نقد/کارتی که پس داده می‌شود از پولی که واقعاً بابت این فاکتور گرفته/داده شده بیشتر نمی‌شود؛
      // بقیهٔ مرجوعی از بدهی طرف حساب کم می‌شود. وگرنه مشتری نسیه هم کالا را پس می‌دهد، هم پول می‌گیرد، هم بدهکار می‌ماند.
      if (paid > 0) {
        const maxRefund = this.refundableOnInvoice(orig, total);
        if (paid > maxRefund) throw new Error(maxRefund > 0
          ? `حداکثر ${maxRefund} ریال قابل پس دادن است؛ بقیهٔ مرجوعی از بدهی ${kind === 'sales_return' ? 'مشتری' : 'به تأمین‌کننده'} کم می‌شود`
          : `برای این فاکتور پولی پرداخت نشده؛ مرجوعی فقط از بدهی ${kind === 'sales_return' ? 'مشتری' : 'به تأمین‌کننده'} کم می‌شود و پس دادن پول ممکن نیست`);
      }
      const docId = this.insertDocument(kind, date, orig.party_type, orig.party_id, { gross: total, total }, orig.id, input.note);
      for (const r of rows) {
        const lineId = this.run('INSERT INTO document_lines(document_id,product_id,qty,unit_price_rials,gross_rials,discount_rials,net_rials,cost_rials) VALUES (?,?,?,?,?,0,?,?)',
          docId, r.p.id, r.qty, r.price, r.amount, r.amount, r.cost);
        if (!r.defective) {
          const sign = kind === 'sales_return' ? 1 : -1;
          const moveAmount = kind === 'sales_return' ? r.cost : -r.cost;
          this.run('INSERT INTO stock_movements(product_id,document_id,document_line_id,qty,unit_cost_scaled,amount_rials,movement_type) VALUES (?,?,?,?,?,?,?)',
            r.p.id, docId, lineId, sign * r.qty, r.qty ? Math.round((r.cost * COST_SCALE) / r.qty) : 0, moveAmount, kind);
        }
      }
      this.recordPayments(docId, orig.party_type, orig.party_id, date, payments);
      const jl: JLine[] = [];
      if (kind === 'sales_return') {
        jl.push({ account: this.acc('sales_returns'), debit: total });
        for (const p of payments) jl.push({ ...this.paymentAccount(p), credit: p.amountRials });
        if (remainder > 0) {
          if (!orig.party_id) throw new Error('unpaid sales return needs original customer');
          jl.push({ account: this.acc('receivable'), tafziliType: 'customer', tafziliId: orig.party_id, credit: remainder });
        }
        // بخش سالم به انبار برمی‌گردد؛ بهای بخش معیوب ضایعات می‌شود، نه موجودی.
        if (costTotal - defectiveCost > 0) jl.push({ account: this.acc('inventory'), debit: costTotal - defectiveCost });
        if (defectiveCost > 0) jl.push({ account: this.acc('inventory_shortage'), debit: defectiveCost });
        jl.push({ account: this.acc('cogs'), credit: costTotal });
      } else {
        for (const p of payments) jl.push({ ...this.paymentAccount(p), debit: p.amountRials });
        if (remainder > 0) jl.push({ account: this.acc('payable'), tafziliType: 'supplier', tafziliId: orig.party_id, debit: remainder });
        jl.push({ account: this.acc('inventory'), credit: costTotal });
        if (total !== costTotal) jl.push(total > costTotal ? { account: this.acc('inventory_adjustment'), credit: total - costTotal } : { account: this.acc('inventory_shortage'), debit: costTotal - total });
      }
      this.journal(docId, date, kind === 'sales_return' ? 'برگشت از فروش' : 'برگشت خرید', jl);
      this.queueStockSync(rows.map(r => r.p.id), docId);
      return docId;
    });
  }

  // ---------- reversal (only correction path; posted docs are immutable) ----------
  /** سند برگشتیِ سند اصلی را می‌سازد: ردیف‌ها، حرکت انبار و دفتر دقیقاً برعکس می‌شوند تا اثر سند صفر شود. */
  createReversalDocument(orig: any, date: string, reason?: string): number {
      const docId = this.insertDocument(orig.doc_type + '_reversal', date, orig.party_type, orig.party_id,
        { gross: orig.gross_rials, discountAmount: orig.discount_amount_rials, shipping: orig.shipping_rials, freight: orig.freight_rials, total: orig.total_rials }, orig.id, reason?.trim() ? 'ابطال سند: ' + reason.trim() : 'سند برگشتی');
      for (const ol of this.all('SELECT * FROM document_lines WHERE document_id=?', orig.id)) {
        const lineId = this.run('INSERT INTO document_lines(document_id,product_id,qty,unit_price_rials,gross_rials,discount_rials,net_rials,cost_rials,freight_rials) VALUES (?,?,?,?,?,?,?,?,?)',
          docId, ol.product_id, ol.qty, ol.unit_price_rials, ol.gross_rials, ol.discount_rials, ol.net_rials, ol.cost_rials, ol.freight_rials);
        const mv = this.one('SELECT * FROM stock_movements WHERE document_id=? AND document_line_id=?', orig.id, ol.id);
        if (mv) this.run('INSERT INTO stock_movements(product_id,document_id,document_line_id,qty,unit_cost_scaled,amount_rials,movement_type) VALUES (?,?,?,?,?,?,?)',
          ol.product_id, docId, lineId, -mv.qty, mv.unit_cost_scaled, -mv.amount_rials, 'reversal');
      }
      for (const e of this.all('SELECT * FROM journal_entries WHERE document_id=?', orig.id)) {
        const lines = this.all('SELECT * FROM journal_lines WHERE entry_id=?', e.id)
          .map(l => ({ account: l.account_code, tafziliType: l.tafzili_type, tafziliId: l.tafzili_id, debit: l.credit_rials, credit: l.debit_rials, description: l.description }));
        this.journal(docId, date, 'برگشت: ' + e.description, lines);
      }
      this.db.prepare("UPDATE documents SET reversed_by=? WHERE id=?").run(docId, orig.id);
      this.queueSyncEvent('document_reversed', 'document', orig.id, { documentId: orig.id, reversalId: docId });
      this.queueStockSync(this.all('SELECT DISTINCT product_id FROM document_lines WHERE document_id=?', orig.id).map((r: any) => r.product_id), docId);
      return docId;
  }
  /** بهای خروج فروش. کسریِ بیش از موجودی هم با آخرین بهای شناخته‌شده خرج می‌شود (نه صفر)،
   * تا ارزش انبار منفی شود و خرید بعدی آن را درست صاف کند؛ وگرنه سود بیشتر از واقع و انبار گران‌تر از واقع می‌ماند. */
  saleCost(p: { id: number; unit: 'count' | 'weight'; purchasePriceRials?: number }, qty: number, stock: { qty: number; valueRials: number; avgCostScaled: number }): number {
    if (stock.qty > 0 && qty < stock.qty) return Math.round((qty * stock.avgCostScaled) / COST_SCALE);
    const fallback = this.lastKnownCostScaled(p, stock);
    if (stock.qty > 0) return stock.valueRials + Math.round(((qty - stock.qty) * fallback) / COST_SCALE);
    return Math.round((qty * fallback) / COST_SCALE);
  }
  /** آخرین بهای واحد شناخته‌شده (مقیاس‌دار): میانگین فعلی، وگرنه آخرین ورود به انبار، وگرنه قیمت خرید کالا. */
  lastKnownCostScaled(p: { id: number; unit: 'count' | 'weight'; purchasePriceRials?: number }, stock: { qty: number; avgCostScaled: number }): number {
    if (stock.qty > 0 && stock.avgCostScaled > 0) return stock.avgCostScaled;
    const last = this.one(`SELECT unit_cost_scaled u FROM stock_movements WHERE product_id=? AND qty>0 AND unit_cost_scaled>0
      ORDER BY id DESC LIMIT 1`, p.id);
    if (last?.u) return Number(last.u);
    return p.purchasePriceRials ? scaledCostPerQty(p.purchasePriceRials, p.unit) : 0;
  }
  /** سقف پولی که با این مرجوعی می‌شود پس داد: پرداخت‌شده روی فاکتور منهای آنچه طرف بعد از این مرجوعی هنوز بدهکار است و پس‌دادهٔ قبلی. */
  refundableOnInvoice(orig: any, thisReturnTotal: number): number {
    const kind = orig.doc_type === 'sale' ? 'sales_return' : 'purchase_return';
    const paid = Number(this.one(`SELECT COALESCE(SUM(pa.amount_rials),0) v FROM payment_allocations pa
      JOIN payments p ON p.id=pa.payment_id LEFT JOIN documents pd ON pd.id=p.document_id
      WHERE pa.document_id=? AND COALESCE(pd.status,'posted') NOT IN ('reversed','void')`, orig.id).v)
      + Number(this.one(`SELECT COALESCE(SUM(amount_rials),0) v FROM cheques WHERE document_id=? AND status IN ('issued','paid')`, orig.id).v);
    const returns = this.one(`SELECT COALESCE(SUM(d.total_rials),0) t,
        COALESCE((SELECT SUM(p.amount_rials) FROM payments p JOIN documents r ON r.id=p.document_id
          WHERE r.doc_type=? AND r.reversal_of=? AND r.status IN ('posted','permanent')),0) refunded
      FROM documents d WHERE d.doc_type=? AND d.reversal_of=? AND d.status IN ('posted','permanent')`, kind, orig.id, kind, orig.id);
    const stillOwed = Number(orig.total_rials) - Number(returns.t) - thisReturnTotal;
    return Math.max(0, paid - Math.max(0, stillOwed) - Number(returns.refunded));
  }
  /** تعداد سندهای مرجوعیِ هنوز فعال (برگشت‌نخورده و باطل‌نشده) روی یک فاکتور خرید یا فروش. */
  activeReturnCount(orig: { id: number; doc_type: string }): number {
    const kind = orig.doc_type === 'sale' ? 'sales_return' : orig.doc_type === 'purchase' ? 'purchase_return' : null;
    if (!kind) return 0;
    return Number(this.one(`SELECT COUNT(*) c FROM documents WHERE doc_type=? AND reversal_of=?
      AND status NOT IN ('reversed','void','draft')`, kind, orig.id).c);
  }
  reverseDocument(documentId: number, reason?: string, dateIso?: string): number {
    const origDoc = this.one('SELECT doc_type FROM documents WHERE id=?', documentId);
    if (origDoc) this.requirePerm(this.docModule(origDoc.doc_type), 'reverse');
    this.requirePerm('journal_docs', 'reverse');
    return this.tx(() => {
      const date = dateIso ?? today();
      const orig = this.one('SELECT * FROM documents WHERE id=?', documentId);
      if (!orig) throw new Error('document not found');
      if (orig.status === 'reversed') throw new Error('document already reversed');
      if (orig.status === 'permanent') throw new Error('سند دائم برگشت نمی‌خورد؛ اصلاح فقط با سند دستی تازه در دورهٔ باز');
      if (orig.status === 'draft' || orig.status === 'void') throw new Error('پیش‌نویس یا سند باطل برگشت نمی‌خورد');
      if (String(orig.doc_type).endsWith('_reversal')) throw new Error('a reversal cannot be reversed');
      // فاکتوری که مرجوعی فعال دارد کامل برگشت نمی‌خورد؛ وگرنه کالا و پول مرجوعی دو بار برمی‌گردد.
      if (String(orig.doc_type).startsWith('cheque_') && orig.doc_type !== 'cheque_issue' && orig.doc_type !== 'cheque_receive')
        throw new Error('سند عملیات چک مستقیم برگشت نمی‌خورد؛ وضعیت چک را از صفحهٔ چک‌ها تغییر دهید (مثلاً برگشت یا ابطال چک)');
      const linkedCheques = this.all('SELECT * FROM cheques WHERE document_id=?', orig.id);
      const busy = linkedCheques.filter((c: any) => !['issued', 'received', 'cancelled'].includes(c.status));
      if (busy.length)
        throw new Error(`چک شمارهٔ ${busy.map((c: any) => c.cheque_number).join('، ')} این سند عملیات خورده (پاس/وصول/برگشت/خرج)؛ اول تکلیف چک را روشن کنید، بعد سند را برگشت بزنید`);
      if (this.activeReturnCount(orig) > 0)
        throw new Error('این فاکتور مرجوعی ثبت‌شده دارد و کامل برگشت نمی‌خورد؛ اول سند مرجوعی را برگشت بزنید، یا باقی‌مانده را با سند مرجوعی برگردانید');
      const docId = this.createReversalDocument(orig, date, reason);
      // چک‌های دست‌نخوردهٔ همین سند هم باطل می‌شوند؛ اثر دفترشان را خود سند برگشتی صفر کرده است.
      for (const c of linkedCheques.filter((c: any) => c.status !== 'cancelled')) {
        this.db.prepare("UPDATE cheques SET status='cancelled' WHERE id=?").run(c.id);
        if (c.leaf_id) this.db.prepare("UPDATE cheque_leaves SET status='cancelled' WHERE id=?").run(c.leaf_id);
        this.chequeEvent(c.id, 'cancelled', c.status, 'cancelled', date, { documentId: docId, reason: 'برگشت سند ' + (orig.doc_number ?? orig.id) });
      }
      this.db.prepare("UPDATE documents SET status='reversed', void_reason=?, voided_at=datetime('now'), voided_by=? WHERE id=?")
        .run(reason?.trim() || null, this.actor(), orig.id);
      this.audit(this.actor(), 'reverse', 'document', orig.id, 'status', 'posted', 'reversed');
      if (reason?.trim()) this.audit(this.actor(), 'void', 'document', orig.id, 'void_reason', null, reason.trim());
      return docId;
    });
  }
  /** اصلاح سند ابطال‌شدهٔ قدیمی که سند برگشتی‌اش ساخته نشده و اثرش هنوز در دفتر مانده (مثلاً صندوق منفی).
   *  سند برگشتی جاافتاده را می‌سازد تا اثر سند صفر شود؛ اگر برگشتی هست همان را برمی‌گرداند (تکرار اثر دوم ندارد). */
  /** اثر خالص سند ابطال‌شده و برگشتی‌هایش؛ صفر یعنی ابطال واقعاً اثر سند را خنثی کرده است.
   *  برگشتیِ ناقص (مثلاً نقد صندوق به حساب دیگری برگشته) این‌جا دیده می‌شود، نه فقط نبودن برگشتی. */
  voidedNetEffect(documentId: number) {
    const ids = [documentId, ...this.all("SELECT id FROM documents WHERE reversal_of=? AND doc_type LIKE '%\\_reversal' ESCAPE '\\'", documentId).map((r: any) => Number(r.id))]; // برگشت از خرید/فروش برگشتی ابطال نیست
    const revBy = this.one('SELECT reversed_by FROM documents WHERE id=?', documentId)?.reversed_by;
    if (revBy && !ids.includes(Number(revBy))) ids.push(Number(revBy));
    const ph = ids.map(() => '?').join(',');
    const journal = this.all(`SELECT jl.account_code account, jl.tafzili_type tafziliType, jl.tafzili_id tafziliId,
        SUM(jl.debit_rials-jl.credit_rials) net FROM journal_lines jl JOIN journal_entries je ON je.id=jl.entry_id
      WHERE je.document_id IN (${ph}) GROUP BY 1,2,3 HAVING SUM(jl.debit_rials-jl.credit_rials)<>0`, ...ids);
    const stock = this.all(`SELECT product_id productId, SUM(qty) qty, SUM(amount_rials) amount FROM stock_movements
      WHERE document_id IN (${ph}) GROUP BY product_id HAVING SUM(qty)<>0 OR SUM(amount_rials)<>0`, ...ids);
    return { journal, stock };
  }
  voidedEffectUncancelled(documentId: number | null): boolean {
    if (!documentId) return false;
    const d = this.one('SELECT status, doc_type FROM documents WHERE id=?', documentId);
    if (!d || !['void', 'reversed'].includes(d.status) || String(d.doc_type).endsWith('_reversal')) return false;
    const net = this.voidedNetEffect(documentId);
    return net.journal.length > 0 || net.stock.length > 0;
  }
  repairVoidedDocument(documentId: number): number {
    const origDoc = this.one('SELECT doc_type FROM documents WHERE id=?', documentId);
    if (origDoc) this.requirePerm(this.docModule(origDoc.doc_type), 'reverse');
    this.requirePerm('journal_docs', 'reverse');
    return this.tx(() => {
      const orig = this.one('SELECT * FROM documents WHERE id=?', documentId);
      if (!orig) throw new Error('document not found');
      if (!['void', 'reversed'].includes(orig.status)) throw new Error('فقط سند ابطال‌شدهٔ بدون سند برگشتی اصلاح می‌شود');
      if (String(orig.doc_type).endsWith('_reversal')) throw new Error('a reversal cannot be reversed');
      const existing = this.one("SELECT id FROM documents WHERE reversal_of=? AND doc_type LIKE '%\\_reversal' ESCAPE '\\' ORDER BY id LIMIT 1", orig.id)
        ?? (orig.reversed_by ? this.one('SELECT id FROM documents WHERE id=?', orig.reversed_by) : null);
      if (!existing) {
        const docId = this.createReversalDocument(orig, today(), orig.void_reason ?? 'اصلاح ابطال بدون سند برگشتی');
        this.audit(this.actor(), 'reverse', 'document', orig.id, 'reversed_by', null, docId);
        return docId;
      }
      const net = this.voidedNetEffect(orig.id);
      if (!net.journal.length && !net.stock.length) return Number(existing.id); // ابطال کامل است؛ تکرار اثر دوم ندارد
      // برگشتی هست ولی اثر ابطال صفر نشده (دادهٔ قدیمی/ناقص): فقط ماندهٔ خالص را برعکس کن.
      const docId = this.insertDocument(orig.doc_type + '_reversal', today(), orig.party_type, orig.party_id,
        { gross: orig.gross_rials, discountAmount: orig.discount_amount_rials, shipping: orig.shipping_rials, freight: orig.freight_rials, total: orig.total_rials },
        orig.id, 'اصلاح ابطال ناقص: صفر کردن اثر باقی‌ماندهٔ سند');
      for (const m of net.stock) {
        const ol = this.one('SELECT * FROM document_lines WHERE document_id=? AND product_id=? ORDER BY id LIMIT 1', orig.id, m.productId);
        const lineId = this.run('INSERT INTO document_lines(document_id,product_id,qty,unit_price_rials,gross_rials,discount_rials,net_rials,cost_rials) VALUES (?,?,?,?,?,0,?,?)',
          docId, m.productId, Math.abs(Number(m.qty)), ol?.unit_price_rials ?? 0, Math.abs(Number(m.amount)), Math.abs(Number(m.amount)), Math.abs(Number(m.amount)));
        this.run('INSERT INTO stock_movements(product_id,document_id,document_line_id,qty,unit_cost_scaled,amount_rials,movement_type) VALUES (?,?,?,?,?,?,?)',
          m.productId, docId, lineId, -Number(m.qty), Number(m.qty) ? Math.round(Math.abs(Number(m.amount)) * COST_SCALE / Math.abs(Number(m.qty))) : 0, -Number(m.amount), 'reversal');
      }
      if (net.journal.length) this.journal(docId, today(), 'اصلاح ابطال ناقص سند ' + orig.id,
        net.journal.map((l: any) => ({ account: l.account, tafziliType: l.tafziliType, tafziliId: l.tafziliId,
          debit: Number(l.net) < 0 ? -Number(l.net) : 0, credit: Number(l.net) > 0 ? Number(l.net) : 0 })));
      this.db.prepare('UPDATE documents SET reversed_by=? WHERE id=?').run(docId, orig.id);
      this.audit(this.actor(), 'reverse', 'document', orig.id, 'reversed_by', Number(existing.id), docId);
      return docId;
    });
  }


  // ---------- پیش‌نویس و ابطال (ابطال سند نهایی فقط با سند برگشتی) ----------
  createDraft(docType: 'purchase' | 'sale', payload: PurchaseInput | SaleInput, dateIso?: string): number {
    this.requirePerm(this.docModule(docType), 'create');
    return this.tx(() => {
      const date = dateIso ?? (payload as any).dateIso ?? today();
      const partyType = docType === 'purchase' ? 'supplier' : ((payload as SaleInput).customerId ? 'customer' : null);
      const partyId = docType === 'purchase' ? (payload as PurchaseInput).supplierId : ((payload as SaleInput).customerId ?? null);
      const id = this.run(`INSERT INTO documents(doc_type,doc_number,date_iso,party_type,party_id,status,payload_json,note)
        VALUES (?,?,?,?,?,'draft',?,?)`, docType, this.nextNumber(docType), date, partyType, partyId,
        JSON.stringify(payload), (payload as any).note ?? null);
      for (const l of payload.lines ?? []) {
        const p = this.getProduct(l.productId);
        const price = l.unitPriceRials ?? p.storePriceRials;
        const { qtyBase, gross } = this.lineQtyAmount(l, p, price);
        this.run(`INSERT INTO document_lines(document_id,product_id,qty,unit_price_rials,gross_rials,discount_rials,net_rials,cost_rials,unit_id,qty_base,invoiced_qty,received_qty)
          VALUES (?,?,?,?,?,0,?,0,?,?,?,?)`, id, p.id, qtyBase, price, gross, gross, l.unitId ?? null, qtyBase,
          l.invoicedQty ?? qtyBase, l.receivedQty ?? qtyBase);
      }
      this.audit(this.actor(), 'create', 'document', id, 'status', null, 'draft');
      return id;
    });
  }
  updateDraft(id: number, payload: PurchaseInput | SaleInput): number {
    const doc = this.one('SELECT * FROM documents WHERE id=?', id);
    if (doc) this.requirePerm(this.docModule(doc.doc_type), 'edit');
    if (!doc || doc.status !== 'draft') throw new Error('فقط پیش‌نویس قابل ویرایش است');
    return this.tx(() => {
      this.db.prepare('DELETE FROM document_lines WHERE document_id=?').run(id);
      this.db.prepare('UPDATE documents SET payload_json=?, party_id=? WHERE id=?').run(JSON.stringify(payload),
        doc.doc_type === 'purchase' ? (payload as PurchaseInput).supplierId : ((payload as SaleInput).customerId ?? null), id);
      for (const l of payload.lines ?? []) {
        const p = this.getProduct(l.productId);
        const price = l.unitPriceRials ?? p.storePriceRials;
        const { qtyBase, gross } = this.lineQtyAmount(l, p, price);
        this.run(`INSERT INTO document_lines(document_id,product_id,qty,unit_price_rials,gross_rials,discount_rials,net_rials,cost_rials,unit_id,qty_base,invoiced_qty,received_qty)
          VALUES (?,?,?,?,?,0,?,0,?,?,?,?)`, id, p.id, qtyBase, price, gross, gross, l.unitId ?? null, qtyBase,
          l.invoicedQty ?? qtyBase, l.receivedQty ?? qtyBase);
      }
      this.audit(this.actor(), 'update', 'document', id, 'payload_json', doc.payload_json, JSON.stringify(payload));
      return id;
    });
  }
  deleteDraft(id: number): void {
    const doc = this.one('SELECT * FROM documents WHERE id=?', id);
    if (doc) this.requirePerm(this.docModule(doc.doc_type), 'delete_draft');
    if (!doc || doc.status !== 'draft') throw new Error('فقط پیش‌نویس قابل حذف است');
    this.tx(() => {
      this.db.prepare('DELETE FROM document_lines WHERE document_id=?').run(id);
      this.db.prepare('DELETE FROM documents WHERE id=?').run(id);
      this.audit(this.actor(), 'delete', 'document', id, 'status', 'draft', null);
    });
  }
  /** نهایی کردن پیش‌نویس: اثر موجودی و حساب دقیقاً یک بار، در همان مسیر ثبت نهایی. */
  finalizeDraft(id: number): number {
    const doc = this.one('SELECT * FROM documents WHERE id=?', id);
    if (!doc) throw new Error('document not found');
    if (doc.status !== 'draft') throw new Error('سند پیش‌نویس نیست؛ نهایی‌سازی دوباره ممکن نیست');
    this.requirePerm(this.docModule(doc.doc_type), 'finalize');
    const payload = JSON.parse(doc.payload_json ?? '{}');
    this.withBypass(() => this.deleteDraft(id));
    const finalId = doc.doc_type === 'purchase' ? this.postPurchase(payload) : this.postSale(payload);
    this.audit(this.actor(), 'finalize', 'document', finalId, 'status', 'draft', 'posted');
    return finalId;
  }
  voidDocument(id: number, reason?: string): void {
    const doc = this.one('SELECT * FROM documents WHERE id=?', id);
    if (doc) this.requirePerm(this.docModule(doc.doc_type), 'void');
    this.requirePerm('journal_docs', 'void');
    if (!doc) throw new Error('document not found');
    if (doc.status === 'posted') throw new Error('سند نهایی مستقیم باطل نمی‌شود؛ اول سند برگشتی ثبت کنید');
    if (doc.status === 'void') throw new Error('سند قبلاً باطل شده است');
    this.tx(() => {
      this.db.prepare("UPDATE documents SET status='void', void_reason=?, voided_at=datetime('now'), voided_by=? WHERE id=?")
        .run(reason?.trim() || doc.void_reason || null, this.actor(), id);
      this.audit(this.actor(), 'void', 'document', id, 'status', doc.status, 'void');
      if (reason?.trim()) this.audit(this.actor(), 'void', 'document', id, 'void_reason', doc.void_reason ?? null, reason.trim());
    });
  }
  listDrafts() { return this.all("SELECT * FROM documents WHERE status='draft' ORDER BY id DESC"); }

  // ---------- treasury ----------
  // ---------- چک: بانک، حساب، دسته‌چک، چرخه عمر ----------
  };
}
