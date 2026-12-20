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

/** داشبورد و گزارش‌ها. */
export function ReportsMixin(Base: typeof ServiceCore): any {
  return class extends Base {
    // روش‌های حوزه‌های دیگر روی همین نمونه‌اند؛ تایپ دقیق در هسته است.
    [key: string]: any;
  dashboardStats(dateIso = today()) {
    this.requirePerm('dashboard', 'view');
    const sum = (sql: string, ...p: any[]) => Number(this.one(sql, ...p).v ?? 0);
    const day = (type: string) => sum("SELECT COALESCE(SUM(total_rials),0) v FROM documents WHERE doc_type=? AND status='posted' AND date_iso=?", type, dateIso);
    const products = this.listProducts();
    return {
      dateIso,
      salesToday: day('sale'), salesCountToday: sum("SELECT COUNT(*) v FROM documents WHERE doc_type='sale' AND status='posted' AND date_iso=?", dateIso),
      purchasesToday: day('purchase'),
      receiptsToday: sum("SELECT COALESCE(SUM(amount_rials),0) v FROM payments WHERE date_iso=? AND party_type='customer'", dateIso),
      productCount: products.length,
      stockValueRials: products.reduce((s: any, p: any) => s + p.stockValueRials, 0),
      lowStockCount: this.lowStock().length,
      chequeAlerts: this.chequeAlerts(7, dateIso).length,
      trial: this.trialBalance(),
    };
  }
  /** Daily sales totals + cogs for the last N days ending at toIso (real documents only). */
  salesSeries(days = 30, toIso = today()) {
    this.requirePerm('dashboard', 'view');
    const rows = this.all(`SELECT d.date_iso, COALESCE(SUM(d.total_rials),0) total, COUNT(*) n,
      COALESCE((SELECT SUM(dl.cost_rials) FROM document_lines dl JOIN documents d2 ON d2.id=dl.document_id
        WHERE d2.doc_type='sale' AND d2.status='posted' AND d2.date_iso=d.date_iso),0) cogs
      FROM documents d WHERE d.doc_type='sale' AND d.status='posted' AND d.date_iso<=? AND d.date_iso>date(?,?)
      GROUP BY d.date_iso ORDER BY d.date_iso`, toIso, toIso, `-${days} days`);
    const byDate = new Map(rows.map((r: any) => [r.date_iso, r]));
    const out: { dateIso: string; totalRials: number; cogsRials: number; count: number }[] = [];
    for (let i = days - 1; i >= 0; i--) {
      const d = new Date(new Date(toIso + 'T12:00:00').getTime() - i * 86400000).toISOString().slice(0, 10);
      const r = byDate.get(d);
      out.push({ dateIso: d, totalRials: Number(r?.total ?? 0), cogsRials: Number(r?.cogs ?? 0), count: Number(r?.n ?? 0) });
    }
    return out;
  }
  bestSellers(fromIso = '0000-01-01', toIso = '9999-12-31', limit = 10) {
    this.requirePerm('reports', 'view');
    return this.all(`SELECT p.id, p.name, p.unit, SUM(dl.qty) qty, SUM(dl.net_rials) net, SUM(dl.cost_rials) cost
      FROM document_lines dl JOIN documents d ON d.id=dl.document_id JOIN products p ON p.id=dl.product_id
      WHERE d.doc_type='sale' AND d.status='posted' AND d.date_iso BETWEEN ? AND ?
      GROUP BY p.id ORDER BY net DESC LIMIT ?`, fromIso, toIso, limit)
      .map((r: any) => ({ id: r.id, name: r.name, unit: r.unit, qty: Number(r.qty), netRials: Number(r.net), costRials: Number(r.cost) }));
  }
  journalList(limit = 500) {
    this.requirePerm('accounting', 'view');
    return this.all(`SELECT je.id entry_id, je.document_id, je.date_iso, je.description, d.doc_type, d.doc_number,
      jl.account_code, a.name account_name, jl.tafzili_type, jl.tafzili_id, jl.debit_rials, jl.credit_rials
      FROM journal_entries je JOIN journal_lines jl ON jl.entry_id=je.id
      JOIN accounts a ON a.code=jl.account_code LEFT JOIN documents d ON d.id=je.document_id
      ORDER BY je.date_iso DESC, je.id DESC, jl.id LIMIT ?`, limit);
  }
  partyStatement(partyType: 'customer' | 'supplier', partyId: number) {
    const account = partyType === 'customer' ? '1030' : '2010';
    const rows = this.all(`SELECT je.date_iso, je.description, je.document_id, d.doc_type, d.doc_number, jl.debit_rials, jl.credit_rials
      FROM journal_lines jl JOIN journal_entries je ON je.id=jl.entry_id LEFT JOIN documents d ON d.id=je.document_id
      WHERE jl.account_code=? AND jl.tafzili_type=? AND jl.tafzili_id=? ORDER BY je.date_iso, je.id, jl.id`, account, partyType, partyId);
    let bal = 0;
    return rows.map((r: any) => { bal += Number(r.debit_rials) - Number(r.credit_rials); return { ...r, balance: partyType === 'customer' ? bal : -bal }; });
  }
  listPayments(limit = 300) {
    return this.all(`SELECT p.*, b.name bank_name, d.doc_type, d.doc_number FROM payments p
      LEFT JOIN bank_accounts b ON b.id=p.bank_account_id LEFT JOIN documents d ON d.id=p.document_id
      ORDER BY p.date_iso DESC, p.id DESC LIMIT ?`, limit);
  }
  // ---------- کالا و تأمین‌کننده: بارکد، کد تأمین‌کننده، واحد، تاریخچه ----------
  addProductBarcode(productId: number, barcode: string, note?: string): number {
    this.requirePerm('products', 'edit');
    const id = this.run('INSERT INTO product_barcodes(product_id,barcode,note) VALUES (?,?,?)', productId, barcode.trim(), note ?? null);
    this.audit(this.actor(), 'create', 'product_barcode', id, 'barcode', null, barcode);
    return id;
  }
  removeProductBarcode(id: number): void {
    this.requirePerm('products', 'edit');
    this.db.prepare('DELETE FROM product_barcodes WHERE id=?').run(id);
    this.audit(this.actor(), 'delete', 'product_barcode', id);
  }
  listProductBarcodes(productId: number) { return this.all('SELECT * FROM product_barcodes WHERE product_id=? ORDER BY id', productId); }
  setSupplierProduct(supplierId: number, productId: number, supplierCode?: string): void {
    this.requirePerm('purchases', 'edit');
    this.db.prepare(`INSERT INTO supplier_products(supplier_id,product_id,supplier_code) VALUES (?,?,?)
      ON CONFLICT(supplier_id,product_id) DO UPDATE SET supplier_code=excluded.supplier_code`)
      .run(supplierId, productId, supplierCode ?? null);
    this.audit(this.actor(), 'update', 'supplier_product', productId, 'supplier_code', null, supplierCode);
  }
  listSupplierProducts(supplierId?: number) {
    return this.all(`SELECT sp.*, p.name product_name, s.name supplier_name FROM supplier_products sp
      JOIN products p ON p.id=sp.product_id JOIN suppliers s ON s.id=sp.supplier_id
      ${supplierId ? 'WHERE sp.supplier_id=?' : ''} ORDER BY s.name, p.name`, ...(supplierId ? [supplierId] : []));
  }
  /** جستجوی کالا با نام، هر بارکد، یا کد کالای تأمین‌کننده. */
  findProducts(query: string, supplierId?: number) {
    const q = `%${query.trim()}%`;
    return this.all(`SELECT DISTINCT p.id FROM products p
      LEFT JOIN product_barcodes pb ON pb.product_id=p.id
      LEFT JOIN supplier_products sp ON sp.product_id=p.id ${supplierId ? 'AND sp.supplier_id=' + Number(supplierId) : ''}
      WHERE p.active=1 AND (p.name LIKE ? OR p.barcode LIKE ? OR pb.barcode LIKE ? OR sp.supplier_code LIKE ?)
      ORDER BY p.name LIMIT 50`, q, q, q, q).map((r: any) => this.getProduct(r.id));
  }
  listUnits() { return this.all('SELECT * FROM units WHERE active=1 ORDER BY kind, base_factor, name'); }
  createUnit(input: { name: string; kind: 'count' | 'weight' | 'pack'; baseFactor: number }): number {
    this.requirePerm('products', 'create');
    assertInt(input.baseFactor, 'baseFactor');
    if (input.baseFactor <= 0) throw new Error('ضریب تبدیل باید مثبت باشد');
    const id = this.run('INSERT INTO units(name,kind,base_factor) VALUES (?,?,?)', input.name.trim(), input.kind, input.baseFactor);
    this.audit(this.actor(), 'create', 'unit', id, 'name', null, input.name);
    return id;
  }
  setProductUnits(productId: number, units: { unitId: number; purchaseDefault?: boolean; saleDefault?: boolean }[]): void {
    this.requirePerm('products', 'edit');
    this.tx(() => {
      this.db.prepare('DELETE FROM product_units WHERE product_id=?').run(productId);
      for (const u of units) this.run('INSERT INTO product_units(product_id,unit_id,is_purchase_default,is_sale_default) VALUES (?,?,?,?)',
        productId, u.unitId, u.purchaseDefault ? 1 : 0, u.saleDefault ? 1 : 0);
    });
  }
  listProductUnits(productId: number) {
    return this.all(`SELECT pu.*, u.name, u.kind, u.base_factor FROM product_units pu JOIN units u ON u.id=pu.unit_id
      WHERE pu.product_id=? ORDER BY u.base_factor`, productId);
  }
  supplierHistory(supplierId: number) {
    return {
      supplier: this.one('SELECT * FROM suppliers WHERE id=?', supplierId),
      balanceRials: this.hasSensitive('view_party_balances') ? this.partyBalanceRaw('supplier', supplierId) : 0,
      statement: this.partyStatement('supplier', supplierId),
      purchases: this.all(`SELECT * FROM documents WHERE doc_type='purchase' AND party_type='supplier' AND party_id=? ORDER BY date_iso DESC, id DESC`, supplierId)
        .map((d: any) => ({ ...d, balance: this.invoiceBalance(d.id) })),
      payments: this.all(`SELECT * FROM payments WHERE party_type='supplier' AND party_id=? ORDER BY date_iso DESC, id DESC`, supplierId),
      cheques: this.listCheques({ partyId: supplierId }),
    };
  }
  customerHistory(customerId: number) {
    return {
      customer: this.one('SELECT * FROM customers WHERE id=?', customerId),
      balanceRials: this.hasSensitive('view_party_balances') ? this.partyBalanceRaw('customer', customerId) : 0,
      statement: this.partyStatement('customer', customerId),
      sales: this.all(`SELECT * FROM documents WHERE doc_type='sale' AND party_type='customer' AND party_id=? ORDER BY date_iso DESC, id DESC`, customerId),
      payments: this.all(`SELECT * FROM payments WHERE party_type='customer' AND party_id=? ORDER BY date_iso DESC, id DESC`, customerId),
      cheques: this.listCheques({ partyId: customerId }),
    };
  }

  // ---------- گزارش‌های خرید و چک ----------
  purchaseReport(fromIso = '0000-01-01', toIso = '9999-12-31', groupBy: 'supplier' | 'product' | 'period' = 'supplier') {
    this.requirePerm('reports', 'view');
    if (groupBy === 'product') return this.all(`SELECT p.id, p.name, SUM(dl.qty) qty, SUM(dl.gross_rials) gross,
      SUM(dl.discount_rials) discount, SUM(dl.freight_rials) freight, SUM(dl.vat_rials) vat, SUM(dl.net_rials) net, COUNT(DISTINCT d.id) docs
      FROM document_lines dl JOIN documents d ON d.id=dl.document_id JOIN products p ON p.id=dl.product_id
      WHERE d.doc_type='purchase' AND d.status='posted' AND d.date_iso BETWEEN ? AND ? GROUP BY p.id ORDER BY net DESC`, fromIso, toIso);
    if (groupBy === 'period') return this.all(`SELECT substr(date_iso,1,7) period, COUNT(*) docs, SUM(gross_rials) gross,
      SUM(discount_amount_rials) discount, SUM(freight_rials) freight, SUM(vat_rials) vat, SUM(total_rials) total
      FROM documents WHERE doc_type='purchase' AND status='posted' AND date_iso BETWEEN ? AND ?
      GROUP BY period ORDER BY period`, fromIso, toIso);
    return this.all(`SELECT s.id, s.name, COUNT(*) docs, SUM(d.gross_rials) gross, SUM(d.discount_amount_rials) discount,
      SUM(d.freight_rials) freight, SUM(d.vat_rials) vat, SUM(d.total_rials) total
      FROM documents d JOIN suppliers s ON s.id=d.party_id
      WHERE d.doc_type='purchase' AND d.status='posted' AND d.date_iso BETWEEN ? AND ?
      GROUP BY s.id ORDER BY total DESC`, fromIso, toIso);
  }
  priceHistory(productId?: number) {
    this.requirePerm('reports', 'view');
    this.requireSensitive('view_purchase_price');
    return this.all(`SELECT dl.product_id, p.name product_name, d.party_id supplier_id, s.name supplier_name,
      d.date_iso, d.doc_number, dl.unit_price_rials, dl.qty, dl.net_rials
      FROM document_lines dl JOIN documents d ON d.id=dl.document_id JOIN products p ON p.id=dl.product_id
      LEFT JOIN suppliers s ON s.id=d.party_id
      WHERE d.doc_type='purchase' AND d.status='posted' ${productId ? 'AND dl.product_id=?' : ''}
      ORDER BY dl.product_id, d.date_iso, d.id`, ...(productId ? [productId] : []));
  }
  inventoryValueReport() {
    this.requirePerm('reports', 'view');
    const products = this.listProducts();
    return { totalRials: products.reduce((s: any, p: any) => s + p.stockValueRials, 0),
      rows: products.map((p: any) => ({ id: p.id, name: p.name, unit: p.unit, stockQty: p.stockQty,
        avgCostScaled: p.avgCostScaled, valueRials: p.stockValueRials, minStock: p.minStock })) };
  }
  reorderSuggestions() {
    this.requirePerm('reports', 'view');
    return this.lowStock().map((p: any) => {
      const minBase = p.unit === 'weight' ? p.minStock * 1000 : p.minStock;
      const preferred = p.preferredSupplierId
        ? this.one('SELECT name FROM suppliers WHERE id=?', p.preferredSupplierId)?.name : null;
      return { productId: p.id, name: p.name, unit: p.unit, stockQty: p.stockQty, minStockBase: minBase,
        suggestedQty: Math.max(minBase * 2 - p.stockQty, minBase), preferredSupplierId: p.preferredSupplierId,
        preferredSupplierName: preferred, lastPurchasePriceRials: p.purchasePriceRials };
    });
  }
  /**
   * دادهٔ تجربهٔ ثبت سریع خرید برای یک تأمین‌کننده:
   * آخرین قیمت/واحد خرید هر کالا از همان تأمین‌کننده، کد کالای تأمین‌کننده،
   * و آخرین فاکتور خرید او برای «کپی از آخرین فاکتور».
   */
  purchaseUxData(supplierId: number) {
    const codes = supplierId
      ? this.all(`SELECT product_id, supplier_code, last_price_rials, last_purchase_date_iso
          FROM supplier_products WHERE supplier_id=?`, supplierId)
      : [];
    const defaults: Record<number, { unitPriceRials: number; unitId: number | null; dateIso: string; docNumber: number }> = {};
    if (supplierId) {
      const rows = this.all(`SELECT dl.product_id, dl.unit_price_rials, dl.unit_id, d.date_iso, d.doc_number
        FROM document_lines dl JOIN documents d ON d.id=dl.document_id
        WHERE d.doc_type='purchase' AND d.status='posted' AND d.party_type='supplier' AND d.party_id=?
        ORDER BY d.date_iso DESC, d.id DESC, dl.id DESC`, supplierId);
      for (const r of rows) if (!defaults[r.product_id])
        defaults[r.product_id] = { unitPriceRials: r.unit_price_rials, unitId: r.unit_id ?? null, dateIso: r.date_iso, docNumber: r.doc_number };
    }
    let lastInvoice: any = null;
    if (supplierId) {
      const doc = this.one(`SELECT * FROM documents WHERE doc_type='purchase' AND status='posted'
        AND party_type='supplier' AND party_id=? ORDER BY date_iso DESC, id DESC LIMIT 1`, supplierId);
      if (doc) lastInvoice = { ...doc, lines: this.all(`SELECT dl.*, p.name product_name, p.unit
        FROM document_lines dl JOIN products p ON p.id=dl.product_id WHERE dl.document_id=? ORDER BY dl.id`, doc.id) };
    }
    if (!this.hasSensitive('view_purchase_price')) {
      for (const c of codes) c.last_price_rials = null;
      for (const d of Object.values(defaults)) d.unitPriceRials = 0;
      if (lastInvoice) for (const l of lastInvoice.lines) l.unit_price_rials = 0;
    }
    return { codes, defaults, lastInvoice };
  }
  discrepancyReport() {
    this.requirePerm('reports', 'view');
    return this.all(`SELECT d.id document_id, d.doc_number, d.date_iso, s.name supplier_name, p.name product_name,
      dl.invoiced_qty, dl.received_qty, dl.received_qty - dl.invoiced_qty diff_qty, dl.unit_price_rials
      FROM document_lines dl JOIN documents d ON d.id=dl.document_id JOIN products p ON p.id=dl.product_id
      LEFT JOIN suppliers s ON s.id=d.party_id
      WHERE d.doc_type='purchase' AND d.status='posted' AND dl.invoiced_qty IS NOT NULL AND dl.received_qty <> dl.invoiced_qty
      ORDER BY d.date_iso DESC`);
  }
  returnsWasteReport(fromIso = '0000-01-01', toIso = '9999-12-31') {
    this.requirePerm('reports', 'view');
    const returns = this.all(`SELECT doc_type, COUNT(*) docs, COALESCE(SUM(total_rials),0) total FROM documents
      WHERE doc_type IN ('sales_return','purchase_return') AND status='posted' AND date_iso BETWEEN ? AND ?
      GROUP BY doc_type`, fromIso, toIso);
    const waste = this.one(`SELECT COALESCE(SUM(debit_rials-credit_rials),0) v FROM journal_lines WHERE account_code='6030'`);
    const movements = this.all(`SELECT movement_type, COUNT(*) n, COALESCE(SUM(qty),0) qty, COALESCE(SUM(amount_rials),0) amount
      FROM stock_movements GROUP BY movement_type ORDER BY movement_type`);
    return { returns, wasteRials: Number(waste.v), movements };
  }
  chequeReport() {
    this.requirePerm('reports', 'view');
    return {
      dashboard: this.chequeDashboard(),
      monthlyCommitments: this.chequeMonthlyCommitments(),
      bounced: this.listCheques({ status: 'bounced' }),
      byStatus: this.all(`SELECT direction, status, COUNT(*) n, SUM(amount_rials) total FROM cheques GROUP BY direction, status ORDER BY direction, status`),
    };
  }
  /** تعدیل انبارگردانی و ضایعات به‌صورت حرکت انبار با سند حسابداری. */
  postStockAdjustment(input: { productId: number; qtyDelta: number; reason: string; kind?: 'adjustment' | 'waste'; dateIso?: string }): number {
    this.requirePerm('warehouse', 'create');
    return this.tx(() => {
      const date = input.dateIso ?? today();
      assertInt(input.qtyDelta, 'qtyDelta');
      if (!input.qtyDelta) throw new Error('مقدار تعدیل صفر است');
      if (!input.reason?.trim()) throw new Error('علت تعدیل/ضایعات الزامی است');
      this.checkDocDate(date);
      const p = this.getProduct(input.productId);
      const stock = this.stockOf(p.id);
      if (input.qtyDelta < 0 && stock.qty + input.qtyDelta < 0) this.requireSensitive('sell_negative_stock');
      const amount = Math.round((Math.abs(input.qtyDelta) * stock.avgCostScaled) / COST_SCALE);
      const docId = this.insertDocument(input.kind === 'waste' ? 'stock_waste' : 'stock_adjustment', date, null, null, { total: amount }, null, input.reason);
      const lineId = this.run(`INSERT INTO document_lines(document_id,product_id,qty,unit_price_rials,gross_rials,discount_rials,net_rials,cost_rials,qty_base)
        VALUES (?,?,?,?,?,0,?,?,?)`, docId, p.id, Math.abs(input.qtyDelta), 0, amount, amount, amount, Math.abs(input.qtyDelta));
      this.run('INSERT INTO stock_movements(product_id,document_id,document_line_id,qty,unit_cost_scaled,amount_rials,movement_type) VALUES (?,?,?,?,?,?,?)',
        p.id, docId, lineId, input.qtyDelta, stock.avgCostScaled, input.qtyDelta > 0 ? amount : -amount,
        input.kind === 'waste' ? 'waste' : 'stock_adjustment');
      if (input.qtyDelta > 0) this.journal(docId, date, 'اصلاح موجودی: ' + input.reason, [
        { account: this.acc('inventory'), debit: amount }, { account: this.acc('inventory_adjustment'), credit: amount }]);
      else this.journal(docId, date, (input.kind === 'waste' ? 'ضایعات: ' : 'کسری انبار: ') + input.reason, [
        { account: this.acc('inventory_shortage'), debit: amount }, { account: this.acc('inventory'), credit: amount }]);
      this.audit(this.actor(), 'create', 'document', docId, 'qty_delta', null, input.qtyDelta);
      this.queueStockSync([p.id], docId);
      return docId;
    });
  }


  // ---------- گزارشات و ناوبری: لیست اسناد، جستجوی سراسری، گزارش‌های گروه‌بندی‌شده ----------
  voidedByName(doc: any): string | null {
    if (!doc.voided_by) return null;
    return this.one('SELECT name FROM users WHERE id=?', doc.voided_by)?.name ?? null;
  }
  partyNameOf(doc: any): string | null {
    if (!doc.party_type || !doc.party_id) return null;
    const table = doc.party_type === 'supplier' ? 'suppliers' : 'customers';
    return this.one(`SELECT name FROM ${table} WHERE id=?`, doc.party_id)?.name ?? null;
  }
  /** سند با طرف حساب، ردیف‌ها، پرداخت‌ها، چک‌های مرتبط و وضعیت تسویه — برای کارت تأیید و مشاهده سند. */
  documentDetail(id: number) {
    const doc = this.getDocument(id);
    const balance = ['purchase', 'sale'].includes(doc.doc_type) ? this.invoiceBalance(id) : null;
    return {
      ...doc, party_name: this.partyNameOf(doc), voided_by_name: this.voidedByName(doc),
      payments: this.all(`SELECT p.*, b.name bank_name FROM payments p
        LEFT JOIN bank_accounts b ON b.id=p.bank_account_id WHERE p.document_id=? ORDER BY p.id`, id),
      allocations: this.all(`SELECT pa.*, p.method, p.date_iso FROM payment_allocations pa
        JOIN payments p ON p.id=pa.payment_id WHERE pa.document_id=? ORDER BY pa.id`, id),
      cheques: this.listCheques({}).filter((c: any) => c.document_id === id),
      balance,
      paidRials: balance ? balance.allocatedRials + balance.chequeRials : doc.total_rials,
      balanceRials: balance ? balance.balanceRials : 0,
      paymentStatus: balance ? balance.status : 'settled',
    };
  }
  /** لیست اسناد با مانده و وضعیت تسویه؛ مبنای لیست فاکتورهای خرید و گزارش‌های سندمحور. */
  documentsList(opts: { docType?: string; fromIso?: string; toIso?: string; partyId?: number;
    status?: string; paymentStatus?: string; query?: string; limit?: number } = {}) {
    const where: string[] = []; const args: any[] = [];
    if (opts.docType) { where.push('d.doc_type=?'); args.push(opts.docType); }
    if (opts.fromIso) { where.push('d.date_iso>=?'); args.push(opts.fromIso); }
    if (opts.toIso) { where.push('d.date_iso<=?'); args.push(opts.toIso); }
    if (opts.partyId) { where.push('d.party_id=?'); args.push(opts.partyId); }
    if (opts.status && opts.status !== 'all') { where.push('d.status=?'); args.push(opts.status); }
    if (opts.query?.trim()) {
      const q = `%${opts.query.trim()}%`;
      where.push(`(CAST(d.doc_number AS TEXT) LIKE ? OR d.supplier_invoice_no LIKE ?
        OR EXISTS (SELECT 1 FROM suppliers s WHERE d.party_type='supplier' AND s.id=d.party_id AND s.name LIKE ?)
        OR EXISTS (SELECT 1 FROM customers c WHERE d.party_type='customer' AND c.id=d.party_id AND c.name LIKE ?)
        OR EXISTS (SELECT 1 FROM document_lines dl JOIN products p ON p.id=dl.product_id
          WHERE dl.document_id=d.id AND p.name LIKE ?))`);
      args.push(q, q, q, q, q);
    }
    const rows = this.all(`SELECT d.* FROM documents d ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
      ORDER BY d.date_iso DESC, d.id DESC LIMIT ?`, ...args, opts.limit ?? 1000);
    const todayIso = today();
    return rows.map((d: any) => {
      const bal = ['purchase', 'sale'].includes(d.doc_type) && d.status === 'posted' ? this.invoiceBalance(d.id) : null;
      return { ...d, party_name: this.partyNameOf(d), voided_by_name: this.voidedByName(d),
        paidRials: bal ? bal.allocatedRials + bal.chequeRials + bal.returnedRials : 0,
        balanceRials: bal ? bal.balanceRials : 0,
        paymentStatus: bal ? bal.status : null,
        overdue: !!(bal && bal.balanceRials > 0 && (d.due_date_iso ?? d.date_iso) < todayIso) };
    }).filter((d: any) => !opts.paymentStatus || opts.paymentStatus === 'all' || d.paymentStatus === opts.paymentStatus
      || (opts.paymentStatus === 'overdue' && d.overdue));
  }
  /** جستجوی سراسری: سند با شماره/شماره فاکتور تأمین‌کننده/نام طرف/نام کالا، کالا، طرف حساب و چک. */
  globalSearch(query: string) {
    const q = query.trim();
    if (!q) return { documents: [], products: [], parties: [], cheques: [] };
    const like = `%${q}%`;
    const documents = this.documentsList({ query: q, limit: 30 });
    const products = this.findProducts(q).slice(0, 10);
    const parties = [
      ...this.all('SELECT id, name FROM suppliers WHERE name LIKE ? ORDER BY name LIMIT 10', like)
        .map((r: any) => ({ ...r, partyType: 'supplier' })),
      ...this.all('SELECT id, name FROM customers WHERE name LIKE ? ORDER BY name LIMIT 10', like)
        .map((r: any) => ({ ...r, partyType: 'customer' })),
    ];
    const cheques = this.listCheques({ q }).slice(0, 10).map((c: any) => ({
      ...c, party_name: c.payee_type && c.payee_id
        ? this.one(`SELECT name FROM ${c.payee_type === 'supplier' ? 'suppliers' : 'customers'} WHERE id=?`, c.payee_id)?.name : null,
    }));
    return { documents, products, parties, cheques };
  }
  /** مانده حساب همه تأمین‌کنندگان با فاکتورهای تسویه‌نشده و معوق. */
  supplierBalances() {
    this.requirePerm('reports', 'view');
    const unsettled = this.unsettledInvoices('supplier');
    return this.listSuppliers().map((s: any) => {
      const mine = unsettled.filter((u: any) => u.party_id === s.id);
      return { id: s.id, name: s.name, active: s.active,
        balanceRials: this.hasSensitive('view_party_balances') ? this.partyBalanceRaw('supplier', s.id) : 0,
        unsettledCount: mine.length,
        unsettledRials: mine.reduce((a: any, u: any) => a + u.balanceRials, 0),
        overdueCount: mine.filter((u: any) => u.overdue).length,
        overdueRials: mine.filter((u: any) => u.overdue).reduce((a: any, u: any) => a + u.balanceRials, 0) };
    }).sort((a: any, b: any) => b.balanceRials - a.balanceRials);
  }
  /** گزارش پرداخت‌ها و دریافت‌ها در بازه. */
  paymentsReport(fromIso = '0000-01-01', toIso = '9999-12-31', partyType?: string) {
    this.requirePerm('reports', 'view');
    const rows = this.all(`SELECT p.*, b.name bank_name, d.doc_type, d.doc_number FROM payments p
      LEFT JOIN bank_accounts b ON b.id=p.bank_account_id LEFT JOIN documents d ON d.id=p.document_id
      WHERE p.date_iso BETWEEN ? AND ? ${partyType ? 'AND p.party_type=?' : ''}
      ORDER BY p.date_iso DESC, p.id DESC`, fromIso, toIso, ...(partyType ? [partyType] : []))
      .map((p: any) => ({ ...p, party_name: p.party_type && p.party_id
        ? this.one(`SELECT name FROM ${p.party_type === 'supplier' ? 'suppliers' : 'customers'} WHERE id=?`, p.party_id)?.name : null }));
    return { rows,
      totalInRials: rows.filter((p: any) => p.party_type === 'customer').reduce((a: any, p: any) => a + p.amount_rials, 0),
      totalOutRials: rows.filter((p: any) => p.party_type === 'supplier').reduce((a: any, p: any) => a + p.amount_rials, 0) };
  }
  /** کارتکس کالا: همه حرکت‌های انبار یک کالا با موجودی لحظه‌ای. */
  productKardex(productId: number, fromIso = '0000-01-01', toIso = '9999-12-31') {
    this.requirePerm('reports', 'view');
    const product = this.getProduct(productId);
    const all = this.all(`SELECT m.*, d.doc_type, d.doc_number, d.date_iso, d.party_type, d.party_id
      FROM stock_movements m JOIN documents d ON d.id=m.document_id
      WHERE m.product_id=? ORDER BY d.date_iso, m.id`, productId);
    let running = 0;
    const rows = all.map((m: any) => { running += m.qty; return { ...m, runningQty: running,
      party_name: this.partyNameOf(m) }; })
      .filter((m: any) => m.date_iso >= fromIso && m.date_iso <= toIso);
    return { product, rows, closingQty: product.stockQty, valueRials: product.stockValueRials };
  }
  /** کالاهای راکد: بدون فروش در N روز گذشته. */
  staleProducts(days = 60, asOfIso = today()) {
    this.requirePerm('reports', 'view');
    const cutoff = new Date(new Date(asOfIso + 'T12:00:00').getTime() - days * 86400000).toISOString().slice(0, 10);
    return this.listProducts().map((p: any) => {
      const last = this.one(`SELECT MAX(d.date_iso) last_sale FROM document_lines dl
        JOIN documents d ON d.id=dl.document_id
        WHERE dl.product_id=? AND d.doc_type='sale' AND d.status='posted'`, p.id);
      const lastSale = last?.last_sale ?? null;
      return { id: p.id, name: p.name, unit: p.unit, category: p.category, stockQty: p.stockQty,
        valueRials: p.stockValueRials, lastSaleIso: lastSale,
        daysSinceSale: lastSale ? Math.floor((new Date(asOfIso).getTime() - new Date(lastSale).getTime()) / 86400000) : null };
    }).filter((p: any) => !p.lastSaleIso || p.lastSaleIso <= cutoff)
      .sort((a: any, b: any) => b.valueRials - a.valueRials);
  }
  /** فروش روزانه/ماهانه با سود؛ کانال سایت تا فعال شدن همگام‌سازی صفر و صادقانه است. */
  salesPeriodReport(fromIso = '0000-01-01', toIso = '9999-12-31', granularity: 'day' | 'month' = 'day') {
    this.requirePerm('reports', 'view');
    const key = granularity === 'month' ? 'substr(d.date_iso,1,7)' : 'd.date_iso';
    return this.all(`SELECT ${key} period, COUNT(DISTINCT d.id) docs, SUM(d.total_rials) total,
      COALESCE((SELECT SUM(dl.cost_rials) FROM document_lines dl JOIN documents d2 ON d2.id=dl.document_id
        WHERE d2.doc_type='sale' AND d2.status='posted' AND ${granularity === 'month' ? 'substr(d2.date_iso,1,7)' : 'd2.date_iso'}=${key}),0) cogs
      FROM documents d WHERE d.doc_type='sale' AND d.status='posted' AND d.date_iso BETWEEN ? AND ?
      GROUP BY period ORDER BY period`, fromIso, toIso)
      .map((r: any) => ({ period: r.period, docs: Number(r.docs), storeRials: Number(r.total), siteRials: 0,
        totalRials: Number(r.total), cogsRials: this.hasSensitive('view_product_profit') ? Number(r.cogs) : 0, profitRials: this.hasSensitive('view_product_profit') ? Number(r.total) - Number(r.cogs) : 0 }));
  }
  /** سود ناخالص به تفکیک کالا یا دسته‌بندی در بازه. */
  profitReport(fromIso = '0000-01-01', toIso = '9999-12-31', groupBy: 'product' | 'category' = 'product') {
    this.requirePerm('reports', 'view');
    this.requireSensitive('view_profit_loss');
    const rows = groupBy === 'category'
      ? this.all(`SELECT COALESCE(c.name,p.category,'بدون دسته') name, SUM(dl.qty) qty, SUM(dl.net_rials) net, SUM(dl.cost_rials) cost
          FROM document_lines dl JOIN documents d ON d.id=dl.document_id JOIN products p ON p.id=dl.product_id
          LEFT JOIN categories c ON c.id=p.category_id
          WHERE d.doc_type='sale' AND d.status='posted' AND d.date_iso BETWEEN ? AND ?
          GROUP BY name ORDER BY (net-cost) DESC`, fromIso, toIso)
      : this.all(`SELECT p.id, p.name, p.unit, p.category, SUM(dl.qty) qty, SUM(dl.net_rials) net, SUM(dl.cost_rials) cost
          FROM document_lines dl JOIN documents d ON d.id=dl.document_id JOIN products p ON p.id=dl.product_id
          WHERE d.doc_type='sale' AND d.status='posted' AND d.date_iso BETWEEN ? AND ?
          GROUP BY p.id ORDER BY (net-cost) DESC`, fromIso, toIso);
    return rows.map((r: any) => { const net = Number(r.net), cost = Number(r.cost);
      return { ...r, qty: Number(r.qty), netRials: net, costRials: cost, profitRials: net - cost,
        marginBp: net > 0 ? Math.round(((net - cost) * 10000) / net) : 0 }; });
  }
  /** جریان نقدی ماهانه: ورودی از مشتری و وصول چک، خروجی پرداخت تأمین‌کننده و هزینه و پاس چک. */
  cashflowMonthly(fromIso = '0000-01-01', toIso = '9999-12-31') {
    this.requirePerm('reports', 'view');
    const months = new Map<string, { month: string; inflowRials: number; outflowRials: number }>();
    const add = (month: string, field: 'inflowRials' | 'outflowRials', amount: number) => {
      const m = months.get(month) ?? { month, inflowRials: 0, outflowRials: 0 };
      m[field] += amount; months.set(month, m);
    };
    for (const p of this.all(`SELECT substr(date_iso,1,7) month, party_type, SUM(amount_rials) total FROM payments
      WHERE date_iso BETWEEN ? AND ? GROUP BY month, party_type`, fromIso, toIso)) {
      if (p.party_type === 'customer') add(p.month, 'inflowRials', Number(p.total));
      else add(p.month, 'outflowRials', Number(p.total)); // تأمین‌کننده و هزینه
    }
    for (const d of this.all(`SELECT substr(date_iso,1,7) month, doc_type, SUM(total_rials) total FROM documents
      WHERE doc_type IN ('cheque_payment','cheque_collect') AND status='posted' AND date_iso BETWEEN ? AND ?
      GROUP BY month, doc_type`, fromIso, toIso)) {
      if (d.doc_type === 'cheque_collect') add(d.month, 'inflowRials', Number(d.total));
      else add(d.month, 'outflowRials', Number(d.total));
    }
    return [...months.values()].sort((a: any, b: any) => a.month.localeCompare(b.month))
      .map((m: any) => ({ ...m, netRials: m.inflowRials - m.outflowRials }));
  }
  /** مالیات بر ارزش افزوده خرید و فروش در بازه. */
  vatReport(fromIso = '0000-01-01', toIso = '9999-12-31') {
    this.requirePerm('reports', 'view');
    const purchase = this.one(`SELECT COUNT(*) docs, COALESCE(SUM(vat_rials),0) vat FROM documents
      WHERE doc_type='purchase' AND status='posted' AND date_iso BETWEEN ? AND ?`, fromIso, toIso);
    const sale = this.one(`SELECT COUNT(DISTINCT d.id) docs, COALESCE(SUM(dl.vat_rials),0) vat
      FROM document_lines dl JOIN documents d ON d.id=dl.document_id
      WHERE d.doc_type='sale' AND d.status='posted' AND d.date_iso BETWEEN ? AND ?`, fromIso, toIso);
    return { purchaseDocs: Number(purchase.docs), purchaseVatRials: Number(purchase.vat),
      saleDocs: Number(sale.docs), saleVatRials: Number(sale.vat),
      netVatRials: Number(sale.vat) - Number(purchase.vat) };
  }
  /** اسناد ابطال‌شده و برگشت‌خورده. */
  voidedDocuments() {
    this.requirePerm('reports', 'view');
    return this.all(`SELECT * FROM documents WHERE status IN ('void','reversed') ORDER BY id DESC`)
      .map((d: any) => ({ ...d, party_name: this.partyNameOf(d), voided_by_name: this.voidedByName(d) }));
  }
  /** کارت‌های داشبورد: چک نزدیک، بدهی تأمین‌کنندگان، کمبود، آخرین اسناد. */
  dashboardCards() {
    this.requirePerm('dashboard', 'view');
    const balances = this.supplierBalances();
    return {
      nearCheques: this.chequeAlerts(30),
      chequeDashboard: this.chequeDashboard(),
      supplierDebtRials: balances.reduce((a: any, b: any) => a + Math.max(0, b.balanceRials), 0),
      supplierDebtors: balances.filter((b: any) => b.balanceRials > 0).slice(0, 5),
      lowStock: this.lowStock(),
      siteOrders: this.listSiteOrders().filter((o: any) => ['pending', 'needs_decision'].includes(o.effectiveStatus)).slice(0, 10),
      sync: this.getSyncSettings(),
      lastDocuments: this.documentsList({ limit: 10 }),
    };
  }

  seedDemo(): void {
    if (this.one('SELECT COUNT(*) n FROM products').n > 0) return;
    const honey = this.createProduct({ name: 'عسل طبیعی (نمونه)', barcode: '1001', unit: 'count', storePriceRials: 4500000, sitePriceRials: 4800000 });
    const butter = this.createProduct({ name: 'کره بادام زمینی ساده (نمونه)', barcode: '1002', unit: 'weight', storePriceRials: 9900000, sitePriceRials: 10500000 });
    const supplier = this.createSupplier({ name: 'تأمین‌کننده نمونه' });
    const customer = this.createCustomer({ name: 'مشتری نمونه' });
    this.postPurchase({ supplierId: supplier, lines: [{ productId: honey.id, qty: 20, unitPriceRials: 3000000 }, { productId: butter.id, qty: 10000, unitPriceRials: 6000000 }] });
    this.postSale({ customerId: customer, lines: [{ productId: butter.id, qty: 450 }], payments: [{ method: 'card_reader', amountRials: 4455000, bankAccountId: this.createBankAccount({ name: 'حساب بانکی نمونه' }) }] });
  }
  };
}
