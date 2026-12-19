import { describe, it, expect, beforeEach } from 'vitest';
import { openDb } from '../src/main/db';
import { AccountingService } from '../src/main/service';

let s: AccountingService;
beforeEach(() => { s = new AccountingService(openDb(':memory:')); });
const roleId = (key: string) => s.listRoles().find((r: any) => r.key === key).id;
function makeUser(username: string, roleKey: string) {
  const id = s.createUser({ username, name: username, roleId: roleId(roleKey) });
  s.selectUser(id);
  return id;
}

describe('users, roles and granular permissions (backend enforced)', () => {
  it('seeds five default roles with permission matrices; existing users preserved as system admins', () => {
    const roles = s.listRoles();
    expect(roles.map((r: any) => r.key)).toEqual(
      expect.arrayContaining(['system_admin', 'financial_manager', 'accountant', 'seller', 'cashier']));
    const admin = roles.find((r: any) => r.key === 'system_admin');
    expect(admin.permissions).toHaveLength(176); // 16 ماژول × 10 اقدام + 16 مجوز حساس (قفل ماه و بستن سال اضافه شد)
    const st = s.authStatus();
    expect(st.users).toHaveLength(2);
    expect(st.users.every((u: any) => u.role === 'system_admin' && u.username)).toBe(true);
    expect(st.permissions).toContain('users_roles.edit');
  });

  it('cashier: sale allowed, purchase/settings/users/reports denied at API level', () => {
    const p = s.createProduct({ category: 'عمومی', name: 'عسل', unit: 'count', storePriceRials: 100000, sitePriceRials: 100000 });
    const sup = s.createSupplier({ name: 'تأمین‌کننده' });
    s.postPurchase({ supplierId: sup, lines: [{ productId: p.id, qty: 5, unitPriceRials: 50000 }] });
    makeUser('cashier1', 'cashier');
    expect(() => s.postPurchase({ supplierId: sup, lines: [{ productId: p.id, qty: 1, unitPriceRials: 50000 }] })).toThrow(/اجازه/);
    expect(() => s.setSetting('cheque_reminder_days', '5')).toThrow(/اجازه/);
    expect(() => s.createUser({ username: 'x1', name: 'x' })).toThrow(/اجازه/);
    expect(() => s.listUsers()).toThrow(/اجازه/);
    expect(() => s.purchaseReport()).toThrow(/اجازه/);
    expect(() => s.exportEncryptedBackup('1234')).toThrow(/اجازه/);
    // فروش عادی با موجودی کافی مجاز است؛ فروش با موجودی منفی مجوز حساس جدا می‌خواهد
    expect(s.postSale({ lines: [{ productId: p.id, qty: 1 }], payments: [{ method: 'cash', amountRials: 100000 }] })).toBeGreaterThan(0);
  });

  it('seller cannot void; accountant cannot void or manage users; financial manager can void', () => {
    const p = s.createProduct({ category: 'عمومی', name: 'ارده', unit: 'count', storePriceRials: 100000, sitePriceRials: 100000 });
    const saleId = s.postSale({ lines: [{ productId: p.id, qty: 1 }], payments: [{ method: 'cash', amountRials: 100000 }] });
    makeUser('seller1', 'seller');
    expect(() => s.reverseDocument(saleId, 'اشتباه')).toThrow(/اجازه/);
    expect(() => s.postPurchaseReturn({ originalDocumentId: saleId, lines: [] } as any)).toThrow(/اجازه/);
    s.selectUser(1);
    makeUser('acc1', 'accountant');
    expect(() => s.reverseDocument(saleId, 'اشتباه')).toThrow(/اجازه/);
    expect(() => s.updateRole(roleId('accountant'), { permissions: [] })).toThrow(/اجازه/);
    s.selectUser(1);
    makeUser('fin1', 'financial_manager');
    expect(s.reverseDocument(saleId, 'اشتباه')).toBeGreaterThan(0);
    // مدیر مالی مدیریت کاربران ندارد
    expect(() => s.createUser({ username: 'y1', name: 'y' })).toThrow(/اجازه/);
  });

  it('custom role CRUD and immediate effect on active session', () => {
    const rid = s.createRole({ name: 'فقط گزارش', permissions: ['dashboard.view', 'reports.view'] });
    const uid = s.createUser({ username: 'rep1', name: 'گزارش‌گیر', roleId: rid });
    s.selectUser(uid);
    expect(s.purchaseReport()).toBeDefined();
    expect(() => s.createProduct({ category: 'عمومی', name: 'x', unit: 'count', storePriceRials: 1, sitePriceRials: 1 })).toThrow(/اجازه/);
    s.selectUser(1);
    s.updateRole(rid, { permissions: ['dashboard.view'] });
    s.selectUser(uid);
    expect(() => s.purchaseReport()).toThrow(/اجازه/); // تغییر نقش همان لحظه اعمال شد
    s.selectUser(1);
    expect(() => s.deleteRole(rid)).toThrow(/کاربر/);
    s.deleteUser(uid);
    s.deleteRole(rid);
    expect(s.listRoles().some((r: any) => r.id === rid)).toBe(false);
  });

  it('last system admin cannot be demoted, deactivated or deleted; username unique; login by username', () => {
    s.updateUser(2, { role: 'cashier' });
    expect(() => s.updateUser(1, { role: 'cashier' })).toThrow(/مدیر سیستم/);
    expect(() => s.updateUser(1, { active: false })).toThrow();
    expect(() => s.deleteUser(1)).toThrow();
    expect(() => s.createUser({ username: 'user1', name: 'تکراری' })).toThrow(/نام کاربری/);
    s.changePassword(1, '', 'pin1234');
    s.logout();
    const st = s.login('user1', 'pin1234');
    expect(st.currentUser.id).toBe(1);
    expect(st.currentUser.last_login_at).toBeTruthy();
  });
});
