import { ServiceCore } from './core';
import { STATEMENT_LINES } from '../chartOfAccounts';
import { localIsoDate } from '../../shared/jalali';

/* دفاتر و صورت‌های مالی از خود دفتر (مرحلهٔ ۳ استانداردسازی). همه فقط‌خواندنی‌اند.
 * - مانده و گردش فقط از journal_lines؛ فاکتور منبع هیچ عدد رسمی نیست.
 * - سند افتتاحیه که دقیقاً در روز شروع بازه است، در ستون «اول دوره» می‌آید.
 * - includeClosing=false: سندهای بستن سال (و افتتاحیهٔ قرینهٔ آن داخل بازه) کنار گذاشته می‌شوند تا گردش واقعی دیده شود.
 * - سود سال‌های قبلِ بسته‌نشده در ماندهٔ اول دورهٔ «سود (زیان) انباشته» می‌آید تا تراز همیشه تراز بماند. */

export const CLOSING_TYPES = ['closing_pnl', 'closing_result', 'closing_balance'];
const inList = (xs: string[]) => '(' + xs.map(x => `'${x}'`).join(',') + ')';
const CL = inList(CLOSING_TYPES);
const split = (bal: number) => ({ debit: bal > 0 ? bal : 0, credit: bal < 0 ? -bal : 0 });
const pct = (x: number, base: number) => base ? Math.round((x * 1000) / base) / 10 : 0;

interface Range { fromIso?: string; toIso?: string; includeClosing?: boolean }

