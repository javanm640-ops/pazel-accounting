import { describe, it, expect, beforeEach } from 'vitest';
import { mkdtempSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readFileSync } from 'node:fs';
import { openDb } from '../src/main/db';
import { AccountingService } from '../src/main/service';
import { hashPassword, verifyPassword, encryptBackup, decryptBackup } from '../src/main/backupCrypto';
import { canDo, normalizeRole } from '../src/shared/auth';
import { chequeCalendarMonth, filterCheques } from '../src/shared/chequeFilters';
import { jalaliParts, jalaliToIso } from '../src/shared/jalali';

let s: AccountingService;
beforeEach(() => { s = new AccountingService(openDb(':memory:')); (s as any).db.prepare("INSERT INTO bank_accounts(id,name,kind) VALUES (1,'بانک تست','bank')").run(); });

describe('auth: hash, setup, login, roles', () => {
  it('scrypt hash verifies only the right password and never stores plain', () => {
    const h = hashPassword('pin-1234');
    expect(h).not.toContain('pin-1234');
    expect(h.startsWith('scrypt$')).toBe(true);
    expect(verifyPassword('pin-1234', h)).toBe(true);
    expect(verifyPassword('wrong', h)).toBe(false);
    expect(verifyPassword('pin-1234', null)).toBe(false);
  }, 90000);
  it('roles: manager can, limited cannot void/settings/users/restore', () => {
    expect(normalizeRole('owner')).toBe('manager');
    for (const a of ['void_document', 'change_settings', 'manage_users', 'restore_backup'] as const) {
      expect(canDo('manager', a)).toBe(true);
      expect(canDo('limited', a)).toBe(false);
    }
  });
  it('first run: no forced setup, defaults open; login only after enabling in settings', () => {
    const sup = s.createSupplier({ name: 'تأمین‌کننده قدیمی' });
    expect(s.authStatus().setupRequired).toBe(false);
    expect(s.authStatus().loginRequired).toBe(false);
    expect(s.authStatus().currentUser.id).toBe(1);
    expect(s.listSuppliers()).toHaveLength(1); // قفل نمی‌شود
    const st = s.setupUsers([
      { id: 1, name: 'مدیر یک', password: '1111', role: 'manager' },
      { id: 2, name: 'کاربر دو', password: '2222', role: 'limited' },
    ]);
    expect(st.currentUser.name).toBe('مدیر یک');
    expect(s.authStatus().setupRequired).toBe(false);
    expect(s.listUsers().every((u: any) => u.has_password)).toBe(true);
    expect(() => s.setupUsers([{ id: 1, name: 'x', password: '3333' }])).toThrow();
    // رمز هست ولی الزام ورود خاموش است: صفحهٔ ورود نمی‌آید
    expect(s.authStatus().loginRequired).toBe(false);
    s.setLoginRequired(true);
    expect(s.authStatus().loginRequired).toBe(true);
    s.logout();
    expect(s.authStatus().currentUser).toBeNull();
    expect(() => s.login(2, 'wrong')).toThrow('رمز اشتباه');
    s.login(2, '2222');
    // کاربر محدود: تنظیمات و ابطال ممنوع، کار روزانه آزاد
    expect(() => s.setSetting('cheque_reminder_days', '5')).toThrow();
    const doc = s.postPurchase({ supplierId: sup, lines: [{ productId: s.createProduct({ category: 'عمومی', name: 'عسل', unit: 'count', storePriceRials: 100, sitePriceRials: 100 }).id, qty: 1, unitPriceRials: 50 }] });
    expect(() => s.reverseDocument(doc)).toThrow();
    expect(() => s.updateUser(1, { role: 'limited' })).toThrow();
    // لاگ با کاربر جاری (۲) ثبت می‌شود نه کاربر ۱ ثابت
    const log = s.listAuditLog(50).filter((a: any) => a.action === 'create' && a.entity_type === 'document');
    expect(log[0].user_id).toBe(2);
    expect(log[0].user_name).toBe('کاربر دو');
    // تغییر رمز خودش با رمز فعلی
    s.changePassword(2, '2222', '9999');
    s.logout();
    expect(() => s.login(2, '2222')).toThrow();
    s.login(2, '9999');
    expect(s.authStatus().currentUser.id).toBe(2);
  }, 90000);
});

