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

/** بانک، حساب، دسته‌چک و چرخهٔ عمر چک‌های صادره و دریافتی. */
export function ChequesMixin(Base: typeof ServiceCore): any {
  return class extends Base {
    // روش‌های حوزه‌های دیگر روی همین نمونه‌اند؛ تایپ دقیق در هسته است.
    [key: string]: any;
  listBanks(includeInactive = false) {
    return this.all(`SELECT b.*, m.name merged_into_name FROM banks b LEFT JOIN banks m ON m.id=b.merged_into_id
      ${includeInactive ? '' : 'WHERE b.active=1'} ORDER BY b.sort_order, b.name`);
  }
  createBank(input: { name: string; kind?: string }): number {
    this.requirePerm('bank', 'create');
    const id = this.run('INSERT INTO banks(name,kind,active,sort_order) VALUES (?,?,1,(SELECT COALESCE(MAX(sort_order),0)+1 FROM banks))',
      input.name.trim(), input.kind ?? 'private');
    this.audit(this.actor(), 'create', 'bank', id, 'name', null, input.name);
    return id;
  }
  setBankActive(id: number, active: boolean): void {
    this.requirePerm('bank', 'edit');
    const before = this.one('SELECT * FROM banks WHERE id=?', id);
    if (!before) throw new Error('بانک وجود ندارد');
    this.db.prepare('UPDATE banks SET active=? WHERE id=?').run(active ? 1 : 0, id);
    this.auditDiff('bank', id, before, { ...before, active: active ? 1 : 0 }, ['active']);
  }
  /** ویرایش بانک مرجع: نام، نوع و فعال/غیرفعال. */
  updateBank(id: number, input: { name: string; kind?: string; active?: boolean }): number {
    this.requirePerm('bank', 'edit');
    const before = this.one('SELECT * FROM banks WHERE id=?', id);
    if (!before) throw new Error('بانک وجود ندارد');
    const name = (input.name ?? '').trim();
    if (!name) throw new Error('نام بانک الزامی است');
    const kind = ['state', 'private', 'qard', 'credit', 'central'].includes(input.kind ?? '') ? input.kind! : before.kind;
    const active = input.active === undefined ? before.active : input.active ? 1 : 0;
    const dup = this.one('SELECT id FROM banks WHERE name=? AND id<>?', name, id);
    if (dup) throw new Error('بانکی با این نام هست');
    this.tx(() => {
      this.db.prepare('UPDATE banks SET name=?, kind=?, active=? WHERE id=?').run(name, kind, active, id);
      this.auditDiff('bank', id, before, { name, kind, active }, ['name', 'kind', 'active']);
    });
    return id;
  }
  createBankAccount(input: { name: string; kind?: 'bank' | 'cash'; bankId?: number; branchName?: string; branchCode?: string;
    accountNumber?: string; iban?: string; accountHolder?: string; openingBalanceRials?: number }): number {
    this.requirePerm('bank', 'create');
    const name = (input.name ?? '').trim();
    if (!name) throw new Error('نام حساب الزامی است');
    const opening = Number(input.openingBalanceRials ?? 0);
    if (!Number.isSafeInteger(opening) || opening < 0) throw new Error('موجودی افتتاحیه باید عدد صحیح نامنفی باشد');
    if (opening > 0 && this.one("SELECT 1 FROM opening_runs WHERE status='posted'"))
      throw new Error('ماندهٔ افتتاحیه ثبت شده است؛ موجودی این حساب را با سند دستی ثبت کنید');
    return this.tx(() => {
      const id = this.run(`INSERT INTO bank_accounts(name,kind,bank_id,branch_name,branch_code,account_number,iban,account_holder)
        VALUES (?,?,?,?,?,?,?,?)`, name, input.kind ?? 'bank', input.bankId ?? null, input.branchName?.trim() || null,
        input.branchCode?.trim() || null, input.accountNumber?.trim() || null, input.iban?.trim() || null, input.accountHolder?.trim() || null);
      // موجودی افتتاحیه در پیش‌نویس ماندهٔ افتتاحیه می‌نشیند تا با سند تراز ثبت شود.
      if (opening > 0) this.run("INSERT INTO opening_draft_lines(section,ref_id,amount_rials,note) VALUES ('money',?,?,?)",
        id, opening, 'موجودی افتتاحیهٔ حساب بانکی');
      this.audit(this.actor(), 'create', 'bank_account', id, 'name', null, name);
      return id;
    });
  }
  updateBankAccount(id: number, input: { name: string; bankId?: number; branchName?: string; branchCode?: string;
    accountNumber?: string; iban?: string; accountHolder?: string; active?: boolean }): number {
    this.requirePerm('bank', 'edit');
    const before = this.one('SELECT * FROM bank_accounts WHERE id=?', id);
    if (!before) throw new Error('حساب بانکی وجود ندارد');
    const after = { name: input.name, bank_id: input.bankId ?? null, branch_name: input.branchName ?? null,
      branch_code: input.branchCode ?? null, account_number: input.accountNumber ?? null,
      iban: input.iban ?? null, account_holder: input.accountHolder ?? null,
      active: input.active === undefined ? before.active : input.active ? 1 : 0 };
    this.tx(() => {
      this.db.prepare(`UPDATE bank_accounts SET name=?,bank_id=?,branch_name=?,branch_code=?,account_number=?,iban=?,account_holder=?,active=? WHERE id=?`)
        .run(after.name, after.bank_id, after.branch_name, after.branch_code, after.account_number, after.iban, after.account_holder, after.active, id);
      this.auditDiff('bank_account', id, before, after, Object.keys(after));
    });
    return id;
  }
  createChequeBook(input: { bankAccountId: number; series?: string; firstNumber: string; lastNumber: string; receivedDateIso?: string }): number {
    this.requirePerm('cheques', 'create');
    const first = Number(String(input.firstNumber).replace(/\D/g, ''));
    const last = Number(String(input.lastNumber).replace(/\D/g, ''));
    if (!first || !last || last < first) throw new Error('شماره شروع و پایان دسته‌چک معتبر نیست');
    const count = last - first + 1;
    if (count > 200) throw new Error('تعداد برگ دسته‌چک بیش از حد مجاز است');
    return this.tx(() => {
      const bookId = this.run(`INSERT INTO cheque_books(bank_account_id,series,first_number,last_number,leaf_count,received_date_iso)
        VALUES (?,?,?,?,?,?)`, input.bankAccountId, input.series ?? null, input.firstNumber, input.lastNumber, count, input.receivedDateIso ?? today());
      const width = Math.max(input.firstNumber.length, input.lastNumber.length);
      for (let n = first; n <= last; n++)
        this.run('INSERT INTO cheque_leaves(book_id,cheque_number) VALUES (?,?)', bookId, String(n).padStart(width, '0'));
      this.audit(this.actor(), 'create', 'cheque_book', bookId, 'leaf_count', null, count);
      return bookId;
    });
  }
  listChequeBooks() {
    return this.all(`SELECT cb.*, ba.name bank_account_name,
      (SELECT COUNT(*) FROM cheque_leaves l WHERE l.book_id=cb.id AND l.status='blank') blank_count
      FROM cheque_books cb JOIN bank_accounts ba ON ba.id=cb.bank_account_id ORDER BY cb.id DESC`);
  }
  listChequeLeaves(bookId?: number) {
    return bookId ? this.all('SELECT * FROM cheque_leaves WHERE book_id=? ORDER BY cheque_number', bookId)
      : this.all(`SELECT l.*, cb.bank_account_id, cb.series FROM cheque_leaves l JOIN cheque_books cb ON cb.id=l.book_id
        WHERE l.status='blank' ORDER BY l.book_id, l.cheque_number`);
  }
  setLeafStatus(leafId: number, status: 'cancelled' | 'lost'): void {
    this.requirePerm('cheques', 'edit');
    const leaf = this.one('SELECT * FROM cheque_leaves WHERE id=?', leafId);
    if (!leaf || leaf.status !== 'blank') throw new Error('فقط برگ سفید قابل باطل یا مفقود شدن است');
    this.db.prepare('UPDATE cheque_leaves SET status=? WHERE id=?').run(status, leafId);
    this.audit(this.actor(), 'update', 'cheque_leaf', leafId, 'status', 'blank', status);
  }
  chequeEvent(chequeId: number, eventType: string, from: string | null, to: string | null, dateIso: string,
    opts: { reason?: string; documentId?: number; partyType?: string; partyId?: number; note?: string } = {}): void {
    this.run(`INSERT INTO cheque_events(cheque_id,event_type,from_status,to_status,date_iso,user_id,reason,document_id,party_type,party_id,note)
      VALUES (?,?,?,?,?,?,?,?,?,?,?)`, chequeId, eventType, from, to, dateIso, this.actor(), opts.reason ?? null,
      opts.documentId ?? null, opts.partyType ?? null, opts.partyId ?? null, opts.note ?? null);
    this.audit(this.actor(), eventType, 'cheque', chequeId, 'status', from, to);
  }
  validateSayad(sayadId?: string): string | null {
    if (!sayadId) return null;
    const digits = String(sayadId).replace(/[۰-۹]/g, d => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(d))).replace(/\D/g, '');
    if (!/^\d{16}$/.test(digits)) throw new Error('شناسه صیادی باید ۱۶ رقم باشد');
    const dup = this.one('SELECT id FROM cheques WHERE sayad_id=?', digits);
    if (dup) throw new Error('شناسه صیادی تکراری است');
    return digits;
  }
  insertChequeFull(input: ChequeInput, payeeType: string | null, payeeId: number | null, documentId: number | null, dateIso: string): number {
    const sayad = this.validateSayad(input.sayadId);
    let leaf: any = null;
    if (input.leafId) {
      leaf = this.one(`SELECT l.*, cb.bank_account_id book_account_id, cb.series book_series FROM cheque_leaves l
        JOIN cheque_books cb ON cb.id=l.book_id WHERE l.id=?`, input.leafId);
      if (!leaf) throw new Error('برگ چک وجود ندارد');
      if (leaf.status !== 'blank') throw new Error('این برگ چک سفید نیست و قابل صدور نیست');
      if (leaf.book_account_id !== input.bankAccountId) throw new Error('برگ چک متعلق به حساب بانکی دیگری است');
    }
    const number = leaf ? leaf.cheque_number : input.chequeNumber;
    const dup = this.one('SELECT id FROM cheques WHERE bank_account_id=? AND cheque_number=? AND direction=\'payable\'', input.bankAccountId, number);
    if (dup) throw new Error('شماره چک در این حساب تکراری است');
    const beneficiary = input.beneficiaryName ?? (payeeType === 'supplier' && payeeId
      ? this.one('SELECT name FROM suppliers WHERE id=?', payeeId)?.name : null);
    const id = this.run(`INSERT INTO cheques(bank_account_id,cheque_number,amount_rials,due_date_iso,payee_type,payee_id,document_id,
      direction,leaf_id,series,sayad_id,issue_date_iso,beneficiary_name,purpose,attachment_path)
      VALUES (?,?,?,?,?,?,?,'payable',?,?,?,?,?,?,?)`,
      input.bankAccountId, number, input.amountRials, input.dueDateIso, payeeType, payeeId, documentId,
      input.leafId ?? null, input.series ?? leaf?.book_series ?? null, sayad, input.issueDateIso ?? dateIso,
      beneficiary ?? null, input.purpose ?? null, input.attachmentPath ?? null);
    if (leaf) this.db.prepare("UPDATE cheque_leaves SET status='issued', cheque_id=? WHERE id=?").run(id, leaf.id);
    this.chequeEvent(id, 'issued', null, 'issued', dateIso, { documentId: documentId ?? undefined, partyType: payeeType ?? undefined, partyId: payeeId ?? undefined });
    return id;
  }
  issueCheque(input: ChequeInput & { supplierId: number; dateIso?: string }): number {
    this.requirePerm('cheques', 'create');
    return this.tx(() => {
      const date = input.dateIso ?? today();
      this.checkDocDate(date);
      assertInt(input.amountRials, 'amountRials');
      if (input.amountRials <= 0) throw new Error('مبلغ چک باید مثبت باشد');
      const docId = this.insertDocument('cheque_issue', date, 'supplier', input.supplierId, { total: input.amountRials }, null);
      const id = this.insertChequeFull(input, 'supplier', input.supplierId, docId, date);
      this.journal(docId, date, 'صدور چک', [
        { account: this.acc('payable'), tafziliType: 'supplier', tafziliId: input.supplierId, debit: input.amountRials },
        { account: this.acc('cheques_payable'), tafziliType: 'supplier', tafziliId: input.supplierId, credit: input.amountRials }]);
      return id;
    });
  }
  /** چک دریافتی از مشتری؛ ساختار و چرخه کامل از ابتدا پشتیبانی می‌شود. */
  receiveCheque(input: { customerId: number; bankId?: number; branchName?: string; accountNumber?: string;
    accountHolder?: string; chequeNumber: string; series?: string; sayadId?: string; amountRials: number;
    issueDateIso?: string; dueDateIso: string; purpose?: string; attachmentPath?: string; dateIso?: string }): number {
    this.requirePerm('cheques', 'create');
    return this.tx(() => {
      const date = input.dateIso ?? today();
      this.checkDocDate(date);
      assertInt(input.amountRials, 'amountRials');
      if (input.amountRials <= 0) throw new Error('مبلغ چک باید مثبت باشد');
      const sayad = this.validateSayad(input.sayadId);
      // چک دریافتی تکراری: همان مشتری، همان بانک و همان شماره که هنوز باطل نشده.
      const dupRecv = this.one(`SELECT id FROM cheques WHERE direction='receivable' AND payee_id=? AND cheque_number=?
        AND COALESCE(bank_id,0)=COALESCE(?,0) AND status NOT IN ('cancelled')`, input.customerId, input.chequeNumber, input.bankId ?? null);
      if (dupRecv) throw new Error('این چک (همین مشتری، همین بانک و همین شماره) قبلاً ثبت شده است');
      const docId = this.insertDocument('cheque_receive', date, 'customer', input.customerId, { total: input.amountRials }, null);
      const customer = this.one('SELECT name FROM customers WHERE id=?', input.customerId);
      const id = this.run(`INSERT INTO cheques(bank_account_id,cheque_number,amount_rials,due_date_iso,payee_type,payee_id,document_id,
        direction,bank_id,branch_name,account_number,account_holder,series,sayad_id,issue_date_iso,beneficiary_name,purpose,attachment_path,status)
        VALUES (3,?,?,?,?,?,?,'receivable',?,?,?,?,?,?,?,?,?,?,'received')`,
        input.chequeNumber, input.amountRials, input.dueDateIso, 'customer', input.customerId, docId,
        input.bankId ?? null, input.branchName ?? null, input.accountNumber ?? null, input.accountHolder ?? customer?.name ?? null,
        input.series ?? null, sayad, input.issueDateIso ?? date, 'پازل سلامتی', input.purpose ?? null, input.attachmentPath ?? null);
      this.journal(docId, date, 'دریافت چک از مشتری', [
        { account: this.acc('cheques_receivable'), tafziliType: 'customer', tafziliId: input.customerId, debit: input.amountRials },
        { account: this.acc('receivable'), tafziliType: 'customer', tafziliId: input.customerId, credit: input.amountRials }]);
      this.chequeEvent(id, 'received', null, 'received', date, { documentId: docId, partyType: 'customer', partyId: input.customerId });
      return id;
    });
  }
  transitionCheque(chequeId: number, allowed: string[], to: string, dateIso: string | undefined,
    build: (ch: any, date: string) => { docType: string; description: string; lines: JLine[]; partyType?: string; partyId?: number },
    opts: { reason?: string; note?: string } = {}): number {
    return this.tx(() => {
      const date = dateIso ?? today();
      this.checkDocDate(date);
      const ch = this.one('SELECT * FROM cheques WHERE id=?', chequeId);
      if (!ch) throw new Error('چک وجود ندارد');
      if (!allowed.includes(ch.status)) throw new Error(`چک در وضعیت «${ch.status}» قابل این عملیات نیست`);
      const b = build(ch, date);
      const docId = this.insertDocument(b.docType, date, b.partyType ?? ch.payee_type, b.partyId ?? ch.payee_id, { total: ch.amount_rials }, null);
      if (b.lines.length) this.journal(docId, date, b.description, b.lines);
      this.db.prepare('UPDATE cheques SET status=?, bounce_reason=COALESCE(?,bounce_reason) WHERE id=?')
        .run(to, opts.reason ?? null, chequeId);
      this.chequeEvent(chequeId, to, ch.status, to, date, { reason: opts.reason, documentId: docId, note: opts.note,
        partyType: b.partyType, partyId: b.partyId });
      return docId;
    });
  }
  payCheque(chequeId: number, dateIso?: string): void {
    this.requirePerm('cheques', 'edit');
    this.transitionCheque(chequeId, ['issued'], 'paid', dateIso, ch => ({
      docType: 'cheque_payment', description: 'پرداخت چک',
      lines: [{ account: this.acc('cheques_payable'), tafziliType: 'supplier', tafziliId: ch.payee_id, debit: ch.amount_rials },
        { account: this.acc('bank'), tafziliType: 'bank', tafziliId: ch.bank_account_id, credit: ch.amount_rials }],
    }));
  }
  bounceCheque(chequeId: number, dateIso?: string, reason?: string, replacement?: PaymentInput): void {
    this.requirePerm('cheques', 'reverse');
    const ch = this.one('SELECT * FROM cheques WHERE id=?', chequeId);
    if (!ch) throw new Error('چک وجود ندارد');
    if (ch.direction === 'receivable' && ch.status === 'endorsed') {
      // چک خرج‌شده که برگشت خورده: تأمین‌کننده دوباره از ما طلبکار و مشتری دوباره به ما بدهکار می‌شود.
      const ev = this.one(`SELECT party_id FROM cheque_events WHERE cheque_id=? AND to_status='endorsed' ORDER BY id DESC LIMIT 1`, chequeId);
      if (!ev?.party_id) throw new Error('تأمین‌کننده‌ای که چک به او خرج شده پیدا نشد');
      this.transitionCheque(chequeId, ['endorsed'], 'bounced', dateIso, c => ({
        docType: 'cheque_bounce', description: 'برگشت چک خرج‌شده',
        lines: [{ account: this.acc('receivable'), tafziliType: 'customer', tafziliId: c.payee_id, debit: c.amount_rials },
          { account: this.acc('payable'), tafziliType: 'supplier', tafziliId: Number(ev.party_id), credit: c.amount_rials }],
      }), { reason, note: 'برگشت از تأمین‌کننده ' + ev.party_id });
      return;
    }
    if (ch.direction === 'receivable') {
      this.transitionCheque(chequeId, ['received', 'deposited'], 'bounced', dateIso, c => ({
        docType: 'cheque_bounce', description: 'برگشت چک دریافتی',
        lines: [{ account: this.acc('receivable'), tafziliType: 'customer', tafziliId: c.payee_id, debit: c.amount_rials },
          { account: this.acc('cheques_receivable'), tafziliType: 'customer', tafziliId: c.payee_id, credit: c.amount_rials }],
      }), { reason });
      return;
    }
    const docId = this.transitionCheque(chequeId, ['issued'], 'bounced', dateIso, c => ({
      docType: 'cheque_bounce', description: 'برگشت چک',
      lines: [{ account: this.acc('cheques_payable'), tafziliType: 'supplier', tafziliId: c.payee_id, debit: c.amount_rials },
        { account: this.acc('payable'), tafziliType: 'supplier', tafziliId: c.payee_id, credit: c.amount_rials }],
    }), { reason });
    if (replacement) this.withBypass(() => this.recordPartyPayment({ partyType: 'supplier', partyId: ch.payee_id, payment: replacement, dateIso }));
    void docId;
  }
  cancelCheque(chequeId: number, dateIso?: string, reason?: string): void {
    this.requirePerm('cheques', 'void');
    const ch = this.one('SELECT * FROM cheques WHERE id=?', chequeId);
    if (!ch) throw new Error('چک وجود ندارد');
    if (ch.direction === 'receivable') {
      this.transitionCheque(chequeId, ['received'], 'cancelled', dateIso, c => ({
        docType: 'cheque_cancel', description: 'ابطال چک دریافتی',
        lines: [{ account: this.acc('receivable'), tafziliType: 'customer', tafziliId: c.payee_id, debit: c.amount_rials },
          { account: this.acc('cheques_receivable'), tafziliType: 'customer', tafziliId: c.payee_id, credit: c.amount_rials }],
      }), { reason });
    } else {
      this.transitionCheque(chequeId, ['issued'], 'cancelled', dateIso, c => ({
        docType: 'cheque_cancel', description: 'ابطال چک پرداختی',
        lines: [{ account: this.acc('cheques_payable'), tafziliType: 'supplier', tafziliId: c.payee_id, debit: c.amount_rials },
          { account: this.acc('payable'), tafziliType: 'supplier', tafziliId: c.payee_id, credit: c.amount_rials }],
      }), { reason });
      if (ch.leaf_id) this.db.prepare("UPDATE cheque_leaves SET status='cancelled' WHERE id=?").run(ch.leaf_id);
    }
  }
  markChequeLost(chequeId: number, dateIso?: string, reason?: string): void {
    this.requirePerm('cheques', 'edit');
    const ch = this.one('SELECT * FROM cheques WHERE id=?', chequeId);
    if (!ch || ch.direction !== 'payable') throw new Error('مفقودی فقط برای چک پرداختی ثبت می‌شود');
    this.transitionCheque(chequeId, ['issued'], 'lost', dateIso, c => ({
      docType: 'cheque_lost', description: 'مفقودی چک پرداختی',
      lines: [{ account: this.acc('cheques_payable'), tafziliType: 'supplier', tafziliId: c.payee_id, debit: c.amount_rials },
        { account: this.acc('payable'), tafziliType: 'supplier', tafziliId: c.payee_id, credit: c.amount_rials }],
    }), { reason });
    if (ch.leaf_id) this.db.prepare("UPDATE cheque_leaves SET status='lost' WHERE id=?").run(ch.leaf_id);
  }
  depositCheque(chequeId: number, bankAccountId: number, dateIso?: string): void {
    this.requirePerm('cheques', 'edit');
    this.transitionCheque(chequeId, ['received'], 'deposited', dateIso, () => ({
      docType: 'cheque_deposit', description: 'خواباندن چک دریافتی به بانک', lines: [],
    }), { note: `حساب مقصد: ${bankAccountId}` });
    this.db.prepare('UPDATE cheques SET bank_account_id=? WHERE id=?').run(bankAccountId, chequeId);
  }
  collectCheque(chequeId: number, dateIso?: string): void {
    this.requirePerm('cheques', 'edit');
    this.transitionCheque(chequeId, ['received', 'deposited'], 'collected', dateIso, c => ({
      docType: 'cheque_collect', description: 'وصول چک دریافتی',
      lines: [{ account: this.acc('bank'), tafziliType: 'bank', tafziliId: this.collectBankAccountId(c), debit: c.amount_rials },
        { account: this.acc('cheques_receivable'), tafziliType: 'customer', tafziliId: c.payee_id, credit: c.amount_rials }],
    }));
  }
  /** حساب بانکی وصول: حسابی که چک در آن خوابانده شده، وگرنه اولین حساب بانکی فعال (نه شمارهٔ ثابت). */
  collectBankAccountId(c: any): number {
    const acc = this.one("SELECT id FROM bank_accounts WHERE id=? AND kind='bank'", c.bank_account_id);
    return acc ? Number(acc.id) : this.defaultMoneyAccountId('bank');
  }
  /** خرج کردن چک دریافتی به تأمین‌کننده با ثبت گردش. */
  endorseCheque(chequeId: number, supplierId: number, dateIso?: string): void {
    this.requirePerm('cheques', 'edit');
    this.transitionCheque(chequeId, ['received'], 'endorsed', dateIso, c => ({
      docType: 'cheque_endorse', description: 'خرج کردن چک دریافتی به تأمین‌کننده',
      partyType: 'supplier', partyId: supplierId,
      lines: [{ account: this.acc('payable'), tafziliType: 'supplier', tafziliId: supplierId, debit: c.amount_rials },
        { account: this.acc('cheques_receivable'), tafziliType: 'customer', tafziliId: c.payee_id, credit: c.amount_rials }],
    }));
  }
  listCheques(filter: { direction?: string; status?: string; bankId?: number; bankAccountId?: number;
    partyId?: number; partyType?: string; fromIso?: string; toIso?: string; minAmount?: number; maxAmount?: number; q?: string } = {}) {
    const where: string[] = []; const args: any[] = [];
    if (filter.direction) { where.push('c.direction=?'); args.push(filter.direction); }
    if (filter.status) { where.push('c.status=?'); args.push(filter.status); }
    if (filter.bankId) { where.push('c.bank_id=?'); args.push(filter.bankId); }
    if (filter.bankAccountId) { where.push('c.bank_account_id=?'); args.push(filter.bankAccountId); }
    if (filter.partyId) { where.push('c.payee_id=?'); args.push(filter.partyId); }
    if (filter.partyType) { where.push('c.payee_type=?'); args.push(filter.partyType); }
    if (filter.fromIso) { where.push('c.due_date_iso>=?'); args.push(filter.fromIso); }
    if (filter.toIso) { where.push('c.due_date_iso<=?'); args.push(filter.toIso); }
    if (filter.minAmount) { where.push('c.amount_rials>=?'); args.push(filter.minAmount); }
    if (filter.maxAmount) { where.push('c.amount_rials<=?'); args.push(filter.maxAmount); }
    if (filter.q) { where.push('(c.cheque_number LIKE ? OR c.sayad_id LIKE ? OR c.beneficiary_name LIKE ?)'); args.push(`%${filter.q}%`, `%${filter.q}%`, `%${filter.q}%`); }
    return this.all(`SELECT c.*, ba.name bank_account_name, b.name bank_name FROM cheques c
      LEFT JOIN bank_accounts ba ON ba.id=c.bank_account_id LEFT JOIN banks b ON b.id=c.bank_id
      ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY c.due_date_iso, c.id`, ...args);
  }
  /** ویرایش مشخصات چک (سررسید/بابت/ذی‌نفع/صیادی) با لاگ قبلی←بعدی؛ مبلغ و طرف عوض نمی‌شود. */
  updateChequeFields(id: number, input: { dueDateIso?: string; purpose?: string; beneficiaryName?: string; sayadId?: string; series?: string }): number {
    this.requirePerm('cheques', 'edit');
    const before = this.one('SELECT * FROM cheques WHERE id=?', id);
    if (!before) throw new Error('چک وجود ندارد');
    if (['paid', 'collected', 'cancelled'].includes(before.status)) throw new Error('چک تسویه یا باطل‌شده ویرایش نمی‌شود');
    const sayad = input.sayadId === undefined ? before.sayad_id
      : input.sayadId ? this.validateSayad(input.sayadId) : null;
    if (sayad && before.sayad_id && sayad !== before.sayad_id) {
      const dup = this.one('SELECT id FROM cheques WHERE sayad_id=? AND id<>?', sayad, id);
      if (dup) throw new Error('شناسه صیادی تکراری است');
    }
    const after = { due_date_iso: input.dueDateIso ?? before.due_date_iso,
      purpose: input.purpose === undefined ? before.purpose : input.purpose || null,
      beneficiary_name: input.beneficiaryName === undefined ? before.beneficiary_name : input.beneficiaryName || null,
      sayad_id: sayad, series: input.series === undefined ? before.series : input.series || null };
    this.tx(() => {
      this.db.prepare('UPDATE cheques SET due_date_iso=?,purpose=?,beneficiary_name=?,sayad_id=?,series=? WHERE id=?')
        .run(after.due_date_iso, after.purpose, after.beneficiary_name, after.sayad_id, after.series, id);
      this.auditDiff('cheque', id, before, after, Object.keys(after));
    });
    return id;
  }
  chequeEvents(chequeId: number) { return this.all('SELECT * FROM cheque_events WHERE cheque_id=? ORDER BY id', chequeId); }
  chequeAlerts(withinDays = 7, fromIso = today()) {
    const until = new Date(new Date(fromIso).getTime() + withinDays * 86400000).toISOString().slice(0, 10);
    return this.all(`SELECT * FROM cheques WHERE status IN ('issued','received','deposited') AND due_date_iso<=? ORDER BY due_date_iso`, until);
  }
  chequeDashboard(fromIso = today()) {
    const plus = (d: number) => new Date(new Date(fromIso + 'T12:00:00').getTime() + d * 86400000).toISOString().slice(0, 10);
    const bucket = (cond: string, ...args: any[]) => {
      const r = this.one(`SELECT COUNT(*) n, COALESCE(SUM(amount_rials),0) total FROM cheques
        WHERE status IN ('issued','received','deposited') AND ${cond}`, ...args);
      return { count: Number(r.n), totalRials: Number(r.total) };
    };
    return {
      today: bucket('due_date_iso=?', fromIso),
      next7: bucket('due_date_iso>? AND due_date_iso<=?', fromIso, plus(7)),
      next30: bucket('due_date_iso>? AND due_date_iso<=?', fromIso, plus(30)),
      overdue: bucket('due_date_iso<?', fromIso),
      payableOpen: bucket("direction='payable'"),
      receivableOpen: bucket("direction='receivable'"),
    };
  }
  chequeMonthlyCommitments() {
    return this.all(`SELECT substr(due_date_iso,1,7) month, direction, COUNT(*) n, SUM(amount_rials) total
      FROM cheques WHERE status IN ('issued','received','deposited')
      GROUP BY month, direction ORDER BY month`)
      .map(r => ({ month: r.month, direction: r.direction, count: Number(r.n), totalRials: Number(r.total) }));
  }
  };
}
