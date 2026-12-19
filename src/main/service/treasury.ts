import { ServiceCore, type JLine } from './core';
import { parseAmount, parseCsv } from '../treasuryDb';
import { faToEn, jalaliMonthDays, jalaliToIso, parseShamsi } from '../../shared/jalali';
import { jalaliYearOf } from '../fiscal';

/* خزانه و مالیات (مرحلهٔ ۴ استانداردسازی)
 * - تسویهٔ فصلی ارزش افزوده: فقط وقتی هر سه ماه فصل قفل است؛ فصل‌ها به ترتیب. سند: بد ۲۰۵۰ / بس ۲۰۴۰ / مانده به ۲۰۴۵.
 * - پرداخت مالیات: بد ۲۰۴۵ / بس صندوق یا بانک.
 * - انتقال وجه بین صندوق و بانک (با کارمزد اختیاری).
 * - مغایرت‌گیری: ورود صورت‌حساب بانک (CSV)، تطبیق خودکار یکتا با مبلغ و تاریخ، تطبیق و لغو دستی، ثبت کارمزد/سود از ردیف بانک.
 * - صورت جریان وجوه نقد (مستقیم): از ردیف‌های غیرنقدِ همان سند؛ چون هر سند تراز است، بی‌تقسیم و دقیق جمع می‌شود. */

const CLOSING_OR_OPENING = "('closing_pnl','closing_result','closing_balance','opening')";
const quarterRange = (jy: number, q: number) => ({ start: jalaliToIso(jy, q * 3 - 2, 1), end: jalaliToIso(jy, q * 3, jalaliMonthDays(jy, q * 3)) });

export function parseStatementDate(text: string): string | null {
  const t = faToEn(String(text ?? '')).trim().split(/[\sT]/)[0];
  if (/^1[34]\d\d[/-]?\d{1,2}[/-]?\d{1,2}$/.test(t)) return parseShamsi(t);
  const m = t.match(/^(\d{4})[/-](\d{1,2})[/-](\d{1,2})$/);
  if (m && Number(m[1]) > 1900) {
    const iso = `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`;
    return Number.isNaN(Date.parse(iso)) ? null : iso;
  }
  return null;
}

