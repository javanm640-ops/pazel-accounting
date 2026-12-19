/* قفل دفتر در خود دیتابیس (قاعدهٔ AGENTS: «سند ثبت‌شده حذف یا ویرایش نمی‌شود»).
 * تا قبل از این، این قاعده فقط در لایهٔ سرویس رعایت می‌شد؛ حالا یک باگ آینده، یک اسکریپت مهاجرت
 * یا دستکاری مستقیم فایل SQLite هم نمی‌تواند بی‌صدا سند نهایی، ردیف دفتر یا حرکت انبار را عوض کند.
 *
 * - سند غیرپیش‌نویس: فقط این تغییرها مجازند:
 *     posted → reversed (با reversed_by از خالی به مقدار)، posted → permanent (دائم)، reversed → void،
 *     دلیل/زمان/کاربر ابطال، اتصال یک‌بارهٔ site_order_id، و فیلدهای پاسخ سامانهٔ مودیان.
 *   هر ستون دیگر (مبلغ، تاریخ، طرف حساب، شماره و...) قفل است و حذف سند ممنوع.
 * - ردیف سند غیرپیش‌نویس: قفل؛ تنها استثنا پرکردن یک‌بارهٔ qty_base خالی با همان qty (مهاجرت قدیمی).
 * - سند دائم: هیچ تغییری، حتی برگشت.
 * - ردیف دفتر فقط به حساب معین (سطح ۳).
 * - ردیف‌های دفتر، سرفصل سند حسابداری، حرکت انبار و پرداخت: هیچ UPDATE یا DELETE ندارند.
 *
 * تریگرها هر بار باز شدن دیتابیس از روی ستون‌های واقعی جدول دوباره ساخته می‌شوند تا ستون‌های
 * تازه‌ای که بعداً اضافه می‌شوند خودبه‌خود قفل شوند (مگر صریحاً در فهرست مجاز بیایند).
 */
import type { DatabaseSync } from 'node:sqlite';
import { fiscalGuardSql } from './fiscal';

/** ستون‌هایی از سند نهایی که تغییرشان مجاز است (با قیدهای جدا در تریگر). */
export const DOCUMENT_MUTABLE_COLUMNS = new Set([
  'status', 'reversed_by', 'void_reason', 'voided_at', 'voided_by',
  'site_order_id', 'moadian_tax_id', 'moadian_status',
]);

export const LEDGER_GUARD_PREFIX = 'trg_guard_';
export const LEDGER_LOCK_MESSAGE = 'قفل دفتر: سند ثبت‌شده و ردیف‌های حسابداری و انبار قابل ویرایش یا حذف نیستند';

const APPEND_ONLY_TABLES = ['journal_entries', 'journal_lines', 'stock_movements', 'payments', 'entry_numbers'];

function columns(db: DatabaseSync, table: string): string[] {
  return (db.prepare(`PRAGMA table_info(${table})`).all() as any[]).map(r => String(r.name));
}
function changed(cols: string[]): string {
  return cols.map(c => `NEW.${c} IS NOT OLD.${c}`).join(' OR ') || '0';
}
const abort = (detail: string) => `SELECT RAISE(ABORT, '${LEDGER_LOCK_MESSAGE} (${detail})');`;

export function installLedgerGuards(db: DatabaseSync): void {
  const existing = (db.prepare("SELECT name FROM sqlite_master WHERE type='trigger' AND name LIKE ?")
    .all(LEDGER_GUARD_PREFIX + '%') as any[]).map(r => String(r.name));
  const sql: string[] = existing.map(n => `DROP TRIGGER IF EXISTS ${n};`);

  // ---- documents ----
  const docLocked = columns(db, 'documents').filter(c => !DOCUMENT_MUTABLE_COLUMNS.has(c));
  sql.push(`
  CREATE TRIGGER ${LEDGER_GUARD_PREFIX}documents_update BEFORE UPDATE ON documents
  WHEN OLD.status <> 'draft' AND (
    (${changed(docLocked)})
    OR (NEW.status IS NOT OLD.status AND NOT (
         (OLD.status = 'posted' AND NEW.status IN ('reversed', 'permanent')) OR (OLD.status = 'reversed' AND NEW.status = 'void')))
    OR (NEW.reversed_by IS NOT OLD.reversed_by AND OLD.reversed_by IS NOT NULL)
    OR (NEW.site_order_id IS NOT OLD.site_order_id AND OLD.site_order_id IS NOT NULL)
  )
  BEGIN ${abort('documents')} END;
  CREATE TRIGGER ${LEDGER_GUARD_PREFIX}documents_permanent BEFORE UPDATE ON documents
  WHEN OLD.status = 'permanent'
  BEGIN ${abort('documents: سند دائم')} END;
  CREATE TRIGGER ${LEDGER_GUARD_PREFIX}documents_delete BEFORE DELETE ON documents
  WHEN OLD.status <> 'draft'
  BEGIN ${abort('documents')} END;`);

  // ---- document_lines ----
  const lineLocked = columns(db, 'document_lines').filter(c => c !== 'qty_base');
  sql.push(`
  CREATE TRIGGER ${LEDGER_GUARD_PREFIX}document_lines_update BEFORE UPDATE ON document_lines
  WHEN COALESCE((SELECT status FROM documents WHERE id = OLD.document_id), 'draft') <> 'draft' AND (
    (${changed(lineLocked)})
    OR (NEW.qty_base IS NOT OLD.qty_base AND NOT (OLD.qty_base IS NULL AND NEW.qty_base = OLD.qty))
  )
  BEGIN ${abort('document_lines')} END;
  CREATE TRIGGER ${LEDGER_GUARD_PREFIX}document_lines_delete BEFORE DELETE ON document_lines
  WHEN COALESCE((SELECT status FROM documents WHERE id = OLD.document_id), 'draft') <> 'draft'
  BEGIN ${abort('document_lines')} END;`);

  // ---- سند فقط به حساب معین (سطح ۳) زده می‌شود؛ گروه و کل جمع‌کننده‌اند ----
  if (columns(db, 'accounts').includes('level')) sql.push(`
  CREATE TRIGGER ${LEDGER_GUARD_PREFIX}journal_lines_moein BEFORE INSERT ON journal_lines
  WHEN COALESCE((SELECT level FROM accounts WHERE code = NEW.account_code), 0) <> 3
  BEGIN SELECT RAISE(ABORT, 'ثبت در دفتر فقط به حساب معین مجاز است؛ گروه و کل جمع‌کننده‌اند'); END;`);

  // ---- جدول‌های فقط‌افزودنی ----
  // ---- سال مالی و قفل ماه (اگر جدول‌هایش ساخته شده باشد) ----
  if (columns(db, 'fiscal_years').length) sql.push(fiscalGuardSql(LEDGER_GUARD_PREFIX));

  for (const t of APPEND_ONLY_TABLES) {
    if (!columns(db, t).length) continue;
    sql.push(`
  CREATE TRIGGER ${LEDGER_GUARD_PREFIX}${t}_update BEFORE UPDATE ON ${t} BEGIN ${abort(t)} END;
  CREATE TRIGGER ${LEDGER_GUARD_PREFIX}${t}_delete BEFORE DELETE ON ${t} BEGIN ${abort(t)} END;`);
  }
  db.exec('BEGIN;');
  try { db.exec(sql.join('\n')); db.exec('COMMIT;'); }
  catch (e) { db.exec('ROLLBACK;'); throw e; }
}