describe('encrypted backup round-trip', () => {
  it('AES-256-GCM + scrypt: wrong password fails, right password restores bytes', () => {
    const plain = Buffer.from('SQLite format 3\0hello-pazel');
    const enc = encryptBackup(plain, 'backup-pass');
    expect(Buffer.from(enc, 'base64').toString('utf8')).not.toContain('hello-pazel');
    expect(() => decryptBackup(enc, 'wrong')).toThrow();
    expect(decryptBackup(enc, 'backup-pass').plain.equals(plain)).toBe(true);
  }, 90000);
  it('service export verifies and restore stages a pending file next to the db', () => {
    const dir = mkdtempSync(join(tmpdir(), 'pazel-backup-'));
    const dbPath = join(dir, 'db.sqlite');
    const svc = new AccountingService(openDb(dbPath), dbPath);
    svc.createSupplier({ name: 'برای پشتیبان' });
    const out = svc.exportEncryptedBackup('secret-1');
    expect(svc.verifyEncryptedBackup(out.data, 'secret-1').sizeBytes).toBeGreaterThan(100);
    expect(() => svc.verifyEncryptedBackup(out.data, 'nope')).toThrow();
    const staged = svc.restoreEncryptedBackup(out.data, 'secret-1');
    expect(staged.staged).toBe(true);
    expect(existsSync(dbPath + '.restore-pending')).toBe(true);
    // دیتابیس بازیابی‌شده واقعاً داده را دارد
    const restored = new AccountingService(openDb(dbPath + '.restore-pending'));
    expect(restored.listSuppliers()[0].name).toBe('برای پشتیبان');
  }, 90000);
});

describe('audit old -> new for edits', () => {
  it('supplier, customer, product, cheque fields, settings, document status', () => {
    const sup = s.createSupplier({ name: 'قدیمی', phone: '0211' });
    s.updateSupplier(sup, { name: 'جدید', phone: '0212', creditLimitRials: 5000 });
    const cus = s.createCustomer({ name: 'مشتری' });
    s.updateCustomer(cus, { name: 'مشتری', mobile: '09123456789' });
    const p = s.createProduct({ category: 'عمومی', name: 'عسل', unit: 'count', storePriceRials: 100, sitePriceRials: 110 });
    s.updateProduct(p.id, { name: 'عسل طبیعی', unit: 'count', storePriceRials: 120, sitePriceRials: 110 });
    const ch = s.issueCheque({ bankAccountId: 1, chequeNumber: '100', amountRials: 1000, dueDateIso: '2027-01-01', supplierId: sup });
    s.updateChequeFields(ch, { dueDateIso: '2027-02-01', purpose: 'بابت خرید' });
    s.setSetting('cheque_reminder_days', '5');
    const draft = s.createDraft('purchase', { supplierId: sup, lines: [] });
    s.voidDocument(draft, 'اشتباه');
    const log = s.listAuditLog(200);
    const find = (entity: string, field: string) => log.find((a: any) => a.entity_type === entity && a.field === field);
    expect(find('supplier', 'name')).toMatchObject({ old_value: 'قدیمی', new_value: 'جدید' });
    expect(find('supplier', 'credit_limit_rials')).toMatchObject({ old_value: '0', new_value: '5000' });
    expect(find('customer', 'mobile')).toMatchObject({ new_value: '09123456789' });
    expect(find('product', 'store_price_rials')).toMatchObject({ old_value: '100', new_value: '120' });
    expect(find('product', 'name')).toMatchObject({ old_value: 'عسل', new_value: 'عسل طبیعی' });
    expect(find('cheque', 'due_date_iso')).toMatchObject({ old_value: '2027-01-01', new_value: '2027-02-01' });
    expect(find('settings', 'cheque_reminder_days')).toMatchObject({ old_value: '3', new_value: '5' });
    expect(find('document', 'status')).toMatchObject({ old_value: 'draft', new_value: 'void' });
    expect(log.every((a: any) => a.user_name)).toBe(true);
  });
  it('bank reference edit rename/type/active with audit', () => {
    const bank = s.listBanks(true)[0];
    s.updateBank(bank.id, { name: 'بانک ویرایش‌شده', kind: 'private', active: false });
    const after = s.listBanks(true).find((b: any) => b.id === bank.id);
    expect(after).toMatchObject({ name: 'بانک ویرایش‌شده', kind: 'private', active: 0 });
    expect(s.listBanks(false).some((b: any) => b.id === bank.id)).toBe(false);
    const log = s.listAuditLog(50).filter((a: any) => a.entity_type === 'bank');
    expect(log.map((a: any) => a.field)).toEqual(expect.arrayContaining(['name', 'kind', 'active']));
    expect(() => s.updateBank(bank.id, { name: s.listBanks(true)[1].name })).toThrow();
  });
});