export function TreasuryMixin(Base: typeof ServiceCore): any {
  return class extends Base {
    [key: string]: any;

    /** حساب معین و تفصیلی یک صندوق یا بانک. */
    moneyLine(bankAccountId: number): JLine {
      const b = this.one('SELECT id, kind, active FROM bank_accounts WHERE id=?', bankAccountId);
      if (!b) throw new Error('حساب بانک یا صندوق پیدا نشد');
      return { account: this.acc(b.kind === 'cash' ? 'cash' : 'bank'), tafziliType: 'bank', tafziliId: b.id };
    }
    postSimpleDoc(docType: string, dateIso: string, desc: string, lines: JLine[]): number {
      const total = lines.reduce((s, l) => s + (l.debit ?? 0), 0);
      const id = this.insertDocument(docType, dateIso, null, null, { total }, null, desc);
      this.journal(id, dateIso, desc, lines);
      return id;
    }

    // ---------- انتقال وجه ----------
    transferFunds(input: { fromBankAccountId: number; toBankAccountId: number; amountRials: number; feeRials?: number; dateIso?: string; note?: string }) {
      this.requirePerm('bank', 'create');
      const amt = Number(input.amountRials), fee = Number(input.feeRials ?? 0);
      if (!Number.isSafeInteger(amt) || amt <= 0) throw new Error('مبلغ انتقال باید عدد صحیح مثبت باشد');
      if (!Number.isSafeInteger(fee) || fee < 0) throw new Error('کارمزد نامعتبر است');
      if (input.fromBankAccountId === input.toBankAccountId) throw new Error('مبدأ و مقصد یکی است');
      const date = input.dateIso ?? new Date().toISOString().slice(0, 10);
      this.checkDocDate(date);
      const from = this.moneyLine(input.fromBankAccountId), to = this.moneyLine(input.toBankAccountId);
      const desc = input.note?.trim() || 'انتقال وجه';
      return this.tx(() => {
        const lines: JLine[] = [{ ...to, debit: amt }, { ...from, credit: amt + fee }];
        if (fee) lines.push({ account: this.acc('bank_fee'), debit: fee, description: 'کارمزد انتقال' });
        const id = this.postSimpleDoc('fund_transfer', date, desc, lines);
        this.audit(this.actor(), 'create', 'fund_transfer', id, 'amount', null, String(amt));
        return id;
      });
    }

    // ---------- مالیات بر ارزش افزوده ----------
    vatTurnover(start: string, end: string) {
      const q = (code: string) => this.one(`SELECT COALESCE(SUM(jl.debit_rials),0) d, COALESCE(SUM(jl.credit_rials),0) c
        FROM journal_lines jl JOIN journal_entries je ON je.id=jl.entry_id LEFT JOIN documents d ON d.id=je.document_id
        WHERE jl.account_code=? AND je.date_iso BETWEEN ? AND ?
          AND COALESCE(d.doc_type,'') NOT IN ${CLOSING_OR_OPENING} AND COALESCE(d.doc_type,'') NOT IN ('vat_settlement','vat_payment')`, code, start, end);
      const i = q(this.acc('vat_input')), o = q(this.acc('vat_output'));
      const input = Number(i.d) - Number(i.c), output = Number(o.c) - Number(o.d);
      return { input, output, net: output - input };
    }
    /** فصل‌های یک سال با اعداد زنده و وضعیت تسویه. */
    vatQuarters(jy?: number) {
      this.requirePerm('accounting', 'view');
      const year = jy ?? jalaliYearOf(new Date().toISOString().slice(0, 10));
      return [1, 2, 3, 4].map(q => {
        const r = quarterRange(year, q);
        const saved = this.one('SELECT * FROM vat_periods WHERE jy=? AND quarter=?', year, q);
        const live = this.vatTurnover(r.start, r.end);
        const lockedMonths = Number(this.one("SELECT COUNT(*) n FROM fiscal_periods WHERE status='locked' AND start_iso>=? AND end_iso<=?", r.start, r.end).n);
        return { jy: year, quarter: q, startIso: r.start, endIso: r.end, lockedMonths,
          status: saved?.status ?? 'open', statusFa: saved ? (saved.status === 'paid' ? 'پرداخت‌شده' : 'تسویه‌شده') : 'باز',
          inputRials: saved ? Number(saved.input_rials) : live.input, outputRials: saved ? Number(saved.output_rials) : live.output,
          netRials: saved ? Number(saved.net_rials) : live.net, settleDocId: saved?.settle_doc_id ?? null, payDocId: saved?.pay_doc_id ?? null };
      });
    }
    /** تسویهٔ فصل: هر سه ماه قفل، فصل قبلی تسویه‌شده؛ تاریخ سند بعد از پایان فصل و در دورهٔ باز. */
    settleVatQuarter(jy: number, quarter: number, dateIso?: string) {
      this.requirePerm('accounting', 'approve');
      if (![1, 2, 3, 4].includes(Number(quarter))) throw new Error('فصل نامعتبر است');
      if (this.one('SELECT 1 FROM vat_periods WHERE jy=? AND quarter=?', jy, quarter)) throw new Error('این فصل قبلاً تسویه شده است');
      const r = quarterRange(jy, quarter);
      const locked = Number(this.one("SELECT COUNT(*) n FROM fiscal_periods WHERE status='locked' AND start_iso>=? AND end_iso<=?", r.start, r.end).n);
      if (locked < 3) throw new Error('اول هر سه ماه این فصل را قفل کنید تا عدد مالیات دیگر عوض نشود');
      const prev = quarter > 1 ? { jy, q: quarter - 1 } : { jy: jy - 1, q: 4 };
      const prevRange = quarterRange(prev.jy, prev.q);
      const prevHasVat = this.vatTurnover(prevRange.start, prevRange.end);
      if ((prevHasVat.input || prevHasVat.output) && !this.one('SELECT 1 FROM vat_periods WHERE jy=? AND quarter=?', prev.jy, prev.q))
        throw new Error('فصل‌ها به ترتیب تسویه می‌شوند؛ اول فصل قبل را تسویه کنید');
      const date = dateIso ?? new Date().toISOString().slice(0, 10);
      if (date <= r.end) throw new Error('تاریخ سند تسویه باید بعد از پایان فصل باشد');
      const t = this.vatTurnover(r.start, r.end);
      return this.tx(() => {
        let docId: number | null = null;
        if (t.input || t.output) {
          const lines: JLine[] = [];
          if (t.output) lines.push({ account: this.acc('vat_output'), ...(t.output > 0 ? { debit: t.output } : { credit: -t.output }) });
          if (t.input) lines.push({ account: this.acc('vat_input'), ...(t.input > 0 ? { credit: t.input } : { debit: -t.input }) });
          if (t.net) lines.push({ account: this.acc('vat_settlement'), ...(t.net > 0 ? { credit: t.net } : { debit: -t.net }) });
          docId = this.postSimpleDoc('vat_settlement', date, `تسویهٔ مالیات بر ارزش افزودهٔ فصل ${quarter} سال ${jy}`, lines);
        }
        this.db.prepare(`INSERT INTO vat_periods(jy,quarter,start_iso,end_iso,status,input_rials,output_rials,net_rials,settle_doc_id,settled_at,settled_by)
          VALUES (?,?,?,?,'settled',?,?,?,?,?,?)`).run(jy, quarter, r.start, r.end, t.input, t.output, t.net, docId, new Date().toISOString(), this.actor());
        this.audit(this.actor(), 'approve', 'vat_period', null, `${jy}-Q${quarter}`, null, String(t.net));
        return { jy, quarter, ...t, settleDocId: docId };
      });
    }
    /** پرداخت مالیات تسویه‌شده (فقط وقتی بدهکار به سازمان هستیم). */
    payVat(jy: number, quarter: number, input: { bankAccountId: number; dateIso?: string }) {
      this.requirePerm('payments', 'create');
      const p = this.one('SELECT * FROM vat_periods WHERE jy=? AND quarter=?', jy, quarter);
      if (!p) throw new Error('اول فصل را تسویه کنید');
      if (p.status === 'paid') throw new Error('مالیات این فصل قبلاً پرداخت شده است');
      const net = Number(p.net_rials);
      if (net <= 0) throw new Error('این فصل مالیات پرداختنی ندارد (اعتبار به فصل بعد می‌رود)');
      const date = input.dateIso ?? new Date().toISOString().slice(0, 10);
      this.checkDocDate(date);
      return this.tx(() => {
        const id = this.postSimpleDoc('vat_payment', date, `پرداخت مالیات بر ارزش افزودهٔ فصل ${quarter} سال ${jy}`,
          [{ account: this.acc('vat_settlement'), debit: net }, { ...this.moneyLine(input.bankAccountId), credit: net }]);
        this.db.prepare("UPDATE vat_periods SET status='paid', pay_doc_id=?, paid_at=? WHERE id=?").run(id, new Date().toISOString(), p.id);
        this.audit(this.actor(), 'approve', 'vat_period', p.id, 'status', 'settled', 'paid');
        return id;
      });
    }

    // ---------- مغایرت‌گیری بانکی ----------
    setBankStatementOpening(bankAccountId: number, amountRials: number) {
      this.requirePerm('bank', 'edit');
      if (!Number.isSafeInteger(Number(amountRials))) throw new Error('مبلغ نامعتبر است');
      this.moneyLine(bankAccountId);
      this.db.prepare('UPDATE bank_accounts SET statement_opening_rials=? WHERE id=?').run(Number(amountRials), bankAccountId);
    }
    /** ورود صورت‌حساب بانک از CSV. ستون‌ها با شماره (از ۰) مشخص می‌شوند؛ ردیف تکراری دوباره وارد نمی‌شود. */
    importBankStatement(bankAccountId: number, csvText: string, map: { date: number; description?: number; amount?: number; deposit?: number; withdrawal?: number; ref?: number; skipHeader?: boolean }) {
      this.requirePerm('bank', 'create');
      const b = this.one('SELECT kind FROM bank_accounts WHERE id=?', bankAccountId);
      if (!b) throw new Error('حساب بانک پیدا نشد');
      if (map.amount === undefined && map.deposit === undefined && map.withdrawal === undefined) throw new Error('ستون مبلغ یا واریز/برداشت را مشخص کنید');
      const rows = parseCsv(String(csvText ?? ''));
      const batch = `b${Date.now()}`;
      const errors: { row: number; reason: string }[] = [];
      let imported = 0, duplicates = 0;
      const ins = this.db.prepare(`INSERT OR IGNORE INTO bank_statement_lines(bank_account_id,date_iso,description,amount_rials,ref,batch_id) VALUES (?,?,?,?,?,?)`);
      this.tx(() => {
        rows.forEach((r, i) => {
          if (i === 0 && map.skipHeader !== false && !parseStatementDate(r[map.date] ?? '')) return;
          const date = parseStatementDate(r[map.date] ?? '');
          if (!date) { errors.push({ row: i + 1, reason: 'تاریخ نامعتبر' }); return; }
          let amount: number | null;
          if (map.amount !== undefined) amount = parseAmount(r[map.amount] ?? '');
          else {
            const dep = map.deposit !== undefined ? parseAmount(r[map.deposit] ?? '') ?? 0 : 0;
            const wd = map.withdrawal !== undefined ? parseAmount(r[map.withdrawal] ?? '') ?? 0 : 0;
            amount = Math.abs(dep) - Math.abs(wd);
          }
          if (!amount) { errors.push({ row: i + 1, reason: 'مبلغ نامعتبر یا صفر' }); return; }
          const res = ins.run(bankAccountId, date, map.description !== undefined ? r[map.description] ?? '' : '', amount, map.ref !== undefined ? r[map.ref] ?? '' : '', batch);
          if (Number(res.changes)) imported++; else duplicates++;
        });
      });
      this.audit(this.actor(), 'create', 'bank_statement', bankAccountId, 'imported', null, String(imported));
      return { imported, duplicates, errors, batchId: batch };
    }
    unmatchedLedgerLines(bankAccountId: number, asOfIso = '9999-12-31') {
      const m = this.moneyLine(bankAccountId);
      return this.all(`SELECT jl.id, je.date_iso, COALESCE(jl.description, je.description) description, jl.debit_rials-jl.credit_rials amount, en.number
        FROM journal_lines jl JOIN journal_entries je ON je.id=jl.entry_id LEFT JOIN documents d ON d.id=je.document_id
        LEFT JOIN entry_numbers en ON en.entry_id=je.id
        WHERE jl.account_code=? AND jl.tafzili_type='bank' AND jl.tafzili_id=? AND je.date_iso<=?
          AND COALESCE(d.doc_type,'') NOT IN ${CLOSING_OR_OPENING}
          AND jl.id NOT IN (SELECT journal_line_id FROM bank_recon_matches) ORDER BY je.date_iso, jl.id`, m.account, bankAccountId, asOfIso)
        .map((r: any) => ({ journalLineId: r.id, dateIso: r.date_iso, description: r.description, amountRials: Number(r.amount), entryNumber: r.number ?? null }))
        .filter((r: any) => r.amountRials !== 0);
    }
    unmatchedStatementLines(bankAccountId: number, asOfIso = '9999-12-31') {
      return this.all(`SELECT * FROM bank_statement_lines WHERE bank_account_id=? AND date_iso<=?
        AND id NOT IN (SELECT statement_line_id FROM bank_recon_matches) ORDER BY date_iso, id`, bankAccountId, asOfIso)
        .map((r: any) => ({ statementLineId: r.id, dateIso: r.date_iso, description: r.description, amountRials: Number(r.amount_rials), ref: r.ref }));
    }
    /** تطبیق خودکار: فقط وقتی مبلغ برابر و فاصلهٔ تاریخ ≤ tolerance و جفت از هر دو طرف یکتاست. */
    autoMatchBank(bankAccountId: number, toleranceDays = 3) {
      this.requirePerm('bank', 'edit');
      const days = (a: string, b: string) => Math.abs(Date.parse(a) - Date.parse(b)) / 86400000;
      let matched = 0;
      for (let pass = 0; pass < 2; pass++) {
        const tol = pass === 0 ? 0 : Math.max(0, Number(toleranceDays));
        const L = this.unmatchedLedgerLines(bankAccountId), S = this.unmatchedStatementLines(bankAccountId);
        const pairs: [number, number][] = [];
        for (const s of S) {
          const cand = L.filter((l: any) => l.amountRials === s.amountRials && days(l.dateIso, s.dateIso) <= tol);
          if (cand.length !== 1) continue;
          const back = S.filter((x: any) => x.amountRials === cand[0].amountRials && days(cand[0].dateIso, x.dateIso) <= tol);
          if (back.length !== 1) continue;
          pairs.push([s.statementLineId, cand[0].journalLineId]);
        }
        this.tx(() => {
          for (const [sid, jid] of pairs) {
            this.db.prepare('INSERT INTO bank_recon_matches(statement_line_id,journal_line_id,auto,matched_by) VALUES (?,?,1,?)').run(sid, jid, this.actor());
            matched++;
          }
        });
      }
      return { matched };
    }
    matchBankLine(statementLineId: number, journalLineId: number) {
      this.requirePerm('bank', 'edit');
      const s = this.one('SELECT * FROM bank_statement_lines WHERE id=?', statementLineId);
      if (!s) throw new Error('ردیف صورت‌حساب پیدا نشد');
      const l = this.unmatchedLedgerLines(s.bank_account_id).find((x: any) => x.journalLineId === journalLineId);
      if (!l) throw new Error('ردیف دفتر این بانک پیدا نشد یا قبلاً تطبیق شده است');
      if (l.amountRials !== Number(s.amount_rials)) throw new Error('مبلغ دو ردیف برابر نیست');
      if (this.one('SELECT 1 FROM bank_recon_matches WHERE statement_line_id=?', statementLineId)) throw new Error('این ردیف بانک قبلاً تطبیق شده است');
      this.db.prepare('INSERT INTO bank_recon_matches(statement_line_id,journal_line_id,auto,matched_by) VALUES (?,?,0,?)').run(statementLineId, journalLineId, this.actor());
    }
    /** ردیف‌های تطبیق‌شدهٔ یک بانک تا یک تاریخ (برای دیدن و برداشتن تطبیق در رابط). */
    matchedBankLines(bankAccountId: number, asOfIso = '9999-12-31') {
      this.requirePerm('bank', 'view');
      const m = this.moneyLine(bankAccountId);
      return this.all(`SELECT s.id sid, s.date_iso sdate, s.description sdesc, s.amount_rials amount, s.ref,
          je.date_iso ldate, COALESCE(jl.description, je.description) ldesc, en.number, mt.auto
        FROM bank_recon_matches mt
        JOIN bank_statement_lines s ON s.id=mt.statement_line_id
        JOIN journal_lines jl ON jl.id=mt.journal_line_id
        JOIN journal_entries je ON je.id=jl.entry_id
        LEFT JOIN entry_numbers en ON en.entry_id=je.id
        WHERE s.bank_account_id=? AND s.date_iso<=? AND jl.account_code=? AND jl.tafzili_type='bank' AND jl.tafzili_id=?
        ORDER BY s.date_iso, s.id`, bankAccountId, asOfIso, m.account, bankAccountId)
        .map((r: any) => ({ statementLineId: r.sid, statementDateIso: r.sdate, statementDescription: r.sdesc,
          amountRials: Number(r.amount), ref: r.ref, ledgerDateIso: r.ldate, ledgerDescription: r.ldesc,
          entryNumber: r.number ?? null, auto: !!r.auto }));
    }
    unmatchBankLine(statementLineId: number) {
      this.requirePerm('bank', 'edit');
      this.db.prepare('DELETE FROM bank_recon_matches WHERE statement_line_id=?').run(statementLineId);
    }
    /** ثبت کارمزد یا سود بانکی از ردیف بانکی که در دفتر نیست، و تطبیق خودکار آن. */
    recordFromStatement(statementLineId: number, input: { accountCode?: string; description?: string } = {}) {
      this.requirePerm('bank', 'create');
      const s = this.one('SELECT * FROM bank_statement_lines WHERE id=?', statementLineId);
      if (!s) throw new Error('ردیف صورت‌حساب پیدا نشد');
      if (this.one('SELECT 1 FROM bank_recon_matches WHERE statement_line_id=?', statementLineId)) throw new Error('این ردیف قبلاً تطبیق شده است');
      const amt = Number(s.amount_rials);
      const counter = input.accountCode ?? this.acc(amt < 0 ? 'bank_fee' : 'bank_interest');
      const acc = this.one('SELECT level, active FROM accounts WHERE code=?', counter);
      if (!acc || Number(acc.level) !== 3 || !acc.active) throw new Error('حساب طرف مقابل باید معین فعال باشد');
      if (this.one("SELECT 1 FROM account_defaults WHERE account_code=? AND locked=1", counter)) throw new Error('حساب کنترلی را از اینجا نمی‌شود زد');
      const desc = input.description?.trim() || s.description || (amt < 0 ? 'کارمزد بانکی' : 'سود بانکی');
      const money = this.moneyLine(s.bank_account_id);
      return this.tx(() => {
        const lines: JLine[] = amt < 0
          ? [{ account: counter, debit: -amt, description: desc }, { ...money, credit: -amt, description: desc }]
          : [{ ...money, debit: amt, description: desc }, { account: counter, credit: amt, description: desc }];
        const id = this.postSimpleDoc('bank_adjustment', s.date_iso, desc, lines);
        const jl = this.one(`SELECT jl.id FROM journal_lines jl JOIN journal_entries je ON je.id=jl.entry_id
          WHERE je.document_id=? AND jl.account_code=? AND jl.tafzili_type='bank' AND jl.tafzili_id=?`, id, money.account, s.bank_account_id);
        this.db.prepare('INSERT INTO bank_recon_matches(statement_line_id,journal_line_id,auto,matched_by) VALUES (?,?,0,?)').run(statementLineId, jl.id, this.actor());
        return id;
      });
    }
    /** گزارش مغایرت در یک تاریخ. */
    bankReconciliation(bankAccountId: number, asOfIso?: string) {
      this.requirePerm('bank', 'view');
      const asOf = asOfIso ?? new Date().toISOString().slice(0, 10);
      const m = this.moneyLine(bankAccountId);
      const ledger = Number(this.one(`SELECT COALESCE(SUM(jl.debit_rials-jl.credit_rials),0) b FROM journal_lines jl
        JOIN journal_entries je ON je.id=jl.entry_id LEFT JOIN documents d ON d.id=je.document_id
        WHERE jl.account_code=? AND jl.tafzili_type='bank' AND jl.tafzili_id=? AND je.date_iso<=?
          AND COALESCE(d.doc_type,'') NOT IN ${CLOSING_OR_OPENING}`, m.account, bankAccountId, asOf).b);
      const opening = Number(this.one('SELECT statement_opening_rials o FROM bank_accounts WHERE id=?', bankAccountId).o ?? 0);
      const statement = opening + Number(this.one('SELECT COALESCE(SUM(amount_rials),0) s FROM bank_statement_lines WHERE bank_account_id=? AND date_iso<=?', bankAccountId, asOf).s);
      const outstanding = this.unmatchedLedgerLines(bankAccountId, asOf);
      const unrecorded = this.unmatchedStatementLines(bankAccountId, asOf);
      const outSum = outstanding.reduce((s: number, x: any) => s + x.amountRials, 0);
      const unSum = unrecorded.reduce((s: number, x: any) => s + x.amountRials, 0);
      const adjustedLedger = ledger - outSum + unSum;
      const matchedCount = Number(this.one(`SELECT COUNT(*) n FROM bank_recon_matches m JOIN bank_statement_lines s ON s.id=m.statement_line_id
        WHERE s.bank_account_id=? AND s.date_iso<=?`, bankAccountId, asOf).n);
      return { bankAccountId, asOfIso: asOf, ledgerBalance: ledger, statementOpening: opening, statementBalance: statement,
        outstandingLedger: outstanding, outstandingLedgerTotal: outSum, unrecordedStatement: unrecorded, unrecordedStatementTotal: unSum,
        adjustedLedger, difference: statement - adjustedLedger, reconciled: statement === adjustedLedger,
        matchedCount };
    }

    // ---------- صورت جریان وجوه نقد (مستقیم) ----------
    cashFlowBucket(code: string, line: string | null): { activity: 'operating' | 'investing' | 'financing'; key: string; label: string } {
      const role = (r: string) => { try { return this.acc(r); } catch { return null; } };
      const is = (...roles: string[]) => roles.some(r => role(r) === code);
      if (is('receivable', 'cheques_receivable', 'customer_prepayment', 'gateway_receivable', 'sales', 'sales_returns', 'shipping_income', 'settlement_offset'))
        return { activity: 'operating', key: 'customers', label: 'دریافت از مشتریان' };
      if (is('payable', 'cheques_payable', 'inventory', 'cogs', 'inventory_adjustment', 'inventory_shortage'))
        return { activity: 'operating', key: 'suppliers', label: 'پرداخت به تأمین‌کنندگان' };
      if (is('vat_input', 'vat_output', 'vat_settlement')) return { activity: 'operating', key: 'taxes', label: 'مالیات' };
      if (line === 'noncurrent_assets') return { activity: 'investing', key: 'fixed_assets', label: 'خرید و فروش دارایی ثابت' };
      if (line === 'equity') return { activity: 'financing', key: 'owners', label: 'آورده و برداشت صاحبان' };
      if (line === 'longterm_liabilities' || code === '2080') return { activity: 'financing', key: 'loans', label: 'دریافت و بازپرداخت وام' };
      if (line === 'financial') return { activity: 'operating', key: 'interest', label: 'سود و کارمزد پرداختی' };
      if (line === 'opex') return { activity: 'operating', key: 'expenses', label: 'پرداخت هزینه‌ها' };
      if (line === 'other_income') return { activity: 'operating', key: 'other_income', label: 'سایر دریافت‌ها' };
      return { activity: 'operating', key: 'other', label: 'سایر عملیاتی' };
    }
    cashFlowStatement(opts: { fromIso?: string; toIso?: string } = {}) {
      this.requirePerm('accounting', 'view');
      this.requireSensitive('view_profit_loss');
      const from = opts.fromIso || '0000-01-01', to = opts.toIso || '9999-12-31';
      const cashCodes = [this.acc('cash'), this.acc('bank')];
      const inCash = `(${cashCodes.map(c => `'${c}'`).join(',')})`;
      // سندهای اختتامیه و افتتاحیه همدیگر را خنثی می‌کنند و در هیچ‌کدام از سه عدد نمی‌آیند.
      const cashAt = (cond: string, ...args: string[]) => Number(this.one(`SELECT COALESCE(SUM(jl.debit_rials-jl.credit_rials),0) b FROM journal_lines jl
        JOIN journal_entries je ON je.id=jl.entry_id LEFT JOIN documents d ON d.id=je.document_id
        WHERE jl.account_code IN ${inCash} AND ${cond} AND COALESCE(d.doc_type,'') NOT IN ${CLOSING_OR_OPENING}`, ...args).b);
      const opening = cashAt('je.date_iso < ?', from);
      // ردیف‌های غیرنقدِ سندهایی که ردیف نقد دارند، به تفکیک حساب
      const rows = this.all(`SELECT jl.account_code code, a.statement_line line, SUM(jl.debit_rials-jl.credit_rials) bal
        FROM journal_lines jl JOIN journal_entries je ON je.id=jl.entry_id JOIN accounts a ON a.code=jl.account_code
        LEFT JOIN documents d ON d.id=je.document_id
        WHERE je.date_iso BETWEEN ? AND ? AND jl.account_code NOT IN ${inCash}
          AND COALESCE(d.doc_type,'') NOT IN ${CLOSING_OR_OPENING}
          AND je.id IN (SELECT entry_id FROM journal_lines WHERE account_code IN ${inCash})
        GROUP BY jl.account_code`, from, to);
      const sections: Record<string, { title: string; rows: Map<string, { key: string; label: string; amount: number }>; total: number }> = {
        operating: { title: 'فعالیت‌های عملیاتی', rows: new Map(), total: 0 },
        investing: { title: 'فعالیت‌های سرمایه‌گذاری', rows: new Map(), total: 0 },
        financing: { title: 'فعالیت‌های تأمین مالی', rows: new Map(), total: 0 },
      };
      for (const r of rows) {
        const b = this.cashFlowBucket(r.code, r.line);
        const effect = -Number(r.bal); // اثر نقدی = قرینهٔ گردش طرف غیرنقد
        const sec = sections[b.activity];
        const row = sec.rows.get(b.key) ?? { key: b.key, label: b.label, amount: 0 };
        row.amount += effect; sec.rows.set(b.key, row); sec.total += effect;
      }
      const net = Object.values(sections).reduce((s, x) => s + x.total, 0);
      const closing = cashAt('je.date_iso <= ?', to);
      const out = (k: string) => ({ title: sections[k].title, total: sections[k].total,
        rows: [...sections[k].rows.values()].filter(r => r.amount !== 0).sort((a, b) => Math.abs(b.amount) - Math.abs(a.amount)) });
      return { fromIso: from, toIso: to, openingCash: opening, operating: out('operating'), investing: out('investing'), financing: out('financing'),
        netChange: net, closingCash: closing, balanced: opening + net === closing };
    }
  };
}
