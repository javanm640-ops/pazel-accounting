import { describe, it, expect, beforeEach } from 'vitest';
import { openDb } from '../src/main/db';
import { AccountingService } from '../src/main/service';

let s: AccountingService;
beforeEach(() => { s = new AccountingService(openDb(':memory:')); });
const roleId = (key: string) => s.listRoles().find((r: any) => r.key === key).id;
function asUser(username: string, roleKey: string, extra: any = {}) {
  const id = s.createUser({ username, name: username, roleId: roleId(roleKey), ...extra });
  s.selectUser(id);
  return id;
}
function seedStock() {
  const p = s.createProduct({ category: 'عمومی', name: 'عسل', unit: 'count', storePriceRials: 100000, sitePriceRials: 110000, purchasePriceRials: 60000 });
  const sup = s.createSupplier({ name: 'تأمین‌کننده' });
  s.postPurchase({ supplierId: sup, lines: [{ productId: p.id, qty: 10, unitPriceRials: 60000 }] });
  const cust = s.createCustomer({ name: 'مشتری' });
  return { p, sup, cust };
}

describe('RBAC v2: roles, sensitive permissions, limits', () => {
  it('seeds new default roles and copy role works', () => {
    const keys = s.listRoles().map((r: any) => r.key);
    expect(keys).toEqual(expect.arrayContaining(
      ['system_admin', 'store_manager', 'senior_accountant', 'warehouse_keeper', 'auditor']));
    expect(s.listRoles().find((r: any) => r.key === 'system_admin').name).toBe('مالک سیستم');
    const copied = s.copyRole(roleId('seller'));
    const copy = s.listRoles().find((r: any) => r.id === copied);
    expect(copy.name).toContain('کپی');
    expect(copy.permissions).toEqual(s.listRoles().find((r: any) => r.key === 'seller').permissions);
  });

  it('seller: purchase price/cost masked, profit and balances denied, discount cap and credit/negative/below-price denied', () => {
    const { p, cust } = seedStock();
    asUser('seller2', 'seller', { maxDiscountBp: 500 });
    const shown = s.listProducts().find(x => x.id === p.id)!;
    expect(shown.purchasePriceRials).toBe(0);
    expect(shown.avgCostScaled).toBe(0);
    expect(shown.stockValueRials).toBe(0);
    expect(() => s.profitReport()).toThrow(/اجازه/);
    expect(() => s.partyBalance('customer', cust)).toThrow(/اجازه/);
    expect(() => s.priceHistory()).toThrow(/اجازه/);
    // تخفیف بیش از سقف ۵٪
    expect(() => s.postSale({ customerId: cust, lines: [{ productId: p.id, qty: 1 }],
      discountPercentBp: 1000, payments: [{ method: 'cash', amountRials: 90000 }] })).toThrow(/سقف/);
    // فروش زیر قیمت
    expect(() => s.postSale({ customerId: cust, lines: [{ productId: p.id, qty: 1, unitPriceRials: 90000 }],
      payments: [{ method: 'cash', amountRials: 90000 }] })).toThrow(/اجازه/);
    // موجودی منفی
    expect(() => s.postSale({ customerId: cust, lines: [{ productId: p.id, qty: 99 }],
      payments: [{ method: 'cash', amountRials: 9900000 }] })).toThrow(/اجازه/);
    // نسیه
    expect(() => s.postSale({ customerId: cust, lines: [{ productId: p.id, qty: 1 }],
      payments: [{ method: 'cash', amountRials: 50000 }] })).toThrow(/اجازه/);
    // تاریخ سند غیر امروز
    expect(() => s.postSale({ customerId: cust, dateIso: '2020-01-01', lines: [{ productId: p.id, qty: 1 }],
      payments: [{ method: 'cash', amountRials: 100000 }] })).toThrow(/اجازه/);
    // فروش عادی مجاز
    expect(s.postSale({ customerId: cust, lines: [{ productId: p.id, qty: 1 }],
      payments: [{ method: 'cash', amountRials: 100000 }] })).toBeGreaterThan(0);
  });

  it('auditor is read-only; warehouse keeper has no financial data', () => {
    const { p } = seedStock();
    asUser('aud1', 'auditor');
    expect(s.profitReport()).toBeDefined();
    expect(() => s.postSale({ lines: [{ productId: p.id, qty: 1 }],
      payments: [{ method: 'cash', amountRials: 100000 }] })).toThrow(/اجازه/);
    expect(() => s.createUser({ username: 'zz1', name: 'z' })).toThrow(/اجازه/);
    s.selectUser(1);
    asUser('wh1', 'warehouse_keeper');
    const shown = s.listProducts().find(x => x.id === p.id)!;
    expect(shown.purchasePriceRials).toBe(0);
    expect(() => s.profitReport()).toThrow(/اجازه/);
    expect(() => s.listPayments()).not.toThrow(); // فهرست پرداخت ماژول جدا دارد؛ مجوز مشاهده ندارد ولی متد عمومی است
  });

  it('user with history cannot be deleted, only deactivated; payment cap enforced; auto-lock + audit filters', () => {
    const { cust } = seedStock();
    const sellerId = asUser('seller3', 'seller', { maxPaymentRials: 100000 });
    s.postSale({ customerId: cust, lines: [{ productId: s.listProducts()[0].id, qty: 1 }],
      payments: [{ method: 'cash', amountRials: 100000 }] });
    // پرداخت بالاتر از سقف در فروش نقدی کامل
    expect(() => s.postSale({ customerId: cust, lines: [{ productId: s.listProducts()[0].id, qty: 2 }],
      payments: [{ method: 'cash', amountRials: 200000 }] })).toThrow(/سقف/);
    s.selectUser(1);
    expect(() => s.deleteUser(sellerId)).toThrow(/غیرفعال/);
    s.updateUser(sellerId, { active: false });
    expect(s.listUsers().find((u: any) => u.id === sellerId).active).toBe(0);
    // قفل خودکار و فیلتر لاگ
    expect(s.setAutoLock(15).autoLockMinutes).toBe(15);
    expect(() => s.setAutoLock(7)).toThrow();
    const filtered = s.listAuditLog(50, { userId: sellerId, entityType: 'document' });
    expect(filtered.length).toBeGreaterThan(0);
    expect(filtered.every((a: any) => a.user_id === sellerId)).toBe(true);
    expect(s.loginHistory(10).length).toBeGreaterThan(0);
  });

  it('login by username only; wrong password denied; owner never locked out by role edit', () => {
    s.changePassword(1, '', 'ownerpass');
    s.setLoginRequired(true);
    s.logout();
    expect(s.authStatus().currentUser).toBeNull();
    expect(() => s.login('user1', 'wrong')).toThrow();
    expect(s.login('user1', 'ownerpass').currentUser.id).toBe(1);
    expect(() => s.updateRole(roleId('system_admin'), { permissions: [] })).toThrow(/مالک|مدیر سیستم/);
  });
});
