import { today, ServiceCore, type JLine } from './core';
import { STATEMENT_LINES, guessExpenseAccount, levelOfCode, parentCodeOf, type AccountNature, type TafziliType } from '../chartOfAccounts';

/* دفتر حسابداری استاندارد (مرحلهٔ ۱): سرفصل چهارسطحی، حساب‌های پیش‌فرض، دسته‌های هزینه،
 * تفصیلی اشخاص، سند حسابداری دستی (یادداشت ← موقت ← دائم) و تراز در هر سطح.
 * سند دستی در جدول documents با doc_type='voucher' است تا قفل دفتر دیتابیس و مسیر برگشت
 * دقیقاً همان قواعد بقیهٔ اسناد را داشته باشد:
 *   یادداشت = draft (بیرون از دفتر، قابل ویرایش)
 *   موقت    = posted (در دفتر، غیرقابل ویرایش، اصلاح فقط با سند برگشتی)
 *   دائم    = permanent (هیچ تغییر و برگشتی ندارد)
 */

export interface VoucherLineInput {
  accountCode: string; tafziliType?: TafziliType | null; tafziliId?: number | null;
  description?: string | null; debitRials?: number; creditRials?: number;
}
export interface VoucherInput { dateIso?: string; description: string; lines: VoucherLineInput[]; }

const STATUS_FA: Record<string, string> = { draft: 'یادداشت', posted: 'موقت', permanent: 'دائم', reversed: 'برگشت‌خورده', void: 'باطل' };
const TAFZILI_TABLE: Record<TafziliType, string> = { customer: 'customers', supplier: 'suppliers', bank: 'bank_accounts', person: 'tafzili_persons' };
const isPosInt = (n: unknown) => Number.isSafeInteger(n) && (n as number) > 0;

