import { ServiceCore, today, type JLine } from './core';
import { jalaliAddMonths, jalaliMonthDays, jalaliParts, jalaliToIso } from '../../shared/jalali';

/* سند دوره‌ای و دفتر دارایی ثابت (مرحلهٔ «ب»)
 * سند دوره‌ای: الگو با ردیف‌های ثابت و روز ماه شمسی (۰ = آخر ماه). runScheduledAccounting همهٔ نوبت‌های سررسیدشده را
 *   با تاریخ خودشان می‌سازد؛ هر نوبت یک ردیف یکتا در recurring_runs دارد پس هیچ‌وقت دو بار ساخته نمی‌شود.
 *   ماه قفل ← «جامانده»؛ خطا (مثلاً حساب غیرفعال) ← «ناموفق»؛ هر دو با postMissedRecurring در دورهٔ باز ثبت می‌شوند.
 * دارایی ثابت: خط مستقیم (پیش‌فرض) یا نزولی؛ استهلاک ماهانه آخر هر ماه شمسی، یک سند برای همهٔ دارایی‌ها.
 *   ماه خرید اگر روز ≤ ۱۵ باشد کامل حساب می‌شود، وگرنه از ماه بعد. ماه آخر عمر باقیماندهٔ ریالی را جبران می‌کند.
 *   قفل ماه اول استهلاک آن ماه را می‌زند. فروش/کنارگذاشتن: استهلاک تا پایان ماه قبل، سود یا زیان به ۴۱۲۰. */

const MAX_MONTHS = 1200;
type Ym = { jy: number; jm: number };
const ymKey = (x: Ym) => x.jy * 100 + x.jm;
const monthEnd = (x: Ym) => jalaliToIso(x.jy, x.jm, jalaliMonthDays(x.jy, x.jm));

