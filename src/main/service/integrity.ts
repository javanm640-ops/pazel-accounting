import { ServiceCore, today } from './core';

/* چکاپ سلامت دفاتر: فقط خواندن. هر بند ok / warn / error با تا ۲۰ نمونه.
 * روی دادهٔ سالم همه سبز است؛ تست‌ها هر بند را با خرابی عمدی روی دیتابیس آزمایشی قرمز می‌کنند. */

export type CheckLevel = 'ok' | 'warn' | 'error';
export interface CheckResult { key: string; title: string; level: CheckLevel; message: string; samples: any[]; fix?: string }
/** مقصد کلیک برای رفتن به جای مشکل. UI هر kind را به صفحهٔ خودش می‌برد. */
export type IssueLink =
  | { kind: 'document'; documentId: number }
  | { kind: 'account'; code: string; tafziliType?: string | null; tafziliId?: number | null; fromIso?: string; toIso?: string }
  | { kind: 'product'; productId: number }
  | { kind: 'cheque'; chequeId: number }
  | { kind: 'party'; partyType: 'customer' | 'supplier'; partyId: number }
  | { kind: 'asset'; assetId?: number }
  | { kind: 'recurring'; templateId?: number; runId?: number }
  | { kind: 'opening' } | { kind: 'bankRecon'; bankAccountId: number } | { kind: 'vat'; jy: number; quarter?: number }
  | { kind: 'fiscal'; jy?: number } | { kind: 'sync' } | { kind: 'backup' };
/** اصلاح خودکار امن که UI می‌تواند دکمه‌اش را نشان دهد (همان متدهای عادی سرویس). */
export interface AutoFix { label: string; method: string; args: any[]; confirm?: string }
const CLOSING = "('closing_pnl','closing_result','closing_balance','opening')";
const SAMPLE = 20;

