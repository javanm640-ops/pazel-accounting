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

/** پشتیبان خودکار و پشتیبان رمزشده. */
export function BackupMixin(Base: typeof ServiceCore): any {
  return class extends Base {
    // روش‌های حوزه‌های دیگر روی همین نمونه‌اند؛ تایپ دقیق در هسته است.
    [key: string]: any;
  autoBackup(): void { if (this.dbPath) ensureDailyBackup(this.db, this.dbPath); }
  backupStatus() {
    this.requirePerm('backup', 'view');
    return this.dbPath ? backupInfo(this.dbPath) : { dir: '', count: 0, lastAt: null, lastName: null };
  }
  exportEncryptedBackup(password: string): { data: string; createdAt: string } {
    this.requirePerm('backup', 'export');
    const plain = Buffer.from((this.db as any).serialize());
    const data = encryptBackup(plain, password);
    this.audit(this.actor(), 'backup_export', 'settings', null, 'backup', null, new Date().toISOString());
    return { data, createdAt: new Date().toISOString() };
  }
  verifyEncryptedBackup(data: string, password: string): { createdAt: string; sizeBytes: number } {
    this.requirePerm('backup', 'view');
    const { plain, createdAt } = decryptBackup(data, password);
    if (plain.subarray(0, 15).toString('utf8') !== 'SQLite format 3') throw new Error('محتوای پشتیبان دیتابیس معتبر نیست');
    return { createdAt, sizeBytes: plain.length };
  }
  /** بازیابی امن: فایل کنار دیتابیس گذاشته می‌شود و در شروع بعدی، با نگه‌داشتن نسخهٔ فعلی، جایگزین می‌شود. */
  restoreEncryptedBackup(data: string, password: string): { staged: true; createdAt: string } {
    this.requireManager('restore_backup');
    const { plain, createdAt } = decryptBackup(data, password);
    if (plain.subarray(0, 15).toString('utf8') !== 'SQLite format 3') throw new Error('محتوای پشتیبان دیتابیس معتبر نیست');
    if (!this.dbPath || this.dbPath === ':memory:') throw new Error('مسیر دیتابیس برای بازیابی مشخص نیست');
    fs.writeFileSync(this.dbPath + '.restore-pending', plain);
    this.audit(this.actor(), 'backup_restore_staged', 'settings', null, 'backup', null, createdAt);
    return { staged: true, createdAt };
  }
  };
}
