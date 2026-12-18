import type { Db } from './db';
import { COST_SCALE, assertInt, lineAmountRials, scaledCostPerQty } from '../shared/format';
import type { PartyInput, PaymentInput, Product, ProductInput, PurchaseInput, ReturnInput, SaleInput } from '../shared/types';

interface JLine { account: string; tafziliType?: string | null; tafziliId?: number | null; debit?: number; credit?: number; }
const today = () => new Date().toISOString().slice(0, 10);

export class AccountingService {
  constructor(private db: Db) {}

  private tx<T>(fn: () => T): T {
    this.db.exec('BEGIN');
    try { const r = fn(); this.db.exec('COMMIT'); return r; }
    catch (e) { this.db.exec('ROLLBACK'); throw e; }
  }
  private one<T = any>(sql: string, ...p: any[]): T { return this.db.prepare(sql).get(...p) as T; }
  private all<T = any>(sql: string, ...p: any[]): T[] { return this.db.prepare(sql).all(...p) as T[]; }
  private run(sql: string, ...p: any[]): number { return Number(this.db.prepare(sql).run(...p).lastInsertRowid); }

  // ---------- master data ----------
  createProduct(input: ProductInput): Product {
    assertInt(input.storePriceRials, 'storePriceRials'); assertInt(input.sitePriceRials, 'sitePriceRials');
    const id = this.run('INSERT INTO products(name,barcode,unit,store_price_rials,site_price_rials,min_stock,tax_id,vat_rate_bp,category,purchase_price_rials) VALUES (?,?,?,?,?,?,?,?,?,?)',
      input.name, input.barcode ?? null, input.unit, input.storePriceRials, input.sitePriceRials, input.minStock ?? 2, input.taxId ?? null, input.vatRateBp ?? 0, input.category ?? null, input.purchasePriceRials ?? 0);
    return this.getProduct(id);
  }
  getProduct(id: number): Product {
    const r = this.one('SELECT * FROM products WHERE id=?', id);
    if (!r) throw new Error('product not found');
    const s = this.stockOf(id);
    return { id: r.id, name: r.name, barcode: r.barcode, unit: r.unit, storePriceRials: r.store_price_rials, sitePriceRials: r.site_price_rials, minStock: r.min_stock, taxId: r.tax_id, vatRateBp: r.vat_rate_bp, category: r.category ?? null, purchasePriceRials: r.purchase_price_rials ?? 0, active: r.active, stockQty: s.qty, stockValueRials: s.valueRials, avgCostScaled: s.avgCostScaled };
  }
  listProducts(): Product[] { return this.all('SELECT id FROM products WHERE active=1 ORDER BY name').map(r => this.getProduct(r.id)); }
  private partyValues(i: PartyInput): any[] {
    const fa2en = (v?: string) => (v ?? '').replace(/[۰-۹]/g, d => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(d))).replace(/[\s\-]/g, '');
    const name = (i.name ?? '').trim();
    if (!name) throw new Error('نام الزامی است');
    const mobile = fa2en(i.mobile);
    if (mobile && !/^09\d{9}$/.test(mobile)) throw new Error('شماره موبایل باید ۱۱ رقم و با ۰۹ شروع شود');
    const email = (i.email ?? '').trim();
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Error('ایمیل معتبر نیست');
    const postal = fa2en(i.postalCode);
    if (postal && !/^\d{10}$/.test(postal)) throw new Error('کد پستی باید ۱۰ رقم باشد');
    const national = fa2en(i.nationalId);
    if (national && !/^\d{10,11}$/.test(national)) throw new Error('کد ملی ۱۰ رقم و شناسه ملی ۱۱ رقم است');
    const economic = fa2en(i.economicCode);
    if (economic && !/^\d{10,14}$/.test(economic)) throw new Error('کد اقتصادی معتبر نیست');
    const iban = fa2en(i.iban).toUpperCase();
    if (iban && !/^IR\d{24}$/.test(iban)) throw new Error('شبا باید با IR و ۲۴ رقم باشد');
    const clean = (v?: string) => { const s = (v ?? '').trim(); return s || null; };
    return [name, i.partyType === 'company' ? 'company' : 'individual', clean(i.phone), mobile || null, email || null,
      clean(i.contactName), clean(i.address), clean(i.city), postal || null, national || null, economic || null,
      clean(i.registrationNumber), iban || null, clean(i.accountNumber),
      ['cash', 'credit', 'cheque'].includes(i.paymentTerms ?? '') ? i.paymentTerms : 'cash',
      Math.max(0, Math.round(i.paymentTermDays ?? 0)), Math.max(0, Math.round(i.creditLimitRials ?? 0)),
      clean(i.notes), i.active === false ? 0 : 1];
  }
  private static PARTY_COLS = 'name,party_type,phone,mobile,email,contact_name,address,city,postal_code,national_id,economic_code,registration_number,iban,account_number,payment_terms,payment_term_days,credit_limit_rials,notes,active';
  createCustomer(i: PartyInput): number { return this.run(`INSERT INTO customers(${AccountingService.PARTY_COLS}) VALUES (${'?,'.repeat(18)}?)`, ...this.partyValues(i)); }
  createSupplier(i: PartyInput): number { return this.run(`INSERT INTO suppliers(${AccountingService.PARTY_COLS}) VALUES (${'?,'.repeat(18)}?)`, ...this.partyValues(i)); }
  updateCustomer(id: number, i: PartyInput): number {
    this.db.prepare(`UPDATE customers SET ${AccountingService.PARTY_COLS.split(',').map(c => c + '=?').join(',')} WHERE id=?`).run(...this.partyValues(i), id);
    return id;
  }
  updateSupplier(id: number, i: PartyInput): number {
    this.db.prepare(`UPDATE suppliers SET ${AccountingService.PARTY_COLS.split(',').map(c => c + '=?').join(',')} WHERE id=?`).run(...this.partyValues(i), id);
    return id;
  }
  listCustomers() { return this.all('SELECT * FROM customers ORDER BY name'); }
  listSuppliers() { return this.all('SELECT * FROM suppliers ORDER BY name'); }
  listBankAccounts() { return this.all('SELECT * FROM bank_accounts WHERE active=1 ORDER BY id'); }

  stockOf(productId: number): { qty: number; valueRials: number; avgCostScaled: number } {
    const r = this.one('SELECT COALESCE(SUM(qty),0) q, COALESCE(SUM(amount_rials),0) v FROM stock_movements WHERE product_id=?', productId);
    const qty = Number(r.q), valueRials = Number(r.v);
    return { qty, valueRials, avgCostScaled: qty > 0 ? Math.round((valueRials * COST_SCALE) / qty) : 0 };
  }
  lowStock(): Product[] { return this.listProducts().filter(p => p.stockQty <= (p.unit === 'weight' ? p.minStock * 1000 : p.minStock)); }

  // ---------- helpers ----------
  private nextNumber(docType: string): number { return Number(this.one('SELECT COALESCE(MAX(doc_number),0)+1 n FROM documents WHERE doc_type=?', docType).n); }
  private insertDocument(docType: string, dateIso: string, partyType: string | null, partyId: number | null, fields: Partial<Record<string, number>>, reversalOf: number | null, note?: string): number {
    return this.run(`INSERT INTO documents(doc_type,doc_number,date_iso,party_type,party_id,gross_rials,discount_percent_bp,discount_amount_rials,shipping_rials,freight_rials,total_rials,reversal_of,note)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`, docType, this.nextNumber(docType), dateIso, partyType, partyId,
      fields.gross ?? 0, fields.discountPercentBp ?? 0, fields.discountAmount ?? 0, fields.shipping ?? 0, fields.freight ?? 0, fields.total ?? 0, reversalOf, note ?? null);
  }
  private journal(documentId: number | null, dateIso: string, description: string, lines: JLine[]): number {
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
    for (const l of clean) this.run('INSERT INTO journal_lines(entry_id,account_code,tafzili_type,tafzili_id,debit_rials,credit_rials) VALUES (?,?,?,?,?,?)', entryId, l.account, l.tafziliType ?? null, l.tafziliId ?? null, l.debit ?? 0, l.credit ?? 0);
    return entryId;
  }
  private paymentAccount(p: PaymentInput): JLine {
    if (p.method === 'cash') return { account: '1010', tafziliType: 'bank', tafziliId: p.bankAccountId ?? 3 };
    return { account: '1020', tafziliType: 'bank', tafziliId: p.bankAccountId ?? 1 };
  }
  private recordPayments(documentId: number, partyType: string | null, partyId: number | null, dateIso: string, payments: PaymentInput[]): number {
    let sum = 0;
    for (const p of payments) {
      assertInt(p.amountRials, 'payment amount'); if (p.amountRials <= 0) throw new Error('payment must be positive');
      this.run('INSERT INTO payments(document_id,party_type,party_id,method,amount_rials,bank_account_id,date_iso) VALUES (?,?,?,?,?,?,?)',
        documentId, partyType, partyId, p.method, p.amountRials, p.bankAccountId ?? (p.method === 'cash' ? 3 : 1), dateIso);
      sum += p.amountRials;
    }
    return sum;
  }
  /** Allocate an integer total across weights exactly (largest remainder). */
  static allocate(total: number, weights: number[]): number[] {
    const w = weights.reduce((s, x) => s + x, 0);
    if (w === 0) return weights.map(() => 0);
    const raw = weights.map(x => (total * x) / w);
    const base = raw.map(Math.floor);
    let rest = total - base.reduce((s, x) => s + x, 0);
    const order = raw.map((r, i) => [r - base[i], i] as const).sort((a, b) => b[0] - a[0]);
    for (const [, i] of order) { if (rest <= 0) break; base[i]++; rest--; }
    return base;
  }

  // ---------- sale ----------
  postSale(input: SaleInput): number {
    return this.tx(() => {
      const date = input.dateIso ?? today();
      if (!input.lines.length) throw new Error('sale needs at least one line');
      const prepared = input.lines.map(l => {
        const p = this.getProduct(l.productId);
        const price = l.unitPriceRials ?? p.storePriceRials;
        const gross = lineAmountRials(l.qty, price, p.unit);
        const pctDisc = Math.round((gross * (input.discountPercentBp ?? 0)) / 10000);
        return { p, qty: l.qty, price, gross, pctDisc, afterPct: gross - pctDisc };
      });
      const amountDisc = input.discountAmountRials ?? 0; assertInt(amountDisc, 'discountAmountRials');
      const alloc = AccountingService.allocate(amountDisc, prepared.map(x => x.afterPct));
      const gross = prepared.reduce((s, x) => s + x.gross, 0);
      const discount = prepared.reduce((s, x) => s + x.pctDisc, 0) + amountDisc;
      const shipping = input.shippingRials ?? 0;
      const total = gross - discount + shipping;
      if (total < 0) throw new Error('sale total cannot be negative');
      const payments = input.payments ?? [];
      const paid = payments.reduce((s, p) => s + p.amountRials, 0);
      const credit = total - paid;
      if (credit < 0) throw new Error('payments exceed sale total');
      if (credit > 0 && !input.customerId) throw new Error('credit sale requires a customer');
      const docId = this.insertDocument('sale', date, input.customerId ? 'customer' : null, input.customerId ?? null,
        { gross, discountPercentBp: input.discountPercentBp ?? 0, discountAmount: amountDisc, shipping, total }, null, input.note);
      let cogs = 0;
      prepared.forEach((x, i) => {
        const stock = this.stockOf(x.p.id);
        const cost = x.qty >= stock.qty && stock.qty > 0 ? stock.valueRials : Math.round((x.qty * stock.avgCostScaled) / COST_SCALE);
        cogs += cost;
        const net = x.afterPct - alloc[i];
        const lineId = this.run('INSERT INTO document_lines(document_id,product_id,qty,unit_price_rials,gross_rials,discount_rials,net_rials,cost_rials) VALUES (?,?,?,?,?,?,?,?)',
          docId, x.p.id, x.qty, x.price, x.gross, x.pctDisc + alloc[i], net, cost);
        this.run('INSERT INTO stock_movements(product_id,document_id,document_line_id,qty,unit_cost_scaled,amount_rials,movement_type) VALUES (?,?,?,?,?,?,?)',
          x.p.id, docId, lineId, -x.qty, stock.avgCostScaled, -cost, 'sale');
      });
      this.recordPayments(docId, input.customerId ? 'customer' : null, input.customerId ?? null, date, payments);
      const jl: JLine[] = payments.map(p => ({ ...this.paymentAccount(p), debit: p.amountRials }));
      if (credit > 0) jl.push({ account: '1030', tafziliType: 'customer', tafziliId: input.customerId, debit: credit });
      if (discount > 0) jl.push({ account: '4020', debit: discount });
      jl.push({ account: '4010', credit: gross });
      if (shipping > 0) jl.push({ account: '4030', credit: shipping });
      jl.push({ account: '5010', debit: cogs }, { account: '1040', credit: cogs });
      this.journal(docId, date, 'فروش', jl);
      return docId;
    });
  }

  // ---------- purchase ----------
  postPurchase(input: PurchaseInput): number {
    return this.tx(() => {
      const date = input.dateIso ?? today();
      if (!input.lines.length) throw new Error('purchase needs at least one line');
      const prepared = input.lines.map(l => {
        const p = this.getProduct(l.productId);
        if (l.unitPriceRials === undefined) throw new Error('purchase line needs unit price');
        return { p, qty: l.qty, price: l.unitPriceRials, gross: lineAmountRials(l.qty, l.unitPriceRials, p.unit) };
      });
      const gross = prepared.reduce((s, x) => s + x.gross, 0);
      const freight = input.freightRials ?? 0; assertInt(freight, 'freightRials');
      const freightAlloc = AccountingService.allocate(freight, prepared.map(x => x.gross));
      const total = gross + freight;
      const payments = input.payments ?? [];
      const paid = payments.reduce((s, p) => s + p.amountRials, 0);
      const chequeAmount = input.cheque?.amountRials ?? 0;
      const credit = total - paid - chequeAmount;
      if (credit < 0) throw new Error('payments+cheque exceed purchase total');
      const docId = this.insertDocument('purchase', date, 'supplier', input.supplierId, { gross, freight, total }, null, input.note);
      prepared.forEach((x, i) => {
        const amount = x.gross + freightAlloc[i]; // freight capitalised by line value
        const unitCostScaled = x.qty > 0 ? Math.round((amount * COST_SCALE) / x.qty) : scaledCostPerQty(x.price, x.p.unit);
        const lineId = this.run('INSERT INTO document_lines(document_id,product_id,qty,unit_price_rials,gross_rials,discount_rials,net_rials,cost_rials,freight_rials) VALUES (?,?,?,?,?,0,?,?,?)',
          docId, x.p.id, x.qty, x.price, x.gross, amount, amount, freightAlloc[i]);
        this.run('INSERT INTO stock_movements(product_id,document_id,document_line_id,qty,unit_cost_scaled,amount_rials,movement_type) VALUES (?,?,?,?,?,?,?)',
          x.p.id, docId, lineId, x.qty, unitCostScaled, amount, 'purchase');
      });
      this.recordPayments(docId, 'supplier', input.supplierId, date, payments);
      if (input.cheque) this.insertCheque(input.cheque.bankAccountId, input.cheque.chequeNumber, chequeAmount, input.cheque.dueDateIso, 'supplier', input.supplierId, docId);
      const jl: JLine[] = [{ account: '1040', debit: total }];
      for (const p of payments) jl.push({ ...this.paymentAccount(p), credit: p.amountRials });
      if (chequeAmount > 0) jl.push({ account: '2020', tafziliType: 'supplier', tafziliId: input.supplierId, credit: chequeAmount });
      if (credit > 0) jl.push({ account: '2010', tafziliType: 'supplier', tafziliId: input.supplierId, credit: credit });
      this.journal(docId, date, 'خرید', jl);
      return docId;
    });
  }

  // ---------- returns ----------
  postSalesReturn(input: ReturnInput): number { return this.postReturn(input, 'sales_return'); }
  postPurchaseReturn(input: ReturnInput): number { return this.postReturn(input, 'purchase_return'); }
  private postReturn(input: ReturnInput, kind: 'sales_return' | 'purchase_return'): number {
    return this.tx(() => {
      const date = input.dateIso ?? today();
      const orig = this.one('SELECT * FROM documents WHERE id=?', input.originalDocumentId);
      if (!orig) throw new Error('original document not found');
      const expected = kind === 'sales_return' ? 'sale' : 'purchase';
      if (orig.doc_type !== expected) throw new Error(`return must reference a ${expected} document`);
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
        jl.push({ account: '4020', debit: total });
        for (const p of payments) jl.push({ ...this.paymentAccount(p), credit: p.amountRials });
        if (remainder > 0) {
          if (!orig.party_id) throw new Error('unpaid sales return needs original customer');
          jl.push({ account: '1030', tafziliType: 'customer', tafziliId: orig.party_id, credit: remainder });
        }
        // بخش سالم به انبار برمی‌گردد؛ بهای بخش معیوب ضایعات می‌شود، نه موجودی.
        if (costTotal - defectiveCost > 0) jl.push({ account: '1040', debit: costTotal - defectiveCost });
        if (defectiveCost > 0) jl.push({ account: '6030', debit: defectiveCost });
        jl.push({ account: '5010', credit: costTotal });
      } else {
        for (const p of payments) jl.push({ ...this.paymentAccount(p), debit: p.amountRials });
        if (remainder > 0) jl.push({ account: '2010', tafziliType: 'supplier', tafziliId: orig.party_id, debit: remainder });
        jl.push({ account: '1040', credit: costTotal });
        if (total !== costTotal) jl.push(total > costTotal ? { account: '7010', credit: total - costTotal } : { account: '6030', debit: costTotal - total });
      }
      this.journal(docId, date, kind === 'sales_return' ? 'برگشت از فروش' : 'برگشت خرید', jl);
      return docId;
    });
  }

  // ---------- reversal (only correction path; posted docs are immutable) ----------
  reverseDocument(documentId: number, dateIso?: string): number {
    return this.tx(() => {
      const date = dateIso ?? today();
      const orig = this.one('SELECT * FROM documents WHERE id=?', documentId);
      if (!orig) throw new Error('document not found');
      if (orig.status === 'reversed') throw new Error('document already reversed');
      if (String(orig.doc_type).endsWith('_reversal')) throw new Error('a reversal cannot be reversed');
      const docId = this.insertDocument(orig.doc_type + '_reversal', date, orig.party_type, orig.party_id,
        { gross: orig.gross_rials, discountAmount: orig.discount_amount_rials, shipping: orig.shipping_rials, freight: orig.freight_rials, total: orig.total_rials }, orig.id, 'سند برگشتی');
      for (const ol of this.all('SELECT * FROM document_lines WHERE document_id=?', orig.id)) {
        const lineId = this.run('INSERT INTO document_lines(document_id,product_id,qty,unit_price_rials,gross_rials,discount_rials,net_rials,cost_rials,freight_rials) VALUES (?,?,?,?,?,?,?,?,?)',
          docId, ol.product_id, ol.qty, ol.unit_price_rials, ol.gross_rials, ol.discount_rials, ol.net_rials, ol.cost_rials, ol.freight_rials);
        const mv = this.one('SELECT * FROM stock_movements WHERE document_id=? AND document_line_id=?', orig.id, ol.id);
        if (mv) this.run('INSERT INTO stock_movements(product_id,document_id,document_line_id,qty,unit_cost_scaled,amount_rials,movement_type) VALUES (?,?,?,?,?,?,?)',
          ol.product_id, docId, lineId, -mv.qty, mv.unit_cost_scaled, -mv.amount_rials, 'reversal');
      }
      for (const e of this.all('SELECT * FROM journal_entries WHERE document_id=?', orig.id)) {
        const lines = this.all('SELECT * FROM journal_lines WHERE entry_id=?', e.id)
          .map(l => ({ account: l.account_code, tafziliType: l.tafzili_type, tafziliId: l.tafzili_id, debit: l.credit_rials, credit: l.debit_rials }));
        this.journal(docId, date, 'برگشت: ' + e.description, lines);
      }
      this.db.prepare("UPDATE documents SET status='reversed', reversed_by=? WHERE id=?").run(docId, orig.id);
      return docId;
    });
  }

  // ---------- treasury ----------
  private insertCheque(bankAccountId: number, chequeNumber: string, amount: number, dueDateIso: string, payeeType: string | null, payeeId: number | null, documentId: number | null): number {
    return this.run('INSERT INTO cheques(bank_account_id,cheque_number,amount_rials,due_date_iso,payee_type,payee_id,document_id) VALUES (?,?,?,?,?,?,?)',
      bankAccountId, chequeNumber, amount, dueDateIso, payeeType, payeeId, documentId);
  }
  issueCheque(input: { bankAccountId: number; chequeNumber: string; amountRials: number; dueDateIso: string; supplierId: number; dateIso?: string }): number {
    return this.tx(() => {
      const date = input.dateIso ?? today();
      const docId = this.insertDocument('cheque_issue', date, 'supplier', input.supplierId, { total: input.amountRials }, null);
      const id = this.insertCheque(input.bankAccountId, input.chequeNumber, input.amountRials, input.dueDateIso, 'supplier', input.supplierId, docId);
      this.journal(docId, date, 'صدور چک', [
        { account: '2010', tafziliType: 'supplier', tafziliId: input.supplierId, debit: input.amountRials },
        { account: '2020', tafziliType: 'supplier', tafziliId: input.supplierId, credit: input.amountRials }]);
      return id;
    });
  }
  payCheque(chequeId: number, dateIso?: string): void {
    this.tx(() => {
      const date = dateIso ?? today();
      const ch = this.one('SELECT * FROM cheques WHERE id=?', chequeId);
      if (!ch || ch.status !== 'issued') throw new Error('cheque is not in issued status');
      const docId = this.insertDocument('cheque_payment', date, ch.payee_type, ch.payee_id, { total: ch.amount_rials }, null);
      this.journal(docId, date, 'پرداخت چک', [
        { account: '2020', tafziliType: 'supplier', tafziliId: ch.payee_id, debit: ch.amount_rials },
        { account: '1020', tafziliType: 'bank', tafziliId: ch.bank_account_id, credit: ch.amount_rials }]);
      this.db.prepare("UPDATE cheques SET status='paid' WHERE id=?").run(chequeId);
    });
  }
  listCheques() { return this.all('SELECT * FROM cheques ORDER BY due_date_iso'); }
  chequeAlerts(withinDays = 7, fromIso = today()) {
    const until = new Date(new Date(fromIso).getTime() + withinDays * 86400000).toISOString().slice(0, 10);
    return this.all("SELECT * FROM cheques WHERE status='issued' AND due_date_iso<=? ORDER BY due_date_iso", until);
  }
  recordExpense(input: { category: string; amountRials: number; payment: PaymentInput; dateIso?: string; note?: string }): number {
    return this.tx(() => {
      const date = input.dateIso ?? today();
      if (input.payment.amountRials !== input.amountRials) throw new Error('expense payment must equal amount');
      const docId = this.insertDocument('expense', date, null, null, { total: input.amountRials }, null, input.note);
      this.run('INSERT INTO expenses(document_id,category,amount_rials,date_iso,note) VALUES (?,?,?,?,?)', docId, input.category, input.amountRials, date, input.note ?? null);
      this.recordPayments(docId, null, null, date, [input.payment]);
      this.journal(docId, date, 'هزینه: ' + input.category, [
        { account: '6010', debit: input.amountRials }, { ...this.paymentAccount(input.payment), credit: input.amountRials }]);
      return docId;
    });
  }
  recordPartyPayment(input: { partyType: 'customer' | 'supplier'; partyId: number; payment: PaymentInput; dateIso?: string }): number {
    return this.tx(() => {
      const date = input.dateIso ?? today();
      const docId = this.insertDocument(input.partyType === 'customer' ? 'customer_receipt' : 'supplier_payment', date, input.partyType, input.partyId, { total: input.payment.amountRials }, null);
      this.recordPayments(docId, input.partyType, input.partyId, date, [input.payment]);
      if (input.partyType === 'customer') this.journal(docId, date, 'دریافت از مشتری', [
        { ...this.paymentAccount(input.payment), debit: input.payment.amountRials },
        { account: '1030', tafziliType: 'customer', tafziliId: input.partyId, credit: input.payment.amountRials }]);
      else this.journal(docId, date, 'پرداخت به تأمین‌کننده', [
        { account: '2010', tafziliType: 'supplier', tafziliId: input.partyId, debit: input.payment.amountRials },
        { ...this.paymentAccount(input.payment), credit: input.payment.amountRials }]);
      return docId;
    });
  }

  // ---------- reports ----------
  trialBalance() {
    return this.all(`SELECT a.code, a.name, COALESCE(SUM(jl.debit_rials),0) debit, COALESCE(SUM(jl.credit_rials),0) credit
      FROM accounts a LEFT JOIN journal_lines jl ON jl.account_code=a.code GROUP BY a.code ORDER BY a.code`)
      .map(r => ({ code: r.code, name: r.name, debit: Number(r.debit), credit: Number(r.credit), balance: Number(r.debit) - Number(r.credit) }));
  }
  journalTotals(): { debit: number; credit: number } {
    const r = this.one('SELECT COALESCE(SUM(debit_rials),0) d, COALESCE(SUM(credit_rials),0) c FROM journal_lines');
    return { debit: Number(r.d), credit: Number(r.c) };
  }
  partyBalance(partyType: 'customer' | 'supplier', partyId: number): number {
    const account = partyType === 'customer' ? '1030' : '2010';
    const r = this.one('SELECT COALESCE(SUM(debit_rials-credit_rials),0) b FROM journal_lines WHERE account_code=? AND tafzili_type=? AND tafzili_id=?', account, partyType, partyId);
    return partyType === 'customer' ? Number(r.b) : -Number(r.b); // positive = they owe us / we owe them
  }
  salesReport(fromIso = '0000-01-01', toIso = '9999-12-31') {
    const r = this.one(`SELECT COUNT(*) n, COALESCE(SUM(total_rials),0) total, COALESCE(SUM(gross_rials),0) gross FROM documents
      WHERE doc_type='sale' AND status='posted' AND date_iso BETWEEN ? AND ?`, fromIso, toIso);
    const cogs = this.one(`SELECT COALESCE(SUM(dl.cost_rials),0) c FROM document_lines dl JOIN documents d ON d.id=dl.document_id
      WHERE d.doc_type='sale' AND d.status='posted' AND d.date_iso BETWEEN ? AND ?`, fromIso, toIso);
    return { count: Number(r.n), totalRials: Number(r.total), grossRials: Number(r.gross), cogsRials: Number(cogs.c) };
  }
  getDocument(id: number) {
    const doc = this.one('SELECT * FROM documents WHERE id=?', id);
    if (!doc) throw new Error('document not found');
    return { ...doc, lines: this.all(`SELECT dl.*, p.name product_name, p.unit FROM document_lines dl JOIN products p ON p.id=dl.product_id WHERE dl.document_id=?`, id) };
  }
  listDocuments(limit = 100) { return this.all('SELECT * FROM documents ORDER BY id DESC LIMIT ?', limit); }

  // ---------- read APIs for dashboard / reports / statements (no logic change) ----------
  updateProduct(id: number, input: ProductInput): Product {
    assertInt(input.storePriceRials, 'storePriceRials'); assertInt(input.sitePriceRials, 'sitePriceRials');
    this.db.prepare('UPDATE products SET name=?,barcode=?,unit=?,store_price_rials=?,site_price_rials=?,min_stock=?,tax_id=?,vat_rate_bp=?,category=?,purchase_price_rials=? WHERE id=?')
      .run(input.name, input.barcode ?? null, input.unit, input.storePriceRials, input.sitePriceRials, input.minStock ?? 2, input.taxId ?? null, input.vatRateBp ?? 0, input.category ?? null, input.purchasePriceRials ?? 0, id);
    return this.getProduct(id);
  }
  listUsers() { return this.all('SELECT id,name,role,active FROM users ORDER BY id'); }
  dashboardStats(dateIso = today()) {
    const sum = (sql: string, ...p: any[]) => Number(this.one(sql, ...p).v ?? 0);
    const day = (type: string) => sum("SELECT COALESCE(SUM(total_rials),0) v FROM documents WHERE doc_type=? AND status='posted' AND date_iso=?", type, dateIso);
    const products = this.listProducts();
    return {
      dateIso,
      salesToday: day('sale'), salesCountToday: sum("SELECT COUNT(*) v FROM documents WHERE doc_type='sale' AND status='posted' AND date_iso=?", dateIso),
      purchasesToday: day('purchase'),
      receiptsToday: sum("SELECT COALESCE(SUM(amount_rials),0) v FROM payments WHERE date_iso=? AND party_type='customer'", dateIso),
      productCount: products.length,
      stockValueRials: products.reduce((s, p) => s + p.stockValueRials, 0),
      lowStockCount: this.lowStock().length,
      chequeAlerts: this.chequeAlerts(7, dateIso).length,
      trial: this.trialBalance(),
    };
  }
  /** Daily sales totals + cogs for the last N days ending at toIso (real documents only). */
  salesSeries(days = 30, toIso = today()) {
    const rows = this.all(`SELECT d.date_iso, COALESCE(SUM(d.total_rials),0) total, COUNT(*) n,
      COALESCE((SELECT SUM(dl.cost_rials) FROM document_lines dl JOIN documents d2 ON d2.id=dl.document_id
        WHERE d2.doc_type='sale' AND d2.status='posted' AND d2.date_iso=d.date_iso),0) cogs
      FROM documents d WHERE d.doc_type='sale' AND d.status='posted' AND d.date_iso<=? AND d.date_iso>date(?,?)
      GROUP BY d.date_iso ORDER BY d.date_iso`, toIso, toIso, `-${days} days`);
    const byDate = new Map(rows.map(r => [r.date_iso, r]));
    const out: { dateIso: string; totalRials: number; cogsRials: number; count: number }[] = [];
    for (let i = days - 1; i >= 0; i--) {
      const d = new Date(new Date(toIso + 'T12:00:00').getTime() - i * 86400000).toISOString().slice(0, 10);
      const r = byDate.get(d);
      out.push({ dateIso: d, totalRials: Number(r?.total ?? 0), cogsRials: Number(r?.cogs ?? 0), count: Number(r?.n ?? 0) });
    }
    return out;
  }
  bestSellers(fromIso = '0000-01-01', toIso = '9999-12-31', limit = 10) {
    return this.all(`SELECT p.id, p.name, p.unit, SUM(dl.qty) qty, SUM(dl.net_rials) net, SUM(dl.cost_rials) cost
      FROM document_lines dl JOIN documents d ON d.id=dl.document_id JOIN products p ON p.id=dl.product_id
      WHERE d.doc_type='sale' AND d.status='posted' AND d.date_iso BETWEEN ? AND ?
      GROUP BY p.id ORDER BY net DESC LIMIT ?`, fromIso, toIso, limit)
      .map(r => ({ id: r.id, name: r.name, unit: r.unit, qty: Number(r.qty), netRials: Number(r.net), costRials: Number(r.cost) }));
  }
  journalList(limit = 500) {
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
    return rows.map(r => { bal += Number(r.debit_rials) - Number(r.credit_rials); return { ...r, balance: partyType === 'customer' ? bal : -bal }; });
  }
  listPayments(limit = 300) {
    return this.all(`SELECT p.*, b.name bank_name, d.doc_type, d.doc_number FROM payments p
      LEFT JOIN bank_accounts b ON b.id=p.bank_account_id LEFT JOIN documents d ON d.id=p.document_id
      ORDER BY p.date_iso DESC, p.id DESC LIMIT ?`, limit);
  }
  bounceCheque(chequeId: number, dateIso?: string): void {
    this.tx(() => {
      const date = dateIso ?? today();
      const ch = this.one('SELECT * FROM cheques WHERE id=?', chequeId);
      if (!ch || ch.status !== 'issued') throw new Error('cheque is not in issued status');
      const docId = this.insertDocument('cheque_bounce', date, ch.payee_type, ch.payee_id, { total: ch.amount_rials }, null);
      this.journal(docId, date, 'برگشت چک', [
        { account: '2020', tafziliType: 'supplier', tafziliId: ch.payee_id, debit: ch.amount_rials },
        { account: '2010', tafziliType: 'supplier', tafziliId: ch.payee_id, credit: ch.amount_rials }]);
      this.db.prepare("UPDATE cheques SET status='bounced' WHERE id=?").run(chequeId);
    });
  }

  seedDemo(): void {
    if (this.one('SELECT COUNT(*) n FROM products').n > 0) return;
    const honey = this.createProduct({ name: 'عسل طبیعی (نمونه)', barcode: '1001', unit: 'count', storePriceRials: 4500000, sitePriceRials: 4800000 });
    const butter = this.createProduct({ name: 'کره بادام زمینی ساده (نمونه)', barcode: '1002', unit: 'weight', storePriceRials: 9900000, sitePriceRials: 10500000 });
    const supplier = this.createSupplier({ name: 'تأمین‌کننده نمونه' });
    const customer = this.createCustomer({ name: 'مشتری نمونه' });
    this.postPurchase({ supplierId: supplier, lines: [{ productId: honey.id, qty: 20, unitPriceRials: 3000000 }, { productId: butter.id, qty: 10000, unitPriceRials: 6000000 }] });
    this.postSale({ customerId: customer, lines: [{ productId: butter.id, qty: 450 }], payments: [{ method: 'card_reader', amountRials: 4455000, bankAccountId: 1 }] });
  }
}