export function LedgerMixin(Base: typeof ServiceCore): any {
  return class extends Base {
    [key: string]: any;

    // ---------- سرفصل حساب‌ها ----------
    /** فهرست تخت همهٔ حساب‌ها با سطح و والد؛ رابط از روی parentCode درخت می‌سازد. */
    listAccounts(includeInactive = true) {
      this.requirePerm('accounting', 'view');
      return this.all(`SELECT a.code, a.name, a.level, a.parent_code, a.nature, a.statement, a.statement_line, a.kind, a.tafzili_type, a.active, a.is_system,
          (SELECT COUNT(*) FROM journal_lines jl WHERE jl.account_code=a.code) postings,
          (SELECT COUNT(*) FROM accounts c WHERE c.parent_code=a.code) children
        FROM accounts a ${includeInactive ? '' : 'WHERE a.active=1'} ORDER BY a.code`)
        .map((r: any) => ({ code: r.code, name: r.name, level: Number(r.level), parentCode: r.parent_code, nature: r.nature,
          statement: r.statement, statementLine: r.statement_line ?? null, kind: r.kind, tafziliType: r.tafzili_type ?? null, active: !!r.active, isSystem: !!r.is_system,
          hasPostings: Number(r.postings) > 0, childCount: Number(r.children) }));
    }
    getAccount(code: string) {
      const a = this.one('SELECT * FROM accounts WHERE code=?', String(code));
      if (!a) throw new Error(`حساب ${code} وجود ندارد`);
      return a;
    }
    /** کد بعدی آزاد زیر یک والد: کل = والد + یک رقم، معین = والد + دو رقم (اول ۱۰، ۲۰، ... بعد بقیه). */
    nextAccountCode(parentCode: string): string {
      const parent = this.getAccount(parentCode);
      const lvl = Number(parent.level);
      if (lvl === 1) {
        for (let d = 0; d <= 9; d++) { const c = parentCode + d; if (!this.one('SELECT 1 FROM accounts WHERE code=?', c)) return c; }
      } else if (lvl === 2) {
        const order = [...Array.from({ length: 9 }, (_, i) => (i + 1) * 10), ...Array.from({ length: 99 }, (_, i) => i + 1)];
        for (const n of order) { const c = parentCode + String(n).padStart(2, '0'); if (!this.one('SELECT 1 FROM accounts WHERE code=?', c)) return c; }
      } else throw new Error('زیر حساب معین حساب تازه ساخته نمی‌شود؛ برای جزئیات از تفصیلی استفاده کنید');
      throw new Error('ظرفیت کد زیر این حساب پر است');
    }
    createAccount(input: { parentCode: string; name: string; code?: string; nature?: AccountNature; tafziliType?: TafziliType | null }) {
      this.requirePerm('accounting', 'edit');
      const name = String(input.name ?? '').trim();
      if (!name) throw new Error('نام حساب لازم است');
      const parent = this.getAccount(input.parentCode);
      if (Number(parent.level) >= 3) throw new Error('زیر حساب معین حساب تازه ساخته نمی‌شود');
      const code = input.code?.trim() || this.nextAccountCode(parent.code);
      if (!/^\d+$/.test(code)) throw new Error('کد حساب فقط رقم است');
      const level = levelOfCode(code);
      if (level !== Number(parent.level) + 1 || parentCodeOf(code) !== parent.code)
        throw new Error(`کد ${code} با جایگاه زیر ${parent.code} نمی‌خواند (کل ۲ رقم، معین ۴ رقم و با کد والد شروع شود)`);
      if (this.one('SELECT 1 FROM accounts WHERE code=?', code)) throw new Error(`کد ${code} تکراری است`);
      const nature = input.nature ?? parent.nature;
      if (!['debit', 'credit', 'both'].includes(nature)) throw new Error('ماهیت حساب نامعتبر است');
      const tafzili = level === 3 ? (input.tafziliType ?? null) : null;
      if (tafzili && !TAFZILI_TABLE[tafzili as TafziliType]) throw new Error('نوع تفصیلی نامعتبر است');
      this.tx(() => {
        this.run(`INSERT INTO accounts(code,name,kind,tafzili_type,level,parent_code,nature,statement,active,is_system,sort_order,statement_line)
          VALUES (?,?,?,?,?,?,?,?,1,0,1000,?)`, code, name, parent.kind, tafzili, level, parent.code, nature, parent.statement, parent.statement_line ?? null);
        this.audit(this.actor(), 'create', 'account', null, 'code', null, `${code} ${name}`);
      });
      return this.listAccounts().find((a: any) => a.code === code);
    }
    updateAccount(code: string, input: { name?: string; nature?: AccountNature; tafziliType?: TafziliType | null; active?: boolean; statementLine?: string }) {
      this.requirePerm('accounting', 'edit');
      const a = this.getAccount(code);
      const postings = Number(this.one('SELECT COUNT(*) n FROM journal_lines WHERE account_code=?', code).n);
      this.tx(() => {
        if (input.name !== undefined) {
          const name = String(input.name).trim();
          if (!name) throw new Error('نام حساب لازم است');
          this.db.prepare('UPDATE accounts SET name=? WHERE code=?').run(name, code);
          this.audit(this.actor(), 'update', 'account', null, `${code}.name`, a.name, name);
        }
        if (input.nature !== undefined && input.nature !== a.nature) {
          if (!['debit', 'credit', 'both'].includes(input.nature)) throw new Error('ماهیت حساب نامعتبر است');
          this.db.prepare('UPDATE accounts SET nature=? WHERE code=?').run(input.nature, code);
          this.audit(this.actor(), 'update', 'account', null, `${code}.nature`, a.nature, input.nature);
        }
        if (input.tafziliType !== undefined && (input.tafziliType ?? null) !== (a.tafzili_type ?? null)) {
          if (postings > 0) throw new Error('تفصیلی حسابی که گردش دارد عوض نمی‌شود');
          if (Number(a.level) !== 3) throw new Error('تفصیلی فقط برای حساب معین است');
          this.db.prepare('UPDATE accounts SET tafzili_type=? WHERE code=?').run(input.tafziliType ?? null, code);
          this.audit(this.actor(), 'update', 'account', null, `${code}.tafzili_type`, a.tafzili_type, input.tafziliType ?? null);
        }
        if (input.statementLine !== undefined && input.statementLine !== a.statement_line) {
          const line = STATEMENT_LINES[input.statementLine];
          if (!line) throw new Error('خط صورت مالی نامعتبر است');
          if (line.statement !== a.statement) throw new Error('حساب ترازنامه‌ای فقط به خط ترازنامه و حساب سود و زیانی فقط به خط سود و زیان می‌رود');
          this.db.prepare('UPDATE accounts SET statement_line=? WHERE code=?').run(input.statementLine, code);
          this.audit(this.actor(), 'update', 'account', null, `${code}.statement_line`, a.statement_line, input.statementLine);
        }
        if (input.active !== undefined && !!input.active !== !!a.active) {
          if (!input.active) {
            if (this.one('SELECT 1 FROM account_defaults WHERE account_code=?', code)) throw new Error('این حساب حساب پیش‌فرض یکی از عملیات است و غیرفعال نمی‌شود');
            if (this.one('SELECT 1 FROM expense_categories WHERE account_code=? AND active=1', code)) throw new Error('یک دستهٔ هزینهٔ فعال به این حساب وصل است');
            if (this.one('SELECT 1 FROM accounts WHERE parent_code=? AND active=1', code)) throw new Error('اول زیرحساب‌های فعال را غیرفعال کنید');
          }
          this.db.prepare('UPDATE accounts SET active=? WHERE code=?').run(input.active ? 1 : 0, code);
          this.audit(this.actor(), 'update', 'account', null, `${code}.active`, String(a.active), input.active ? '1' : '0');
        }
      });
      return this.listAccounts().find((x: any) => x.code === code);
    }
    deleteAccount(code: string): void {
      this.requirePerm('accounting', 'edit');
      const a = this.getAccount(code);
      if (a.is_system) throw new Error('حساب سیستمی حذف نمی‌شود؛ می‌توانید نامش را عوض کنید');
      if (this.one('SELECT 1 FROM journal_lines WHERE account_code=? LIMIT 1', code)) throw new Error('حساب گردش‌دار حذف نمی‌شود؛ غیرفعالش کنید');
      if (this.one('SELECT 1 FROM accounts WHERE parent_code=? LIMIT 1', code)) throw new Error('حسابی که زیرحساب دارد حذف نمی‌شود');
      if (this.one('SELECT 1 FROM account_defaults WHERE account_code=?', code)) throw new Error('حساب پیش‌فرض حذف نمی‌شود');
      if (this.one('SELECT 1 FROM expense_categories WHERE account_code=?', code)) throw new Error('یک دستهٔ هزینه به این حساب وصل است');
      this.tx(() => {
        this.db.prepare('DELETE FROM accounts WHERE code=?').run(code);
        this.audit(this.actor(), 'delete', 'account', null, 'code', `${code} ${a.name}`, null);
      });
    }
    /** حساب قابل ثبت: معین، فعال. */
    postableAccount(code: string) {
      const a = this.one('SELECT * FROM accounts WHERE code=?', String(code));
      if (!a) throw new Error(`حساب ${code} وجود ندارد`);
      if (Number(a.level) !== 3) throw new Error(`حساب ${code} «${a.name}» معین نیست؛ سند فقط به معین زده می‌شود`);
      if (!a.active) throw new Error(`حساب ${code} «${a.name}» غیرفعال است`);
      return a;
    }

    // ---------- حساب‌های پیش‌فرض ----------
    getAccountDefaults() {
      this.requirePerm('accounting', 'view');
      return this.all(`SELECT d.role, d.account_code, d.locked, a.name account_name FROM account_defaults d
        LEFT JOIN accounts a ON a.code=d.account_code ORDER BY d.locked DESC, d.role`)
        .map((r: any) => ({ role: r.role, accountCode: r.account_code, accountName: r.account_name, locked: !!r.locked }));
    }
    /** فقط روی سندهای آینده اثر دارد. حساب‌های کنترلی (صندوق، بانک، دریافتنی، پرداختنی، چک، موجودی، مالیات...) قفل‌اند. */
    setAccountDefault(role: string, accountCode: string) {
      this.requireManager('change_settings');
      const d = this.one('SELECT * FROM account_defaults WHERE role=?', role);
      if (!d) throw new Error('نقش حساب پیش‌فرض نامعتبر است');
      if (d.locked) throw new Error('این حساب کنترلی است و مانده‌ها و گزارش‌ها به آن تکیه دارند؛ عوض نمی‌شود');
      this.postableAccount(accountCode);
      this.tx(() => {
        this.db.prepare("UPDATE account_defaults SET account_code=?, updated_at=datetime('now'), updated_by=? WHERE role=?").run(accountCode, this.actor(), role);
        this.audit(this.actor(), 'update', 'account_default', null, role, d.account_code, accountCode);
      });
      return this.getAccountDefaults();
    }

    // ---------- دسته‌های هزینه ----------
    listExpenseCategories(includeInactive = false) {
      return this.all(`SELECT c.id, c.name, c.account_code, c.active, a.name account_name FROM expense_categories c
        LEFT JOIN accounts a ON a.code=c.account_code ${includeInactive ? '' : 'WHERE c.active=1'} ORDER BY c.sort_order, c.name`)
        .map((r: any) => ({ id: r.id, name: r.name, accountCode: r.account_code, accountName: r.account_name, active: !!r.active }));
    }
    expenseAccountOk(code: string) {
      const a = this.postableAccount(code);
      if (a.statement !== 'pnl') throw new Error('حساب دستهٔ هزینه باید از حساب‌های سود و زیانی (هزینه) باشد');
      return a;
    }
    createExpenseCategory(input: { name: string; accountCode: string }) {
      this.requirePerm('accounting', 'edit');
      const name = String(input.name ?? '').trim();
      if (!name) throw new Error('نام دسته لازم است');
      this.expenseAccountOk(input.accountCode);
      if (this.one('SELECT 1 FROM expense_categories WHERE name=?', name)) throw new Error('این دسته قبلاً تعریف شده است');
      const id = this.tx(() => {
        const id = this.run('INSERT INTO expense_categories(name,account_code,sort_order) VALUES (?,?,600)', name, input.accountCode);
        this.audit(this.actor(), 'create', 'expense_category', id, 'account_code', null, input.accountCode);
        return id;
      });
      return this.listExpenseCategories(true).find((c: any) => c.id === id);
    }
    updateExpenseCategory(id: number, input: { name?: string; accountCode?: string; active?: boolean }) {
      this.requirePerm('accounting', 'edit');
      const c = this.one('SELECT * FROM expense_categories WHERE id=?', id);
      if (!c) throw new Error('دستهٔ هزینه پیدا نشد');
      this.tx(() => {
        if (input.name !== undefined) {
          const name = String(input.name).trim();
          if (!name) throw new Error('نام دسته لازم است');
          this.db.prepare('UPDATE expense_categories SET name=? WHERE id=?').run(name, id);
        }
        if (input.accountCode !== undefined && input.accountCode !== c.account_code) {
          this.expenseAccountOk(input.accountCode);
          this.db.prepare('UPDATE expense_categories SET account_code=? WHERE id=?').run(input.accountCode, id);
          this.audit(this.actor(), 'update', 'expense_category', id, 'account_code', c.account_code, input.accountCode);
        }
        if (input.active !== undefined) this.db.prepare('UPDATE expense_categories SET active=? WHERE id=?').run(input.active ? 1 : 0, id);
      });
      return this.listExpenseCategories(true).find((x: any) => x.id === id);
    }
    /** دستهٔ هزینهٔ ثبت: با شناسه، یا با نام متنی (دستهٔ تازه با حدس حساب از روی نام ساخته می‌شود). */
    resolveExpenseCategory(id?: number, name?: string): { id: number; name: string; account_code: string } {
      if (id) {
        const c = this.one('SELECT * FROM expense_categories WHERE id=? AND active=1', id);
        if (!c) throw new Error('دستهٔ هزینه پیدا نشد یا غیرفعال است');
        this.postableAccount(c.account_code);
        return c;
      }
      const n = String(name ?? '').trim() || 'سایر';
      let c = this.one('SELECT * FROM expense_categories WHERE name=?', n);
      if (!c) {
        const guess = guessExpenseAccount(n);
        const code = guess === '6010' ? this.acc('expense_other') : guess;
        this.run('INSERT INTO expense_categories(name,account_code,sort_order) VALUES (?,?,700)', n, code);
        c = this.one('SELECT * FROM expense_categories WHERE name=?', n);
      }
      this.postableAccount(c.account_code);
      return c;
    }

    // ---------- تفصیلی اشخاص (کارمند، صاحب سهم، سایر) ----------
    listTafziliPersons(includeInactive = false) {
      return this.all(`SELECT * FROM tafzili_persons ${includeInactive ? '' : 'WHERE active=1'} ORDER BY name`);
    }
    createTafziliPerson(input: { name: string; kind?: 'employee' | 'owner' | 'other'; nationalId?: string; phone?: string }) {
      this.requirePerm('accounting', 'edit');
      const name = String(input.name ?? '').trim();
      if (!name) throw new Error('نام لازم است');
      const kind = input.kind ?? 'other';
      if (!['employee', 'owner', 'other'].includes(kind)) throw new Error('نوع شخص نامعتبر است');
      return this.tx(() => {
        const id = this.run('INSERT INTO tafzili_persons(name,kind,national_id,phone) VALUES (?,?,?,?)', name, kind, input.nationalId ?? null, input.phone ?? null);
        this.audit(this.actor(), 'create', 'tafzili_person', id, 'name', null, name);
        return id;
      });
    }
    updateTafziliPerson(id: number, input: { name?: string; kind?: 'employee' | 'owner' | 'other'; nationalId?: string; phone?: string; active?: boolean }) {
      this.requirePerm('accounting', 'edit');
      const p = this.one('SELECT * FROM tafzili_persons WHERE id=?', id);
      if (!p) throw new Error('شخص پیدا نشد');
      this.db.prepare('UPDATE tafzili_persons SET name=?, kind=?, national_id=?, phone=?, active=? WHERE id=?').run(
        input.name?.trim() || p.name, input.kind ?? p.kind, input.nationalId ?? p.national_id, input.phone ?? p.phone,
        input.active === undefined ? p.active : (input.active ? 1 : 0), id);
      this.audit(this.actor(), 'update', 'tafzili_person', id, 'row', null, null);
      return this.one('SELECT * FROM tafzili_persons WHERE id=?', id);
    }

    // ---------- سند حسابداری دستی ----------
    normalizeVoucherLines(lines: VoucherLineInput[]): VoucherLineInput[] {
      if (!Array.isArray(lines)) throw new Error('ردیف‌های سند نامعتبر است');
      return lines.map(l => ({
        accountCode: String(l.accountCode ?? '').trim(), tafziliType: (l.tafziliType ?? null) as any,
        tafziliId: l.tafziliId == null ? null : Number(l.tafziliId), description: l.description?.toString().trim() || null,
        debitRials: Number(l.debitRials ?? 0), creditRials: Number(l.creditRials ?? 0),
      }));
    }
    /** اعتبارسنجی کامل لحظهٔ «موقت» کردن. */
    validateVoucher(input: VoucherInput): { lines: JLine[]; total: number } {
      const lines = this.normalizeVoucherLines(input.lines);
      if (!String(input.description ?? '').trim()) throw new Error('شرح سند لازم است');
      if (lines.length < 2) throw new Error('سند دست‌کم دو ردیف لازم دارد');
      const inventory = this.acc('inventory');
      const out: JLine[] = [];
      lines.forEach((l, i) => {
        const row = `ردیف ${i + 1}: `;
        const d = l.debitRials ?? 0, c = l.creditRials ?? 0;
        if (!Number.isSafeInteger(d) || !Number.isSafeInteger(c) || d < 0 || c < 0) throw new Error(row + 'مبلغ باید عدد صحیح ریالی و نامنفی باشد');
        if ((d > 0) === (c > 0)) throw new Error(row + 'هر ردیف یا بدهکار است یا بستانکار، نه هر دو و نه هیچ‌کدام');
        let a;
        try { a = this.postableAccount(l.accountCode); } catch (e: any) { throw new Error(row + e.message); }
        if (a.code === inventory) throw new Error(row + 'به حساب موجودی کالا سند دستی زده نمی‌شود؛ از انبارگردانی یا تعدیل انبار استفاده کنید تا حساب و انبار یکی بمانند');
        const need = a.tafzili_type ?? null;
        if (need) {
          if (l.tafziliType !== need || !isPosInt(l.tafziliId)) throw new Error(row + `حساب «${a.name}» تفصیلی «${need}» لازم دارد`);
          if (!this.one(`SELECT 1 FROM ${TAFZILI_TABLE[need as TafziliType]} WHERE id=?`, l.tafziliId)) throw new Error(row + 'تفصیلی انتخاب‌شده وجود ندارد');
        } else if (l.tafziliType || l.tafziliId) throw new Error(row + `حساب «${a.name}» تفصیلی ندارد`);
        out.push({ account: a.code, tafziliType: need, tafziliId: need ? l.tafziliId : null, debit: d, credit: c, description: l.description });
      });
      const td = out.reduce((s, l) => s + (l.debit ?? 0), 0), tc = out.reduce((s, l) => s + (l.credit ?? 0), 0);
      if (td !== tc) throw new Error(`سند تراز نیست: جمع بدهکار ${td} و جمع بستانکار ${tc}`);
      return { lines: out, total: td };
    }
    voucherDraftTotal(input: VoucherInput): number {
      return this.normalizeVoucherLines(input.lines ?? []).reduce((s, l) => s + (Number.isSafeInteger(l.debitRials) && (l.debitRials ?? 0) > 0 ? l.debitRials! : 0), 0);
    }
    createVoucherDraft(input: VoucherInput): number {
      this.requirePerm('journal_docs', 'create');
      const date = input.dateIso ?? today();
      const payload = { description: String(input.description ?? '').trim(), lines: this.normalizeVoucherLines(input.lines ?? []) };
      return this.tx(() => {
        const id = this.run(`INSERT INTO documents(doc_type,doc_number,date_iso,status,total_rials,payload_json,note,created_by)
          VALUES ('voucher',?,?,'draft',?,?,?,?)`, this.nextNumber('voucher'), date, this.voucherDraftTotal(input), JSON.stringify(payload), payload.description, this.actor());
        this.audit(this.actor(), 'create', 'document', id, 'status', null, 'draft');
        return id;
      });
    }
    voucherDoc(id: number) {
      const d = this.one('SELECT * FROM documents WHERE id=?', id);
      if (!d || !String(d.doc_type).startsWith('voucher')) throw new Error('سند حسابداری پیدا نشد');
      return d;
    }
    updateVoucherDraft(id: number, input: VoucherInput): number {
      this.requirePerm('journal_docs', 'edit');
      const d = this.voucherDoc(id);
      if (d.status !== 'draft') throw new Error('فقط سند یادداشت ویرایش می‌شود؛ سند موقت را با سند برگشتی اصلاح کنید');
      const payload = { description: String(input.description ?? '').trim(), lines: this.normalizeVoucherLines(input.lines ?? []) };
      this.tx(() => {
        this.db.prepare('UPDATE documents SET date_iso=?, total_rials=?, payload_json=?, note=? WHERE id=?')
          .run(input.dateIso ?? d.date_iso, this.voucherDraftTotal(input), JSON.stringify(payload), payload.description, id);
        this.audit(this.actor(), 'update', 'document', id, 'payload_json', d.payload_json, JSON.stringify(payload));
      });
      return id;
    }
    deleteVoucherDraft(id: number): void {
      this.requirePerm('journal_docs', 'delete_draft');
      const d = this.voucherDoc(id);
      if (d.status !== 'draft') throw new Error('فقط سند یادداشت حذف می‌شود');
      this.tx(() => {
        this.db.prepare('DELETE FROM documents WHERE id=?').run(id);
        this.audit(this.actor(), 'delete', 'document', id, 'status', 'draft', null);
      });
    }
    /** یادداشت ← موقت: اعتبارسنجی کامل و ثبت در دفتر. */
    postVoucher(id: number): number {
      this.requirePerm('journal_docs', 'finalize');
      const d = this.voucherDoc(id);
      if (d.status !== 'draft') throw new Error('این سند یادداشت نیست');
      this.checkDocDate(d.date_iso);
      this.ensureFiscalYearFor(d.date_iso);
      const payload = JSON.parse(d.payload_json ?? '{}');
      const { lines, total } = this.validateVoucher({ dateIso: d.date_iso, description: payload.description ?? d.note, lines: payload.lines ?? [] });
      return this.tx(() => {
        this.db.prepare("UPDATE documents SET status='posted', total_rials=?, finalized_at=?, finalized_by=? WHERE id=? AND status='draft'")
          .run(total, new Date().toISOString(), this.actor(), id);
        this.journal(id, d.date_iso, String(payload.description ?? d.note ?? 'سند حسابداری'), lines);
        this.audit(this.actor(), 'finalize', 'document', id, 'status', 'draft', 'posted');
        return id;
      });
    }
    /** ساخت و ثبت موقت در یک قدم (برای سندهای ساده). */
    postVoucherDirect(input: VoucherInput): number {
      this.validateVoucher(input);
      const id = this.createVoucherDraft(input);
      return this.postVoucher(id);
    }
    /** موقت ← دائم: بعد از این نه ویرایش، نه برگشت. */
    makeVoucherPermanent(id: number): void {
      this.requirePerm('journal_docs', 'approve');
      const d = this.voucherDoc(id);
      if (d.status !== 'posted') throw new Error(`فقط سند موقت دائم می‌شود (وضعیت فعلی: ${STATUS_FA[d.status] ?? d.status})`);
      this.tx(() => {
        this.db.prepare("UPDATE documents SET status='permanent' WHERE id=? AND status='posted'").run(id);
        this.audit(this.actor(), 'approve', 'document', id, 'status', 'posted', 'permanent');
      });
    }
    /** دائم کردن گروهی همهٔ سندهای دستی موقت تا یک تاریخ (شامل همان روز). */
    makeVouchersPermanentUntil(dateIso: string): number {
      this.requirePerm('journal_docs', 'approve');
      if (!/^\d{4}-\d{2}-\d{2}$/.test(String(dateIso))) throw new Error('تاریخ نامعتبر است');
      const ids = this.all("SELECT id FROM documents WHERE doc_type IN ('voucher','voucher_reversal') AND status='posted' AND date_iso<=? ORDER BY id", dateIso).map((r: any) => r.id);
      this.tx(() => {
        for (const id of ids) {
          this.db.prepare("UPDATE documents SET status='permanent' WHERE id=? AND status='posted'").run(id);
          this.audit(this.actor(), 'approve', 'document', id, 'status', 'posted', 'permanent');
        }
      });
      return ids.length;
    }
    reverseVoucher(id: number, reason?: string, dateIso?: string): number {
      const d = this.voucherDoc(id);
      if (d.doc_type !== 'voucher') throw new Error('سند برگشتی دوباره برگشت نمی‌خورد');
      if (d.status === 'permanent') throw new Error('سند دائم برگشت نمی‌خورد؛ اصلاح فقط با سند دستی تازه');
      if (d.status !== 'posted') throw new Error('فقط سند موقت برگشت می‌خورد');
      return this.reverseDocument(id, reason, dateIso);
    }
    getVoucher(id: number) {
      this.requirePerm('journal_docs', 'view');
      const d = this.voucherDoc(id);
      const payload = JSON.parse(d.payload_json ?? '{}');
      const lines = d.status === 'draft'
        ? (payload.lines ?? []).map((l: any) => ({ ...l, accountName: this.one('SELECT name FROM accounts WHERE code=?', l.accountCode)?.name ?? null }))
        : this.all(`SELECT jl.account_code, a.name account_name, jl.tafzili_type, jl.tafzili_id, jl.description, jl.debit_rials, jl.credit_rials
            FROM journal_lines jl JOIN journal_entries je ON je.id=jl.entry_id LEFT JOIN accounts a ON a.code=jl.account_code
            WHERE je.document_id=? ORDER BY jl.id`, id)
            .map((r: any) => ({ accountCode: r.account_code, accountName: r.account_name, tafziliType: r.tafzili_type, tafziliId: r.tafzili_id,
              description: r.description, debitRials: Number(r.debit_rials), creditRials: Number(r.credit_rials) }));
      return { id: d.id, docType: d.doc_type, number: d.doc_number, dateIso: d.date_iso, status: d.status, statusFa: STATUS_FA[d.status] ?? d.status,
        description: payload.description ?? d.note ?? '', totalRials: Number(d.total_rials), reversalOf: d.reversal_of, reversedBy: d.reversed_by,
        entryNumber: this.one('SELECT en.number FROM entry_numbers en JOIN journal_entries je ON je.id=en.entry_id WHERE je.document_id=? ORDER BY je.id LIMIT 1', id)?.number ?? null,
        lines };
    }
    listVouchers(filter: { status?: string; fromIso?: string; toIso?: string } = {}) {
      this.requirePerm('journal_docs', 'view');
      return this.all(`SELECT d.id, d.doc_type, d.doc_number, d.date_iso, d.status, d.total_rials, d.note, d.reversal_of, d.reversed_by,
          (SELECT en.number FROM entry_numbers en JOIN journal_entries je ON je.id=en.entry_id WHERE je.document_id=d.id ORDER BY je.id LIMIT 1) entry_number
        FROM documents d
        WHERE d.doc_type IN ('voucher','voucher_reversal') AND (? IS NULL OR d.status=?) AND d.date_iso>=? AND d.date_iso<=? ORDER BY d.date_iso DESC, d.id DESC`,
        filter.status ?? null, filter.status ?? null, filter.fromIso ?? '0000-01-01', filter.toIso ?? '9999-12-31')
        .map((r: any) => ({ id: r.id, docType: r.doc_type, number: r.doc_number, dateIso: r.date_iso, status: r.status, statusFa: STATUS_FA[r.status] ?? r.status,
          totalRials: Number(r.total_rials), description: r.note ?? '', reversalOf: r.reversal_of, reversedBy: r.reversed_by,
          entryNumber: r.entry_number ?? null }));
    }

    // ---------- تراز در هر سطح ----------
    /** تراز دوستونی در سطح گروه (۱)، کل (۲) یا معین (۳)؛ جمع هر سطح دقیقاً برابر سطح دیگر است. */
    trialBalanceByLevel(level: 1 | 2 | 3 = 3, fromIso = '0000-01-01', toIso = '9999-12-31', includeZero = false, excludeDocTypes: string[] = []) {
      this.requirePerm('accounting', 'view');
      if (![1, 2, 3].includes(Number(level))) throw new Error('سطح تراز نامعتبر است');
      const moein = this.all(`SELECT jl.account_code code, COALESCE(SUM(jl.debit_rials),0) d, COALESCE(SUM(jl.credit_rials),0) c
        FROM journal_lines jl JOIN journal_entries je ON je.id=jl.entry_id
        WHERE je.date_iso>=? AND je.date_iso<=?
          AND (je.document_id IS NULL OR je.document_id NOT IN (SELECT id FROM documents WHERE doc_type IN (SELECT value FROM json_each(?))))
        GROUP BY jl.account_code`, fromIso, toIso, JSON.stringify(excludeDocTypes ?? []));
      const accounts = new Map<string, any>(this.all('SELECT code, name, level, parent_code, nature FROM accounts').map((a: any) => [a.code, a]));
      const up = (code: string): string => {
        let a = accounts.get(code);
        while (a && Number(a.level) > Number(level) && a.parent_code) a = accounts.get(a.parent_code);
        return a ? a.code : code;
      };
      const sums = new Map<string, { debit: number; credit: number }>();
      for (const r of moein) {
        const k = up(r.code);
        const s = sums.get(k) ?? { debit: 0, credit: 0 };
        s.debit += Number(r.d); s.credit += Number(r.c); sums.set(k, s);
      }
      const rows = [...accounts.values()].filter(a => Number(a.level) === Number(level))
        .map(a => {
          const s = sums.get(a.code) ?? { debit: 0, credit: 0 };
          const bal = s.debit - s.credit;
          return { code: a.code, name: a.name, level: Number(a.level), nature: a.nature, debit: s.debit, credit: s.credit,
            balanceDebit: bal > 0 ? bal : 0, balanceCredit: bal < 0 ? -bal : 0 };
        })
        .filter(r => includeZero || r.debit !== 0 || r.credit !== 0)
        .sort((a, b) => a.code.localeCompare(b.code));
      const totals = rows.reduce((t, r) => ({ debit: t.debit + r.debit, credit: t.credit + r.credit,
        balanceDebit: t.balanceDebit + r.balanceDebit, balanceCredit: t.balanceCredit + r.balanceCredit }),
        { debit: 0, credit: 0, balanceDebit: 0, balanceCredit: 0 });
      return { level: Number(level), fromIso, toIso, rows, totals };
    }
  };
}
