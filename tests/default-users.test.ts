import { describe, it, expect, beforeEach } from 'vitest';
import { openDb } from '../src/main/db';
import { AccountingService } from '../src/main/service';

let s: AccountingService;
beforeEach(() => { s = new AccountingService(openDb(':memory:')); });

describe('default users, no forced password setup', () => {
  it('defaults: both managers, no password, no login required, one-time notice', () => {
    const st = s.authStatus();
    expect(st.setupRequired).toBe(false);
    expect(st.loginRequired).toBe(false);
    expect(st.defaultsNotice).toBe(true);
    expect(st.currentUser.id).toBe(1);
    expect(st.users).toHaveLength(2);
    expect(st.users.every((u: any) => u.role === 'system_admin' && !u.has_password && u.active)).toBe(true);
    s.dismissDefaultUsersNotice();
    expect(s.authStatus().defaultsNotice).toBe(false);
  });
  it('selected user is the audit actor; limited selected user is guarded', () => {
    s.updateUser(2, { name: 'کاربر دوم', role: 'accountant' });
    s.selectUser(2);
    expect(s.authStatus().currentUser.name).toBe('کاربر دوم');
    const sup = s.createSupplier({ name: 'تأمین‌کننده' });
    const log = s.listAuditLog(20).filter((a: any) => a.entity_type === 'supplier');
    expect(log.some((a: any) => a.user_id === 2)).toBe(true);
    expect(() => s.setSetting('cheque_reminder_days', '5')).toThrow();
    expect(() => s.updateUser(1, { role: 'accountant' })).toThrow();
    expect(sup).toBeGreaterThan(0);
  });
  it('login screen gate: only when password set AND login required enabled', () => {
    expect(() => s.setLoginRequired(true)).toThrow(); // هنوز رمزی نیست
    s.changePassword(1, '', '1111');
    expect(s.authStatus().loginRequired).toBe(false); // رمز هست، الزام خاموش
    expect(s.authStatus().defaultsNotice).toBe(false);
    s.setLoginRequired(true);
    expect(s.authStatus().loginRequired).toBe(true);
    s.logout();
    expect(s.authStatus().currentUser).toBeNull();
    expect(() => s.selectUser(2)).toThrow();
    s.login(1, '1111');
    expect(s.authStatus().currentUser.id).toBe(1);
    // حذف آخرین رمز با الزام روشن ممنوع؛ اول الزام خاموش شود
    expect(() => s.removePassword(1)).toThrow();
    s.setLoginRequired(false);
    s.removePassword(1);
    expect(s.listUsers()[0].has_password).toBe(false);
    expect(s.authStatus().loginRequired).toBe(false);
  }, 90000);
  it('last active manager cannot be demoted or deactivated', () => {
    s.updateUser(2, { role: 'accountant' });
    expect(() => s.updateUser(1, { role: 'accountant' })).toThrow();
    expect(() => s.updateUser(1, { active: false })).toThrow();
  });
});
