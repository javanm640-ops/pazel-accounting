import { describe, it, expect, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { openDb } from '../src/main/db';
import { AccountingService } from '../src/main/service';

const dirs: string[] = [];
const openDbs: any[] = [];
function open(file: string, opts?: { firstRunBootstrap?: boolean }) {
  const db = openDb(file, opts);
  openDbs.push(db);
  return db;
}
function freshFileDb() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pazel-first-run-'));
  dirs.push(dir);
  return path.join(dir, 'accounting.sqlite');
}
afterEach(() => { for (const db of openDbs.splice(0)) { try { db.close(); } catch { /* بسته است */ } } for (const d of dirs.splice(0)) { try { fs.rmSync(d, { recursive: true, force: true }); } catch { /* ویندوز: فایل هنوز قفل است */ } } });

describe('first run bootstrap (fresh install)', () => {
  it('empty install: temp login, forced main admin, temp login dies, main admin works', () => {
    const s = new AccountingService(open(freshFileDb(), { firstRunBootstrap: true }));
    const st = s.authStatus();
    expect(st.bootstrapRequired).toBe(true);
    expect(st.bootstrapStage).toBe('login');
    expect(st.loginRequired).toBe(true);
    expect(st.currentUser).toBeNull();
    expect(st.defaultsNotice).toBe(false);

    // بدون ورود موقت و ساخت مدیر اصلی، هیچ کاری نمی‌شود کرد.
    expect(() => s.createMainAdmin({ username: 'manager', name: 'مدیر', password: 'secret1' })).toThrow();
    expect(() => s.selectUser(1)).toThrow();
    expect(() => s.login('user1', '123654')).toThrow();
    expect(() => s.listUsers()).toThrow();
    expect(() => s.bootstrapLogin('admin', 'wrong')).toThrow();
    expect(() => s.bootstrapLogin('manager', '123654')).toThrow();

    const st2 = s.bootstrapLogin('admin', '123654');
    expect(st2.bootstrapStage).toBe('create_admin');
    expect(st2.currentUser).toBeNull();
    // بعد از ورود موقت هم تا ساخت مدیر اصلی دسترسی به بقیه نیست.
    expect(() => s.listUsers()).toThrow();
    expect(() => s.createProduct({ name: 'کالا' } as any)).toThrow();

    // نام کاربری و رمز موقت دوباره پذیرفته نمی‌شود.
    expect(() => s.createMainAdmin({ username: 'admin', name: 'مدیر', password: 'secret1' })).toThrow();
    expect(() => s.createMainAdmin({ username: 'manager', name: 'مدیر', password: '123654' })).toThrow();

    const st3 = s.createMainAdmin({ username: 'manager', name: 'مدیر مغازه', password: 'secret1' });
    expect(st3.bootstrapRequired).toBe(false);
    expect(st3.bootstrapStage).toBeNull();
    expect(st3.loginRequired).toBe(true);
    expect(st3.currentUser.username).toBe('manager');
    expect(st3.currentUser.name).toBe('مدیر مغازه');
    expect(st3.currentUser.role).toBe('system_admin');
    // برنامه خالی و تک‌مدیر فعال تحویل داده می‌شود.
    expect(s.listProducts()).toHaveLength(0);
    expect(st3.users.filter((u: any) => u.active)).toHaveLength(1);

    // ورود موقت دیگر کار نمی‌کند؛ ورود مدیر اصلی کار می‌کند.
    expect(() => s.bootstrapLogin('admin', '123654')).toThrow();
    s.logout();
    expect(s.authStatus().currentUser).toBeNull();
    expect(() => s.login('admin', '123654')).toThrow();
    const st4 = s.login('manager', 'secret1');
    expect(st4.currentUser.username).toBe('manager');
  });

  it('reopening the same fresh database keeps the pending bootstrap', () => {
    const file = freshFileDb();
    new AccountingService(open(file, { firstRunBootstrap: true }));
    const s = new AccountingService(open(file));
    expect(s.authStatus().bootstrapRequired).toBe(true);
    s.bootstrapLogin('admin', '123654');
    s.createMainAdmin({ username: 'boss', name: 'مدیر', password: 'secret1' });
    const s2 = new AccountingService(open(file));
    expect(s2.authStatus().bootstrapRequired).toBe(false);
    expect(s2.authStatus().loginRequired).toBe(true);
    expect(s2.authStatus().currentUser).toBeNull();
    expect(s2.login('boss', 'secret1').currentUser.username).toBe('boss');
  });

  it('existing install with users never sees the bootstrap flow', () => {
    // دیتابیس حافظه‌ای و نصب‌های موجود نشان راه‌اندازی اول ندارند.
    const s = new AccountingService(open(':memory:'));
    const st = s.authStatus();
    expect(st.bootstrapRequired).toBe(false);
    expect(st.bootstrapStage).toBeNull();
    expect(st.loginRequired).toBe(false);
    expect(st.currentUser.id).toBe(1);
    expect(() => s.bootstrapLogin('admin', '123654')).toThrow();
    expect(() => s.createMainAdmin({ username: 'manager', name: 'مدیر', password: 'secret1' })).toThrow();
  });

  it('bootstrap marker cannot be flipped from the UI settings path', () => {
    const s = new AccountingService(open(freshFileDb(), { firstRunBootstrap: true }));
    expect(() => s.setSetting('first_run_bootstrap', 'done')).toThrow();
    expect(s.authStatus().bootstrapRequired).toBe(true);
  });
});
