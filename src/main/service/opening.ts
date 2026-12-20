import { ServiceCore, type JLine } from './core';
import { COST_SCALE } from '../../shared/format';
import { eventBackup } from '../dataSafety';

/* ماندهٔ افتتاحیهٔ شروع کار (مرحلهٔ «الف» بعد از استانداردسازی)
 * - پیش‌نویس بخش‌به‌بخش ذخیره و ویرایش می‌شود؛ تاریخ شروع همان روز ورود اطلاعات انتخاب می‌شود.
 * - ثبت در یک تراکنش با بکاپ قبلش: یک سند opening_balance (دفتر + حرکت انبار «افتتاحیه») و ثبت چک‌های در جریان
 *   با همان مسیر عادی چک (مانده‌ای که چک دارد اول به حساب شخص می‌رود و ثبت چک آن را به اسناد دریافتنی/پرداختنی می‌برد).
 * - سرمایه رقم تراز‌کننده است (۳۰۱۰).
 * - فقط یک افتتاحیهٔ فعال؛ اصلاح با برگشت کامل و ثبت دوباره، و فقط تا وقتی ماه آن قفل نشده و چک‌هایش دست نخورده‌اند. */

type Section = 'money' | 'customer' | 'supplier' | 'cheque_in' | 'cheque_out' | 'stock' | 'other';
const SECTIONS: Section[] = ['money', 'customer', 'supplier', 'cheque_in', 'cheque_out', 'stock', 'other'];
const SECTION_ROLES = ['cash', 'bank', 'receivable', 'payable', 'inventory', 'cheques_receivable', 'cheques_payable', 'customer_prepayment', 'capital', 'retained_earnings', 'pnl_summary'];

