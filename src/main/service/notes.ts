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

/** یادداشت و یادآوری با آلارم. */
export function NotesMixin(Base: typeof ServiceCore): any {
  return class extends Base {
    // روش‌های حوزه‌های دیگر روی همین نمونه‌اند؛ تایپ دقیق در هسته است.
    [key: string]: any;
  noteRow(r: any) {
    return { id: r.id, title: r.title, body: r.body, remindAtMs: r.remind_at_ms,
      snoozedUntilMs: r.snoozed_until_ms, lastAlarmedAtMs: r.last_alarmed_at_ms,
      status: r.status, createdBy: r.created_by, createdAt: r.created_at, doneAt: r.done_at };
  }
  listNotes(nowMs = Date.now()) {
    this.requireLoggedIn();
    const notes = sortNotes(this.all('SELECT * FROM notes').map((r: any) => this.noteRow(r)), nowMs);
    return { notes, overdueCount: overdueCount(notes, nowMs) };
  }
  createNote(input: { title: string; body?: string; remindAtMs?: number | null }) {
    this.requireLoggedIn();
    const title = String(input?.title ?? '').trim();
    if (!title) throw new Error('متن یادداشت را بنویسید');
    const remindAtMs = input.remindAtMs ? Math.round(Number(input.remindAtMs)) : null;
    if (remindAtMs !== null && !Number.isFinite(remindAtMs)) throw new Error('زمان یادآوری معتبر نیست');
    const id = this.tx(() => {
      const nid = this.run('INSERT INTO notes(title,body,remind_at_ms,created_by) VALUES (?,?,?,?)',
        title, String(input.body ?? '').trim() || null, remindAtMs, this.actor());
      this.audit(this.actor(), 'create', 'note', nid, 'title', null, title);
      return nid;
    });
    return this.noteRow(this.one('SELECT * FROM notes WHERE id=?', id));
  }
  completeNote(id: number) {
    this.requireLoggedIn();
    const n = this.one('SELECT * FROM notes WHERE id=?', id);
    if (!n) throw new Error('یادداشت پیدا نشد');
    this.db.prepare("UPDATE notes SET status='done', done_at=datetime('now') WHERE id=?").run(id);
    this.audit(this.actor(), 'complete', 'note', id, 'status', n.status, 'done');
    return this.listNotes();
  }
  snoozeNote(id: number, minutes: number, nowMs = Date.now()) {
    this.requireLoggedIn();
    const n = this.one('SELECT * FROM notes WHERE id=?', id);
    if (!n) throw new Error('یادداشت پیدا نشد');
    const until = snoozeUntilMs(nowMs, Number(minutes) || 10);
    // last_alarmed پاک می‌شود تا سررسید تازه دوباره آلارم بزند.
    this.db.prepare("UPDATE notes SET snoozed_until_ms=?, last_alarmed_at_ms=NULL, status='active', done_at=NULL WHERE id=?").run(until, id);
    this.audit(this.actor(), 'snooze', 'note', id, 'snoozed_until_ms', n.snoozed_until_ms, until);
    return this.listNotes(nowMs);
  }
  deleteNote(id: number) {
    this.requireLoggedIn();
    const n = this.one('SELECT * FROM notes WHERE id=?', id);
    if (!n) throw new Error('یادداشت پیدا نشد');
    this.db.prepare('DELETE FROM notes WHERE id=?').run(id);
    this.audit(this.actor(), 'delete', 'note', id, 'title', n.title, null);
    return this.listNotes();
  }
  /** آلارم‌های سررسیدشده (از جمله ازدست‌رفته هنگام بسته بودن برنامه)؛ همان لحظه «آلارم زده» علامت می‌خورند تا تکرار نشوند. */
  dueNoteAlarms(nowMs = Date.now()) {
    this.requireLoggedIn();
    const notes = this.all("SELECT * FROM notes WHERE status='active'").map((r: any) => this.noteRow(r));
    const due = dueAlarms(notes, nowMs);
    for (const n of due)
      this.db.prepare('UPDATE notes SET last_alarmed_at_ms=? WHERE id=?').run(nowMs, n.id);
    return { alarms: due, overdueCount: overdueCount(notes, nowMs) };
  }
  };
}