export function ScheduleMixin(Base: typeof ServiceCore): any {
  return class extends Base {
    [key: string]: any;

    periodClosedAt(dateIso: string): boolean {
      return !!this.one("SELECT 1 FROM fiscal_periods WHERE status='locked' AND ? BETWEEN start_iso AND end_iso", dateIso)
        || !!this.one("SELECT 1 FROM fiscal_years WHERE status='closed' AND ? BETWEEN start_iso AND end_iso", dateIso);
    }

    // ---------- سند دوره‌ای ----------
    saveRecurring(input: { id?: number; name: string; description: string; lines: any[]; dayOfMonth: number; startIso: string; endIso?: string | null; mode?: 'post' | 'draft' }) {
      this.requirePerm('accounting', 'approve');
      const name = String(input.name ?? '').trim();
      if (!name) throw new Error('نام الگو لازم است');
      const day = Number(input.dayOfMonth);
      if (!Number.isInteger(day) || day < 0 || day > 29) throw new Error('روز ماه باید ۱ تا ۲۹ یا «آخر ماه» باشد');
      const iso = /^\d{4}-\d{2}-\d{2}$/;
      if (!iso.test(String(input.startIso))) throw new Error('تاریخ شروع لازم است');
      if (input.endIso && (!iso.test(input.endIso) || input.endIso < input.startIso)) throw new Error('تاریخ پایان نامعتبر است');
      const mode = input.mode ?? 'post';
      if (!['post', 'draft'].includes(mode)) throw new Error('حالت نامعتبر است');
      this.validateVoucher({ description: input.description, lines: input.lines } as any); // همان قواعد سند دستی
      const lines = JSON.stringify(this.normalizeVoucherLines(input.lines));
      const desc = String(input.description).trim();
      if (input.id) {
        const old = this.one('SELECT * FROM recurring_templates WHERE id=?', input.id);
        if (!old) throw new Error('الگو پیدا نشد');
        this.db.prepare(`UPDATE recurring_templates SET name=?, description=?, lines_json=?, day_of_month=?, start_iso=?, end_iso=?, mode=?, updated_at=? WHERE id=?`)
          .run(name, desc, lines, day, input.startIso, input.endIso ?? null, mode, new Date().toISOString(), input.id);
        this.audit(this.actor(), 'update', 'recurring_template', input.id, 'lines_json', old.lines_json, lines);
        return input.id;
      }
      const id = this.run('INSERT INTO recurring_templates(name,description,lines_json,day_of_month,start_iso,end_iso,mode) VALUES (?,?,?,?,?,?,?)',
        name, desc, lines, day, input.startIso, input.endIso ?? null, mode);
      this.audit(this.actor(), 'create', 'recurring_template', id, 'name', null, name);
      return id;
    }
    setRecurringActive(id: number, active: boolean) {
      this.requirePerm('accounting', 'approve');
      if (!this.one('SELECT 1 FROM recurring_templates WHERE id=?', id)) throw new Error('الگو پیدا نشد');
      this.db.prepare('UPDATE recurring_templates SET active=?, updated_at=? WHERE id=?').run(active ? 1 : 0, new Date().toISOString(), id);
      this.audit(this.actor(), 'update', 'recurring_template', id, 'active', null, active ? '1' : '0');
    }
    recurringDueDates(t: any, untilIso: string): string[] {
      const out: string[] = [];
      let ym: Ym = jalaliParts(t.start_iso);
      for (let i = 0; i < MAX_MONTHS; i++) {
        const md = jalaliMonthDays(ym.jy, ym.jm);
        const d = jalaliToIso(ym.jy, ym.jm, t.day_of_month === 0 ? md : Math.min(t.day_of_month, md));
        if (d > untilIso || (t.end_iso && d > t.end_iso)) break;
        if (d >= t.start_iso) out.push(d);
        ym = jalaliAddMonths(ym.jy, ym.jm, 1);
      }
      return out;
    }
    listRecurring() {
      this.requirePerm('accounting', 'view');
      return this.all('SELECT * FROM recurring_templates ORDER BY active DESC, name').map((t: any) => {
        const next = this.recurringDueDates(t, '9999-12-31').find(d => !this.one('SELECT 1 FROM recurring_runs WHERE template_id=? AND due_iso=?', t.id, d)) ?? null;
        const last = this.one('SELECT due_iso, status FROM recurring_runs WHERE template_id=? ORDER BY due_iso DESC LIMIT 1', t.id);
        const pending = Number(this.one("SELECT COUNT(*) n FROM recurring_runs WHERE template_id=? AND status IN ('missed','failed')", t.id).n);
        return { id: t.id, name: t.name, description: t.description, lines: JSON.parse(t.lines_json), dayOfMonth: t.day_of_month,
          startIso: t.start_iso, endIso: t.end_iso, mode: t.mode, active: !!t.active,
          totalRials: JSON.parse(t.lines_json).reduce((s: number, l: any) => s + Number(l.debitRials ?? 0), 0),
          nextDueIso: t.active ? next : null, lastRun: last ? { dueIso: last.due_iso, status: last.status } : null, pendingCount: pending };
      });
    }
    recurringRuns(templateId?: number) {
      this.requirePerm('accounting', 'view');
      return this.all(`SELECT r.*, t.name FROM recurring_runs r JOIN recurring_templates t ON t.id=r.template_id
        ${templateId ? 'WHERE r.template_id=?' : ''} ORDER BY r.due_iso DESC, r.id DESC LIMIT 500`, ...(templateId ? [templateId] : []))
        .map((r: any) => ({ id: r.id, templateId: r.template_id, name: r.name, dueIso: r.due_iso, status: r.status,
          statusFa: ({ posted: 'ثبت شد', drafted: 'یادداشت شد', missed: 'جامانده (ماه قفل)', failed: 'ناموفق' } as any)[r.status], documentId: r.document_id, note: r.note }));
    }
    makeRecurringDoc(t: any, dateIso: string, mode: string): number {
      const lines = JSON.parse(t.lines_json);
      const description = `${t.description}`;
      return this.withBypass(() => mode === 'draft'
        ? this.createVoucherDraft({ dateIso, description, lines })
        : this.postVoucherDirect({ dateIso, description, lines }));
    }
    runRecurring(untilIso: string) {
      let posted = 0, drafted = 0, missed = 0, failed = 0;
      for (const t of this.all('SELECT * FROM recurring_templates WHERE active=1 ORDER BY id')) {
        for (const due of this.recurringDueDates(t, untilIso)) {
          if (this.one('SELECT 1 FROM recurring_runs WHERE template_id=? AND due_iso=?', t.id, due)) continue;
          if (this.periodClosedAt(due)) {
            this.run("INSERT INTO recurring_runs(template_id,due_iso,status,note) VALUES (?,?,'missed','ماه این تاریخ قفل بود')", t.id, due);
            missed++; continue;
          }
          try {
            this.tx(() => {
              const docId = this.makeRecurringDoc(t, due, t.mode);
              this.run('INSERT INTO recurring_runs(template_id,due_iso,status,document_id) VALUES (?,?,?,?)', t.id, due, t.mode === 'draft' ? 'drafted' : 'posted', docId);
            });
            if (t.mode === 'draft') drafted++; else posted++;
          } catch (e: any) {
            this.run("INSERT INTO recurring_runs(template_id,due_iso,status,note) VALUES (?,?,'failed',?)", t.id, due, String(e?.message ?? e));
            failed++;
          }
        }
      }
      return { posted, drafted, missed, failed };
    }
    /** نوبت جامانده یا ناموفق را با تاریخی در دورهٔ باز ثبت می‌کند. */
    postMissedRecurring(runId: number, dateIso?: string) {
      this.requirePerm('accounting', 'approve');
      const r = this.one('SELECT * FROM recurring_runs WHERE id=?', runId);
      if (!r || !['missed', 'failed'].includes(r.status)) throw new Error('این نوبت جامانده یا ناموفق نیست');
      const t = this.one('SELECT * FROM recurring_templates WHERE id=?', r.template_id);
      const date = dateIso ?? today();
      this.checkDocDate(date);
      return this.tx(() => {
        const docId = this.makeRecurringDoc(t, date, 'post');
        this.db.prepare("UPDATE recurring_runs SET status='posted', document_id=?, note=? WHERE id=?").run(docId, `نوبت ${r.due_iso} با تاریخ ${date} ثبت شد`, runId);
        return docId;
      });
    }

    // ---------- دارایی ثابت ----------
    assetAccountOk(code: string) {
      const a = this.one('SELECT code, level, active, statement_line FROM accounts WHERE code=?', code);
      if (!a || Number(a.level) !== 3 || !a.active) throw new Error('حساب دارایی باید معین فعال باشد');
      if (a.statement_line !== 'noncurrent_assets' || code === this.acc('accumulated_depreciation')) throw new Error('حساب باید از دارایی‌های ثابت باشد');
    }
    registerAsset(input: { name: string; accountCode: string; acquiredIso: string; costRials: number; salvageRials?: number; lifeMonths?: number | null;
      method?: 'straight' | 'declining'; rateBp?: number; payment: { kind: 'bank'; bankAccountId: number } | { kind: 'supplier'; supplierId: number } | { kind: 'opening'; openingAccumRials?: number; depreciationStartIso?: string } }) {
      this.requirePerm('accounting', 'approve');
      const name = String(input.name ?? '').trim();
      if (!name) throw new Error('نام دارایی لازم است');
      this.assetAccountOk(input.accountCode);
      const cost = Number(input.costRials), salvage = Number(input.salvageRials ?? 0);
      if (!Number.isSafeInteger(cost) || cost <= 0) throw new Error('بهای دارایی باید عدد صحیح مثبت باشد');
      if (!Number.isSafeInteger(salvage) || salvage < 0 || salvage >= cost) throw new Error('ارزش اسقاط نامعتبر است');
      const method = input.method ?? 'straight';
      const life = input.lifeMonths == null ? null : Number(input.lifeMonths);
      if (method === 'straight' && (!Number.isInteger(life) || (life as number) <= 0)) throw new Error('عمر مفید (ماه) برای خط مستقیم لازم است');
      if (life != null && (!Number.isInteger(life) || life <= 0)) throw new Error('عمر مفید نامعتبر است');
      const rate = method === 'declining' ? Number(input.rateBp) : null;
      if (method === 'declining' && (!Number.isInteger(rate) || (rate as number) <= 0 || (rate as number) > 10000)) throw new Error('نرخ نزولی سالانه نامعتبر است');
      if (!/^\d{4}-\d{2}-\d{2}$/.test(String(input.acquiredIso))) throw new Error('تاریخ خرید لازم است');
      const pay: any = input.payment ?? {};
      let first: Ym, openingAccum = 0;
      if (pay.kind === 'opening') {
        openingAccum = Number(pay.openingAccumRials ?? 0);
        if (!Number.isSafeInteger(openingAccum) || openingAccum < 0 || openingAccum > cost - salvage) throw new Error('استهلاک انباشتهٔ قبلی نامعتبر است');
        const startIso = pay.depreciationStartIso || this.rawSetting('opening_date') || input.acquiredIso;
        first = jalaliParts(startIso);
      } else {
        const p = jalaliParts(input.acquiredIso);
        first = p.jd <= 15 ? { jy: p.jy, jm: p.jm } : jalaliAddMonths(p.jy, p.jm, 1);
      }
      return this.tx(() => {
        let docId: number | null = null;
        if (pay.kind === 'bank' || pay.kind === 'supplier') {
          this.checkDocDate(input.acquiredIso);
          const credit: JLine = pay.kind === 'bank' ? { ...this.moneyLine(pay.bankAccountId), credit: cost }
            : (() => { if (!this.one('SELECT 1 FROM suppliers WHERE id=?', pay.supplierId)) throw new Error('تأمین‌کننده پیدا نشد');
              return { account: this.acc('payable'), tafziliType: 'supplier', tafziliId: pay.supplierId, credit: cost }; })();
          docId = this.postSimpleDoc('asset_purchase', input.acquiredIso, `خرید دارایی: ${name}`, [{ account: input.accountCode, debit: cost, description: name }, { ...credit, description: name }]);
        } else if (pay.kind !== 'opening') throw new Error('روش پرداخت دارایی نامعتبر است');
        const id = this.run(`INSERT INTO fixed_assets(name,account_code,acquired_iso,cost_rials,salvage_rials,life_months,method,rate_bp,opening_accum_rials,first_jy,first_jm,source,acquire_doc_id)
          VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`, name, input.accountCode, input.acquiredIso, cost, salvage, life, method, rate, openingAccum, first.jy, first.jm,
          pay.kind === 'opening' ? 'opening' : 'purchase', docId);
        this.audit(this.actor(), 'create', 'fixed_asset', id, 'cost', null, String(cost));
        return id;
      });
    }
    /** مبلغ استهلاک ماه بعدی با توجه به آنچه تا حالا ثبت شده. */
    nextDepreciation(a: any, postedSum: number, postedCount: number): number {
      const cost = Number(a.cost_rials), salvage = Number(a.salvage_rials), opening = Number(a.opening_accum_rials);
      const base = cost - salvage - opening - postedSum;
      if (base <= 0) return 0;
      const life = a.life_months == null ? null : Number(a.life_months);
      if (life != null && postedCount >= life) return 0;
      if (life != null && postedCount === life - 1) return base;
      if (a.method === 'declining') {
        const bv = cost - opening - postedSum;
        return Math.min(base, Math.floor((bv * Number(a.rate_bp)) / 10000 / 12));
      }
      return Math.floor(base / ((life as number) - postedCount));
    }
    /** برنامهٔ استهلاک ماه‌های بعد (ثبت‌نشده) تا untilIso؛ با ماه قفل متوقف می‌شود. */
    depreciationPlan(untilIso: string, assetIds?: number[]) {
      const plan: { ym: Ym; asset: any; amount: number }[] = [];
      const blocked: { assetId: number; name: string; ym: Ym }[] = [];
      const assets = this.all("SELECT * FROM fixed_assets WHERE status='active' ORDER BY id").filter((a: any) => !assetIds || assetIds.includes(a.id));
      for (const a of assets) {
        const done = this.all('SELECT jy, jm, amount_rials FROM asset_depreciations WHERE asset_id=?', a.id);
        const doneKeys = new Set(done.map((d: any) => d.jy * 100 + d.jm));
        let sum = done.reduce((s: number, d: any) => s + Number(d.amount_rials), 0), count = done.length;
        let ym: Ym = { jy: a.first_jy, jm: a.first_jm };
        for (let i = 0; i < MAX_MONTHS && monthEnd(ym) <= untilIso; i++, ym = jalaliAddMonths(ym.jy, ym.jm, 1)) {
          if (doneKeys.has(ymKey(ym))) continue;
          const amt = this.nextDepreciation(a, sum, count);
          if (amt <= 0) break;
          if (this.periodClosedAt(monthEnd(ym))) { blocked.push({ assetId: a.id, name: a.name, ym }); break; }
          plan.push({ ym, asset: a, amount: amt });
          sum += amt; count++;
        }
      }
      return { plan, blocked };
    }
    postDepreciationThrough(untilIso: string, assetIds?: number[]) {
      const { plan, blocked } = this.depreciationPlan(untilIso, assetIds);
      const byMonth = new Map<number, { ym: Ym; items: { asset: any; amount: number }[] }>();
      for (const p of plan) {
        const k = ymKey(p.ym);
        if (!byMonth.has(k)) byMonth.set(k, { ym: p.ym, items: [] });
        byMonth.get(k)!.items.push(p);
      }
      const docs: number[] = [];
      this.tx(() => {
        for (const k of [...byMonth.keys()].sort((a, b) => a - b)) {
          const { ym, items } = byMonth.get(k)!;
          const date = monthEnd(ym);
          this.ensureFiscalYearFor(date);
          const lines: JLine[] = [];
          for (const it of items) {
            lines.push({ account: this.acc('depreciation_expense'), debit: it.amount, description: `استهلاک ${it.asset.name}` });
            lines.push({ account: this.acc('accumulated_depreciation'), credit: it.amount, description: `استهلاک ${it.asset.name}` });
          }
          const docId = this.postSimpleDoc('depreciation', date, `استهلاک ماه ${ym.jm}/${ym.jy}`, lines);
          for (const it of items) this.run('INSERT INTO asset_depreciations(asset_id,jy,jm,amount_rials,document_id) VALUES (?,?,?,?,?)', it.asset.id, ym.jy, ym.jm, it.amount, docId);
          docs.push(docId);
        }
      });
      return { documents: docs.length, months: byMonth.size, blocked };
    }
    assetAccum(a: any, asOfIso = '9999-12-31'): number {
      const rows = this.all('SELECT jy, jm, amount_rials FROM asset_depreciations WHERE asset_id=?', a.id);
      return Number(a.opening_accum_rials) + rows.filter((r: any) => monthEnd(r) <= asOfIso).reduce((s: number, r: any) => s + Number(r.amount_rials), 0);
    }
    disposeAsset(id: number, input: { dateIso: string; saleRials?: number; bankAccountId?: number; note?: string }) {
      this.requirePerm('accounting', 'approve');
      const a = this.one('SELECT * FROM fixed_assets WHERE id=?', id);
      if (!a) throw new Error('دارایی پیدا نشد');
      if (a.status !== 'active') throw new Error('این دارایی قبلاً کنار گذاشته شده است');
      const date = input.dateIso;
      if (!/^\d{4}-\d{2}-\d{2}$/.test(String(date)) || date < a.acquired_iso) throw new Error('تاریخ نامعتبر است');
      const sale = Number(input.saleRials ?? 0);
      if (!Number.isSafeInteger(sale) || sale < 0) throw new Error('مبلغ فروش نامعتبر است');
      if (sale > 0 && !input.bankAccountId) throw new Error('صندوق یا بانک دریافت را انتخاب کنید');
      this.checkDocDate(date);
      return this.tx(() => {
        const p = jalaliParts(date);
        const prevEnd = monthEnd(jalaliAddMonths(p.jy, p.jm, -1));
        const dep = this.postDepreciationThrough(prevEnd, [id]);
        if (dep.blocked.length) throw new Error('استهلاک ماه‌های قبل در ماه قفل جامانده است؛ اول آن را روشن کنید');
        const accum = this.assetAccum(a);
        const cost = Number(a.cost_rials);
        const result = sale - (cost - accum); // مثبت = سود
        const lines: JLine[] = [];
        if (accum) lines.push({ account: this.acc('accumulated_depreciation'), debit: accum, description: a.name });
        if (sale) lines.push({ ...this.moneyLine(input.bankAccountId as number), debit: sale, description: a.name });
        if (result < 0) lines.push({ account: this.acc('asset_disposal_result'), debit: -result, description: 'زیان فروش دارایی' });
        lines.push({ account: a.account_code, credit: cost, description: a.name });
        if (result > 0) lines.push({ account: this.acc('asset_disposal_result'), credit: result, description: 'سود فروش دارایی' });
        const docId = this.postSimpleDoc('asset_disposal', date, `${sale ? 'فروش' : 'کنارگذاشتن'} دارایی: ${a.name}${input.note ? ' — ' + input.note : ''}`, lines);
        this.db.prepare("UPDATE fixed_assets SET status='disposed', disposed_iso=?, dispose_doc_id=? WHERE id=?").run(date, docId, id);
        this.audit(this.actor(), 'update', 'fixed_asset', id, 'status', 'active', 'disposed');
        return { documentId: docId, accumulated: accum, bookValue: cost - accum, result };
      });
    }
    assetRegister(asOfIso?: string) {
      this.requirePerm('accounting', 'view');
      const asOf = asOfIso ?? today();
      const rows = this.all('SELECT * FROM fixed_assets WHERE acquired_iso <= ? ORDER BY account_code, id', asOf).map((a: any) => {
        const disposed = a.status === 'disposed' && a.disposed_iso <= asOf;
        const accum = disposed ? 0 : this.assetAccum(a, asOf);
        const cost = disposed ? 0 : Number(a.cost_rials);
        return { id: a.id, name: a.name, accountCode: a.account_code, acquiredIso: a.acquired_iso, method: a.method,
          methodFa: a.method === 'straight' ? 'خط مستقیم' : 'نزولی', lifeMonths: a.life_months, rateBp: a.rate_bp,
          costRials: Number(a.cost_rials), salvageRials: Number(a.salvage_rials), accumulatedRials: accum, bookValueRials: cost - accum,
          status: disposed ? 'disposed' : 'active', statusFa: disposed ? 'کنار گذاشته' : 'فعال', source: a.source, monthsPosted: Number(this.one('SELECT COUNT(*) n FROM asset_depreciations WHERE asset_id=?', a.id).n) };
      });
      const active = rows.filter((r: any) => r.status === 'active');
      const totalCost = active.reduce((s: number, r: any) => s + r.costRials, 0);
      const totalAccum = active.reduce((s: number, r: any) => s + r.accumulatedRials, 0);
      const accounts = [...new Set(this.all('SELECT DISTINCT account_code c FROM fixed_assets').map((r: any) => r.c))];
      const ledgerBal = (code: string) => Number(this.one(`SELECT COALESCE(SUM(jl.debit_rials-jl.credit_rials),0) b FROM journal_lines jl
        JOIN journal_entries je ON je.id=jl.entry_id LEFT JOIN documents d ON d.id=je.document_id
        WHERE jl.account_code=? AND je.date_iso<=? AND COALESCE(d.doc_type,'') NOT IN ('closing_pnl','closing_result','closing_balance','opening')`, code, asOf).b);
      const ledgerCost = accounts.reduce((s, c) => s + ledgerBal(c), 0);
      const ledgerAccum = -ledgerBal(this.acc('accumulated_depreciation'));
      return { asOfIso: asOf, rows, totalCost, totalAccumulated: totalAccum, totalBook: totalCost - totalAccum,
        ledgerCost, ledgerAccumulated: ledgerAccum, costDifference: ledgerCost - totalCost, accumulatedDifference: ledgerAccum - totalAccum };
    }
    depreciationSchedule(id: number) {
      this.requirePerm('accounting', 'view');
      const a = this.one('SELECT * FROM fixed_assets WHERE id=?', id);
      if (!a) throw new Error('دارایی پیدا نشد');
      const done = this.all('SELECT jy, jm, amount_rials, document_id FROM asset_depreciations WHERE asset_id=? ORDER BY jy, jm', id);
      const rows: any[] = done.map((d: any) => ({ jy: d.jy, jm: d.jm, dateIso: monthEnd(d), amountRials: Number(d.amount_rials), posted: true, documentId: d.document_id }));
      if (a.status === 'active') {
        let sum = done.reduce((s: number, d: any) => s + Number(d.amount_rials), 0), count = done.length;
        let ym: Ym = done.length ? jalaliAddMonths(done[done.length - 1].jy, done[done.length - 1].jm, 1) : { jy: a.first_jy, jm: a.first_jm };
        for (let i = 0; i < MAX_MONTHS; i++, ym = jalaliAddMonths(ym.jy, ym.jm, 1)) {
          const amt = this.nextDepreciation(a, sum, count);
          if (amt <= 0) break;
          rows.push({ jy: ym.jy, jm: ym.jm, dateIso: monthEnd(ym), amountRials: amt, posted: false, documentId: null });
          sum += amt; count++;
        }
      }
      let running = Number(a.opening_accum_rials);
      return rows.map(r => { running += r.amountRials; return { ...r, accumulatedRials: running, bookValueRials: Number(a.cost_rials) - running }; });
    }

    /** اجرای خودکار: در شروع برنامه و هر چند ساعت. */
    runScheduledAccounting(todayIso?: string) {
      const t = todayIso ?? today();
      return this.withBypass(() => {
        const recurring = this.runRecurring(t);
        const dep = this.postDepreciationThrough(t);
        return { ...recurring, depreciationDocs: dep.documents, depreciationBlocked: dep.blocked.length };
      });
    }
  };
}