export function OpeningMixin(Base: typeof ServiceCore): any {
  return class extends Base {
    [key: string]: any;

    openingActiveRun() { return this.one("SELECT * FROM opening_runs WHERE status='posted' ORDER BY id DESC LIMIT 1"); }

    getOpeningDraft() {
      this.requirePerm('accounting', 'view');
      const lines = this.all('SELECT * FROM opening_draft_lines ORDER BY section, id').map((r: any) => ({
        id: r.id, section: r.section, refId: r.ref_id, accountCode: r.account_code, tafziliType: r.tafzili_type, tafziliId: r.tafzili_id,
        qty: r.qty, amountRials: Number(r.amount_rials), cheque: r.cheque_json ? JSON.parse(r.cheque_json) : null, note: r.note,
        refName: this.openingRefName(r) }));
      const run = this.openingActiveRun();
      return { dateIso: this.rawSetting('opening_date') || null, lines,
        posted: run ? { runId: run.id, documentId: run.document_id, dateIso: run.date_iso, createdAt: run.created_at } : null };
    }
    openingRefName(r: any): string | null {
      const t: Record<string, string> = { money: 'bank_accounts', customer: 'customers', cheque_in: 'customers', supplier: 'suppliers', cheque_out: 'suppliers', stock: 'products' };
      if (r.section === 'other') return this.one('SELECT name FROM accounts WHERE code=?', r.account_code)?.name ?? null;
      return t[r.section] ? this.one(`SELECT name FROM ${t[r.section]} WHERE id=?`, r.ref_id)?.name ?? null : null;
    }
    setOpeningDate(dateIso: string) {
      this.requirePerm('accounting', 'approve');
      if (!/^\d{4}-\d{2}-\d{2}$/.test(String(dateIso)) || Number.isNaN(Date.parse(dateIso))) throw new Error('تاریخ نامعتبر است');
      this.writeSetting('opening_date', dateIso);
    }
    /** افزودن یا ویرایش یک ردیف پیش‌نویس (id بدهید تا ویرایش شود). */
    saveOpeningLine(input: { id?: number; section: Section; refId?: number; accountCode?: string; tafziliType?: string | null; tafziliId?: number | null;
      qty?: number; amountRials: number; cheque?: any; note?: string }) {
      this.requirePerm('accounting', 'approve');
      if (this.openingActiveRun()) throw new Error('افتتاحیه ثبت شده است؛ برای اصلاح اول آن را برگشت بزنید');
      const sec = input.section;
      if (!SECTIONS.includes(sec)) throw new Error('بخش نامعتبر است');
      const amt = Number(input.amountRials);
      if (!Number.isSafeInteger(amt)) throw new Error('مبلغ باید عدد صحیح ریالی باشد');
      const ref = input.refId != null ? Number(input.refId) : null;
      const need = (table: string, fa: string) => { if (!ref || !this.one(`SELECT 1 FROM ${table} WHERE id=?`, ref)) throw new Error(`${fa} پیدا نشد`); };
      let qty: number | null = null, account: string | null = null, tt: string | null = null, ti: number | null = null, cheque: any = null;
      if (sec === 'money') { need('bank_accounts', 'صندوق یا بانک'); if (!amt) throw new Error('مبلغ صفر است'); }
      if (sec === 'customer' || sec === 'cheque_in') need('customers', 'مشتری');
      if (sec === 'supplier' || sec === 'cheque_out') need('suppliers', 'تأمین‌کننده');
      if ((sec === 'customer' || sec === 'supplier') && !amt) throw new Error('مبلغ صفر است');
      if (sec === 'cheque_in' || sec === 'cheque_out') {
        if (amt <= 0) throw new Error('مبلغ چک باید مثبت باشد');
        const c = input.cheque ?? {};
        if (!String(c.chequeNumber ?? '').trim()) throw new Error('شمارهٔ چک لازم است');
        if (!/^\d{4}-\d{2}-\d{2}$/.test(String(c.dueDateIso ?? ''))) throw new Error('سررسید چک لازم است');
        if (sec === 'cheque_out' && !this.one("SELECT 1 FROM bank_accounts WHERE id=? AND kind='bank'", Number(c.bankAccountId))) throw new Error('حساب بانکی چک پرداختی را انتخاب کنید');
        if (c.sayadId) this.validateSayad(c.sayadId);
        cheque = { ...c, chequeNumber: String(c.chequeNumber).trim() };
      }
      if (sec === 'stock') {
        need('products', 'کالا');
        qty = Number(input.qty);
        if (!Number.isSafeInteger(qty) || qty <= 0) throw new Error('تعداد یا وزن کالا باید عدد صحیح مثبت باشد');
        if (amt < 0) throw new Error('ارزش کالا منفی نمی‌شود');
      }
      if (sec === 'other') {
        account = String(input.accountCode ?? '');
        const a = this.one('SELECT code, level, statement, active, tafzili_type FROM accounts WHERE code=?', account);
        if (!a || Number(a.level) !== 3 || !a.active) throw new Error('حساب باید معین فعال باشد');
        if (a.statement !== 'balance') throw new Error('در افتتاحیه فقط حساب‌های ترازنامه‌ای می‌آیند');
        if (SECTION_ROLES.some(r => this.acc(r) === account)) throw new Error('این حساب بخش خودش را دارد (صندوق، اشخاص، چک، انبار یا سرمایه)');
        if (!amt) throw new Error('مبلغ صفر است');
        tt = input.tafziliType ?? null; ti = input.tafziliId ?? null;
        if (a.tafzili_type && (tt !== a.tafzili_type || !ti)) throw new Error('این حساب تفصیلی لازم دارد');
      }
      const vals = [sec, ref, account, tt, ti, qty, amt, cheque ? JSON.stringify(cheque) : null, input.note ?? null];
      if (input.id) {
        if (!this.one('SELECT 1 FROM opening_draft_lines WHERE id=?', input.id)) throw new Error('ردیف پیدا نشد');
        this.db.prepare('UPDATE opening_draft_lines SET section=?,ref_id=?,account_code=?,tafzili_type=?,tafzili_id=?,qty=?,amount_rials=?,cheque_json=?,note=? WHERE id=?').run(...vals as any[], input.id);
        return input.id;
      }
      return this.run('INSERT INTO opening_draft_lines(section,ref_id,account_code,tafzili_type,tafzili_id,qty,amount_rials,cheque_json,note) VALUES (?,?,?,?,?,?,?,?,?)', ...vals);
    }
    removeOpeningLine(id: number) {
      this.requirePerm('accounting', 'approve');
      if (this.openingActiveRun()) throw new Error('افتتاحیه ثبت شده است؛ برای اصلاح اول آن را برگشت بزنید');
      this.db.prepare('DELETE FROM opening_draft_lines WHERE id=?').run(id);
    }

    /** ساخت ردیف‌های دفتر از پیش‌نویس (بدون ثبت). */
    buildOpening() {
      const date = this.rawSetting('opening_date');
      const rows = this.all('SELECT * FROM opening_draft_lines ORDER BY id');
      const lines: JLine[] = [];
      const warnings: string[] = [], errors: string[] = [];
      if (!date) errors.push('تاریخ شروع انتخاب نشده است');
      let stockValue = 0, chequesIn = 0, chequesOut = 0;
      const stockSeen = new Set<number>();
      for (const r of rows) {
        const amt = Number(r.amount_rials);
        switch (r.section) {
          case 'money': lines.push({ ...this.moneyLine(r.ref_id), ...(amt > 0 ? { debit: amt } : { credit: -amt }), description: 'افتتاحیه' }); break;
          case 'customer': lines.push(amt > 0
            ? { account: this.acc('receivable'), tafziliType: 'customer', tafziliId: r.ref_id, debit: amt, description: 'ماندهٔ افتتاحیه' }
            : { account: this.acc('customer_prepayment'), tafziliType: 'customer', tafziliId: r.ref_id, credit: -amt, description: 'پیش‌دریافت افتتاحیه' }); break;
          case 'supplier': lines.push({ account: this.acc('payable'), tafziliType: 'supplier', tafziliId: r.ref_id,
            ...(amt > 0 ? { credit: amt } : { debit: -amt }), description: amt > 0 ? 'ماندهٔ افتتاحیه' : 'پیش‌پرداخت افتتاحیه' }); break;
          case 'cheque_in': chequesIn += amt; lines.push({ account: this.acc('receivable'), tafziliType: 'customer', tafziliId: r.ref_id, debit: amt, description: 'چک در دست (افتتاحیه)' }); break;
          case 'cheque_out': chequesOut += amt; lines.push({ account: this.acc('payable'), tafziliType: 'supplier', tafziliId: r.ref_id, credit: amt, description: 'چک پرداختی پاس‌نشده (افتتاحیه)' }); break;
          case 'stock': {
            if (stockSeen.has(r.ref_id)) errors.push(`کالای «${this.openingRefName(r)}» دو بار آمده است`);
            stockSeen.add(r.ref_id);
            // حرکت‌های افتتاحیهٔ برگشت‌خورده (و برگشتش) حساب نمی‌شوند.
            const first = this.one(`SELECT MIN(d.date_iso) d FROM stock_movements sm JOIN documents d ON d.id=sm.document_id
              WHERE sm.product_id=? AND d.doc_type NOT IN ('opening_balance','opening_balance_reversal')`, r.ref_id)?.d;
            if (first && date && first <= date) errors.push(`کالای «${this.openingRefName(r)}» از ${first} حرکت انبار دارد؛ تاریخ شروع باید قبل از آن باشد`);
            if (amt === 0) warnings.push(`ارزش کالای «${this.openingRefName(r)}» صفر است`);
            stockValue += amt; break;
          }
          case 'other': lines.push({ account: r.account_code, tafziliType: r.tafzili_type, tafziliId: r.tafzili_id,
            ...(amt > 0 ? { debit: amt } : { credit: -amt }), description: r.note || 'افتتاحیه' }); break;
        }
      }
      if (stockValue) lines.push({ account: this.acc('inventory'), debit: stockValue, description: 'موجودی کالای افتتاحیه' });
      const d = lines.reduce((s, l) => s + (l.debit ?? 0), 0), c = lines.reduce((s, l) => s + (l.credit ?? 0), 0);
      const capital = d - c;
      if (capital) lines.push({ account: this.acc('capital'), ...(capital > 0 ? { credit: capital } : { debit: -capital }), description: 'سرمایهٔ اول دوره (رقم تراز‌کننده)' });
      if (capital < 0) warnings.push('بدهی‌ها از دارایی‌ها بیشتر است؛ سرمایه منفی می‌شود');
      if (!rows.length) errors.push('پیش‌نویس خالی است');
      if (date && this.one("SELECT 1 FROM fiscal_periods WHERE status='locked' AND ? BETWEEN start_iso AND end_iso", date)) errors.push('ماه تاریخ شروع قفل است');
      if (date && this.one("SELECT 1 FROM fiscal_years WHERE status='closed' AND end_iso >= ?", date)) errors.push('تاریخ شروع در سال مالی بسته است');
      if (this.openingActiveRun()) errors.push('افتتاحیه قبلاً ثبت شده است');
      const docsBefore = date ? Number(this.one("SELECT COUNT(*) n FROM documents WHERE status<>'draft' AND date_iso < ?", date).n) : 0;
      if (docsBefore) warnings.push(`${docsBefore} سند قبل از تاریخ شروع هست؛ ماندهٔ آن‌ها روی افتتاحیه جمع می‌شود`);
      return { dateIso: date, rows, lines, stockValue, chequesIn, chequesOut, capital, errors, warnings };
    }
    /** پیش‌نمایش: جمع دارایی، بدهی، سرمایه و ردیف‌های سند، بدون ثبت. */
    previewOpening() {
      this.requirePerm('accounting', 'view');
      const b = this.buildOpening();
      const sumBy = (pred: (code: string) => boolean, side: 'debit' | 'credit') => b.lines.filter(l => pred(l.account)).reduce((s, l) => s + ((l as any)[side] ?? 0) - ((l as any)[side === 'debit' ? 'credit' : 'debit'] ?? 0), 0);
      const kind = (code: string) => this.one('SELECT statement_line FROM accounts WHERE code=?', code)?.statement_line;
      const isAsset = (c: string) => ['current_assets', 'noncurrent_assets'].includes(kind(c));
      const isLiab = (c: string) => ['current_liabilities', 'longterm_liabilities'].includes(kind(c));
      // چک‌ها بعد از ثبت از دریافتنی/پرداختنی به اسناد دریافتنی/پرداختنی می‌روند؛ جمع‌ها عوض نمی‌شود.
      return { dateIso: b.dateIso, ok: b.errors.length === 0, errors: b.errors, warnings: b.warnings,
        totalAssets: sumBy(isAsset, 'debit'), totalLiabilities: sumBy(isLiab, 'credit'), capital: b.capital,
        stockValue: b.stockValue, chequesIn: b.chequesIn, chequesOut: b.chequesOut,
        lines: b.lines.map(l => ({ accountCode: l.account, accountName: this.one('SELECT name FROM accounts WHERE code=?', l.account)?.name ?? null,
          tafziliType: l.tafziliType ?? null, tafziliId: l.tafziliId ?? null, debit: l.debit ?? 0, credit: l.credit ?? 0, description: l.description ?? null })) };
    }
    postOpening() {
      this.requirePerm('accounting', 'approve');
      const b = this.buildOpening();
      if (b.errors.length) throw new Error('ثبت افتتاحیه ممکن نیست: ' + b.errors.join('؛ '));
      const date = b.dateIso as string;
      this.checkDocDate(date);
      if (this.dbPath) eventBackup(this.db, this.dbPath, 'opening-balance');
      return this.tx(() => {
        const total = b.lines.reduce((s, l) => s + (l.debit ?? 0), 0);
        const docId = this.insertDocument('opening_balance', date, null, null, { total }, null, 'ماندهٔ افتتاحیهٔ شروع کار');
        const products: number[] = [];
        for (const r of b.rows.filter((x: any) => x.section === 'stock')) {
          const qty = Number(r.qty), amt = Number(r.amount_rials);
          const lineId = this.run(`INSERT INTO document_lines(document_id,product_id,qty,unit_price_rials,gross_rials,discount_rials,net_rials,cost_rials,qty_base)
            VALUES (?,?,?,0,?,0,?,?,?)`, docId, r.ref_id, qty, amt, amt, amt, qty);
          this.run('INSERT INTO stock_movements(product_id,document_id,document_line_id,qty,unit_cost_scaled,amount_rials,movement_type) VALUES (?,?,?,?,?,?,?)',
            r.ref_id, docId, lineId, qty, Math.round((amt * COST_SCALE) / qty), amt, 'opening');
          products.push(r.ref_id);
        }
        this.journal(docId, date, 'ماندهٔ افتتاحیهٔ شروع کار', b.lines);
        const chequeIds: number[] = [], chequeDocs: number[] = [];
        for (const r of b.rows.filter((x: any) => x.section === 'cheque_in' || x.section === 'cheque_out')) {
          const c = JSON.parse(r.cheque_json);
          const id = r.section === 'cheque_in'
            ? this.receiveCheque({ ...c, customerId: r.ref_id, amountRials: Number(r.amount_rials), dateIso: date })
            : this.issueCheque({ ...c, supplierId: r.ref_id, amountRials: Number(r.amount_rials), dateIso: date });
          chequeIds.push(id);
          chequeDocs.push(Number(this.one('SELECT document_id FROM cheques WHERE id=?', id).document_id));
        }
        const runId = this.run('INSERT INTO opening_runs(document_id,date_iso,cheque_ids,cheque_doc_ids,created_by) VALUES (?,?,?,?,?)',
          docId, date, JSON.stringify(chequeIds), JSON.stringify(chequeDocs), this.actor());
        this.audit(this.actor(), 'approve', 'opening_balance', docId, 'total', null, String(total));
        if (products.length && typeof this.queueStockSync === 'function') this.queueStockSync(products, docId);
        return { runId, documentId: docId, chequeIds, capital: b.capital };
      });
    }
    /** برگشت کامل افتتاحیه (همان تاریخ)، فقط وقتی ماهش باز است و چک‌هایش دست نخورده‌اند؛ پیش‌نویس برای اصلاح می‌ماند. */
    reverseOpening(reason: string) {
      this.requirePerm('accounting', 'approve');
      if (!String(reason ?? '').trim()) throw new Error('دلیل برگشت لازم است');
      const run = this.openingActiveRun();
      if (!run) throw new Error('افتتاحیهٔ ثبت‌شده‌ای نیست');
      const cheques: number[] = JSON.parse(run.cheque_ids), docs: number[] = JSON.parse(run.cheque_doc_ids);
      for (const id of cheques) {
        const ch = this.one('SELECT status, cheque_number FROM cheques WHERE id=?', id);
        if (!['received', 'issued'].includes(ch?.status)) throw new Error(`چک ${ch?.cheque_number ?? id} بعد از افتتاحیه عملیات خورده است؛ اول آن را برگردانید`);
      }
      return this.tx(() => {
        for (const d of docs) this.reverseDocument(d, 'برگشت افتتاحیه: ' + reason, run.date_iso);
        for (const id of cheques) {
          const ch = this.one('SELECT status FROM cheques WHERE id=?', id);
          // شمارهٔ چک باطل آزاد می‌شود تا ثبت دوبارهٔ افتتاحیه با همان شماره ممکن باشد (یکتایی شماره در هر حساب).
          this.db.prepare("UPDATE cheques SET status='cancelled', cheque_number=cheque_number || ' (لغو ' || id || ')' WHERE id=?").run(id);
          // برگشت سند چک خودش چک را باطل و رویدادش را ثبت می‌کند (از v0.43.6)؛ رویداد دوم ثبت نمی‌شود.
          if (ch.status !== 'cancelled') this.chequeEvent(id, 'cancelled', ch.status, 'cancelled', run.date_iso, { note: 'برگشت افتتاحیه' } as any);
        }
        // ردیف برگ چک صادرشده آزاد می‌شود تا دوباره قابل استفاده باشد
        this.db.prepare(`UPDATE cheque_leaves SET status='blank', cheque_id=NULL WHERE cheque_id IN (SELECT value FROM json_each(?))`).run(run.cheque_ids);
        const rev = this.reverseDocument(run.document_id, 'برگشت افتتاحیه: ' + reason, run.date_iso);
        this.db.prepare("UPDATE opening_runs SET status='reversed', reversed_at=?, reverse_reason=? WHERE id=?").run(new Date().toISOString(), String(reason).trim(), run.id);
        return { reversalDocumentId: rev };
      });
    }
  };
}