export function IntegrityMixin(Base: typeof ServiceCore): any {
  return class extends Base {
    [key: string]: any;

    integrityCheck(): { ranAt: string; ms: number; level: CheckLevel; counts: Record<CheckLevel, number>; checks: CheckResult[] } {
      this.requirePerm('accounting', 'view');
      const t0 = Date.now();
      const checks: CheckResult[] = [];
      const add = (key: string, title: string, bad: any[], level: CheckLevel, okMsg: string, badMsg: (n: number) => string) =>
        checks.push({ key, title, level: bad.length ? level : 'ok', message: bad.length ? badMsg(bad.length) : okMsg, samples: bad.slice(0, SAMPLE) });
      const safe = (key: string, title: string, fn: () => void) => {
        try { fn(); } catch (e: any) { checks.push({ key, title, level: 'error', message: 'بررسی اجرا نشد: ' + String(e?.message ?? e), samples: [] }); }
      };
      this.withBypass(() => {
        safe('db', 'سلامت فایل دیتابیس', () => {
          const ic = this.all('PRAGMA integrity_check').map((r: any) => Object.values(r)[0]);
          const fk = this.all('PRAGMA foreign_key_check');
          const bad = [...ic.filter((x: any) => x !== 'ok').map((x: any) => ({ problem: x })), ...fk.map((r: any) => ({ table: r.table, rowid: r.rowid, parent: r.parent }))];
          add('db', 'سلامت فایل دیتابیس', bad, 'error', 'فایل سالم و همهٔ ارجاع‌ها درست است', n => `${n} مشکل در فایل یا ارجاع جدول‌ها`);
        });
        safe('balance', 'تراز دفتر', () => {
          const tot = this.one('SELECT COALESCE(SUM(debit_rials),0) d, COALESCE(SUM(credit_rials),0) c FROM journal_lines');
          const bad = this.all(`SELECT je.id entryId, je.document_id documentId, je.date_iso dateIso, SUM(jl.debit_rials) debit, SUM(jl.credit_rials) credit
            FROM journal_entries je LEFT JOIN journal_lines jl ON jl.entry_id=je.id GROUP BY je.id
            HAVING COALESCE(SUM(jl.debit_rials),0)<>COALESCE(SUM(jl.credit_rials),0) OR COUNT(jl.id)<2 LIMIT 200`);
          if (Number(tot.d) !== Number(tot.c)) bad.unshift({ total: true, debit: Number(tot.d), credit: Number(tot.c) });
          add('balance', 'تراز دفتر', bad, 'error', 'کل دفتر و همهٔ سندها تراز است', n => `${n} سند (یا کل دفتر) تراز نیست`);
        });
        safe('accounts', 'حساب و تفصیلی ردیف‌ها', () => {
          const tables: Record<string, string> = { customer: 'customers', supplier: 'suppliers', bank: 'bank_accounts', person: 'tafzili_persons' }; // همان TAFZILI_TABLE
          const bad = this.all(`SELECT jl.id lineId, jl.entry_id entryId, jl.account_code accountCode, a.level, a.tafzili_type need, jl.tafzili_type tafziliType, jl.tafzili_id tafziliId
            FROM journal_lines jl LEFT JOIN accounts a ON a.code=jl.account_code
            WHERE a.code IS NULL OR a.level<>3 OR COALESCE(a.tafzili_type,'')<>COALESCE(jl.tafzili_type,'') OR (a.tafzili_type IS NOT NULL AND jl.tafzili_id IS NULL) LIMIT 200`);
          for (const [type, table] of Object.entries(tables)) {
            bad.push(...this.all(`SELECT jl.id lineId, jl.entry_id entryId, jl.account_code accountCode, jl.tafzili_type tafziliType, jl.tafzili_id tafziliId, 'تفصیلی وجود ندارد' problem
              FROM journal_lines jl WHERE jl.tafzili_type=? AND jl.tafzili_id NOT IN (SELECT id FROM ${table}) LIMIT 50`, type));
          }
          add('accounts', 'حساب و تفصیلی ردیف‌ها', bad, 'error', 'همهٔ ردیف‌ها روی معین با تفصیلی درست', n => `${n} ردیف حساب یا تفصیلی نادرست دارد`);
        });
        safe('documents', 'سند و ردیف دفتر', () => {
          const noJournal = this.all(`SELECT d.id documentId, d.doc_type docType, d.date_iso dateIso, d.total_rials total, 'سند ثبت‌شده بدون ردیف دفتر' problem FROM documents d
            WHERE d.status IN ('posted','permanent','reversed') AND d.total_rials<>0
              AND d.doc_type NOT IN ('cheque_deposit','cheque_deposit_reversal') -- سپردن چک فقط وضعیت را عوض می‌کند
              AND NOT EXISTS (SELECT 1 FROM journal_entries je WHERE je.document_id=d.id) LIMIT 100`);
          // باطلِ بعد از برگشت ردیف دفتر دارد و سند برگشتی اثرش را صفر کرده؛ فقط باطلِ بدون برگشتی ناسازگار است.
          const draftJournal = this.all(`SELECT d.id documentId, d.doc_type docType, 'سند ابطال‌شده بدون سند برگشتی؛ اثرش هنوز در دفتر است' problem FROM documents d
            WHERE d.status IN ('draft','void') AND EXISTS (SELECT 1 FROM journal_entries je WHERE je.document_id=d.id)
              AND NOT EXISTS (SELECT 1 FROM documents r WHERE r.reversal_of=d.id) LIMIT 50`);
          const reversed = this.all(`SELECT d.id documentId, d.doc_type docType, 'برگشت‌خورده بدون سند برگشت' problem FROM documents d
            WHERE d.status='reversed' AND (d.reversed_by IS NULL OR NOT EXISTS (SELECT 1 FROM documents r WHERE r.id=d.reversed_by)) LIMIT 50`);
          const uncancelled = this.all(`SELECT id documentId, doc_type docType, date_iso dateIso,
              'سند ابطال‌شده ولی اثرش در دفتر صفر نشده است' problem FROM documents
            WHERE status IN ('void','reversed') AND doc_type NOT LIKE '%\_reversal' ESCAPE '\\' LIMIT 200`)
            .filter((d: any) => this.voidedEffectUncancelled(d.documentId));
          // فاکتوری که با مرجوعی فعال کامل برگشت خورده، یا مرجوعیِ فعال روی فاکتور برگشت‌خورده: کالا و پول مرجوعی دو بار برگشته.
          const doubleReturn = this.all(`SELECT o.id documentId, o.doc_type docType, o.date_iso dateIso, r.id returnDocumentId,
              'فاکتور برگشت‌خورده‌ای که مرجوعی فعال دارد؛ کالا و پول مرجوعی دو بار برگشته است' problem
            FROM documents o JOIN documents r ON r.reversal_of=o.id
              AND r.doc_type = CASE o.doc_type WHEN 'sale' THEN 'sales_return' WHEN 'purchase' THEN 'purchase_return' END
            WHERE o.doc_type IN ('sale','purchase') AND o.status IN ('reversed','void')
              AND r.status NOT IN ('reversed','void','draft') LIMIT 100`);
          const seen = new Set(uncancelled.map((d: any) => d.documentId));
          add('documents', 'سند و ردیف دفتر', [...noJournal, ...uncancelled, ...doubleReturn,
            ...draftJournal.filter((d: any) => !seen.has(d.documentId)),
            ...reversed.filter((d: any) => !seen.has(d.documentId))], 'error', 'هر سند ثبت‌شده ردیف دفتر دارد و یادداشت‌ها ندارند', n => `${n} سند با وضعیت ناسازگار`);
        });
        safe('stock', 'انبار', () => {
          const neg = this.all(`SELECT p.id productId, p.name, SUM(sm.qty) qty FROM stock_movements sm JOIN products p ON p.id=sm.product_id
            GROUP BY p.id HAVING SUM(sm.qty)<0 LIMIT 100`);
          const value = Number(this.one('SELECT COALESCE(SUM(amount_rials),0) v FROM stock_movements').v);
          const ledger = Number(this.one('SELECT COALESCE(SUM(debit_rials-credit_rials),0) b FROM journal_lines WHERE account_code=?', this.acc('inventory')).b);
          const orphan = this.all(`SELECT sm.id movementId, sm.document_id documentId, 'حرکت بدون سند یا ردیف' problem FROM stock_movements sm
            LEFT JOIN document_lines dl ON dl.id=sm.document_line_id WHERE dl.id IS NULL OR dl.document_id<>sm.document_id LIMIT 50`);
          const errs = [...orphan];
          if (value !== ledger) errs.unshift({ problem: 'حساب موجودی کالا با ارزش انبار برابر نیست', ledgerRials: ledger, stockValueRials: value, differenceRials: ledger - value });
          add('stock', 'انبار', errs, 'error', `حساب موجودی کالا = ارزش انبار (${value} ریال)`, n => `${n} ناسازگاری انبار و دفتر`);
          add('stock_negative', 'موجودی منفی', neg, 'warn', 'هیچ کالایی موجودی منفی ندارد', n => `${n} کالا موجودی منفی دارد`);
        });
        safe('cheques', 'چک‌ها', () => {
          const bad: any[] = [];
          const cmp = (title: string, statuses: string, role: string, sign: 1 | -1, dir: string) => {
            const rows = this.all(`SELECT c.payee_type pt, c.payee_id pid, SUM(c.amount_rials) s FROM cheques c
              WHERE c.direction=? AND c.status IN ${statuses} GROUP BY 1,2`, dir);
            const led = this.all(`SELECT tafzili_type pt, tafzili_id pid, SUM(debit_rials-credit_rials)*? s FROM journal_lines WHERE account_code=? GROUP BY 1,2`, sign, this.acc(role));
            const map = new Map<string, number>();
            for (const r of rows) map.set(`${r.pt}:${r.pid}`, Number(r.s));
            for (const r of led) map.set(`${r.pt}:${r.pid}`, (map.get(`${r.pt}:${r.pid}`) ?? 0) - Number(r.s));
            for (const [k, v] of map) if (v !== 0) bad.push({ problem: title, party: k, differenceRials: v });
          };
          cmp('چک‌های در دست با اسناد دریافتنی', "('received','deposited')", 'cheques_receivable', 1, 'receivable');
          cmp('چک‌های پاس‌نشده با اسناد پرداختنی', "('issued')", 'cheques_payable', -1, 'payable');
          add('cheques', 'چک‌ها', bad, 'error', 'چک‌های در جریان با حساب‌های اسناد یکی است', n => `${n} شخص با اختلاف چک و حساب`);
        });
        safe('parties', 'مانده اشخاص و فاکتورها', () => {
          const bad: any[] = [];
          for (const [type, docType] of [['customer', 'sale'], ['supplier', 'purchase']] as const) {
            const open = new Map<number, number>();
            for (const d of this.all(`SELECT id, party_id FROM documents WHERE doc_type=? AND status IN ('posted','permanent') AND party_id IS NOT NULL`, docType)) {
              const b = this.invoiceBalance(d.id).balanceRials;
              if (b > 0) open.set(d.party_id, (open.get(d.party_id) ?? 0) + b);
            }
            for (const [pid, sum] of open) {
              const led = this.partyBalanceRaw(type, pid);
              if (led < sum) bad.push({ partyType: type, partyId: pid, openInvoicesRials: sum, ledgerBalanceRials: led });
            }
          }
          add('parties', 'مانده اشخاص و فاکتورها', bad, 'warn', 'جمع فاکتورهای باز هر شخص از ماندهٔ دفترش بیشتر نیست',
            n => `${n} شخص فاکتور باز بیشتر از ماندهٔ دفتر دارند (احتمالاً پرداختی که به فاکتور تخصیص نخورده)`);
        });
        safe('money', 'صندوق و بانک', () => {
          const neg = this.all(`SELECT b.id bankAccountId, b.name, SUM(jl.debit_rials-jl.credit_rials) balance FROM journal_lines jl
            JOIN bank_accounts b ON b.id=jl.tafzili_id WHERE jl.tafzili_type='bank' AND jl.account_code=? GROUP BY b.id HAVING SUM(jl.debit_rials-jl.credit_rials)<0`, this.acc('cash'));
          add('cash_negative', 'ماندهٔ صندوق', neg, 'warn', 'هیچ صندوقی منفی نیست', n => `${n} صندوق ماندهٔ منفی دارد`);
          const badMatch = this.all(`SELECT m.id matchId, s.bank_account_id bankAccountId, s.amount_rials statementRials, jl.debit_rials-jl.credit_rials ledgerRials FROM bank_recon_matches m
            JOIN bank_statement_lines s ON s.id=m.statement_line_id LEFT JOIN journal_lines jl ON jl.id=m.journal_line_id
            WHERE jl.id IS NULL OR s.amount_rials<>jl.debit_rials-jl.credit_rials LIMIT 50`);
          add('bank_matches', 'تطبیق‌های بانکی', badMatch, 'error', 'همهٔ تطبیق‌های بانکی هم‌مبلغ‌اند', n => `${n} تطبیق بانکی نادرست`);
        });
        safe('fiscal', 'سال مالی و شمارهٔ سند', () => {
          const missing = this.all(`SELECT je.id entryId, je.date_iso dateIso, 'سند بدون شماره' problem FROM journal_entries je
            WHERE NOT EXISTS (SELECT 1 FROM entry_numbers en WHERE en.entry_id=je.id) LIMIT 50`);
          const gaps = this.all(`SELECT fy.jy, COUNT(en.number) n, MIN(en.number) mn, MAX(en.number) mx FROM entry_numbers en JOIN fiscal_years fy ON fy.id=en.fiscal_year_id
            GROUP BY fy.id HAVING MIN(en.number)<>1 OR MAX(en.number)<>COUNT(en.number)`).map((r: any) => ({ problem: 'شمارهٔ سند فاصله دارد', jy: r.jy, count: r.n, max: r.mx }));
          const wrongYear = this.all(`SELECT en.entry_id entryId, je.date_iso dateIso, 'شماره در سال مالی دیگر' problem FROM entry_numbers en
            JOIN journal_entries je ON je.id=en.entry_id JOIN fiscal_years fy ON fy.id=en.fiscal_year_id
            WHERE je.date_iso NOT BETWEEN fy.start_iso AND fy.end_iso LIMIT 50`);
          const afterLock = this.all(`SELECT je.id entryId, je.date_iso dateIso, je.created_at createdAt, fp.locked_at lockedAt, 'سند بعد از قفل در ماه قفل' problem
            FROM journal_entries je JOIN fiscal_periods fp ON je.date_iso BETWEEN fp.start_iso AND fp.end_iso
            LEFT JOIN documents d ON d.id=je.document_id
            WHERE fp.status='locked' AND fp.locked_at IS NOT NULL AND je.created_at > datetime(fp.locked_at)
              AND COALESCE(d.doc_type,'') NOT IN ${CLOSING} LIMIT 50`);
          add('fiscal', 'سال مالی و شمارهٔ سند', [...missing, ...gaps, ...wrongYear, ...afterLock], 'error',
            'همهٔ سندها شماره دارند، شماره‌ها پیوسته‌اند و ماه‌های قفل دست نخورده‌اند', n => `${n} مشکل شماره یا قفل`);
        });
        safe('vat', 'فصل‌های مالیات', () => {
          const bad = this.all('SELECT * FROM vat_periods').map((p: any) => {
            const live = this.vatTurnover(p.start_iso, p.end_iso);
            return (live.input !== Number(p.input_rials) || live.output !== Number(p.output_rials))
              ? { jy: p.jy, quarter: p.quarter, savedNet: Number(p.net_rials), liveNet: live.net } : null;
          }).filter(Boolean);
          add('vat', 'فصل‌های مالیات', bad, 'error', 'عدد فصل‌های تسویه‌شده با دفتر یکی است', n => `${n} فصل تسویه‌شده بعداً عوض شده است`);
        });
        safe('assets', 'دارایی ثابت', () => {
          const reg = this.assetRegister('9999-12-31');
          const bad = (reg.costDifference || reg.accumulatedDifference)
            ? [{ costDifference: reg.costDifference, accumulatedDifference: reg.accumulatedDifference }] : [];
          add('assets', 'دارایی ثابت', bad, 'error', 'دفتر دارایی با دفتر کل یکی است', () => 'دفتر دارایی با دفتر کل اختلاف دارد');
          const due = this.depreciationPlan(today());
          const pend = [...due.plan.map((p: any) => ({ asset: p.asset.name, month: `${p.ym.jm}/${p.ym.jy}`, amountRials: p.amount })),
            ...due.blocked.map((b: any) => ({ asset: b.name, month: `${b.ym.jm}/${b.ym.jy}`, problem: 'ماه قفل' }))];
          add('depreciation_due', 'استهلاک جامانده', pend, 'warn', 'استهلاکی جا نمانده', n => `${n} ماه استهلاک ثبت نشده`);
        });
        safe('recurring', 'سند دوره‌ای', () => {
          const bad = this.all(`SELECT r.id runId, t.name, r.due_iso dueIso, r.status, r.note FROM recurring_runs r JOIN recurring_templates t ON t.id=r.template_id
            WHERE r.status IN ('missed','failed') ORDER BY r.due_iso`);
          add('recurring', 'سند دوره‌ای', bad, 'warn', 'نوبت جامانده یا ناموفقی نیست', n => `${n} نوبت جامانده یا ناموفق`);
        });
        safe('opening', 'افتتاحیه', () => {
          const n = Number(this.one("SELECT COUNT(*) n FROM opening_runs WHERE status='posted'").n);
          add('opening', 'افتتاحیه', n > 1 ? [{ activeRuns: n }] : [], 'error', n ? 'یک افتتاحیهٔ فعال' : 'افتتاحیه هنوز ثبت نشده', () => 'بیش از یک افتتاحیهٔ فعال');
        });
        safe('sync', 'صف همگام‌سازی سایت', () => {
          const bad = this.all(`SELECT id, event_type eventType, attempts, created_at createdAt FROM sync_events
            WHERE status='failed' OR (status='pending' AND created_at < datetime('now','-1 day')) LIMIT 100`);
          add('sync', 'صف همگام‌سازی سایت', bad, 'warn', 'صف همگام‌سازی گیر نکرده', n => `${n} رویداد ناموفق یا بیش از یک روز در صف`);
        });
      });
      this.withBypass(() => { for (const c of checks) this.decorateCheck(c); });
      const counts = { ok: 0, warn: 0, error: 0 } as Record<CheckLevel, number>;
      for (const c of checks) counts[c.level]++;
      return { ranAt: new Date().toISOString(), ms: Date.now() - t0, level: counts.error ? 'error' : counts.warn ? 'warn' : 'ok', counts, checks };
    }
    entryDoc(entryId: number): number | null { return this.one('SELECT document_id d FROM journal_entries WHERE id=?', entryId)?.d ?? null; }
    docLabel(documentId: number | null): string | null {
      if (!documentId) return null;
      const d = this.one('SELECT doc_type, doc_number, date_iso FROM documents WHERE id=?', documentId);
      return d ? `${d.doc_type} شمارهٔ ${d.doc_number} (${d.date_iso})` : null;
    }
    /** اولین سندی که ماندهٔ صندوق را منفی کرد. */
    cashCulprit(bankAccountId: number) {
      const lines = this.all(`SELECT je.document_id doc, je.date_iso date, jl.debit_rials-jl.credit_rials amt,
          d.status, d.doc_type docType FROM journal_lines jl
        JOIN journal_entries je ON je.id=jl.entry_id LEFT JOIN documents d ON d.id=je.document_id
        WHERE jl.account_code=? AND jl.tafzili_type='bank' AND jl.tafzili_id=? ORDER BY je.date_iso, je.id`, this.acc('cash'), bankAccountId);
      // اول: سند ابطال‌شده‌ای که اثرش صفر نشده — همان باید اصلاح شود، حتی اگر سندهای دیگری هم در میان باشند.
      const seen = new Set<number>();
      for (const l of lines) {
        if (!l.doc || seen.has(l.doc)) continue;
        seen.add(l.doc);
        if (['void', 'reversed'].includes(l.status) && this.voidedEffectUncancelled(l.doc))
          return { documentId: l.doc, dateIso: l.date, status: l.status, docType: l.docType };
      }
      // بعد: شروع منفیِ فعلی روی سندهای مؤثر. سند ابطال‌شده و برگشتی‌اش (اثر خالص صفر) کنار گذاشته می‌شوند؛
      // وگرنه وقتی برگشتی دیرتر از یک خروج دیگر ثبت شده، سند ابطال‌شده اشتباهی «شروع مشکل» می‌ماند و دکمه‌ای هم ندارد.
      let run = 0; let culprit: any = null;
      for (const l of lines) {
        if (['void', 'reversed'].includes(l.status) || String(l.docType ?? '').endsWith('_reversal')) continue;
        const before = run; run += Number(l.amt);
        if (before >= 0 && run < 0) culprit = { documentId: l.doc, dateIso: l.date, balanceAfter: run, status: l.status, docType: l.docType };
        if (run >= 0) culprit = null;
      }
      return culprit;
    }
    /** اولین سندی که موجودی کالا را منفی کرد. */
    stockCulprit(productId: number) {
      const moves = this.all(`SELECT sm.document_id doc, d.date_iso date, sm.qty, d.status, d.doc_type docType
        FROM stock_movements sm JOIN documents d ON d.id=sm.document_id
        WHERE sm.product_id=? ORDER BY d.date_iso, sm.id`, productId);
      // اول: سند ابطال‌شده‌ای که اثرش صفر نشده — همان باید اصلاح شود.
      const seen = new Set<number>();
      for (const m of moves) {
        if (!m.doc || seen.has(m.doc)) continue;
        seen.add(m.doc);
        if (['void', 'reversed'].includes(m.status) && this.voidedEffectUncancelled(m.doc))
          return { documentId: m.doc, dateIso: m.date, status: m.status, docType: m.docType };
      }
      // بعد: شروع منفیِ فعلی روی سندهای مؤثر. سند ابطال‌شده و برگشتی‌اش (اثر خالص صفر) کنار گذاشته می‌شوند؛
      // وگرنه مثل برگشت از فروشِ ابطال‌شده، سند برگشتی «شروع مشکل» می‌شود که خودش برگشت نمی‌خورد و دکمه‌ای ندارد،
      // در حالی که سند واقعیِ شروع مشکل فروش بدون موجودی است.
      const crossing = (rows: any[]) => {
        let run = 0; let culprit: any = null;
        for (const m of rows) {
          const before = run; run += Number(m.qty);
          if (before >= 0 && run < 0) culprit = { documentId: m.doc, dateIso: m.date, qtyAfter: run, status: m.status, docType: m.docType };
          if (run >= 0) culprit = null;
        }
        return culprit;
      };
      return crossing(moves.filter((m: any) => !['void', 'reversed'].includes(m.status) && !String(m.docType ?? '').endsWith('_reversal')))
        ?? crossing(moves);
    }
    /** سند ابطال‌شده‌ای که سند برگشتی ندارد و اثرش هنوز در دفتر است؛ اصلاح خودکارش ساخت همان برگشتی است. */
    voidedWithoutReversal(documentId: number | null): boolean {
      // برگشتیِ ناقص هم اصلاح می‌خواهد؛ ملاک صفر نشدن اثر ابطال است، نه فقط نبودن برگشتی.
      return this.voidedEffectUncancelled(documentId);
    }
    /** به هر نمونه مقصد کلیک (link)، توضیح اصلاح (fix)، سند شروع مشکل و در صورت امکان اصلاح خودکار امن (autoFix) می‌دهد. */
    decorateCheck(c: CheckResult) {
      const FIX: Record<string, string> = {
        db: 'فایل دیتابیس آسیب دیده؛ از آخرین پشتیبان سالم بازیابی کنید و دوباره چکاپ بزنید.',
        balance: 'سندها با قفل ضدتغییر ثبت می‌شوند؛ سند ناتراز یعنی فایل بیرون از برنامه دستکاری شده. پشتیبان سالم را بازیابی کنید.',
        accounts: 'سند را باز کنید و با سند برگشتی/اصلاحی روی حساب معین و تفصیلی درست ثبت کنید.',
        documents: 'سند را باز کنید؛ اگر ثبت ناقص است برگشتش بزنید و دوباره ثبت کنید.',
        stock: 'دفتر حساب موجودی کالا را با گردش انبار مقایسه کنید؛ سند دستی روی این حساب مجاز نیست.',
        stock_negative: 'سندی که موجودی را منفی کرد باز کنید: یا خرید قبلش جا مانده، یا مقدار فروش/برگشت اشتباه است. اگر سند اشتباه یا تستی است دکمهٔ برگشت را بزنید؛ اگر سند درست است لغو کنید و خرید جاافتاده را ثبت کنید.',
        cheques: 'چک‌های این شخص را با دفتر اسناد دریافتنی/پرداختنی مقایسه کنید؛ چکی که وضعیتش بدون سند عوض شده را اصلاح کنید.',
        parties: 'پرداخت‌های این شخص را باز کنید و به فاکتورهای باز تخصیص دهید.',
        cash_negative: 'سندی که صندوق را منفی کرد باز کنید: یا ماندهٔ اول صندوق در افتتاحیه نیامده، یا روش پرداخت آن سند باید بانک باشد.',
        bank_matches: 'در مغایرت بانکی این تطبیق را لغو و دوباره تطبیق دهید.',
        fiscal: 'سند را باز کنید؛ اگر بعد از قفل ثبت شده، ماه را با دلیل باز و تکلیفش را روشن کنید.',
        vat: 'عدد فصل بعد از تسویه عوض شده؛ اختلاف را با سند اصلاحی در فصل باز ثبت کنید.',
        assets: 'دفتر دارایی را با دفتر کل مقایسه کنید؛ دارایی‌ای که با سند دستی آمده را در دفتر دارایی ثبت کنید.',
        depreciation_due: 'استهلاک ماه‌های گذشته ثبت نشده؛ با دکمهٔ اجرا ثبت می‌شود.',
        recurring: 'نوبت جامانده را با تاریخ دورهٔ باز ثبت کنید.',
        opening: 'فقط یک افتتاحیه باید فعال باشد؛ اضافه را برگشت بزنید.',
        sync: 'تنظیمات همگام‌سازی سایت و اتصال اینترنت را بررسی کنید.',
      };
      c.fix = FIX[c.key];
      c.samples = c.samples.map((smp: any) => {
        const out: any = { ...smp };
        const set = (link: IssueLink, label?: string | null) => { out.link = link; if (label) out.linkLabel = label; };
        let doc: number | null = smp.documentId ?? (smp.entryId ? this.entryDoc(smp.entryId) : null);
        switch (c.key) {
          case 'db': set({ kind: 'backup' }); break;
          case 'balance': case 'accounts': case 'documents': case 'fiscal':
            if (doc) set({ kind: 'document', documentId: doc }, this.docLabel(doc));
            else if (smp.jy) set({ kind: 'fiscal', jy: smp.jy });
            if (c.key === 'documents' && this.voidedWithoutReversal(doc))
              out.autoFix = { label: 'ثبت سند برگشتی ابطال', method: 'repairVoidedDocument', args: [doc] } as AutoFix;
            break;
          case 'stock':
            if (doc) set({ kind: 'document', documentId: doc }, this.docLabel(doc));
            else set({ kind: 'account', code: this.acc('inventory') }, 'دفتر حساب موجودی کالا');
            break;
          case 'stock_negative': {
            const cul = this.stockCulprit(smp.productId);
            if (cul) { out.culprit = cul; set({ kind: 'document', documentId: cul.documentId }, this.docLabel(cul.documentId)); }
            else set({ kind: 'product', productId: smp.productId });
            // هشدار موجودی منفی همیشه دکمهٔ اصلاح دارد، مثل صندوق منفی.
            if (cul && ['void', 'reversed'].includes(cul.status))
              out.autoFix = { label: 'ثبت سند برگشتی ابطال', method: 'repairVoidedDocument', args: [cul.documentId] } as AutoFix;
            else if (cul && cul.status === 'posted' && !String(cul.docType ?? '').endsWith('_reversal'))
              out.autoFix = { label: 'برگشت و ابطال سند شروع مشکل', method: 'reverseDocument',
                args: [cul.documentId, 'اصلاح موجودی منفی از سلامت دفاتر'],
                confirm: 'این سند با سند برگشتی ابطال می‌شود و اثرش روی انبار و دفتر برعکس می‌شود. فقط وقتی بزنید که سند اشتباه یا تستی است؛ اگر سند درست است، لغو کنید و خرید جاافتاده را ثبت کنید یا با انبارگردانی تعدیل بزنید.' } as AutoFix;
            else
              // سند دائم یا برگشتی برگشت نمی‌خورد: تعدیل انبار تا صفر، فقط با تأیید شمارش فیزیکی.
              out.autoFix = { label: 'تعدیل انبار تا صفر شدن موجودی', method: 'postStockAdjustment',
                args: [{ productId: smp.productId, qtyDelta: -Number(smp.qty), reason: 'اصلاح موجودی منفی از سلامت دفاتر' }],
                confirm: 'یک سند تعدیل انبار ثبت می‌شود تا موجودی این کالا صفر شود. فقط وقتی بزنید که شمارش فیزیکی کالا صفر است؛ اگر کالا در انبار هست، لغو کنید و خرید جاافتاده را ثبت کنید.' } as AutoFix;
            out.secondaryLink = { kind: 'product', productId: smp.productId };
            break;
          }
          case 'cheques': {
            const [pt, pid] = String(smp.party).split(':');
            if (pt === 'customer' || pt === 'supplier') set({ kind: 'party', partyType: pt, partyId: Number(pid) });
            out.secondaryLink = { kind: 'account', code: this.acc(String(smp.problem).includes('دریافتنی') ? 'cheques_receivable' : 'cheques_payable'), tafziliType: pt, tafziliId: Number(pid) };
            break;
          }
          case 'parties': set({ kind: 'party', partyType: smp.partyType, partyId: smp.partyId }); break;
          case 'cash_negative': {
            const cul = this.cashCulprit(smp.bankAccountId);
            if (cul) { out.culprit = cul; set({ kind: 'document', documentId: cul.documentId }, this.docLabel(cul.documentId)); }
            if (cul && ['void', 'reversed'].includes(cul.status))
              out.autoFix = { label: 'ثبت سند برگشتی ابطال', method: 'repairVoidedDocument', args: [cul.documentId] } as AutoFix;
            else if (cul && cul.status === 'posted')
              // سند شروع مشکل هنوز نهایی است (مثل خرید تستی مهدی): دکمهٔ برگشت با تأیید واضح، تا کاربر بی‌راه نماند.
              out.autoFix = { label: 'برگشت و ابطال سند شروع مشکل', method: 'reverseDocument',
                args: [cul.documentId, 'اصلاح ماندهٔ منفی صندوق از سلامت دفاتر'],
                confirm: 'این سند با سند برگشتی ابطال می‌شود و اثرش روی صندوق و انبار برعکس می‌شود. فقط وقتی بزنید که سند اشتباه یا تستی است؛ اگر سند درست است، لغو کنید و ماندهٔ اول صندوق را در افتتاحیه وارد کنید.' } as AutoFix;
            out.secondaryLink = { kind: 'account', code: this.acc('cash'), tafziliType: 'bank', tafziliId: smp.bankAccountId };
            if (!cul) set(out.secondaryLink);
            if (!this.one("SELECT 1 FROM opening_runs WHERE status='posted'")) out.tertiaryLink = { kind: 'opening' };
            break;
          }
          case 'bank_matches': if (smp.bankAccountId) set({ kind: 'bankRecon', bankAccountId: smp.bankAccountId }); break;
          case 'vat': set({ kind: 'vat', jy: smp.jy, quarter: smp.quarter }); break;
          case 'assets': set({ kind: 'asset' }); break;
          case 'depreciation_due': {
            const a = this.one('SELECT id FROM fixed_assets WHERE name=? ORDER BY id LIMIT 1', smp.asset);
            set({ kind: 'asset', assetId: a?.id });
            if (!smp.problem) out.autoFix = { label: 'ثبت استهلاک‌های جامانده', method: 'runScheduledAccounting', args: [] } as AutoFix;
            break;
          }
          case 'recurring':
            set({ kind: 'recurring', runId: smp.runId });
            out.autoFix = { label: 'ثبت با تاریخ امروز', method: 'postMissedRecurring', args: [smp.runId] } as AutoFix;
            break;
          case 'opening': set({ kind: 'opening' }); break;
          case 'sync': set({ kind: 'sync' }); break;
        }
        if (out.culprit) out.culprit.label = this.docLabel(out.culprit.documentId);
        return out;
      });
    }
    /** خروجی CSV چکاپ (با BOM برای اکسل). */
    exportIntegrityCsv(): string {
      const r = this.integrityCheck();
      const esc = (v: any) => `"${String(v ?? '').replace(/"/g, '""')}"`;
      const fa = { ok: 'درست', warn: 'هشدار', error: 'خطا' } as const;
      const rows = [['بند', 'وضعیت', 'پیام', 'سند شروع مشکل', 'راه اصلاح', 'نمونه'].map(esc).join(',')];
      for (const c of r.checks) {
        if (!c.samples.length) rows.push([c.title, fa[c.level], c.message, '', c.level === 'ok' ? '' : c.fix ?? '', ''].map(esc).join(','));
        for (const s of c.samples) {
          const { link, secondaryLink, tertiaryLink, autoFix, culprit, linkLabel, ...rest } = s;
          rows.push([c.title, fa[c.level], c.message, culprit?.label ?? linkLabel ?? '', c.fix ?? '', JSON.stringify(rest)].map(esc).join(','));
        }
      }
      return '\uFEFF' + rows.join('\r\n');
    }
  };
}
