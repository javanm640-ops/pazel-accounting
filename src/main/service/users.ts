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

/** هش رمز ورود موقت راه‌اندازی اول (admin)؛ متن رمز هیچ‌جا ذخیره نمی‌شود و
 * بعد از ساخت مدیر اصلی، این ورود دیگر بررسی هم نمی‌شود. */
const BOOTSTRAP_PASSWORD_HASH = 'scrypt$16384$8$1$aqQXbzHxvZW+S257xo2zbg==$aIELF7sHnhR2fxeK0tfWNjgM9oSyTBBqxfaMPK7eX7c=';

/** کاربران، نقش‌ها و مجوزها، ورود و امنیت نشست. */
export function UsersMixin(Base: typeof ServiceCore): any {
  return class extends Base {
    // روش‌های حوزه‌های دیگر روی همین نمونه‌اند؛ تایپ دقیق در هسته است.
    [key: string]: any;
  userRow(u: any) {
    const role = u.role_id ? this.one('SELECT * FROM roles WHERE id=?', u.role_id) : null;
    return { id: u.id, name: u.name, display_name: u.name, username: u.username ?? ('user' + u.id),
      role: role?.key ?? legacyRoleKey(u.role), role_id: role?.id ?? null, role_name: role?.name ?? null,
      active: u.active, last_login_at: u.last_login_at, last_activity_at: u.last_activity_at ?? null,
      max_discount_bp: Number(u.max_discount_bp ?? 0), max_payment_rials: Number(u.max_payment_rials ?? 0),
      max_invoice_rials: Number(u.max_invoice_rials ?? 0),
      has_password: !!u.password_hash };
  }
  listUsersRaw() {
    return this.all('SELECT * FROM users ORDER BY id').map((u: any) => this.userRow(u));
  }
  listUsers() {
    this.requirePerm('users_roles', 'view');
    return this.listUsersRaw();
  }
  roleRow(r: any) {
    const permissions = this.all('SELECT module, action FROM role_permissions WHERE role_id=? ORDER BY module, action', r.id)
      .map((x: any) => permKey(x.module, x.action));
    const userCount = Number(this.one('SELECT COUNT(*) c FROM users WHERE role_id=?', r.id).c);
    return { id: r.id, key: r.key, name: r.name, description: r.description, is_system: !!r.is_system,
      active: r.active, permissions, user_count: userCount };
  }
  listRoles() {
    this.requirePerm('users_roles', 'view');
    return this.all('SELECT * FROM roles ORDER BY is_system DESC, id').map((r: any) => this.roleRow(r));
  }
  validatePermissions(perms: string[]): [string, string][] {
    const mods = new Set(PERMISSION_MODULES.map(([m]) => m as string));
    const acts = new Set(PERMISSION_ACTIONS.map(([a]) => a as string));
    const sensitive = new Set(SENSITIVE_PERMISSIONS.map(([k]) => k as string));
    const out: [string, string][] = [];
    for (const k of [...new Set(perms ?? [])]) {
      const [m, a] = String(k).split('.');
      const ok = m === 'sensitive' ? sensitive.has(a) : mods.has(m) && acts.has(a);
      if (!ok) throw new Error('مجوز نامعتبر: ' + k);
      out.push([m, a]);
    }
    return out;
  }
  writeRolePermissions(roleId: number, perms: string[]): void {
    const pairs = this.validatePermissions(perms);
    this.db.prepare('DELETE FROM role_permissions WHERE role_id=?').run(roleId);
    const ins = this.db.prepare('INSERT INTO role_permissions(role_id,module,action) VALUES (?,?,?)');
    for (const [m, a] of pairs) ins.run(roleId, m, a);
  }
  activeSystemAdmins(exceptUserId?: number): number {
    return Number(this.one(`SELECT COUNT(*) c FROM users u JOIN roles r ON r.id=u.role_id
      WHERE u.active=1 AND r.key='system_admin' AND u.id<>?`, exceptUserId ?? -1).c);
  }
  createRole(input: { name: string; description?: string; permissions?: string[] }): number {
    this.requirePerm('users_roles', 'create');
    const name = (input.name ?? '').trim();
    if (!name) throw new Error('نام نقش الزامی است');
    if (this.one('SELECT id FROM roles WHERE name=?', name)) throw new Error('نقشی با این نام هست');
    const key = 'custom_' + Date.now().toString(36);
    const id = this.tx(() => {
      const rid = this.run('INSERT INTO roles(key,name,description,is_system) VALUES (?,?,?,0)', key, name, input.description?.trim() || null);
      this.writeRolePermissions(rid, input.permissions ?? []);
      this.audit(this.actor(), 'create', 'role', rid, 'name', null, name);
      return rid;
    });
    return id;
  }
  copyRole(id: number, name?: string): number {
    this.requirePerm('users_roles', 'create');
    const src = this.one('SELECT * FROM roles WHERE id=?', id);
    if (!src) throw new Error('نقش وجود ندارد');
    const newName = (name ?? '').trim() || (src.name + ' (کپی)');
    return this.createRole({ name: newName, description: src.description ?? undefined,
      permissions: this.roleRow(src).permissions });
  }
  updateRole(id: number, input: { name?: string; description?: string; permissions?: string[]; active?: boolean }): number {
    this.requirePerm('users_roles', 'edit');
    const before = this.one('SELECT * FROM roles WHERE id=?', id);
    if (!before) throw new Error('نقش وجود ندارد');
    const isAdminRole = before.key === 'system_admin';
    if (isAdminRole && input.active === false) throw new Error('نقش مدیر سیستم را نمی‌شود غیرفعال کرد');
    if (isAdminRole && input.permissions) {
      const pairs = this.validatePermissions(input.permissions);
      const must = ['users_roles.edit', 'users_roles.create', 'settings.edit', 'sensitive.change_security_settings'];
      for (const k of must) if (!pairs.some(([m, a]) => permKey(m, a) === k))
        throw new Error('مدیر سیستم باید دسترسی مدیریت کاربران و تنظیمات را نگه دارد');
    }
    const name = (input.name ?? before.name).trim() || before.name;
    const dup = this.one('SELECT id FROM roles WHERE name=? AND id<>?', name, id);
    if (dup) throw new Error('نقشی با این نام هست');
    const oldPerms = this.roleRow(before).permissions.join(',');
    this.tx(() => {
      this.db.prepare('UPDATE roles SET name=?, description=?, active=? WHERE id=?')
        .run(name, input.description === undefined ? before.description : (input.description?.trim() || null),
          input.active === undefined ? before.active : input.active ? 1 : 0, id);
      if (input.permissions) this.writeRolePermissions(id, input.permissions);
      this.auditDiff('role', id, before, { ...before, name }, ['name', 'description', 'active']);
      if (input.permissions) {
        const newPerms = this.roleRow(this.one('SELECT * FROM roles WHERE id=?', id)).permissions.join(',');
        if (oldPerms !== newPerms) this.audit(this.actor(), 'update', 'role', id, 'permissions', oldPerms, newPerms);
      }
    });
    return id;
  }
  deleteRole(id: number): void {
    this.requirePerm('users_roles', 'delete_draft');
    const role = this.one('SELECT * FROM roles WHERE id=?', id);
    if (!role) throw new Error('نقش وجود ندارد');
    if (role.is_system) throw new Error('نقش‌های پیش‌فرض حذف نمی‌شوند؛ می‌توانید ویرایششان کنید');
    if (Number(this.one('SELECT COUNT(*) c FROM users WHERE role_id=? AND active=1', id).c) > 0)
      throw new Error('این نقش به کاربر وصل است؛ اول نقش کاربران را عوض کنید');
    this.tx(() => {
      this.db.prepare('DELETE FROM role_permissions WHERE role_id=?').run(id);
      this.db.prepare('DELETE FROM roles WHERE id=?').run(id);
      this.audit(this.actor(), 'delete', 'role', id, 'name', role.name, null);
    });
  }
  resolveRoleId(input: { roleId?: number; role?: string }): number {
    if (input.roleId) {
      const r = this.one('SELECT id FROM roles WHERE id=? AND active=1', input.roleId);
      if (!r) throw new Error('نقش انتخاب‌شده وجود ندارد یا غیرفعال است');
      return r.id;
    }
    const key = legacyRoleKey(input.role);
    return Number(this.one('SELECT id FROM roles WHERE key=?', key).id);
  }
  createUser(input: { username: string; name: string; roleId?: number; role?: string; password?: string; active?: boolean; maxDiscountBp?: number; maxPaymentRials?: number; maxInvoiceRials?: number }): number {
    this.requirePerm('users_roles', 'create');
    const username = (input.username ?? '').trim().toLowerCase();
    const name = (input.name ?? '').trim();
    if (!/^[a-z0-9_.-]{3,32}$/.test(username)) throw new Error('نام کاربری: ۳ تا ۳۲ نویسهٔ انگلیسی، عدد، نقطه، خط تیره یا زیرخط');
    if (!name) throw new Error('نام نمایشی الزامی است');
    if (this.one('SELECT id FROM users WHERE username=?', username)) throw new Error('این نام کاربری قبلاً گرفته شده است');
    if (input.password && input.password.length < 4) throw new Error('رمز یا پین دست‌کم ۴ نویسه باشد');
    const roleId = this.resolveRoleId(input);
    const role = this.one('SELECT * FROM roles WHERE id=?', roleId);
    const id = this.tx(() => {
      const uid = this.run('INSERT INTO users(name,username,role,role_id,active,password_hash,max_discount_bp,max_payment_rials,max_invoice_rials) VALUES (?,?,?,?,?,?,?,?,?)',
        name, username, role.key, roleId, input.active === false ? 0 : 1,
        input.password ? hashPassword(input.password) : null,
        Math.max(0, Math.round(input.maxDiscountBp ?? 0)), Math.max(0, Math.round(input.maxPaymentRials ?? 0)),
        Math.max(0, Math.round(input.maxInvoiceRials ?? 0)));
      this.audit(this.actor(), 'create', 'user', uid, 'username', null, username);
      this.audit(this.actor(), 'create', 'user', uid, 'role', null, role.key);
      return uid;
    });
    return id;
  }
  deleteUser(id: number): void {
    this.requirePerm('users_roles', 'delete_draft');
    const u = this.one('SELECT u.*, r.key role_key FROM users u LEFT JOIN roles r ON r.id=u.role_id WHERE u.id=?', id);
    if (!u) throw new Error('کاربر وجود ندارد');
    if (id === this.currentUserId) throw new Error('کاربر جاری را نمی‌شود حذف کرد؛ اول کاربر را عوض کنید');
    if (u.role_key === 'system_admin' && u.active && this.activeSystemAdmins(id) < 1)
      throw new Error('آخرین مدیر سیستم فعال حذف نمی‌شود');
    const history = Number(this.one(`SELECT
      (SELECT COUNT(*) FROM documents WHERE created_by=? OR finalized_by=? OR voided_by=?)
      + (SELECT COUNT(*) FROM payments WHERE created_by=?)
      + (SELECT COUNT(*) FROM cheque_events WHERE user_id=?)
      + (SELECT COUNT(*) FROM audit_log WHERE user_id=? AND action NOT IN ('login','logout','select_user')) AS c`,
      id, id, id, id, id, id).c);
    if (history > 0) throw new Error('این کاربر سابقهٔ مالی یا عملیاتی دارد؛ حذف نمی‌شود، فقط غیرفعالش کنید');
    this.tx(() => {
      this.audit(this.actor(), 'delete', 'user', id, 'username', u.username, null);
      this.db.prepare('DELETE FROM users WHERE id=?').run(id);
    });
  }
  // ---------- ورود و کاربران ----------
  authStatus() {
    const users = this.listUsersRaw();
    const current = this.currentUserId ? users.find(u => u.id === this.currentUserId) ?? null : null;
    const loginRequired = this.loginRequired();
    const bootstrapRequired = this.bootstrapPending();
    return {
      setupRequired: bootstrapRequired,
      bootstrapRequired,
      bootstrapStage: bootstrapRequired ? (this.bootstrapSession ? 'create_admin' : 'login') : null,
      authEnabled: this.authEnabled(),
      loginRequired,
      loginRequiredSetting: this.rawSetting('login_required', '0') === '1',
      defaultsNotice: !bootstrapRequired && this.rawSetting('default_users_notice_seen', '0') !== '1' && !this.authEnabled(),
      autoLockMinutes: Number(this.rawSetting('auto_lock_minutes', '0')) || 0,
      users, currentUser: current,
      permissions: current ? this.currentPermissions() : [],
    };
  }
  /** ورود موقت راه‌اندازی اول نصب تازه؛ فقط تا ساخت مدیر اصلی کار می‌کند. */
  bootstrapLogin(username: string, password: string): any {
    if (!this.bootstrapPending()) throw new Error('راه‌اندازی اول قبلاً انجام شده است');
    const ok = String(username ?? '').trim().toLowerCase() === 'admin'
      && verifyPassword(String(password ?? ''), BOOTSTRAP_PASSWORD_HASH);
    if (!ok) throw new Error('نام کاربری یا کلمه عبور اشتباه است');
    this.bootstrapSession = true;
    this.currentUserId = null;
    return this.authStatus();
  }
  /** ساخت مدیر اصلی در راه‌اندازی اول؛ بعد از آن ورود موقت از کار می‌افتد. */
  createMainAdmin(input: { username: string; name: string; password: string }): any {
    if (!this.bootstrapPending()) throw new Error('راه‌اندازی اول قبلاً انجام شده است');
    if (!this.bootstrapSession) throw new Error('اول با ورود موقت وارد شوید');
    const username = (input?.username ?? '').trim().toLowerCase();
    const name = (input?.name ?? '').trim();
    const password = String(input?.password ?? '');
    if (!/^[a-z0-9_.-]{3,32}$/.test(username)) throw new Error('نام کاربری: ۳ تا ۳۲ نویسهٔ انگلیسی، عدد، نقطه، خط تیره یا زیرخط');
    if (username === 'admin') throw new Error('نام کاربری دیگری انتخاب کنید؛ admin ورود موقت بود');
    if (!name) throw new Error('نام خودتان را بنویسید');
    if (password.length < 4) throw new Error('رمز دست‌کم ۴ نویسه باشد');
    if (verifyPassword(password, BOOTSTRAP_PASSWORD_HASH)) throw new Error('رمز دیگری انتخاب کنید؛ این رمز موقت بود');
    const roleId = Number(this.one("SELECT id FROM roles WHERE key='system_admin'").id);
    this.tx(() => {
      // کاربر ۱ همان مدیر اصلی می‌شود؛ کاربر پیش‌فرض دوم غیرفعال می‌شود تا
      // برنامه خالی و تک‌مدیر تحویل داده شود. داده‌ای در نصب تازه نیست.
      this.db.prepare('UPDATE users SET name=?, username=?, role=?, role_id=?, active=1, password_hash=? WHERE id=1')
        .run(name, username, 'system_admin', roleId, hashPassword(password));
      this.db.prepare('UPDATE users SET active=0 WHERE id=2').run();
      this.writeSetting('first_run_bootstrap', 'done');
      this.writeSetting('login_required', '1');
      this.writeSetting('default_users_notice_seen', '1');
      this.audit(1, 'create_main_admin', 'user', 1, 'username', null, username);
    });
    this.bootstrapSession = false;
    this.currentUserId = 1;
    this.db.prepare("UPDATE users SET last_login_at=datetime('now'), last_activity_at=datetime('now') WHERE id=1").run();
    return this.authStatus();
  }
  /** انتخاب کاربر جاری بدون رمز؛ کاربر رمزدار فقط با ورود (login) انتخاب می‌شود. */
  selectUser(userId: number): any {
    if (this.bootstrapPending()) throw new Error('اول مدیر اصلی را بسازید');
    if (this.loginRequired()) throw new Error('ورود با رمز فعال است؛ برای تعویض کاربر اول خارج شوید');
    const u = this.one('SELECT * FROM users WHERE id=? AND active=1', userId);
    if (!u) throw new Error('کاربر فعال نیست');
    if (u.password_hash) throw new Error('این کاربر رمز دارد؛ با نام کاربری و رمز وارد شوید');
    this.currentUserId = u.id;
    this.db.prepare("UPDATE users SET last_login_at=datetime('now'), last_activity_at=datetime('now') WHERE id=?").run(u.id);
    this.audit(u.id, 'select_user', 'user', u.id, 'name', null, u.name);
    return this.authStatus();
  }
  setLoginRequired(enabled: boolean): any {
    this.requirePerm('users_roles', 'edit');
    this.requireSensitive('change_security_settings');
    if (enabled && !this.authEnabled())
      throw new Error('اول در تنظیمات برای دست‌کم یک کاربر رمز بگذارید، بعد الزام ورود را روشن کنید');
    const old = this.rawSetting('login_required', '0');
    this.writeSetting('login_required', enabled ? '1' : '0');
    this.audit(this.actor(), 'update', 'settings', null, 'login_required', old, enabled ? '1' : '0');
    if (!enabled && !this.currentUserId) this.currentUserId = 1;
    return this.authStatus();
  }
  setAutoLock(minutes: number): any {
    this.requirePerm('users_roles', 'edit');
    this.requireSensitive('change_security_settings');
    if (![0, 5, 15, 30, 60].includes(minutes)) throw new Error('زمان قفل خودکار معتبر نیست');
    const old = this.rawSetting('auto_lock_minutes', '0');
    this.writeSetting('auto_lock_minutes', String(minutes));
    this.audit(this.actor(), 'update', 'settings', null, 'auto_lock_minutes', old, String(minutes));
    return this.authStatus();
  }
  dismissDefaultUsersNotice(): any {
    this.writeSetting('default_users_notice_seen', '1');
    return this.authStatus();
  }
  removePassword(userId: number, currentPassword = ''): any {
    const u = this.one('SELECT * FROM users WHERE id=?', userId);
    if (!u) throw new Error('کاربر وجود ندارد');
    const isSelf = this.actor() === userId;
    if (!isSelf) this.requirePerm('users_roles', 'edit');
    else if (u.password_hash && this.loginRequired() && !verifyPassword(String(currentPassword ?? ''), u.password_hash))
      throw new Error('رمز فعلی اشتباه است');
    if (!this.authEnabled()) return this.authStatus();
    const others = this.one("SELECT id FROM users WHERE id<>? AND password_hash IS NOT NULL AND password_hash<>'' LIMIT 1", userId);
    if (!others && this.rawSetting('login_required', '0') === '1')
      throw new Error('الزام ورود روشن است؛ اول آن را در تنظیمات خاموش کنید یا برای کاربر دیگر رمز بگذارید');
    this.db.prepare('UPDATE users SET password_hash=NULL WHERE id=?').run(userId);
    this.audit(this.actor(), 'remove_password', 'user', userId, 'password', '***', null);
    return this.authStatus();
  }
  /** راه‌اندازی اول (سازگاری قدیمی): رمز کاربران موجود. */
  setupUsers(input: { id: number; name: string; password: string; role?: Role }[]): any {
    if (this.authEnabled()) throw new Error('رمزها قبلاً تنظیم شده‌اند؛ از تنظیمات تغییر دهید');
    if (!Array.isArray(input) || input.length < 1) throw new Error('دست‌کم یک کاربر لازم است');
    this.tx(() => {
      for (const u of input) {
        if (!u.password || u.password.length < 4) throw new Error('رمز یا پین هر کاربر دست‌کم ۴ نویسه باشد');
        const before = this.one('SELECT * FROM users WHERE id=?', u.id);
        if (!before) throw new Error('کاربر وجود ندارد');
        const name = (u.name ?? '').trim() || before.name;
        const roleId = this.resolveRoleId({ role: u.role ?? before.role });
        const role = this.one('SELECT * FROM roles WHERE id=?', roleId);
        this.db.prepare('UPDATE users SET name=?, role=?, role_id=?, password_hash=?, active=1 WHERE id=?')
          .run(name, role.key, roleId, hashPassword(u.password), u.id);
        this.audit(u.id, 'setup_password', 'user', u.id, 'role', legacyRoleKey(before.role), role.key);
        if (name !== before.name) this.audit(u.id, 'update', 'user', u.id, 'name', before.name, name);
      }
    });
    return this.login(input[0].id, input[0].password);
  }
  /** ورود با شناسهٔ عددی یا نام کاربری. */
  login(identifier: number | string, password: string): any {
    if (this.bootstrapPending()) throw new Error('اول مدیر اصلی را بسازید');
    const u = typeof identifier === 'number'
      ? this.one('SELECT * FROM users WHERE id=? AND active=1', identifier)
      : this.one('SELECT * FROM users WHERE username=? AND active=1', String(identifier).trim().toLowerCase());
    if (!u) throw new Error('کاربر فعال نیست');
    if (!u.password_hash) throw new Error('برای این کاربر هنوز رمزی تنظیم نشده است');
    if (!verifyPassword(String(password ?? ''), u.password_hash)) throw new Error('رمز اشتباه است');
    this.currentUserId = u.id;
    this.db.prepare("UPDATE users SET last_login_at=datetime('now'), last_activity_at=datetime('now') WHERE id=?").run(u.id);
    this.audit(u.id, 'login', 'user', u.id, 'name', null, u.name);
    return this.authStatus();
  }
  logout(): any {
    if (this.currentUserId) this.audit(this.currentUserId, 'logout', 'user', this.currentUserId);
    this.bootstrapSession = false;
    this.currentUserId = this.loginRequired() ? null : 1;
    return this.authStatus();
  }
  changePassword(userId: number, currentPassword: string, newPassword: string): void {
    if (!newPassword || newPassword.length < 4) throw new Error('رمز تازه دست‌کم ۴ نویسه باشد');
    const u = this.one('SELECT * FROM users WHERE id=?', userId);
    if (!u) throw new Error('کاربر وجود ندارد');
    const isSelf = this.actor() === userId;
    if (!isSelf) this.requirePerm('users_roles', 'edit');
    if (u.password_hash && isSelf && this.loginRequired() && !verifyPassword(String(currentPassword ?? ''), u.password_hash))
      throw new Error('رمز فعلی اشتباه است');
    this.db.prepare('UPDATE users SET password_hash=? WHERE id=?').run(hashPassword(newPassword), userId);
    this.audit(this.actor(), 'change_password', 'user', userId, 'password', '***', '***');
  }
  updateUser(id: number, input: { name?: string; username?: string; role?: Role | string; roleId?: number; active?: boolean; maxDiscountBp?: number; maxPaymentRials?: number; maxInvoiceRials?: number }): number {
    this.requirePerm('users_roles', 'edit');
    const before = this.one('SELECT u.*, r.key role_key FROM users u LEFT JOIN roles r ON r.id=u.role_id WHERE u.id=?', id);
    if (!before) throw new Error('کاربر وجود ندارد');
    const roleId = input.roleId !== undefined || input.role !== undefined
      ? this.resolveRoleId({ roleId: input.roleId, role: input.role }) : before.role_id;
    const role = this.one('SELECT * FROM roles WHERE id=?', roleId);
    const username = (input.username ?? before.username ?? ('user' + id)).trim().toLowerCase();
    if (!/^[a-z0-9_.-]{3,32}$/.test(username)) throw new Error('نام کاربری: ۳ تا ۳۲ نویسهٔ انگلیسی، عدد، نقطه، خط تیره یا زیرخط');
    if (this.one('SELECT id FROM users WHERE username=? AND id<>?', username, id))
      throw new Error('این نام کاربری قبلاً گرفته شده است');
    const after = { name: (input.name ?? before.name).trim() || before.name, username,
      role: role.key, role_id: roleId,
      active: input.active === undefined ? before.active : input.active ? 1 : 0,
      max_discount_bp: Math.max(0, Math.round(input.maxDiscountBp ?? before.max_discount_bp ?? 0)),
      max_payment_rials: Math.max(0, Math.round(input.maxPaymentRials ?? before.max_payment_rials ?? 0)),
      max_invoice_rials: Math.max(0, Math.round(input.maxInvoiceRials ?? before.max_invoice_rials ?? 0)) };
    if (id === this.currentUserId && !after.active) throw new Error('کاربر جاری را نمی‌شود غیرفعال کرد');
    if (before.role_key === 'system_admin' && before.active && this.activeSystemAdmins(id) < 1
      && (after.role !== 'system_admin' || !after.active))
      throw new Error('دست‌کم یک مدیر سیستم فعال لازم است');
    this.tx(() => {
      this.db.prepare('UPDATE users SET name=?, username=?, role=?, role_id=?, active=?, max_discount_bp=?, max_payment_rials=?, max_invoice_rials=? WHERE id=?')
        .run(after.name, after.username, after.role, after.role_id, after.active,
          after.max_discount_bp, after.max_payment_rials, after.max_invoice_rials, id);
      this.auditDiff('user', id, { ...before, role: before.role_key ?? legacyRoleKey(before.role) }, after,
        ['name', 'username', 'role', 'active', 'max_discount_bp', 'max_payment_rials', 'max_invoice_rials']);
    });
    return id;
  }
  // ---------- پشتیبان رمزشده ----------
  /** بکاپ روزانهٔ خودکار (شروع برنامه و هر ۶ ساعت صدا زده می‌شود؛ روزی یک فایل). */
  };
}