describe('cheque filters + Shamsi calendar', () => {
  const rows = [
    { id: 1, direction: 'payable', status: 'issued', bank_account_id: 1, bank_id: null, payee_type: 'supplier', payee_id: 7, amount_rials: 5000, due_date_iso: jalaliToIso(1405, 10, 5), cheque_number: '11', sayad_id: '1234567890123456', beneficiary_name: 'الف' },
    { id: 2, direction: 'payable', status: 'paid', bank_account_id: 2, bank_id: null, payee_type: 'supplier', payee_id: 8, amount_rials: 9000, due_date_iso: jalaliToIso(1405, 10, 5), cheque_number: '12', sayad_id: null, beneficiary_name: 'ب' },
    { id: 3, direction: 'receivable', status: 'received', bank_account_id: 3, bank_id: 4, payee_type: 'customer', payee_id: 7, amount_rials: 3000, due_date_iso: jalaliToIso(1405, 10, 20), cheque_number: '13', sayad_id: '9999888877776666', beneficiary_name: null },
    { id: 4, direction: 'payable', status: 'issued', bank_account_id: 1, bank_id: null, payee_type: 'supplier', payee_id: 7, amount_rials: 20000, due_date_iso: jalaliToIso(1405, 11, 2), cheque_number: '14', sayad_id: null, beneficiary_name: 'الف' },
  ];
  it('filters bank/status/date range/amount/party/sayad', () => {
    expect(filterCheques(rows, { direction: 'payable', status: 'issued' }).map(r => r.id)).toEqual([1, 4]);
    expect(filterCheques(rows, { bankAccountId: 1 }).map(r => r.id)).toEqual([1, 4]);
    expect(filterCheques(rows, { bankId: 4 }).map(r => r.id)).toEqual([3]);
    expect(filterCheques(rows, { partyType: 'supplier', partyId: 7 }).map(r => r.id)).toEqual([1, 4]);
    expect(filterCheques(rows, { fromIso: jalaliToIso(1405, 10, 1), toIso: jalaliToIso(1405, 10, 31) }).map(r => r.id)).toEqual([1, 2, 3]);
    expect(filterCheques(rows, { minAmountRials: 6000, maxAmountRials: 10000 }).map(r => r.id)).toEqual([2]);
    expect(filterCheques(rows, { q: '۱۲۳۴' }).map(r => r.id)).toEqual([1]); // صیادی با ارقام فارسی
    expect(filterCheques(rows, { q: 'الف' }).map(r => r.id)).toEqual([1, 4]);
  });
  it('calendar month puts dues on Shamsi days; click-day list is exact', () => {
    const cal = chequeCalendarMonth(rows, 1405, 10);
    expect(cal.monthCount).toBe(3);
    expect(cal.monthTotalRials).toBe(17000);
    const day5 = cal.cells.find(c => c.jd === 5)!;
    expect(day5.cheques.map((c: any) => c.id)).toEqual([1, 2]);
    expect(jalaliParts(day5.iso)).toEqual({ jy: 1405, jm: 10, jd: 5 });
    expect(cal.cells.find(c => c.jd === 20)!.cheques.map((c: any) => c.id)).toEqual([3]);
    expect(cal.cells).toHaveLength(30); // دی ۳۰ روز
  });
  it('service listCheques partyType + reminder default 3', () => {
    expect(s.getSetting('cheque_reminder_days')).toBe('3');
    const sup = s.createSupplier({ name: 'طرف چک' });
    s.issueCheque({ bankAccountId: 1, chequeNumber: '200', amountRials: 700, dueDateIso: '2027-01-01', supplierId: sup, sayadId: '1111222233334444' });
    expect(s.listCheques({ partyType: 'supplier', partyId: sup })).toHaveLength(1);
    expect(s.listCheques({ q: '33334444' })).toHaveLength(1);
    expect(s.listCheques({ minAmount: 800 })).toHaveLength(0);
  });
});

