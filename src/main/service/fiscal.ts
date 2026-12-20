import { ServiceCore, type JLine } from './core';
import { eventBackup } from '../dataSafety';
import { FISCAL_CLOSING_KEY, ensureFiscalYear } from '../fiscal';
import { localIsoDate } from '../../shared/jalali';

/* سال مالی، قفل ماه و بستن سال (مرحلهٔ ۲ استانداردسازی).
 * - ماه‌ها به ترتیب قفل می‌شوند؛ با قفل ماه، سندهای دستی موقت آن ماه دائم می‌شوند.
 * - باز کردن فقط آخرین ماه قفل‌شده، با دلیل، و هرگز در سال بسته.
 * - بستن سال در یک تراکنش: سود و زیان ← ۳۰۴۰ ← ۳۰۳۰، اختتامیه، افتتاحیهٔ سال بعد. سال بسته باز نمی‌شود.
 * قفل ماه و سال را خود دیتابیس هم اعمال می‌کند (fiscalGuardSql). */

const CLOSING_DOC_TYPES = ['closing_pnl', 'closing_result', 'closing_balance'];
const VOUCHER_TYPES = "('voucher','voucher_reversal')";

export function FiscalMixin(Base: typeof ServiceCore): any {
  return class extends Base {
    [key: string]: any;

    listFiscalYears() {
      return this.all('SELECT * FROM fiscal_years ORDER BY jy').map((y: any) => ({
        id: y.id, jy: y.jy, title: y.title, startIso: y.start_iso, endIso: y.end_iso, status: y.status,
        statusFa: y.status === 'closed' ? 'بسته' : 'باز', closedAt: y.closed_at,
        periods: this.all('SELECT * FROM fiscal_periods WHERE year_id=? ORDER BY month', y.id).map((p: any) => ({
          month: p.month, name: p.name, startIso: p.start_iso, endIso: p.end_iso, status: p.status,
          statusFa: p.status === 'locked' ? 'قفل' : 'باز', lockedAt: p.locked_at,
          draftCount: Number(this.one("SELECT COUNT(*) n FROM documents WHERE status='draft' AND date_iso BETWEEN ? AND ?", p.start_iso, p.end_iso).n),
        })),
      }));
    }
    fiscalYearRow(yearId: number) {
      const y = this.one('SELECT * FROM fiscal_years WHERE id=?', yearId);
      if (!y) throw new Error('سال مالی پیدا نشد');
      return y;
    }
    /** سال مالی بعدی را از پیش باز می‌کند (معمولاً خودکار هم با اولین سند ساخته می‌شود). */
    openNextFiscalYear() {
      this.requireSensitive('close_fiscal_year');
      const last = this.one('SELECT MAX(jy) jy FROM fiscal_years');
      const id = ensureFiscalYear(this.db, Number(last.jy) + 1);
      this.audit(this.actor(), 'create', 'fiscal_year', id, 'jy', null, String(Number(last.jy) + 1));
      return this.listFiscalYears().find((y: any) => y.id === id);
    }

    // ---------- قفل ماه ----------
    lockPeriod(yearId: number, month: number) {
      this.requireSensitive('lock_period');
      const y = this.fiscalYearRow(yearId);
      if (y.status !== 'open') throw new Error('سال مالی بسته است');
      const p = this.one('SELECT * FROM fiscal_periods WHERE year_id=? AND month=?', yearId, month);
      if (!p) throw new Error('دورهٔ مالی پیدا نشد');
      if (p.status === 'locked') throw new Error('این ماه قبلاً قفل شده است');
      const earlier = this.one("SELECT name, year_id FROM fiscal_periods WHERE status='open' AND end_iso < ? ORDER BY start_iso LIMIT 1", p.start_iso);
      if (earlier) throw new Error(`ماه‌ها به ترتیب قفل می‌شوند؛ اول «${earlier.name}» را قفل کنید`);
      // قبل از قفل: نوبت‌های سند دوره‌ای و استهلاک این ماه زده می‌شوند (مرحلهٔ ب).
      if (typeof this.runRecurring === 'function') {
        const now = localIsoDate();
        this.withBypass(() => this.runRecurring(p.end_iso < now ? p.end_iso : now));
        const dep = this.withBypass(() => this.postDepreciationThrough(p.end_iso));
        if (dep.blocked.length) throw new Error(`استهلاک «${dep.blocked[0].name}» برای ماه قبل‌تری جامانده است`);
      }
      const drafts = Number(this.one("SELECT COUNT(*) n FROM documents WHERE status='draft' AND date_iso BETWEEN ? AND ?", p.start_iso, p.end_iso).n);
      if (drafts > 0) throw new Error(`${drafts} پیش‌نویس یا یادداشتِ باز در ${p.name} هست؛ اول تکلیفشان را روشن کنید`);
      return this.tx(() => {
        this.db.prepare("UPDATE fiscal_periods SET status='locked', locked_at=?, locked_by=? WHERE id=?").run(new Date().toISOString(), this.actor(), p.id);
        const vs = this.all(`SELECT id FROM documents WHERE doc_type IN ${VOUCHER_TYPES} AND status='posted' AND date_iso BETWEEN ? AND ?`, p.start_iso, p.end_iso);
        for (const v of vs) this.db.prepare("UPDATE documents SET status='permanent' WHERE id=? AND status='posted'").run(v.id);
        this.audit(this.actor(), 'approve', 'fiscal_period', p.id, 'status', 'open', 'locked');
        return { month: p.month, name: p.name, vouchersMadePermanent: vs.length };
      });
    }
    unlockPeriod(yearId: number, month: number, reason: string) {
      this.requireSensitive('lock_period');
      if (!String(reason ?? '').trim()) throw new Error('دلیل باز کردن ماه لازم است');
      const y = this.fiscalYearRow(yearId);
      if (y.status !== 'open') throw new Error('ماهِ سال بسته باز نمی‌شود');
      const p = this.one('SELECT * FROM fiscal_periods WHERE year_id=? AND month=?', yearId, month);
      if (!p || p.status !== 'locked') throw new Error('این ماه قفل نیست');
      const later = this.one("SELECT name FROM fiscal_periods WHERE status='locked' AND start_iso > ? ORDER BY start_iso LIMIT 1", p.start_iso);
      if (later) throw new Error(`فقط آخرین ماهِ قفل‌شده باز می‌شود؛ اول «${later.name}» را باز کنید`);
      this.tx(() => {
        this.db.prepare("UPDATE fiscal_periods SET status='open', locked_at=NULL, locked_by=NULL WHERE id=?").run(p.id);
        this.audit(this.actor(), 'update', 'fiscal_period', p.id, 'status', 'locked', 'open: ' + String(reason).trim());
      });
      return { month: p.month, name: p.name };
    }

    // ---------- بستن سال ----------
    inventoryValueAt(dateIso: string): number {
      return Number(this.one(`SELECT COALESCE(SUM(sm.amount_rials),0) v FROM stock_movements sm JOIN documents d ON d.id=sm.document_id
        WHERE d.date_iso <= ?`, dateIso).v);
    }
    accountBalanceAt(code: string, dateIso: string): number {
      return Number(this.one(`SELECT COALESCE(SUM(jl.debit_rials-jl.credit_rials),0) b FROM journal_lines jl
        JOIN journal_entries je ON je.id=jl.entry_id WHERE jl.account_code=? AND je.date_iso <= ?`, code, dateIso).b);
    }
    /** پیش‌نمایش شرط‌های بستن سال؛ رابط قبل از دکمهٔ بستن نشانش می‌دهد. */
    fiscalCloseCheck(yearId: number) {
      const y = this.fiscalYearRow(yearId);
      const problems: string[] = [];
      if (y.status !== 'open') problems.push('سال قبلاً بسته شده است');
      const open = this.all("SELECT name FROM fiscal_periods WHERE year_id=? AND status='open' ORDER BY month", yearId).map((r: any) => r.name);
      if (open.length) problems.push(`ماه‌های باز: ${open.join('، ')}`);
      const earlierOpen = this.one("SELECT title FROM fiscal_years WHERE status='open' AND end_iso < ? ORDER BY jy LIMIT 1", y.start_iso);
      if (earlierOpen) problems.push(`اول سال ${earlierOpen.title} بسته شود`);
      const drafts = Number(this.one("SELECT COUNT(*) n FROM documents WHERE status='draft' AND date_iso BETWEEN ? AND ?", y.start_iso, y.end_iso).n);
      if (drafts) problems.push(`${drafts} پیش‌نویس باز در این سال`);
      const t = this.one(`SELECT COALESCE(SUM(jl.debit_rials),0) d, COALESCE(SUM(jl.credit_rials),0) c FROM journal_lines jl
        JOIN journal_entries je ON je.id=jl.entry_id WHERE je.date_iso <= ?`, y.end_iso);
      if (Number(t.d) !== Number(t.c)) problems.push('دفتر تراز نیست');
      const invAcc = this.accountBalanceAt(this.acc('inventory'), y.end_iso), invStock = this.inventoryValueAt(y.end_iso);
      if (invAcc !== invStock) problems.push(`حساب موجودی کالا (${invAcc}) با ارزش انبار (${invStock}) نمی‌خواند`);
      return { ok: problems.length === 0, problems };
    }
    closeFiscalYear(yearId: number) {
      this.requireSensitive('close_fiscal_year');
      const y = this.fiscalYearRow(yearId);
      const check = this.fiscalCloseCheck(yearId);
      if (!check.ok) throw new Error('بستن سال ممکن نیست: ' + check.problems.join('؛ '));
      // چکاپ سلامت: با خطای پایه‌ای (فایل، تراز، حساب‌ها، انبار) سال بسته نمی‌شود.
      if (typeof this.integrityCheck === 'function') {
        const core = this.withBypass(() => this.integrityCheck()).checks.filter((c: any) => c.level === 'error' && ['db', 'balance', 'accounts', 'stock'].includes(c.key));
        if (core.length) throw new Error('بستن سال ممکن نیست؛ چکاپ سلامت خطا دارد: ' + core.map((c: any) => c.message).join('؛ '));
      }
      const nextId = ensureFiscalYear(this.db, Number(y.jy) + 1);
      const next = this.fiscalYearRow(nextId);
      if (next.status !== 'open') throw new Error('سال بعد باز نیست');
      if (this.one("SELECT 1 FROM fiscal_periods WHERE year_id=? AND month=1 AND status='locked'", nextId)) throw new Error('فروردین سال بعد قفل است');
      if (this.dbPath) eventBackup(this.db, this.dbPath, 'fiscal-close');
      const end = y.end_iso, start = y.start_iso;
      const summary = this.acc('pnl_summary'), retained = this.acc('retained_earnings');
      const post = (docType: string, date: string, desc: string, lines: JLine[]): number | null => {
        const clean = lines.filter(l => (l.debit ?? 0) > 0 || (l.credit ?? 0) > 0);
        if (clean.length < 2) return null;
        const total = clean.reduce((s, l) => s + (l.debit ?? 0), 0);
        const id = this.insertDocument(docType, date, null, null, { total }, null, desc);
        this.journal(id, date, desc, clean);
        this.db.prepare("UPDATE documents SET status='permanent' WHERE id=?").run(id);
        return id;
      };
      const rev = (bal: number) => bal > 0 ? { credit: bal } : { debit: -bal };
      const same = (bal: number) => bal > 0 ? { debit: bal } : { credit: -bal };
      return this.tx(() => {
        this.writeSetting(FISCAL_CLOSING_KEY, String(y.id));
        try {
          // ۱) حساب‌های سود و زیانی این سال ← خلاصهٔ سود و زیان
          const pnl = this.all(`SELECT jl.account_code code, jl.tafzili_type tt, jl.tafzili_id ti, SUM(jl.debit_rials-jl.credit_rials) bal
            FROM journal_lines jl JOIN journal_entries je ON je.id=jl.entry_id JOIN accounts a ON a.code=jl.account_code
            WHERE a.statement='pnl' AND je.date_iso BETWEEN ? AND ? GROUP BY jl.account_code, jl.tafzili_type, jl.tafzili_id
            HAVING bal<>0 ORDER BY jl.account_code`, start, end);
          const net = pnl.reduce((s: number, r: any) => s + Number(r.bal), 0); // مثبت = زیان، منفی = سود
          const l1: JLine[] = pnl.map((r: any) => ({ account: r.code, tafziliType: r.tt, tafziliId: r.ti, ...rev(Number(r.bal)) }));
          if (net !== 0) l1.push({ account: summary, ...same(net) });
          const d1 = post('closing_pnl', end, `بستن حساب‌های سود و زیانی سال ${y.title}`, l1);
          // ۲) خلاصهٔ سود و زیان ← سود (زیان) انباشته
          const d2 = net !== 0 ? post('closing_result', end, `انتقال ${net < 0 ? 'سود' : 'زیان'} سال ${y.title} به سود (زیان) انباشته`,
            [{ account: summary, ...rev(net) }, { account: retained, ...same(net) }]) : null;
          // ۳) اختتامیهٔ حساب‌های ترازنامه‌ای با جزئیات تفصیلی، ۴) افتتاحیهٔ سال بعد = قرینهٔ آن
          const bs = this.all(`SELECT jl.account_code code, jl.tafzili_type tt, jl.tafzili_id ti, SUM(jl.debit_rials-jl.credit_rials) bal
            FROM journal_lines jl JOIN journal_entries je ON je.id=jl.entry_id JOIN accounts a ON a.code=jl.account_code
            WHERE a.statement='balance' AND je.date_iso <= ? GROUP BY jl.account_code, jl.tafzili_type, jl.tafzili_id
            HAVING bal<>0 ORDER BY jl.account_code, jl.tafzili_type, jl.tafzili_id`, end);
          const d3 = post('closing_balance', end, `سند اختتامیهٔ سال ${y.title}`,
            bs.map((r: any) => ({ account: r.code, tafziliType: r.tt, tafziliId: r.ti, ...rev(Number(r.bal)) })));
          const d4 = post('opening', next.start_iso, `سند افتتاحیهٔ سال ${next.title}`,
            bs.map((r: any) => ({ account: r.code, tafziliType: r.tt, tafziliId: r.ti, ...same(Number(r.bal)) })));
          this.db.prepare("UPDATE fiscal_years SET status='closed', closed_at=?, closed_by=? WHERE id=?").run(new Date().toISOString(), this.actor(), y.id);
          this.audit(this.actor(), 'approve', 'fiscal_year', y.id, 'status', 'open', 'closed');
          return { yearId: y.id, title: y.title, netResultRials: -net, closingPnlDocId: d1, closingResultDocId: d2,
            closingBalanceDocId: d3, openingDocId: d4, nextYearId: nextId };
        } finally {
          this.writeSetting(FISCAL_CLOSING_KEY, '');
        }
      });
    }

    // ---------- گزارش سالانه ----------
    /** تراز یک سال مالی؛ سندهای بستن سال به‌طور پیش‌فرض کنار گذاشته می‌شوند تا گردش واقعی سال دیده شود. */
    trialBalanceForYear(yearId: number, level: 1 | 2 | 3 = 3, includeClosing = false) {
      const y = this.fiscalYearRow(yearId);
      return { year: y.title, ...this.trialBalanceByLevel(level, y.start_iso, y.end_iso, false, includeClosing ? [] : CLOSING_DOC_TYPES) };
    }
    journalEntryNumber(entryId: number): number | null {
      return this.one('SELECT number FROM entry_numbers WHERE entry_id=?', entryId)?.number ?? null;
    }
  };
}
