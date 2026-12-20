import type { Db } from '../db';
import { COST_SCALE, assertInt, lineAmountRials, scaledCostPerQty } from '../../shared/format';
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

/** هزینه، دریافت/پرداخت طرف حساب، تخصیص پرداخت و مانده‌ها. */
export function PaymentsMixin(Base: typeof ServiceCore): any {
  return class extends Base {
    // روش‌های حوزه‌های دیگر روی همین نمونه‌اند؛ تایپ دقیق در هسته است.
    [key: string]: any;
  recordExpense(input: { category?: string; expenseCategoryId?: number; amountRials: number; payment: PaymentInput; dateIso?: string; note?: string }): number {
    this.requirePerm('payments', 'create');
    this.checkPaymentCap(input.amountRials);
    return this.tx(() => {
      const date = input.dateIso ?? today();
      this.checkDocDate(date);
      if (input.payment.amountRials !== input.amountRials) throw new Error('expense payment must equal amount');
      // هر دستهٔ هزینه حساب معین خودش را دارد (جدول expense_categories)؛ دستهٔ متنی تازه خودکار ساخته می‌شود.
      const cat = this.resolveExpenseCategory(input.expenseCategoryId, input.category);
      const docId = this.insertDocument('expense', date, null, null, { total: input.amountRials }, null, input.note);
      this.run('INSERT INTO expenses(document_id,category,amount_rials,date_iso,note,expense_category_id) VALUES (?,?,?,?,?,?)', docId, cat.name, input.amountRials, date, input.note ?? null, cat.id);
      this.recordPayments(docId, null, null, date, [input.payment]);
      this.journal(docId, date, 'هزینه: ' + cat.name, [
        { account: cat.account_code, debit: input.amountRials }, { ...this.paymentAccount(input.payment), credit: input.amountRials }]);
      return docId;
    });
  }
  recordPartyPayment(input: { partyType: 'customer' | 'supplier'; partyId: number; payment: PaymentInput; dateIso?: string;
    allocations?: { documentId: number; amountRials: number }[] }): number {
    this.requirePerm('payments', 'create');
    this.checkPaymentCap(input.payment.amountRials);
    return this.tx(() => {
      const date = input.dateIso ?? today();
      this.checkDocDate(date);
      const allocTotal = (input.allocations ?? []).reduce((s, a) => s + a.amountRials, 0);
      if (allocTotal > input.payment.amountRials) throw new Error('جمع تخصیص از مبلغ پرداخت بیشتر است');
      const docId = this.insertDocument(input.partyType === 'customer' ? 'customer_receipt' : 'supplier_payment', date, input.partyType, input.partyId, { total: input.payment.amountRials }, null);
      this.recordPayments(docId, input.partyType, input.partyId, date, [input.payment]);
      const payment = this.one('SELECT id FROM payments WHERE document_id=? ORDER BY id DESC', docId);
      for (const a of input.allocations ?? []) this.allocatePaymentInternal(payment.id, a.documentId, a.amountRials);
      if (input.partyType === 'customer') this.journal(docId, date, 'دریافت از مشتری', [
        input.payment.method === 'offset' ? { account: this.acc('sales_discounts'), debit: input.payment.amountRials }
          : { ...this.paymentAccount(input.payment), debit: input.payment.amountRials },
        { account: this.acc('receivable'), tafziliType: 'customer', tafziliId: input.partyId, credit: input.payment.amountRials }]);
      else this.journal(docId, date, 'پرداخت به تأمین‌کننده', [
        { account: this.acc('payable'), tafziliType: 'supplier', tafziliId: input.partyId, debit: input.payment.amountRials },
        { ...this.paymentAccount(input.payment), credit: input.payment.amountRials }]);
      return docId;
    });
  }
  allocatePaymentInternal(paymentId: number, documentId: number, amountRials: number): void {
    assertInt(amountRials, 'amountRials');
    if (amountRials <= 0) throw new Error('مبلغ تخصیص باید مثبت باشد');
    const payment = this.one('SELECT * FROM payments WHERE id=?', paymentId);
    if (!payment) throw new Error('پرداخت وجود ندارد');
    const target = this.one('SELECT status FROM documents WHERE id=?', documentId);
    if (target && ['reversed', 'void', 'draft'].includes(target.status)) throw new Error('به فاکتور برگشت‌خورده، باطل یا پیش‌نویس نمی‌شود پرداخت تخصیص داد');
    const allocated = Number(this.one(`SELECT COALESCE(SUM(pa.amount_rials),0) v FROM payment_allocations pa JOIN documents d ON d.id=pa.document_id
      WHERE pa.payment_id=? AND d.status NOT IN ('reversed','void')`, paymentId).v);
    if (allocated + amountRials > payment.amount_rials) throw new Error('تخصیص از مانده علی‌الحساب پرداخت بیشتر است');
    const bal = this.invoiceBalance(documentId);
    if (amountRials > bal.balanceRials) throw new Error('تخصیص از مانده فاکتور بیشتر است');
    this.db.prepare(`INSERT INTO payment_allocations(payment_id,document_id,amount_rials) VALUES (?,?,?)
      ON CONFLICT(payment_id,document_id) DO UPDATE SET amount_rials=amount_rials+excluded.amount_rials`)
      .run(paymentId, documentId, amountRials);
    this.audit(this.actor(), 'allocate', 'payment', paymentId, 'document_id', null, documentId);
  }
  /** تخصیص بعدی پرداخت علی‌الحساب به یک یا چند فاکتور. */
  allocatePayment(paymentId: number, allocations: { documentId: number; amountRials: number }[]): void {
    this.requirePerm('payments', 'edit');
    this.tx(() => { for (const a of allocations) this.allocatePaymentInternal(paymentId, a.documentId, a.amountRials); });
  }
  unallocatedPayments(partyType?: string, partyId?: number) {
    // تخصیص به فاکتور برگشت‌خورده/باطل آزاد حساب می‌شود؛ پرداختی که سند خودش برگشت خورده اصلاً حساب نمی‌شود.
    const live = `COALESCE((SELECT SUM(pa.amount_rials) FROM payment_allocations pa JOIN documents d ON d.id=pa.document_id
      WHERE pa.payment_id=p.id AND d.status NOT IN ('reversed','void')),0)`;
    return this.all(`SELECT p.*, p.amount_rials - ${live} unallocated_rials
      FROM payments p LEFT JOIN documents pd ON pd.id=p.document_id
      WHERE p.amount_rials > ${live} AND COALESCE(pd.status,'posted') NOT IN ('reversed','void')
      ${partyType ? 'AND p.party_type=?' : ''} ${partyId ? 'AND p.party_id=?' : ''} ORDER BY p.date_iso DESC`,
      ...[partyType, partyId].filter(x => x !== undefined));
  }
  invoiceBalance(documentId: number) {
    const doc = this.one('SELECT * FROM documents WHERE id=?', documentId);
    if (!doc) throw new Error('document not found');
    const allocated = Number(this.one(`SELECT COALESCE(SUM(pa.amount_rials),0) v FROM payment_allocations pa
      JOIN payments p ON p.id=pa.payment_id LEFT JOIN documents pd ON pd.id=p.document_id
      WHERE pa.document_id=? AND COALESCE(pd.status,'posted') NOT IN ('reversed','void')`, documentId).v);
    const chequeAllocated = Number(this.one(`SELECT COALESCE(SUM(amount_rials),0) v FROM cheques
      WHERE document_id=? AND status IN ('issued','paid')`, documentId).v);
    const returnType = doc.doc_type === 'purchase' ? 'purchase_return' : doc.doc_type === 'sale' ? 'sales_return' : null;
    const returned = returnType ? Number(this.one(`SELECT COALESCE(SUM(total_rials),0) v FROM documents
      WHERE doc_type=? AND reversal_of=? AND status='posted'`, returnType, documentId).v) : 0;
    const settled = allocated + chequeAllocated + returned;
    const balance = doc.total_rials - settled;
    return { documentId, totalRials: doc.total_rials, allocatedRials: allocated, chequeRials: chequeAllocated,
      returnedRials: returned, balanceRials: balance,
      status: balance <= 0 ? 'settled' : settled > 0 ? 'partial' : 'unsettled' };
  }
  unsettledInvoices(partyType: 'supplier' | 'customer' = 'supplier', asOfIso = today()) {
    this.requirePerm('reports', 'view');
    const docType = partyType === 'supplier' ? 'purchase' : 'sale';
    return this.all(`SELECT d.*, s.name party_name FROM documents d
      LEFT JOIN ${partyType === 'supplier' ? 'suppliers' : 'customers'} s ON s.id=d.party_id
      WHERE d.doc_type=? AND d.status='posted' ORDER BY COALESCE(d.due_date_iso,d.date_iso)`, docType)
      .map(d => ({ ...d, ...this.invoiceBalance(d.id),
        overdue: (d.due_date_iso ?? d.date_iso) < asOfIso }))
      .filter(d => d.balanceRials > 0);
  }
  agingReport(partyType: 'supplier' | 'customer' = 'supplier', asOfIso = today()) {
    this.requirePerm('reports', 'view');
    const buckets = { current: 0, d1_30: 0, d31_60: 0, d61_90: 0, over90: 0 };
    for (const inv of this.unsettledInvoices(partyType, asOfIso)) {
      const due = inv.due_date_iso ?? inv.date_iso;
      const days = Math.floor((new Date(asOfIso).getTime() - new Date(due).getTime()) / 86400000);
      if (days <= 0) buckets.current += inv.balanceRials;
      else if (days <= 30) buckets.d1_30 += inv.balanceRials;
      else if (days <= 60) buckets.d31_60 += inv.balanceRials;
      else if (days <= 90) buckets.d61_90 += inv.balanceRials;
      else buckets.over90 += inv.balanceRials;
    }
    return buckets;
  }
  /** یادآوری هنگام باز شدن برنامه: سررسید فاکتور و چک و معوق‌ها. */
  startupReminders(asOfIso = today()) {
    const days = Number(this.getSetting('cheque_reminder_days', '3'));
    const until = new Date(new Date(asOfIso + 'T12:00:00').getTime() + days * 86400000).toISOString().slice(0, 10);
    const invoices = this.unsettledInvoices('supplier', asOfIso)
      .filter(i => (i.due_date_iso ?? i.date_iso) <= until);
    const cheques = this.chequeAlerts(days, asOfIso);
    const suggestions = this.listPriceSuggestions('pending');
    const siteOrders = this.listSiteOrders().filter((o: any) => ['pending', 'needs_decision'].includes(o.effectiveStatus));
    return { reminderDays: days, invoices, cheques, priceSuggestions: suggestions, siteOrders,
      overdueInvoices: invoices.filter(i => i.overdue), overdueCheques: cheques.filter((c: any) => c.due_date_iso < asOfIso) };
  }

  // ---------- reports ----------
  trialBalance() {
    this.requirePerm('accounting', 'view');
    return this.all(`SELECT a.code, a.name, COALESCE(SUM(jl.debit_rials),0) debit, COALESCE(SUM(jl.credit_rials),0) credit
      FROM accounts a LEFT JOIN journal_lines jl ON jl.account_code=a.code WHERE COALESCE(a.level,3)=3 GROUP BY a.code ORDER BY a.code`)
      .map(r => ({ code: r.code, name: r.name, debit: Number(r.debit), credit: Number(r.credit), balance: Number(r.debit) - Number(r.credit) }));
  }
  journalTotals(): { debit: number; credit: number } {
    const r = this.one('SELECT COALESCE(SUM(debit_rials),0) d, COALESCE(SUM(credit_rials),0) c FROM journal_lines');
    return { debit: Number(r.d), credit: Number(r.c) };
  }
  partyBalanceRaw(partyType: 'customer' | 'supplier', partyId: number): number {
    const account = partyType === 'customer' ? '1030' : '2010';
    const r = this.one('SELECT COALESCE(SUM(debit_rials-credit_rials),0) b FROM journal_lines WHERE account_code=? AND tafzili_type=? AND tafzili_id=?', account, partyType, partyId);
    const v = partyType === 'customer' ? Number(r.b) : -Number(r.b); return v === 0 ? 0 : v; // positive = they owe us / we owe them
  }
  partyBalance(partyType: 'customer' | 'supplier', partyId: number): number {
    this.requireSensitive('view_party_balances');
    return this.partyBalanceRaw(partyType, partyId);
  }
  salesReport(fromIso = '0000-01-01', toIso = '9999-12-31') {
    this.requirePerm('reports', 'view');
    const r = this.one(`SELECT COUNT(*) n, COALESCE(SUM(total_rials),0) total, COALESCE(SUM(gross_rials),0) gross FROM documents
      WHERE doc_type='sale' AND status='posted' AND date_iso BETWEEN ? AND ?`, fromIso, toIso);
    const cogs = this.one(`SELECT COALESCE(SUM(dl.cost_rials),0) c FROM document_lines dl JOIN documents d ON d.id=dl.document_id
      WHERE d.doc_type='sale' AND d.status='posted' AND d.date_iso BETWEEN ? AND ?`, fromIso, toIso);
    return { count: Number(r.n), totalRials: Number(r.total), grossRials: Number(r.gross), cogsRials: this.hasSensitive('view_product_profit') ? Number(cogs.c) : 0 };
  }
  getDocument(id: number) {
    const doc = this.one('SELECT * FROM documents WHERE id=?', id);
    if (!doc) throw new Error('document not found');
    return { ...doc, lines: this.all(`SELECT dl.*, p.name product_name, p.unit FROM document_lines dl JOIN products p ON p.id=dl.product_id WHERE dl.document_id=?`, id) };
  }
  /** دادهٔ فیش چاپی؛ فقط خواندنی و از خود فاکتور ثبت‌شده (هیچ عددی دوباره حساب و ذخیره نمی‌شود). */
  getReceipt(id: number) {
    const doc = this.one('SELECT * FROM documents WHERE id=?', id);
    if (!doc) throw new Error('فاکتور پیدا نشد');
    if (!['sale', 'sales_return'].includes(String(doc.doc_type))) throw new Error('فیش فقط برای فروش و مرجوعی فروش است');
    const lines = this.all(`SELECT dl.*, p.name product_name, p.unit FROM document_lines dl JOIN products p ON p.id=dl.product_id
      WHERE dl.document_id=? ORDER BY dl.id`, id);
    // سفارش سایت: نام کمپین/کد تخفیف از دادهٔ خود سایت؛ اگر نبود، نامی چاپ نمی‌شود.
    const so = this.one('SELECT payload_json FROM site_orders WHERE document_id=? LIMIT 1', id);
    let payload: any = null; try { payload = so?.payload_json ? JSON.parse(String(so.payload_json)) : null; } catch { payload = null; }
    const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, 40) : null);
    const items: any[] = Array.isArray(payload?.items) ? payload.items : (Array.isArray(payload?.lines) ? payload.lines : []);
    const docLabel = payload ? (str(payload.campaignName) ?? str(payload.campaign?.name) ?? str(payload.couponCode) ?? str(payload.coupon?.code) ?? str(payload.discountCode)) : null;
    const fromSite = !!payload;
    const outLines = lines.map((l: any, i: number) => {
      const it = items[i] ?? {};
      const label = fromSite ? (str(it.campaignName) ?? str(it.campaign?.name) ?? (it.isPuzzleTime || it.puzzleTime ? 'پازل تایم' : null)) : null;
      const disc = fromSite ? Number(l.discount_rials) : 0;
      return {
        name: String(l.product_name), qty: Number(l.qty), unit: l.unit === 'weight' ? 'weight' : 'count',
        unitPriceRials: Number(l.unit_price_rials), grossRials: Number(l.gross_rials), discountRials: disc,
        discountLabel: label, discountPct: disc > 0 && Number(l.gross_rials) > 0 ? Math.round((disc * 100) / Number(l.gross_rials)) : null,
      };
    });
    const lineGross = outLines.reduce((a: number, l: any) => a + l.grossRials, 0);
    const lineDisc = outLines.reduce((a: number, l: any) => a + l.discountRials, 0);
    const shipping = Number(doc.shipping_rials) || 0;
    // تخفیف کل فاکتور = آنچه بین جمع کالاها و قابل پرداخت هست، منهای تخفیف ردیفی‌ای که جدا چاپ شد.
    const invoiceDisc = lineGross + shipping - Number(doc.total_rials) - lineDisc;
    const pct = Number(doc.discount_percent_bp) || 0;
    const invoiceLabel = fromSite ? docLabel : (pct > 0 && !Number(doc.discount_amount_rials) ? `${pct % 100 ? pct / 100 : pct / 100}٪` : null);
    const pays = this.all("SELECT method, amount_rials FROM payments WHERE document_id=?", id);
    const party = doc.party_type === 'customer' && doc.party_id ? this.one('SELECT id, name FROM customers WHERE id=?', doc.party_id) : null;
    const cashier = doc.created_by ? this.one('SELECT name FROM users WHERE id=?', doc.created_by) : null;
    let time: string | null = null;
    try {
      const d = new Date(String(doc.created_at).replace(' ', 'T') + 'Z');
      if (!Number.isNaN(d.getTime())) time = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Tehran', hour: '2-digit', minute: '2-digit', hour12: false }).format(d);
    } catch { time = null; }
    return {
      docType: String(doc.doc_type), docNumber: Number(doc.doc_number), dateIso: String(doc.date_iso), time,
      cashier: cashier ? String(cashier.name) : null, customer: party ? String(party.name) : null,
      storePhone: this.rawSetting('store_phone') || null,
      lines: outLines, grossRials: Number(doc.gross_rials) || lineGross, lineDiscountRials: lineDisc,
      invoiceDiscountRials: invoiceDisc, invoiceDiscountLabel: invoiceLabel,
      shippingRials: shipping > 0 || fromSite ? shipping : null, totalRials: Number(doc.total_rials),
      methods: pays.map((p: any) => String(p.method)), paidRials: pays.reduce((a: number, p: any) => a + Number(p.amount_rials), 0),
      points: party && doc.doc_type === 'sale' ? this.clubPoints(Number(party.id), id) : null,
    };
  }
  /** امتیاز باشگاه: هر ۱۰۰ هزار تومان (۱٬۰۰۰٬۰۰۰ ریال) خرید قطعی یک امتیاز؛ مرجوعی کم می‌کند.
   * فقط از فاکتورهای ثبت‌شده حساب می‌شود و در دفاتر اثری ندارد. */
  clubPoints(customerId: number, docId?: number) {
    const per = 1_000_000;
    const rows = this.all(`SELECT id, doc_type, total_rials FROM documents WHERE party_type='customer' AND party_id=?
      AND doc_type IN ('sale','sales_return') AND status IN ('posted','permanent')`, customerId);
    let balance = 0, earned = 0;
    for (const r of rows) {
      const pts = Math.floor(Number(r.total_rials) / per);
      balance += r.doc_type === 'sale' ? pts : -pts;
      if (docId && Number(r.id) === docId) earned = pts;
    }
    return { earned, balance: Math.max(0, balance) };
  }
  listDocuments(limit = 100) { return this.all('SELECT * FROM documents ORDER BY id DESC LIMIT ?', limit); }

  // ---------- read APIs for dashboard / reports / statements (no logic change) ----------
  };
}