describe('phase2 UI guards', () => {
  const read = (p: string) => readFileSync(join(process.cwd(), p), 'utf8');
  it('navigation submenus complete incl. purchase six items', () => {
    const app = read('src/renderer/App.tsx');
    for (const label of ['فاکتور خرید جدید', 'لیست فاکتورهای خرید', 'برگشت از خرید', 'تأمین‌کنندگان', 'پرداخت‌ها', 'چک‌ها',
      'فاکتور فروش جدید', 'تقویم سررسید چک', 'پشتیبان رمزشده', 'کاربران و دسترسی', 'همگام‌سازی سایت', 'ظاهر و صدا', 'مالیات و تنظیمات مالی'])
      expect(app, label).toContain(label);
    expect(app).toContain('openGroup === item.key && item.subs.map');
    expect(app).not.toContain('AuthSetup');
    expect(app).not.toContain('تنظیم رمز دو صاحب کار');
    expect(app).toContain('defaultsNotice');
    expect(app).toContain('AuthLogin');
    expect(app).toContain('قفل / خروج');
  });
  it('settings: separate page per section, not all crammed in one page', () => {
    const app = read('src/renderer/App.tsx');
    const shell = read('src/renderer/pages/Settings.tsx');
    expect(app).toContain('SettingsShell');
    expect(app).not.toContain('<SiteSyncSettings');
    expect(app).not.toContain('<SettingsExtra');
    for (const label of ['کاربران و دسترسی', 'همگام‌سازی سایت', 'پشتیبان رمزشده', 'یادآوری سررسید چک',
      'بررسی به‌روزرسانی', 'امنیت و وضعیت برنامه', 'ظاهر و صدا', 'مالیات و تنظیمات مالی'])
      expect(shell, label).toContain(label);
    // فهرست ناوبری اضافه داخل صفحه حذف شده؛ انتخاب بخش فقط از زیرمنوی سایدبار است.
    expect(shell).not.toContain('settings-nav');
    for (const intent of ['users', 'site-sync', 'backup', 'reminder', 'finance', 'appearance', 'update', 'security'])
      expect(app, intent).toContain(`intent: '${intent}'`);
    expect(shell).toContain("section === 'users'");
  });
  it('purchase page links invoice list and shows last five', () => {
    const purchase = read('src/renderer/pages/Purchase.tsx');
    expect(purchase).toContain('۵ فاکتور آخر');
    expect(purchase).toContain('recent-purchases');
  });
  it('real PDF via printToPDF IPC, not window.print for reports/invoices', () => {
    expect(read('src/main/main.ts')).toContain('printToPDF');
    expect(read('src/main/main.ts')).toContain('showSaveDialog');
    expect(read('src/renderer/pages/Reports.tsx')).not.toContain('window.print');
    expect(read('src/renderer/pages/Reports.tsx')).toContain('exportPdf');
    expect(read('src/renderer/pages/Modules.tsx')).toContain('chequeCalendarMonth');
    expect(read('src/renderer/pages/Treasury.tsx')).toContain('پشتیبان رمزشده');
  });
});