export function BooksMixin(Base: typeof ServiceCore): any {
  return class extends Base {
    [key: string]: any;

    // ---------- ابزارهای مشترک ----------
    bookRange(r: Range = {}) {
      const fromIso = r.fromIso || '0000-01-01', toIso = r.toIso || '9999-12-31';
      if (fromIso > toIso) throw new Error('شروع بازه بعد از پایان آن است');
      const y = this.one('SELECT start_iso FROM fiscal_years WHERE ? BETWEEN start_iso AND end_iso', fromIso);
      return { fromIso, toIso, yearStart: y?.start_iso ?? '0000-01-01', includeClosing: r.includeClosing ?? false };
    }
    /** شرط «این ردیف در گردش بازه حساب شود» روی je (journal_entries) و d (documents). */
    turnoverCond(includeClosing: boolean): string {
      const notOpeningAtStart = `NOT (COALESCE(d.doc_type,'')='opening' AND je.date_iso=:from)`;
      return includeClosing ? notOpeningAtStart
        : `${notOpeningAtStart} AND COALESCE(d.doc_type,'') NOT IN ${CL} AND COALESCE(d.doc_type,'')<>'opening'`;
    }
    tafziliNames(): (type: string | null, id: number | null) => string | null {
      const cache = new Map<string, string | null>();
      const table: Record<string, string> = { customer: 'customers', supplier: 'suppliers', bank: 'bank_accounts', person: 'tafzili_persons' };
      return (type, id) => {
        if (!type || !id || !table[type]) return null;
        const k = type + ':' + id;
        if (!cache.has(k)) cache.set(k, this.one(`SELECT name FROM ${table[type]} WHERE id=?`, id)?.name ?? null);
        return cache.get(k)!;
      };
    }
    /** پرس‌وجو با پارامترهای نام‌دار؛ فقط کلیدهایی که در متن آمده‌اند فرستاده می‌شوند. */
    named(sql: string, params: Record<string, unknown>): any[] {
      const used = Object.fromEntries(Object.entries(params).filter(([k]) => new RegExp(`:${k}\\b`).test(sql)));
      return this.db.prepare(sql).all(used as any) as any[];
    }
    /** حساب‌های معین زیر یک کد (خودش اگر معین است). */
    moeinsUnder(code: string): string[] {
      const a = this.one('SELECT code, level FROM accounts WHERE code=?', code);
      if (!a) throw new Error(`حساب ${code} وجود ندارد`);
      if (Number(a.level) === 3) return [a.code];
      return this.all(`SELECT code FROM accounts WHERE level=3 AND (parent_code=? OR parent_code IN (SELECT code FROM accounts WHERE parent_code=?))`, code, code)
        .map((r: any) => r.code);
    }

    // ---------- دفتر روزنامه ----------
    /** روزنامهٔ سندبه‌سند با شمارهٔ سند سالانه. */
    journalBook(opts: Range & { limit?: number; offset?: number } = {}) {
      this.requirePerm('accounting', 'view');
      const r = this.bookRange({ includeClosing: true, ...opts });
      const where = `je.date_iso BETWEEN :from AND :to ${r.includeClosing ? '' : `AND COALESCE(d.doc_type,'') NOT IN ${CL}`}`;
      const p = { from: r.fromIso, to: r.toIso };
      const limit = Math.min(Math.max(Number(opts.limit ?? 500), 1), 5000), offset = Math.max(Number(opts.offset ?? 0), 0);
      const entries = this.named(`SELECT je.id, je.date_iso, je.description, je.document_id, d.doc_type, d.doc_number, en.number
        FROM journal_entries je LEFT JOIN documents d ON d.id=je.document_id LEFT JOIN entry_numbers en ON en.entry_id=je.id
        WHERE ${where} ORDER BY je.date_iso, en.number, je.id LIMIT ${limit} OFFSET ${offset}`, p);
      const tot = this.named(`SELECT COUNT(DISTINCT je.id) n, COALESCE(SUM(jl.debit_rials),0) d, COALESCE(SUM(jl.credit_rials),0) c
        FROM journal_entries je JOIN journal_lines jl ON jl.entry_id=je.id LEFT JOIN documents d ON d.id=je.document_id WHERE ${where}`, p)[0];
      const name = this.tafziliNames();
      const lineStmt = this.db.prepare(`SELECT jl.account_code, a.name, jl.tafzili_type, jl.tafzili_id, jl.description, jl.debit_rials, jl.credit_rials
        FROM journal_lines jl LEFT JOIN accounts a ON a.code=jl.account_code WHERE jl.entry_id=? ORDER BY jl.debit_rials=0, jl.id`);
      return {
        fromIso: r.fromIso, toIso: r.toIso, totalEntries: Number(tot.n), totalDebit: Number(tot.d), totalCredit: Number(tot.c), limit, offset,
        entries: entries.map(e => ({
          entryId: e.id, number: e.number ?? null, dateIso: e.date_iso, description: e.description,
          documentId: e.document_id, docType: e.doc_type ?? null, docNumber: e.doc_number ?? null,
          lines: (lineStmt.all(e.id) as any[]).map(l => ({ accountCode: l.account_code, accountName: l.name,
            tafziliType: l.tafzili_type, tafziliId: l.tafzili_id, tafziliName: name(l.tafzili_type, l.tafzili_id),
            description: l.description, debit: Number(l.debit_rials), credit: Number(l.credit_rials) })),
        })),
      };
    }
    /** روزنامهٔ قانونی: جمع هر روز به تفکیک حساب کل (بدهکار و بستانکار جدا). */
    legalJournal(opts: Range = {}) {
      this.requirePerm('accounting', 'view');
      const r = this.bookRange({ includeClosing: true, ...opts });
      const rows = this.named(`SELECT je.date_iso day, a.parent_code kol, k.name kol_name,
          COALESCE(SUM(jl.debit_rials),0) d, COALESCE(SUM(jl.credit_rials),0) c
        FROM journal_lines jl JOIN journal_entries je ON je.id=jl.entry_id JOIN accounts a ON a.code=jl.account_code
        LEFT JOIN accounts k ON k.code=a.parent_code LEFT JOIN documents d ON d.id=je.document_id
        WHERE je.date_iso BETWEEN :from AND :to ${r.includeClosing ? '' : `AND COALESCE(d.doc_type,'') NOT IN ${CL}`}
        GROUP BY day, kol ORDER BY day, kol`, { from: r.fromIso, to: r.toIso });
      const days = new Map<string, any>();
      for (const x of rows) {
        const day = days.get(x.day) ?? { dateIso: x.day, debitRows: [], creditRows: [], totalDebit: 0, totalCredit: 0 };
        if (Number(x.d)) { day.debitRows.push({ kolCode: x.kol, kolName: x.kol_name, amount: Number(x.d) }); day.totalDebit += Number(x.d); }
        if (Number(x.c)) { day.creditRows.push({ kolCode: x.kol, kolName: x.kol_name, amount: Number(x.c) }); day.totalCredit += Number(x.c); }
        days.set(x.day, day);
      }
      const list = [...days.values()];
      return { fromIso: r.fromIso, toIso: r.toIso, days: list,
        totalDebit: list.reduce((s, d) => s + d.totalDebit, 0), totalCredit: list.reduce((s, d) => s + d.totalCredit, 0) };
    }

    // ---------- ماندهٔ اول دوره، گردش، ماندهٔ پایان ----------
    /** برای هر (معین، تفصیلی): اول دوره، گردش بدهکار و بستانکار. */
    balanceRows(r: ReturnType<any>) {
      const rows = this.named(`SELECT jl.account_code code, jl.tafzili_type tt, jl.tafzili_id ti, a.statement st,
          SUM(CASE WHEN je.date_iso < :from THEN jl.debit_rials-jl.credit_rials ELSE 0 END) pre_all,
          SUM(CASE WHEN je.date_iso < :from AND je.date_iso >= :ystart THEN jl.debit_rials-jl.credit_rials ELSE 0 END) pre_year,
          SUM(CASE WHEN je.date_iso = :from AND COALESCE(d.doc_type,'')='opening' THEN jl.debit_rials-jl.credit_rials ELSE 0 END) open_doc,
          SUM(CASE WHEN je.date_iso BETWEEN :from AND :to AND ${this.turnoverCond(r.includeClosing)} THEN jl.debit_rials ELSE 0 END) td,
          SUM(CASE WHEN je.date_iso BETWEEN :from AND :to AND ${this.turnoverCond(r.includeClosing)} THEN jl.credit_rials ELSE 0 END) tc
        FROM journal_lines jl JOIN journal_entries je ON je.id=jl.entry_id JOIN accounts a ON a.code=jl.account_code
        LEFT JOIN documents d ON d.id=je.document_id WHERE je.date_iso <= :to
        GROUP BY jl.account_code, jl.tafzili_type, jl.tafzili_id`, { from: r.fromIso, to: r.toIso, ystart: r.yearStart });
      let priorPnl = 0;
      const out = rows.map((x: any) => {
        const isPnl = x.st === 'pnl';
        if (isPnl) priorPnl += Number(x.pre_all) - Number(x.pre_year);
        return { code: x.code, tafziliType: x.tt, tafziliId: x.ti,
          opening: (isPnl ? Number(x.pre_year) : Number(x.pre_all)) + Number(x.open_doc), td: Number(x.td), tc: Number(x.tc) };
      });
      // سود سال‌های قبلِ بسته‌نشده به اول دورهٔ سود انباشته می‌رود تا تراز بماند.
      if (priorPnl !== 0) {
        const re = this.acc('retained_earnings');
        const row = out.find((o: any) => o.code === re && !o.tafziliType);
        if (row) row.opening += priorPnl; else out.push({ code: re, tafziliType: null, tafziliId: null, opening: priorPnl, td: 0, tc: 0 });
      }
      return out;
    }
    /** تراز دو، چهار و شش‌ستونی (همه در یک خروجی) در سطح گروه (۱)، کل (۲)، معین (۳) یا تفصیلی (۴). */
    trialBalance6(opts: Range & { level?: 1 | 2 | 3 | 4; includeZero?: boolean } = {}) {
      this.requirePerm('accounting', 'view');
      const level = Number(opts.level ?? 3);
      if (![1, 2, 3, 4].includes(level)) throw new Error('سطح تراز نامعتبر است');
      const r = this.bookRange(opts);
      const acc = new Map<string, any>(this.all('SELECT code, name, level, parent_code FROM accounts').map((a: any) => [a.code, a]));
      const up = (code: string) => { let a = acc.get(code); while (a && Number(a.level) > Math.min(level, 3) && a.parent_code) a = acc.get(a.parent_code); return a ?? { code, name: code, level: 3 }; };
      const name = this.tafziliNames();
      const agg = new Map<string, any>();
      for (const x of this.balanceRows(r)) {
        const a = up(x.code);
        const key = level === 4 ? `${x.code}|${x.tafziliType ?? ''}|${x.tafziliId ?? ''}` : a.code;
        const row = agg.get(key) ?? { code: a.code, name: a.name, level: Math.min(level, 3),
          tafziliType: level === 4 ? x.tafziliType : null, tafziliId: level === 4 ? x.tafziliId : null,
          tafziliName: level === 4 ? name(x.tafziliType, x.tafziliId) : null, opening: 0, td: 0, tc: 0 };
        row.opening += x.opening; row.td += x.td; row.tc += x.tc;
        agg.set(key, row);
      }
      const rows = [...agg.values()].map(x => {
        const close = x.opening + x.td - x.tc;
        const o = split(x.opening), c = split(close);
        return { code: x.code, name: x.name, level: x.level, tafziliType: x.tafziliType, tafziliId: x.tafziliId, tafziliName: x.tafziliName,
          openingDebit: o.debit, openingCredit: o.credit, turnoverDebit: x.td, turnoverCredit: x.tc, closingDebit: c.debit, closingCredit: c.credit };
      })
        .filter(x => opts.includeZero || x.openingDebit || x.openingCredit || x.turnoverDebit || x.turnoverCredit || x.closingDebit || x.closingCredit)
        .sort((a, b) => a.code.localeCompare(b.code) || String(a.tafziliType ?? '').localeCompare(String(b.tafziliType ?? '')) || Number(a.tafziliId ?? 0) - Number(b.tafziliId ?? 0));
      const keys = ['openingDebit', 'openingCredit', 'turnoverDebit', 'turnoverCredit', 'closingDebit', 'closingCredit'] as const;
      const totals: any = Object.fromEntries(keys.map(k => [k, rows.reduce((s, x) => s + (x as any)[k], 0)]));
      totals.balanced = totals.openingDebit === totals.openingCredit && totals.turnoverDebit === totals.turnoverCredit && totals.closingDebit === totals.closingCredit;
      return { level, fromIso: r.fromIso, toIso: r.toIso, includeClosing: r.includeClosing, rows, totals };
    }

    // ---------- دفتر کل، معین و تفصیلی ----------
    /** دفتر یک حساب (گروه، کل یا معین) با ماندهٔ اول دوره و ماندهٔ پس از هر گردش؛ برای کل و گروه، هر سند یک ردیف. */
    accountLedger(opts: Range & { code: string; tafziliType?: string | null; tafziliId?: number | null }) {
      this.requirePerm('accounting', 'view');
      const r = this.bookRange({ includeClosing: true, ...opts });
      const head = this.one('SELECT code, name, level, statement FROM accounts WHERE code=?', String(opts.code));
      if (!head) throw new Error(`حساب ${opts.code} وجود ندارد`);
      const codes = this.moeinsUnder(head.code);
      const tf = opts.tafziliType ? 'AND jl.tafzili_type=:tt AND jl.tafzili_id=:ti' : '';
      const p: any = { from: r.fromIso, to: r.toIso, ystart: r.yearStart, codes: JSON.stringify(codes), tt: opts.tafziliType ?? null, ti: opts.tafziliId ?? null };
      const inCodes = 'jl.account_code IN (SELECT value FROM json_each(:codes))';
      const opening = Number(this.named(`SELECT COALESCE(SUM(jl.debit_rials-jl.credit_rials),0) b FROM journal_lines jl
        JOIN journal_entries je ON je.id=jl.entry_id JOIN accounts a ON a.code=jl.account_code LEFT JOIN documents d ON d.id=je.document_id
        WHERE ${inCodes} ${tf} AND ((je.date_iso < :from AND (a.statement='balance' OR je.date_iso >= :ystart))
          OR (je.date_iso = :from AND COALESCE(d.doc_type,'')='opening'))`, p)[0].b);
      const rows = this.named(`SELECT je.id, je.date_iso, je.description, en.number, d.id doc_id, d.doc_type, d.doc_number,
          ${Number(head.level) === 3 ? "GROUP_CONCAT(jl.description, ' | ')" : 'NULL'} line_desc,
          COALESCE(SUM(jl.debit_rials),0) dr, COALESCE(SUM(jl.credit_rials),0) cr
        FROM journal_lines jl JOIN journal_entries je ON je.id=jl.entry_id LEFT JOIN documents d ON d.id=je.document_id
        LEFT JOIN entry_numbers en ON en.entry_id=je.id
        WHERE ${inCodes} ${tf} AND je.date_iso BETWEEN :from AND :to AND ${this.turnoverCond(r.includeClosing)}
        GROUP BY je.id ORDER BY je.date_iso, en.number, je.id`, p);
      let run = opening, td = 0, tc = 0;
      const out = rows.map(x => {
        const dr = Number(x.dr), cr = Number(x.cr); run += dr - cr; td += dr; tc += cr;
        return { entryId: x.id, number: x.number ?? null, dateIso: x.date_iso, description: x.line_desc || x.description,
          documentId: x.doc_id ?? null, docType: x.doc_type ?? null, docNumber: x.doc_number ?? null,
          debit: dr, credit: cr, balance: run, balanceSide: run > 0 ? 'بد' : run < 0 ? 'بس' : '-' };
      });
      return { code: head.code, name: head.name, level: Number(head.level), fromIso: r.fromIso, toIso: r.toIso,
        tafziliType: opts.tafziliType ?? null, tafziliId: opts.tafziliId ?? null,
        tafziliName: this.tafziliNames()(opts.tafziliType ?? null, opts.tafziliId ?? null),
        opening, rows: out, turnoverDebit: td, turnoverCredit: tc, closing: run };
    }
    /** دفتر یک تفصیلی در همهٔ حساب‌ها (مثلاً مشتری در دریافتنی، چک و پیش‌دریافت). */
    tafziliLedger(opts: Range & { tafziliType: string; tafziliId: number }) {
      this.requirePerm('accounting', 'view');
      const r = this.bookRange({ includeClosing: true, ...opts });
      const p = { from: r.fromIso, to: r.toIso, tt: opts.tafziliType, ti: opts.tafziliId };
      const opening = Number(this.named(`SELECT COALESCE(SUM(jl.debit_rials-jl.credit_rials),0) b FROM journal_lines jl
        JOIN journal_entries je ON je.id=jl.entry_id LEFT JOIN documents d ON d.id=je.document_id
        WHERE jl.tafzili_type=:tt AND jl.tafzili_id=:ti AND (je.date_iso < :from OR (je.date_iso = :from AND COALESCE(d.doc_type,'')='opening'))`, p)[0].b);
      const rows = this.named(`SELECT je.id, je.date_iso, COALESCE(jl.description, je.description) description, en.number, d.id doc_id, d.doc_type, d.doc_number,
          jl.account_code, a.name account_name, jl.debit_rials dr, jl.credit_rials cr
        FROM journal_lines jl JOIN journal_entries je ON je.id=jl.entry_id LEFT JOIN documents d ON d.id=je.document_id
        LEFT JOIN entry_numbers en ON en.entry_id=je.id LEFT JOIN accounts a ON a.code=jl.account_code
        WHERE jl.tafzili_type=:tt AND jl.tafzili_id=:ti AND je.date_iso BETWEEN :from AND :to AND ${this.turnoverCond(r.includeClosing)}
        ORDER BY je.date_iso, en.number, je.id, jl.id`, p);
      let run = opening, td = 0, tc = 0;
      const out = rows.map(x => {
        const dr = Number(x.dr), cr = Number(x.cr); run += dr - cr; td += dr; tc += cr;
        return { entryId: x.id, number: x.number ?? null, dateIso: x.date_iso, description: x.description, accountCode: x.account_code,
          accountName: x.account_name, documentId: x.doc_id ?? null, docType: x.doc_type ?? null, docNumber: x.doc_number ?? null,
          debit: dr, credit: cr, balance: run };
      });
      return { tafziliType: opts.tafziliType, tafziliId: opts.tafziliId, tafziliName: this.tafziliNames()(opts.tafziliType, opts.tafziliId),
        fromIso: r.fromIso, toIso: r.toIso, opening, rows: out, turnoverDebit: td, turnoverCredit: tc, closing: run };
    }

    // ---------- صورت سود و زیان ----------
    pnlByAccount(fromIso: string, toIso: string): { code: string; name: string; line: string; bal: number }[] {
      return this.named(`SELECT a.code, a.name, a.statement_line line, SUM(jl.debit_rials-jl.credit_rials) bal
        FROM journal_lines jl JOIN journal_entries je ON je.id=jl.entry_id JOIN accounts a ON a.code=jl.account_code
        LEFT JOIN documents d ON d.id=je.document_id
        WHERE a.statement='pnl' AND je.date_iso BETWEEN :from AND :to AND COALESCE(d.doc_type,'') NOT IN ${CL}
        GROUP BY a.code HAVING bal<>0 ORDER BY a.code`, { from: fromIso, to: toIso })
        .map((r: any) => ({ code: r.code, name: r.name, line: r.line, bal: Number(r.bal) }));
    }
    buildIncome(fromIso: string, toIso: string) {
      const rows = this.pnlByAccount(fromIso, toIso);
      const known = new Set(Object.entries(STATEMENT_LINES).filter(([, v]) => v.statement === 'pnl').map(([k]) => k));
      const sum = (line: string) => rows.filter(r => r.line === line).reduce((s, r) => s + r.bal, 0);
      const detail = (line: string, sign: 1 | -1) => rows.filter(r => r.line === line).map(r => ({ code: r.code, name: r.name, amount: sign * r.bal }));
      const unmapped = rows.filter(r => !known.has(r.line));
      const sales = -sum('sales'), salesReturns = sum('sales_returns'), service = -sum('service_revenue');
      const netRevenue = sales - salesReturns + service;
      const cogs = sum('cogs'), grossProfit = netRevenue - cogs;
      const opex = sum('opex'), operatingProfit = grossProfit - opex;
      const otherIncome = -sum('other_income'), financial = sum('financial'), adjustments = -sum('adjustments');
      const unmappedNet = -unmapped.reduce((s, r) => s + r.bal, 0);
      const netProfit = operatingProfit + otherIncome - financial + adjustments + unmappedNet;
      const ledgerNet = -rows.reduce((s, r) => s + r.bal, 0);
      if (netProfit !== ledgerNet) throw new Error('خطای داخلی صورت سود و زیان: جمع خطوط با دفتر نمی‌خواند');
      return {
        fromIso, toIso, sales, salesReturns, serviceRevenue: service,
        // salesReturns همچنان جمع مرجوعی و تخفیف است (همان سطر صورت سود و زیان)؛ این دو تفکیکش است.
        salesReturnsOnly: rows.filter(r => r.code === this.acc('sales_returns')).reduce((t, r) => t + r.bal, 0),
        salesDiscounts: rows.filter(r => r.code === this.acc('sales_discounts')).reduce((t, r) => t + r.bal, 0), netRevenue, cogs, grossProfit,
        opexTotal: opex, opex: detail('opex', 1), operatingProfit, otherIncome, otherIncomeDetail: detail('other_income', -1),
        financial, financialDetail: detail('financial', 1), adjustments, adjustmentsDetail: detail('adjustments', -1),
        unmapped: unmapped.map(r => ({ code: r.code, name: r.name, amount: -r.bal })), netProfit,
        percentOfNetRevenue: { cogs: pct(cogs, netRevenue), grossProfit: pct(grossProfit, netRevenue), opex: pct(opex, netRevenue),
          operatingProfit: pct(operatingProfit, netRevenue), netProfit: pct(netProfit, netRevenue) },
      };
    }
    /** صورت سود و زیان از دفتر؛ با دورهٔ مقایسه‌ای اختیاری. */
    incomeStatement(opts: { fromIso?: string; toIso?: string; compareFromIso?: string; compareToIso?: string } = {}) {
      this.requirePerm('accounting', 'view');
      this.requireSensitive('view_profit_loss');
      const r = this.bookRange(opts);
      const current = this.buildIncome(r.fromIso, r.toIso);
      const compare = opts.compareFromIso && opts.compareToIso ? this.buildIncome(opts.compareFromIso, opts.compareToIso) : null;
      return { ...current, compare };
    }

    // ---------- ترازنامه ----------
    /** ترازنامه در یک تاریخ؛ سود سال جاری (بسته‌نشده) یک خط جدا در حقوق صاحبان سرمایه است. */
    balanceSheet(opts: { asOfIso?: string } = {}) {
      this.requirePerm('accounting', 'view');
      this.requireSensitive('view_profit_loss');
      const asOf = opts.asOfIso || localIsoDate();
      const ystart = this.one('SELECT start_iso FROM fiscal_years WHERE ? BETWEEN start_iso AND end_iso', asOf)?.start_iso ?? '0000-01-01';
      const p = { asOf, ystart };
      // اختتامیه و افتتاحیه همدیگر را خنثی می‌کنند و کنار می‌روند؛ بستن سود و زیانِ همین سال هم کنار می‌رود
      // تا سود امسال یک‌بار و در خط «سود سال جاری» دیده شود.
      const excl = `NOT (COALESCE(d.doc_type,'') IN ('closing_balance','opening'))
        AND NOT (COALESCE(d.doc_type,'') IN ('closing_pnl','closing_result') AND je.date_iso >= :ystart)`;
      const bs = this.named(`SELECT a.code, a.name, a.parent_code kol, k.name kol_name, a.statement_line line, SUM(jl.debit_rials-jl.credit_rials) bal
        FROM journal_lines jl JOIN journal_entries je ON je.id=jl.entry_id JOIN accounts a ON a.code=jl.account_code
        LEFT JOIN accounts k ON k.code=a.parent_code LEFT JOIN documents d ON d.id=je.document_id
        WHERE a.statement='balance' AND je.date_iso <= :asOf AND ${excl}
        GROUP BY a.code HAVING bal<>0 ORDER BY a.code`, p);
      const pnlCur = -Number(this.named(`SELECT COALESCE(SUM(jl.debit_rials-jl.credit_rials),0) b FROM journal_lines jl
        JOIN journal_entries je ON je.id=jl.entry_id JOIN accounts a ON a.code=jl.account_code LEFT JOIN documents d ON d.id=je.document_id
        WHERE a.statement='pnl' AND je.date_iso BETWEEN :ystart AND :asOf AND COALESCE(d.doc_type,'') NOT IN ${CL}`, p)[0].b);
      const pnlPrior = -Number(this.named(`SELECT COALESCE(SUM(jl.debit_rials-jl.credit_rials),0) b FROM journal_lines jl
        JOIN journal_entries je ON je.id=jl.entry_id JOIN accounts a ON a.code=jl.account_code
        WHERE a.statement='pnl' AND je.date_iso < :ystart`, p)[0].b);
      const section = (line: string, sign: 1 | -1) => {
        const rows = bs.filter((r: any) => r.line === line).map((r: any) => ({ code: r.code, name: r.name, kolCode: r.kol, kolName: r.kol_name, amount: sign * Number(r.bal) }));
        return { title: STATEMENT_LINES[line].fa, rows, total: rows.reduce((s: number, r: any) => s + r.amount, 0) };
      };
      const ca = section('current_assets', 1), nca = section('noncurrent_assets', 1);
      const cl = section('current_liabilities', -1), ll = section('longterm_liabilities', -1), eq = section('equity', -1);
      const known = new Set(['current_assets', 'noncurrent_assets', 'current_liabilities', 'longterm_liabilities', 'equity']);
      const unmapped = bs.filter((r: any) => !known.has(r.line)).map((r: any) => ({ code: r.code, name: r.name, amount: Number(r.bal) }));
      if (pnlPrior) eq.rows.push({ code: '', name: 'سود (زیان) سال‌های قبلِ بسته‌نشده', kolCode: '', kolName: '', amount: pnlPrior });
      eq.rows.push({ code: '', name: 'سود (زیان) سال جاری', kolCode: '', kolName: '', amount: pnlCur });
      eq.total += pnlPrior + pnlCur;
      const unmappedDebit = unmapped.reduce((s: number, r: any) => s + r.amount, 0);
      const totalAssets = ca.total + nca.total + (unmappedDebit > 0 ? unmappedDebit : 0);
      const totalLiabilities = cl.total + ll.total + (unmappedDebit < 0 ? -unmappedDebit : 0);
      const totalLiabilitiesAndEquity = totalLiabilities + eq.total;
      return { asOfIso: asOf, currentAssets: ca, nonCurrentAssets: nca, totalAssets,
        currentLiabilities: cl, longTermLiabilities: ll, totalLiabilities, equity: eq, totalLiabilitiesAndEquity,
        currentYearProfit: pnlCur, unmapped, balanced: totalAssets === totalLiabilitiesAndEquity,
        difference: totalAssets - totalLiabilitiesAndEquity };
    }

    // ---------- تطبیق با گزارش‌های فاکتوری ----------
    /** سود ناخالص دفتر در برابر گزارش سود فاکتوری؛ اجزای اختلاف هم جدا گزارش می‌شود. */
    profitReconciliation(opts: { fromIso?: string; toIso?: string } = {}) {
      this.requirePerm('accounting', 'view');
      this.requireSensitive('view_profit_loss');
      const r = this.bookRange(opts);
      const inv = this.profitReport(r.fromIso, r.toIso, 'product') as any[];
      const invoice = { netSales: inv.reduce((s, x) => s + x.netRials, 0), cost: inv.reduce((s, x) => s + x.costRials, 0) };
      const inc = this.buildIncome(r.fromIso, r.toIso);
      const docSum = (types: string[]) => Number(this.one(`SELECT COALESCE(SUM(total_rials),0) t FROM documents
        WHERE doc_type IN ${inList(types)} AND status<>'draft' AND date_iso BETWEEN ? AND ?`, r.fromIso, r.toIso).t);
      const ledger = { grossSales: inc.sales, returnsAndDiscounts: inc.salesReturns, shippingIncome: inc.serviceRevenue,
        netSales: inc.sales - inc.salesReturns, cogs: inc.cogs, grossProfit: inc.sales - inc.salesReturns - inc.cogs };
      return {
        fromIso: r.fromIso, toIso: r.toIso, ledger,
        invoice: { ...invoice, grossProfit: invoice.netSales - invoice.cost },
        difference: { netSales: ledger.netSales - invoice.netSales, cogs: ledger.cogs - invoice.cost,
          grossProfit: ledger.grossProfit - (invoice.netSales - invoice.cost) },
        // اجزایی که گزارش فاکتوری نمی‌بیند و دلیل معمول اختلاف‌اند:
        components: { salesReturnsRials: docSum(['sales_return']), saleReversalsRials: docSum(['sale_reversal']),
          docLevelDiscountsRials: Number(this.one(`SELECT COALESCE(SUM(discount_amount_rials),0) t FROM documents
            WHERE doc_type='sale' AND status<>'draft' AND date_iso BETWEEN ? AND ?`, r.fromIso, r.toIso).t) },
        official: 'ledger',
      };
    }
    /** مالیات خرید گزارش فعلی در برابر گردش حساب اعتبار مالیات خرید. */
    vatReconciliation(opts: { fromIso?: string; toIso?: string } = {}) {
      this.requirePerm('accounting', 'view');
      const r = this.bookRange(opts);
      const rep = this.vatReport(r.fromIso, r.toIso);
      const turn = (code: string) => this.named(`SELECT COALESCE(SUM(jl.debit_rials),0) d, COALESCE(SUM(jl.credit_rials),0) c
        FROM journal_lines jl JOIN journal_entries je ON je.id=jl.entry_id LEFT JOIN documents d ON d.id=je.document_id
        WHERE jl.account_code=:code AND je.date_iso BETWEEN :from AND :to AND COALESCE(d.doc_type,'') NOT IN ${CL} AND COALESCE(d.doc_type,'')<>'opening'`,
        { code, from: r.fromIso, to: r.toIso })[0];
      const vin = turn(this.acc('vat_input')), vout = turn(this.acc('vat_output'));
      const ledgerInput = Number(vin.d) - Number(vin.c), ledgerOutput = Number(vout.c) - Number(vout.d);
      return { fromIso: r.fromIso, toIso: r.toIso,
        report: { purchaseVat: rep.purchaseVatRials, saleVat: rep.saleVatRials },
        ledger: { inputVat: ledgerInput, outputVat: ledgerOutput },
        difference: { purchaseVat: ledgerInput - rep.purchaseVatRials, saleVat: ledgerOutput - rep.saleVatRials } };
    }

    // ---------- خروجی اکسل (CSV با BOM) ----------
    exportBookCsv(kind: 'journal' | 'legalJournal' | 'trial' | 'ledger' | 'tafzili' | 'income' | 'balance', params: any = {}) {
      const esc = (v: unknown) => { const s = v == null ? '' : String(v); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
      const csv = (head: string[], rows: unknown[][]) => '\uFEFF' + [head, ...rows].map(r => r.map(esc).join(',')).join('\r\n');
      let out: string;
      if (kind === 'journal') {
        const j = this.journalBook({ ...params, limit: 5000 });
        out = csv(['شماره سند', 'تاریخ', 'شرح سند', 'کد حساب', 'نام حساب', 'تفصیلی', 'شرح ردیف', 'بدهکار', 'بستانکار'],
          j.entries.flatMap((e: any) => e.lines.map((l: any) => [e.number, e.dateIso, e.description, l.accountCode, l.accountName, l.tafziliName, l.description, l.debit, l.credit])));
      } else if (kind === 'legalJournal') {
        const j = this.legalJournal(params);
        out = csv(['تاریخ', 'کد کل', 'نام کل', 'بدهکار', 'بستانکار'], j.days.flatMap((d: any) => [
          ...d.debitRows.map((x: any) => [d.dateIso, x.kolCode, x.kolName, x.amount, '']),
          ...d.creditRows.map((x: any) => [d.dateIso, x.kolCode, x.kolName, '', x.amount])]));
      } else if (kind === 'trial') {
        const t = this.trialBalance6(params);
        out = csv(['کد', 'نام', 'تفصیلی', 'اول دوره بدهکار', 'اول دوره بستانکار', 'گردش بدهکار', 'گردش بستانکار', 'مانده بدهکار', 'مانده بستانکار'],
          t.rows.map((x: any) => [x.code, x.name, x.tafziliName, x.openingDebit, x.openingCredit, x.turnoverDebit, x.turnoverCredit, x.closingDebit, x.closingCredit]));
      } else if (kind === 'ledger' || kind === 'tafzili') {
        const l = kind === 'ledger' ? this.accountLedger(params) : this.tafziliLedger(params);
        out = csv(['شماره سند', 'تاریخ', 'شرح', 'بدهکار', 'بستانکار', 'مانده'],
          [['', '', 'مانده اول دوره', '', '', l.opening], ...l.rows.map((x: any) => [x.number, x.dateIso, x.description, x.debit, x.credit, x.balance])]);
      } else if (kind === 'income') {
        const i = this.incomeStatement(params);
        out = csv(['شرح', 'مبلغ'], [['فروش ناخالص', i.sales], ['برگشت از فروش و تخفیفات', -i.salesReturns], ['درآمد خدمات و حمل', i.serviceRevenue],
          ['فروش خالص', i.netRevenue], ['بهای تمام‌شده', -i.cogs], ['سود ناخالص', i.grossProfit],
          ...i.opex.map((x: any) => [x.name, -x.amount]), ['سود عملیاتی', i.operatingProfit], ['سایر درآمدها', i.otherIncome],
          ['هزینه‌های مالی', -i.financial], ['اصلاح موجودی و تهاتر', i.adjustments], ['سود خالص', i.netProfit]]);
      } else if (kind === 'balance') {
        const b = this.balanceSheet(params);
        const sec = (s: any) => [[s.title, ''], ...s.rows.map((x: any) => [x.name, x.amount]), ['جمع ' + s.title, s.total]];
        out = csv(['شرح', 'مبلغ'], [...sec(b.currentAssets), ...sec(b.nonCurrentAssets), ['جمع دارایی‌ها', b.totalAssets],
          ...sec(b.currentLiabilities), ...sec(b.longTermLiabilities), ...sec(b.equity), ['جمع بدهی و حقوق صاحبان سرمایه', b.totalLiabilitiesAndEquity]]);
      } else throw new Error('نوع خروجی نامعتبر است');
      return { filename: `${kind}-${localIsoDate()}.csv`, csv: out };
    }
  };
}
